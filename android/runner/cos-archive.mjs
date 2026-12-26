#!/usr/bin/env node
/**
 * RED NAME 移动端（Android）跑测产物 COS 归档侧车（独立于 PC 的 RnCosSync）。
 *
 * 参考 tools/cos-sync 的做法（复用其 cos-client 凭据/签名/上传校验），但保持移动端独立：
 *   - 独立对象前缀：RN_ANDROID_COS_PREFIX 或默认 `redname/automation/android/runs`
 *     （移动端标识，绝不写入 PC 前缀 `redname/automation/runs`）；
 *   - 独立状态/锁：`android/.reports/cos-sync/{state.json,sync.lock}`；
 *   - 只处理 `android-*` 平台 run（run.json.platform=android、非 running 且有 finishedAt）；
 *   - 上传校验通过后按 PC 口径清理本地 run 目录（保留 SQLite 元数据索引；无运行中任务才清理）；
 *     上传失败不改变测试结论；
 *   - 上传内容与 PC 对象布局对齐：run.json / run.log / result.json / product-logs.json /
 *     product-logs/* / shots/* / scripts/* / <runId>.zip。
 *
 * 用法：node runner/cos-archive.mjs --once | --watch | --dry-run | --run <runId> | --status
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadCosConfig, CosClient, md5File } from '../../tools/cos-sync/cos-client.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ANDROID = path.resolve(HERE, '..');
const RUNS = path.join(ANDROID, '.reports', 'runs');
const STATE_DIR = path.join(ANDROID, '.reports', 'cos-sync');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const LOCK_FILE = path.join(STATE_DIR, 'sync.lock');
const BUILD_DIR = path.join(STATE_DIR, 'build');
const SPECS_DIR = path.join(ANDROID, 'specs');
const DEFAULT_PREFIX = 'redname/automation/android/runs';
const RUN_ID_RE = /^android-[a-z0-9-]+$/;

const args = process.argv.slice(2);
const has = (name) => args.includes(name);
const argValue = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const DRY = has('--dry-run');
const WATCH = has('--watch');
const PREFIX = String(process.env.RN_ANDROID_COS_PREFIX || DEFAULT_PREFIX).replace(/^\/+|\/+$/g, '');
const POLL_MS = Number(process.env.RN_ANDROID_COS_POLL_MS || 3000);

const log = (...parts) => console.log(new Date().toISOString(), '[android-cos]', ...parts);
const warn = (...parts) => console.warn(new Date().toISOString(), '[android-cos][warn]', ...parts);

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

/* ── 单实例锁（与 PC cos-sync 相同策略，独立锁文件） ── */
let lockHeld = false;
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}
function acquireLock() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, prefix: PREFIX, startedAt: new Date().toISOString() }));
      fs.closeSync(fd);
      lockHeld = true;
      process.once('exit', releaseLock);
      return true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const owner = readJson(LOCK_FILE, null);
      if (owner?.pid && owner.pid !== process.pid && pidAlive(owner.pid)) {
        throw new Error(`另一个 android-cos 侧车正在运行 pid=${owner.pid}`);
      }
      try { fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ }
    }
  }
  throw new Error('无法获取 android-cos 单实例锁');
}
function releaseLock() {
  if (!lockHeld) return;
  try { fs.rmSync(LOCK_FILE, { force: true }); } catch { /* ignore */ }
  lockHeld = false;
}
process.once('SIGINT', () => { releaseLock(); process.exit(0); });
process.once('SIGTERM', () => { releaseLock(); process.exit(0); });

/* ── 状态 ── */
let stateCache = null;
function loadState() {
  if (stateCache) return stateCache;
  const data = readJson(STATE_FILE, null);
  stateCache = data && typeof data === 'object' && data.runs ? data : { version: 1, prefix: PREFIX, runs: {} };
  stateCache.prefix = PREFIX;
  return stateCache;
}
function saveState() { writeJsonAtomic(STATE_FILE, stateCache || { version: 1, prefix: PREFIX, runs: {} }); }

