/**
 * Sanitized, persisted product-log audit for Android Hybrid runs.
 *
 * Reads bounded, tag-filtered product logcat sources (Hybrid journal,
 * ForgeaxNative/Chromium JS bridge, current Unity PID RnWebView, Unity errors),
 * classifies only whitelisted event metadata, records critical anomalies and
 * warnings, and writes a durable `product-logs.json` artifact without raw log
 * lines, tokens, openids, full URLs, session/transition/trace IDs or device
 * serials. Pure parsing/evaluation plus one bounded read-only ADB collector;
 * it never clears buffers, changes device settings, injects code or mutates app
 * state. Callers still own device/account authorization and run-directory
 * lifecycle.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export const DEFAULT_PRODUCT_LOG_TAGS = Object.freeze([
  'RedNameHybrid:I',
  'ForgeaxNative:I',
  'ForgeaxChromium:I',
  'ForgeaxChromiumSrv:I',
  'RnWebView:I',
  'Unity:E',
]);
export const PRODUCT_LOG_ARTIFACT_FILENAME = 'product-logs.json';
const MAX_EVENTS = 200;
const MAX_WARNINGS = 30;
const MAX_ANOMALIES = 30;
const MAX_LOGCAT_BUFFER = 8 * 1024 * 1024;
const SAFE_WORD = /^[A-Za-z0-9_.:-]{1,64}$/;
const SAFE_EVENT = /^[a-z][a-z0-9_]{1,48}$/;
const KICKED_RE = /kicked|session expired|账号在其他地方登录|登录已失效|其他设备|其他位置/i;
const SCENE_FAIL_RE = /scene connection failed|场景连接失败/i;
const JS_ERROR_RE = /Uncaught|TypeError|ReferenceError|SyntaxError|InvalidStateError|HOST_REQUEST_FAILED|INVALID_TRANSITION/i;
const HANDOFF_EXPIRED_RE = /Online handoff expired/i;

/** Return a whitelisted short token or null; never returns arbitrary raw text. */
function safeToken(value, pattern = SAFE_WORD) {
  const text = String(value ?? '').trim();
  return pattern.test(text) ? text : null;
}

/** Convert an arbitrary label to a bounded lowercase slug for event categories. */
function safeSlug(value, max = 40) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max);
}

/**
 * Sanitize free-form product log text before it can enter any artifact.
 * Removes URLs, UUIDs, long hex/token strings, common credential key-values and
 * JSON key-values, then truncates. The original raw line is never returned.
 */
export function sanitizeProductText(value, maxLength = 200) {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  text = text.replace(/\b(openid|token|access_token|refresh_token|password|passwd|authorization|cookie|bearer|secret|ticket|sessionid|session_id|transitionid|transition_id|traceid|trace_id|onlineref|online_ref|session|transition)\b\s*[:=]\s*[^\s,;}\]]+/gi, '$1=<redacted>');
  text = text.replace(/\b(?:https?|wss?):\/\/[^\s)"']+/gi, '<url>');
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>');
  text = text.replace(/\b[a-f0-9]{16,}\b/gi, '<hex>');
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<token>');
  text = text.replace(/openid\s+[A-Za-z0-9_-]{6,}/gi, 'openid <redacted>');
  return text.slice(0, Math.max(16, maxLength)).trim();
}

/**
 * Parse one logcat threadtime line into bounded fields. Returns null for
 * headers, continuation lines, or malformed lines instead of guessing.
 */
export function parseLogcatThreadTimeLine(line) {
  const match = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+([^:]+):\s?(.*)$/.exec(
    String(line ?? '').replace(/\r$/, ''),
  );
  if (!match) return null;
  const pid = Number(match[2]);
  const tid = Number(match[3]);
  if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(tid)) return null;
  return {
    at: match[1],
    pid,
    tid,
    level: match[4],
    tag: match[5].trim(),
    message: match[6],
  };
}

