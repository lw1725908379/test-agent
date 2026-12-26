/**
 * clean-baseline：清理 GM 物品残留（基线复位），让「无工具」类用例能跑。
 *
 * 用途：跑测前把历史残留（如 ROW-120 发的 lockpick）按产品命令丢弃。
 * 默认只清 lockpick；需要清别的用 --ids=a,b,c。
 *
 * 用法：node scripts/clean-baseline.mjs [--ids=lockpick,dp9_mk1]
 */
import { chromium } from "@playwright/test";
import { readInvCounts, discardItemByCommand, moveToIsolatedSpot } from "../flows/temp-items.mjs";
import { loadEnv as __loadEnvForOrigin } from "../env.mjs";
import { pickGamePage } from "../flows/page-pick.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();

const PORT = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || 9380);
const arg = process.argv.find((a) => a.startsWith("--ids="));
const IDS = String(arg ? arg.slice(6) : "lockpick").split(",").map((s) => s.trim()).filter(Boolean);

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 8000 });
try {
  const ctx = browser.contexts()[0];
  const page = pickGamePage(ctx.pages(), ORIGIN) || ctx.pages().filter((p) => !p.isClosed()).at(-1);
  if (!page) { console.log(JSON.stringify({ ok: false, reason: "no-page" })); process.exitCode = 2; }
  else {
    const before = await readInvCounts(page);
    const out = [];
    // 丢弃会生成「遗落物」交互物：先挪到隔离点，别污染后续用例起点
    const isolated = await moveToIsolatedSpot(page).catch(() => ({ ok: false, reason: "move-failed" }));
    for (const id of IDS) {
      const n = before[id] ?? 0;
      if (n <= 0) { out.push({ id, before: 0, skipped: true }); continue; }
      const r = await discardItemByCommand(page, id, { count: n });
      out.push({ id, before: n, ...r });
    }
    const after = await readInvCounts(page);
    console.log(JSON.stringify({ ok: out.every((o) => o.ok !== false), isolated, items: out, after: Object.fromEntries(IDS.map((id) => [id, after[id] ?? 0])) }));
    if (out.some((o) => o.ok === false)) process.exitCode = 1;
  }
} finally {
  await browser.close().catch(() => {});
}
