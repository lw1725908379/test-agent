#!/usr/bin/env node
/**
 * RED NAME 移动端（Android）平台跑测服务。
 *
 * 参考 PC 本地 runner（test/runner/server.mjs）的成熟 API 契约与数据模型，但独立进程、
 * 独立端口、独立 SQLite/队列/定时任务/运行目录，不读写 test/runner 及其数据：
 *   - 单机单设备/单账号串行；SQLite 归档 runs/run_cases，run_queue 支持排队；
 *   - 用例目录扫描 android/specs（元数据覆盖 android/runner/cases.json），默认只暴露
 *     跑测通过（casesMode=passed）或显式 alwaysShow 的脚本；
 *   - 执行层：spawn Playwright（playwright.android.config.mjs），RN_ANDROID_RUN_ID 与 run id 一致；
 *   - 结果层：读取同次 run 的 report.json / result.json，映射到前端统一字段；无结果不判通过；
 *   - 平台字段：所有 run/case/queue/schedule 带 platform=android，run id 以 android- 开头；
 *   - 与 PC runner 一致的路由形状：/api/health、/api/cases、/api/cases/stream、/api/runs、
 *     /api/runs/stream、/api/runs/:id、/api/runs/:id/{log,shot,stream,download,interrupt}、
 *     /api/queue、/api/schedules。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { StringDecoder } from 'node:string_decoder';
import { loadEffectiveConfig, configToEnv } from '../framework/device-config.mjs';
import { cosReadEnabled, cosOpenStream, cosGetBuffer, cosErrorInfo } from './cos-store.mjs';
import { evaluateFrontendRows, evaluateResult, loadContractForCase } from '../tools/check-frontend-display.mjs';
import { evaluateGameFootage } from '../flows/recording-gate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID = path.resolve(HERE, '..');
const PLATFORM = 'android';
const RUNS = path.join(ANDROID, '.reports', 'runs');
const STATE_DIR = path.join(ANDROID, '.reports', 'runner');
const DB_FILE = path.join(STATE_DIR, 'android-runner.db');
const INTERRUPT = path.join(STATE_DIR, 'interrupt');
const LOCK = path.join(STATE_DIR, 'runner.lock');
const SCHEDULES_FILE = path.join(STATE_DIR, 'schedules.json');
const SETTINGS_FILE = path.join(STATE_DIR, 'settings.json');
const CASES_FILE = path.join(HERE, 'cases.json');
const SPECS_DIR = path.join(ANDROID, 'specs');
const PLAYWRIGHT_CLI = path.join(ANDROID, 'node_modules', '@playwright', 'test', 'cli.js');
const PLAYWRIGHT_CONFIG = 'playwright.android.config.mjs';
const PORT = Number(process.env.RN_ANDROID_RUNNER_PORT || 8788);
const HOST = process.env.RN_ANDROID_RUNNER_HOST || '0.0.0.0';
const JOB_TIMEOUT_MS = Number(process.env.RN_ANDROID_RUNNER_TIMEOUT_MS || 30 * 60 * 1000);
const QUEUE_ON = process.env.RN_ANDROID_QUEUE !== '0';
const QUEUE_MAX = Number(process.env.RN_ANDROID_QUEUE_MAX || 500);
const RUN_ID_RE = /^android-[a-z0-9-]{1,70}$/;
// 过程录像（与 PC 对齐）：默认开启，仅保留非 passed 用例的 run 录像；通过用例丢弃。
const VIDEO_ENABLED = process.env.RN_ANDROID_RECORD_VIDEO !== '0';
const VIDEO_KEEP_PASSED = process.env.RN_ANDROID_RECORD_PASSED === '1';
const VIDEO_BITRATE = /^\d+$/.test(String(process.env.RN_ANDROID_VIDEO_BITRATE || '')) ? String(process.env.RN_ANDROID_VIDEO_BITRATE) : '4000000';
const VIDEO_TIME_LIMIT = /^\d+$/.test(String(process.env.RN_ANDROID_VIDEO_TIME_LIMIT || '')) ? String(process.env.RN_ANDROID_VIDEO_TIME_LIMIT) : '0';
const RUN_RECORDINGS = new Map();
const FINALIZING_RUNS = new Set();

fs.mkdirSync(RUNS, { recursive: true });
fs.mkdirSync(INTERRUPT, { recursive: true });
fs.mkdirSync(STATE_DIR, { recursive: true });

/* ── 通用工具 ── */
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body, null, 2));
}
function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new Error('body-too-large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid-json')); }
    });
    req.on('error', reject);
  });
}

/** 写请求统一校验：必须 application/json；非法 JSON → 400、超大体 → 413（避免落到 500）。 */
async function readJsonRequest(req, res, limit = 64 * 1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    json(res, 415, { platform: PLATFORM, error: 'json-required' });
    return { error: true };
  }
  try {
    return { body: await readBody(req, limit) };
  } catch (error) {
    const tooLarge = String(error?.message || error) === 'body-too-large';
    json(res, tooLarge ? 413 : 400, { platform: PLATFORM, error: tooLarge ? 'request-too-large' : 'invalid-json' });
    return { error: true };
  }
}
function json(res, code, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': buf.length,
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(buf);
}
function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
function toMs(iso) {
  const n = Date.parse(String(iso || ''));
  return Number.isFinite(n) ? n : null;
}
function toIso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}
function killTree(pidOrProc) {
  const pid = typeof pidOrProc === 'number' ? pidOrProc : pidOrProc?.pid;
  if (!pid) return false;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGTERM');
    return true;
  } catch { return false; }
}

/* ── 单实例锁（同 PC runner：stale pid 自动清理） ── */
function releaseLock() {
  try { fs.rmSync(LOCK, { force: true }); } catch { /* ignore */ }
}
function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(LOCK, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, platform: PLATFORM, startedAt: new Date().toISOString() }));
      fs.closeSync(fd);
      process.once('exit', releaseLock);
      process.once('SIGINT', () => { releaseLock(); process.exit(0); });
      process.once('SIGTERM', () => { releaseLock(); process.exit(0); });
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') return false;
      let owner = null;
      try { owner = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* stale */ }
      if (owner?.pid && owner.pid !== process.pid && pidAlive(owner.pid)) {
        console.error(`[android-runner] another runner holds ${LOCK} pid=${owner.pid}; exiting`);
        return false;
      }
      try { fs.rmSync(LOCK, { force: true }); } catch { /* ignore */ }
    }
  }
  return false;
}
if (!acquireLock()) process.exit(1);

/* ── SQLite 归档层（与 PC 同构，独立 DB 文件） ── */
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA busy_timeout = 5000');
db.exec(`
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  batch_id TEXT,
  name TEXT,
  task_name TEXT,
  status TEXT,
  ids_json TEXT,
  total INTEGER,
  passed INTEGER,
  failed INTEGER,
  skipped INTEGER,
  started_at INTEGER,
  finished_at INTEGER,
  duration_ms INTEGER,
  log_path TEXT,
  error TEXT,
  trigger TEXT,
  pid INTEGER,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS run_cases (
  run_id TEXT,
  case_id TEXT,
  name TEXT,
  module TEXT,
  status TEXT,
  duration_ms INTEGER,
  steps_json TEXT,
  shots_json TEXT,
  error TEXT,
  PRIMARY KEY (run_id, case_id)
);
CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_cases_run ON run_cases(run_id);
CREATE TABLE IF NOT EXISTS run_queue (
  id TEXT PRIMARY KEY,
  ids_json TEXT NOT NULL,
  task_name TEXT,
  trigger TEXT,
  priority INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'queued',
  run_id TEXT,
  error TEXT,
  created_at INTEGER,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_queue_pick ON run_queue(status, priority DESC, created_at ASC);
`);

function dbUpsertRun(record) {
  db.prepare(`
    INSERT INTO runs (id, batch_id, name, task_name, status, ids_json, total, passed, failed, skipped,
                      started_at, finished_at, duration_ms, log_path, error, trigger, pid, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      status=excluded.status,
      total=excluded.total,
      passed=excluded.passed,
      failed=excluded.failed,
      skipped=excluded.skipped,
      finished_at=coalesce(excluded.finished_at, runs.finished_at),
      duration_ms=coalesce(excluded.duration_ms, runs.duration_ms),
      error=CASE WHEN excluded.error IS NULL THEN runs.error ELSE excluded.error END,
      pid=coalesce(excluded.pid, runs.pid)
  `).run(
    record.id,
    record.batchId || record.batch || record.id,
    record.name || null,
    record.taskName || null,
    record.status || 'running',
    JSON.stringify(record.ids || []),
    Number(record.total) || 0,
    Number(record.passed) || 0,
    Number(record.failed) || 0,
    Number(record.skipped) || 0,
    toMs(record.startedAt),
    toMs(record.finishedAt),
    Number(record.durationMs) || null,
    path.join(RUNS, record.id, 'run.log'),
    record.error || null,
    record.trigger || null,
    record.pid || null,
    toMs(record.startedAt) || Date.now(),
  );
}
function dbUpsertCase(runId, item) {
  db.prepare(`
    INSERT INTO run_cases (run_id, case_id, name, module, status, duration_ms, steps_json, shots_json, error)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(run_id, case_id) DO UPDATE SET
      name=excluded.name, module=excluded.module, status=excluded.status,
      duration_ms=excluded.duration_ms, steps_json=excluded.steps_json,
      shots_json=excluded.shots_json, error=excluded.error
  `).run(
    runId,
    item.id || item.caseId || '',
    item.name || null,
    item.module || null,
    item.status || 'wait',
    Number(item.durationMs) || null,
    JSON.stringify(item.steps || []),
    JSON.stringify(item.shots || []),
    item.error || null,
  );
}
function dbCases(runId) {
  return db.prepare('SELECT * FROM run_cases WHERE run_id=? ORDER BY rowid').all(runId).map((row) => ({
    id: row.case_id,
    caseId: row.case_id,
    name: row.name,
    module: row.module,
    status: row.status,
    durationMs: row.duration_ms,
    steps: JSON.parse(row.steps_json || '[]'),
    shots: JSON.parse(row.shots_json || '[]'),
    error: row.error || null,
  }));
}
function rowToRecord(row) {
  return {
    id: row.id,
    platform: PLATFORM,
    batch: row.batch_id,
    batchId: row.batch_id,
    name: row.name,
    taskName: row.task_name,
    ids: JSON.parse(row.ids_json || '[]'),
    status: row.status,
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
    durationMs: row.duration_ms,
    total: row.total,
    passed: row.passed,
    failed: row.failed,
    skipped: row.skipped,
    error: row.error || null,
    trigger: row.trigger || null,
    pid: row.pid || null,
    cases: dbCases(row.id),
  };
}
function dbGetRun(id) {
  const row = db.prepare('SELECT * FROM runs WHERE id=?').get(id);
  return row ? rowToRecord(row) : null;
}
function dbListRuns(limit = 50) {
  return db.prepare('SELECT * FROM runs ORDER BY started_at DESC, id DESC LIMIT ?').all(limit).map(rowToRecord);
}