/** Parse all valid threadtime entries from raw text, keeping only bounded fields. */
export function parseLogcatThreadTime(raw) {
  const entries = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const parsed = parseLogcatThreadTimeLine(line);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

/** Compare `MM-DD HH:MM:SS.mmm` timestamps within the same device year. */
function inTimeWindow(at, startAt, endAt) {
  if (startAt && at < startAt) return false;
  if (endAt && at > endAt) return false;
  return true;
}

/** Extract a safe origin from a startRealmClient message, or null. */
function parseStartOrigin(message) {
  const match = /startRealmClient attempt=(\d+) origin=([^\s)]+)/.exec(String(message ?? ''));
  if (!match) return null;
  const attempt = Number(match[1]);
  let origin = null;
  try {
    const parsed = new URL(match[2]);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') origin = parsed.origin;
  } catch { /* invalid origin is reported as null below */ }
  return { attempt: Number.isSafeInteger(attempt) ? attempt : null, origin };
}

/**
 * Classify a single parsed log entry into a bounded event/anomaly/warning
 * record. Only whitelisted fields are copied; raw message text is never kept.
 */
function classifyProductEntry(entry, { expectedOrigin, counters, checks, events, warnings, anomalies }) {
  const { at, pid, tag, level } = entry;
  const message = String(entry.message ?? '').trim();
  const base = { at, tag, pid: Number.isSafeInteger(pid) ? pid : null, level };
  const pushEvent = event => {
    const bounded = { ...base, ...event };
    if (events.length < MAX_EVENTS) events.push(bounded);
    else counters.eventsTruncated = true;
  };
  const pushWarning = (kind, detail) => {
    counters.warnings += 1;
    if (warnings.length < MAX_WARNINGS) warnings.push({ ...base, kind });
  };
  const pushAnomaly = (kind, detail) => {
    counters.anomalies += 1;
    if (anomalies.length < MAX_ANOMALIES) anomalies.push({ ...base, kind });
  };

  if (tag === 'RedNameHybrid') {
    let parsed = null;
    if (message.startsWith('{')) {
      try { parsed = JSON.parse(message); } catch { parsed = null; }
    }
    if (parsed && typeof parsed === 'object') {
      const event = ['journal','scene_started','scene_destroyed','shell_resumed','shell_parked_for_unity','shell_restoring_from_park','shell_hidden'].includes(parsed.event) ? parsed.event : null;
      if (event === 'journal') {
        const phase = ['shell','preparing','accepted','scene','exiting','returning','recovering'].includes(parsed.phase) ? parsed.phase : null;
        const owner = ['shell','scene'].includes(parsed.owner) ? parsed.owner : null;
        const revision = Number.isSafeInteger(parsed.revision) ? parsed.revision : null;
        const ready = typeof parsed.ready === 'boolean' ? parsed.ready : null;
        counters.journal += 1;
        if (phase) {
          if (!checks.journalPhases.includes(phase)) checks.journalPhases.push(phase);
          if (phase === 'scene' && owner === 'scene') checks.journalSceneObserved = true;
          if (phase === 'exiting' || phase === 'returning' || phase === 'shell') checks.journalExitObserved = true;
          if (phase === 'shell' && owner === 'shell') checks.journalShellObserved = true;
        }
        pushEvent({
          type: 'journal', event: 'journal', phase, owner, ready, revision,
          hasSessionId: typeof parsed.sessionId === 'string' && parsed.sessionId.length > 0,
          hasTransitionId: typeof parsed.transitionId === 'string' && parsed.transitionId.length > 0,
        });
        return;
      }
      if (event) {
        const phase = ['shell','preparing','accepted','scene','exiting','returning','recovering'].includes(parsed.phase) ? parsed.phase : null;
        counters.hybridEvents += 1;
        pushEvent({ type: 'hybrid', event, ...(phase ? { phase } : {}) });
        return;
      }
    }
    if (message.startsWith('{')) {
      pushWarning('hybrid-json-invalid', 'RedNameHybrid JSON event was not parseable');
      return;
    }
  }

  const origin = parseStartOrigin(message);
  if (origin) {
    const exact = origin.origin === expectedOrigin;
    counters.originAttempts += 1;
    checks.originLog = {
      attempts: counters.originAttempts,
      origin: exact ? expectedOrigin : null,
      expectedOrigin,
      attempt: origin.attempt,
      ok: Boolean(origin.origin && exact),
    };
    pushEvent({ type: 'origin', event: 'startRealmClient', attempt: origin.attempt, origin: exact ? expectedOrigin : null, originMatches: exact });
    return;
  }

  if (HANDOFF_EXPIRED_RE.test(message)) {
    counters.handoffExpired += 1;
    pushEvent({ type: 'handoff', event: 'handoff-expired' });
    return;
  }
  if (KICKED_RE.test(message)) {
    pushEvent({ type: 'kicked', event: 'kicked-signal' });
    pushAnomaly('kicked-signal', message);
    return;
  }
  if (SCENE_FAIL_RE.test(message)) {
    pushEvent({ type: 'scene-error', event: 'scene-connection-failed' });
    pushAnomaly('scene-connection-failed', message);
    return;
  }
  if (JS_ERROR_RE.test(message)) {
    pushEvent({ type: 'js-error', event: 'js-error' });
    pushAnomaly('js-error', message);
    return;
  }

  if (/\[realm-session\]/.test(message)) {
    counters.realmSession += 1;
    pushEvent({ type: 'realm-session', event: /清除|过期/.test(message) ? 'cleared' : /写入/.test(message) ? 'written' : 'observed' });
    return;
  }
  if (/\[scene-rpc\]/.test(message)) {
    const rawAction = /action=([A-Za-z0-9_.-]+)/.exec(message)?.[1];
    const action = ['me','prison.enter','route.view','route.enter','logout','login'].includes(rawAction) ? rawAction : 'other';
    const rawEvent = /event=([A-Za-z0-9_-]+)/.exec(message)?.[1];
    const event = ['start','response','result'].includes(rawEvent) ? rawEvent : 'other';
    const httpText = /http=(\d+)/.exec(message)?.[1];
    const codeText = /code=(-?\d+)/.exec(message)?.[1];
    const http = httpText === undefined ? null : Number(httpText);
    const code = codeText === undefined ? null : Number(codeText);
    const rawState = /state=([A-Za-z0-9_-]*)/.exec(message)?.[1];
    const state = ['ACTIVE','SEATED','MAP','active','seated','map'].includes(rawState) ? rawState : null;
    const elapsedMs = Number(/elapsedMs=(\d+)/.exec(message)?.[1]);
    counters.rpc += 1;
    const record = {
      type: 'scene-rpc', action, event,
      http: Number.isSafeInteger(http) ? http : null,
      code: Number.isFinite(code) ? code : null,
      state,
      ...(Number.isSafeInteger(elapsedMs) ? { elapsedMs } : {}),
    };
    pushEvent(record);
    if (event === 'result' && (record.http !== 200 || record.code !== 0)) {
      pushAnomaly('scene-rpc-result-error', `${action ?? 'unknown'} http=${record.http ?? '-'} code=${record.code ?? '-'}`);
    }
    return;
  }
  if (/\[scene-ws\]/.test(message)) {
    const id = Number(/id=(\d+)/.exec(message)?.[1]);
    const event = safeToken(/event=([A-Za-z0-9_-]+)/.exec(message)?.[1], /^[A-Za-z0-9_-]{1,24}$/);
    const http = Number(/http=(\d+)/.exec(message)?.[1]);
    counters.sceneWs += 1;
    pushEvent({ type: 'scene-ws', id: Number.isSafeInteger(id) ? id : null, event, http: Number.isSafeInteger(http) ? http : null });
    return;
  }
  if (/\[boot-overlay\]/.test(message)) {
    const rawPanel = /panel opened:\s*([A-Za-z0-9_-]+)/.exec(message)?.[1];
    const panel = ['escMenu','confirmDialog','onlineOnboard'].includes(rawPanel) ? rawPanel : null;
    const rawLoc = /locEnter:\s*([A-Za-z0-9_-]+)/.exec(message)?.[1];
    const loc = ['prison','motel','roam'].includes(rawLoc) ? rawLoc : null;
    const detail = panel ? `panel=${panel}` : loc ? `locEnter=${loc}` : 'observed';
    counters.bootOverlay += 1;
    pushEvent({ type: 'boot-overlay', detail });
    if (/failure|failed|error/i.test(message)) pushWarning('boot-overlay-warning', message);
    return;
  }
  if (/\[scene-view\]/.test(message)) {
    pushEvent({ type: 'scene-view', event: 'observed' });
    return;
  }
  if (/\[route-hop\]/.test(message)) {
    counters.routeHop += 1;
    pushEvent({ type: 'route-hop', event: 'observed' });
    return;
  }
  if (/\[boot\]/.test(message) || /\[scene\]/.test(message)) {
    if (/\[boot\].*(?:身份|会话)|\[scene\].*(?:claimed|locEnter)/.test(message)) {
      pushEvent({ type: 'boot', event: 'observed' });
    }
    return;
  }

  if (level === 'W') {
    pushWarning('warn-log', message);
    return;
  }
  // ForgeaxChromium 主帧 didFailLoad code=-3（WebView ERROR_ABORTED）：壳 returning 重建/导航替换时，
  // 旧本地壳页 http://127.0.0.1:<port>/app.html 的加载被中止；随后新 chromium 进程启动并恢复场景
  //（2026-12-21 ROW-012-014 真机实测：点击乘艇后出现该行，约 2.5 分钟后成功进入 motel 且全部 ready）。
  // 仅此精确模式归为已知 warning 保留记录（不计 anomaly）；其它 E 级日志仍 fail-closed 记为 anomaly。
  if (tag === 'ForgeaxChromium' && level === 'E' &&
      /^didFailLoad main=true code=-3(?: state=[0-9-]+)? url=http:\/\/127\.0\.0\.1:\d+\/app\.html$/.test(message)) {
    pushWarning('webview-load-aborted', message);
    return;
  }
  if (level === 'E') {
    pushEvent({ type: 'error-log', event: 'error' });
    pushAnomaly('error-log', message);
  }
}

