/**
 * Offline tests for sanitized product-log audit parsing, evaluation,
 * collection fallback and durable artifact writing. Uses fixtures/fake ADB
 * runners only; no device or network access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  buildProductLogArtifact,
  createProductLogAudit,
  collectProductLogs,
  evaluateProductLogSummary,
  parseLogcatThreadTime,
  parseLogcatThreadTimeLine,
  sanitizeProductText,
  writeProductLogArtifact,
} from './product-logs.mjs';

const line = (at, pid, tag, level, message) => `${at} ${pid} ${pid} ${level} ${tag}: ${message}`;
const ORIGIN = 'https://rn-test.zaohua.top';
const JOURNAL_SCENE = JSON.stringify({
  event: 'journal', sessionId: 'ffb678fb-7b60-4d52-b5ec-4bfbdff0fc06',
  transitionId: '8757110b-9bbe-4a99-b8f3-e311cf18e035', revision: 106, phase: 'scene',
  owner: 'scene', ready: true, uptimeMs: 48842181,
});

test('untrusted warning and error bodies never reach the shared artifact', () => {
  const secret = 'private-user@example.com password="<redacted>" cookie=short-value device=phone-identifier';
  const artifact = buildProductLogArtifact({sources:[{name:'window',raw:[
    line('12-19 22:30:22.390', 42, 'ForgeaxNative', 'W', secret),
    line('12-19 22:30:23.390', 42, 'ForgeaxNative', 'E', secret),
  ].join('\n')}],startAt:'12-19 22:30:00.000',endAt:'12-19 22:31:00.000'});
  const saved = JSON.stringify(artifact);
  for (const forbidden of ['private-user@example.com','short secret','short-value','phone-identifier'])
    assert.equal(saved.includes(forbidden), false);
});

test('missing RPC result code is not silently coerced to zero', () => {
  const artifact=buildProductLogArtifact({sources:[{name:'window',raw:line('12-19 22:30:22.390',42,'RnWebView','I','[scene-rpc] action=me event=result http=200')}]});
  assert.equal(artifact.summary.events[0].code,null);
  assert.equal(artifact.summary.anomalies[0].kind,'scene-rpc-result-error');
});

test('audit records bounded boot increment and unsupported net sources without raw content', async () => {
  let size=0;
  const run=args=>{
    if(args[0]==='shell' && String(args[1]).startsWith('date')) return '12-19 22:30:00';
    if(args[0]==='shell' && args[1]==='stat') return String(size++ ? 80 : 40);
    if(args[0]==='shell' && args[1]==='tail') return '[22:30:01.000] Exception password=short-secret';
    if(args[0]==='logcat') return ORIGIN_LINE;
    if(args[0]==='shell' && args[1]==='pidof') return '';
    throw Error('unexpected');
  };
  const audit=await createProductLogAudit({adb:'fake',serial:'fake',packageName:'com.example.app',run,expectedOrigin:ORIGIN});
  const artifact=await audit.finish({endAt:'12-19 22:31:00.000'});
  assert.equal(artifact.sources.find(s=>s.name==='rn-boot-increment').status,'unverified-window');
  assert.equal(artifact.sources.find(s=>s.name==='product-runlog-net').status,'unavailable');
  assert.equal(artifact.summary.warnings.some(w=>w.kind==='unbound-unity-boot-error'),true);
  assert.equal(JSON.stringify(artifact).includes('short-secret'),false);
});
const JOURNAL_EXIT = JSON.stringify({
  event: 'journal', sessionId: 'ffb678fb-7b60-4d52-b5ec-4bfbdff0fc06',
  transitionId: '8757110b-9bbe-4a99-b8f3-e311cf18e035', revision: 108, phase: 'returning',
  owner: null, ready: false, uptimeMs: 48865842,
});
const ORIGIN_LINE = line('12-19 22:30:14.374', 17835, 'RnWebView', 'I',
  `[ui] [boot-overlay] startRealmClient attempt=1 origin=${ORIGIN}`);
const BACKLOG_LINE = line('12-19 22:30:16.555', 17835, 'RnWebView', 'I', '[ui] [boot-overlay] locEnter: prison');
const WINDOW_LINES = [
  line('12-19 22:30:22.390', 17114, 'RedNameHybrid', 'I', JOURNAL_SCENE),
  line('12-19 22:30:37.000', 17835, 'RnWebView', 'I', '[ui] [boot-overlay] panel opened: escMenu'),
  line('12-19 22:30:45.000', 17114, 'ForgeaxNative', 'I',
    '[JS] [22:30:45.000] [boot] 身份 online · 玩家「QA」 · openid 01a24e4b92ff7918adb281af3c8686b3'),
  line('12-19 22:30:45.100', 17114, 'ForgeaxNative', 'I',
    '[JS] [route-hop] replace 主动离场，回主菜单 https://rn-test.zaohua.top/index.html?token=secret'),
  line('12-19 22:30:45.200', 17835, 'RnWebView', 'I',
    '[ui] [scene-rpc] id=9 action=me event=result http=200 code=0 state=- traceId=8a8ff68cfb6fde3c61043407f783914f elapsedMs=70'),
  line('12-19 22:30:45.300', 17835, 'RnWebView', 'I', '[ui] [scene-ws] native id=1 event=open http=101'),
  line('12-19 22:30:46.043', 17114, 'RedNameHybrid', 'I', JSON.stringify({
    event: 'journal', sessionId: 'ffb678fb-7b60-4d52-b5ec-4bfbdff0fc06',
    transitionId: '8757110b-9bbe-4a99-b8f3-e311cf18e035', revision: 107, phase: 'exiting',
    owner: 'scene', ready: false, uptimeMs: 48865835,
  })),
  line('12-19 22:30:46.050', 17114, 'RedNameHybrid', 'I', JOURNAL_EXIT),
  line('12-19 22:30:47.473', 17114, 'ForgeaxChromiumSrv', 'W', 'WebSocket upstream rejected upgrade: HTTP/1.1 401 Unauthorized'),
].join('\n');

test('sanitizeProductText removes sensitive values and preserves bounded detail', () => {
  const raw = '身份 online · openid 01a24e4b92ff7918adb281af3c8686b3 token=abc12345678901234567890123456789012 traceId=8a8ff68cfb6fde3c61043407f783914f url=https://rn-test.zaohua.top/index?token=x';
  const clean = sanitizeProductText(raw, 200);
  assert.equal(clean.includes('01a24e4b92ff7918adb281af3c8686b3'), false);
  assert.equal(clean.includes('abc12345678901234567890123456789012'), false);
  assert.equal(clean.includes('8a8ff68cfb6fde3c61043407f783914f'), false);
  assert.equal(clean.includes('rn-test.zaohua.top'), false);
  assert.equal(clean.length <= 200, true);
});

test('threadtime parser ignores headers and parses bounded fields', () => {
  const raw = `--------- beginning of main\n${ORIGIN_LINE}\nnot-a-line\n${line('12-19 22:30:47.473', 17114, 'ForgeaxChromiumSrv', 'W', '401')}`;
  const entries = parseLogcatThreadTime(raw);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].at, '12-19 22:30:14.374');
  assert.equal(entries[0].pid, 17835);
  assert.equal(entries[0].tag, 'RnWebView');
  assert.equal(entries[0].message, `[ui] [boot-overlay] startRealmClient attempt=1 origin=${ORIGIN}`);
  assert.equal(parseLogcatThreadTimeLine('12-19 22:30:14.374 17835 17835 I RnWebView: ok').level, 'I');
  assert.equal(parseLogcatThreadTimeLine('garbage'), null);
});

test('artifact keeps journal/origin/rpc metadata, warnings and no sensitive raw identifiers', () => {
  const artifact = buildProductLogArtifact({
    sources: [
      { name: 'logcat-window', raw: [ORIGIN_LINE, WINDOW_LINES].join('\n'), applyWindow: true, tags: ['RnWebView:I', 'RedNameHybrid:I'] },
    ],
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN, runId: 'run-test',
  });
  assert.equal(artifact.summary.status, 'ok');
  assert.equal(artifact.summary.checks.originLog.ok, true);
  assert.equal(artifact.summary.checks.originLog.origin, ORIGIN);
  assert.deepEqual(artifact.summary.checks.journalPhases, ['scene', 'exiting', 'returning']);
  assert.equal(artifact.summary.checks.journalSceneObserved, true);
  assert.equal(artifact.summary.checks.journalExitObserved, true);
  assert.equal(artifact.summary.counts.journal, 3);
  assert.equal(artifact.summary.counts.sceneRpc, 1);
  assert.equal(artifact.summary.counts.sceneWs, 1);
  assert.equal(artifact.summary.counts.routeHop, 1);
  assert.equal(artifact.summary.counts.warnings, 1);
  assert.equal(artifact.summary.counts.anomalies, 0);
  const serialized = JSON.stringify(artifact);
  assert.equal(serialized.includes('ffb678fb-7b60-4d52-b5ec-4bfbdff0fc06'), false);
  assert.equal(serialized.includes('8757110b-9bbe-4a99-b8f3-e311cf18e035'), false);
  assert.equal(serialized.includes('01a24e4b92ff7918adb281af3c8686b3'), false);
  assert.equal(serialized.includes('token=secret'), false);
  assert.equal(serialized.includes('8a8ff68cfb6fde3c61043407f783914f'), false);
  assert.equal(serialized.includes('sessionId'), false);
  assert.equal(serialized.includes('transitionId'), false);
  const journal = artifact.summary.events.find(e => e.type === 'journal' && e.phase === 'scene');
  assert.equal(journal.hasSessionId, true);
  assert.equal(journal.hasTransitionId, true);
});

test('evaluateProductLogSummary fails closed on origin/journal/anomaly/unavailable', () => {
  const ok = buildProductLogArtifact({
    sources: [{ name: 'window', raw: [ORIGIN_LINE, line('12-19 22:30:22.390', 17114, 'RedNameHybrid', 'I', JOURNAL_SCENE)].join('\n'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN,
  });
  assert.equal(evaluateProductLogSummary(ok, { expectedOrigin: ORIGIN, requireJournalScene: true }).ok, true);
  const missingOrigin = buildProductLogArtifact({
    sources: [{ name: 'window', raw: line('12-19 22:30:22.390', 17114, 'RedNameHybrid', 'I', JOURNAL_SCENE), applyWindow: true }],
    startAt: '12-19 22:30:00.000', expectedOrigin: ORIGIN,
  });
  const noOrigin = evaluateProductLogSummary(missingOrigin, { expectedOrigin: ORIGIN, requireJournalScene: true });
  assert.equal(noOrigin.ok, false);
  assert.equal(noOrigin.reasons.includes('origin-missing'), true);
  const wrongOrigin = buildProductLogArtifact({
    sources: [{ name: 'window', raw: line('12-19 22:30:14.374', 17835, 'RnWebView', 'I', '[ui] startRealmClient attempt=1 origin=https://rn-dev.zaohua.top'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', expectedOrigin: ORIGIN,
  });
  assert.equal(evaluateProductLogSummary(wrongOrigin, { expectedOrigin: ORIGIN }).reasons.includes('origin-missing'), true);
  const anomaly = buildProductLogArtifact({
    sources: [{ name: 'window', raw: [ORIGIN_LINE, line('12-19 22:30:45.000', 17114, 'ForgeaxNative', 'I', '[JS] 账号在其他地方登录')].join('\n'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', expectedOrigin: ORIGIN,
  });
  const gate = evaluateProductLogSummary(anomaly, { expectedOrigin: ORIGIN });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 'anomaly');
  assert.equal(gate.reasons.includes('anomaly-kicked-signal'), true);
  const empty = buildProductLogArtifact({ sources: [{ name: 'window', raw: '', applyWindow: true }], startAt: '12-19 22:30:00.000', expectedOrigin: ORIGIN });
  const emptyGate = evaluateProductLogSummary(empty, { expectedOrigin: ORIGIN });
  assert.equal(emptyGate.ok, false);
  assert.equal(emptyGate.status, 'unavailable');
});

test('ForgeaxChromium didFailLoad code=-3 (shell restore abort) is a warning; other E stays anomaly', () => {
  const journal = line('12-19 22:30:22.390', 17114, 'RedNameHybrid', 'I', JOURNAL_SCENE);
  const aborted = line('12-19 22:30:23.626', 23923, 'ForgeaxChromium', 'E',
    'didFailLoad main=true code=-3 state=1 url=http://127.0.0.1:41409/app.html');
  const other = line('12-19 22:30:23.626', 23923, 'ForgeaxChromium', 'E',
    'didFailLoad main=true code=-2 state=1 url=http://127.0.0.1:41409/app.html');
  const ok = buildProductLogArtifact({
    sources: [{ name: 'window', raw: [ORIGIN_LINE, journal, aborted].join('\n'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN,
  });
  assert.equal(ok.summary.counts.anomalies, 0);
  assert.equal(ok.summary.warnings.some(w => w.kind === 'webview-load-aborted'), true);
  assert.equal(evaluateProductLogSummary(ok, { expectedOrigin: ORIGIN, requireJournalScene: true }).ok, true);
  const bad = buildProductLogArtifact({
    sources: [{ name: 'window', raw: [ORIGIN_LINE, journal, other].join('\n'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN,
  });
  assert.equal(bad.summary.counts.anomalies, 1);
  assert.equal(bad.summary.anomalies[0].kind, 'error-log');
  assert.equal(evaluateProductLogSummary(bad, { expectedOrigin: ORIGIN }).ok, false);
});

test('scene-rpc non-zero result becomes an anomaly and windows exclude out-of-range lines', () => {
  const bad = line('12-19 22:30:45.200', 17835, 'RnWebView', 'I',
    '[ui] [scene-rpc] id=10 action=prison.enter event=result http=200 code=40002 state=- traceId=deadbeefdeadbeefdeadbeefdeadbeef elapsedMs=12');
  const old = line('12-19 22:29:00.000', 17835, 'RnWebView', 'I', `[ui] startRealmClient attempt=1 origin=${ORIGIN}`);
  const artifact = buildProductLogArtifact({
    sources: [{ name: 'window', raw: [old, ORIGIN_LINE, bad].join('\n'), applyWindow: true }],
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN,
  });
  assert.equal(artifact.summary.checks.originLog.attempts, 1);
  assert.equal(artifact.summary.counts.anomalies, 1);
  assert.equal(artifact.summary.anomalies[0].kind, 'scene-rpc-result-error');
  assert.equal(artifact.summary.status, 'anomaly');
});

test('collectProductLogs uses -T window, Unity PID backlog and sanitizes raw sources', async () => {
  const calls = [];
  const run = args => {
    calls.push(args);
    if (args[0] === 'shell' && args[1] === 'pidof') return '17835';
    if (args[0] === 'logcat') {
      if (args.includes('-T')) return [ORIGIN_LINE, WINDOW_LINES].join('\n');
      if (args.includes('--pid')) return [ORIGIN_LINE, BACKLOG_LINE].join('\n');
    }
    throw new Error('unexpected-command');
  };
  const artifact = await collectProductLogs({
    adb: 'adb', serial: 'SN-UNIQUE-123', packageName: 'com.example.app', runId: 'run-1',
    startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN, run,
  });
  const windowCall = calls.find(args => args[0] === 'logcat' && args.includes('-T'));
  assert.deepEqual(windowCall.slice(0, 5), ['logcat', '-d', '-v', 'threadtime', '-T']);
  assert.equal(windowCall[5], '12-19 22:30:00.000');
  assert.equal(windowCall.includes('RedNameHybrid:I'), true);
  assert.equal(windowCall.includes('RnWebView:I'), true);
  assert.equal(artifact.window.unityPid, 17835);
  assert.equal(artifact.sources.length, 2);
  assert.equal(artifact.sources.find(s => s.name === 'unity-pid-backlog')?.pid, 17835);
  assert.equal(artifact.summary.checks.originLog.ok, true);
  assert.equal(artifact.summary.checks.journalSceneObserved, true);
  assert.equal(artifact.summary.checks.journalExitObserved, true);
  const serialized = JSON.stringify(artifact);
  assert.equal(serialized.includes('token=secret'), false);
  assert.equal(serialized.includes('SN-UNIQUE-123'), false);
});

test('collectProductLogs falls back locally when -T is unavailable and records source limitation', async () => {
  const run = args => {
    if (args[0] === 'shell' && args[1] === 'pidof') throw new Error('no-unity');
    if (args[0] === 'logcat' && args.includes('-T')) throw new Error('unsupported time format');
    if (args[0] === 'logcat') return WINDOW_LINES;
    throw new Error('unexpected-command');
  };
  const artifact = await collectProductLogs({
    adb: 'adb', serial: 'serial', startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000',
    expectedOrigin: ORIGIN, run,
  });
  const window = artifact.sources.find(s => s.name === 'logcat-window');
  assert.equal(window.error.includes('time-filter-unavailable'), true);
  assert.equal(artifact.summary.lines > 0, true);
  assert.equal(artifact.summary.checks.journalExitObserved, true);
});

test('collectProductLogs records unavailable when all logcat commands fail', async () => {
  const run = args => {
    if (args[0] === 'shell' && args[1] === 'pidof') return '';
    throw new Error('adb-failed');
  };
  const artifact = await collectProductLogs({ adb: 'adb', serial: 'serial', startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN, run });
  assert.equal(artifact.summary.status, 'unavailable');
  assert.equal(artifact.summary.sourceErrors >= 1, true);
  const gate = evaluateProductLogSummary(artifact, { expectedOrigin: ORIGIN });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 'unavailable');
});

test('writeProductLogArtifact writes sanitized JSON atomically under the run directory', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rn-product-log-'));
  try {
    const artifact = buildProductLogArtifact({
      sources: [{ name: 'window', raw: [ORIGIN_LINE, WINDOW_LINES].join('\n'), applyWindow: true }],
      startAt: '12-19 22:30:00.000', endAt: '12-19 22:31:00.000', expectedOrigin: ORIGIN, runId: 'run-write',
    });
    const file = await writeProductLogArtifact({ dir, artifact });
    const text = await readFile(file, 'utf8');
    assert.equal(path.basename(file), 'product-logs.json');
    assert.equal(text.includes('token=secret'), false);
    assert.equal(text.includes('01a24e4b92ff7918adb281af3c8686b3'), false);
    const parsed = JSON.parse(text);
    assert.equal(parsed.kind, 'android-product-log-audit');
    assert.equal(parsed.summary.checks.originLog.ok, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