/* ── 用例目录：扫描 android/specs + android/runner/cases.json 覆盖；只暴露跑测通过的 ── */
function readCaseOverrides() {
  const data = readJson(CASES_FILE, { cases: [] });
  const map = new Map();
  for (const item of Array.isArray(data?.cases) ? data.cases : []) {
    if (!item) continue;
    map.set(String(item.caseId || `ROW-${item.id}`), item);
  }
  return map;
}
/** 脚本开头的业务流注释（/* ... *\/ 或连续 // 行），给前端 hover 展示用。 */
function readSpecDoc(file) {
  let src = '';
  try { src = fs.readFileSync(path.join(SPECS_DIR, file), 'utf8'); } catch { return ''; }
  const lines = src.split(/\r?\n/).slice(0, 220);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line.startsWith('/*')) {
      const buf = [];
      let closed = false;
      for (let k = i; k < lines.length; k += 1) {
        buf.push(lines[k]);
        if (lines[k].includes('*/')) { closed = true; break; }
      }
      if (!closed) return '';
      const body = buf.join('\n').replace(/^\s*\/\*+/, '').replace(/\*\/\s*$/, '');
      return body.split(/\r?\n/).map((l) => l.replace(/^\s*\*\s?/, '')).join('\n').trim().slice(0, 4000);
    }
    if (line.startsWith('//') && (lines[i + 1] || '').trim().startsWith('//')) {
      const buf = [];
      for (let k = i; k < lines.length && lines[k].trim().startsWith('//'); k += 1) buf.push(lines[k].trim().replace(/^\/\/\s?/, ''));
      return buf.join('\n').trim().slice(0, 4000);
    }
  }
  return '';
}
function loadCaseCatalog() {
  const overrides = readCaseOverrides();
  let files = [];
  try {
    files = fs.readdirSync(SPECS_DIR).filter((name) => /^(?:ROW|RN)-.*\.spec\.mjs$/.test(name) && !/-tmp\.spec\.mjs$/.test(name));
  } catch { files = []; }
  const cases = [];
  for (const file of files) {
    const caseId = file.replace(/\.spec\.mjs$/, '');
    const short = caseId.replace(/^(?:ROW|RN)-/, '');
    const override = overrides.get(caseId);
    // 未在 cases.json 登记的 spec 不进平台目录。ROW-019 原子走位有意不登记（35 spec / 34 目录），
    // 若仍按短号 019 入列会覆盖 RN-019，前端点「019 执行」会跑错脚本。
    if (!override) continue;
    if (override.enabled === false || override.enabled === 'false') continue;
    const hidden = override.hidden === true || override.hidden === 'true';
    const item = {
      id: String(override.id || short),
      caseId,
      name: String(override.name || caseId).trim(),
      module: String(override.module || '移动端用例').trim(),
      scene: String(override.scene || ''),
      spec: `android/specs/${caseId}.spec.mjs`,
      doc: readSpecDoc(file),
      tags: Array.isArray(override.tags) ? override.tags : ['spec'],
      hidden,
      alwaysShow: override.alwaysShow === true || override.alwaysShow === 'true',
      platform: PLATFORM,
    };
    if (override.sourceSpec) item.sourceSpec = String(override.sourceSpec);
    cases.push(item);
  }
  cases.sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0) || a.id.localeCompare(b.id));
  return { cases, groups: [] };
}
/** 默认 passed：只返回至少跑通过一次的用例；settings.json {casesMode:'all'} 可切回全部（对齐 PC）。 */
function casesMode() {
  const cfg = readJson(SETTINGS_FILE, {});
  return cfg?.casesMode === 'all' ? 'all' : 'passed';
}
function passedCaseIds() {
  try {
    return new Set(db.prepare("SELECT DISTINCT case_id FROM run_cases WHERE status='passed'").all().map((row) => String(row.case_id)));
  } catch {
    return new Set();
  }
}
function visibleCases(catalog) {
  const base = catalog.cases.filter((item) => !item.hidden);
  if (casesMode() === 'all') return base;
  const passed = passedCaseIds();
  return base.filter((item) => item.alwaysShow || passed.has(String(item.caseId)));
}
function caseSignature(cases) {
  const text = cases.map((item) => `${item.id}|${item.name}|${item.module}|${item.scene}`).join(';');
  return `${hashText(text)}-${cases.length}`;
}
function runsSignature(runs) {
  const text = runs.map((run) => [
    run.id,
    run.status,
    run.passed,
    run.failed,
    run.skipped,
    run.total,
    (run.cases || []).map((item) => item.status).join('.'),
  ].join('|')).join(';');
  return `${hashText(text)}-${runs.length}`;
}
/** case catalog 的 id / caseId 双键索引（兼容提交 ["012-014"] 与 ["ROW-012-014"]）。 */
function caseIndex(catalog) {
  const map = new Map();
  for (const item of catalog.cases) {
    map.set(String(item.id), item);
    map.set(String(item.caseId), item);
  }
  return map;
}
function resolveIds(body, catalog = loadCaseCatalog()) {
  const raw = Array.isArray(body.ids) ? body.ids.map(String) : [];
  const byKey = caseIndex(catalog);
  const resolved = [];
  for (const id of raw) {
    const item = byKey.get(id);
    // 未知 id 保留原值，交由调用方返回 unknown-ids（对齐 PC runner）；已知 id 规范化为 catalog id。
    const value = item ? item.id : id;
    if (!resolved.includes(value)) resolved.push(value);
  }
  return resolved;
}

