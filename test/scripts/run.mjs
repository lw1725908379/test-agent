#!/usr/bin/env node
/**
 * run.mjs —— 一条命令跑测（默认读 test/.env.local）。
 *
 * 顺序：确保浏览器（必要时拉起）→ 前置 preflight（登录/guard/watchdog/输入健康）
 *       → 跑前清场（面板 + 假 loading）→ 编排跑测（run-all-groups）。
 *
 * 用法：
 *   node scripts\run.mjs                        # 全量（B→A→C）
 *   node scripts\run.mjs --ids=110,114,120      # 点对点（场景按 id 自动推断，先 travel-go 到位）
 *   node scripts\run.mjs --group=B              # 只跑 B 组
 *   node scripts\run.mjs --scene=roam --ids=040 # 显式指定场景（覆盖推断；:pin 已忽略）
 *   node scripts\run.mjs --plan                  # 只打印阶段/顺序（不启动浏览器）
 *   node scripts\run.mjs --strict                # 任何 skip 都判失败（0 skip 目标）
 *   node scripts\run.mjs --debug                 # RN_DEBUG=1：序章/动作类走弱断言，先保证走到/交互/离开
 *   node scripts\run.mjs --serve                # 只保证浏览器常驻（前台挂着，Ctrl+C 结束）
 *   node scripts\run.mjs --preflight-only       # 只跑前置
 *   node scripts\run.mjs --no-preflight         # 复用已就绪环境（跳过前置）
 *   node scripts\run.mjs --no-browser           # 不拉起浏览器（假定已就绪）
 *
 * 登录：**只认 token**（test/.env.local 的 RN_SESSION_TOKEN，或 test/.session/game-session.json）。
 * token 缺失/过期会直接退出并提示替换配置；不提供 UI 登录，也不自动调登录 API。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, "..");
const REPO = path.resolve(TEST, "..");

const argOf = (name, def) => {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf("=");
  return eq < 0 ? true : hit.slice(eq + 1);
};

const env = loadEnv();
const PORT = env.port;
const SERVE = argOf("serve", false) === true;
const NO_BROWSER = argOf("no-browser", false) === true;
const NO_PREFLIGHT = argOf("no-preflight", false) === true;
const PREFLIGHT_ONLY = argOf("preflight-only", false) === true;
const PLAN = argOf("plan", false) === true;
const STRICT = argOf("strict", false) === true;
const DEBUG = argOf("debug", false) === true;
const IDS = String(argOf("ids", ""));
const GROUP = String(argOf("group", ""));
const SCENE = String(argOf("scene", ""));
// 显式传 --scene=（空串）= 不切场景；由用例自己 reset/travel（selfScene）
const SCENE_GIVEN = process.argv.some((a) => a === "--scene" || a.startsWith("--scene="));
const BATCH = String(argOf("batch", `run-${new Date().toISOString().replace(/[:.]/g, "-")}`));

const log = (o) => console.log(typeof o === "string" ? o : JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (argOf("login", false) === true) {
  log("[run] UI 登录已停用：请在 test/.env.local 配置 RN_SESSION_TOKEN（或更新 test/.session/game-session.json）");
  process.exit(5);
}

async function cdpUp() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch {
    return false;
  }
}

function run(script, args = [], { env: extraEnv = {}, inherit = false } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: TEST,
    encoding: "utf8",
    stdio: inherit ? "inherit" : "pipe",
    env: { ...process.env, ...extraEnv },
  });
  if (!inherit) {
    if (r.stdout) process.stdout.write(r.stdout);
    if (r.stderr) process.stderr.write(r.stderr);
  }
  return r;
}

/* ---------- 1) 浏览器 ---------- */
async function ensureBrowser() {
  if (await cdpUp()) { log(`[run] 浏览器已在 :${PORT}`); return true; }
  // CDP 可能只是瞬时超时（浏览器忙/页面重载）：重试几次，避免误判后另起 launcher 导致双实例互杀
  for (let i = 0; i < 3; i += 1) {
    await sleep(2000);
    if (await cdpUp()) { log(`[run] 浏览器已在 :${PORT}（探测重试 ${i + 1}）`); return true; }
  }
  if (NO_BROWSER) { log(`[run] :${PORT} 无浏览器，且指定了 --no-browser`); return false; }
  log(`[run] 拉起 launcher（${env.RN_BASE_URL}）…`);
  // 跑测默认无头（用户要求不要有头模式）；仅显式 RN_HEADLESS=0 才回退有头排查。
  const headless = String(process.env.RN_HEADLESS ?? "").trim() !== "0";
  // 无头下用更小视口 + DPR=1 降低 WebGL 渲染压力，避免主线程饿死导致场景连接断开。
  const viewport = headless ? String(process.env.RN_HEADLESS_VIEWPORT || "960x540") : "1920x1080";
  const child = spawn(process.execPath, [
    path.join(REPO, "tools/recorder/lumine2/launch-game-chrome.mjs"),
    `--profile=${env.RN_PROFILE}`, `--cdp-port=${PORT}`, `--viewport=${viewport}`, `--url=${env.RN_BASE_URL}`,
    ...(String(process.env.RN_ENTER ?? "1").trim() !== "0" ? ["--enter"] : []),
    ...(headless ? ["--headless"] : []),
  ], { cwd: REPO, detached: true, stdio: "ignore" });
  child.unref();
  for (let i = 0; i < 90; i += 1) {
    await sleep(1000);
    if (await cdpUp()) { log(`[run] 浏览器就绪（${i + 1}s）`); return true; }
  }
  log("[run] 浏览器 90s 内未就绪（看 recording/reports/keep-chrome.log 或手动起 keep-chrome）");
  return false;
}

