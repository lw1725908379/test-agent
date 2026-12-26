/** 环境层：用产品正确的登录流程（login-cdp：退出登录→出发→账号框→登录）恢复 .env.local 的原账号。
 *  仅手动排障用；run.mjs 已停用 UI 登录，只认 token（RN_SESSION_TOKEN / game-session.json）。 */
import { chromium } from "@playwright/test";
import { loadEnv } from "../env.mjs";
import { loginCdp } from "../../tools/recorder/lumine2/login-cdp.mjs";
const env = loadEnv();
const b = await chromium.connectOverCDP(`http://127.0.0.1:${env.port}`, { timeout: 15000 });
const ps = b.contexts()[0].pages().filter((p) => !p.isClosed() && !p.url().startsWith("devtools://"));
const page = ps[ps.length - 1];
const r = await loginCdp(page, env.RN_USER, env.RN_PASSWORD);
console.log("[login-original]", JSON.stringify(r).slice(0, 260));
await b.close().catch(() => {});
process.exit(r.ok ? 0 : 2);