/* ── 队列（SQLite FIFO + 优先级 + 单 worker） ── */
function queueObj(row) {
  return {
    id: row.id,
    platform: PLATFORM,
    ids: JSON.parse(row.ids_json || '[]'),
    taskName: row.task_name || null,
    trigger: row.trigger || null,
    priority: Number(row.priority) || 0,
    status: row.status,
    runId: row.run_id || null,
    error: row.error || null,
    createdAt: toIso(row.created_at),
    startedAt: toIso(row.started_at),
    finishedAt: toIso(row.finished_at),
  };
}
function queueList(limit = 20) {
  const rows = db.prepare(
    "SELECT * FROM run_queue WHERE status IN ('running','queued') ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, priority DESC, created_at ASC LIMIT ?"
  ).all(limit);
  const queued = rows.filter((r) => r.status === 'queued');
  return rows.map((row) => {
    const item = queueObj(row);
    if (item.status === 'queued') item.position = queued.findIndex((q) => q.id === row.id) + 1;
    return item;
  });
}
function queuePendingCount() {
  try { return db.prepare("SELECT COUNT(*) c FROM run_queue WHERE status='queued'").get()?.c || 0; } catch { return 0; }
}
function queueEnqueue({ ids, taskName = null, trigger = '手动执行', priority = 0 }) {
  const catalog = loadCaseCatalog();
  const byKey = caseIndex(catalog);
  const resolved = resolveIds({ ids }, catalog);
  if (!resolved.length) return { code: 400, error: 'ids-required' };
  const unknown = resolved.filter((id) => !byKey.has(id));
  if (unknown.length) return { code: 400, error: `unknown-ids:${unknown.join(',')}` };
  if (queuePendingCount() >= QUEUE_MAX) return { code: 429, error: 'queue-full' };
  const now = Date.now();
  const id = `q-${now}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    "INSERT INTO run_queue (id, ids_json, task_name, trigger, priority, status, created_at) VALUES (?,?,?,?,?, 'queued', ?)"
  ).run(id, JSON.stringify(resolved), taskName ? String(taskName) : null, String(trigger), Number(priority) || 0, now);
  return { code: 202, queued: true, item: queueObj(db.prepare('SELECT * FROM run_queue WHERE id=?').get(id)) };
}
function queueCancel(id) {
  const row = db.prepare('SELECT * FROM run_queue WHERE id=?').get(id);
  if (!row) return { code: 404, error: 'queue-not-found' };
  if (row.status === 'running') return { code: 409, error: 'running-use-interrupt' };
  if (row.status !== 'queued') return { code: 409, error: `not-cancelable:${row.status}` };
  db.prepare("UPDATE run_queue SET status='canceled', finished_at=? WHERE id=?").run(Date.now(), id);
  return { code: 200, ok: true, item: queueObj(db.prepare('SELECT * FROM run_queue WHERE id=?').get(id)) };
}
function queuePriority(id, priority) {
  const row = db.prepare('SELECT * FROM run_queue WHERE id=?').get(id);
  if (!row) return { code: 404, error: 'queue-not-found' };
  if (row.status !== 'queued') return { code: 409, error: `not-queued:${row.status}` };
  db.prepare('UPDATE run_queue SET priority=? WHERE id=?').run(Number(priority) || 0, id);
  return { code: 200, ok: true, item: queueObj(db.prepare('SELECT * FROM run_queue WHERE id=?').get(id)) };
}
function queuePickNext() {
  return db.prepare("SELECT * FROM run_queue WHERE status='queued' ORDER BY priority DESC, created_at ASC LIMIT 1").get() || null;
}
function queueMarkRunning(id, runId) {
  db.prepare("UPDATE run_queue SET status='running', run_id=?, started_at=? WHERE id=?").run(runId, Date.now(), id);
}
function queueFinishByRun(runId, status, error) {
  db.prepare("UPDATE run_queue SET status='done', finished_at=?, error=? WHERE run_id=? AND status='running'")
    .run(Date.now(), error ? String(error).slice(0, 300) : null, runId);
}
function queueTick() {
  if (!QUEUE_ON || active) return;
  const row = queuePickNext();
  if (!row) return;
  const item = queueObj(row);
  const result = startRun({
    ids: item.ids,
    taskName: item.taskName || `队列任务 ${item.id}`,
    trigger: item.trigger || '队列',
    __queueId: item.id,
  });
  if (result.code !== 202) {
    db.prepare("UPDATE run_queue SET status='done', finished_at=?, error=? WHERE id=?")
      .run(Date.now(), result.error || `start-failed:${result.code}`, item.id);
  }
}
function enqueueOrStart(body) {
  if (!QUEUE_ON) return startRun(body);
  if (active || queuePendingCount() > 0) return queueEnqueue(body);
  return startRun(body);
}

/* ── 定时任务：最小 5 段 cron（分/时/日/月/周）+ 30s tick（与 PC 一致） ── */
function readSchedules() {
  const data = readJson(SCHEDULES_FILE, { schedules: [] });
  return (Array.isArray(data.schedules) ? data.schedules : []).map((item) => ({ ...item, platform: PLATFORM }));
}
function writeSchedules(list) {
  writeJson(SCHEDULES_FILE, { schedules: list });
}
function parseCronField(field, min, max) {
  const set = new Set();
  for (const part of String(field || '').split(',')) {
    const [range, stepRaw] = part.split('/');
    const step = Number(stepRaw) || 1;
    let lo; let hi;
    if (range === '*') { lo = min; hi = max; }
    else if (range.includes('-')) { const [a, b] = range.split('-').map(Number); lo = a; hi = b; }
    else { const n = Number(range); lo = n; hi = n; }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < min || hi > max || lo > hi) return null;
    for (let i = lo; i <= hi; i += step) set.add(i);
  }
  return set.size ? set : null;
}
function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = parseCronField(parts[0], 0, 59);
  const hour = parseCronField(parts[1], 0, 23);
  const dom = parseCronField(parts[2], 1, 31);
  const month = parseCronField(parts[3], 1, 12);
  const dow = parseCronField(parts[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dow) return null;
  return { minute, hour, dom, month, dow };
}
function cronMatches(date, c) {
  const dow = date.getDay() === 0 ? 7 : date.getDay();
  return c.minute.has(date.getMinutes())
    && c.hour.has(date.getHours())
    && c.month.has(date.getMonth() + 1)
    && (c.dom.has(date.getDate()) || c.dow.has(dow));
}
function nextCron(expr, from = new Date()) {
  const c = parseCron(expr);
  if (!c) return null;
  const d = new Date(from.getTime());
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  for (let i = 0; i < 366 * 24 * 60; i += 1) {
    if (cronMatches(d, c)) return new Date(d.getTime());
    d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}
function scheduleNext(s) {
  s.nextRunAt = s.enabled ? (nextCron(s.cron)?.toISOString() ?? null) : null;
  return s;
}
function initSchedules() {
  const list = readSchedules();
  let changed = false;
  for (const s of list) {
    if (s.enabled && !s.nextRunAt) { scheduleNext(s); changed = true; }
  }
  if (changed) writeSchedules(list);
}
function checkSchedules() {
  const list = readSchedules();
  let changed = false;
  const now = Date.now();
  for (const s of list) {
    if (!s.enabled) continue;
    const next = Date.parse(s.nextRunAt || '');
    if (!Number.isFinite(next) || next > now) continue;
    if (active) {
      if (QUEUE_ON) {
        const r = queueEnqueue({ ids: s.ids, taskName: s.name, trigger: `定时任务 · ${s.name}` });
        if (r.code === 202) {
          s.lastQueuedAt = new Date().toISOString();
          s.lastStatus = 'queued';
        } else {
          s.lastSkippedAt = new Date().toISOString();
          s.lastStatus = r.error || 'failed';
        }
      } else {
        s.lastSkippedAt = new Date().toISOString();
        s.lastStatus = 'skipped-busy';
      }
      s.nextRunAt = nextCron(s.cron)?.toISOString() ?? null;
      changed = true;
      continue;
    }
    const result = startRun({ ids: s.ids, taskName: s.name, trigger: `定时任务 · ${s.name}` });
    s.lastRunAt = new Date().toISOString();
    s.lastStatus = result.code === 202 ? 'running' : (result.error || 'failed');
    s.nextRunAt = nextCron(s.cron)?.toISOString() ?? null;
    changed = true;
  }
  if (changed) writeSchedules(list);
}

/* ── run 记录、日志与结果解析 ── */
let active = null; // { record, child, timeout, interruptTimer }
function activeRunIds() {
  return active?.record?.id ? [active.record.id] : [];
}

const ISO_LINE = /^(?:\x1b\[[0-9;]*m)*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
/** 按行补 `<ISO 时间> ` 前缀；已带 ISO 时间戳的行原样输出，空行不补（与 PC 一致）。 */
function lineStamp(writeStream, prefix = '') {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  const write = (text) => {
    if (writeStream.writableEnded) return;
    try { writeStream.write(text); } catch { /* ignore */ }
  };
  const emit = (raw) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line) { write('\n'); return; }
    if (ISO_LINE.test(line)) {
      const out = prefix
        ? line.replace(/^((?:\x1b\[[0-9;]*m)*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s*/, `$1 ${prefix}`)
        : line;
      write(`${out}\n`);
    } else {
      write(`${new Date().toISOString()} ${prefix}${line}\n`);
    }
  };
  return {
    push(chunk) {
      rest += decoder.write(chunk);
      let idx;
      while ((idx = rest.indexOf('\n')) !== -1) {
        emit(rest.slice(0, idx));
        rest = rest.slice(idx + 1);
      }
    },
    flush() {
      rest += decoder.end();
      if (rest) emit(rest);
      rest = '';
    },
  };
}

/** Playwright JSON 报告 → tests（参考 PC collectTests）。 */
function collectTests(node, out = []) {
  for (const suite of node.suites || []) collectTests(suite, out);
  for (const spec of node.specs || []) {
    for (const test of spec.tests || []) {
      const result = (test.results || [])[test.results.length - 1] || {};
      out.push({
        title: spec.title,
        status: result.status || 'unknown',
        duration: Number(result.duration) || 0,
        annotations: Array.isArray(test.annotations) ? test.annotations : [],
      });
    }
  }
  return out;
}

/** 同步 spec 的 result.json（若 run 目录没有则回退扫 artifacts/*\/result.json）。 */
function findRunResult(runId) {
  const runDir = path.join(RUNS, runId);
  const direct = readJson(path.join(runDir, 'result.json'), null);
  if (direct) return { result: direct, source: 'result.json' };
  const artifacts = path.join(runDir, 'artifacts');
  let dirs = [];
  try { dirs = fs.readdirSync(artifacts, { withFileTypes: true }).filter((x) => x.isDirectory()); } catch { dirs = []; }
  for (const dir of dirs) {
    const value = readJson(path.join(artifacts, dir.name, 'result.json'), null);
    if (value) return { result: value, source: `artifacts/${dir.name}/result.json` };
  }
  return { result: null, source: null };
}

const NON_PASS_STATUSES = new Set([
  'env-block', 'data-precondition', 'oracle-invalid', 'input-invalid', 'needs-human', 'observed', 'interrupted', 'blocked', 'failed',
]);

/**
 * case 状态映射：只有「spec result.status=passed + Playwright passed + exit 0」才算 passed；
 * env-block / needs-human / observed / oracle-invalid 等保留真实状态（均不属于通过）。
 */
function mapCaseStatus(result, pwStatus, exitCode, reason) {
  if (reason === 'interrupt') return 'interrupted';
  if (pwStatus === 'skipped') return 'skipped';
  if (result) {
    const rs = String(result.status || '');
    if (rs === 'passed') return (pwStatus === 'passed' && exitCode === 0) ? 'passed' : 'failed';
    if (NON_PASS_STATUSES.has(rs)) return rs;
    return 'failed';
  }
  if (exitCode !== 0) return 'failed';
  return 'failed'; // 缺 result 不判通过
}

/** result.frontendDisplay.steps（PC 同形业务步骤）优先；旧 result.steps 仅作兼容回退。 */
function mapSteps(result) {
  const steps = Array.isArray(result?.frontendDisplay?.steps) ? result.frontendDisplay.steps
    : (Array.isArray(result?.steps) ? result.steps : []);
  return steps.map((s, i) => {
    const status = String(s?.status || 'unknown');
    const name = String(s?.name || [s?.id, s?.name].filter(Boolean).join(' ') || `step-${i + 1}`);
    const message = String(s?.reason || s?.row012Reason || s?.faceReason || s?.message || '').slice(0, 500);
    return {
      index: Number.isFinite(Number(s?.index)) ? Number(s.index) : i + 1,
      name,
      status,
      durationMs: Number.isFinite(Number(s?.durationMs)) ? Number(s.durationMs) : null,
      message,
    };
  });
}

/** 只收集 result.frontendDisplay.shots 声明的业务关键截图；旧 result.screenshots.entries 仅作兼容回退。 */
function collectShots(runId, result) {
  const runDir = path.join(RUNS, runId);
  const target = path.join(runDir, 'shots');
  const shots = [];
  const seen = new Set();
  const displayShots = Array.isArray(result?.frontendDisplay?.shots) ? result.frontendDisplay.shots : null;
  const allowed = displayShots ? new Set(displayShots.map((s) => String(s?.name || ''))) : null;
  const labels = new Map((displayShots || []).map((s) => [String(s?.name || ''), String(s?.label || '')]));
  const entries = Array.isArray(result?.screenshots?.entries) ? result.screenshots.entries : [];
  for (const entry of entries) {
    if (!entry || !entry.file) continue;
    const src = path.resolve(runDir, String(entry.file));
    if (!src.startsWith(runDir + path.sep)) continue;
    const ext = path.extname(src).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) continue;
    let stat;
    try { stat = fs.statSync(src); } catch { continue; }
    if (!stat.isFile() || stat.size <= 0) continue;
    const name = path.basename(src).replace(/[^\w.-]/g, '_');
    if (allowed && !allowed.has(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    try { fs.mkdirSync(target, { recursive: true }); } catch { /* ignore */ }
    try { fs.copyFileSync(src, path.join(target, name)); } catch { continue; }
    shots.push({ name, label: labels.get(name) || String(entry.name || name) });
  }
  return shots;
}

function appendRunnerLog(runId, message) {
  try {
    fs.appendFileSync(path.join(RUNS, runId, 'run.log'), `${new Date().toISOString()} [android-runner] ${message}\n`);
  } catch { /* ignore */ }
}

/** 收尾自动验收前端展示门禁：结果只作展示证据，不改变业务 case 判定。 */
function evaluateFrontendDisplayGate(record, result) {
  const violations = [];
  const collect = (list, prefix) => {
    for (const v of list) violations.push({...v, where: `${prefix}${v.where}`});
  };
  try {
    for (const item of record.cases || []) {
      collect(evaluateFrontendRows({steps: item.steps, shots: item.shots, caseStatus: item.status}), `case ${item.id || item.caseId || '?'}.`);
    }
    if (result) {
      const contract = loadContractForCase(path.dirname(ANDROID), String(result.caseId || ''));
      if (!contract) violations.push({code: 'contract-missing', where: `android/specs/${result.caseId || '?'}.assert.json:frontendDisplay`, detail: '缺少 frontendDisplay 展示合同'});
      collect(evaluateResult(result, {contract}), 'result.json.');
    }
  } catch (error) {
    violations.push({code: 'gate-error', where: 'frontend-display', detail: String(error?.message || error).slice(0, 200)});
  }
  return {ok: violations.length === 0, checkedAt: new Date().toISOString(), violations: violations.slice(0, 100)};
}

const VIDEO_GAME_ONLY = process.env.RN_ANDROID_RECORD_GAME_ONLY !== '0';
const VIDEO_POLL_MS = (() => {
  const n = Number(process.env.RN_ANDROID_RECORD_POLL_MS);
  return Number.isFinite(n) && n >= 100 ? Math.min(n, 5000) : 400;
})();
const VIDEO_FFMPEG = process.env.RN_ANDROID_FFMPEG || '';
const VIDEO_FFMPEG_CANDIDATES = [
  VIDEO_FFMPEG,
  'ffmpeg',
  path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\tadejliu', 'AppData', 'Local'),
    'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
].filter(Boolean);
function resolveFfmpeg() {
  for (const candidate of VIDEO_FFMPEG_CANDIDATES) {
    try {
      const r = spawnSync(candidate, ['-version'], {timeout: 5000, stdio: 'ignore', windowsHide: true});
      if (r.status === 0) return candidate;
    } catch { /* next candidate */ }
  }
  return null;
}
function sleepMs(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function adbText(adb, serial, args, timeout = 4000) {
  try { return String(spawnSync(adb, ['-s', serial, 'shell', ...args], {encoding: 'utf8', timeout, windowsHide: true}).stdout || ''); }
  catch { return ''; }
}
/** 非阻塞读取前台 Activity 组件；失败返回 null（保持当前录制状态，不误停/误录）。 */
function readTopActivity(adb, serial) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(adb, ['-s', serial, 'shell', 'dumpsys activity activities | grep -m1 topResumedActivity'],
      {stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true}); }
    catch { resolve(null); return; }
    let out = '', done = false;
    const finish = (value) => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(null); }, 5000);
    child.stdout?.on('data', (d) => { out += String(d); });
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) { finish(null); return; }
      const line = out.split(/\r?\n/).find((x) => x.includes('topResumedActivity=')) || '';
      const m = line.match(/([A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+)/);
      finish(m ? m[1] : null);
    });
  });
}
/** 结束设备端 screenrecord（SIGINT 正常收尾 mp4），只处理本 runner 独占设备上的进程。 */
async function stopScreenrecord(rec) {
  const pid = adbText(rec.adb, rec.serial, ['pidof', 'screenrecord']).trim();
  if (!pid) return;
  for (const one of pid.split(/\s+/).filter(Boolean)) {
    try { spawnSync(rec.adb, ['-s', rec.serial, 'shell', 'kill', '-2', one], {timeout: 4000, stdio: 'ignore', windowsHide: true}); } catch { /* ignore */ }
  }
  for (let i = 0; i < 24; i++) {
    await sleepMs(250);
    if (!adbText(rec.adb, rec.serial, ['pidof', 'screenrecord'], 3000).trim()) break;
  }
}
function spawnScreenrecord(rec, remote) {
  try {
    const child = spawn(rec.adb, ['-s', rec.serial, 'shell', 'screenrecord', '--time-limit', VIDEO_TIME_LIMIT,
      '--bit-rate', VIDEO_BITRATE, remote], {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true});
    child.stderr?.on('data', (chunk) => { const text = String(chunk).trim(); if (text) rec.error = rec.error || text.slice(0, 200); });
    child.on('error', (err) => { rec.error = rec.error || String(err?.message || err).slice(0, 200); });
    return child;
  } catch (err) { rec.error = rec.error || String(err?.message || err).slice(0, 200); return null; }
}
function startRecordingSegment(rec) {
  const index = rec.nextIndex++;
  const remote = `${rec.remotePrefix}-${String(index).padStart(3, '0')}.mp4`;
  try { spawnSync(rec.adb, ['-s', rec.serial, 'shell', 'rm', '-f', remote], {timeout: 5000, stdio: 'ignore', windowsHide: true}); } catch { /* ignore */ }
  const child = spawnScreenrecord(rec, remote);
  if (!child) return;
  rec.active = {index, remote, child, startedAt: Date.now()};
  appendRunnerLog(rec.runId, `录像开始（游戏内段 ${index}）`);
}
/** 收尾一段录制：停设备端进程 → pull 到 run/recording/ → 清理设备临时文件。 */
async function finishRecordingSegment(rec, {killDevice = true} = {}) {
  const seg = rec.active;
  if (!seg) return;
  rec.active = null;
  if (killDevice) await stopScreenrecord(rec);
  try { if (seg.child && seg.child.exitCode === null) seg.child.kill(); } catch { /* ignore */ }
  const workDir = path.join(RUNS, rec.runId, 'recording');
  try { fs.mkdirSync(workDir, {recursive: true}); } catch { /* ignore */ }
  const local = path.join(workDir, `seg-${String(seg.index).padStart(3, '0')}.mp4`);
  try { fs.rmSync(local, {force: true}); } catch { /* ignore */ }
  let pulled = false;
  try {
    const r = spawnSync(rec.adb, ['-s', rec.serial, 'pull', seg.remote, local], {timeout: 60000, stdio: 'ignore', windowsHide: true});
    pulled = r.status === 0 && fs.existsSync(local) && fs.statSync(local).size > 0;
    if (!pulled) rec.error = rec.error || `pull-failed:${r.status}`;
  } catch (err) { rec.error = rec.error || String(err?.message || err).slice(0, 200); }
  try { spawnSync(rec.adb, ['-s', rec.serial, 'shell', 'rm', '-f', seg.remote], {timeout: 5000, stdio: 'ignore', windowsHide: true}); } catch { /* ignore */ }
  if (pulled) {
    rec.segments.push({file: local, index: seg.index, durationMs: Date.now() - seg.startedAt});
    appendRunnerLog(rec.runId, `录像段 ${seg.index} 已拉取 bytes=${fs.statSync(local).size} durationMs=${Date.now() - seg.startedAt}`);
  } else appendRunnerLog(rec.runId, `录像段 ${seg.index} 未获得文件：${rec.error || 'unknown'}`);
}
/** 轮询前台：只在 HybridUnityActivity（游戏内）时录制；壳/登录/重连/等待自动暂停。 */
async function pollRecording(rec) {
  if (rec.stopped || rec.busy) return;
  rec.busy = true;
  try {
    if (rec.active?.child && rec.active.child.exitCode !== null) await finishRecordingSegment(rec, {killDevice: false});
    const top = await readTopActivity(rec.adb, rec.serial);
    if (top !== null) {
      let gate = {};
      try {
        gate = JSON.parse(fs.readFileSync(path.join(RUNS, rec.runId, 'recording-gate.json'), 'utf8')) || {};
      } catch { gate = {}; }
      const verdict = evaluateGameFootage({
        topActivity: top,
        packageName: rec.packageName,
        loadingHidden: Object.hasOwn(gate, 'loadingHidden') ? gate.loadingHidden : null,
        host3dWorldReady: Object.hasOwn(gate, 'host3dWorldReady') ? gate.host3dWorldReady : null,
      });
      const inGame = !VIDEO_GAME_ONLY || verdict.recordable;
      const pauseKey = verdict.reasons.join(',') || 'recordable';
      if (rec.lastFootageReason !== pauseKey) {
        rec.lastFootageReason = pauseKey;
        appendRunnerLog(rec.runId, inGame
          ? `录像恢复游戏内画面 reasons=${pauseKey}`
          : `录像暂停（非游戏内/加载） reasons=${pauseKey}`);
      }
      if (rec.stopped) return;
      if (inGame && !rec.active) startRecordingSegment(rec);
      else if (!inGame && rec.active) await finishRecordingSegment(rec, {killDevice: true});
    }
  } catch (err) {
    rec.error = rec.error || String(err?.message || err).slice(0, 200);
  } finally {
    rec.busy = false;
    if (!rec.stopped) rec.pollTimer = setTimeout(() => void pollRecording(rec), VIDEO_POLL_MS);
  }
}
/** 把多段游戏内画面合并成 shots/video.mp4；无 ffmpeg 时退化为多段 video shots。 */
function finalizeRecordedVideo(rec) {
  const shotsDir = path.join(RUNS, rec.runId, 'shots');
  const workDir = path.join(RUNS, rec.runId, 'recording');
  try { fs.mkdirSync(shotsDir, {recursive: true}); } catch { /* ignore */ }
  const out = path.join(shotsDir, 'video.mp4');
  try { fs.rmSync(out, {force: true}); } catch { /* ignore */ }
  const allSegments = rec.segments.filter((s) => { try { return fs.statSync(s.file).size > 0; } catch { return false; } });
  const segments = allSegments.filter((s) => {
    try { return fs.statSync(s.file).size > 50_000 && Number(s.durationMs) >= 1000; } catch { return false; }
  });
  if (segments.length < allSegments.length) {
    appendRunnerLog(rec.runId, `录像丢弃无效短段 ${allSegments.length - segments.length} 个（<50KB 或 <1s）`);
  }
  rec.videoPaths = [];
  rec.localPath = null;
  if (!segments.length) {
    appendRunnerLog(rec.runId, '录像结束：未录到游戏内画面段（HybridUnityActivity 未在前台）');
    return;
  }
  if (segments.length === 1) {
    try { fs.copyFileSync(segments[0].file, out); rec.videoPaths = [out]; rec.localPath = out; } catch (err) { rec.error = rec.error || String(err?.message || err).slice(0, 200); }
  } else {
    let merged = false;
    const ffmpeg = resolveFfmpeg();
    if (!ffmpeg) appendRunnerLog(rec.runId, '录像段合并跳过：未找到 ffmpeg，按分段视频归档');
    if (ffmpeg) try {
      const listFile = path.join(workDir, 'concat.txt');
      fs.writeFileSync(listFile, segments.map((s) => `file '${path.basename(s.file)}'`).join('\n') + '\n', 'utf8');
      const tmp = path.join(shotsDir, 'video.concat.mp4');
      try { fs.rmSync(tmp, {force: true}); } catch { /* ignore */ }
      const r = spawnSync(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
        '-i', listFile, '-c', 'copy', '-movflags', '+faststart', tmp], {cwd: workDir, encoding: 'utf8', timeout: 180000, windowsHide: true});
      merged = r.status === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0;
      if (merged) fs.renameSync(tmp, out);
      else {
        try { fs.rmSync(tmp, {force: true}); } catch { /* ignore */ }
        appendRunnerLog(rec.runId, `录像段合并失败（ffmpeg exit=${r.status ?? 'null'}），保留分段文件`);
      }
    } catch (err) { appendRunnerLog(rec.runId, `录像段合并异常：${String(err?.message || err).slice(0, 160)}，保留分段文件`); }
    if (merged) rec.videoPaths = [out];
    else segments.forEach((seg, i) => {
      const name = i === 0 ? 'video.mp4' : `video-${i + 1}.mp4`;
      const dest = path.join(shotsDir, name);
      try { fs.rmSync(dest, {force: true}); fs.copyFileSync(seg.file, dest); rec.videoPaths.push(dest); } catch { /* ignore */ }
    });
    rec.localPath = rec.videoPaths[0] || null;
  }
  try { fs.rmSync(workDir, {recursive: true, force: true}); } catch { /* ignore */ }
  if (rec.localPath) {
    appendRunnerLog(rec.runId, `录像已拉取 files=${rec.videoPaths.length} bytes=${rec.videoPaths.reduce((n, p) => { try { return n + fs.statSync(p).size; } catch { return n; } }, 0)}`);
  } else appendRunnerLog(rec.runId, `录像结束未获得文件：${rec.error || 'unknown'}`);
}

/** 启动录像轮询（默认仅游戏内画面；RN_ANDROID_RECORD_GAME_ONLY=0 回退全 run 录制）。 */
function startDeviceRecording({runId, adb, serial, packageName}) {
  if (!VIDEO_ENABLED || !adb || !serial) return null;
  const rec = {
    runId, adb, serial, packageName: packageName || 'com.lqoasispteltd.redname.hybrid.dev',
    remotePrefix: `/data/local/tmp/rn-android-${runId}`,
    segments: [], active: null, nextIndex: 1, pollTimer: null, busy: false, stopped: false,
    localPath: null, videoPaths: [], error: null, startedAt: Date.now(), lastFootageReason: null,
  };
  try {
    spawnSync(adb, ['-s', serial, 'shell', 'rm', '-f', `/data/local/tmp/rn-android-${runId}.mp4`,
      `/data/local/tmp/rn-android-${runId}-*.mp4`], {timeout: 5000, stdio: 'ignore', windowsHide: true});
  } catch { /* ignore */ }
  RUN_RECORDINGS.set(runId, rec);
  appendRunnerLog(runId, VIDEO_GAME_ONLY
    ? `录像已启动（仅游戏内画面：HybridUnityActivity + loadingHidden/worldReady，轮询 ${VIDEO_POLL_MS}ms）`
    : '录像已启动 screenrecord（全 run 录制）');
  rec.pollTimer = setTimeout(() => void pollRecording(rec), 0);
  return rec;
}

/** 结束轮询与最后一段录制 → 合并/回退为 shots/video.mp4 → 清理设备临时文件。 */
async function stopDeviceRecording(runId) {
  const rec = RUN_RECORDINGS.get(runId);
  if (!rec) return null;
  if (rec.stopped) return rec;
  rec.stopped = true;
  if (rec.pollTimer) clearTimeout(rec.pollTimer);
  while (rec.busy) await sleepMs(50);
  if (rec.active) await finishRecordingSegment(rec, {killDevice: true});
  finalizeRecordedVideo(rec);
  try {
    spawnSync(rec.adb, ['-s', rec.serial, 'shell', 'rm', '-f', `/data/local/tmp/rn-android-${runId}*.mp4`],
      {timeout: 5000, stdio: 'ignore', windowsHide: true});
  } catch { /* ignore */ }
  return rec;
}

/**
 * 采集本次 run 的原始产品日志到 runDir/product-logs/（Unity/logcat/rn_boot 等），
 * 与 product-logs.json 一起进入产物 ZIP（本地/COS 统一下载），供诊断 agent 使用。
 */
function collectProductLogs(record) {
  let cfg = null;
  try { cfg = loadEffectiveConfig().config; } catch { /* ignore */ }
  const adb = cfg?.adbPath, serial = cfg?.serial;
  const packageName = cfg?.packageName || 'com.lqoasispteltd.redname.hybrid.dev';
  const runDir = path.join(RUNS, record.id);
  if (!adb || !serial || !fs.existsSync(runDir)) {
    appendRunnerLog(record.id, '产品日志采集跳过：device-or-run-unavailable');
    return;
  }
  const outDir = path.join(runDir, 'product-logs');
  fs.mkdirSync(outDir, { recursive: true });
  const adbBuf = (args, timeout = 20000, maxBuffer = 64 * 1024 * 1024) =>
    spawnSync(adb, ['-s', serial, ...args], { encoding: null, timeout, maxBuffer, windowsHide: true });
  const adbText = (args, timeout = 5000) => {
    const r = spawnSync(adb, ['-s', serial, ...args], { encoding: 'utf8', timeout, windowsHide: true });
    return r.status === 0 ? String(r.stdout || '').trim() : '';
  };
  const writeBuf = (name, buf) => {
    if (!Buffer.isBuffer(buf)) return false;
    fs.writeFileSync(path.join(outDir, name), buf);
    return true;
  };
  const full = adbBuf(['logcat', '-d', '-v', 'threadtime'], 30000);
  const fullBuf = full.status === 0 && Buffer.isBuffer(full.stdout) ? full.stdout : Buffer.from('');
  writeBuf('logcat-full.txt', fullBuf);
  const lines = fullBuf.toString('utf8').split(/\r?\n/);
  const unityRe = /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+[A-Z]\s+(?:Unity|UnityMain|UnityPlayer)\s*:/;
  const hybridRe = /^\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d+\s+\d+\s+\d+\s+[A-Z]\s+(?:Unity|UnityMain|UnityPlayer|RedNameHybrid|RnWebView|ForgeaxChromium|ForgeaxNative|AndroidRuntime|libc|DEBUG)\s*:/;
  const unityLines = lines.filter((line) => unityRe.test(line));
  const hybridLines = lines.filter((line) => hybridRe.test(line));
  fs.writeFileSync(path.join(outDir, 'logcat-unity.txt'), unityLines.length ? unityLines.join('\n') + '\n' : '');
  fs.writeFileSync(path.join(outDir, 'logcat-hybrid-runtime.txt'), hybridLines.length ? hybridLines.join('\n') + '\n' : '');
  const crash = adbBuf(['logcat', '-b', 'crash', '-d', '-v', 'time'], 10000);
  if (crash.status === 0) writeBuf('logcat-crash.txt', crash.stdout || Buffer.from(''));
  const rnBoot = adbBuf(['exec-out', 'cat', `/sdcard/Android/data/${packageName}/files/rn_boot.log`], 15000, 16 * 1024 * 1024);
  if (rnBoot.status === 0) writeBuf('rn_boot.log', rnBoot.stdout || Buffer.from(''));
  const layers = adbBuf(['exec-out', 'cat', `/sdcard/Android/data/${packageName}/files/redname-hybrid/content-layers.json`], 8000, 1024 * 1024);
  if (layers.status === 0) writeBuf('redname-hybrid-content-layers.json', layers.stdout || Buffer.from(''));
  const info = [
    `runId=${record.id}`,
    `startedAt=${record.startedAt || ''}`,
    `capturedAt=${new Date().toISOString()}`,
    `model=${adbText(['shell', 'getprop', 'ro.product.model'])}`,
    `android=${adbText(['shell', 'getprop', 'ro.build.version.release'])}`,
    `sdk=${adbText(['shell', 'getprop', 'ro.build.version.sdk'])}`,
    `package=${packageName}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'device-info.txt'), info, 'utf8');
  const files = fs.readdirSync(outDir).filter((name) => {
    try { return fs.statSync(path.join(outDir, name)).isFile(); } catch { return false; }
  });
  appendRunnerLog(record.id, `产品日志已采集 files=${files.length} (${files.join(', ')})`);
}

