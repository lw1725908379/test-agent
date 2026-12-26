#!/usr/bin/env node
/**
 * local-bg-supervisor：本地隔离后台跑测常驻守护（用户会话运行，headless Chrome 保留 GPU）。
 *
 * 职责：
 *  - 监控隔离实例 runner（默认 gap-p3 :8791）与 CDP（默认 :9391）；任一不可用则 stop→start 自动拉起；
 *  - 每轮执行 `instance-runner sync --instance=<name> --only-passed`，仅把全 passed + steps/shots 非空的 run 同步到共享/前端；
 *  - 维护本地待跑清单 `.runs/local-bg-state.json`：本地队列空时按清单续投 1 条 `POST /api/queue`，完成后记录状态（不无限重试失败项）；
 *  - 单实例锁 `.runs/local-bg-supervisor.lock`；日志 `.runs/local-bg-supervisor.log`；不打印凭据、不动共享 `/api/queue` 与前端。
 *
 * 启动：node test/scripts/local-bg-supervisor.mjs
 * 计划任务：RnLocalBg（ONLOGON，用户会话）；或 supervisor 进程脱离启动。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, "..");
const REPO = path.resolve(TEST, "..");

const INSTANCE = process.env.RN_LOCAL_BG_INSTANCE || "gap-p3";
const ACCOUNT = process.env.RN_LOCAL_BG_ACCOUNT || "rn_qa_212";
const CDP = Number(process.env.RN_LOCAL_BG_CDP || 9391);
const PORT = Number(process.env.RN_LOCAL_BG_PORT || 8791);
const POLL_MS = Number(process.env.RN_LOCAL_BG_POLL_MS || 15_000);
const RUNS_DIR = path.join(REPO, ".runs");
const STATE_FILE = path.join(RUNS_DIR, "local-bg-state.json");
const LOG_FILE = path.join(RUNS_DIR, "local-bg-supervisor.log");
const LOCK_FILE = path.join(RUNS_DIR, "local-bg-supervisor.lock");
const HOME = path.join(RUNS_DIR, "instances", INSTANCE);
const DB_FILE = path.join(HOME, "runner", "tasks.db");

fs.mkdirSync(RUNS_DIR, { recursive: true });
const nowIso = () => new Date().toISOString();
const log = (...args) => {
  const line = `${nowIso()} [local-bg] ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`;
  try { fs.appendFileSync(LOG_FILE, line + "\n"); } catch { /* ignore */ }
  try { console.log(line); } catch { /* ignore */ }
};
const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2)); };
const pidAlive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shortOf = (s) => String(s || "").replace(/^ROW-/i, "").toUpperCase();

// 单实例锁
if (fs.existsSync(LOCK_FILE)) {
  const cur = readJson(LOCK_FILE, null);
  if (cur?.pid && cur.pid !== process.pid && pidAlive(cur.pid)) {
    console.error(`[local-bg] already running pid=${cur.pid}`);
    process.exit(1);
  }
}
fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: nowIso(), instance: INSTANCE }));

