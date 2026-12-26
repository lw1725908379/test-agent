import { chromium } from "@playwright/test";
import { loadEnv as __loadEnvForOrigin } from "../env.mjs";
import { pickGamePage } from "../flows/page-pick.mjs";

const ORIGIN = (() => {
  try { return __loadEnvForOrigin().origin; } catch { return null; }
})();
const USER = process.env.RN_USER, PASS = process.env.RN_PASSWORD;
const b = await chromium.connectOverCDP("http://127.0.0.1:9380");
const ctx = b.contexts()[0];
const page = pickGamePage(ctx.pages(), ORIGIN) || ctx.pages().filter(p=>!p.isClosed()).at(-1);
const formSel = 'input[aria-label="账号"]';
const hasForm = () => page.evaluate((s)=>Boolean(document.querySelector(s)), formSel);
// 1) 登出：点「退出游戏」→ 确认（找确认元素或按 E）
if (!(await hasForm())) {
  await page.evaluate(() => { const e=[...document.querySelectorAll("button")].find(x=>/退出游戏/.test(x.innerText||"")); if(e) e.click(); });
  await page.waitForTimeout(1200);
  // 确认：优先点带 E 提示的可点元素，否则按 E
  const clicked = await page.evaluate(() => {
    const cands=[...document.querySelectorAll("button,[role=button],.mm-opt,[class*=opt]")].filter(e=>e.offsetParent!==null);
    const c=cands.find(e=>/^(E|确认|确定)$/.test((e.innerText||"").replace(/\s+/g," ").trim()));
    if(c){c.click();return "clicked:"+(c.innerText||"").trim();}
    return "no-confirm-el";
  });
  if (clicked==="no-confirm-el") { await page.keyboard.press("e"); }
  console.log("登出确认:", clicked);
  await page.waitForTimeout(2500);
}
console.log("登录表单出现:", await hasForm());
if (await hasForm()) {
  await page.fill(formSel, USER); await page.fill('input[aria-label="密码"]', PASS);
  await page.click("button.mm-run");
  const t0=Date.now(); let ok=false;
  while(Date.now()-t0<30000){ if(!(await hasForm())){ok=true;break;} await page.waitForTimeout(300); }
  console.log("登录:", ok?"成功":"失败");
  await page.waitForTimeout(2500);
}
const st = await page.evaluate(() => ({ hasForm: !!document.querySelector('input[aria-label="账号"]'), body: (document.body.innerText||"").replace(/\s+/g," ").trim().slice(0,220) }));
console.log("状态:", JSON.stringify(st));
await b.close().catch(()=>{});
