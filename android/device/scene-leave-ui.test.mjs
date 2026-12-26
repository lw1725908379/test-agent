/**
 * Offline tests for UI-leave evidence normalization and binding evaluation.
 * No device, QA endpoint or network is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { projectHierarchy } from './native-ui.mjs';
import {
  surfaceFromQaUi, surfaceFromNativeHierarchy, parseSceneTestOriginLog,
  parseHybridJournalPhase, parseHybridJournalEvents, isExitJournalBaseline, matchesExitJournal,
  isReturningLobbyJournal,
  evaluateUnityEnvironmentBinding, evaluateA11yCrossCheck,
  evaluateSingleAuthorizedDevice, evaluateForwardTable, parseWmSize,
  evaluateDisplayMapping, decideUiLeaveTerminal,
  evaluateCdpVersion, selectSceneCdpTarget, evaluateCdpViewport, normalizeCdpObservation,
  crossCheckInterfaceControls, combineUiEvidence,
} from './scene-leave-ui.mjs';

const account = 'mock-openid-ui-leave';
const accountTag = `sha256:${createHash('sha256').update(account).digest('hex').slice(0, 12)}`;
const originLog = [
  '[ui] [boot-overlay] startRealmClient attempt=1 origin=https://rn-dev.zaohua.top',
  '[ui] [boot-overlay] startRealmClient attempt=1 origin=https://rn-test.zaohua.top',
].join('\n');
const status = () => ({
  ok: true,
  host: { kind: 'hybrid-scene', loadingHidden: true, viewport: { cssW: 1080, cssH: 500, dpr: 2 } },
  connection: {
    hasServer: true, remote: true, accountTag, realmScene: 'prison',
    routeReady: true, helloReceived: true, awaitingInit: false, wireEpoch: 4, initLoadGen: 3,
  },
  scene: { locId: 'prison' },
  player: { present: true },
});
const host = () => ({ ok: true, journalPhase: 'scene', journalOwner: 'scene' });

test('QA UI projection converts only valid rects and keeps device-pixel centers', () => {
  const surface = surfaceFromQaUi({
    ok: true, panelsOpen: true, topPanel: 'escMenu',
    controls: [
      { index: 0, text: '退出', rect: { x: 10, y: 20, w: 120, h: 44, cx: 70, cy: 42, devCx: 140, devCy: 84, extra: 'drop' } },
      { index: 1, text: 'bad', rect: { x: 1, y: 2 } },
    ],
  });
  assert.equal(surface.ok, true);
  assert.equal(surface.panelsOpen, true);
  assert.equal(surface.topPanel, 'escMenu');
  assert.equal(surface.controls.length, 2);
  assert.deepEqual(surface.controls[0].box, { x: 10, y: 20, w: 120, h: 44 });
  assert.deepEqual(surface.controls[0].tap, { x: 140, y: 84 });
  assert.equal(surface.controls[0].enabled, null);
  assert.equal(surface.controls[0].danger, null);
  assert.equal(surface.controls[1].box, null);
  assert.equal(surface.controls[1].tap, null);
  assert.equal(surfaceFromQaUi({ ok: false, reason: 'off' }).ok, false);
});

test('native hierarchy projection supports dev package and normalizes clickable nodes', () => {
  const pkg = 'com.lqoasispteltd.redname.hybrid.dev';
  const xml = `<hierarchy rotation="1">
    <node package="${pkg}" class="android.view.View" text="退出" content-desc="Exit"
      enabled="true" clickable="true" bounds="[100,200][300,260]" />
  </hierarchy>`;
  const tree = projectHierarchy(xml, { packageName: pkg });
  assert.equal(tree.nodes.length, 1);
  assert.equal(projectHierarchy(xml).nodes.length, 0);
  const surface = surfaceFromNativeHierarchy(tree, { topPanel: 'escMenu', panelsOpen: true });
  assert.equal(surface.controls.length, 1);
  assert.equal(surface.controls[0].enabled, true);
  assert.equal(surface.controls[0].clickable, true);
  assert.deepEqual(surface.controls[0].tap, { x: 200, y: 230 });
});

test('origin log parser takes latest current-process origin and rejects other environments/missing logs', () => {
  assert.deepEqual(parseSceneTestOriginLog(originLog), {
    ok: true, origin: 'https://rn-test.zaohua.top', expectedOrigin: 'https://rn-test.zaohua.top', attempts: 2, reason: null,
  });
  assert.equal(parseSceneTestOriginLog('startRealmClient attempt=1 origin=https://rn-dev.zaohua.top').ok, false);
  assert.equal(parseSceneTestOriginLog('no startup line').reason, 'origin-log-missing');
  assert.equal(parseSceneTestOriginLog('startRealmClient attempt=1 origin=https://rn-test.zaohua.top/path').ok, false);
});

test('hybrid journal parser returns latest journal event only', () => {
  const raw = [
    '12-19 19:39:12.289 I/RedNameHybrid(15317): {"event":"journal","phase":"returning","owner":null,"revision":66,"ready":false}',
    '12-19 19:50:13.293 I/RedNameHybrid(15317): {"event":"journal","phase":"shell","owner":"shell","revision":67,"ready":false}',
    '12-19 19:52:36.314 I/RedNameHybrid(15317): {"event":"journal","phase":"scene","owner":"scene","revision":70,"ready":false}',
    'malformed {"event":"journal"',
  ].join('\n');
  const parsed = parseHybridJournalPhase(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.phase, 'scene');
  assert.equal(parsed.owner, 'scene');
  assert.equal(parsed.revision, 70);
  assert.equal(parseHybridJournalPhase('nothing').ok, false);
});

test('environment binding requires live QA host/status plus current-PID test-origin log', () => {
  const ok = evaluateUnityEnvironmentBinding({ status: status(), host: host(), logText: originLog, expectedAccountTag: accountTag });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.reasons, []);
  assert.equal(ok.binding.environment.origin, 'https://rn-test.zaohua.top');
  assert.equal(ok.binding.connectionId, 'wire:4:init:3');
  assert.deepEqual(ok.binding.viewport, { width: 2160, height: 1000, dpr: 2 });
  assert.equal(ok.binding.loadingHidden, true);

  const noViewport = status();
  noViewport.host.viewport = null;
  const nv = evaluateUnityEnvironmentBinding({ status: noViewport, host: host(), logText: originLog, expectedAccountTag: accountTag });
  assert.equal(nv.ok, false);
  assert.equal(nv.reasons.includes('viewport-unverified'), true);

  const wrongOrigin = evaluateUnityEnvironmentBinding({
    status: status(), host: host(), logText: 'startRealmClient attempt=1 origin=https://rn-dev.zaohua.top', expectedAccountTag: accountTag,
  });
  assert.equal(wrongOrigin.ok, false);
  assert.equal(wrongOrigin.reasons.includes('test-origin-origin-mismatch'), true);

  const returning = evaluateUnityEnvironmentBinding({
    status: status(), host: { ok: true, journalPhase: 'returning', journalOwner: null }, logText: originLog, expectedAccountTag: accountTag,
  });
  assert.equal(returning.ok, false);
  assert.equal(returning.reasons.includes('hybrid-journal-not-scene'), true);

  const mismatch = evaluateUnityEnvironmentBinding({
    status: status(), host: host(), logText: originLog, expectedAccountTag: 'sha256:someone-else',
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reasons.includes('account-tag-mismatch'), true);
  assert.equal(mismatch.evidence.accountTagMatches, false);

  const notReady = status();
  notReady.connection.routeReady = false;
  notReady.host.loadingHidden = false;
  notReady.connection.remote = false;
  const r = evaluateUnityEnvironmentBinding({ status: notReady, host: host(), logText: originLog, expectedAccountTag: accountTag });
  assert.equal(r.ok, false);
  assert.equal(r.reasons.includes('remote-connection-unverified'), true);
  assert.equal(r.reasons.includes('scene-connection-not-ready'), true);
  assert.equal(r.reasons.includes('loading-not-settled'), true);
});

test('accessibility cross-check only verifies one enabled clickable node near the resolved tap', () => {
  const make = (nodes) => ({ nodes });
  const node = (x, { enabled = true, clickable = true, values = ['退出'] } = {}) => ({
    box: { x, y: 100, w: 120, h: 44 }, values, enabled, clickable,
  });
  assert.equal(evaluateA11yCrossCheck(make([]), { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'not-exposed');
  assert.equal(evaluateA11yCrossCheck(make([node(100)]), { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'verified');
  assert.equal(evaluateA11yCrossCheck(make([node(100, { enabled: false })]), { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'disabled');
  assert.equal(evaluateA11yCrossCheck(make([node(100), node(300)]), { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'ambiguous');
  assert.equal(evaluateA11yCrossCheck(make([node(200)]), { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'moved');
  assert.equal(evaluateA11yCrossCheck(null, { labels: ['退出'], expectedTap: { x: 160, y: 122 } }).status, 'unavailable');
});

test('device gate fails closed on forward-list failure and any extra/unauthorized/offline device row', () => {
  assert.equal(evaluateSingleAuthorizedDevice('List of devices attached\nserial-1\tdevice\n', 'serial-1').ok, true);
  const unauthorized = evaluateSingleAuthorizedDevice('List of devices attached\nserial-1\tunauthorized\n', 'serial-1');
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.reason, 'device-state-unauthorized');
  const offline = evaluateSingleAuthorizedDevice('List of devices attached\nserial-1\toffline\n', 'serial-1');
  assert.equal(offline.ok, false);
  assert.equal(offline.reason, 'device-state-offline');
  const extra = evaluateSingleAuthorizedDevice('List of devices attached\nserial-1\tdevice\nserial-2\tdevice\n', 'serial-1');
  assert.equal(extra.ok, false);
  assert.equal(extra.reason, 'device-count-not-one');
  assert.equal(extra.count, 2);
  assert.equal(evaluateSingleAuthorizedDevice('List of devices attached\nother\tdevice\n', 'serial-1').reason, 'device-ownership');
  assert.equal(evaluateSingleAuthorizedDevice('', 'serial-1').reason, 'device-none');
  const failedForward = evaluateForwardTable({ ok: false, reason: 'forward-list-failed' });
  assert.equal(failedForward.ok, false);
  assert.equal(failedForward.reason, 'forward-list-failed');
  assert.deepEqual(evaluateForwardTable({ ok: true, raw: '' }).rows, []);
  assert.deepEqual(evaluateForwardTable({ ok: true, raw: 'serial tcp:1 tcp:2\n' }).rows, ['serial tcp:1 tcp:2']);
});

test('display mapping requires live wm/window/rotation/viewport agreement', () => {
  const wm = 'Physical size: 1080x2376\n';
  const win = 'Display: mDisplayId=0\n  init=1080x2376 480dpi cur=1080x2376 app=1080x2376\n';
  const qaViewport = { cssW: 1188, cssH: 540, dpr: 2 }; // 2376x1080 landscape
  const ok = evaluateDisplayMapping({
    wmSizeText: wm, windowDisplaysText: win, inputText: 'SurfaceOrientation: 1\n', qaViewport,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.rotation, 1);
  assert.deepEqual(ok.display, { width: 2376, height: 1080 });
  assert.deepEqual(ok.viewport, { width: 2376, height: 1080, dpr: 2 });

  const inferred = evaluateDisplayMapping({
    wmSizeText: wm,
    windowDisplaysText: 'init=1080x2376 480dpi cur=2376x1080 app=2376x1080 rng=1080x1080-2376x2376',
    inputText: '', qaViewport,
  });
  assert.equal(inferred.ok, true);
  assert.equal(inferred.rotationSource, 'current-window-size');
  assert.deepEqual(inferred.display, { width: 2376, height: 1080 });

  assert.equal(evaluateDisplayMapping({ wmSizeText: wm, windowDisplaysText: win, inputText: '', qaViewport }).reason, 'viewport-display-mismatch');
  assert.equal(evaluateDisplayMapping({ wmSizeText: wm, windowDisplaysText: win, inputText: 'SurfaceOrientation: 0', qaViewport }).reason, 'viewport-display-mismatch');
  assert.equal(evaluateDisplayMapping({ wmSizeText: wm, windowDisplaysText: win, inputText: 'SurfaceOrientation: 1', qaViewport: null }).reason, 'viewport-unverified');
  assert.equal(evaluateDisplayMapping({ wmSizeText: wm, windowDisplaysText: 'nothing', inputText: 'SurfaceOrientation: 1', qaViewport }).reason, 'window-display-facts-missing');
  assert.equal(evaluateDisplayMapping({ wmSizeText: 'nothing', windowDisplaysText: win, inputText: 'SurfaceOrientation: 1', qaViewport }).reason, 'wm-size-missing');
  const override = parseWmSize('Physical size: 1080x2376\nOverride size: 720x1600\n');
  assert.equal(override.ok, true);
  assert.deepEqual(override.effective, { width: 720, height: 1600 });
  assert.equal(evaluateDisplayMapping({
    wmSizeText: 'Physical size: 1080x2376\nOverride size: 720x1600', windowDisplaysText: 'cur=720x1600 app=720x1600',
    inputText: 'SurfaceOrientation: 0', qaViewport: { cssW: 720, cssH: 1600, dpr: 1 },
  }).ok, true);
});

test('journal matcher binds session/transition and requires advanced revision + shell ack', () => {
  const raw = [
    '12-19 19:39:12.289 I/RedNameHybrid(1): {"event":"journal","sessionId":"s1","transitionId":"t-old","phase":"returning","owner":null,"revision":66,"ready":false}',
    '12-19 20:01:00.000 I/RedNameHybrid(1): {"event":"journal","sessionId":"s1","transitionId":"t-1","phase":"scene","owner":"scene","revision":71,"ready":true}',
    '12-19 20:01:01.000 I/RedNameHybrid(1): {"event":"journal","sessionId":"s1","transitionId":"t-1","phase":"exiting","owner":"scene","revision":72,"ready":false}',
    '12-19 20:01:02.000 I/RedNameHybrid(1): {"event":"journal","sessionId":"s1","transitionId":"t-2","phase":"shell","owner":"shell","revision":75,"ready":false}',
  ].join('\n');
  const parsed = parseHybridJournalEvents(raw);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.events.length, 4);
  const baseline = parsed.events[1];
  assert.equal(isExitJournalBaseline(baseline), true);
  assert.equal(isExitJournalBaseline(parsed.events[0]), false);
  assert.equal(matchesExitJournal({ ...baseline, phase: 'shell', owner: 'shell', revision: 74 }, baseline), true);
  assert.equal(matchesExitJournal(parsed.events[3], baseline), false); // different transition
  assert.equal(matchesExitJournal({ ...baseline, phase: 'shell', owner: 'shell', revision: 71 }, baseline), false); // stale revision
  assert.equal(matchesExitJournal({ ...baseline, phase: 'returning', owner: null, revision: 73 }, baseline), false);
  assert.equal(matchesExitJournal({ ...baseline, sessionId: 's2', phase: 'shell', owner: 'shell', revision: 74 }, baseline), false);
  assert.equal(isReturningLobbyJournal({ ...baseline, phase: 'returning', owner: null, revision: 74 }, baseline), true);
  assert.equal(isReturningLobbyJournal({ ...baseline, phase: 'returning', owner: null, revision: 71 }, baseline), false);
  assert.equal(isReturningLobbyJournal({ ...baseline, phase: 'returning', owner: null, revision: 74, transitionId: 't-x' }, baseline), false);
  assert.equal(isReturningLobbyJournal({ ...baseline, phase: 'shell', owner: 'shell', revision: 74 }, baseline), false);
});

test('terminal status never reports observed when cleanup failed', () => {
  assert.equal(decideUiLeaveTerminal({ ok: true, status: 'left-save-unverified', cleanup: 'passed', attemptedUi: true }).status, 'observed');
  assert.equal(decideUiLeaveTerminal({ ok: true, status: 'not-seated', cleanup: 'passed', attemptedUi: false }).status, 'observed');
  const cleanupFailed = decideUiLeaveTerminal({ ok: true, status: 'left-save-unverified', cleanup: 'failed', attemptedUi: true });
  assert.deepEqual(cleanupFailed, { status: 'failed', reason: 'cleanup-failed' });
  assert.equal(decideUiLeaveTerminal({ ok: true, status: 'left-save-unverified', cleanup: 'not-required', attemptedUi: true }).status, 'failed');
  assert.equal(decideUiLeaveTerminal({ ok: false, status: 'env-block', cleanup: 'passed', attemptedUi: false }).status, 'env-block');
});

const sceneTarget = (extra = {}) => ({
  id: 'target-1', type: 'page', title: 'RED NAME',
  url: 'https://rn-ui.local/index.html?mobile=1&hybrid=scene',
  webSocketDebuggerUrl: 'ws://localhost:9222/devtools/page/target-1',
  ...extra,
});

test('CDP target selection binds exactly one page target and fails on ambiguity/change/origin/version', () => {
  assert.equal(evaluateCdpVersion({ 'Android-Package': 'pkg.test' }, 'pkg.test').ok, true);
  assert.equal(evaluateCdpVersion({ 'Android-Package': 'other.pkg' }, 'pkg.test').reason, 'cdp-package-mismatch');
  assert.equal(evaluateCdpVersion(null, 'pkg.test').reason, 'cdp-version-unavailable');

  const ok = selectSceneCdpTarget([sceneTarget()]);
  assert.equal(ok.ok, true);
  assert.equal(ok.target.id, 'target-1');
  assert.equal(ok.target.origin, 'https://rn-ui.local');
  assert.equal(selectSceneCdpTarget([sceneTarget()], { expectedTarget: { id: 'target-1', url: sceneTarget().url, origin: 'https://rn-ui.local' } }).ok, true);
  assert.equal(selectSceneCdpTarget([sceneTarget(), sceneTarget({ id: 'target-2' })]).reason, 'cdp-target-ambiguous');
  assert.equal(selectSceneCdpTarget([]).reason, 'cdp-target-missing');
  assert.equal(selectSceneCdpTarget(null).reason, 'cdp-target-list-unavailable');
  assert.equal(selectSceneCdpTarget([sceneTarget(), { id: 'worker', type: 'service_worker', url: 'https://rn-ui.local/sw.js', webSocketDebuggerUrl: 'ws://x/y' }]).target.id, 'target-1');
  assert.equal(selectSceneCdpTarget([sceneTarget({ webSocketDebuggerUrl: '' })]).reason, 'cdp-target-missing');
  assert.equal(selectSceneCdpTarget([sceneTarget({ url: 'https://evil.example/index.html' })]).reason, 'cdp-target-origin-mismatch');
  assert.equal(selectSceneCdpTarget([sceneTarget()], { expectedTarget: { id: 'target-old', url: sceneTarget().url } }).reason, 'cdp-target-changed');
  assert.equal(selectSceneCdpTarget([sceneTarget()], { expectedTarget: { id: 'target-1', url: 'https://rn-ui.local/other.html' } }).reason, 'cdp-target-changed');
});

test('CDP viewport must agree with the verified display viewport', () => {
  const expected = { width: 2376, height: 1080, dpr: 3 };
  assert.deepEqual(evaluateCdpViewport({ cssW: 792, cssH: 360, dpr: 3 }, expected), {
    ok: true, reason: null, viewport: { width: 2376, height: 1080, dpr: 3 }, cssW: 792, cssH: 360,
  });
  assert.equal(evaluateCdpViewport({ cssW: 792, cssH: 360, dpr: 3 }, { width: 1080, height: 2376, dpr: 3 }).reason, 'coordinate-mapping-mismatch');
  assert.equal(evaluateCdpViewport({ cssW: 792, cssH: 360, dpr: 2 }, expected).reason, 'coordinate-mapping-mismatch');
  assert.equal(evaluateCdpViewport({ cssW: 0, cssH: 360, dpr: 3 }, expected).reason, 'viewport-unverified');
  assert.equal(evaluateCdpViewport({ cssW: 792, cssH: 360, dpr: 3 }, null).reason, 'viewport-unverified');
});

const cdpObs = (extra = {}) => ({
  ok: true,
  url: 'https://rn-ui.local/index.html?mobile=1&hybrid=scene',
  origin: 'https://rn-ui.local',
  viewport: { cssW: 1000, cssH: 500, dpr: 2 },
  escMenu: { count: 1, visibleCount: 1, visible: true, controls: [
    { text: '退出', ariaLabel: 'Exit', dataEsc: 'exit', dataNavId: 'exit', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 50, y: 50, w: 120, h: 44 } },
    { text: '设置', ariaLabel: 'Settings', dataEsc: null, dataNavId: 'settings', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 300, y: 50, w: 120, h: 44 } },
  ] },
  confirmDialog: { count: 0, visibleCount: 0, visible: false, dangerAttr: false, variant: null, role: null, controls: [], okPresent: false, cancelPresent: false },
  ...extra,
});

const qaMenuUi = (extra = {}) => ({
  ok: true, panelsOpen: true, topPanel: 'escMenu',
  controls: [
    { index: 0, text: '退出', rect: { x: 50, y: 50, w: 120, h: 44, cx: 110, cy: 72, devCx: 220, devCy: 144 } },
    { index: 1, text: '设置', rect: { x: 300, y: 50, w: 120, h: 44, cx: 360, cy: 72, devCx: 720, devCy: 144 } },
  ],
  ...extra,
});

test('CDP observation normalization converts CSS pixels to device coordinates and preserves live semantics', () => {
  const normalized = normalizeCdpObservation(cdpObs(), { expectedViewport: { width: 2000, height: 1000, dpr: 2 } });
  assert.equal(normalized.ok, true);
  const exit = normalized.panels.escMenu.controls[0];
  assert.deepEqual(exit.box, { x: 100, y: 100, w: 240, h: 88 });
  assert.deepEqual(exit.tap, { x: 220, y: 144 });
  assert.equal(exit.enabled, true);
  assert.equal(exit.dataEsc, 'exit');
  assert.equal(exit.navId, 'exit');

  const confirmObs = cdpObs({
    escMenu: { count: 0, visibleCount: 0, visible: false, controls: [] },
    confirmDialog: {
      count: 1, visibleCount: 1, visible: true, dangerAttr: true, variant: 'destructive', role: 'alertdialog',
      okPresent: true, cancelPresent: true,
      controls: [
        { text: '退出到主菜单', ariaLabel: '', dataConfirm: 'ok', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 50, y: 200, w: 160, h: 44 } },
        { text: '取消', ariaLabel: '', dataConfirm: 'cancel', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 230, y: 200, w: 120, h: 44 } },
      ],
    },
  });
  const cf = normalizeCdpObservation(confirmObs, { expectedViewport: { width: 2000, height: 1000, dpr: 2 } });
  assert.equal(cf.ok, true);
  assert.equal(cf.panels.confirmDialog.danger, true);
  assert.equal(cf.panels.confirmDialog.cancelPresent, true);
  assert.equal(cf.panels.confirmDialog.role, 'alertdialog');
  assert.equal(cf.panels.confirmDialog.controls[0].tap.x, 260);
  assert.equal(cf.panels.confirmDialog.controls[1].dataConfirm, 'cancel');

  const disabled = cdpObs({
    escMenu: { count: 1, visibleCount: 1, visible: true, controls: [
      { text: '退出', dataEsc: 'exit', disabled: true, ariaDisabled: false, clickable: false, boxCss: { x: 50, y: 50, w: 120, h: 44 } },
    ] },
  });
  const d = normalizeCdpObservation(disabled, { expectedViewport: { width: 2000, height: 1000, dpr: 2 } });
  assert.equal(d.panels.escMenu.controls[0].enabled, false);
  assert.equal(d.panels.escMenu.controls[0].disabled, true);
  assert.equal(d.panels.escMenu.controls[0].clickable, false);
  assert.equal(normalizeCdpObservation({ ok: true, viewport: { cssW: 1, cssH: 1, dpr: 1 } }, { expectedViewport: { width: 2000, height: 1000, dpr: 2 } }).reason, 'coordinate-mapping-mismatch');
  assert.equal(normalizeCdpObservation(null, { expectedViewport: { width: 2000, height: 1000, dpr: 2 } }).reason, 'cdp-observation-unavailable');
});

test('interface controls are cross-checked against live DOM geometry and missing/ambiguous DOM controls stop', () => {
  const qa = surfaceFromQaUi(qaMenuUi()).controls;
  const cdp = normalizeCdpObservation(cdpObs(), { expectedViewport: { width: 2000, height: 1000, dpr: 2 } }).panels.escMenu.controls;
  assert.equal(crossCheckInterfaceControls({ qaControls: qa, cdpControls: cdp, dpr: 2, labels: ['退出', 'Exit'] }).ok, true);
  assert.equal(crossCheckInterfaceControls({
    qaControls: qa, cdpControls: cdp.slice(1), dpr: 2, labels: ['退出', 'Exit'],
  }).reason, 'ui-cdp-control-missing');
  assert.equal(crossCheckInterfaceControls({
    qaControls: qa, cdpControls: [...cdp, cdp[0]], dpr: 2, labels: ['退出', 'Exit'],
  }).reason, 'ui-cdp-control-ambiguous');
  const moved = qa.map(c => c.text === '退出' ? { ...c, tap: { x: 300, y: 144 } } : c);
  assert.equal(crossCheckInterfaceControls({ qaControls: moved, cdpControls: cdp, dpr: 2, labels: ['退出', 'Exit'] }).reason, 'ui-coordinate-mismatch');
  const duplicateQa = [...qa, qa[0]];
  assert.equal(crossCheckInterfaceControls({ qaControls: duplicateQa, cdpControls: cdp, dpr: 2, labels: ['退出', 'Exit'] }).reason, 'ui-cdp-control-ambiguous');
  const shiftedBox = qa.map(c => c.text === '退出' ? { ...c, box: { ...c.box, x: c.box.x + 40 } } : c);
  assert.equal(crossCheckInterfaceControls({ qaControls: shiftedBox, cdpControls: cdp, dpr: 2, labels: ['退出', 'Exit'] }).reason, 'ui-coordinate-mismatch');
  assert.equal(crossCheckInterfaceControls({ qaControls: qa, cdpControls: cdp, dpr: 2, labels: ['无此按钮'] }).skipped, 0);
});

test('combineUiEvidence is interface-first, uses CDP only for live/enabled/coordinates, and fails closed on mismatch/ambiguity', () => {
  const expected = { width: 2000, height: 1000, dpr: 2 };
  const ok = combineUiEvidence({
    qaUi: qaMenuUi(), qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: cdpObs(),
    kind: 'exitMenu', labels: { exitMenu: ['退出', 'Exit'], confirm: ['退出到主菜单'], cancel: ['取消'] },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.source, 'qa-ui+cdp');
  assert.equal(ok.panelsOpen, true);
  assert.equal(ok.topPanel, 'escMenu');
  assert.equal(ok.controls[0].dataEsc, 'exit');
  assert.equal(ok.controls[0].enabled, true);
  assert.equal(ok.controls[0].geometrySource, 'qa-ui');
  assert.deepEqual(ok.controls[0].tap, { x: 220, y: 144 });
  assert.equal(ok.evidence.interfaceUsed, true);
  assert.ok(ok.evidence.domUsedFor.includes('enabled'));
  assert.ok(ok.evidence.domUsedFor.includes('confirm-semantics'));

  const mismatch = combineUiEvidence({
    qaUi: { ...qaMenuUi(), controls: [{ index: 0, text: '退出', rect: { x: 50, y: 50, w: 120, h: 44, cx: 110, cy: 72, devCx: 400, devCy: 144 } }] },
    qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: cdpObs(),
    kind: 'exitMenu', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, 'ui-coordinate-mismatch');

  const wrongViewport = combineUiEvidence({
    qaUi: qaMenuUi(), qaStatusViewport: { cssW: 1080, cssH: 520, dpr: 2 }, cdpObservation: cdpObs(),
    kind: 'exitMenu', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(wrongViewport.ok, false);
  assert.equal(wrongViewport.reason, 'coordinate-mapping-mismatch');

  const ambiguousRoot = combineUiEvidence({
    qaUi: qaMenuUi(), qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 },
    cdpObservation: cdpObs({ escMenu: { count: 2, visibleCount: 2, visible: false, controls: [] } }),
    kind: 'exitMenu', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(ambiguousRoot.reason, 'ui-cdp-root-ambiguous');

  const panelConflict = combineUiEvidence({
    qaUi: { ok: true, panelsOpen: false, topPanel: null, controls: [] },
    qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: cdpObs(),
    kind: null, labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(panelConflict.reason, 'ui-panel-state-mismatch');

  const qaDownAction = combineUiEvidence({
    qaUi: { ok: false, reason: 'ui-api-read-failed' },
    qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: cdpObs(),
    kind: 'exitMenu', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(qaDownAction.ok, true);
  assert.equal(qaDownAction.source, 'scene-cdp');
  assert.equal(qaDownAction.evidence.interfaceUsed, false);
  assert.equal(qaDownAction.controls[0].enabled, true);
  assert.deepEqual(qaDownAction.viewport, expected);

  const qaDownPrecheck = combineUiEvidence({
    qaUi: { ok: false, reason: 'ui-api-read-failed' },
    qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: cdpObs(),
    kind: 'precheck', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(qaDownPrecheck.ok, false);
  assert.equal(qaDownPrecheck.reason, 'ui-qa-ui-unavailable');

  const noCdp = combineUiEvidence({
    qaUi: qaMenuUi(), qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: null, cdpError: 'cdp-dns',
    kind: 'exitMenu', labels: { exitMenu: ['退出'], confirm: [], cancel: [] },
  });
  assert.equal(noCdp.ok, false);
  assert.equal(noCdp.reason, 'ui-live-dom-unavailable');
});

test('combineUiEvidence confirm dialog requires live danger/cancel semantics and allows CDP fallback only when interface cannot expose it', () => {
  const confirmObs = cdpObs({
    escMenu: { count: 0, visibleCount: 0, visible: false, controls: [] },
    confirmDialog: {
      count: 1, visibleCount: 1, visible: true, dangerAttr: true, variant: 'exit', role: 'alertdialog',
      okPresent: true, cancelPresent: true,
      controls: [
        { text: '退出到主菜单', ariaLabel: '', dataConfirm: 'ok', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 50, y: 200, w: 160, h: 44 } },
        { text: '取消', ariaLabel: '', dataConfirm: 'cancel', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 230, y: 200, w: 120, h: 44 } },
      ],
    },
  });
  const qaConfirm = {
    ok: true, panelsOpen: true, topPanel: 'confirmDialog',
    controls: [
      { index: 0, text: '退出到主菜单', rect: { x: 50, y: 200, w: 160, h: 44, cx: 130, cy: 222, devCx: 260, devCy: 444 } },
      { index: 1, text: '取消', rect: { x: 230, y: 200, w: 120, h: 44, cx: 290, cy: 222, devCx: 580, devCy: 444 } },
    ],
  };
  const labels = { exitMenu: ['退出'], confirm: ['退出到主菜单'], cancel: ['取消'] };
  const ok = combineUiEvidence({
    qaUi: qaConfirm, qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: confirmObs,
    kind: 'confirm', labels,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.topPanel, 'confirmDialog');
  assert.equal(ok.danger, true);
  assert.equal(ok.cancelPresent, true);

  const truncatedQa = { ...qaConfirm, controls: [qaConfirm.controls[0]] };
  const truncated = combineUiEvidence({
    qaUi: truncatedQa, qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 }, cdpObservation: confirmObs,
    kind: 'confirm', labels,
  });
  assert.equal(truncated.ok, true);
  assert.equal(truncated.cancelPresent, true);
  assert.ok(truncated.evidence.domUsedFor.includes('controls-fallback'));
  const truncatedCancel = truncated.controls.find(c => c.text === '取消');
  assert.equal(truncatedCancel.geometrySource, 'scene-cdp');
  assert.equal(truncated.controls.find(c => c.text === '退出到主菜单').geometrySource, 'qa-ui');

  const notDanger = combineUiEvidence({
    qaUi: truncatedQa, qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 },
    cdpObservation: cdpObs({
      escMenu: { count: 0, visibleCount: 0, visible: false, controls: [] },
      confirmDialog: {
        count: 1, visibleCount: 1, visible: true, dangerAttr: false, variant: 'normal', role: 'dialog',
        okPresent: true, cancelPresent: false,
        controls: [{ text: '退出到主菜单', dataConfirm: 'ok', disabled: false, ariaDisabled: false, clickable: true, boxCss: { x: 50, y: 200, w: 160, h: 44 } }],
      },
    }),
    kind: 'confirm', labels,
  });
  assert.equal(notDanger.ok, true);
  assert.equal(notDanger.danger, false);
  assert.equal(notDanger.cancelPresent, false);

  const panelMismatch = combineUiEvidence({
    qaUi: qaConfirm, qaStatusViewport: { cssW: 1000, cssH: 500, dpr: 2 },
    cdpObservation: cdpObs({ escMenu: { count: 0, visibleCount: 0, visible: false, controls: [] } }),
    kind: 'confirm', labels,
  });
  assert.equal(panelMismatch.ok, false);
  assert.equal(panelMismatch.reason, 'ui-cdp-panel-mismatch');
});
