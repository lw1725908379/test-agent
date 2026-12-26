/**
 * acquire-session：**接口登录**（默认路径，不走产品登录 UI）。
 *
 * 源码依据：
 * - `game/src/net/gen/contract.gen.ts` `login` → `alias: "/api/realm/login"`（public/write）
 * - `game/src/net/realmClient.ts:1595` 登录表单 `realmSignIn` 就是 `post("login", credentials)`
 * - `game/src/ui-components/web/launch/realm-sign-in-form/index.ts:216` 只组装 `{name,password,op_id}`
 * - 响应 `redname.lobby.LoginResponse`：`{openid, expires, token, ...}`
 *
 * 所以 UI 登录只是同一接口的弹窗壳；本脚本直接调接口换 token 并写 bundle。
 * session-bootstrap 在 seed/`/me` 失败时也会自动调用同一实现（见 flows/session.mjs acquireSessionToken）。
 *
 * 用法：node scripts/acquire-session.mjs（凭据从 test/.env.local 的 RN_USER/RN_PASSWORD 读）
 * 退出码：0=成功；2=失败。
 */
import { chromium } from "@playwright/test";
import { loadEnv } from "../env.mjs";
import { acquireSessionToken } from "../flows/session.mjs";

const env = loadEnv();
const out = { ok: false, reason: null };
let conn = null;

try {
  conn = await chromium.connectOverCDP(`http://127.0.0.1:${env.port}`, { timeout: 10_000 });
  const ctx = conn.contexts()[0];
  const page = (ctx.pages() || []).find((p) => !p.isClosed() && /zaohua\.top\/game/.test(p.url()))
    || ctx.pages().at(-1);
  if (!page) throw new Error("no-game-page");

  const r = await acquireSessionToken(page, {
    user: env.RN_USER,
    password: env.RN_PASSWORD,
    realm: env.RN_REALM || null,
    epoch: Number(env.RN_EPOCH) || null,
  });
  out.ok = r.ok;
  out.reason = r.ok ? null : (r.error || r.reason || `login-http-${r.status}`);
  if (r.ok) {
    out.openid = r.openid;
    out.expires = r.expires;
    out.tokenLen = r.token.length;
    out.bundle = r.bundle;
  }
} catch (err) {
  out.reason = String(err?.message ?? err).slice(0, 160);
} finally {
  try { await conn?.close(); } catch { /* 只断开 CDP */ }
  console.log(JSON.stringify(out));
  process.exit(out.ok ? 0 : 2);
}