/**
 * Build the sanitized product-log artifact from already-read sources.
 * `sources` items are `{name, raw, error, tags, pid, applyWindow}`; raw text is
 * parsed here and never copied into the artifact.
 */
export function buildProductLogArtifact({
  sources = [],
  runId = null,
  startAt = null,
  endAt = null,
  expectedOrigin,
  unityPid = null,
  generatedAt = new Date().toISOString(),
} = {}) {
  const counters = {
    rawLines: 0, parsedLines: 0, linesInWindow: 0, journal: 0, hybridEvents: 0,
    originAttempts: 0, realmSession: 0, rpc: 0, sceneWs: 0, routeHop: 0,
    bootOverlay: 0, handoffExpired: 0, warnings: 0, anomalies: 0, eventsTruncated: false,
  };
  const checks = {
    originLog: { attempts: 0, origin: null, expectedOrigin: expectedOrigin ?? null, attempt: null, ok: false },
    journalPhases: [],
    journalSceneObserved: false,
    journalExitObserved: false,
    journalShellObserved: false,
  };
  const events = [];
  const warnings = [];
  const anomalies = [];
  const seen = new Set();
  const sourceSummary = [];
  let sourceErrors = 0;

  for (const source of Array.isArray(sources) ? sources : []) {
    const raw = typeof source?.raw === 'string' ? source.raw : '';
    const rawLines = raw ? raw.split(/\r?\n/).filter(Boolean).length : 0;
    counters.rawLines += rawLines;
    const info = {
      name: typeof source?.name === 'string' ? source.name : 'unknown',
      tags: Array.isArray(source?.tags) ? source.tags.filter(t => typeof t === 'string').slice(0, 12) : [],
      applyWindow: source?.applyWindow !== false,
      rawLines,
      ...(Number.isSafeInteger(source?.pid) ? { pid: source.pid } : {}),
      ...(source?.error ? { error: String(source.error).startsWith('time-filter-unavailable') ? 'time-filter-unavailable' : 'source-error' } : {}),
    };
    if (source?.error) sourceErrors += 1;
    let parsedCount = 0;
    let windowCount = 0;
    const entries = parseLogcatThreadTime(raw);
    parsedCount = entries.length;
    for (const entry of entries) {
      if (info.applyWindow && !inTimeWindow(entry.at, startAt, endAt)) continue;
      if (Number.isSafeInteger(source?.pid) && entry.pid !== source.pid) continue;
      windowCount += 1;
      const dedupeKey = `${entry.at}|${entry.pid}|${entry.tag}|${entry.level}|${entry.message}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      classifyProductEntry(entry, { expectedOrigin, counters, checks, events, warnings, anomalies });
    }
    counters.parsedLines += parsedCount;
    counters.linesInWindow += windowCount;
    info.parsedLines = parsedCount;
    info.linesInWindow = windowCount;
    sourceSummary.push(info);
  }

  const totalCaptured = counters.linesInWindow;
  let status = 'ok';
  if (totalCaptured === 0) status = 'unavailable';
  else if (counters.anomalies > 0) status = 'anomaly';
  if (!checks.originLog.ok && checks.originLog.attempts === 0) checks.originLog.origin = null;

  return {
    schemaVersion: 1,
    kind: 'android-product-log-audit',
    runId,
    generatedAt,
    window: { startAt, endAt, expectedOrigin: expectedOrigin ?? null, unityPid: Number.isSafeInteger(unityPid) ? unityPid : null },
    sources: sourceSummary,
    summary: {
      status,
      lines: counters.linesInWindow,
      rawLines: counters.rawLines,
      counts: {
        journal: counters.journal,
        hybridEvents: counters.hybridEvents,
        realmSession: counters.realmSession,
        sceneRpc: counters.rpc,
        sceneWs: counters.sceneWs,
        routeHop: counters.routeHop,
        bootOverlay: counters.bootOverlay,
        handoffExpired: counters.handoffExpired,
        warnings: counters.warnings,
        anomalies: counters.anomalies,
      },
      checks,
      events,
      eventsTruncated: counters.eventsTruncated,
      warnings,
      anomalies,
      sourceErrors,
      limitations: [
        'Product logcat is client-side evidence; missing lines or PID-gap logs mean that source is uncovered, not that an event never happened.',
        'Raw logcat/rn_boot.log lines, tokens, openids, URLs, device serials and raw session/transition/trace IDs are not persisted.',
        'Window timestamps are device-local MM-DD HH:MM:SS.mmm; cross-midnight windows are not merged with previous-day dates.',
      ],
    },
  };
}

/**
 * Evaluate required product-log checks for a run. Fail-closed on missing
 * required evidence or critical anomalies; warnings are reported separately.
 */
export function evaluateProductLogSummary(artifact, {
  expectedOrigin = null,
  requireOrigin = true,
  requireJournalScene = false,
  requireJournalExit = false,
  requireJournalAny = false,
  requireNoAnomalies = true,
} = {}) {
  const reasons = [];
  const summary = artifact?.summary;
  if (!artifact || typeof artifact !== 'object' || !summary) {
    return { ok: false, status: 'unavailable', reasons: ['product-log-artifact-missing'], checks: null };
  }
  const checks = summary.checks ?? {};
  const windowSource = Array.isArray(artifact.sources) ? artifact.sources.find(source => source.name === 'logcat-window') : null;
  if (windowSource?.error && windowSource.error !== 'time-filter-unavailable') reasons.push('logcat-window-unavailable');
  if (windowSource && (!artifact.window?.startAt || !artifact.window?.endAt || artifact.window.startAt > artifact.window.endAt)) reasons.push('logcat-window-unverified');
  const expected = expectedOrigin ?? artifact.window?.expectedOrigin ?? null;
  const originLog = checks.originLog ?? {};
  if (requireOrigin) {
    if (!originLog.ok || (expected && originLog.origin !== expected)) reasons.push('origin-missing');
  }
  const phases = Array.isArray(checks.journalPhases) ? checks.journalPhases : [];
  if (requireJournalAny && phases.length === 0) reasons.push('journal-missing');
  if (requireJournalScene && checks.journalSceneObserved !== true) reasons.push('journal-scene-missing');
  if (requireJournalExit && checks.journalExitObserved !== true) reasons.push('journal-exit-missing');
  if (requireNoAnomalies && (summary.counts?.anomalies ?? 0) > 0) {
    const kinds = [...new Set((summary.anomalies ?? []).map(a => a.kind).filter(Boolean))];
    reasons.push(...(kinds.length ? kinds.map(k => `anomaly-${k}`) : ['anomaly-present']));
  }
  const lines = Number.isFinite(summary.lines) ? summary.lines : 0;
  let status = summary.status ?? 'unavailable';
  if (lines === 0) status = 'unavailable';
  else if (summary.counts?.anomalies > 0) status = 'anomaly';
  else if (reasons.length > 0) status = 'incomplete';
  if (summary.eventsTruncated) reasons.push('events-truncated');
  const ok = lines > 0 && reasons.length === 0;
  return {
    ok,
    status: ok ? 'ok' : (status === 'ok' ? 'incomplete' : status),
    reasons,
    checks: {
      originLog: { ok: originLog.ok === true, origin: originLog.origin ?? null, attempts: originLog.attempts ?? 0 },
      journalPhases: phases,
      journalSceneObserved: checks.journalSceneObserved === true,
      journalExitObserved: checks.journalExitObserved === true,
      journalShellObserved: checks.journalShellObserved === true,
      lines,
      warnings: summary.counts?.warnings ?? 0,
      anomalies: summary.counts?.anomalies ?? 0,
    },
  };
}

/** Read the device-local clock boundary for a logcat time window. */
export async function readDeviceLogBoundary({ adb, serial, run = null, timeoutMs = 8000 } = {}) {
  const invoke = typeof run === 'function'
    ? run
    : args => execFileSync(adb, ['-s', serial, ...args], {
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_LOGCAT_BUFFER, stdio: ['ignore', 'pipe', 'ignore'],
      });
  try {
    const text = String(invoke(['shell', "date '+%m-%d %H:%M:%S'"]) ?? '').trim();
    if (!/^\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return { ok: false, at: null, error: 'device-clock-invalid' };
    return { ok: true, at: `${text}.000`, error: null };
  } catch {
    return { ok: false, at: null, error: 'device-clock-unavailable' };
  }
}

/** Resolve the single current `:unity` PID for this package, or null. */
export async function resolveUnityProcessPid({ adb, serial, packageName, run = null, timeoutMs = 8000 } = {}) {
  if (typeof packageName !== 'string' || !packageName) return null;
  const invoke = typeof run === 'function'
    ? run
    : args => execFileSync(adb, ['-s', serial, ...args], {
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_LOGCAT_BUFFER, stdio: ['ignore', 'pipe', 'ignore'],
      });
  try {
    const raw = String(invoke(['shell', 'pidof', `${packageName}:unity`]) ?? '').trim();
    const pids = raw.split(/\s+/).filter(x => /^\d+$/.test(x));
    return pids.length ? Number(pids[0]) : null;
  } catch {
    return null;
  }
}

/**
 * Collect bounded, tag-filtered product logcat sources and build the
 * sanitized artifact. Window capture is bounded by `-T startAt` (with a local
 * fallback if unsupported); an optional current-Unity-PID RnWebView backlog
 * preserves scene startup origin evidence needed by leave/environment checks.
 * Read-only: never clears logcat or changes device state.
 */
export async function collectProductLogs({
  adb, serial, packageName = null, runId = null, startAt = null, endAt = null,
  expectedOrigin = null, unityPid = null, tags = DEFAULT_PRODUCT_LOG_TAGS, timeoutMs = 10000,
  run = null, clockRun = null,
} = {}) {
  const invoke = typeof run === 'function'
    ? run
    : args => execFileSync(adb, ['-s', serial, ...args], {
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_LOGCAT_BUFFER, stdio: ['ignore', 'pipe', 'ignore'],
      });
  const sources = [];
  const tagArgs = Array.isArray(tags) && tags.length ? tags : DEFAULT_PRODUCT_LOG_TAGS;
  const boundedEnd = endAt ?? (await readDeviceLogBoundary({ adb, serial, run: typeof clockRun === 'function' ? clockRun : run, timeoutMs })).at;
  if (!startAt) {
    sources.push({ name: 'logcat-window', tags: tagArgs, raw: '', error: 'window-start-missing', applyWindow: false });
  } else {
    const baseArgs = ['logcat', '-d', '-v', 'threadtime'];
    const windowArgs = [...baseArgs, '-T', startAt, '-s', ...tagArgs];
    try {
      const raw = String(invoke(windowArgs) ?? '');
      sources.push({ name: 'logcat-window', tags: tagArgs, raw, error: null, applyWindow: true });
    } catch (error) {
      const firstError = sanitizeProductText(error?.message ?? 'logcat-window-failed', 100);
      try {
        const raw = String(invoke([...baseArgs, '-s', ...tagArgs]) ?? '');
        sources.push({
          name: 'logcat-window', tags: tagArgs, raw,
          error: `time-filter-unavailable:${firstError}`, applyWindow: true,
        });
      } catch (fallbackError) {
        sources.push({
          name: 'logcat-window', tags: tagArgs, raw: '',
          error: `logcat-failed:${firstError};fallback:${sanitizeProductText(fallbackError?.message ?? 'failed', 100)}`,
          applyWindow: true,
        });
      }
    }
  }
  let resolvedPid = Number.isSafeInteger(unityPid) && unityPid > 0 ? unityPid : null;
  if (!resolvedPid && packageName) {
    resolvedPid = await resolveUnityProcessPid({ adb, serial, packageName, run, timeoutMs });
  }
  if (resolvedPid) {
    try {
      const raw = String(invoke(['logcat', '-d', '-v', 'threadtime', '--pid', String(resolvedPid), '-s', 'RnWebView:I']) ?? '');
      const limited = raw.split(/\r?\n/).slice(-1200).join('\n');
      sources.push({ name: 'unity-pid-backlog', tags: ['RnWebView:I'], raw: limited, error: null, pid: resolvedPid, applyWindow: false });
    } catch (error) {
      sources.push({
        name: 'unity-pid-backlog', tags: ['RnWebView:I'], raw: '',
        error: sanitizeProductText(error?.message ?? 'pid-backlog-failed', 100), pid: resolvedPid, applyWindow: false,
      });
    }
  }
  return buildProductLogArtifact({
    sources, runId, startAt, endAt: boundedEnd, expectedOrigin, unityPid: resolvedPid,
  });
}

/**
 * Start a product-log audit for a run. Reads the device clock once; finish()
 * collects sources, evaluates required checks, and returns the sanitized
 * artifact. `startError` is preserved as a source limitation when the clock
 * boundary cannot be read.
 */
export async function createProductLogAudit({
  adb, serial, packageName = null, runId = null, expectedOrigin = null,
  tags = DEFAULT_PRODUCT_LOG_TAGS, run = null, timeoutMs = 10000,
} = {}) {
  const startBoundary = await readDeviceLogBoundary({ adb, serial, run, timeoutMs });
  const invoke = typeof run === 'function' ? run : args => execFileSync(adb, ['-s', serial, ...args], {
    encoding: 'utf8', timeout: timeoutMs, maxBuffer: MAX_LOGCAT_BUFFER, stdio: ['ignore', 'pipe', 'ignore'],
  });
  // Snapshot size only; no log contents or app state are changed at startup.
  let bootSize = null;
  const bootPath = typeof packageName === 'string' && /^[A-Za-z0-9_.]+$/.test(packageName)
    ? `/sdcard/Android/data/${packageName}/files/rn_boot.log` : null;
  if (bootPath) try {
    const rawSize = String(invoke(['shell', 'stat', '-c', '%s', bootPath])).trim();
    if (/^\d+$/.test(rawSize) && Number.isSafeInteger(Number(rawSize))) bootSize = Number(rawSize);
  } catch { /* baseline is unavailable; never treat a later file as run-local */ }
  const startedAt = new Date().toISOString();
  return {
    startedAt,
    startAt: startBoundary.at,
    startError: startBoundary.error,
    /**
     * Collect and evaluate the artifact for this audit. Does not write files;
     * call writeProductLogArtifact() to persist the returned object.
     */
    async finish({ unityPid = null, endAt = null, evaluate = true, evaluationOptions = {} } = {}) {
      const artifact = await collectProductLogs({
        adb, serial, packageName, runId, startAt: startBoundary.at, endAt,
        expectedOrigin, unityPid, tags, run, timeoutMs,
      });
      const boot = {name:'rn-boot-increment',status:'unavailable',events:0};
      if (bootPath && bootSize !== null) try {
        const sizeText = String(invoke(['shell','stat','-c','%s',bootPath])).trim();
        const size = /^\d+$/.test(sizeText) ? Number(sizeText) : NaN;
        if (!Number.isSafeInteger(size) || size < bootSize) boot.status = 'baseline-invalid';
        else if (size - bootSize > 1024 * 1024) boot.status = 'truncated';
        else {
          const raw = size === bootSize ? '' : String(invoke(['shell','tail','-c',String(size-bootSize),bootPath]));
          // File has UTC time without a date and may be replaced; do not claim full run correlation.
          boot.status = 'unverified-window';
          for (const line of raw.split(/\r?\n/)) {
            if (/exception|fatal|uncaught|crash/i.test(line)) {
              boot.events++;
              artifact.summary.counts.warnings++;
              if (artifact.summary.warnings.length < MAX_WARNINGS)
                artifact.summary.warnings.push({tag:'UnityBoot',kind:'unbound-unity-boot-error'});
            }
          }
        }
      } catch { boot.status = 'unavailable'; }
      artifact.sources.push(boot);
      artifact.sources.push({name:'product-runlog-net',status:'unavailable',reason:'no-verified-readonly-export'});
      artifact.sources.push({name:'session-expired-ui',status:'unavailable',reason:'not-observed-by-logcat'});
      artifact.summary.limitations.push('Product net runLog and Session expired UI are not covered by logcat; zero anomalies is not proof of absence.');
      if (startBoundary.error) {
        artifact.sources.unshift({ name: 'device-clock', tags: [], applyWindow: false, rawsLines: 0, parsedLines: 0, linesInWindow: 0, error: startBoundary.error });
      }
      if (evaluate) {
        const gate = evaluateProductLogSummary(artifact, { expectedOrigin, ...evaluationOptions });
        artifact.gate = gate;
      }
      return artifact;
    },
  };
}

/** Atomically persist the sanitized product-log artifact under a run directory. */
export async function writeProductLogArtifact({ dir, artifact, filename = PRODUCT_LOG_ARTIFACT_FILENAME } = {}) {
  if (typeof dir !== 'string' || !dir) throw new Error('product-log-dir-required');
  if (!artifact || typeof artifact !== 'object') throw new Error('product-log-artifact-required');
  if (!/^[a-zA-Z0-9._-]{1,80}\.json$/.test(filename)) throw new Error('product-log-filename-invalid');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, filename);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(artifact, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return file;
}
