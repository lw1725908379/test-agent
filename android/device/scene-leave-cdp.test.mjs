/**
 * Offline tests for owned ADB forward lifecycle, QA client and scene WebView
 * CDP session. No device, network or real ADB is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QA_REMOTE_FORWARD, parseForwardList, forwardDiff, evaluateForwardResolution,
  openOwnedForward, sceneDevtoolsSocket, rewriteWebSocketUrl,
  createQaClient, createSceneCdpSession, SCENE_OVERLAY_SAFE_DISMISS_PANELS,
} from './scene-leave-cdp.mjs';

const policy = { qa: { forward: { createMs: 50, removeMs: 50, listMs: 50 } } };
const fmtRows = rows => rows.map(row => `serial-1 ${row.local} ${row.remote}`).join('\n');

function normalRunner({ initial = [], createPort = '41001', remote = QA_REMOTE_FORWARD, removeWorks = true, listAfterRemove = null } = {}) {
  let rows = initial.map(row => ({ ...row }));
  const calls = [];
  const runner = async (_adb, _serial, args) => {
    calls.push([...args]);
    if (args[0] === 'forward' && args[1] === '--list') return fmtRows(rows);
    if (args[0] === 'forward' && args[1] === 'tcp:0') {
      rows.push({ local: `tcp:${createPort}`, remote: args[2] });
      return createPort;
    }
    if (args[0] === 'forward' && args[1] === '--remove') {
      if (!removeWorks) throw new Error('forward remove failed');
      rows = rows.filter(row => row.local !== args[2]);
      return '';
    }
    throw new Error(`unexpected adb args: ${args.join(' ')}`);
  };
  /** @param {Array|null} override optional post-remove forward table override */
  const setAfterRemove = override => { listAfterRemove = override; };
  return { runner, calls, rows: () => rows, setAfterRemove };
}

test('forward parsing/diff and ownership resolution fail closed on baseline/indeterminate/preexisting cases', () => {
  const rows = parseForwardList([
    'serial-1 tcp:41001 tcp:18790',
    'serial-1 tcp:41002 localabstract:webview_devtools_remote_123',
    'malformed line',
  ].join('\n'));
  assert.deepEqual(rows, [
    { local: 'tcp:41001', remote: 'tcp:18790' },
    { local: 'tcp:41002', remote: 'localabstract:webview_devtools_remote_123' },
  ]);
  assert.deepEqual(forwardDiff(
    [{ local: 'tcp:1', remote: 'tcp:18790' }, { local: 'tcp:2', remote: 'tcp:18790' }],
    [{ local: 'tcp:1', remote: 'tcp:18790' }], 'tcp:18790',
  ), [{ local: 'tcp:2', remote: 'tcp:18790' }]);

  assert.equal(evaluateForwardResolution({ baselineOk: false }).reason, 'forward-baseline-unavailable');
  assert.deepEqual(evaluateForwardResolution({
    baselineOk: true, baseline: [], returnedPort: '41001', remote: QA_REMOTE_FORWARD,
  }), { ok: true, reason: null, ownedPort: '41001', ownership: 'returned-port', cleanup: 'pending', diff: [] });
  const preexisting = evaluateForwardResolution({
    baselineOk: true, baseline: [{ local: 'tcp:41001', remote: QA_REMOTE_FORWARD }],
    returnedPort: '41001', remote: QA_REMOTE_FORWARD,
  });
  assert.equal(preexisting.ok, false);
  assert.equal(preexisting.reason, 'forward-port-preexisting');
  assert.equal(preexisting.ownedPort, null);
  const afterFail = evaluateForwardResolution({
    baselineOk: true, baseline: [], createFailed: true, afterOk: false, remote: QA_REMOTE_FORWARD,
  });
  assert.equal(afterFail.reason, 'forward-ownership-unverified');
  assert.equal(afterFail.diff, null);
});

