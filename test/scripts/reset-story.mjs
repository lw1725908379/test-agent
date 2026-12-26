/**
 * reset-story：把账号剧情档案重置到指定状态，并可选刷新页面。
 *
 * 用途：全量跑测前把账号恢复到 P 组需要的「未越狱」档案，避免跨场景切图。
 * 走 Admin 主机 `gm.guide.reset`（见 flows/gm.mjs），不是客户端命令。
 *
 * 用法：
 *   node scripts/reset-story.mjs --mode=prison        # 回新手监狱（推荐 clean run）
 *   node scripts/reset-story.mjs --mode=lenny         # 重置到「和莱尼谈谈」
 *   node scripts/reset-story.mjs --mode=prison --no-reload
 */
import { connectGamePage } from "../flows/cdp.mjs";
import { readGameSession } from "../flows/session.mjs";
import { gmResetStory, GUIDE_RESET_MODES } from "../flows/gm.mjs";
import { adminPlayerSceneEvict } from "../flows/admin-api.mjs";

const args = process.argv.slice(2);
const arg = (name, def) => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};

const MODE = String(arg("mode", "prison"));
const RELOAD = arg("reload", true) !== false && !args.includes("--no-reload");
const modeKey = MODE.startsWith("ADMIN_GM_GUIDE_MODE_") ? MODE : (MODE in GUIDE_RESET_MODES ? MODE : "prison");

let browser = null;
try {
  const conn = await connectGamePage();
  browser = conn.browser;
  const page = conn.page;
  if (!page) throw new Error(`${conn.port} 上找不到游戏页`);

  const session = await readGameSession(page);
  // 页面在 intro/主菜单时 g.realm 为空；从 resume URL 的 realm/epoch 兜底，避免重置到错误周期
  const q = (() => { try { return new URL(page.url()).searchParams; } catch { return new URLSearchParams(); } })();
  const realmArg = arg("realm", null);
  const epochArg = arg("epoch", null);
  const openidArg = arg("openid", null);
  const openid = openidArg && openidArg !== true ? String(openidArg) : session.openid;
  const realmId = realmArg && realmArg !== true ? String(realmArg) : (session.realm || q.get("realm") || undefined);
  const epochNum = Number(epochArg && epochArg !== true ? epochArg : (session.epoch || q.get("epoch")));
  const cycleEpoch = Number.isFinite(epochNum) && epochNum > 0 ? epochNum : undefined;
  if (!openid) throw new Error("openid-missing：主菜单读不到 openid，请传 --openid=<账号>");
  const EVICT = arg("evict", true) !== false && !args.includes("--no-evict");
  if (EVICT) {
    // 先踢出房间：服务端会把旧 room save 落盘；否则退出时的旧存档会覆盖 gm.guide.reset
    const ev = await adminPlayerSceneEvict(openid, { realmId, cycleEpoch, reason: "reset-story" });
    console.log(`[reset-story] evict ${JSON.stringify(ev)}`);
    await page.waitForTimeout(1_200).catch(() => undefined);
  }
  const r = await gmResetStory(page, { openid, mode: modeKey, realmId, cycleEpoch });
  console.log(`[reset-story] openid=${openid} realm=${realmId ?? "-"} epoch=${cycleEpoch ?? "-"} mode=${modeKey}`);
  console.log(`[reset-story] ${JSON.stringify(r)}`);
  if (!r.ok) process.exitCode = 2;

  if (r.ok && RELOAD) {
    // 回主菜单，丢掉旧 resume 会话；下一次 enter-loc 的 bootstrap 会重新选州服/读重置后的档案
    const base = new URL("/game/", page.url()).href;
    await page.goto(base, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    await page.waitForTimeout(5_000);
    const last = await page.evaluate(() => {
      const g = window.__game;
      const safe = (f) => { try { return f(); } catch { return null; } };
      return {
        loc: safe(() => g?.loc?.def?.id ?? null),
        hasServer: safe(() => Boolean(g?.hasServer)),
        menu: Boolean(document.querySelector("button.rn-pc-main-menu-run-btn, button.rn-start-button, .mm-run-big")),
      };
    }).catch(() => null);
    console.log(`[reset-story] 回主菜单 loc=${last?.loc ?? null} hasServer=${last?.hasServer ?? null} menu=${last?.menu ?? null}`);
  }
} catch (err) {
  console.error(`[reset-story] ERR ${String(err?.message ?? err).slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
}