async function finalizeRun(record, code) {
  if (FINALIZING_RUNS.has(record.id)) return;
  FINALIZING_RUNS.add(record.id);
  try { await stopDeviceRecording(record.id); }
  catch (error) { appendRunnerLog(record.id, `录像收尾异常 ${String(error?.message || error).slice(0, 160)}`); }
  try { collectProductLogs(record); }
  catch (error) { appendRunnerLog(record.id, `产品日志采集异常 ${String(error?.message || error).slice(0, 160)}`); }
  try { finishRun(record, code); }
  finally { FINALIZING_RUNS.delete(record.id); RUN_RECORDINGS.delete(record.id); }
}

function finishReason() {
  const error = active?.record?.error || '';
  if (error.includes('用户中断')) return 'interrupt';
  if (error.includes('任务超时')) return 'timeout';
  return null;
}

function finishRun(record, code) {
  const stored = readJson(path.join(RUNS, record.id, 'run.json'), null);
  if (stored?.finishedAt) return;
  const reason = finishReason();
  const report = readJson(path.join(RUNS, record.id, 'report.json'), null);
  const tests = report ? collectTests(report) : [];
  const { result } = findRunResult(record.id);
  const usableResult = result && String(result.runId || '') === record.id ? result : null;

  record.cases = (record.cases || []).map((placeholder, index) => {
    const caseId = placeholder.id || placeholder.caseId;
    const testHit = tests.find((t) => String(t.title || '').includes(String(caseId)))
      || (tests.length === 1 ? tests[0] : tests[index] || null);
    const pwStatus = testHit?.status || (code === 0 ? 'passed' : 'failed');
    const caseResult = usableResult && (String(usableResult.caseId || '') === String(caseId) || record.cases.length === 1)
      ? usableResult
      : null;
    const status = mapCaseStatus(caseResult, pwStatus, code ?? 1, reason);
    const steps = mapSteps(caseResult);
    const shots = collectShots(record.id, caseResult);
    const errorReason = caseResult?.reason
      || (status === 'passed' ? null
        : reason === 'interrupt' ? '用户中断'
          : reason === 'timeout' ? '任务超时'
            : !caseResult ? 'result-unavailable'
              : (pwStatus === 'passed' ? `result-status:${caseResult.status}` : `playwright-${pwStatus}`));
    return {
      id: caseId,
      caseId,
      name: caseResult?.name || placeholder.name || caseId,
      module: placeholder.module || '移动端用例',
      status,
      durationMs: testHit?.duration ?? null,
      steps,
      shots,
      error: errorReason || null,
    };
  });

  const passed = record.cases.filter((c) => c.status === 'passed').length;
  const skipped = record.cases.filter((c) => c.status === 'skipped').length;
  const failed = record.cases.length - passed - skipped;
  const interrupted = reason === 'interrupt';
  const timedOut = reason === 'timeout';
  record.passed = passed;
  record.failed = failed;
  record.skipped = skipped;
  record.total = record.cases.length;
  record.finishedAt = new Date().toISOString();
  record.durationMs = Date.now() - Date.parse(record.startedAt);
  if (interrupted) {
    record.status = 'interrupted';
    record.error = record.error || '用户中断';
  } else if (timedOut) {
    record.status = 'aborted';
    record.error = record.error || `任务超时（>${Math.round(JOB_TIMEOUT_MS / 60000)} 分钟）`;
  } else if (failed > 0 || code !== 0) {
    record.status = 'failed';
    if (!record.error) {
      const bad = record.cases.find((c) => c.status !== 'passed');
      record.error = bad ? `${bad.id}：${bad.error || bad.status}（完整日志见「运行日志」）` : `playwright exit=${code}（完整日志见「运行日志」）`;
    }
  } else if (skipped > 0 || passed === 0) {
    record.status = 'skipped';
    if (!record.error) record.error = passed > 0 ? `存在跳过用例 ${skipped} 条，不能记通过` : `全部跳过 ${skipped} 条，未执行有效校验`;
  } else {
    record.status = 'passed';
    record.error = null;
  }

  // 过程录像：与 PC 对齐，仅非 passed 用例保留并挂到 shots（kind=video），通过用例丢弃。
  const recording = RUN_RECORDINGS.get(record.id);
  const videoPaths = (Array.isArray(recording?.videoPaths) && recording.videoPaths.length
    ? recording.videoPaths
    : (recording?.localPath ? [recording.localPath] : []))
    .filter((file) => { try { return fs.statSync(file).size > 0; } catch { return false; } });
  if (videoPaths.length) {
    const keepVideo = VIDEO_KEEP_PASSED || record.cases.some((item) => item.status !== 'passed');
    if (keepVideo) {
      const targets = VIDEO_KEEP_PASSED ? record.cases : record.cases.filter((item) => item.status !== 'passed');
      for (const item of targets) {
        if (!Array.isArray(item.shots)) item.shots = [];
        videoPaths.forEach((file, index) => {
          const name = path.basename(file);
          const label = index === 0 ? '过程录像' : `过程录像 ${index + 1}`;
          if (!item.shots.some((shot) => shot?.name === name)) item.shots.push({ name, label, kind: 'video' });
        });
      }
      for (const file of videoPaths) {
        try {
          fs.appendFileSync(path.join(RUNS, record.id, 'run.log'),
            `${new Date().toISOString()} [android-runner] 过程录像已归档 shots/${path.basename(file)} bytes=${fs.statSync(file).size}\n`);
        } catch { /* ignore */ }
      }
    } else {
      for (const file of videoPaths) { try { fs.rmSync(file, { force: true }); } catch { /* ignore */ } }
      appendRunnerLog(record.id, '用例通过，按 PC 口径丢弃过程录像');
    }
  }

  const frontendGate = evaluateFrontendDisplayGate(record, usableResult);
  record.frontendDisplayGate = frontendGate;
  appendRunnerLog(record.id, `前端展示门禁：${frontendGate.ok ? '通过' : `未通过 ${frontendGate.violations.length} 项`}（展示验收证据，不改变业务 case 判定）`);
  for (const v of frontendGate.violations.slice(0, 8)) {
    appendRunnerLog(record.id, `前端展示门禁违规 [${v.code}] ${v.where}: ${v.detail}`);
  }
  writeJson(path.join(RUNS, record.id, 'run.json'), record);
  dbUpsertRun(record);
  for (const item of record.cases) dbUpsertCase(record.id, item);
  queueFinishByRun(record.id, record.status, record.error);
  if (active?.record?.id === record.id) {
    if (active.timeout) clearTimeout(active.timeout);
    if (active.interruptTimer) clearInterval(active.interruptTimer);
    active = null;
  }
  try { fs.rmSync(path.join(INTERRUPT, `${record.id}.json`), { force: true }); } catch { /* ignore */ }
  try {
    fs.appendFileSync(
      path.join(RUNS, record.id, 'run.log'),
      `${new Date().toISOString()} [android-runner] run ${record.status} (${record.passed}/${record.total}) exit=${code ?? 1}\n`,
    );
  } catch { /* ignore */ }
  console.log(`[android-runner] ${record.id} ${record.status} (${record.passed}/${record.total})`);
}

