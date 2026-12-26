/** 环境层恢复：清 rn_session + 用 test/.env.local 的原账号重登（凭据不打印、不落盘）。 */
import { chromium } from "@playwright/test";
import { loadEnv } from "../env.mjs";
import { loadEnv as __loadEnvForOrigin } from "../env.mjs";
import { pickGamePage } from "../flows/page-pick.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();
const env = loadEnv();
const b = await chromium.connectOverCDP(`http://127.0.0.1:${env.port}`);
const ctx = b.contexts()[0];
const page = pickGamePage(ctx.pages(), ORIGIN) || ctx.pages().filter(p=>!p.isClosed()).at(-1);
const formSel = 'input[aria-label="账号"]';
await ctx.clearCookies({ name: "rn_session" }).catch(() => ctx.clearCookies().catch(()=>{}));
await page.reload().catch(()=>{});
await page.waitForTimeout(2500);
const hasForm = () => page.evaluate((s)=>Boolean(document.querySelector(s)), formSel);
console.log("清 cookie 后登录表单:", await hasForm());
if (await hasForm()) {
  await page.fill(formSel, env.RN_USER);
  await page.fill('input[aria-label="密码"]', env.RN_PASSWORD);
  await page.click("button.mm-run");
  const t0=Date.now(); let ok=false;
  while(Date.now()-t0<30000){ if(!(await hasForm())){ok=true;break;} await page.waitForTimeout(300); }
  console.log("原账号登录:", ok?"成功":"失败");
  await page.waitForTimeout(2500);
}
const st = await page.evaluate(() => ({ hasForm: !!document.querySelector('input[aria-label="账号"]'), body: (document.body.innerText||"").replace(/\s+/g," ").trim().slice(0,180) }));
console.log("状态:", JSON.stringify(st));
await b.close().catch(()=>{});