test('owned forward create/close removes only the returned port and verifies by listing again', async () => {
  const env = normalRunner();
  const forward = await openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy, adbRunner: env.runner,
  });
  assert.equal(forward.port, '41001');
  assert.equal(forward.base, 'http://127.0.0.1:41001');
  assert.equal(forward.evidence.ownership, 'returned-port');
  const result = await forward.close();
  assert.equal(result.ok, true);
  assert.equal(result.removeAttempted, true);
  assert.equal(result.removeOk, true);
  assert.equal(result.listOk, true);
  assert.equal(result.stillPresent, false);
  assert.deepEqual(env.calls.filter(args => args[1] === '--remove'), [['forward', '--remove', 'tcp:41001']]);
  assert.equal(env.rows().length, 0);
});

test('create timeout with no returned port records baseline diff evidence and never deletes unknown forward', async () => {
  const calls = [];
  const events = [];
  let listCount = 0;
  const runner = async (_adb, _serial, args) => {
    calls.push([...args]);
    if (args[0] === 'forward' && args[1] === '--list') {
      listCount += 1;
      return listCount === 1 ? '' : 'serial-1 tcp:41002 tcp:18790';
    }
    if (args[0] === 'forward' && args[1] === 'tcp:0') throw new Error('ETIMEDOUT');
    throw new Error(`unexpected adb args: ${args.join(' ')}`);
  };
  await assert.rejects(openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: runner, onEvidence: evidence => events.push(evidence),
  }), error => {
    assert.match(error.message, /indeterminate/);
    assert.equal(error.forwardEvidence.ownership, 'unverified');
    assert.equal(error.forwardEvidence.cleanup, 'not-deleted-unverified');
    assert.deepEqual(error.forwardEvidence.diff, [{ local: 'tcp:41002', remote: 'tcp:18790' }]);
    return true;
  });
  assert.equal(calls.some(args => args.includes('--remove')), false);
  assert.equal(calls.filter(args => args[0] === 'forward' && args[1] === '--list').length, 2);
  assert.equal(events.at(-1).cleanup, 'not-deleted-unverified');
  assert.deepEqual(events.at(-1).diff, [{ local: 'tcp:41002', remote: 'tcp:18790' }]);
});

test('forward query failures and preexisting returned ports fail closed without deletion', async () => {
  // Baseline list failure -> no create call.
  const baselineCalls = [];
  await assert.rejects(openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: async (_a, _s, args) => { baselineCalls.push([...args]); throw new Error('list failed'); },
  }), /baseline unavailable/);
  assert.deepEqual(baselineCalls, [['forward', '--list']]);

  // After-create list failure -> ownership unverified, no delete.
  const afterCalls = [];
  let listCount = 0;
  await assert.rejects(openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: async (_a, _s, args) => {
      afterCalls.push([...args]);
      if (args[0] === 'forward' && args[1] === '--list') {
        listCount += 1;
        if (listCount === 1) return '';
        throw new Error('reconcile list failed');
      }
      if (args[0] === 'forward' && args[1] === 'tcp:0') throw new Error('create failed');
      throw new Error('unexpected');
    },
  }), error => {
    assert.match(error.message, /ownership unverified/);
    assert.equal(error.forwardEvidence.cleanup, 'not-deleted-unverified');
    assert.equal(error.forwardEvidence.diff, null);
    return true;
  });
  assert.equal(afterCalls.some(args => args.includes('--remove')), false);

  // Returned port already in baseline -> preexisting, never removed.
  const preCalls = [];
  await assert.rejects(openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: async (_a, _s, args) => {
      preCalls.push([...args]);
      if (args[0] === 'forward' && args[1] === '--list') return 'serial-1 tcp:42001 tcp:18790';
      if (args[0] === 'forward' && args[1] === 'tcp:0') return '42001';
      throw new Error('unexpected');
    },
  }), /preexisting/);
  assert.equal(preCalls.some(args => args.includes('--remove')), false);
});

