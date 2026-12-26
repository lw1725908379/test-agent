#!/usr/bin/env node
/**
 * watchdog-supervisor：看门狗进程守护（自动重启 + 心跳卡死检测）。
 *
 * 用法：node test/runner/watchdog-supervisor.mjs
 * 行为：
 *   - 拉起 `node test/runner/watchdog.mjs`，异常退出 3s 后自动重启；
 *   - 监控 `.runs/watchdog/state.json` 的 updatedAt：超过阈值未更新视为卡死，杀树重启；
 *   - 单实例锁 `.runs/watchdog/supervisor.lock`，日志 `.runs/watchdog/supervisor.log`；
 *   - 日志/状态不含凭据，不直接碰 runner 队列。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, '..');
const REPO = path.resolve(TEST, '..');
const WATCH_DIR = path.join(REPO, '.runs', 'watchdog');
const STATE_FILE = path.join(WATCH_DIR, 'state.json');
const LOG_FILE = path.join(WATCH_DIR, 'supervisor.log');
const LOCK_FILE = path.join(WATCH_DIR, 'supervisor.lock');
const WATCHDOG = path.join(HERE, 'watchdog.mjs');
const HEARTBEAT_STALE_MS = Number(process.env.RN_WATCHDOG_STALE_MS || 120_000);
const RESTART_DELAY_MS = Number(process.env.RN_WATCHDOG_RESTART_DELAY_MS || 3_000);
const CHECK_MS = Number(process.env.RN_WATCHDOG_SUPERVISOR_CHECK_MS || 15_000);

fs.mkdirSync(WATCH_DIR, { recursive: true });
const nowIso = () => new Date().toISOString();
const log = (...args) => {
  const line = `${nowIso()} [supervisor] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* ignore */ }
};
const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

// 单实例
if (fs.existsSync(LOCK_FILE)) {
  const cur = readJson(LOCK_FILE, null);
  if (cur?.pid && cur.pid !== process.pid && pidAlive(cur.pid)) {
    console.error(`[supervisor] already running pid=${cur.pid}`);
    process.exit(1);
  }
  try { fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ }
}
fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: nowIso() }));

let child = null;
let childStartedAt = 0;
let stopping = false;
let restartTimer = null;

function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGTERM');
  } catch { /* ignore */ }
}

function spawnWatchdog(reason = 'start') {
  if (stopping) return;
  const out = fs.openSync(path.join(WATCH_DIR, 'daemon.log'), 'a');
  try {
    child = spawn(process.execPath, [WATCHDOG], {
      cwd: REPO,
      env: { ...process.env },
      stdio: ['ignore', out, out],
      windowsHide: true,
    });
  } finally {
    try { fs.closeSync(out); } catch { /* ignore */ }
  }
  childStartedAt = Date.now();
  log(`spawn watchdog pid=${child.pid} reason=${reason}`);
  child.on('exit', (code, signal) => {
    log(`watchdog exited pid=${child?.pid || '-'} code=${code} signal=${signal || '-'}`);
    child = null;
    if (stopping) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => spawnWatchdog(`auto-restart-after-exit`), RESTART_DELAY_MS);
  });
  child.on('error', (error) => {
    log(`watchdog spawn error: ${String(error?.message || error).slice(0, 200)}`);
    child = null;
    if (stopping) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => spawnWatchdog('auto-restart-after-error'), RESTART_DELAY_MS);
  });
}

const check = setInterval(() => {
  if (stopping) return;
  if (!child || !pidAlive(child.pid)) return;
  const age = Date.now() - childStartedAt;
  if (age < 45_000) return; // 启动宽限
  let stateMtime = 0;
  try { stateMtime = fs.statSync(STATE_FILE).mtimeMs; } catch { stateMtime = 0; }
  const staleMs = stateMtime ? Date.now() - stateMtime : age;
  if (staleMs > HEARTBEAT_STALE_MS) {
    log(`watchdog heartbeat stale ${Math.round(staleMs / 1000)}s > ${Math.round(HEARTBEAT_STALE_MS / 1000)}s pid=${child.pid} -> kill/restart`);
    killTree(child.pid);
  }
}, CHECK_MS);

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  clearInterval(check);
  if (restartTimer) clearTimeout(restartTimer);
  if (child?.pid) killTree(child.pid);
  try { if (readJson(LOCK_FILE, null)?.pid === process.pid) fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ }
  log(`stopped signal=${signal}`);
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('exit', () => { try { if (readJson(LOCK_FILE, null)?.pid === process.pid) fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ } });

log(`supervisor start pid=${process.pid} staleMs=${HEARTBEAT_STALE_MS} checkMs=${CHECK_MS}`);
spawnWatchdog('initial');