/** 发起一次 run：写初始记录 → spawn Playwright（spec）→ 结束后解析 report/result。 */
function startRun(body) {
  const catalog = loadCaseCatalog();
  const byKey = caseIndex(catalog);
  const ids = resolveIds(body, catalog);
  if (!ids.length) return { code: 400, error: 'ids-required' };
  const rawIds = Array.isArray(body.ids) ? body.ids.map(String) : ids;
  const unknown = rawIds.filter((id) => !byKey.has(id));
  if (unknown.length) return { code: 400, error: `unknown-ids:${unknown.join(',')}` };
  if (active) return { code: 409, error: 'busy', run: active.record };

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const short = ids.join('-').replace(/[^a-zA-Z0-9-]/g, '').toLowerCase();
  let id = `android-${stamp}-${short}`;
  if (fs.existsSync(path.join(RUNS, id))) id = `android-${stamp}-${short}-${Math.random().toString(36).slice(2, 6)}`;
  if (!RUN_ID_RE.test(id)) return { code: 400, error: 'run-id-invalid' };
  const dir = path.join(RUNS, id);
  try {
    fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });
  } catch {
    return { code: 500, error: 'run-dir-failed' };
  }

  const items = ids.map((cid) => byKey.get(cid));
  const firstCase = items[0];
  const displayLabel = ids.length === 1
    ? `${firstCase.caseId} ${firstCase.name}`.trim()
    : `${firstCase.caseId} 等 ${ids.length} 条`;
  const autoName = `${displayLabel}（${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}）`;
  const record = {
    id,
    platform: PLATFORM,
    batch: id,
    batchId: id,
    name: autoName,
    taskName: body.taskName ? String(body.taskName) : null,
    ids,
    scene: 'android',
    trigger: body.trigger ? String(body.trigger) : '移动端 · 手动跑测',
    status: 'running',
    startedAt: now.toISOString(),
    finishedAt: null,
    durationMs: null,
    total: ids.length,
    passed: 0,
    failed: 0,
    skipped: 0,
    cases: items.map((item) => ({
      id: item.caseId,
      caseId: item.caseId,
      name: item.name,
      module: item.module || '移动端用例',
      status: 'wait',
      durationMs: null,
      steps: [],
      shots: [],
      error: null,
    })),
    error: null,
    pid: null,
  };
  const writeRecord = () => {
    writeJson(path.join(dir, 'run.json'), record);
    dbUpsertRun(record);
    for (const item of record.cases) dbUpsertCase(id, item);
  };
  writeRecord();
  writeJson(path.join(dir, 'run.log'), '');

  const interruptFile = path.join(INTERRUPT, `${id}.json`);
  const logFile = path.join(dir, 'run.log');
  const specArgs = items.map((item) => String(item.spec || `android/specs/${item.caseId}.spec.mjs`).replace(/^android\//, ''));
  const headerLines = [
    `环境：移动端 Android 自动化（独立 runner，platform=${PLATFORM}）`,
    ...items.map((item) => `自动化脚本：${item.caseId}｜${item.spec}`),
  ];
  fs.appendFileSync(logFile, headerLines.map((line) => `${new Date().toISOString()} [跑测信息] ${line}\n`).join(''));

  active = { record, child: null, timeout: null, interruptTimer: null };
  if (body.__queueId) queueMarkRunning(body.__queueId, id);

  const log = fs.createWriteStream(logFile, { flags: 'a' });
  const launch = () => {
    let extraEnv = {};
    let deviceConfig = null;
    try {
      const effective = loadEffectiveConfig();
      deviceConfig = effective.config;
      extraEnv = configToEnv(effective.config);
    } catch (error) {
      log.write(`${new Date().toISOString()} [android-runner] android 配置不可用：${String(error?.message || error).slice(0, 120)}\n`);
    }
    const env = {
      ...process.env, ...extraEnv,
      RN_ANDROID_RAW_SCREENSHOTS: process.env.RN_ANDROID_RAW_SCREENSHOTS || '1',
      RN_ANDROID_ACCOUNT_EXCLUSIVE: '1',
      RN_ANDROID_NO_LOCAL_PC_ACCOUNT: '1',
      RN_ANDROID_ENVIRONMENT_VERIFIED: '1',
      RN_ANDROID_ASSUME_FLAT_PLANE: '1',
      RN_ANDROID_RUN_ID: id, RN_ANDROID_RUNNER_ID: id, RN_ANDROID_RUNNER_PLATFORM: PLATFORM,
    };
    delete env.FORCE_COLOR;
    if (deviceConfig) startDeviceRecording({ runId: id, adb: deviceConfig.adbPath, serial: deviceConfig.serial, packageName: deviceConfig.packageName });
    const args = [PLAYWRIGHT_CLI, 'test', '--config', PLAYWRIGHT_CONFIG, ...specArgs];
    let child;
    try {
      child = spawn(process.execPath, args, { cwd: ANDROID, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      log.write(`${new Date().toISOString()} [android-runner] spawn-error: ${String(error?.message || error).slice(0, 200)}\n`);
      log.end(() => { record.error = 'process-start-failed'; void finalizeRun(record, 1); });
      return;
    }
    record.pid = child.pid;
    writeRecord();
    active.child = child;
    const outStamp = lineStamp(log, '[pw] ');
    const errStamp = lineStamp(log, '[pw:err] ');
    child.stdout.on('data', (chunk) => outStamp.push(chunk));
    child.stderr.on('data', (chunk) => errStamp.push(chunk));
    child.on('close', () => { outStamp.flush(); errStamp.flush(); });

    active.timeout = setTimeout(() => {
      if (!active?.record || active.record.id !== id) return;
      active.record.error = `任务超时（>${Math.round(JOB_TIMEOUT_MS / 60000)} 分钟），已终止`;
      killTree(child);
    }, JOB_TIMEOUT_MS);
    active.interruptTimer = setInterval(() => {
      if (!fs.existsSync(interruptFile)) return;
      if (!active?.record || active.record.id !== id) return;
      active.record.error = '用户中断';
      clearInterval(active.interruptTimer);
      killTree(child);
    }, 1_000);

    child.on('error', (error) => {
      log.write(`\n${new Date().toISOString()} [android-runner] spawn-error: ${String(error?.message || error).slice(0, 200)}\n`);
      log.end(() => { void finalizeRun(record, 1); });
    });
    child.on('close', (code) => {
      log.end(() => { void finalizeRun(record, code ?? 1); });
    });
    console.log(`[android-runner] start ${id} ids=${ids.join(',')} specs=${specArgs.join(',')}`);
  };
  void launch();
  return { code: 202, run: { ...record, cases: record.cases.map((c) => ({ ...c })) } };
}

/* ── 重启恢复：清理遗留 running / 导入历史 run.json ── */
function cleanupOrphans() {
  const rows = db.prepare("SELECT * FROM runs WHERE status='running'").all();
  for (const row of rows) {
    if (row.pid && pidAlive(row.pid)) killTree(row.pid);
    const rec = rowToRecord(row);
    rec.status = 'aborted';
    rec.error = rec.error || 'runner 重启，遗留 running 已判定中断';
    rec.finishedAt = new Date().toISOString();
    dbUpsertRun(rec);
    writeJson(path.join(RUNS, rec.id, 'run.json'), rec);
  }
  db.prepare("UPDATE run_queue SET status='done', finished_at=?, error='runner 重启' WHERE status='running'").run(Date.now());
}
function dbImportLegacy() {
  if (!fs.existsSync(RUNS)) return;
  for (const name of fs.readdirSync(RUNS)) {
    if (!RUN_ID_RE.test(name)) continue;
    const rec = readJson(path.join(RUNS, name, 'run.json'), null);
    if (!rec || rec.platform !== PLATFORM || !Array.isArray(rec.cases)) continue;
    if (db.prepare('SELECT 1 FROM runs WHERE id=?').get(name)) continue;
    try {
      dbUpsertRun(rec);
      for (const item of rec.cases) dbUpsertCase(name, item);
    } catch { /* ignore broken */ }
  }
}

/* ── SSE 广播：runs / cases 签名变化 ── */
const runsStreamClients = new Set();
const caseStreamClients = new Set();
let lastRunsSignature = '';
let lastCaseSignature = '';
setInterval(() => {
  if (!runsStreamClients.size) return;
  let runs;
  try { runs = dbListRuns(50); } catch { return; }
  const signature = runsSignature(runs);
  if (signature === lastRunsSignature) return;
  lastRunsSignature = signature;
  const payload = JSON.stringify({ sig: signature, count: runs.length, running: runs.some((run) => run.status === 'running'), platform: PLATFORM });
  for (const client of runsStreamClients) {
    try { client.write(`event: runs\ndata: ${payload}\n\n`); } catch { /* ignore */ }
  }
}, 1500).unref();
setInterval(() => {
  if (!caseStreamClients.size) return;
  let catalog;
  try { catalog = loadCaseCatalog(); } catch { return; }
  const visible = visibleCases(catalog);
  const signature = caseSignature(visible);
  if (signature === lastCaseSignature) return;
  lastCaseSignature = signature;
  const payload = JSON.stringify({ sig: signature, count: visible.length, platform: PLATFORM });
  for (const client of caseStreamClients) {
    try { client.write(`event: cases\ndata: ${payload}\n\n`); } catch { /* ignore */ }
  }
}, 1500).unref();

/* ── 文件服务 / SSE 日志 / ZIP ── */
function mimeOf(file, fallbackType = 'application/octet-stream') {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.log' || ext === '.txt') return 'text/plain; charset=utf-8';
  if (ext === '.zip') return 'application/zip';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mp4') return 'video/mp4';
  return fallbackType;
}
function logCosRead(runId, rel, startedAt, result, extra = '') {
  console.log(`${new Date().toISOString()} [android-cos-read] runId=${runId} object=${rel} result=${result} ms=${Date.now() - startedAt}${extra}`);
}
async function serveFile(req, res, file, { download = null, runId = null, rel = null, fallbackType = 'application/octet-stream' } = {}) {
  let stat = null;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    if (runId && rel && cosReadEnabled()) {
      const startedAt = Date.now();
      try {
        const obj = await cosOpenStream(`${runId}/${rel}`);
        const headers = {
          'content-type': mimeOf(rel, fallbackType),
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        };
        if (obj.headers['content-length']) headers['content-length'] = String(obj.headers['content-length']);
        if (download) headers['content-disposition'] = `attachment; filename="${download}"`;
        res.writeHead(200, headers);
        logCosRead(runId, rel, startedAt, 'hit');
        obj.stream.on('error', (error) => { try { res.destroy(error); } catch { /* ignore */ } });
        obj.stream.pipe(res);
        return true;
      } catch (error) {
        const info = cosErrorInfo(error);
        logCosRead(runId, rel, startedAt, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
        if (info.status === 404) { json(res, 404, { error: 'not-found' }); return true; }
        json(res, 502, { error: 'cos-unavailable' });
        return true;
      }
    }
    if (!stat) { json(res, 404, { error: 'not-found' }); return true; }
    json(res, 404, { error: 'not-file' });
    return true;
  }
  const headers = {
    'content-type': mimeOf(file, fallbackType),
    'content-length': stat.size,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  };
  if (download) headers['content-disposition'] = `attachment; filename="${download}"`;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
  return true;
}
async function streamLogFromCos(req, res, id) {
  const rel = 'run.log';
  const startedAt = Date.now();
  let body;
  try {
    body = (await cosGetBuffer(`${id}/${rel}`)).buffer;
  } catch (error) {
    const info = cosErrorInfo(error);
    logCosRead(id, rel, startedAt, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
    if (!res.headersSent) json(res, info.status === 404 ? 404 : 502, { error: info.status === 404 ? 'not-found' : 'cos-unavailable' });
    return;
  }
  logCosRead(id, rel, startedAt, 'hit');
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-store',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
  });
  res.write(': connected\n\n');
  const text = body.toString('utf8');
  for (const line of text.split(/\r?\n/)) if (line) res.write(`data: ${line}\n\n`);
  const rec = dbGetRun(id);
  res.write(`event: end\ndata: ${JSON.stringify({ status: rec?.status || 'unknown' })}\n\n`);
  try { res.end(); } catch { /* ignore */ }
}
function streamLog(req, res, id) {
  const file = path.join(RUNS, id, 'run.log');
  if (!fs.existsSync(file) && cosReadEnabled()) {
    void streamLogFromCos(req, res, id).catch((error) => {
      console.error(`${new Date().toISOString()} [android-cos-read] streamLog 异常 runId=${id}: ${String(error?.message || error).slice(0, 200)}`);
      try { if (!res.headersSent) json(res, 502, { error: 'cos-unavailable' }); else res.end(); } catch { /* ignore */ }
    });
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-store',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
  });
  res.write(': connected\n\n');
  let offset = 0;
  let closed = false;
  const finish = () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    clearInterval(ping);
    try { res.end(); } catch { /* ignore */ }
  };
  const pump = () => {
    if (closed) return;
    let size = 0;
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > offset) {
      const fd = fs.openSync(file, 'r');
      const len = size - offset;
      const buf = Buffer.alloc(len);
      try { fs.readSync(fd, buf, 0, len, offset); } finally { fs.closeSync(fd); }
      offset = size;
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) if (line) res.write(`data: ${line}\n\n`);
    }
    const rec = dbGetRun(id);
    if (rec && rec.status !== 'running' && offset >= size) {
      res.write(`event: end\ndata: ${JSON.stringify({ status: rec.status })}\n\n`);
      finish();
    }
  };
  const timer = setInterval(pump, 500);
  const ping = setInterval(() => { if (!closed) res.write(': ping\n\n'); }, 15_000);
  req.on('close', finish);
  pump();
}
function zipRun(id) {
  const dir = path.join(RUNS, id);
  if (!fs.existsSync(dir)) return null;
  const out = path.join(dir, `${id}.zip`);
  try { fs.rmSync(out, { force: true }); } catch { /* ignore */ }
  let file = null;
  try {
    const r = spawnSync('tar', ['-a', '-c', '-f', out, '-C', dir, '--exclude', path.basename(out), '.'], { stdio: 'ignore' });
    if (r.status === 0 && fs.existsSync(out)) file = out;
  } catch { /* fallback */ }
  if (!file) {
    try {
      const r = spawnSync('powershell', ['-NoProfile', '-Command', `Compress-Archive -Path '${dir}\\*' -DestinationPath '${out}' -Force`], { stdio: 'ignore' });
      if (r.status === 0 && fs.existsSync(out)) file = out;
    } catch { /* ignore */ }
  }
  return file;
}