test('forward cleanup failures (remove error, port still listed, list error) fail closed', async () => {
  // Remove command fails.
  const env1 = normalRunner({ removeWorks: false });
  const f1 = await openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy, adbRunner: env1.runner,
  });
  const r1 = await f1.close();
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, 'forward-remove-failed');
  assert.equal(r1.stillPresent, true);
  assert.equal(f1.evidence.cleanup, 'failed');

  // Remove succeeds but the port is still listed.
  const env2 = normalRunner();
  const f2 = await openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: async (adb, serial, args, opts) => {
      if (args[0] === 'forward' && args[1] === '--remove') return '';
      return env2.runner(adb, serial, args, opts);
    },
  });
  const r2 = await f2.close();
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'forward-still-present');
  assert.equal(r2.removeOk, true);
  assert.equal(r2.listOk, true);

  // Remove succeeds but verification list query fails.
  let listCount = 0;
  const f3 = await openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy,
    adbRunner: async (_a, _s, args) => {
      if (args[0] === 'forward' && args[1] === '--list') {
        listCount += 1;
        if (listCount === 1) return '';
        throw new Error('list failed');
      }
      if (args[0] === 'forward' && args[1] === 'tcp:0') return '41003';
      if (args[0] === 'forward' && args[1] === '--remove') return '';
      throw new Error('unexpected');
    },
  });
  const r3 = await f3.close();
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, 'forward-cleanup-list-unavailable');
  assert.equal(r3.listOk, false);
});

test('unknown preexisting forwards are never deleted; close only removes the owned local port', async () => {
  const env = normalRunner({
    initial: [{ local: 'tcp:30000', remote: 'tcp:9999' }],
    createPort: '43001',
  });
  const forward = await openOwnedForward({
    adb: 'adb', serial: 'serial-1', remote: QA_REMOTE_FORWARD, name: 'qa', policy, adbRunner: env.runner,
  });
  assert.equal(forward.port, '43001');
  const result = await forward.close();
  assert.equal(result.ok, true);
  assert.deepEqual(env.calls.filter(args => args[1] === '--remove'), [['forward', '--remove', 'tcp:43001']]);
  assert.deepEqual(env.rows(), [{ local: 'tcp:30000', remote: 'tcp:9999' }]);
});

test('scene devtools socket binds the Unity PID and websocket URLs are rewritten to the owned local host', () => {
  assert.equal(sceneDevtoolsSocket('31303'), 'webview_devtools_remote_31303');
  assert.throws(() => sceneDevtoolsSocket(''), /unity-pid-invalid/);
  assert.throws(() => sceneDevtoolsSocket('../123'), /unity-pid-invalid/);
  assert.equal(
    rewriteWebSocketUrl('ws://localhost:9222/devtools/page/ABC', 'http://127.0.0.1:40000'),
    'ws://127.0.0.1:40000/devtools/page/ABC',
  );
  assert.throws(() => rewriteWebSocketUrl('http://x/y', 'http://127.0.0.1:1'), /websocket url invalid/);
  assert.throws(() => rewriteWebSocketUrl('ws://x/%2e%2e', 'http://127.0.0.1:1'), /websocket (url|path) invalid/);
});

const sceneTarget = (extra = {}) => ({
  id: 'target-1', type: 'page', title: 'RED NAME',
  url: 'https://rn-ui.local/index.html?mobile=1&hybrid=scene',
  webSocketDebuggerUrl: 'ws://localhost:9222/devtools/page/target-1',
  ...extra,
});
const fakeFetch = ({ version = { 'Android-Package': 'pkg.test', Browser: 'Chrome/1' }, targets = [sceneTarget()], fail = false } = {}) =>
  async url => {
    if (fail) throw new Error('network down');
    const body = String(url).endsWith('/json/version') ? version : targets;
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };

const baseObs = {
  ok: true, origin: 'https://rn-ui.local', url: 'https://rn-ui.local/index.html',
  viewport: { cssW: 100, cssH: 50, dpr: 2 },
  escMenu: { count: 0, visibleCount: 0, visible: false, controls: [] },
  confirmDialog: { count: 0, visibleCount: 0, visible: false, controls: [], dangerAttr: false, variant: null, role: null, okPresent: false, cancelPresent: false },
};

function FakeWebSocketFactory({ delayMs = 0, observation = baseObs, neverOpen = false } = {}) {
  return class FakeWebSocket {
    static instances = [];
    constructor(url) {
      this.url = url;
      this.listeners = {};
      this.closed = false;
      FakeWebSocket.instances.push(this);
      if (!neverOpen) queueMicrotask(() => this.emit('open', {}));
    }
    addEventListener(name, fn) { (this.listeners[name] ??= []).push(fn); }
    emit(name, event) { for (const fn of (this.listeners[name] ?? []).slice()) fn(event); }
    send(raw) {
      const request = JSON.parse(raw);
      setTimeout(() => this.emit('message', { data: JSON.stringify({ id: request.id, result: { result: { value: observation } } }) }), delayMs);
    }
    close() { this.closed = true; }
  };
}

test('scene CDP session binds one unique target and rejects ambiguity/target change/package mismatch', async () => {
  const session = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(), WebSocketImpl: FakeWebSocketFactory(),
  });
  const first = await session.discover();
  assert.equal(first.targetId, 'target-1');
  assert.equal(first.origin, 'https://rn-ui.local');
  assert.equal(first.path, '/index.html');
  assert.equal(first.package, 'pkg.test');
  assert.match(first.targetTag, /^sha256:[a-f0-9]{12}$/);
  assert.equal((await session.discover()).targetId, 'target-1');

  const changed = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test',
    fetchImpl: async url => fakeFetch({ targets: [sceneTarget({ id: 'target-2' })] })(url),
    WebSocketImpl: FakeWebSocketFactory(),
  });
  // First discover binds target-2; then switch to target-1 to simulate change.
  await changed.discover();
  const changedAgain = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test',
    fetchImpl: (() => {
      let n = 0;
      return async url => {
        if (String(url).endsWith('/json/list')) n += 1;
        return fakeFetch({ targets: [sceneTarget({ id: n <= 1 ? 'target-1' : 'target-2' })] })(url);
      };
    })(),
    WebSocketImpl: FakeWebSocketFactory(),
  });
  await changedAgain.discover();
  await assert.rejects(changedAgain.discover(), /env-block: ui-leave-cdp-target-changed/);

  const ambiguous = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test',
    fetchImpl: fakeFetch({ targets: [sceneTarget(), sceneTarget({ id: 'target-2' })] }),
    WebSocketImpl: FakeWebSocketFactory(),
  });
  await assert.rejects(ambiguous.discover(), /env-block: ui-leave-cdp-target-ambiguous/);

  const wrongPkg = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test',
    fetchImpl: fakeFetch({ version: { 'Android-Package': 'other.pkg' } }),
    WebSocketImpl: FakeWebSocketFactory(),
  });
  await assert.rejects(wrongPkg.discover(), /env-block: ui-leave-cdp-package-mismatch/);

  const down = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test',
    fetchImpl: fakeFetch({ fail: true }),
    WebSocketImpl: FakeWebSocketFactory(),
  });
  await assert.rejects(down.discover(), /env-block: ui-leave-cdp-discovery-unavailable/);
});