/* ── 配置/客户端（前缀强制为移动端独立前缀） ── */
function loadCfg({ quiet = false } = {}) {
  const raw = loadCosConfig();
  const cfg = { ...raw, prefix: PREFIX };
  const enabled = Boolean(cfg.enabled && cfg.endpoint && cfg.bucket && cfg.secretId && cfg.secretKey);
  if (!enabled && !quiet) warn('COS 配置未启用/不完整：跳过归档（凭据只读 .secrets/cos-sync.json 或 COS_* 环境变量）');
  return { cfg, enabled };
}
function getClient(cfg) { return new CosClient(cfg); }

/* ── run 发现与内容枚举 ── */
function caseIdsOf(runJson) {
  const ids = new Set();
  for (const item of Array.isArray(runJson?.cases) ? runJson.cases : []) {
    const id = String(item?.id || item?.caseId || '').trim().toUpperCase();
    if (/^ROW-[A-Z0-9-]+$/.test(id)) ids.add(id);
  }
  for (const raw of Array.isArray(runJson?.ids) ? runJson.ids : []) {
    const s = String(raw || '').trim().toUpperCase();
    const id = s.startsWith('ROW-') ? s : `ROW-${s}`;
    if (/^ROW-[A-Z0-9-]+$/.test(id)) ids.add(id);
  }
  return [...ids].sort();
}
function isTerminalPlatformRun(rec) {
  return Boolean(rec && rec.platform === 'android' && Array.isArray(rec.cases) && rec.status && rec.status !== 'running' && rec.finishedAt);
}
function listCompletedRuns() {
  let entries = [];
  try { entries = fs.readdirSync(RUNS, { withFileTypes: true }); } catch { return []; }
  const runs = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || !RUN_ID_RE.test(ent.name)) continue;
    const dir = path.join(RUNS, ent.name);
    const rec = readJson(path.join(dir, 'run.json'), null);
    if (!isTerminalPlatformRun(rec)) continue;
    runs.push({ id: ent.name, dir, json: rec });
  }
  runs.sort((a, b) => String(a.json.startedAt || '').localeCompare(String(b.json.startedAt || '')));
  return runs;
}
/** 是否存在运行中的 android run（用于 requireIdle 清理门禁）。 */
function hasRunningRun() {
  let entries = [];
  try { entries = fs.readdirSync(RUNS, { withFileTypes: true }); } catch { return false; }
  for (const ent of entries) {
    if (!ent.isDirectory() || !RUN_ID_RE.test(ent.name)) continue;
    const rec = readJson(path.join(RUNS, ent.name, 'run.json'), null);
    if (rec && (rec.status === 'running' || !rec.finishedAt)) return true;
  }
  return false;
}
function contentTypesOf(rel) {
  const ext = path.extname(rel).toLowerCase();
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.log' || ext === '.txt') return 'text/plain; charset=utf-8';
  if (ext === '.mjs') return 'text/javascript; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.zip') return 'application/zip';
  return 'application/octet-stream';
}

/** 构造脚本快照目录（spec + assert），仅用于随 run 归档与 ZIP。 */
function stageScripts(runId, runJson, stageDir) {
  const dir = path.join(stageDir, 'scripts');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const missing = [];
  for (const cid of caseIdsOf(runJson)) {
    for (const suffix of ['.spec.mjs', '.assert.json']) {
      const name = `${cid}${suffix}`;
      const src = path.join(SPECS_DIR, name);
      if (!fs.existsSync(src)) { missing.push(`android/specs/${name}`); continue; }
      fs.copyFileSync(src, path.join(dir, name));
      files.push(name);
    }
  }
  fs.writeFileSync(
    path.join(dir, 'README.txt'),
    [
      `移动端跑测 ${runId} 涉及的用例脚本（Android 独立归档，与 PC 前缀隔离）`,
      `生成时间：${new Date().toISOString()}`,
      `对象前缀：${PREFIX}/${runId}/`,
      '',
      ...files.map((f) => `- android/specs/${f}`),
      ...(missing.length ? ['', '缺失源文件：', ...missing.map((m) => `- ${m}`)] : []),
      '',
    ].join('\n'),
    'utf8',
  );
  return { dir, files };
}