/* ---------- 2) 前置 ---------- */
function bootstrapSession() {
  const r = run(path.join(TEST, "scripts", "session-bootstrap.mjs"));
  const lines = String(r.stdout || "").trim().split("\n").filter(Boolean);
  let info = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try { info = JSON.parse(lines[i]); break; } catch { /* 继续找最后一段 JSON */ }
  }
  if (info) log(`[run] session-bootstrap ${JSON.stringify({ ok: info.ok, steps: info.steps, reason: info.reason })}`);
  if (info?.reason === "session-conflict") {
    log(`[run] 账号在其他位置登录（${info.accountBan?.title ?? "登录已失效"}：${info.accountBan?.body ?? ""}），本次跑测停止`);
  }
  return { r, info };
}

function preflight() {
  if (NO_PREFLIGHT) { log("[run] 跳过前置（--no-preflight）"); return true; }
  log("[run] 前置 preflight …");
  const r = run(path.join(TEST, "run-global-setup.mjs"));
  if (r.status === 0) { log("[run] 前置 OK"); return true; }
  const text = String(r.stdout || "") + String(r.stderr || "");
  if (/login-required|unauthenticated|401/.test(text)) {
    log("[run] 前置失败：token 可能已过期或未配置；请更新 test/.env.local 的 RN_SESSION_TOKEN（或 test/.session/game-session.json）后重跑");
  } else {
    log(`[run] 前置失败（exit=${r.status}）；先检查页面/服务端状态（登录只认 token，已停用 UI 登录）`);
  }
  return false;
}

/* ---------- 3) 清场 ---------- */
function tidy() {
  const r = run(path.join(TEST, "scripts/close-panels.mjs"));
  if (r.status !== 0) log(`[run] 清场非零退出（exit=${r.status}），继续`);
  return true;
}