test('scene CDP observe returns read-only observation and ignores late replies after timeout/abort', async () => {
  const okFactory = FakeWebSocketFactory({ delayMs: 0 });
  const session = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: okFactory, timeoutMs: 100,
  });
  const observed = await session.observe();
  assert.equal(observed.ok, true);
  assert.equal(observed.targetId, 'target-1');
  assert.equal(observed.targetOrigin, 'https://rn-ui.local');
  assert.equal(session.evidence().observations, 1);
  assert.equal(okFactory.instances[0].url, 'ws://127.0.0.1:40000/devtools/page/target-1');

  const movedDocFactory = FakeWebSocketFactory({
    delayMs: 0,
    observation: { ...baseObs, origin: 'https://rn-ui.local', url: 'https://rn-ui.local/other.html' },
  });
  const movedDoc = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: movedDocFactory, timeoutMs: 100,
  });
  await assert.rejects(movedDoc.observe(), /env-block: ui-leave-cdp-target-changed/);

  const slowFactory = FakeWebSocketFactory({ delayMs: 30 });
  const timed = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: slowFactory, timeoutMs: 5,
  });
  await assert.rejects(timed.observe(), /env-block: ui-leave-cdp-evaluate-timeout/);
  assert.equal(slowFactory.instances[0].closed, true);
  await new Promise(resolve => setTimeout(resolve, 45)); // late reply arrives after timeout

  const abortFactory = FakeWebSocketFactory({ delayMs: 40 });
  const controller = new AbortController();
  const aborted = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: abortFactory, timeoutMs: 200, signal: controller.signal,
  });
  const pending = aborted.observe();
  setTimeout(() => controller.abort(), 2);
  await assert.rejects(pending, /env-block: ui-leave-cancelled/);
  assert.equal(abortFactory.instances[0].closed, true);
});

test('QA client reads bounded projections through the owned base and rejects invalid routes', async () => {
  const fetchImpl = async url => {
    const path = String(url).replace('http://127.0.0.1:40000', '');
    const payloads = {
      '/__qa/host': { ok: true, journalPhase: 'scene', journalOwner: 'scene' },
      '/__qa/status': { ok: true, host: { kind: 'hybrid-scene' }, connection: { hasServer: true, remote: true, openid: 'mock-openid', wireEpoch: 4, initLoadGen: 3 } },
      '/__qa/ui': { ok: true, panelsOpen: true, topPanel: 'escMenu', panelButtons: [{ index: 0, text: '退出', rect: { x: 10, y: 20, w: 100, h: 40, cx: 60, cy: 40, devCx: 120, devCy: 80 } }] },
    };
    const body = payloads[path];
    if (!body) return { ok: false, status: 404, text: async () => '{}' };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const qa = createQaClient({ base: 'http://127.0.0.1:40000', fetchImpl, timeoutMs: 100 });
  const snap = await qa.snapshot();
  assert.equal(snap.host.ok, true);
  assert.equal(snap.status.ok, true);
  assert.equal(snap.status.connection.remote, true);
  const ui = await qa.ui();
  assert.equal(ui.ok, true);
  assert.equal(ui.topPanel, 'escMenu');
  assert.equal(ui.controls.length, 1);
  await assert.rejects(qa.get('http://evil.example/__qa/status'), /qa route invalid/);
  await assert.rejects(qa.get('/__qa/unknown'), /qa route invalid/);
  await assert.rejects(qa.get('/__qa/stand?id=bad target'), /qa route invalid/);
  await assert.rejects(qa.get('/__qa/stand?id=tattooist&extra=1'), /qa route invalid/);
});

test('controlled overlayIngest validates messages/actions and executes only whitelisted product actions', async () => {
  const factory = FakeWebSocketFactory({observation: {ok: true, sent: true, origin: 'https://rn-ui.local'}});
  const session = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(), WebSocketImpl: factory,
  });
  await assert.rejects(session.overlayIngest(null), /overlay-message-invalid/);
  await assert.rejects(session.overlayIngest([]), /overlay-message-invalid/);
  await assert.rejects(session.overlayIngest({type: 'cmd', cmd: 'teleport'}), /overlay-message-not-allowed/);
  await assert.rejects(session.overlayIngest({type: 'act', action: 'tools.teleport', args: {x: 1, z: 2}}),
    /overlay-action-not-allowed/);
  await assert.rejects(session.overlayIngest({type: 'act', action: 'ctl.interact', args: []}),
    /overlay-args-invalid/);
  const sent = await session.overlayIngest({type: 'act', action: 'ctl.interact',
    args: {menu: 'inter:tattooist', option: 'speak'}});
  assert.equal(sent.sent, true);
  assert.equal(sent.reason, null);
  assert.equal(sent.origin, 'https://rn-ui.local');
  assert.match(sent.targetTag, /^sha256:[a-f0-9]{12}$/);
  assert.equal(session.evidence().actions, 1);

  const notSentFactory = FakeWebSocketFactory({observation: {ok: true, sent: false, reason: 'overlay-bridge-unavailable', origin: 'https://rn-ui.local'}});
  const noBridge = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(), WebSocketImpl: notSentFactory,
  });
  const result = await noBridge.overlayIngest({type: 'act', action: 'talk.outcome', args: {id: 'kol_quest'}});
  assert.equal(result.sent, false);
  assert.equal(result.reason, 'overlay-bridge-unavailable');
  assert.throws(() => createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: factory, allowedOverlayActions: [],
  }), /cdp overlay actions invalid/);
  assert.throws(() => createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: factory, allowedOverlayPanels: [],
  }), /cdp overlay panels invalid/);
  await assert.rejects(session.closePanel('settings'), /overlay-panel-not-allowed/);
  const closeFactory = FakeWebSocketFactory({observation: {ok: true, sent: true, origin: 'https://rn-ui.local'}});
  const closer = createSceneCdpSession({base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(), WebSocketImpl: closeFactory});
  const closed = await closer.closePanel('dialogue');
  assert.equal(closed.sent, true);
  assert.equal(closer.evidence().panelCloses, 1);
});

