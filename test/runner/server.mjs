#!/usr/bin/env node
/**
 * RED NAME 本地跑测服务（runner）
 *
 * 远端页面只负责发起 + 展示；执行与数据在本机。参考 dzs/ui_test platform：
 *   - 一次提交 = 一个 batch（可含 1..N 条用例），batchId 聚合展示
 *   - 执行层：单进程 + 单实例锁 + 任务超时 + 中断标记（单账号/单浏览器，并发必须 1）
 *   - 归档层：node:sqlite（runs / run_cases），产物（log/shots）落盘
 *   - 状态：passed/failed/running/aborted/interrupted，进程退出后以 summary 为准
 *
 * API：
 *   POST /api/runs                 {ids:[], taskName?} → 一个 batch
 *   GET  /api/runs                 最近任务（含 cases）
 *   GET  /api/runs/:id             任务详情
 *   POST /api/runs/:id/interrupt   中断当前跑测
 *   GET  /api/runs/:id/log         下载日志
 *   GET  /api/runs/:id/shot/:name  截图
 *   GET  /api/cases                用例目录
 *   GET  /api/health
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { GROUP_SCENES } from '../flows/spec-scene.mjs';
import { cosReadEnabled, cosOpenStream, cosGetBuffer, cosErrorInfo } from './cos-store.mjs';
import { PATHS, INSTANCE_HOME } from '../instance-paths.mjs';
import { loadEnv } from '../env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.resolve(HERE, '..');
const REPO = path.resolve(TEST, '..');
// 运行态路径走 instance-paths：未设 RN_INSTANCE_HOME 时逐项回落为下列生产默认值（零行为变化）；
// 设置后落到实例目录，使多账号多 agent 可各自起 runner 而不互相覆盖 runs/lock/db。
const RUNS = PATHS.runs;
const INTERRUPT = PATHS.interrupt;
const REPORTS = PATHS.recordingReports;
const ARTIFACTS = PATHS.artifacts;
const LOCK = PATHS.runnerLock;
const DB_FILE = PATHS.runnerDb;
const CASES_FILE = path.join(HERE, 'cases.json');
const SCHEDULES_FILE = PATHS.schedules;
const PORT = Number(process.env.RN_RUNNER_PORT || 8787);
const HOST = process.env.RN_RUNNER_HOST || '0.0.0.0';
const JOB_TIMEOUT_MS = Number(process.env.RN_RUNNER_TIMEOUT_MS || 30 * 60 * 1000);

/* ── 三路并发 lane 配置（单入口 8787 调度） ──
 * 仅当不在隔离实例中（RN_INSTANCE_HOME 为空）、RN_LANES !== '0' 且 test/runner/lanes.json 存在时启用。
 * 凭据只在运行时从 .secrets/account-pool.json 或 test/.env.local 解析，不落日志、不写进本文件。 */
const LANES_FILE = path.join(HERE, 'lanes.json');
function loadLaneConfig() {
  if (INSTANCE_HOME || process.env.RN_LANES === '0') return [];
  const cfg = readJson(LANES_FILE, null);
  if (!cfg || cfg.enabled === false) return [];
  const raw = Array.isArray(cfg.lanes) ? cfg.lanes : [];
  if (!raw.length) return [];
  const pool = readJson(path.join(REPO, '.secrets', 'account-pool.json'), { accounts: [] });
  let fileEnv = {};
  try { fileEnv = loadEnv(); } catch { fileEnv = {}; }
  return raw.map((item, idx) => {
    const id = String(item.id || `lane-${idx + 1}`).trim();
    const accountId = String(item.accountId || item.account || '').trim();
    const acc = (pool.accounts || []).find((x) => x.id === accountId) || null;
    let cred = acc ? { password: acc.password, openid: acc.openid, baseUrl: acc.baseUrl, realm: acc.realm, state: acc.state } : null;
    if (!cred && fileEnv.RN_USER === accountId) {
      let origin = 'https://rn-test.zaohua.top';
      try { origin = new URL(fileEnv.RN_BASE_URL).origin; } catch { /* ignore */ }
      cred = { password: fileEnv.RN_PASSWORD, openid: fileEnv.RN_OPENID, baseUrl: origin, realm: fileEnv.RN_REALM, state: 'ready' };
    }
    cred = cred || {};
    const home = path.resolve(REPO, item.home || `.runs/lanes/${id}`);
    const profile = path.resolve(REPO, item.profile || `.chrome-profiles/RN-${id.toUpperCase()}`);
    const cdpPort = Number(item.cdpPort ?? item.cdp ?? (9381 + idx));
    return {
      id,
      accountId,
      role: item.role === 'fix' ? 'fix' : 'test',
      home,
      profile,
      cdpPort,
      slot: String(item.slot || id),
      enter: item.enter !== false,
      baseUrl: String(cred.baseUrl || 'https://rn-test.zaohua.top').replace(/\/game\/?$/, '').replace(/\/+$/, ''),
      userId: accountId,
      password: cred.password || null,
      openid: cred.openid || null,
      realm: String(item.realm || cred.realm || '5'),
      accountState: cred.state || null,
    };
  }).filter((l) => l.accountId && Number.isInteger(l.cdpPort) && l.cdpPort > 0);
}
const LANE_CFG = loadLaneConfig();
const MULTI_LANE = LANE_CFG.length > 0;
const laneStates = new Map(LANE_CFG.map((l) => [l.id, { ...l, active: null, ready: false, disabled: false, error: null, parkTimer: null, parked: false }]));
const multiBatches = new Map();

async function cdpUp(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) });
    return r.ok;
  } catch { return false; }
}

async function cdpNavigateLane(port, url) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) })).json();
    const page = list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl);
    if (!page) return false;
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; setTimeout(reject, 2500); });
    ws.send(JSON.stringify({ id: 1, method: 'Page.navigate', params: { url } }));
    await new Promise((r) => setTimeout(r, 700));
    ws.close();
    return true;
  } catch { return false; }
}

async function parkLanePage(lane) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${lane.cdpPort}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
    const page = list.find((x) => x.type === 'page');
    if (!page || /^about:blank/i.test(page.url || '')) return { ok: true, skipped: true };
    if (!/zaohua\.top/.test(page.url || '')) return { ok: false, reason: 'not-game-page' };
    await cdpNavigateLane(lane.cdpPort, 'about:blank');
    console.log(`[lanes] ${lane.id} parked idle`);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error).slice(0, 80) };
  }
}

async function wakeLanePage(lane) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${lane.cdpPort}/json/list`, { signal: AbortSignal.timeout(2500) })).json();
    const page = list.find((x) => x.type === 'page');
    if (!page) return false;
    if (!/^about:blank/i.test(page.url || '')) return true;
    await cdpNavigateLane(lane.cdpPort, `${lane.baseUrl}/game/`);
    for (let i = 0; i < 12; i += 1) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        const cur = await (await fetch(`http://127.0.0.1:${lane.cdpPort}/json/list`, { signal: AbortSignal.timeout(1500) })).json();
        if (cur.some((x) => x.type === 'page' && /zaohua\.top/.test(x.url || ''))) break;
      } catch { /* retry */ }
    }
    console.log(`[lanes] ${lane.id} woken for run`);
    return true;
  } catch { return false; }
}