// Operator 凭据仅内存注入（test/.env.local 的 RN_USER/RN_PASSWORD；不打印/不落盘）
if (!process.env.RN_GM_OPERATOR_USER && !process.env.RN_ADMIN_USER) {
  try {
    const envMap = {};
    const f = path.join(TEST, ".env.local");
    for (const line of fs.readFileSync(f, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) envMap[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    if (envMap.RN_USER && envMap.RN_PASSWORD && envMap.RN_USER !== ACCOUNT) {
      process.env.RN_GM_OPERATOR_USER = envMap.RN_USER;
      process.env.RN_GM_OPERATOR_PASSWORD = envMap.RN_PASSWORD;
      log(`operator proxy enabled (${envMap.RN_USER} -> ${ACCOUNT})`);
    }
  } catch { /* ignore */ }
}

function runInstance(args, timeout = 120_000) {
  const r = spawnSync(process.execPath, [path.join(TEST, "scripts", "instance-runner.mjs"), ...args], {
    cwd: REPO, env: process.env, encoding: "utf8", timeout,
  });
  const out = ((r.stdout || "") + (r.stderr || "")).trim().replace(/\s+/g, " ").slice(-400);
  return { ok: r.status === 0, status: r.status, out };
}

async function httpOk(url, timeoutMs = 3000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return r.ok;
  } catch { return false; }
}

async function checkHealth() {
  const [runnerOk, cdpOk] = await Promise.all([
    httpOk(`http://127.0.0.1:${PORT}/api/health`),
    httpOk(`http://127.0.0.1:${CDP}/json/version`),
  ]);
  return { runnerOk, cdpOk };
}

function allGapSpecs() {
  const pm = readJson(path.join(REPO, ".runs", "gap-orchestrator", "pm-status.json"), null);
  const ids = [];
  for (const row of pm?.rows || []) {
    const id = row?.specId;
    if (!id) continue;
    const f = path.join(TEST, "specs", `${id}.spec.mjs`);
    if (!fs.existsSync(f)) continue;
    const src = fs.readFileSync(f, "utf8");
    if (src.includes("stub: true") || src.includes("细动作未工程化")) continue;
    ids.push(shortOf(id));
  }
  return [...new Set(ids)];
}

function readLocalDb(currentShort = null) {
  if (!fs.existsSync(DB_FILE)) return null;
  let db;
  try {
    db = new DatabaseSync(DB_FILE);
    db.exec("PRAGMA busy_timeout=3000");
    const q = db.prepare("SELECT status, COUNT(*) c FROM run_queue GROUP BY status").all();
    const active = db.prepare("SELECT r.id, r.status, group_concat(c.case_id) cases FROM runs r JOIN run_cases c ON c.run_id=r.id WHERE r.status='running' GROUP BY r.id").all();
    const queuedCount = Number(q.find((x) => x.status === "queued")?.c || 0);
    const runningCount = Number(q.find((x) => x.status === "running")?.c || 0);
    const doneCases = new Set(db.prepare("SELECT DISTINCT c.case_id FROM run_cases c JOIN runs r ON r.id=c.run_id WHERE r.status <> 'running' AND r.finished_at IS NOT NULL").all().map((x) => shortOf(x.case_id)));
    const queuedCases = new Set();
    for (const row of db.prepare("SELECT ids_json, status FROM run_queue WHERE status IN ('queued','running')").all()) {
      try { for (const id of JSON.parse(row.ids_json || "[]")) queuedCases.add(shortOf(id)); } catch { /* ignore */ }
    }
    const latestForCurrent = currentShort
      ? db.prepare("SELECT c.case_id, c.status cs, r.status rs, r.id run_id, r.finished_at FROM run_cases c JOIN runs r ON r.id=c.run_id WHERE c.case_id=? ORDER BY r.started_at DESC LIMIT 1").get(`ROW-${currentShort}`) || null
      : null;
    return { queuedCount, runningCount, active, doneCases, queuedCases, latestForCurrent };
  } catch (e) {
    try { db?.close(); } catch { /* ignore */ }
    return { error: String(e?.message ?? e).slice(0, 160) };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

function readLocalSignals() {
  if (!fs.existsSync(DB_FILE)) return { activeRuns: 0, staleActive: false, envFail: false, hits: [] };
  let db;
  try {
    db = new DatabaseSync(DB_FILE);
    db.exec("PRAGMA busy_timeout=3000");
    const active = db.prepare("SELECT r.id, r.started_at FROM runs r WHERE r.status='running'").all();
    const staleActive = active.some((r) => Date.now() - Number(r.started_at || 0) > 600_000);
    const recent = db.prepare("SELECT r.id, r.status FROM runs r WHERE r.status <> 'running' AND r.finished_at IS NOT NULL ORDER BY r.started_at DESC LIMIT 5").all();
    const hits = [];
    for (const r of recent) {
      const f = path.join(HOME, "runner", "runs", String(r.id), "run.log");
      if (!fs.existsSync(f)) continue;
      try {
        const txt = fs.readFileSync(f, "utf8");
        if (/网络连接已断开|重连失败|pending-heartbeat|client-loading|travel.go-rejected|session-kicked|reconnect failed/i.test(txt)) hits.push({ runId: r.id, status: r.status });
      } catch { /* ignore */ }
    }
    return { activeRuns: active.length, staleActive, envFail: hits.length >= 2, hits };
  } catch (e) {
    return { activeRuns: 0, staleActive: false, envFail: false, hits: [], error: String(e?.message ?? e).slice(0, 120) };
  } finally {
    try { db?.close(); } catch { /* ignore */ }
  }
}

function loadState(local) {
  let st = readJson(STATE_FILE, null);
  if (!st || st.instance !== INSTANCE || !Array.isArray(st.pending)) {
    const done = local?.doneCases || new Set();
    const queued = local?.queuedCases || new Set();
    const pending = allGapSpecs().filter((id) => !done.has(id) && !queued.has(id));
    st = { instance: INSTANCE, account: ACCOUNT, port: PORT, cdp: CDP, pending, current: st?.current || null, completed: st?.completed || {}, updatedAt: nowIso() };
    saveState(st);
    log(`state initialized pending=${pending.length} done=${done.size} queued=${queued.size}`);
  }
  return st;
}

function saveState(st) {
  st.updatedAt = nowIso();
  writeJson(STATE_FILE, st);
}

async function enqueueNext(st) {
  if (st.current || !st.pending.length) return false;
  const short = st.pending.shift();
  st.current = { short, at: nowIso() };
  saveState(st);
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/queue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [short], taskName: `本地后台续跑 ROW-${short}`, trigger: "local-bg-supervisor", priority: 100 }),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json().catch(() => null);
    if (j?.ok) {
      log(`enqueued ROW-${short} (pending left ${st.pending.length})`);
      return true;
    }
    log(`enqueue ROW-${short} failed status=${r.status} error=${j?.error || ""}`);
    st.current = null;
    st.pending.unshift(short);
    saveState(st);
    return false;
  } catch (e) {
    log(`enqueue ROW-${short} error ${String(e?.message ?? e).slice(0, 120)}`);
    st.current = null;
    st.pending.unshift(short);
    saveState(st);
    return false;
  }
}