test('semantic panel dismissal whitelist accepts product camelCase ids and sends close_panel', async () => {
  assert.deepEqual([...SCENE_OVERLAY_SAFE_DISMISS_PANELS], ['dialogue', 'hintCard', 'policeBackup', 'smuggler', 'fence', 'policeEquip']);
  const Base = FakeWebSocketFactory({observation: {ok: true, sent: true, origin: 'https://rn-ui.local'}});
  const sent = [];
  class Recorder extends Base {
    send(raw) { sent.push(raw); return super.send(raw); }
  }
  const session = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: Recorder, allowedOverlayPanels: SCENE_OVERLAY_SAFE_DISMISS_PANELS,
  });
  const closed = await session.closePanel('hintCard');
  assert.equal(closed.sent, true);
  assert.equal(session.evidence().panelCloses, 1);
  assert.ok(sent.some(raw => raw.includes('close_panel') && raw.includes('hintCard') && !raw.includes('open_panel')));
  await assert.rejects(session.closePanel('police'), /overlay-panel-not-allowed/);
  assert.throws(() => createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: Base, allowedOverlayPanels: ['bad panel'],
  }), /cdp overlay panels invalid/);
});

test('readProductState sends the fixed non-DOM expression and fails closed on origin change', async () => {
  const observation = {ok: true, origin: 'https://rn-ui.local', state: {cash: 5000, deposit: 0, lennyDebt: 1000000, lennyCash: 0}};
  const Base = FakeWebSocketFactory({observation});
  const sent = [];
  class Recorder extends Base {
    send(raw) { sent.push(raw); return super.send(raw); }
  }
  const session = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(), WebSocketImpl: Recorder,
  });
  const value = await session.readProductState();
  assert.equal(value.ok, true);
  assert.equal(value.state.cash, 5000);
  assert.equal(session.evidence().observations, 1);
  assert.ok(sent.some(raw => raw.includes('__game') && raw.includes('Runtime.evaluate')));
  assert.ok(sent.every(raw => !raw.includes('querySelector')));
  const changed = createSceneCdpSession({
    base: 'http://127.0.0.1:40000', packageName: 'pkg.test', fetchImpl: fakeFetch(),
    WebSocketImpl: FakeWebSocketFactory({observation: {...observation, origin: 'https://other.local'}}),
  });
  await assert.rejects(changed.readProductState(), /cdp-target-changed/);
});