async function ensureLaneSession(lane) {
  const file = path.join(lane.home, 'session', 'game-session.json');
  try {
    const cur = readJson(file, null);
    if (cur?.token && cur?.openid === lane.openid && (!cur.expires || Number(cur.expires) * 1000 > Date.now() + 60_000)) {
      let valid = false;
      try {
        const r = await fetch(`${lane.baseUrl}/api/realm/me`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cur.token}` },
          body: '{}',
          signal: AbortSignal.timeout(5000),
        });
        const j = await r.json().catch(() => null);
        const d = j?.data ?? j ?? {};
        valid = r.ok && (j?.code === 0 || j?.code == null) && d?.openid === lane.openid;
      } catch { valid = false; }
      if (valid) return { ok: true, reused: true };
    }
  } catch { /* ignore */ }
  if (!lane.password) return { ok: false, reason: 'missing-credentials' };
  const headers = {
    'Content-Type': 'application/json',
    'X-Redname-Client-Version': '0.1.0',
    'X-Redname-Client-Proto': '83',
    'X-Redname-Client-Platform': 'web',
    'X-Redname-Client-Channel': 'web',
    'X-Redname-Ace-Platform': '2',
    'X-Redname-Device-Id': crypto.randomUUID(),
  };
  let res;
  try {
    res = await fetch(`${lane.baseUrl}/api/realm/login`, {
      method: 'POST', headers,
      body: JSON.stringify({ name: lane.userId, password: lane.password, op_id: crypto.randomUUID() }),
    });
  } catch (error) {
    return { ok: false, reason: `network:${String(error?.message ?? error).slice(0, 80)}` };
  }
  const j = await res.json().catch(() => null);
  const d = j?.data ?? j ?? {};
  if (!d?.token || !d?.openid) return { ok: false, reason: `login-${j?.code ?? res.status}` };
  if (lane.openid && d.openid !== lane.openid) return { ok: false, reason: 'openid-mismatch' };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      openid: d.openid,
      token: d.token,
      expires: Number(d.expires) || null,
      realm: lane.realm || null,
      epoch: null,
      scene: null,
      savedAt: new Date().toISOString(),
    }), { mode: 0o600 });
  } catch (error) {
    return { ok: false, reason: `write:${String(error?.message ?? error).slice(0, 80)}` };
  }
  return { ok: true, seeded: true };
}

async function ensureLaneBrowser(lane) {
  if (await cdpUp(lane.cdpPort)) return { ok: true, reused: true };
  fs.mkdirSync(lane.home, { recursive: true });
  const logFile = path.join(lane.home, 'chrome.log');
  const out = fs.openSync(logFile, 'a');
  const headless = String(process.env.RN_HEADLESS ?? '1').trim() !== '0';
  const viewport = headless ? String(process.env.RN_HEADLESS_VIEWPORT || '960x540') : '1920x1080';
  const args = [
    path.join(REPO, 'tools/recorder/lumine2/launch-game-chrome.mjs'),
    `--profile=${lane.profile}`,
    `--cdp-port=${lane.cdpPort}`,
    `--viewport=${viewport}`,
    `--url=${lane.baseUrl}/game`,
    ...(lane.enter ? ['--enter'] : []),
    ...(headless ? ['--headless'] : []),
  ];
  const child = spawn(process.execPath, args, {
    cwd: REPO,
    env: { ...process.env, RN_HEADLESS: headless ? '1' : '0', RN_ENV_FILE: path.join(lane.home, '.env.lane') },
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 1000));
    if (await cdpUp(lane.cdpPort)) return { ok: true, started: true, pid: child.pid };
  }
  return { ok: false, reason: 'cdp-timeout' };
}

async function prepareLanes() {
  await Promise.all([...laneStates.values()].map(async (lane) => {
    const s = await ensureLaneSession(lane);
    lane.session = s;
    if (!s.ok) {
      lane.disabled = true;
      lane.error = `session:${s.reason}`;
      console.error(`[lanes] ${lane.id} account=${lane.accountId} cdp=${lane.cdpPort} session=${s.reason}`);
      return;
    }
    const b = await ensureLaneBrowser(lane);
    lane.ready = b.ok;
    if (!b.ok) lane.error = `browser:${b.reason}`;
    console.log(`[lanes] ${lane.id} account=${lane.accountId} cdp=${lane.cdpPort} session=${s.reused ? 'reuse' : s.seeded ? 'seed' : 'ok'} browser=${b.ok ? (b.reused ? 'reuse' : 'start') : b.reason}`);
  }));
}

/* ── 用例目录：按 test/specs 动态扫描（参考 dzs platform 的 case manifest） ──
 * 只有带 spec 的用例才展示；cases.json 提供展示元数据覆盖（name/module/scene/tags）。
 * 新增/修改脚本后无需重启 runner：/api/cases 每次请求重新扫描，前端经 SSE 刷新。
 */
const SPECS_DIR = path.join(TEST, 'specs');
const HIDDEN_CASES = new Set(['ROW-012', 'ROW-013', 'ROW-014']); // 前端展示 012-014 串联，原子用例保留但不下发
const NAME_OVERRIDES = { 'ROW-012': '与烙印经纪人交谈', 'ROW-013': '甲板餐盘踢翻后回话', 'ROW-014': '乘偷渡艇突围' };
const SCENE_MODULE = { prison: '序章 / 红名号', motel: '迈阿密 / 汽车旅馆', roam: '迈阿密 / 城区' };
const GROUP_NAMES = { P: '序章 · 红名号', B: '迈阿密 · 汽车旅馆', C: '迈阿密 · 城区', A: '迈阿密 · 城区' };

function readCaseOverrides() {
  const data = readJson(CASES_FILE, { cases: [] });
  const map = new Map();
  for (const item of Array.isArray(data?.cases) ? data.cases : []) {
    if (!item) continue;
    map.set(String(item.caseId || `ROW-${item.id}`), item);
  }
  return map;
}

function sceneForCase(caseId) {
  const short = caseId.replace(/^ROW-/, '');
  for (const group of Object.values(GROUP_SCENES)) {
    if (group.ids.includes(short)) return group.scene;
  }
  return '';
}

/** 脚本开头的业务流注释（/** ... *\/ 或连续 // 行），给前端 hover 展示用；不落库、不进签名。 */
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
    files = fs.readdirSync(SPECS_DIR).filter((name) => /^ROW-.*\.spec\.mjs$/.test(name) && !/-tmp\.spec\.mjs$/.test(name));
  } catch { files = []; }

  const cases = [];
  for (const file of files) {
    const caseId = file.replace(/\.spec\.mjs$/, '');
    const short = caseId.replace(/^ROW-/, '');
    const override = overrides.get(caseId) || {};
    // cases.json 里 `hidden:true` 可临时下架（下次 /api/cases 请求生效）；HIDDEN_CASES 为代码内置
    const hidden = HIDDEN_CASES.has(caseId) || override.hidden === true || override.hidden === 'true';
    const scene = String(override.scene || sceneForCase(caseId) || '');
    let pack = {};
    try { pack = readJson(path.join(REPO, 'case-packs', `red_name_rows-${short}`, 'case.json'), {}); } catch { /* ignore */ }
    const packName = String(pack?.title || pack?.name || '').replace(/（[^）]*ROW-[^）]*）\s*$/, '').trim();
    cases.push({
      id: String(override.id || short),
      caseId,
      name: String(NAME_OVERRIDES[caseId] || override.name || packName || caseId).trim(),
      module: String(override.module || pack?.module || SCENE_MODULE[scene] || '冒烟用例').trim(),
      scene,
      spec: `test/specs/${caseId}.spec.mjs`,
      doc: readSpecDoc(file),
      tags: Array.isArray(override.tags) ? override.tags : ['spec'],
      hidden,
      selfScene: override.selfScene === true || override.selfScene === 'true',
      alwaysShow: override.alwaysShow === true || override.alwaysShow === 'true',
    });
  }
  cases.sort((a, b) => (parseInt(a.id, 10) || 0) - (parseInt(b.id, 10) || 0) || a.id.localeCompare(b.id));

  const visible = cases.filter((item) => !item.hidden);
  const available = new Set(visible.map((c) => c.id));
  const groups = Object.keys(GROUP_NAMES)
    .filter((gid) => GROUP_SCENES[gid])
    .map((gid) => ({
      id: gid,
      name: GROUP_NAMES[gid],
      scene: GROUP_SCENES[gid].scene,
      ids: GROUP_SCENES[gid].ids.filter((id) => available.has(id)),
    }));

  if (!cases.length) {
    const fallback = [...overrides.values()]
      .filter((item) => item?.id)
      .map((item) => ({ ...item, caseId: item.caseId || `ROW-${item.id}`, tags: item.tags || ['spec'], hidden: HIDDEN_CASES.has(String(item.caseId || '')) || item.hidden === true || item.hidden === 'true' }));
    return { cases: fallback, groups };
  }
  return { cases, groups };
}

function caseIndexOf(catalog) {
  return new Map(catalog.cases.map((item) => [String(item.id), item]));
}

/**
 * 用例可见性（后端数据层）：
 *   - 默认 `passed`：只返回至少跑通过一次的用例（未跑/未通过先屏蔽）；
 *   - 在 runner/settings.json 写 `{ "casesMode": "all" }` 可切回全部（下个请求生效，无需改前端/重启）。
 */
function casesMode() {
  const cfg = readJson(path.join(HERE, 'settings.json'), {});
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
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}-${cases.length}`;
}

/* 任务列表变更推送：id/状态/计数/子用例状态任一变化即广播 */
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
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${(hash >>> 0).toString(36)}-${runs.length}`;
}

const runsStreamClients = new Set();
let lastRunsSignature = '';
setInterval(() => {
  if (!runsStreamClients.size) return;
  let runs;
  try { runs = dbListRuns(50); } catch { return; }
  const signature = runsSignature(runs);
  if (signature === lastRunsSignature) return;
  lastRunsSignature = signature;
  const payload = JSON.stringify({ sig: signature, count: runs.length, running: runs.some((run) => run.status === 'running') });
  for (const client of runsStreamClients) {
    try { client.write(`event: runs\ndata: ${payload}\n\n`); } catch { /* ignore */ }
  }
}, 1500).unref();

/* 用例目录变更推送：前端把它当作失效信号，收到不同签名就刷新列表 */
const caseStreamClients = new Set();
let lastCaseSignature = '';
setInterval(() => {
  if (!caseStreamClients.size) return;
  let catalog;
  try { catalog = loadCaseCatalog(); } catch { return; }
  const visible = visibleCases(catalog);
  const signature = caseSignature(visible);
  if (signature === lastCaseSignature) return;
  lastCaseSignature = signature;
  const payload = JSON.stringify({ sig: signature, count: visible.length });
  for (const client of caseStreamClients) {
    try { client.write(`event: cases\ndata: ${payload}\n\n`); } catch { /* ignore */ }
  }
}, 1500).unref();
const SHOT_LABELS = {
  '00-scene-ready': '场景就绪（重置/换图后）',
  '00-env': '环境初始化后',
  '01-ingame': '进城身份与 HUD',
  '02-tab': 'Tab 背包',
  '03-fire': '左键开火后',
  '01-prompt': 'NPC 交谈提示',
  '02-dialog-open': '对话首帧',
  '03-dialog-end': '对话结束',
  '04-after': '交互后',
  '05-quest': '任务推进',
};

fs.mkdirSync(RUNS, { recursive: true });
fs.mkdirSync(INTERRUPT, { recursive: true });

/* ── 单实例锁：同一台机器只允许一个 runner（单账号/单浏览器） ── */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

function releaseLock() {
  try { fs.rmSync(LOCK, { force: true }); } catch { /* ignore */ }
}

function acquireLock() {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fs.openSync(LOCK, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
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
        console.error(`[runner] another runner holds ${LOCK} pid=${owner.pid}; exiting`);
        return false;
      }
      try { fs.rmSync(LOCK, { force: true }); } catch { /* ignore */ }
    }
  }
  return false;
}

if (!acquireLock()) process.exit(1);

/* ── SQLite 归档层 ── */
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
  debug INTEGER,
  pid INTEGER,
  created_at INTEGER,
  lane TEXT,
  lanes_json TEXT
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
  scene TEXT,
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
// 旧库平滑升级：多路并发 lane 字段
for (const [table, col, type] of [['runs', 'lane', 'TEXT'], ['runs', 'lanes_json', 'TEXT'], ['run_queue', 'lane', 'TEXT']]) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); } catch { /* already exists */ }
}

function toMs(iso) {
  const n = Date.parse(String(iso || ''));
  return Number.isFinite(n) ? n : null;
}
function toIso(ms) {
  return ms ? new Date(ms).toISOString() : null;
}

function dbUpsertRun(record) {
  db.prepare(`
    INSERT INTO runs (id, batch_id, name, task_name, status, ids_json, total, passed, failed, skipped,
                      started_at, finished_at, duration_ms, log_path, error, trigger, debug, pid, created_at,
                      lane, lanes_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      status=excluded.status,
      total=excluded.total,
      passed=excluded.passed,
      failed=excluded.failed,
      skipped=excluded.skipped,
      finished_at=coalesce(excluded.finished_at, runs.finished_at),
      duration_ms=coalesce(excluded.duration_ms, runs.duration_ms),
      error=CASE WHEN excluded.error IS NULL THEN runs.error ELSE excluded.error END,
      pid=coalesce(excluded.pid, runs.pid),
      lane=excluded.lane,
      lanes_json=excluded.lanes_json
  `).run(
    record.id,
    record.batchId || record.batch || null,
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
    record.debug ? 1 : 0,
    record.pid || null,
    toMs(record.startedAt) || Date.now(),
    record.lane || null,
    record.lanes ? JSON.stringify(record.lanes) : null,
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
    item.id || '',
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
    name: row.name,
    module: row.module,
    status: row.status,
    durationMs: row.duration_ms,
    steps: JSON.parse(row.steps_json || '[]'),
    shots: JSON.parse(row.shots_json || '[]'),
    error: row.error || null,
  }));
}

/** 日志尾巴特征：runner 以前把 readLogTail 塞进 error，前端会原样渲染成大段 JSON/堆栈。 */
const LOG_TAIL_RE = /Error Context:|attachment #\d+:|Slow test file:|^[^{]*\{"ok":|trace\.zip|Test timeout of/m;

/**
 * 归一化任务的 error：只保留"给人看的一行摘要"，完整日志仍走 /api/runs/:id/log。
 * 兼容历史数据：旧记录里 error 是 2000 字日志尾巴，这里读取时统一压成摘要（不改库）。
 */
function summarizeRunError(rec) {
  const raw = String(rec?.error ?? '').trim();
  if (!raw) return null;
  const looksLikeLog = raw.includes('\n') && (LOG_TAIL_RE.test(raw) || raw.split('\n').length > 3);
  if (!looksLikeLog) return raw.slice(0, 240);
  const cases = Array.isArray(rec.cases) ? rec.cases : [];
  const failedIds = cases.filter((c) => c.status === 'failed').map((c) => c.id).filter(Boolean);
  const skippedCount = cases.filter((c) => c.status === 'skipped').length;
  const parts = [];
  if (failedIds.length) parts.push(`失败 ${failedIds.length} 条：${failedIds.join('、')}`);
  else if (Number(rec.failed) > 0) parts.push(`失败 ${Number(rec.failed)} 条`);
  if (skippedCount) parts.push(`跳过 ${skippedCount} 条`);
  const firstLine = raw.split('\n').map((s) => s.replace(/^\S*Z\s*/, '').trim()).find(Boolean) || '';
  const tail = parts.length ? "完整日志见「运行日志」" : "完整日志见「运行日志」";
  return `${parts.join('；') || firstLine.slice(0, 160) || '跑测未通过'}（${tail}）`;
}

function rowToRecord(row) {
  const rec = {
    id: row.id,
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
    trigger: row.trigger,
    debug: Boolean(row.debug),
    pid: row.pid || null,
    lane: row.lane || null,
    lanes: row.lanes_json ? JSON.parse(row.lanes_json) : null,
    cases: dbCases(row.id),
  };
  rec.error = summarizeRunError(rec);
  return rec;
}

function dbGetRun(id) {
  const row = db.prepare('SELECT * FROM runs WHERE id=?').get(id);
  return row ? rowToRecord(row) : null;
}

function listPage(params, total) {
  const size = [20, 50, 100].includes(Number(params.get('size'))) ? Number(params.get('size')) : 20;
  const page = Math.min(Math.max(1, Math.floor(Number(params.get('page')) || 1)), Math.max(1, Math.ceil(total / size)));
  return { page, size, total, offset: (page - 1) * size };
}

function dbListRuns(limit = 50) {
  return db.prepare('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?').all(limit).map(rowToRecord);
}

/* ── 轻量队列：SQLite FIFO + 单 worker（RN_QUEUE=0 可回退为 busy/409） ── */
const QUEUE_ON = process.env.RN_QUEUE !== '0';
const QUEUE_MAX = Number(process.env.RN_QUEUE_MAX || 500);

function queueObj(row) {
  return {
    id: row.id,
    ids: JSON.parse(row.ids_json || '[]'),
    scene: row.scene || null,
    taskName: row.task_name || null,
    trigger: row.trigger || null,
    priority: Number(row.priority) || 0,
    status: row.status,
    lane: row.lane || null,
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

function queueEnqueue({ ids, scene = null, taskName = null, trigger = '手动执行', priority = 0 }) {
  const catalog = loadCaseCatalog();
  const byId = caseIndexOf(catalog);
  const resolved = resolveIds({ ids }, catalog);
  if (!resolved.length) return { code: 400, error: 'ids-required' };
  const unknown = resolved.filter((id) => !byId.has(id));
  if (unknown.length) return { code: 400, error: `unknown-ids:${unknown.join(',')}` };
  const pending = db.prepare("SELECT COUNT(*) c FROM run_queue WHERE status='queued'").get()?.c || 0;
  if (pending >= QUEUE_MAX) return { code: 429, error: 'queue-full' };
  const now = Date.now();
  const id = `q-${now}-${Math.random().toString(36).slice(2, 8)}`;
  db.prepare(
    "INSERT INTO run_queue (id, ids_json, scene, task_name, trigger, priority, status, created_at) VALUES (?,?,?,?,?,?, 'queued', ?)"
  ).run(id, JSON.stringify(resolved), scene ? String(scene) : null, taskName ? String(taskName) : null, String(trigger), Number(priority) || 0, now);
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
  return db.prepare(
    "SELECT * FROM run_queue WHERE status='queued' ORDER BY priority DESC, created_at ASC LIMIT 1"
  ).get() || null;
}

function queueMarkRunning(id, runId) {
  db.prepare("UPDATE run_queue SET status='running', run_id=?, started_at=? WHERE id=?").run(runId, Date.now(), id);
}

function queueFinishByRun(runId, status, error) {
  db.prepare("UPDATE run_queue SET status='done', finished_at=?, error=? WHERE run_id=? AND status='running'")
    .run(Date.now(), error ? String(error).slice(0, 300) : null, runId);
}

/** 队列 tick：空闲 lane 逐路取队首启动；启动失败（id 非法等）直接落 done，避免堵队。 */
function queueTick() {
  if (!QUEUE_ON) return;
  if (MULTI_LANE) {
    while (freeTestLanes().length > 0) {
      const row = queuePickNext();
      if (!row) break;
      const item = queueObj(row);
      const result = startRun({
        ids: item.ids,
        scene: item.scene,
        taskName: item.taskName || `队列任务 ${item.id}`,
        trigger: item.trigger || '队列',
        __queueId: item.id,
      });
      if (result.code !== 202) {
        db.prepare("UPDATE run_queue SET status='done', finished_at=?, error=? WHERE id=?")
          .run(Date.now(), result.error || `start-failed:${result.code}`, item.id);
        continue;
      }
    }
    return;
  }
  if (active) return;
  const row = queuePickNext();
  if (!row) return;
  const item = queueObj(row);
  const result = startRun({
    ids: item.ids,
    scene: item.scene,
    taskName: item.taskName || `队列任务 ${item.id}`,
    trigger: item.trigger || '队列',
    __queueId: item.id,
  });
  if (result.code !== 202) {
    db.prepare("UPDATE run_queue SET status='done', finished_at=?, error=? WHERE id=?")
      .run(Date.now(), result.error || `start-failed:${result.code}`, item.id);
  }
}

/** 有队列时：忙则入队，闲则直接跑；多路时只要有空闲 lane 就直接起。 */
function enqueueOrStart(body) {
  if (!QUEUE_ON || body.lane) return startRun(body);
  if (MULTI_LANE) return freeTestLanes().length > 0 ? startRun(body) : queueEnqueue(body);
  if (active) return queueEnqueue(body);
  return startRun(body);
}

function dbImportLegacy() {
  if (!fs.existsSync(RUNS)) return;
  for (const name of fs.readdirSync(RUNS)) {
    const file = path.join(RUNS, name, 'run.json');
    if (!fs.existsSync(file)) continue;
    if (db.prepare('SELECT 1 FROM runs WHERE id=?').get(name)) continue;
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      record.batchId = record.batchId || record.batch || null;
      dbUpsertRun(record);
      for (const item of record.cases || []) dbUpsertCase(name, item);
    } catch { /* ignore broken legacy */ }
  }
}

/* 服务重启后清理遗留 running（进程可能还在，按 pid 杀树，避免占着游戏浏览器） */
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
  // 重启后遗留的“running 队列项”一并收尾，避免永远占位
  db.prepare("UPDATE run_queue SET status='done', finished_at=?, error='runner 重启' WHERE status='running'").run(Date.now());
}

/* ── 通用工具 ── */
function json(res, code, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': buf.length,
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(buf);
}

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
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('body-too-large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid-json')); }
    });
    req.on('error', reject);
  });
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

let active = null; // 单路模式：{ record, child, timeout, interruptTimer }；多路模式使用 laneStates[].active

/* ── 多路 lane 运行槽辅助 ── */
function activeEntries() {
  if (MULTI_LANE) return [...laneStates.values()].map((l) => l.active).filter(Boolean);
  return active ? [active] : [];
}
function activeRunIds() {
  return [...new Set(activeEntries().map((e) => e.record?.id).filter(Boolean))];
}
function activeForRun(id) {
  return activeEntries().find((e) => e.record?.id === id) || null;
}
function freeLanes() {
  return [...laneStates.values()].filter((l) => !l.active && !l.disabled);
}
function testLanePool() {
  const pool = [...laneStates.values()].filter((l) => l.role !== 'fix');
  return pool.length ? pool : [...laneStates.values()];
}
function freeTestLanes() {
  return testLanePool().filter((l) => !l.active && !l.disabled);
}
function laneStatusList() {
  return [...laneStates.values()].map((l) => ({
    id: l.id,
    role: l.role,
    accountId: l.accountId,
    cdpPort: l.cdpPort,
    slot: l.slot,
    ready: l.ready,
    disabled: l.disabled,
    error: l.error,
    activeRunId: l.active?.record?.id || null,
  }));
}

/* ── 跑测结果解析 ── */
function collectTests(node, out = [], parents = []) {
  const chain = node.title ? [...parents, node.title] : parents;
  for (const suite of node.suites || []) collectTests(suite, out, chain);
  for (const spec of node.specs || []) {
    for (const test of spec.tests || []) {
      const result = (test.results || [])[test.results.length - 1] || {};
      out.push({
        title: spec.title,
        suite: chain.join(' / '),
        status: result.status || 'unknown',
        duration: Number(result.duration) || 0,
        annotations: Array.isArray(test.annotations) ? test.annotations : [],
      });
    }
  }
  return out;
}

function findArtifactDirIn(artifactsDir, caseId) {
  if (!artifactsDir || !fs.existsSync(artifactsDir)) return null;
  // Playwright 产物目录：specs-<文件名>-<标题哈希/截断>。组合用例的标题不一定再带一遍 ROW-，
  // 所以先按 specs-<caseId>- 收窄，再优先精确的 specs-<caseId>-ROW-，没有则退回归一化前缀。
  const all = fs.readdirSync(artifactsDir).filter((name) => name.startsWith(`specs-${caseId}-`));
  const exact = all.filter((name) => name.startsWith(`specs-${caseId}-ROW-`));
  const pool = exact.length ? exact : all;
  const hits = pool
    .map((name) => {
      const full = path.join(artifactsDir, name);
      try { return { full, mtime: fs.statSync(full).mtimeMs }; } catch { return null; }
    })
    .filter(Boolean)
    .sort((a, b) => b.mtime - a.mtime);
  return hits[0]?.full || null;
}

function findArtifactDir(caseId) {
  return findArtifactDirIn(ARTIFACTS, caseId);
}

function copyShots(runId, runDir, resultShots, artifactDir, { keepVideo = true } = {}) {
  const target = path.join(runDir, 'shots');
  fs.mkdirSync(target, { recursive: true });
  const shots = [];
  const add = (src, label) => {
    if (!src || !fs.existsSync(src)) return;
    const name = path.basename(src);
    try { fs.copyFileSync(src, path.join(target, name)); } catch { return; }
    shots.push({ name, label: label || SHOT_LABELS[name.replace(/\.\w+$/, '')] || name });
  };
  // 用例录像（playwright.config.mjs use.video=on → 产物目录 video.webm）：
  // 无论 result.json 有没有声明 shots 都要收进 run/shots——走既有 /api/runs/:id/shot/:name 路由与 COS 同步；
  // 只对非 passed 用例收录（通过用例的录像不落 run/shots，避免全量回归产物膨胀）。
  const addVideos = () => {
    if (!keepVideo || !artifactDir) return;
    let names = [];
    try { names = fs.readdirSync(artifactDir).filter((n) => /\.(webm|mp4)$/i.test(n)).sort(); } catch { return; }
    for (const name of names) {
      if (shots.some((s) => s.name === name)) continue;
      const src = path.join(artifactDir, name);
      if (!fs.existsSync(src)) continue;
      try { fs.copyFileSync(src, path.join(target, name)); } catch { continue; }
      shots.push({ name, label: '过程录像', kind: 'video' });
    }
  };
  if (Array.isArray(resultShots) && resultShots.length) {
    for (const shot of resultShots) add(shot.path || shot.src, shot.label);
    addVideos();
    return shots;
  }
  if (!artifactDir) return shots;
  const seen = new Set();
  const addTop = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    add(path.join(artifactDir, name), SHOT_LABELS[name.replace(/\.\w+$/, '')]);
  };
  for (const name of ['00-scene-ready.png', '05-quest.png']) addTop(name);
  // 没有 result.json 时也要把 artifact 顶层的所有 png 收进 run/shots（ROW-035 等自定义命名）
  try {
    for (const name of fs.readdirSync(artifactDir).filter((n) => /\.png$/i.test(n)).sort()) addTop(name);
  } catch { /* ignore */ }
  addVideos();
  const shotsDir = path.join(artifactDir, 'shots');
  if (fs.existsSync(shotsDir)) {
    for (const name of fs.readdirSync(shotsDir).sort()) add(path.join(shotsDir, name), SHOT_LABELS[name.replace(/\.\w+$/, '')]);
  }
  return shots;
}

function annotationsToSteps(annotations) {
  return (annotations || [])
    .filter((a) => a.type === 'text-check' || a.type === 'debug')
    .map((a, index) => ({
      index: index + 1,
      name: a.type === 'debug' ? '调试注解' : '执行注解',
      status: 'passed',
      durationMs: null,
      message: a.description,
    }));
}

function finishReason() {
  const error = active?.record?.error || '';
  if (error.includes('用户中断')) return 'interrupt';
  if (error.includes('任务超时')) return 'timeout';
  return null;
}

/* ── 完成 / 中断 ── */
/** 通过必须有可核验的校验步骤与截图证据（steps/shots 不能为空）。 */
function caseHasEvidence(c) {
  const steps = Array.isArray(c?.steps) ? c.steps : [];
  const shots = Array.isArray(c?.shots) ? c.shots : [];
  return steps.length > 0 && shots.length > 0;
}
/** 统一收口：全 skip / 无有效执行不算 passed；通过但缺校验点或截图降级为 failed。 */
function finalizeRunStatus(record, code, { interrupted = false, timedOut = false } = {}) {
  for (const c of record.cases || []) {
    if (c.status === 'passed' && !caseHasEvidence(c)) {
      c.status = 'failed';
      c.error = c.error || '通过但缺少校验点或截图（steps/shots 为空）';
    }
  }
  const passed = (record.cases || []).filter((c) => c.status === 'passed').length;
  const failed = (record.cases || []).filter((c) => c.status === 'failed').length;
  const skipped = (record.cases || []).filter((c) => c.status === 'skipped').length;
  const other = (record.cases || []).filter((c) => !['passed', 'failed', 'skipped'].includes(c.status)).length;
  record.passed = passed;
  record.failed = failed;
  record.skipped = skipped;
  if (interrupted) record.status = 'interrupted';
  else if (timedOut) record.status = 'aborted';
  else if (failed > 0 || code !== 0 || other > 0) record.status = 'failed';
  else if (skipped > 0 || passed === 0) record.status = 'skipped';
  else record.status = 'passed';
  if (interrupted) record.error = record.error || '用户中断';
  if (timedOut) record.error = record.error || `任务超时（>${Math.round(JOB_TIMEOUT_MS / 60000)} 分钟）`;
  if (record.status === 'failed') {
    const failedCases = (record.cases || []).filter((c) => c.status === 'failed');
    if (!record.error && failedCases.length) {
      record.error = `失败 ${failedCases.length} 条：${failedCases.map((c) => c.id + (c.error ? `(${String(c.error).slice(0, 60)})` : '')).join('、')}（完整日志见「运行日志」）`;
    } else if (!record.error) {
      record.error = `run.mjs exit=${code}（完整日志见「运行日志」）`;
    }
  } else if (record.status === 'skipped' && !record.error) {
    record.error = passed > 0 ? `存在跳过用例 ${skipped} 条，不能记通过` : `全部跳过 ${skipped} 条，未执行有效校验`;
  }
  return record;
}
function finishRun(record, code, reason) {
  const stored = readJson(path.join(RUNS, record.id, 'run.json'), null);
  if (stored?.finishedAt) return;
  const summary = readJson(path.join(REPORTS, `${record.batch}-summary.json`), null);
  const groupFiles = fs.existsSync(REPORTS)
    ? fs.readdirSync(REPORTS).filter((f) => f.startsWith(`${record.batch}-`) && f.endsWith('.json') && !f.endsWith('-summary.json'))
    : [];
  const tests = groupFiles.flatMap((f) => {
    const data = readJson(path.join(REPORTS, f), null);
    return data ? collectTests(data) : [];
  });

  const measured = tests.map((test) => {
    const text = `${test.suite} ${test.title}`;
    // 组合用例 id 可能有多段（ROW-110-114-120-121），不能只取一段
    const caseId = (text.match(/ROW-\d{3,}(?:-\d{3,})*/) || [])[0] || record.ids[0];
    const artifact = findArtifactDir(caseId);
    const result = artifact ? readJson(path.join(artifact, 'result.json'), null) : null;
    return {
      id: caseId,
      name: result?.name || test.title,
      module: result?.module || record.cases[0]?.module || '冒烟用例',
      status: test.status,
      durationMs: test.duration,
      steps: result?.steps || annotationsToSteps(test.annotations),
      shots: copyShots(record.id, path.join(RUNS, record.id), result?.shots, artifact, { keepVideo: test.status !== 'passed' }),
      error: null,
    };
  });

  const byId = new Map(measured.map((item) => [item.id, item]));
  record.cases = (record.cases || []).map((placeholder) => byId.get(placeholder.id) || {
    ...placeholder,
    status: 'skipped',
    error: placeholder.error || '未执行/未取到结果',
  });

  const interrupted = reason === 'interrupt';
  const timedOut = reason === 'timeout';
  record.finishedAt = new Date().toISOString();
  record.durationMs = Date.now() - Date.parse(record.startedAt);
  record.total = summary?.totals?.specs ?? record.cases.length;
  finalizeRunStatus(record, code, { interrupted, timedOut });

  writeJson(path.join(RUNS, record.id, 'run.json'), record);
  dbUpsertRun(record);
  for (const item of record.cases) dbUpsertCase(record.id, item);
  queueFinishByRun(record.id, record.status, record.error);
  clearRunTimers();
  try { fs.rmSync(path.join(INTERRUPT, `${record.id}.json`), { force: true }); } catch { /* ignore */ }
  active = null;
  console.log(`[runner] ${record.id} ${record.status} (${record.passed}/${record.total})`);
}

/* ── 多路完成：聚合各 lane 实例的 report/artifact 并落同一 run 记录 ── */
function finishMultiBatch(record, code, reason) {
  const stored = readJson(path.join(RUNS, record.id, 'run.json'), null);
  if (stored?.finishedAt) return;
  const batch = multiBatches.get(record.id);
  const laneIds = (record.lanes || []).map((x) => x.id).filter(Boolean);
  const lanes = laneIds.map((id) => laneStates.get(id)).filter(Boolean);
  const tests = [];
  for (const lane of lanes) {
    const reportsDir = path.join(lane.home, 'recording', 'reports');
    if (!fs.existsSync(reportsDir)) continue;
    const groupFiles = fs.readdirSync(reportsDir)
      .filter((f) => f.startsWith(`${record.batch}-`) && f.endsWith('.json') && !f.endsWith('-summary.json'));
    for (const f of groupFiles) {
      const data = readJson(path.join(reportsDir, f), null);
      if (data) tests.push(...collectTests(data));
    }
  }

  const measured = tests.map((test) => {
    const text = `${test.suite} ${test.title}`;
    const caseId = (text.match(/ROW-\d{3,}(?:-\d{3,})*/) || [])[0] || record.ids[0];
    let artifact = null;
    for (const lane of lanes) {
      const hit = findArtifactDirIn(path.join(lane.home, 'reports', 'artifacts'), caseId);
      if (hit) { artifact = hit; break; }
    }
    if (!artifact) artifact = findArtifactDir(caseId);
    const result = artifact ? readJson(path.join(artifact, 'result.json'), null) : null;
    return {
      id: caseId,
      name: result?.name || test.title,
      module: result?.module || record.cases[0]?.module || '冒烟用例',
      status: test.status,
      durationMs: test.duration,
      steps: result?.steps || annotationsToSteps(test.annotations),
      shots: copyShots(record.id, path.join(RUNS, record.id), result?.shots, artifact, { keepVideo: test.status !== 'passed' }),
      error: null,
    };
  });

  const byId = new Map(measured.map((item) => [item.id, item]));
  record.cases = (record.cases || []).map((placeholder) => byId.get(placeholder.id) || {
    ...placeholder,
    status: 'skipped',
    error: placeholder.error || '未执行/未取到结果',
  });

  const interrupted = reason === 'interrupt';
  const timedOut = reason === 'timeout';
  record.finishedAt = new Date().toISOString();
  record.durationMs = Date.now() - Date.parse(record.startedAt);
  record.total = record.cases.length;
  finalizeRunStatus(record, code, { interrupted, timedOut });

  writeJson(path.join(RUNS, record.id, 'run.json'), record);
  dbUpsertRun(record);
  for (const item of record.cases) dbUpsertCase(record.id, item);
  queueFinishByRun(record.id, record.status, record.error);
  try { fs.rmSync(path.join(INTERRUPT, `${record.id}.json`), { force: true }); } catch { /* ignore */ }
  if (batch) {
    for (const entry of batch.entries) {
      if (entry.timeout) clearTimeout(entry.timeout);
      if (entry.interruptTimer) clearInterval(entry.interruptTimer);
      const lane = laneStates.get(entry.lane);
      if (lane?.active === entry) lane.active = null;
    }
    try { batch.logStream?.end(); } catch { /* ignore */ }
    multiBatches.delete(record.id);
  }
  console.log(`[runner] ${record.id} ${record.status} (${record.passed}/${record.total}) lanes=${record.lanes?.map((x) => x.id).join('+') || '-'}`);
}

function finishLaneChild(entry, code) {
  if (!entry || entry.done) return;
  entry.done = true;
  entry.code = code ?? 1;
  if (entry.timeout) clearTimeout(entry.timeout);
  if (entry.interruptTimer) clearInterval(entry.interruptTimer);
  const lane = laneStates.get(entry.lane);
  if (lane?.active === entry) lane.active = null;
  if (lane && !lane.disabled && !lane.active) {
    if (lane.parkTimer) clearTimeout(lane.parkTimer);
    lane.parkTimer = setTimeout(() => {
      lane.parkTimer = null;
      if (!lane.active && !lane.disabled) {
        parkLanePage(lane).then((r) => { if (r?.ok && !r.skipped) lane.parked = true; }).catch(() => null);
      }
    }, 6_000);
  }
  const batch = entry.batch;
  if (!batch) return;
  batch.remaining = (batch.remaining || 0) - 1;
  if (batch.remaining <= 0 && !batch.finished) {
    batch.finished = true;
    const allZero = batch.entries.every((e) => e.code === 0);
    const err = batch.record.error || '';
    const reason = err.includes('用户中断') ? 'interrupt' : err.includes('任务超时') ? 'timeout' : null;
    finishMultiBatch(batch.record, allZero ? 0 : 1, reason);
  }
}

function killBatchChildren(batch) {
  if (!batch) return;
  for (const entry of batch.entries || []) {
    if (entry.child && !entry.done) killTree(entry.child);
  }
}

function readLogTail(id, lines = 20) {
  try {
    const text = fs.readFileSync(path.join(RUNS, id, 'run.log'), 'utf8').trim().split(/\r?\n/);
    return text.slice(-lines).join('\n').slice(0, 2000);
  } catch { return ''; }
}

function clearRunTimers() {
  if (!active) return;
  if (active.timeout) clearTimeout(active.timeout);
  if (active.interruptTimer) clearInterval(active.interruptTimer);
  active.timeout = null;
  active.interruptTimer = null;
}

function resolveIds(body, catalog = loadCaseCatalog()) {
  if (Array.isArray(body.ids) && body.ids.length) return body.ids.map(String);
  if (body.group) {
    const group = catalog.groups.find((item) => item.id === String(body.group));
    return group ? [...group.ids] : [];
  }
  return [];
}

/* ── 定时任务：最小 5 段 cron（分/时/日/月/周）+ 30s tick ── */
function readSchedules() {
  const data = readJson(SCHEDULES_FILE, { schedules: [] });
  return Array.isArray(data.schedules) ? data.schedules : [];
}
function writeSchedules(list) { writeJson(SCHEDULES_FILE, { schedules: list }); }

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
    const busyNow = MULTI_LANE ? freeTestLanes().length === 0 : Boolean(active);
    if (busyNow) {
      // 有队列时改为入队（不再丢弃本次调度）；无队列才退回 skip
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

const execFileAsync = promisify(execFile);
const logDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
const logTime = (date) => `${logDate.format(date)} +08:00`;

function htmlTagAttrs(tag) {
  return new Map([...tag.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
    .map(([, name, double, single, bare]) => [name.toLowerCase(), double ?? single ?? bare]));
}

async function probeWebBuildTime(html, pageUrl, version, signal) {
  const asset = [...html.matchAll(/<link\b[^>]*>/gi)].map(([tag]) => {
    const attrs = htmlTagAttrs(tag);
    if (attrs.get('rel')?.toLowerCase() !== 'modulepreload' || !attrs.get('href')) return null;
    try {
      const url = new URL(attrs.get('href'), pageUrl);
      if (url.origin === pageUrl.origin && !url.username && !url.password && /\/runLog-[\w-]+\.js$/.test(url.pathname)) return url;
    } catch { /* 忽略无效链接。 */ }
    return null;
  }).find(Boolean);
  if (!asset) return '未获取（首页未引用 runLog 资源）';
  const res = await fetch(asset, { signal, redirect: 'error' });
  if (!res.ok) {
    await res.body?.cancel();
    return `未获取（runLog HTTP ${res.status}）`;
  }
  const script = await res.text();
  const normalize = (value) => value.replace(/\s*·\s*/g, '·');
  // 产品 runLog 将 __BUILD_TIME__ 与 __BUILD_VERSION__ 一起编入日志导出文本。
  const builds = [...script.matchAll(/版本:\s*(v\d+(?:\s*·\s*[\da-f]+\*?)?)\s*·\s*构建\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2})(?=[`"'])/gi)];
  const build = builds.find(([, candidate]) => normalize(candidate) === normalize(version));
  if (!build) return builds.length ? '未获取（runLog 与首页版本不一致）' : '未获取（runLog 缺少构建时间）';
  const time = build[2].replace(' ', 'T');
  const parsed = new Date(`${time}:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 16) === time
    ? `${build[2]} +08:00` : '未获取（runLog 构建时间无效）';
}

async function probeWebBuild(url) {
  const signal = AbortSignal.timeout(2000);
  const format = (version, time = '未获取') => `${version}｜构建时间：${time}`;
  if (!url) return format('未获取（跑测环境配置不可用）');
  const requestError = (error) => /^(TimeoutError|AbortError)$/.test(error?.name) ? '请求超时' : '请求失败';
  try {
    const res = await fetch(url, { headers: { 'cache-control': 'no-cache' }, signal });
    if (!res.ok) {
      await res.body?.cancel();
      return format(`未获取（HTTP ${res.status}）`);
    }
    const html = await res.text();
    for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
      const attrs = htmlTagAttrs(tag);
      if (attrs.get('name') !== 'redname-build') continue;
      const version = attrs.get('content')?.trim();
      if (!/^v\d+(?:\s*·\s*[\da-f]+\*?)?$/i.test(version || '')) return format('未获取（redname-build 值无效）');
      const time = await probeWebBuildTime(html, new URL(res.url || url), version, signal)
        .catch((error) => `未获取（runLog ${requestError(error)}）`);
      return format(version, time);
    }
    return format('未获取（首页缺少 redname-build 标签）');
  } catch (error) {
    return format(`未获取（${requestError(error)}）`);
  }
}

async function specUpdate(item) {
  const file = item.spec;
  if (!file || !/^test\/specs\/ROW-[^/\\]+\.spec\.mjs$/.test(file)) return '未获取（无有效 spec 路径）';
  let mtime;
  try { mtime = fs.statSync(path.join(REPO, file)).mtime; } catch { return '未获取（spec 文件不可读）'; }
  const git = async (...args) => (await execFileAsync('git', ['--literal-pathspecs', ...args, '--', file], {
    cwd: REPO, timeout: 1500, windowsHide: true,
  })).stdout.trim();
  try {
    if (!await git('ls-files', '--cached')) return `${logTime(mtime)}（文件修改时间，未跟踪）`;
    if (await git('status', '--porcelain', '--untracked-files=no')) return `${logTime(mtime)}（文件修改时间，未提交改动）`;
    const [commit, time] = (await git('log', '-1', '--format=%h %cI')).split(' ');
    const committedAt = new Date(time);
    if (commit && Number.isFinite(committedAt.getTime())) return `${logTime(committedAt)}（Git：${commit}）`;
  } catch { /* Git 不可用时仍保留可核对的文件时间。 */ }
  return `${logTime(mtime)}（文件修改时间，Git 提交时间未获取）`;
}

async function runLogHeader(items) {
  let baseUrl;
  let displayUrl = '未获取（跑测环境配置不可用）';
  try {
    // env.mjs 在导入时读取 .env.local；该文件变更时重新加载，与新子进程的行为一致。
    const envFile = fs.statSync(path.join(TEST, '.env.local'), { throwIfNoEntry: false });
    const { loadEnv } = await import(`../env.mjs?mtime=${envFile?.mtimeMs ?? 'missing'}`);
    baseUrl = loadEnv().RN_BASE_URL;
    const url = new URL(baseUrl);
    displayUrl = `${url.origin}${url.pathname}`; // 不把 URL 凭据、查询参数或片段写进新头部
  } catch { /* 配置无法解析时由原跑测进程按原样报告。 */ }

  const build = probeWebBuild(baseUrl);
  const scripts = [];
  for (let i = 0; i < items.length; i += 8) {
    scripts.push(...await Promise.all(items.slice(i, i + 8).map(async (item) => (
      `自动化脚本：${item.caseId}｜最近更新：${await specUpdate(item)}`
    ))));
  }
  const timestamp = new Date().toISOString();
  const lines = [`环境：${displayUrl}`, `游戏 Web 构建号：${await build}`, ...scripts];
  return { baseUrl, text: lines.map((line) => `${timestamp} [跑测信息] ${line}\n`).join('') };
}

function partitionIds(ids, laneIds, byId) {
  const buckets = laneIds.map(() => []);
  for (const id of ids) {
    let best = 0;
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].length < buckets[best].length) best = i;
    }
    buckets[best].push(id);
  }
  return buckets.map((arr, i) => ({ lane: laneIds[i], ids: arr })).filter((x) => x.ids.length);
}

function chunkSceneArg(ids, byId, sceneOverride = null) {
  const items = ids.map((id) => byId.get(id)).filter(Boolean);
  if (!items.length) return '';
  if (sceneOverride) return String(sceneOverride);
  const allSelf = items.every((it) => it.selfScene === true);
  if (allSelf) return '';
  if (items.every((it) => it.selfScene !== true)) {
    const scenes = [...new Set(items.map((it) => it.scene).filter(Boolean))];
    if (scenes.length === 1) return scenes[0];
  }
  return '';
}

function laneChildEnv(lane, record) {
  const env = { ...process.env };
  for (const k of [
    'RN_COOKIE', 'RN_SESSION_TOKEN', 'RN_USER', 'RN_PASSWORD', 'RN_OPENID', 'RN_REALM', 'RN_EPOCH',
    'RN_SLOT', 'RN_EVIDENCE', 'RN_PROFILE', 'RN_PORT', 'RN_CDP_PORT', 'RN_AUTH_MODE', 'RN_INSTANCE_HOME', 'RN_ENV_FILE',
  ]) delete env[k];
  const envFile = path.join(lane.home, '.env.lane');
  try {
    fs.mkdirSync(lane.home, { recursive: true });
    if (!fs.existsSync(envFile)) fs.writeFileSync(envFile, '# lane env placeholder (values injected by runner)\n');
  } catch { /* ignore */ }
  return {
    ...env,
    RN_ENV_FILE: envFile,
    RN_INSTANCE_HOME: lane.home,
    RN_PORT: String(lane.cdpPort),
    RN_CDP_PORT: String(lane.cdpPort),
    RN_PROFILE: lane.profile,
    RN_USER: lane.userId,
    RN_PASSWORD: lane.password || '',
    RN_COOKIE: '',
    RN_OPENID: lane.openid || '',
    RN_REALM: lane.realm || '5',
    RN_BASE_URL: `${lane.baseUrl}/game`,
    RN_AUTH_MODE: 'profile',
    RN_SLOT: lane.slot || lane.id,
    RN_EVIDENCE: path.join(lane.home, 'evidence', record.id),
    RN_HEADLESS: String(process.env.RN_HEADLESS ?? '1'),
    RN_HEADLESS_VIEWPORT: String(process.env.RN_HEADLESS_VIEWPORT || '960x540'),
    RN_ENTER: lane.enter === false ? '0' : '1',
    RN_LANE: lane.id,
    RN_VIDEO: String(process.env.RN_VIDEO ?? '0'),
    RN_RUNNER_ID: record.id,
    RN_RUNNER_BATCH: record.batchId,
  };
}

function startRun(body) {
  const catalog = loadCaseCatalog();
  const byId = caseIndexOf(catalog);
  const ids = resolveIds(body, catalog);
  if (!ids.length) return { code: 400, error: 'ids-required' };
  const unknown = ids.filter((id) => !byId.has(id));
  if (unknown.length) return { code: 400, error: `unknown-ids:${unknown.join(',')}` };
  const reqLane = body.lane ? laneStates.get(String(body.lane)) : null;
  if (body.lane && !reqLane) return { code: 400, error: `unknown-lane:${body.lane}` };
  if (MULTI_LANE) {
    const avail = reqLane ? ((!reqLane.active && !reqLane.disabled) ? [reqLane] : []) : freeTestLanes();
    if (avail.length === 0) return { code: 409, error: 'busy', run: activeEntries()[0]?.record || null };
  } else if (active) {
    return { code: 409, error: 'busy', run: active.record };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const batchId = `b${Date.now()}`;
  const id = `run-${stamp}-${ids.join('-')}`;
  const batch = `runner-${stamp}`;
  const dir = path.join(RUNS, id);
  fs.mkdirSync(path.join(dir, 'shots'), { recursive: true });

  const firstItem = byId.get(ids[0]);
  const scene = body.scene || firstItem?.scene || '';
  const selfScene = Boolean(firstItem?.selfScene);

  const firstCase = byId.get(ids[0]);
  const stampNow = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const displayLabel = ids.length === 1
    ? `${firstCase?.caseId || ids[0]} ${firstCase?.name || ''}`.trim()
    : `${firstCase?.caseId || ids[0]} 等 ${ids.length} 条`;
  const autoName = `${displayLabel}（${pad2(stampNow.getMonth() + 1)}-${pad2(stampNow.getDate())} ${pad2(stampNow.getHours())}:${pad2(stampNow.getMinutes())}）`;

  const record = {
    id,
    batch,
    batchId,
    name: autoName,
    taskName: body.taskName ? String(body.taskName) : null,
    ids,
    scene,
    debug: Boolean(body.debug),
    strict: Boolean(body.strict),
    trigger: body.trigger || '本地跑测 · redname-agent-testing',
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    total: ids.length,
    passed: 0,
    failed: 0,
    skipped: 0,
    cases: ids.map((cid) => {
      const item = byId.get(cid);
      return {
        id: item?.caseId || cid,
        name: item?.name || cid,
        module: item?.module || '冒烟用例',
        status: 'wait',
        durationMs: null,
        steps: [],
        shots: [],
        error: null,
      };
    }),
    error: null,
    pid: null,
  };
  const writeRecord = () => {
    writeJson(path.join(dir, 'run.json'), record);
    dbUpsertRun(record);
    for (const item of record.cases) dbUpsertCase(id, item);
  };
  writeRecord();

  if (body.__queueId) queueMarkRunning(body.__queueId, id);
  const items = [...new Map(ids.map((cid) => {
    const item = byId.get(cid);
    return [item.spec || item.caseId, item];
  })).values()];
  const interruptFile = path.join(INTERRUPT, `${id}.json`);
  const logFile = path.join(dir, 'run.log');

  if (!MULTI_LANE) {
    const args = [path.join(TEST, 'scripts', 'run.mjs'), `--batch=${batch}`, `--ids=${ids.join(',')}`];
    if (selfScene) args.push('--scene=');
    else if (scene) args.push(`--scene=${scene}`);
    if (body.debug) args.push('--debug');
    if (body.strict) args.push('--strict');

    active = { record, child: null, timeout: null, interruptTimer: null };
    void (async () => {
      const header = await runLogHeader(items);
      fs.writeFileSync(logFile, header.text, { flag: 'a' });
      if (fs.existsSync(interruptFile)) {
        record.error = '用户中断';
        finishRun(record, 1, 'interrupt');
        return;
      }
      launch(header.baseUrl);
    })().catch((error) => {
      record.error = `runner 启动失败：${error?.code || error?.name || 'unknown'}`;
      try { fs.appendFileSync(logFile, `${new Date().toISOString()} [runner] ${record.error}\n`); } catch { /* 保留任务错误 */ }
      finishRun(record, 1, null);
    });
    return { code: 202, run: record };

    function launch(baseUrl) {
      const log = fs.createWriteStream(logFile, { flags: 'a' });
      const child = spawn(process.execPath, args, {
        cwd: TEST,
        env: { ...process.env, ...(baseUrl ? { RN_BASE_URL: baseUrl } : {}), RN_RUNNER_ID: id, RN_RUNNER_BATCH: batchId },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      record.pid = child.pid;
      writeRecord();

      active.child = child;
      const outStamp = lineStamp(log);
      const errStamp = lineStamp(log);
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
        log.write(`\n${new Date().toISOString()} [runner] spawn-error: ${String(error?.message || error)}\n`);
        log.end(() => finishRun(record, 1, finishReason()));
      });
      child.on('close', (code) => {
        log.end(() => finishRun(record, code ?? 1, finishReason()));
      });

      console.log(`[runner] start ${id} batch=${batchId} ids=${ids.join(',')} scene=${scene || '-'}`);
    }
  }

  // 多路并发：按空闲 lane 拆分 chunk，每条 lane 独立 Chrome/profile/env，汇总回同一 run 记录
  const free = reqLane ? [reqLane] : freeTestLanes();
  const useLaneIds = free.slice(0, Math.min(free.length, ids.length)).map((l) => l.id);
  const chunks = partitionIds(ids, useLaneIds, byId);
  record.lane = chunks.length === 1 ? chunks[0].lane : 'multi';
  record.lanes = chunks.map((c) => ({
    id: c.lane,
    accountId: laneStates.get(c.lane)?.accountId || null,
    cdpPort: laneStates.get(c.lane)?.cdpPort || null,
    ids: c.ids,
  }));
  writeRecord();

  const batchObj = { record, entries: [], remaining: chunks.length, finished: false, logStream: null };
  for (const c of chunks) {
    const lane = laneStates.get(c.lane);
    const entry = {
      lane: c.lane, record, chunkIds: c.ids, batch: batchObj,
      child: null, timeout: null, interruptTimer: null, done: false, code: null,
    };
    lane.active = entry;
    lane.parked = false;
    if (lane.parkTimer) { clearTimeout(lane.parkTimer); lane.parkTimer = null; }
    batchObj.entries.push(entry);
  }
  multiBatches.set(id, batchObj);

  void (async () => {
    const header = await runLogHeader(items);
    fs.writeFileSync(logFile, header.text, { flag: 'a' });
    if (fs.existsSync(interruptFile)) {
      record.error = '用户中断';
      for (const entry of batchObj.entries) {
        entry.done = true;
        entry.code = 1;
        const lane = laneStates.get(entry.lane);
        if (lane?.active === entry) lane.active = null;
      }
      batchObj.remaining = 0;
      batchObj.finished = true;
      finishMultiBatch(record, 1, 'interrupt');
      return;
    }
    await launchMulti();
  })().catch((error) => {
    record.error = `runner 启动失败：${error?.code || error?.name || 'unknown'}`;
    try { fs.appendFileSync(logFile, `${new Date().toISOString()} [runner] ${record.error}\n`); } catch { /* 保留任务错误 */ }
    for (const entry of batchObj.entries) {
      entry.done = true;
      entry.code = 1;
      const lane = laneStates.get(entry.lane);
      if (lane?.active === entry) lane.active = null;
    }
    batchObj.remaining = 0;
    batchObj.finished = true;
    finishMultiBatch(record, 1, null);
  });
  return { code: 202, run: record };

  async function launchMulti() {
    const log = fs.createWriteStream(logFile, { flags: 'a' });
    batchObj.logStream = log;
    await Promise.all(batchObj.entries.map((entry) => wakeLanePage(laneStates.get(entry.lane))));
    for (const entry of batchObj.entries) {
      const lane = laneStates.get(entry.lane);
      const sceneArg = chunkSceneArg(entry.chunkIds, byId, body.scene || null);
      const args = [
        path.join(TEST, 'scripts', 'run.mjs'),
        `--batch=${batch}`,
        `--ids=${entry.chunkIds.join(',')}`,
        `--scene=${sceneArg}`,
      ];
      if (body.debug) args.push('--debug');
      if (body.strict) args.push('--strict');
      const child = spawn(process.execPath, args, {
        cwd: TEST,
        env: laneChildEnv(lane, record),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      entry.child = child;
      record.pid = child.pid;
      const outStamp = lineStamp(log, `[${lane.id}] `);
      const errStamp = lineStamp(log, `[${lane.id}] `);
      child.stdout.on('data', (chunk) => outStamp.push(chunk));
      child.stderr.on('data', (chunk) => errStamp.push(chunk));
      entry.timeout = setTimeout(() => {
        if (entry.done) return;
        record.error = `任务超时（>${Math.round(JOB_TIMEOUT_MS / 60000)} 分钟），已终止`;
        killBatchChildren(batchObj);
      }, JOB_TIMEOUT_MS);
      entry.interruptTimer = setInterval(() => {
        if (entry.done || !fs.existsSync(interruptFile)) return;
        record.error = '用户中断';
        killBatchChildren(batchObj);
      }, 1_000);
      child.on('error', (error) => {
        log.write(`${new Date().toISOString()} [${lane.id}] [runner] spawn-error: ${String(error?.message || error)}\n`);
        outStamp.flush();
        errStamp.flush();
        finishLaneChild(entry, 1);
      });
      child.on('close', (code) => {
        outStamp.flush();
        errStamp.flush();
        finishLaneChild(entry, code ?? 1);
      });
    }
    writeRecord();
    console.log(`[runner] start ${id} batch=${batchId} lanes=${batchObj.entries.map((e) => `${e.lane}:${e.chunkIds.join(',')}`).join(' | ')}`);
  }
}

/* ── 日志行时间戳 ── */
const ISO_LINE = /^(?:\x1b\[[0-9;]*m)*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
/** 按行补 `<ISO 时间> ` 前缀；已带 ISO 时间戳的行原样输出，空行不补。 */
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

/* ── 产物 ZIP / SSE 日志 ── */
function normalizeCaseId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  return /^ROW-/i.test(s) ? s.toUpperCase().replace(/^row-/i, 'ROW-') : `ROW-${s}`;
}

/** 把本次跑测涉及用例的脚本（spec + assert 合同）暂存进产物目录的 scripts/，随 ZIP 一起下载。 */
function stageRunScripts(id, dir) {
  const rec = dbGetRun(id);
  if (!rec) return null;
  const ids = new Set();
  for (const item of rec.cases || []) { const n = normalizeCaseId(item.caseId || item.id); if (n) ids.add(n); }
  for (const raw of rec.ids || []) { const n = normalizeCaseId(raw); if (n) ids.add(n); }
  if (!ids.size) return null;
  const outDir = path.join(dir, 'scripts');
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
  } catch { return null; }
  const copied = [];
  for (const caseId of [...ids].sort()) {
    for (const suffix of ['.spec.mjs', '.assert.json']) {
      const src = path.join(SPECS_DIR, `${caseId}${suffix}`);
      if (!fs.existsSync(src)) continue;
      try { fs.copyFileSync(src, path.join(outDir, `${caseId}${suffix}`)); copied.push(`test/specs/${caseId}${suffix}`); } catch { /* ignore */ }
    }
  }
  if (!copied.length) { try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* ignore */ } return null; }
  try {
    fs.writeFileSync(path.join(outDir, 'README.txt'), [
      `跑测 ${id} 涉及的用例脚本（打包时刻的仓库快照）`,
      `生成时间：${new Date().toISOString()}`,
      '',
      ...copied.map((f) => `- ${f}`),
      '',
    ].join('\n'), 'utf8');
  } catch { /* ignore */ }
  return outDir;
}

function zipRun(id) {
  const dir = path.join(RUNS, id);
  if (!fs.existsSync(dir)) return null;
  const out = path.join(dir, `${id}.zip`);
  const scriptsDir = path.join(dir, 'scripts');
  try { fs.rmSync(out, { force: true }); } catch { /* ignore */ }
  let staged = null;
  try { staged = stageRunScripts(id, dir); } catch { staged = null; }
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
  if (staged || fs.existsSync(scriptsDir)) { try { fs.rmSync(scriptsDir, { recursive: true, force: true }); } catch { /* ignore */ } }
  return file;
}

function logCosRead(runId, rel, startedAt, result, extra = '') {
  console.log(`${new Date().toISOString()} [cos-read] runId=${runId} object=${rel} result=${result} ms=${Date.now() - startedAt}${extra}`);
}

async function streamLogFromCos(req, res, id) {
  const rel = 'run.log';
  const t0 = Date.now();
  let body;
  try {
    body = (await cosGetBuffer(`${id}/${rel}`)).buffer;
  } catch (error) {
    const info = cosErrorInfo(error);
    logCosRead(id, rel, t0, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
    if (info.status === 404) return json(res, 404, { error: 'not-found' });
    return json(res, 502, { error: 'cos-unavailable' });
  }
  logCosRead(id, rel, t0, 'hit');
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
      console.error(`${new Date().toISOString()} [cos-read] streamLog 异常 runId=${id}: ${String(error?.message || error).slice(0, 200)}`);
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

/* ── HTTP ── */
async function serveFile(req, res, file, { download = null, fallbackType = 'application/octet-stream', runId = null, rel = null } = {}) {
  // 媒体类型统一映射（本地分支与 COS 回退分支共用）：.webm/.mp4 供失败录像在门户内联播放。
  const mimeOf = (ext, fallback) => {
    if (ext === '.png') return 'image/png';
    if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
    if (ext === '.json') return 'application/json; charset=utf-8';
    if (ext === '.log' || ext === '.txt') return 'text/plain; charset=utf-8';
    if (ext === '.webm') return 'video/webm';
    if (ext === '.mp4') return 'video/mp4';
    return fallback;
  };
  let stat = null;
  try { stat = fs.statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) {
    if (runId && rel && cosReadEnabled()) {
      const t0 = Date.now();
      try {
        const obj = await cosOpenStream(`${runId}/${rel}`);
        const ext = path.extname(rel || file).toLowerCase();
        const type = mimeOf(ext, fallbackType);
        const headers = {
          'content-type': type,
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        };
        if (obj.headers['content-length']) headers['content-length'] = String(obj.headers['content-length']);
        if (download) headers['content-disposition'] = `attachment; filename="${download}"`;
        res.writeHead(200, headers);
        logCosRead(runId, rel, t0, 'hit');
        obj.stream.on('error', (error) => { try { res.destroy(error); } catch { /* ignore */ } });
        obj.stream.pipe(res);
        return;
      } catch (error) {
        const info = cosErrorInfo(error);
        logCosRead(runId, rel, t0, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
        if (info.status === 404) return json(res, 404, { error: 'not-found' });
        return json(res, 502, { error: 'cos-unavailable' });
      }
    }
    if (!stat) return json(res, 404, { error: 'not-found' });
    return json(res, 404, { error: 'not-file' });
  }
  const ext = path.extname(file).toLowerCase();
  const type = mimeOf(ext, fallbackType);
  const headers = {
    'content-type': type,
    'content-length': stat.size,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  };
  if (download) headers['content-disposition'] = `attachment; filename="${download}"`;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

dbImportLegacy();
cleanupOrphans();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const p = url.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }
  try {
    if (p === '/api/health' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        service: 'redname-runner',
        batch: true,
        sqlite: true,
        multiLane: MULTI_LANE,
        lanes: MULTI_LANE ? laneStatusList() : [],
        at: new Date().toISOString(),
      });
    }
    if (p === '/api/cases/stream' && req.method === 'GET') {
      const catalog = loadCaseCatalog();
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const visible = visibleCases(catalog);
      res.write(`event: cases\ndata: ${JSON.stringify({ sig: caseSignature(visible), count: visible.length })}\n\n`);
      caseStreamClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { /* ignore */ }
      }, 15000);
      req.on('close', () => {
        clearInterval(heartbeat);
        caseStreamClients.delete(res);
      });
      return true;
    }
    if (p === '/api/cases' && req.method === 'GET') {
      const catalog = loadCaseCatalog();
      res.setHeader('cache-control', 'no-store');
      const visible = visibleCases(catalog);
      const sig = caseSignature(visible);
      if (url.searchParams.has('sigOnly')) return json(res, 200, { sig });
      if (url.searchParams.has('page')) {
        const pagination = listPage(url.searchParams, visible.length);
        const latest = db.prepare('SELECT c.status, r.started_at FROM run_cases c JOIN runs r ON r.id=c.run_id WHERE c.case_id=? ORDER BY r.started_at DESC, r.id DESC LIMIT 1');
        const cases = visible.slice(pagination.offset, pagination.offset + pagination.size).map(item => {
          const last = latest.get(item.caseId || item.id);
          return { ...item, last: last ? { status: last.status, startedAt: toIso(last.started_at) } : null };
        });
        return json(res, 200, { cases, pagination, sig });
      }
      return json(res, 200, { cases: visible, groups: catalog.groups, sig });
    }
    if (p === '/api/schedules' && req.method === 'GET') {
      const list = readSchedules();
      for (const item of list) if (item.enabled && !item.nextRunAt) scheduleNext(item);
      return json(res, 200, { schedules: list });
    }
    if (p === '/api/schedules' && req.method === 'POST') {
      const body = await readBody(req);
      const catalog = loadCaseCatalog();
      const byId = caseIndexOf(catalog);
      const ids = resolveIds(body, catalog);
      const unknown = ids.filter((id) => !byId.has(id));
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
      scheduleNext(item);
      if (!list.includes(item)) list.push(item);
      writeSchedules(list);
      return json(res, 200, { ok: true, schedule: item, schedules: list });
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
        return json(res, 202, { ok: true, queued: Boolean(result.queued), queueItem: result.item || null, run: result.run || null, schedule: item });
      }
      if (req.method === 'PATCH') {
        const body = await readBody(req);
        if (typeof body.enabled === 'boolean') item.enabled = body.enabled;
        if (body.name) item.name = String(body.name);
        if (body.ids) {
          const catalog = loadCaseCatalog();
          const byId = caseIndexOf(catalog);
          const ids = resolveIds(body, catalog);
          const unknown = ids.filter((x) => !byId.has(x));
          if (unknown.length) return json(res, 400, { error: `unknown-ids:${unknown.join(',')}` });
          item.ids = ids;
        }
        if (body.cron) {
          if (!parseCron(String(body.cron))) return json(res, 400, { error: 'invalid-cron' });
          item.cron = String(body.cron);
        }
        scheduleNext(item);
        writeSchedules(list);
        return json(res, 200, { ok: true, schedule: item, schedules: list });
      }
      if (req.method === 'DELETE') {
        const next = list.filter((s) => s.id !== id);
        writeSchedules(next);
        return json(res, 200, { ok: true, schedules: next });
      }
    }
    if (p === '/api/runs/stream' && req.method === 'GET') {
      const runs = dbListRuns(50);
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      res.write(`event: runs\ndata: ${JSON.stringify({ sig: runsSignature(runs), count: runs.length })}\n\n`);
      runsStreamClients.add(res);
      const heartbeat = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { /* ignore */ }
      }, 15000);
      req.on('close', () => {
        clearInterval(heartbeat);
        runsStreamClients.delete(res);
      });
      return true;
    }
    if (p === '/api/runs' && req.method === 'GET') {
      if (url.searchParams.has('sigOnly')) return json(res, 200, { sig: runsSignature(dbListRuns(50)) });
      if (url.searchParams.has('page')) {
        const totals = db.prepare('SELECT COUNT(*) AS count, COALESCE(SUM(passed), 0) AS passed FROM runs').get();
        const pagination = listPage(url.searchParams, totals.count);
        const runs = db.prepare('SELECT id, name, status, started_at, duration_ms, total, passed, failed, skipped, trigger FROM runs ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?')
          .all(pagination.size, pagination.offset).map(row => ({ ...row, startedAt: toIso(row.started_at), durationMs: row.duration_ms }));
        return json(res, 200, { runs, pagination, passedCount: totals.passed });
      }
      const runs = dbListRuns(50);
      const activeRuns = activeRunIds();
      return json(res, 200, { runs, busy: activeRuns[0] || null, activeRuns, lanes: MULTI_LANE ? laneStatusList() : undefined, sig: runsSignature(runs) });
    }
    if (p === '/api/runs' && req.method === 'POST') {
      const body = await readBody(req);
      const result = enqueueOrStart(body);
      return json(res, result.code, result.error
        ? { error: result.error, run: result.run || null, runs: dbListRuns(50) }
        : { ok: true, run: result.run || null, queued: Boolean(result.queued), queueItem: result.item || null });
    }
    if (p === '/api/queue' && req.method === 'GET') {
      const activeRuns = activeRunIds();
      return json(res, 200, {
        enabled: QUEUE_ON,
        active: activeRuns[0] || null,
        activeRuns,
        lanes: MULTI_LANE ? laneStatusList() : undefined,
        queue: queueList(),
      });
    }
    if (p === '/api/queue' && req.method === 'POST') {
      const body = await readBody(req);
      const r = queueEnqueue({ ids: body.ids, scene: body.scene, taskName: body.taskName || body.task_name, trigger: body.trigger || '手动入队', priority: body.priority });
      return json(res, r.code, r.error ? { error: r.error } : { ok: true, item: r.item, queue: queueList() });
    }
    const queueCancelRoute = p.match(/^\/api\/queue\/([^/]+)\/cancel$/);
    if (queueCancelRoute && req.method === 'POST') {
      const r = queueCancel(decodeURIComponent(queueCancelRoute[1]));
      return json(res, r.code, r.error ? { error: r.error } : { ok: true, item: r.item, queue: queueList() });
    }
    const queuePriorityRoute = p.match(/^\/api\/queue\/([^/]+)\/priority$/);
    if (queuePriorityRoute && req.method === 'POST') {
      const body = await readBody(req);
      const r = queuePriority(decodeURIComponent(queuePriorityRoute[1]), body.priority);
      return json(res, r.code, r.error ? { error: r.error } : { ok: true, item: r.item, queue: queueList() });
    }
    const download = p.match(/^\/api\/runs\/([^/]+)\/download$/);
    if (download && req.method === 'GET') {
      const id = decodeURIComponent(download[1]);
      const run = dbGetRun(id);
      if (!run) return json(res, 404, { error: 'run-not-found' });
      if (run.status === 'running') return json(res, 409, { error: 'run-not-finished' });
      const file = zipRun(id);
      if (!file) {
        if (cosReadEnabled()) {
          const rel = `${id}.zip`;
          const t0 = Date.now();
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
            logCosRead(id, rel, t0, 'hit');
            obj.stream.on('error', (error) => { try { res.destroy(error); } catch { /* ignore */ } });
            obj.stream.pipe(res);
            return true;
          } catch (error) {
            const info = cosErrorInfo(error);
            logCosRead(id, rel, t0, info.status === 404 ? 'miss' : 'error', ` status=${info.status} code=${info.code}`);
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
      return streamLog(req, res, decodeURIComponent(stream[1]));
    }
    const detail = p.match(/^\/api\/runs\/([^/]+)$/);
    if (detail && req.method === 'GET') {
      const run = dbGetRun(decodeURIComponent(detail[1]));
      return run ? json(res, 200, { run }) : json(res, 404, { error: 'run-not-found' });
    }
    if (detail && req.method === 'DELETE') {
      const id = decodeURIComponent(detail[1]);
      const run = dbGetRun(id);
      if (!run) return json(res, 404, { error: 'run-not-found' });
      // 删除正在跑的任务 = 先中断（与前端“删除/终止”同一语义），记录保留供查证
      if (run.status === 'running') {
        if (!activeForRun(id)) return json(res, 409, { error: 'run-running' });
        writeJson(path.join(INTERRUPT, `${id}.json`), { at: new Date().toISOString(), by: 'delete' });
        return json(res, 202, { ok: true, interrupted: true, id });
      }
      db.prepare('DELETE FROM run_cases WHERE run_id = ?').run(id);
      db.prepare('DELETE FROM runs WHERE id = ?').run(id);
      try { fs.rmSync(path.join(RUNS, id), { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.rmSync(path.join(INTERRUPT, `${id}.json`), { force: true }); } catch { /* ignore */ }
      return json(res, 200, { ok: true, id });
    }
    const interrupt = p.match(/^\/api\/runs\/([^/]+)\/interrupt$/);
    if (interrupt && req.method === 'POST') {
      const id = decodeURIComponent(interrupt[1]);
      if (!activeForRun(id)) return json(res, 409, { error: 'not-running' });
      writeJson(path.join(INTERRUPT, `${id}.json`), { at: new Date().toISOString(), by: 'api' });
      return json(res, 202, { ok: true, runId: id });
    }
    const log = p.match(/^\/api\/runs\/([^/]+)\/log$/);
    if (log && req.method === 'GET') {
      const id = decodeURIComponent(log[1]);
      return serveFile(req, res, path.join(RUNS, id, 'run.log'), { download: `${id}.log`, runId: id, rel: 'run.log' });
    }
    const shot = p.match(/^\/api\/runs\/([^/]+)\/shot\/([^/]+)$/);
    if (shot && req.method === 'GET') {
      const id = decodeURIComponent(shot[1]);
      const name = path.basename(decodeURIComponent(shot[2]));
      return serveFile(req, res, path.join(RUNS, id, 'shots', name), { runId: id, rel: `shots/${name}` });
    }
    return json(res, 404, { error: 'not-found' });
  } catch (error) {
    return json(res, 500, { error: String(error?.message || error).slice(0, 200) });
  }
});

initSchedules();
setInterval(checkSchedules, 30_000);
if (QUEUE_ON) setInterval(queueTick, 2_000);

if (MULTI_LANE) await prepareLanes();

server.listen(PORT, HOST, () => {
  console.log(`[runner] listening http://${HOST}:${PORT} (sqlite=${DB_FILE})`);
  if (INSTANCE_HOME) console.log(`[runner] 实例隔离已启用 RN_INSTANCE_HOME=${INSTANCE_HOME}（runs=${RUNS}）`);
  if (MULTI_LANE) console.log(`[runner] 多路并发已启用 lanes=${[...laneStates.values()].map((l) => `${l.id}(${l.accountId}@${l.cdpPort}:${l.active ? 'busy' : l.disabled ? 'disabled' : 'ready'})`).join(' ')}`);
});
