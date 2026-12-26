/**
 * 环境层：UI 登录（**兜底**，默认不要用）。
 *
 * 默认路径是接口登录：`scripts/acquire-session.mjs` / `session-bootstrap` 失败时自动
 * `POST /api/realm/login`（与 UI 表单同一接口，见 realmClient.ts:1595）。
 * 本脚本只在「接口不可用 / 需要人工看登录过程」时使用，直接在当前页填登录表单。
 * 只连 CDP（9380），不 launch/close 浏览器。凭据只从环境变量读，不落盘。
 *
 * 用法：
 *   RN_USER=xxx RN_PASSWORD=yyy node scripts/login.mjs
 *
 * 退出码：0=已登录；2=登录表单仍在（失败）；1=异常。
 */
import { chromium } from "@playwright/test";
import { loadEnv as __loadEnvForOrigin } from "../env.mjs";
import { pickGamePage } from "../flows/page-pick.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();

const PORT = Number(process.env.RN_CDP_PORT || process.env.RN_PORT || 9380);
const USER = process.env.RN_USER;
const PASS = process.env.RN_PASSWORD;
if (!USER || !PASS) {
  console.error("[login] 需要 RN_USER / RN_PASSWORD 环境变量");
  process.exit(1);
}

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
try {
  const ctx = browser.contexts()[0];
  const page = pickGamePage(ctx.pages(), ORIGIN)
    || ctx.pages().filter((p) => !p.isClosed()).at(-1);
  if (!page) throw new Error("9380 上找不到游戏页");

  const hasForm = () => page.evaluate(() => Boolean(document.querySelector("button.rn-pc-realm-sign-in-submit")));
  if (!(await hasForm())) {
    console.log("[login] 无登录表单（已登录）");
  } else {
    const inputs = page.locator("input.rn-pc-realm-sign-in-input");
    await inputs.nth(0).fill(USER);
    await inputs.nth(1).fill(PASS);
    await page.locator("button.rn-pc-realm-sign-in-submit").click({ timeout: 8000 });
    console.log("[login] 已提交登录");
    const t0 = Date.now();
    let ok = false;
    while (Date.now() - t0 < 30_000) {
      if (!(await hasForm())) { ok = true; break; }
      await page.waitForTimeout(300);
    }
    if (!ok) { console.error("[login] 登录后表单仍在（失败）"); process.exitCode = 2; }
    else console.log(`[login] 登录成功（${Date.now() - t0}ms）`);
  }
  const state = await page.evaluate(() => {
    const body = (document.body.innerText || "").replace(/\s+/g, " ").trim();
    return {
      hasForm: Boolean(document.querySelector("button.rn-pc-realm-sign-in-submit")),
      hasRealmPin: Boolean(document.querySelector("button.realm-pin")),
      head: body.slice(0, 80),
    };
  });
  console.log(`[login] state=${JSON.stringify(state)}`);
} catch (err) {
  console.error(`[login] ERR ${String(err?.message ?? err).slice(0, 200)}`);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => {});
}