/* ---------- 4) 跑测 ---------- */
function runSuite() {
  const args = [`--batch=${BATCH}`, "--skip-preflight"];
  if (IDS) args.push(`--ids=${IDS}`);
  if (GROUP) args.push(`--only=${GROUP}`);
  if (SCENE_GIVEN) args.push(`--scene=${SCENE}`);
  if (STRICT) args.push("--strict");
  if (DEBUG) args.push("--debug");
  log(`[run] 跑测：run-all-groups ${args.join(" ")}`);
  const r = run(path.join(TEST, "scripts/run-all-groups.mjs"), args, { inherit: true });
  return r.status ?? 1;
}

/* ---------- main ---------- */
(async () => {
  log(`[run] 环境 ${env.RN_BASE_URL} · 端口 ${PORT} · 账号 ${env.RN_USER ? "已配置" : "未配置"}`);

  if (PLAN) {
    const args = ["--plan", `--batch=${BATCH}`];
    if (IDS) args.push(`--ids=${IDS}`);
    if (GROUP) args.push(`--only=${GROUP}`);
    if (SCENE_GIVEN) args.push(`--scene=${SCENE}`);
    const r = run(path.join(TEST, "scripts/run-all-groups.mjs"), args, { inherit: true });
    process.exit(r.status ?? 0);
  }

  const up = await ensureBrowser();
  if (!up && !NO_BROWSER) process.exit(2);

  if (SERVE) {
    log("[run] --serve：浏览器已就绪，前台常驻（Ctrl+C 结束）");
    for (;;) {
      await sleep(15_000);
      if (!(await cdpUp())) log("[run] 警告：CDP 已断（浏览器被关闭）");
    }
  }

  // 上一轮失败/结束可能留着商店/对话/菜单面板：preflight 会判输入不健康，先清场
  tidy();
  // 登录只认 token：session-bootstrap 注入 RN_SESSION_TOKEN / bundle；缺失或过期直接提示替换配置
  const boot = bootstrapSession();
  const reason = boot.info?.reason ?? null;
  const hasSeed = (boot.info?.steps || []).some((s) => String(s).startsWith("seed:ok"));
  if (reason === "no-page" || reason === "page-not-ready") {
    log("[run] 浏览器已启动但没有游戏页/页面未就绪：请重跑（启动器可能还在开页），不要误判为 token 问题");
    process.exit(3);
  }
  if (reason === "token-expired") {
    log("[run] token 已过期：请更新 test/.env.local 的 RN_SESSION_TOKEN（或 test/.session/game-session.json）后重跑");
    process.exit(5);
  }
  if (reason === "token-invalid" || reason === "session-kicked") {
    log("[run] token 已失效（可能被顶号/注销）：请更新 test/.env.local 的 RN_SESSION_TOKEN（或 test/.session/game-session.json）后重跑");
    process.exit(5);
  }
  if (reason === "token-missing" || reason === "login-required" || !hasSeed) {
    log("[run] 没有可用 token：请在 test/.env.local 配置 RN_SESSION_TOKEN（或更新 test/.session/game-session.json）后重跑");
    process.exit(5);
  }
  if (reason === "session-conflict") {
    log("[run] 账号在其他位置登录（另一会话在线）；先关闭其他浏览器/agent 后再跑");
    process.exit(4);
  }
  if (!boot.info?.ok) {
    log("[run] 页面未就绪（token 已注入但大厅/场景不可用）；先检查页面状态");
    process.exit(3);
  }
  // bootstrap 点「出发」后可能弹「七日戒严收网通告」，清场后再 preflight
  tidy();
  if (!preflight()) process.exit(3);
  // preflight 登录成功后刷新 session bundle，后续浏览器重启免登录
  run(path.join(TEST, "scripts", "save-session.mjs"));
  if (PREFLIGHT_ONLY) { log("[run] --preflight-only 完成"); process.exit(0); }

  tidy();
  const code = runSuite();
  process.exit(code);
})().catch((e) => {
  log(`[run] 异常：${String(e?.message ?? e).slice(0, 200)}`);
  process.exit(1);
});
