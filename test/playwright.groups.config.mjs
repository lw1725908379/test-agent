/**
 * 分组跑测配置：与主配置同源，但**不跑 globalSetup**。
 *
 * 为什么：globalSetup → preflight-session 每次 invocation 都会
 *   ① 按 authSource 做 auth-reset（.env.local 设了 RN_COOKIE 时会回干净登录页再注入 cookie）
 *   ② spawn 一个 rn-watchdog（--minutes=180，detached）
 * 分组跑 3 次就会 3 次踢出场景 + 3 个 watchdog。
 * 因此：preflight 由 orchestrator（scripts/run-all-groups.mjs）只跑一次，本配置不再重复。
 */
import base from "./playwright.config.mjs";

const cfg = { ...base, testIgnore: ["registry.spec.mjs"] };
delete cfg.globalSetup;
export default cfg;