/** 上传清单：run.json / run.log / result.json / shots/* / scripts/* / <runId>.zip。 */
function collectEntries(run) {
  const entries = [];
  const add = (rel, file) => {
    if (!fs.existsSync(file)) return;
    let st;
    try { st = fs.statSync(file); } catch { return; }
    if (st.isFile() && st.size > 0) entries.push({ rel, file, size: st.size, contentType: contentTypesOf(rel) });
  };
  add('run.json', path.join(run.dir, 'run.json'));
  add('run.log', path.join(run.dir, 'run.log'));
  add('result.json', path.join(run.dir, 'result.json'));
  add('product-logs.json', path.join(run.dir, 'product-logs.json'));
  const walk = (dir, relBase) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of items.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      const rel = `${relBase}/${ent.name}`;
      if (ent.isDirectory()) walk(full, rel);
      else add(rel, full);
    }
  };
  walk(path.join(run.dir, 'product-logs'), 'product-logs');
  const shotsDir = path.join(run.dir, 'shots');
  try {
    for (const name of fs.readdirSync(shotsDir).sort()) add(`shots/${name}`, path.join(shotsDir, name));
  } catch { /* no shots */ }
  return entries;
}

/** 构建并返回归档 ZIP（含 run.json/run.log/result.json/product-logs.json/product-logs 目录/shots/scripts，不带 artifacts/report）。 */
function buildZip(run, stageDir) {
  const root = path.join(BUILD_DIR, `${run.id}-root`);
  const zipPath = path.join(BUILD_DIR, `${run.id}.zip`);
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(zipPath, { force: true });
  fs.mkdirSync(root, { recursive: true });
  for (const rel of ['run.json', 'run.log', 'result.json', 'product-logs.json']) {
    const src = path.join(run.dir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(root, rel));
  }
  const copyDir = (src, dst) => {
    if (!fs.existsSync(src)) return;
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
      const from = path.join(src, ent.name), to = path.join(dst, ent.name);
      if (ent.isDirectory()) copyDir(from, to);
      else if (ent.isFile()) fs.copyFileSync(from, to);
    }
  };
  copyDir(path.join(run.dir, 'product-logs'), path.join(root, 'product-logs'));
  const shotsDir = path.join(run.dir, 'shots');
  if (fs.existsSync(shotsDir)) {
    fs.mkdirSync(path.join(root, 'shots'), { recursive: true });
    for (const name of fs.readdirSync(shotsDir)) {
      const src = path.join(shotsDir, name);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(root, 'shots', name));
    }
  }
  const scriptsDir = path.join(stageDir, 'scripts');
  if (fs.existsSync(scriptsDir)) {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    for (const name of fs.readdirSync(scriptsDir)) {
      const src = path.join(scriptsDir, name);
      if (fs.statSync(src).isFile()) fs.copyFileSync(src, path.join(root, 'scripts', name));
    }
  }
  const sysTar = 'C:\\Windows\\System32\\tar.exe';
  const candidates = [];
  if (process.platform === 'win32' && fs.existsSync(sysTar)) candidates.push({ bin: sysTar, args: ['--options', 'zip:compression=store', '-a', '-c', '-f', zipPath, '-C', root, '.'] });
  candidates.push({ bin: process.platform === 'win32' && fs.existsSync(sysTar) ? sysTar : 'tar', args: ['-a', '-c', '-f', zipPath, '-C', root, '.'] });
  for (const { bin, args: tarArgs } of candidates) {
    try {
      const r = spawnSyncSafe(bin, tarArgs);
      if (r.status === 0 && fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) {
        fs.rmSync(root, { recursive: true, force: true });
        return zipPath;
      }
    } catch { /* try next */ }
  }
  try {
    const ps = `Compress-Archive -Path '${root.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
    const r = spawnSyncSafe('powershell', ['-NoProfile', '-Command', ps]);
    if (r.status === 0 && fs.existsSync(zipPath) && fs.statSync(zipPath).size > 0) {
      fs.rmSync(root, { recursive: true, force: true });
      return zipPath;
    }
  } catch { /* ignore */ }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* ignore */ }
  throw new Error(`构建 ZIP 失败: ${run.id}`);
}
function spawnSyncSafe(bin, argv) {
  return spawnSync(bin, argv, { stdio: 'ignore', windowsHide: true, timeout: 300000 });
}

async function withRetry(fn, { retries = 3, label = '' } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= Math.max(1, retries); attempt += 1) {
    try { return await fn(attempt); }
    catch (error) {
      lastError = error;
      if (error?.status === 400) break;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 300 * 3 ** (attempt - 1)));
    }
  }
  if (label) warn(`重试耗尽 ${label}: ${lastError?.message || lastError}`);
  throw lastError;
}

async function uploadOne(client, stateRun, runId, entry, { force = false } = {}) {
  const prev = stateRun.objects?.[entry.rel];
  if (!force && prev && prev.size === entry.size && prev.etag) return prev;
  const objectKey = `${runId}/${entry.rel}`;
  const uploaded = await withRetry(async () => {
    let res;
    const cfg = client.cfg;
    if (entry.size > cfg.multipartThresholdBytes && /\.(?:zip|mp4|webm)$/i.test(entry.rel)) {
      res = await client.putObjectFileMultipart(objectKey, entry.file, { contentType: entry.contentType, partSize: cfg.partSizeBytes });
    } else {
      res = await client.putObjectFile(objectKey, entry.file, { contentType: entry.contentType });
      if (!res.multipart) {
        const localMd5 = await md5File(entry.file);
        if (res.etag && res.etag.toLowerCase() !== localMd5.toLowerCase()) throw new Error(`ETag 不匹配 ${entry.rel}`);
      }
    }
    const head = await client.headObject(objectKey);
    if (!head.exists) throw new Error(`上传后 HEAD 不存在: ${objectKey}`);
    if (head.size !== entry.size) throw new Error(`上传后大小不一致 ${entry.rel}: cos=${head.size} local=${entry.size}`);
    return { ...res, head };
  }, { label: `${runId}/${entry.rel}` });
  stateRun.objects[entry.rel] = {
    key: client.fullKey(objectKey),
    size: entry.size,
    etag: uploaded.head?.etag || uploaded.etag || '',
    multipart: Boolean(uploaded.multipart),
    uploadedAt: new Date().toISOString(),
  };
  saveState();
  return stateRun.objects[entry.rel];
}

async function archiveRun(run, { force = false, dryRun = false } = {}) {
  const state = loadState();
  const stateRun = state.runs[run.id] || (state.runs[run.id] = {
    status: 'pending', prefix: `${PREFIX}/${run.id}/`, objects: {}, error: null, createdAt: new Date().toISOString(),
  });
  if (!stateRun.objects) stateRun.objects = {};
  stateRun.prefix = `${PREFIX}/${run.id}/`;
  stateRun.cases = caseIdsOf(run.json);
  stateRun.startedAt = run.json.startedAt || null;
  stateRun.finishedAt = run.json.finishedAt || null;
  if (!force && stateRun.status === 'uploaded') {
    return { runId: run.id, status: 'uploaded', skipped: true, objects: Object.keys(stateRun.objects).length };
  }
  const stageDir = path.join(BUILD_DIR, run.id);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  stageScripts(run.id, run.json, stageDir);
  const entries = collectEntries(run);
  // scripts/（spec+assert）与 zip 也进入上传清单
  try {
    for (const name of fs.readdirSync(path.join(stageDir, 'scripts')).sort()) {
      const file = path.join(stageDir, 'scripts', name);
      const st = fs.statSync(file);
      if (st.isFile() && st.size > 0) entries.push({ rel: `scripts/${name}`, file, size: st.size, contentType: contentTypesOf(name) });
    }
  } catch { /* none */ }
  try {
    const zipPath = buildZip(run, stageDir);
    const st = fs.statSync(zipPath);
    if (st.isFile() && st.size > 0) entries.push({ rel: `${run.id}.zip`, file: zipPath, size: st.size, contentType: 'application/zip' });
  } catch (error) {
    warn(`ZIP 归档失败（不影响日志/证据上传） ${run.id}: ${error?.message || error}`);
    stateRun.zipError = String(error?.message || error).slice(0, 300);
  }
  if (dryRun) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    return { runId: run.id, status: 'dry-run', prefix: `${PREFIX}/${run.id}/`, entries: entries.map((e) => ({ rel: e.rel, size: e.size })) };
  }
  const { cfg, enabled } = loadCfg();
  if (!enabled) throw new Error('cos-config-incomplete-or-disabled');
  const client = getClient(cfg);
  try {
    stateRun.status = 'uploading';
    stateRun.error = null;
    saveState();
    let zipFailed = false;
    for (const entry of entries) {
      const isZip = entry.rel === `${run.id}.zip`;
      try {
        await uploadOne(client, stateRun, run.id, entry, { force });
      } catch (error) {
        if (isZip) {
          zipFailed = true;
          stateRun.zipError = String(error?.message || error).slice(0, 300);
          warn(`ZIP 上传失败（不影响其它对象） ${run.id}: ${error?.message || error}`);
          continue;
        }
        throw error;
      }
    }
    stateRun.status = 'uploaded';
    stateRun.verifiedAt = new Date().toISOString();
    stateRun.error = zipFailed ? `zip-upload-failed` : null;
    saveState();
    return { runId: run.id, status: 'uploaded', prefix: `${PREFIX}/${run.id}/`, objects: Object.keys(stateRun.objects).length, entries: entries.length };
  } finally {
    try { client.close(); } catch { /* ignore */ }
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function printStatus() {
  const state = loadState();
  const runs = Object.entries(state.runs || {}).map(([id, st]) => ({
    runId: id, status: st.status, prefix: st.prefix, objects: Object.keys(st.objects || {}).length,
    finishedAt: st.finishedAt || null, verifiedAt: st.verifiedAt || null,
    prunedLocalAt: st.prunedLocalAt || null, error: st.error || st.zipError || null,
  }));
  console.log(JSON.stringify({ prefix: PREFIX, runsDir: RUNS, stateFile: STATE_FILE, runs }, null, 2));
}

/** 上传校验通过后清理本地 run 目录（对齐 PC cleanupLocalRun；保留 SQLite 元数据与 cos state）。 */
async function cleanupLocalRun(runId, st, cfg) {
  if (!cfg?.cleanup?.enabled) return { skipped: 'cleanup-disabled' };
  if (!st || st.status !== 'uploaded') return { skipped: 'not-uploaded' };
  if (st.prunedLocalAt) return { skipped: 'already-pruned' };
  if (cfg.cleanup.requireIdle !== false && hasRunningRun()) return { skipped: 'busy' };
  const actions = [];
  const runDir = path.join(RUNS, runId);
  if (cfg.cleanup.runDir !== false && fs.existsSync(runDir)) {
    actions.push(`rm-run-dir:${runDir}`);
    fs.rmSync(runDir, { recursive: true, force: true });
  }
  const stagingDir = path.join(BUILD_DIR, runId);
  if (fs.existsSync(stagingDir)) {
    actions.push(`rm-staging:${stagingDir}`);
    try { fs.rmSync(stagingDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  st.prunedLocalAt = new Date().toISOString();
  st.status = 'pruned';
  saveState();
  return { cleaned: true, actions };
}

async function once({ force = false, dryRun = false, onlyRun = null } = {}) {
  let runs = listCompletedRuns();
  if (onlyRun) runs = runs.filter((r) => r.id === onlyRun);
  if (!runs.length) { log('没有待归档的移动端（android-*）已完成 run'); return 0; }
  if (dryRun) {
    for (const run of runs) {
      const res = await archiveRun(run, { force, dryRun: true });
      log(`[dry-run] ${res.runId} -> ${res.prefix || PREFIX + '/' + res.runId + '/'} entries=${res.entries?.length ?? 0}`);
    }
    return 0;
  }
  const { cfg, enabled } = loadCfg();
  if (!enabled) return 2;
  let uploaded = 0;
  let skipped = 0;
  let failed = 0;
  for (const run of runs) {
    try {
      const res = await archiveRun(run, { force });
      if (res.skipped) skipped += 1;
      else { uploaded += 1; log(`已归档 ${res.runId} -> ${res.prefix} objects=${res.objects}`); }
    } catch (error) {
      failed += 1;
      const state = loadState();
      const st = state.runs[run.id] || (state.runs[run.id] = { objects: {} });
      st.status = 'failed';
      st.error = String(error?.message || error).slice(0, 300);
      st.attempts = (st.attempts || 0) + 1;
      saveState();
      warn(`归档失败 ${run.id}: ${st.error}`);
    }
  }
  // 对齐 PC：uploaded 且尚未清理本地时（含历史已上传 run）在无运行中任务时清理本地产物。
  let cleaned = 0;
  let cleanupSkipped = 0;
  if (cfg.cleanup?.enabled) {
    for (const run of runs) {
      const state = loadState();
      const st = state.runs[run.id];
      if (!st || st.status !== 'uploaded' || st.prunedLocalAt) continue;
      try {
        const cr = await cleanupLocalRun(run.id, st, cfg);
        if (cr.cleaned) { cleaned += 1; log(`本地清理完成 ${run.id} actions=${cr.actions.join(',')}`); }
        else if (cr.skipped && cr.skipped !== 'already-pruned') cleanupSkipped += 1;
      } catch (error) { warn(`清理本地失败 ${run.id}: ${String(error?.message || error).slice(0, 160)}`); }
    }
  }
  log(`scan done: runs=${runs.length} uploaded=${uploaded} skipped=${skipped} failed=${failed} cleaned=${cleaned} cleanupSkipped=${cleanupSkipped} prefix=${PREFIX}`);
  return failed ? 1 : 0;
}

async function main() {
  if (has('--status')) { printStatus(); return 0; }
  if (has('--help') || has('-h')) {
    console.log('用法: node runner/cos-archive.mjs --once | --watch | --dry-run | --run <runId> | --status');
    console.log(`对象前缀: ${PREFIX}（RN_ANDROID_COS_PREFIX 可覆盖）；凭据沿用 .secrets/cos-sync.json / COS_* 环境变量`);
    return 0;
  }
  acquireLock();
  try {
    if (WATCH) {
      log(`watch 启动：pollMs=${POLL_MS} prefix=${PREFIX} runsDir=${RUNS}`);
      // eslint-disable-next-line no-constant-condition
      while (true) {
        try { await once(); } catch (error) { warn(`watch 扫描异常: ${error?.message || error}`); }
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    }
    if (has('--run')) {
      const id = argValue('--run');
      if (!id) { warn('--run 需要 runId'); return 2; }
      const code = await once({ onlyRun: id, force: has('--force'), dryRun: DRY });
      return code;
    }
    const code = await once({ force: has('--force'), dryRun: DRY });
    return code;
  } finally {
    releaseLock();
  }
}

main().then((code) => { if (!WATCH) process.exitCode = code; }).catch((error) => {
  console.error(new Date().toISOString(), '[android-cos][fatal]', String(error?.message || error).slice(0, 300));
  releaseLock();
  process.exitCode = 1;
});