let lastSyncOut = "";
let lastIdleLog = 0;
let lastHealthFailLog = 0;
let lastDeferLog = 0;
let lastSessionRefresh = 0;

async function tick() {
  const h = await checkHealth();
  const sig = readLocalSignals();
  if (!h.runnerOk || !h.cdpOk) {
    const now = Date.now();
    // 有活跃 run 时推迟重启，避免把进行中的用例打断成 aborted（#118 Top10-2：11:59:15 重启曾致 ROW-315 aborted）
    if (sig.activeRuns > 0 && !sig.staleActive) {
      if (now - lastDeferLog > 60_000) {
        log(`health FAIL but active runs=${sig.activeRuns} -> defer restart to avoid aborting in-flight tests`);
        lastDeferLog = now;
      }
      return;
    }
    if (now - lastHealthFailLog > 60_000) {
      log(`health FAIL runner=${h.runnerOk} cdp=${h.cdpOk} active=${sig.activeRuns} stale=${sig.staleActive} -> restart ${INSTANCE}`);
      lastHealthFailLog = now;
    }
    runInstance(["stop", `--instance=${INSTANCE}`], 40_000);
    await sleep(1_000);
    const r = runInstance(["start", `--instance=${INSTANCE}`, `--account=${ACCOUNT}`, `--cdp=${CDP}`, `--port=${PORT}`, "--agent=local-bg-supervisor", "--headless"], 120_000);
    log(`restart ${INSTANCE} ${r.ok ? "ok" : "FAIL"} ${r.out.slice(-240)}`);
    await sleep(3_000);
    return;
  }
  // realm 连接/重连 notice 或反复心跳超时：runner/CDP 端口健康但会话已断；空闲窗口做一次 session 刷新（10 分钟节流）
  if (sig.envFail && sig.activeRuns === 0 && Date.now() - lastSessionRefresh > 600_000) {
    log(`realm disconnect signals hits=${sig.hits.length} runs=${sig.hits.map((x) => x.runId).join(",")} -> session refresh restart ${INSTANCE}`);
    const r = runInstance(["restart", `--instance=${INSTANCE}`], 120_000);
    log(`session refresh ${INSTANCE} ${r.ok ? "ok" : "FAIL"} ${r.out.slice(-240)}`);
    lastSessionRefresh = Date.now();
    await sleep(3_000);
    return;
  }
  const sync = runInstance(["sync", `--instance=${INSTANCE}`, "--only-passed"], 60_000);
  const syncOut = sync.out.replace(/\s+/g, " ");
  if (syncOut && syncOut !== lastSyncOut) {
    log(`sync: ${syncOut.slice(-260)}`);
    lastSyncOut = syncOut;
  }
  const preState = readJson(STATE_FILE, null);
  const local = readLocalDb(preState?.current?.short || null);
  if (!local || local.error) {
    log(`local db unavailable: ${local?.error || "missing"}`);
    return;
  }
  const st = loadState(local);
  // 当前任务完成：本地队列无 queued/running 且当前 case 已有 finished run
  if (st.current && local.queuedCount === 0 && local.runningCount === 0) {
    const latest = local.latestForCurrent;
    if (latest && latest.rs !== "running" && latest.finished_at) {
      const prev = st.completed[st.current.short];
      st.completed[st.current.short] = { status: latest.rs || latest.cs, caseStatus: latest.cs, runId: latest.run_id, at: nowIso() };
      log(`done ROW-${st.current.short}: ${latest.rs || latest.cs} run=${latest.run_id}`);
      st.current = null;
      saveState(st);
    }
  }
  if (local.queuedCount === 0 && local.runningCount === 0) {
    if (st.current) return; // 等 runner 消费刚入队的项/落库
    if (st.pending.length) {
      await enqueueNext(st);
    } else if (Date.now() - lastIdleLog > 300_000) {
      lastIdleLog = Date.now();
      log("idle: pending=0, waiting for new worklist/spec edits");
    }
  }
}

log(`start pid=${process.pid} instance=${INSTANCE} account=${ACCOUNT} port=${PORT} cdp=${CDP} poll=${POLL_MS}ms`);
for (;;) {
  try { await tick(); }
  catch (e) { log(`tick error ${String(e?.message ?? e).slice(0, 160)}`); }
  await sleep(POLL_MS);
}