dbImportLegacy();
cleanupOrphans();
initSchedules();

/* ── HTTP 服务 ── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const p = url.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }
  try {
    if (p === '/api/health' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        service: 'redname-android-runner',
        platform: PLATFORM,
        sqlite: true,
        busy: Boolean(active),
        active: active?.record?.id || null,
        at: new Date().toISOString(),
      });
    }
    if (p === '/api/cases/stream' && req.method === 'GET') {
      const catalog = loadCaseCatalog();
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'access-control-allow-origin': '*',
      });
      res.write(': connected\n\n');
      const visible = visibleCases(catalog);
      res.write(`event: cases\ndata: ${JSON.stringify({ sig: caseSignature(visible), count: visible.length, platform: PLATFORM })}\n\n`);
      caseStreamClients.add(res);
      const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
      req.on('close', () => { clearInterval(heartbeat); caseStreamClients.delete(res); });
      return true;
    }
    if (p === '/api/cases' && req.method === 'GET') {
      const catalog = loadCaseCatalog();
      const visible = visibleCases(catalog);
      const sig = caseSignature(visible);
      res.setHeader('cache-control', 'no-store');
      if (url.searchParams.has('sigOnly')) return json(res, 200, { platform: PLATFORM, sig });
      return json(res, 200, { platform: PLATFORM, cases: visible, groups: catalog.groups, sig });
    }
    if (p === '/api/schedules' && req.method === 'GET') {
      const list = readSchedules();
      for (const item of list) if (item.enabled && !item.nextRunAt) scheduleNext(item);
      return json(res, 200, { platform: PLATFORM, schedules: list });
    }
    if (p === '/api/schedules' && req.method === 'POST') {
      const parsed = await readJsonRequest(req, res);
      if (parsed.error) return true;
      const body = parsed.body;
      const catalog = loadCaseCatalog();
      const byKey = caseIndex(catalog);
      const ids = resolveIds(body, catalog);
      const rawIds = Array.isArray(body.ids) ? body.ids.map(String) : ids;
      const unknown = rawIds.filter((id) => !byKey.has(id));
      if (!ids.length) return json(res, 400, { error: 'ids-required' });
      if (unknown.length) return json(res, 400, { error: `unknown-ids:${unknown.join(',')}` });
      const cron = String(body.cron || '').trim();
      if (!parseCron(cron)) return json(res, 400, { error: 'invalid-cron' });
      const list = readSchedules();
      const id = body.id ? String(body.id) : `sch-${Date.now()}`;
      const item = list.find((s) => s.id === id) || { id, createdAt: new Date().toISOString() };
      item.name = String(body.name || '').trim() || `定时任务 ${ids.join(',')}`;
      item.ids = ids;
      item.cron = cron;
      item.enabled = body.enabled !== false;
      item.platform = PLATFORM;
      scheduleNext(item);
      if (!list.includes(item)) list.push(item);
      writeSchedules(list);
      return json(res, 200, { platform: PLATFORM, ok: true, schedule: item, schedules: list });
    }
    const scheduleRoute = p.match(/^\/api\/schedules\/([^/]+)(?:\/(run))?$/);
    if (scheduleRoute) {
      const id = decodeURIComponent(scheduleRoute[1]);
      const action = scheduleRoute[2] || '';
      const list = readSchedules();
      const item = list.find((s) => s.id === id);
      if (!item) return json(res, 404, { error: 'schedule-not-found' });
      if (action === 'run' && req.method === 'POST') {
        const result = enqueueOrStart({ ids: item.ids, taskName: item.name, trigger: `定时任务 · ${item.name}` });
        if (result.code !== 202) return json(res, result.code, { error: result.error, run: result.run || null });
        item.lastRunAt = new Date().toISOString();
        item.lastStatus = result.queued ? 'queued' : 'running';
        item.nextRunAt = nextCron(item.cron)?.toISOString() ?? null;
        writeSchedules(list);
        return json(res, 202, { platform: PLATFORM, ok: true, queued: Boolean(result.queued), queueItem: result.item || null, run: result.run || null, schedule: item });
      }
      if (req.method === 'PATCH') {
        const parsed = await readJsonRequest(req, res);
        if (parsed.error) return true;
        const body = parsed.body;
        if (typeof body.enabled === 'boolean') item.enabled = body.enabled;
        if (body.name) item.name = String(body.name);
        if (body.ids) {
          const catalog = loadCaseCatalog();
          const byKey = caseIndex(catalog);
          const ids = resolveIds(body, catalog);
          const rawIds = Array.isArray(body.ids) ? body.ids.map(String) : ids;
          const unknown = rawIds.filter((x) => !byKey.has(x));
          if (unknown.length) return json(res, 400, { error: `unknown-ids:${unknown.join(',')}` });
          item.ids = ids;
        }
        if (body.cron) {
          if (!parseCron(String(body.cron))) return json(res, 400, { error: 'invalid-cron' });
          item.cron = String(body.cron);
        }
        scheduleNext(item);
        writeSchedules(list);
        return json(res, 200, { platform: PLATFORM, ok: true, schedule: item, schedules: list });
      }
      if (req.method === 'DELETE') {
        const next = list.filter((s) => s.id !== id);
        writeSchedules(next);
        return json(res, 200, { platform: PLATFORM, ok: true, schedules: next });
      }
    }
    if (p === '/api/runs/stream' && req.method === 'GET') {
      const runs = dbListRuns(50);
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'access-control-allow-origin': '*',
      });
      res.write(': connected\n\n');
      res.write(`event: runs\ndata: ${JSON.stringify({ sig: runsSignature(runs), count: runs.length, platform: PLATFORM })}\n\n`);
      runsStreamClients.add(res);
      const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 15000);
      req.on('close', () => { clearInterval(heartbeat); runsStreamClients.delete(res); });
      return true;
    }
    if (p === '/api/runs' && req.method === 'GET') {
      const runs = dbListRuns(50);
      const activeRuns = activeRunIds();
      if (url.searchParams.has('sigOnly')) return json(res, 200, { platform: PLATFORM, sig: runsSignature(runs) });
      return json(res, 200, { platform: PLATFORM, runs, busy: activeRuns[0] || null, activeRuns, sig: runsSignature(runs) });
    }
    if (p === '/api/runs' && req.method === 'POST') {
      const parsed = await readJsonRequest(req, res);
      if (parsed.error) return true;
      const result = enqueueOrStart(parsed.body);
      if (result.error) return json(res, result.code, { platform: PLATFORM, error: result.error, run: result.run || null, runs: dbListRuns(50) });
      return json(res, result.code, { platform: PLATFORM, ok: true, run: result.run || null, queued: Boolean(result.queued), queueItem: result.item || null });
    }
    if (p === '/api/queue' && req.method === 'GET') {
      const activeRuns = activeRunIds();
      return json(res, 200, {
        platform: PLATFORM,
        enabled: QUEUE_ON,
        active: activeRuns[0] || null,
        activeRuns,
        queue: queueList(),
      });
    }
    if (p === '/api/queue' && req.method === 'POST') {
      const parsed = await readJsonRequest(req, res);
      if (parsed.error) return true;
      const body = parsed.body;
      const r = queueEnqueue({ ids: body.ids, taskName: body.taskName || body.task_name, trigger: body.trigger || '手动入队', priority: body.priority });
      return json(res, r.code, r.error ? { error: r.error } : { platform: PLATFORM, ok: true, item: r.item, queue: queueList() });
    }
    const queueCancelRoute = p.match(/^\/api\/queue\/([^/]+)\/cancel$/);
    if (queueCancelRoute && req.method === 'POST') {
      const r = queueCancel(decodeURIComponent(queueCancelRoute[1]));
      return json(res, r.code, r.error ? { error: r.error } : { platform: PLATFORM, ok: true, item: r.item, queue: queueList() });
    }
    const queuePriorityRoute = p.match(/^\/api\/queue\/([^/]+)\/priority$/);
    if (queuePriorityRoute && req.method === 'POST') {
      const parsed = await readJsonRequest(req, res);
      if (parsed.error) return true;
      const r = queuePriority(decodeURIComponent(queuePriorityRoute[1]), parsed.body.priority);
      return json(res, r.code, r.error ? { error: r.error } : { platform: PLATFORM, ok: true, item: r.item, queue: queueList() });
    }
    const runIdOf = (raw) => {
      const id = decodeURIComponent(raw);
      return RUN_ID_RE.test(id) ? id : null;
    };
    const download = p.match(/^\/api\/runs\/([^/]+)\/download$/);
    if (download && req.method === 'GET') {
      const id = runIdOf(download[1]);
      if (!id) return json(res, 404, { error: 'run-not-found' });
      const run = dbGetRun(id);
      if (!run) return json(res, 404, { error: 'run-not-found' });
      if (run.status === 'running') return json(res, 409, { error: 'run-not-finished' });
      const file = zipRun(id);
      if (!file) {
        if (cosReadEnabled()) {
          const rel = `${id}.zip`;
          const startedAt = Date.now();
          try {
            const obj = await cosOpenStream(`${id}/${rel}`);
            const headers = {
              'content-type': 'application/zip',
              'cache-control': 'no-store',
              'access-control-allow-origin': '*',
              'content-disposition': `attachment; filename="${id}.zip"`,
            };
            if (obj.headers['content-length']) headers['content-length'] = String(obj.headers['content-length']);
            res.writeHead(200, headers);
            logCosRead(id, rel, startedAt, 'hit');
            obj.stream.on('error', (error) => { try { res.destroy(error); } catch { /* ignore */ } });
            obj.stream.pipe(res);
            return true;
          } catch (error) {
            const info = cosErrorInfo(error);
            logCosRead(id, rel, startedAt, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
            if (info.status === 404) return json(res, 404, { error: 'zip-not-found' });
            return json(res, 502, { error: 'cos-unavailable' });
          }
        }
        return json(res, 500, { error: 'zip-failed' });
      }
      return serveFile(req, res, file, { download: `${id}.zip` });
    }
    const stream = p.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (stream && req.method === 'GET') {
      const id = runIdOf(stream[1]);
      if (!id || !dbGetRun(id)) return json(res, 404, { error: 'run-not-found' });
      return streamLog(req, res, id);
    }
    const detail = p.match(/^\/api\/runs\/([^/]+)$/);
    if (detail && req.method === 'GET') {
      const id = runIdOf(detail[1]);
      const run = id ? dbGetRun(id) : null;
      return run ? json(res, 200, { platform: PLATFORM, run }) : json(res, 404, { error: 'run-not-found' });
    }
    if (detail && req.method === 'DELETE') {
      const id = runIdOf(detail[1]);
      const run = id ? dbGetRun(id) : null;
      if (!run) return json(res, 404, { error: 'run-not-found' });
      if (run.status === 'running') {
        if (!active || active.record?.id !== id) return json(res, 409, { error: 'run-running' });
        writeJson(path.join(INTERRUPT, `${id}.json`), { at: new Date().toISOString(), by: 'delete' });
        return json(res, 202, { ok: true, interrupted: true, id });
      }
      db.prepare('DELETE FROM run_cases WHERE run_id = ?').run(id);
      db.prepare('DELETE FROM runs WHERE id = ?').run(id);
      try { fs.rmSync(path.join(RUNS, id), { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(path.join(INTERRUPT, `${id}.json`), { force: true }); } catch { /* ignore */ }
      return json(res, 200, { platform: PLATFORM, ok: true, id });
    }
    const interrupt = p.match(/^\/api\/runs\/([^/]+)\/interrupt$/);
    if (interrupt && req.method === 'POST') {
      const id = runIdOf(interrupt[1]);
      if (!id || !active || active.record?.id !== id) return json(res, 409, { error: 'not-running' });
      writeJson(path.join(INTERRUPT, `${id}.json`), { at: new Date().toISOString(), by: 'api' });
      return json(res, 202, { platform: PLATFORM, ok: true, runId: id });
    }
    const log = p.match(/^\/api\/runs\/([^/]+)\/log$/);
    if (log && req.method === 'GET') {
      const id = runIdOf(log[1]);
      if (!id) return json(res, 404, { error: 'not-found' });
      return serveFile(req, res, path.join(RUNS, id, 'run.log'),
        { download: `${id}.log`, runId: id, rel: 'run.log', fallbackType: 'text/plain; charset=utf-8' });
    }
    const shot = p.match(/^\/api\/runs\/([^/]+)\/shot\/([^/]+)$/);
    if (shot && req.method === 'GET') {
      const id = runIdOf(shot[1]);
      if (!id) return json(res, 404, { error: 'not-found' });
      const name = path.basename(decodeURIComponent(shot[2]));
      if (!/^[A-Za-z0-9._-]+\.(png|jpe?g|webp|webm|mp4)$/i.test(name)) return json(res, 400, { error: 'invalid-shot-name' });
      return serveFile(req, res, path.join(RUNS, id, 'shots', name), { runId: id, rel: `shots/${name}` });
    }
    return json(res, 404, { error: 'not-found' });
  } catch (error) {
    try {
      if (!res.headersSent) return json(res, 500, { error: String(error?.message || error).slice(0, 200) });
      res.end();
    } catch { /* ignore */ }
  }
});

setInterval(queueTick, 2_000);
setInterval(checkSchedules, 30_000);

server.once('error', (error) => {
  console.error(`[android-runner] listen-failed: ${String(error?.code || error?.message || error)}`);
  releaseLock();
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({ platform: PLATFORM, service: 'redname-android-runner', address: HOST, port: server.address().port, status: 'listening' }));
});
