#!/usr/bin/env node
/**
 * keep-chrome：常驻守护（后台任务运行），保证 9380 上的游戏浏览器一直活着。
 *
 * 为什么需要：`launch-game-chrome.mjs` 用 `chromium.launchPersistentContext` 托管浏览器，
 * 该进程就是浏览器宿主（SIGTERM → context.close() → Chrome 退出）。前台命令结束时进程树会被回收，
 * 所以必须在**常驻后台任务**里跑 launcher，浏览器才不会随命令结束而消失。
 *
 * 行为：
 *   1. 每 5s 探一次 CDP；活着就心跳。
 *   2. 不活且没有 launcher 子进程 → 拉起 launcher（子进程），等 CDP。
 *   3. launcher 退出 → 记录并重拉（最多 --max-restarts 次）。
 *   4. 日志写 recording/reports/keep-chrome.log（追加）。
 *
 * 用法：node scripts/keep-chrome.mjs [--minutes=180] [--max-restarts=5]
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../env.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_DIR = path.resolve(HERE, "..");
const REPO = path.resolve(TEST_DIR, "..");
const LOG = path.join(REPO, "recording", "reports", "keep-chrome.log");
fs.mkdirSync(path.dirname(LOG), { recursive: true });

const argOf = (n, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
// 统一走 test/.env.local（迁移 rn-test 后不再回落到旧域名）
const ENV = (() => { try { return loadEnv(); } catch { return null; } })();
const PORT = Number(process.env.RN_CDP_PORT || ENV?.port || 9380);
const PROFILE = ENV?.RN_PROFILE || process.env.RN_PROFILE || ".chrome-profiles/RN-SESSION";
const URL_BASE = ENV?.RN_BASE_URL || process.env.RN_BASE_URL || "https://rn-test.zaohua.top/game";
const MINUTES = Number(argOf("minutes", 240));
const MAX_RESTARTS = Number(argOf("max-restarts", 5));
// 启动后自动点「出发」进州服（headless 新起会停在主菜单，用例前置会拿不到 lobby）；
// RN_ENTER=0 可关闭（例如只想停在主菜单截图）
const ENTER = String(process.env.RN_ENTER ?? "1").trim() !== "0";
// 默认后台无窗口；RN_HEADLESS=0 回退有头（排查渲染差异/需要看画面时）
const HEADLESS = String(process.env.RN_HEADLESS ?? "1").trim() !== "0";
const LAUNCHER = path.join(REPO, "tools/recorder/lumine2/launch-game-chrome.mjs");

const log = (o) => {
  const line = JSON.stringify({ at: new Date().toISOString(), ...o });
  fs.appendFileSync(LOG, line + "\n");
  console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpUp() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(2500) });
    return res.ok;
  } catch {
    return false;
  }
}

let child = null;
let restarts = 0;
let downSince = 0;

/** launcher 卡住（child 在但 CDP 长时间不通）时整树杀掉，交给下一轮重拉。 */
function killTree(pid) {
  try { spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" }); } catch { /* ignore */ }
}

function launch(reason) {
  if (child) return;
  log({ ev: "launch", reason, port: PORT, profile: PROFILE });
  child = spawn(process.execPath, [
    LAUNCHER,
    `--profile=${PROFILE}`,
    `--cdp-port=${PORT}`,
    "--viewport=1920x1080",
    `--url=${URL_BASE}`,
    ...(ENTER ? ["--enter"] : []),
    ...(HEADLESS ? ["--headless"] : []),
  ], { cwd: REPO, stdio: ["ignore", "ignore", "ignore"] });
  child.on("exit", (code, signal) => {
    log({ ev: "launcher-exit", code, signal: signal ?? null });
    child = null;
  });
  child.on("error", (e) => log({ ev: "launcher-error", err: String(e?.message ?? e).slice(0, 160) }));
}

const startedAt = Date.now();
const until = startedAt + MINUTES * 60_000;
log({ ev: "start", port: PORT, minutes: MINUTES, launcher: path.relative(REPO, LAUNCHER) });

let beats = 0;
while (Date.now() < until) {
  const up = await cdpUp();
  beats += 1;
  if (beats % 6 === 0) log({ ev: "heartbeat", up, child: Boolean(child), restarts, ms: Date.now() - startedAt });
  if (up) {
    downSince = 0;
    if (!child) log({ ev: "alive-external", note: "CDP 已有监听（launcher 不在本进程树内）" });
    await sleep(5000);
    continue;
  }
  if (child) {
    // launcher 在跑但 CDP 还没起：正常启动给 60s；超时视为宿主卡死，杀树重拉
    if (!downSince) downSince = Date.now();
    if (Date.now() - downSince > 60_000) {
      log({ ev: "child-hung", pid: child.pid, ms: Date.now() - downSince });
      killTree(child.pid);
      child = null;
      downSince = 0;
      await sleep(1000);
      continue;
    }
    await sleep(5000);
    continue;
  }
  if (restarts >= MAX_RESTARTS) {
    log({ ev: "give-up", restarts });
    process.exit(3);
  }
  restarts += 1;
  launch(restarts === 1 ? "initial" : `restart#${restarts}`);
  for (let i = 0; i < 60; i += 1) {
    await sleep(2000);
    if (await cdpUp()) { log({ ev: "ready", ms: Date.now() - startedAt, restarts }); break; }
  }
}

log({ ev: "stop", reason: "minutes-elapsed", restarts });
process.exit(0);
