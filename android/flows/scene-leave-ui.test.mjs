/**
 * Offline state-machine tests for leaveIntroViaUi. Uses injected adapters and a
 * controlled monotonic clock; no device, Admin or product access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { leaveIntroViaUi, resolveMobileMenuControl, MOBILE_MENU_CONTROL_READ_EXPRESSION } from './scene-leave-ui.mjs';

const labels = {
  exitMenu: ['退出', 'Exit'],
  confirm: ['退出到主菜单', 'Quit to Main Menu'],
  cancel: ['取消', 'Cancel'],
};
const contract = {
  ok: true,
  exitEntry: { alwaysEnabled: true },
  confirmDialog: { dangerBySource: true },
  runtimeAllowances: { exitEnabledBySource: true, confirmDangerBySource: true },
  labels,
};
const box = (x = 100, y = 100, w = 120, h = 44) => ({ x, y, w, h });
const control = (text, extra = {}) => ({
  text, box: box(), tap: { x: 160, y: 122 }, enabled: null, disabled: null, clickable: null, danger: null, ...extra,
});
const clean = { ok: true, source: 'qa-ui', panelsOpen: false, topPanel: null, controls: [] };
const menuAt = (x = 100, y = 100) => ({
  ok: true, source: 'qa-ui', panelsOpen: true, topPanel: 'escMenu',
  controls: [
    control('退出', { box: box(x, y, 120, 44), tap: { x: x + 60, y: y + 22 } }),
    control('设置', { box: box(300, 100, 120, 44), tap: { x: 360, y: 122 } }),
  ],
});
const confirmSurface = (extraControls = [], extra = {}) => ({
  ok: true, source: 'qa-ui', panelsOpen: true, topPanel: 'confirmDialog', danger: null,
  controls: [
    control('退出到主菜单', { box: box(200, 300, 160, 44), tap: { x: 280, y: 322 } }),
    control('取消', { box: box(380, 300, 120, 44), tap: { x: 440, y: 322 } }),
    ...extraControls,
  ],
  ...extra,
});
const binding = (extra = {}) => ({
  environment: {
    verified: true, origin: 'https://rn-test.zaohua.top', source: 'mock-live',
    evidence: { originLogMatches: true }, limitations: [],
  },
  deviceAccountAssociation: 'verified', sceneOwnership: 'verified',
  connectionId: 'wire:4:init:3', sceneInstance: 'prison:wire:4:init:3',
  foreground: 'unity', scene: 'prison', loadingHidden: true,
  viewport: { width: 1000, height: 500 },
  ...extra,
});
const seat = (seated, accountMatches = true) => ({ ok: true, status: 200, data: { seated, accountMatches, podId: seated ? 'pod-1' : null, scene: seated ? 'prison' : null } });
const clock = () => { let t = 0; return { now: () => t, sleepImpl: async ms => { t += Math.max(0, ms); } }; };
const sceneJournal = (extra = {}) => ({ sessionId: 'sess-1', transitionId: 'trans-1', revision: 71, phase: 'scene', owner: 'scene', ready: true, ...extra });
const shellJournal = (extra = {}) => ({ sessionId: 'sess-1', transitionId: 'trans-1', revision: 74, phase: 'shell', owner: 'shell', ready: false, ...extra });

/** Build common happy-path adapters; each callback can be overridden per test. */
function harness(overrides = {}) {
  const fake = clock();
  let state = 'clean';
  let menuX = 100;
  const inputs = { taps: [], backs: 0 };
  const calls = { cleanup: 0, seat: 0, preTap: [], freshReads: 0 };
  const order = [];
  const seatBefore = overrides.seatBefore ?? true;
  const seatAfter = overrides.seatAfter ?? false;
  let bindingReads = 0;
  const base = {
    openid: 'mock-openid', realmId: 'intro', cycleEpoch: 1,
    labels, contract,
    now: fake.now, sleepImpl: fake.sleepImpl,
    pollMs: 50, backMenuTimeoutMs: 250, confirmTimeoutMs: 250, shellTimeoutMs: 250, seatTimeoutMs: 250,
    readBinding: async () => { bindingReads++; return overrides.binding?.(bindingReads) ?? binding(); },
    readUi: async () => {
      if (overrides.readUi) return overrides.readUi({ state, input: inputs, calls, setState: v => { state = v; } });
      if (state === 'clean') return clean;
      if (state === 'menu') return menuAt(menuX);
      if (state === 'confirm') return confirmSurface();
      return clean;
    },
    readJournal: async () => {
      if (overrides.readJournal) return overrides.readJournal({ state, calls, setState: v => { state = v; } });
      return state === 'leaving' ? shellJournal() : sceneJournal();
    },
    readForeground: async () => {
      if (overrides.readForeground) return overrides.readForeground({ state, calls });
      return state === 'leaving' ? 'shell' : 'unity';
    },
    preTapCheck: async args => {
      calls.preTap.push(args.target);
      if (overrides.preTapCheck) return overrides.preTapCheck(args);
      return { ok: true, enabledVerified: true };
    },
    sendBack: async () => { inputs.backs++; state = 'menu'; order.push('back'); },
    tap: async ({ x, y, target }) => {
      inputs.taps.push({ x, y, target });
      order.push(`tap:${target}`);
      if (target === 'exit-menu') state = 'confirm';
      if (target === 'confirm-leave') state = 'leaving';
      if (overrides.tap) return overrides.tap({ x, y, target, state, input: inputs, setState: v => { state = v; } });
    },
    readSeat: async () => {
      calls.seat++;
      if (overrides.readSeat) return overrides.readSeat({ calls, seatBefore, seatAfter });
      return calls.seat === 1 ? seat(seatBefore) : seat(seatAfter);
    },
    readSaveProof: overrides.readSaveProof,
    signOut: overrides.signOut,
    cleanup: async () => {
      calls.cleanup++;
      if (overrides.cleanup) return overrides.cleanup();
    },
    signal: overrides.signal,
  };
  return {
    base, inputs, calls, order, fake,
    setMenuX(x) { menuX = x; },
    get state() { return state; }, set state(v) { state = v; },
  };
}

test('happy path sends one back, one fresh exit tap, one fresh confirm tap, then binds exit journal and verifies shell/seat separately', async () => {
  const h = harness();
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'left-save-unverified');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 2);
  assert.equal(result.ui.actions.length, 3);
  assert.deepEqual(h.order, ['back', 'tap:exit-menu', 'tap:confirm-leave']);
  assert.deepEqual(h.inputs.taps[0], { x: 160, y: 122, target: 'exit-menu' });
  assert.deepEqual(h.inputs.taps[1], { x: 280, y: 322, target: 'confirm-leave' });
  assert.equal(result.ui.escMenuObserved, true);
  assert.equal(result.ui.confirmObserved, true);
  assert.equal(result.ui.exitControl.enabledEvidence, 'live-probe');
  assert.equal(result.ui.confirmControl.dialogSemanticsVerified, true);
  assert.equal(result.shell.restored, true);
  assert.equal(result.shell.mode, 'shell-ack');
  assert.equal(result.shell.journalVerified, true);
  assert.equal(result.shell.journalBound, true);
  assert.equal(result.shell.foreground, 'shell');
  assert.equal(result.journal.sessionBound, true);
  assert.equal(result.journal.transitionBound, true);
  assert.equal(result.journal.revisionAdvanced, true);
  assert.equal(result.journal.ackBound, true);
  assert.equal(result.journal.baselineRevision, 71);
  assert.equal(result.journal.finalRevision, 74);
  assert.equal(result.seat.released, true);
  assert.equal(result.save.status, 'unverified');
  assert.equal(result.cleanup.status, 'passed');
  assert.equal(h.calls.cleanup, 1);
  assert.deepEqual(h.calls.preTap, ['exit-menu', 'confirm-leave']);
  assert.equal(JSON.stringify(result).includes('mock-openid'), false);
  assert.equal(JSON.stringify(result).includes('sess-1'), false);
  assert.equal(JSON.stringify(result).includes('trans-1'), false);
});

test('fails closed before any input when environment/binding/viewport/journal baseline is unverified', async () => {
  for (const [override, expected] of [
    [{ binding: () => binding({ environment: { verified: false, origin: 'https://rn-dev.zaohua.top' } }) }, 'env-block: ui-leave-environment-unverified'],
    [{ binding: () => binding({ viewport: null }) }, 'env-block: ui-leave-viewport-unverified'],
    [{ readJournal: () => sceneJournal({ phase: 'returning', owner: null }) }, 'env-block: ui-leave-journal-baseline-unverified'],
  ]) {
    const h = harness(override);
    const result = await leaveIntroViaUi(h.base);
    assert.equal(result.ok, false);
    assert.equal(result.reason, expected);
    assert.equal(h.inputs.backs, 0);
    assert.equal(h.inputs.taps.length, 0);
    assert.equal(h.calls.cleanup, 1);
  }
});

test('reports not-seated without sending back or tapping', async () => {
  const h = harness({ seatBefore: false });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'not-seated');
  assert.equal(result.ui.backRequests, 0);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.backs, 0);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(result.save.status, 'unverified');
  assert.equal(h.calls.cleanup, 1);
});

test('stops before input when another panel is already open', async () => {
  const h = harness({ readUi: () => ({ ...clean, panelsOpen: true, topPanel: 'settings' }) });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'data-precondition: ui-leave-panel-open');
  assert.equal(result.ui.backRequests, 0);
  assert.equal(h.inputs.backs, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('sends one back only when ESC menu/exit control is not observed', async () => {
  const h = harness({ readUi: () => clean });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-esc-menu-not-observed');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.backs, 1);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('rejects ambiguous or disabled exit controls without tapping or retrying', async () => {
  const ambiguous = harness({ readUi: ({ state }) => state === 'clean' ? clean : { ...menuAt(), controls: [control('退出'), control('退出')] } });
  const a = await leaveIntroViaUi(ambiguous.base);
  assert.equal(a.ok, false);
  assert.equal(a.reason, 'env-block: ui-leave-ui-control-ambiguous');
  assert.equal(ambiguous.inputs.taps.length, 0);
  assert.equal(ambiguous.inputs.backs, 1);

  const disabled = harness({ readUi: ({ state }) => state === 'clean' ? clean : { ...menuAt(), controls: [control('退出', { disabled: true })] } });
  const d = await leaveIntroViaUi(disabled.base);
  assert.equal(d.ok, false);
  assert.equal(d.reason, 'env-block: ui-leave-ui-control-disabled');
  assert.equal(disabled.inputs.taps.length, 0);
  assert.equal(disabled.inputs.backs, 1);
});

test('ignores moving/unstable controls until two consecutive stable reads agree', async () => {
  let reads = 0;
  const positions = [
    { x: 100, y: 100 }, { x: 140, y: 100 }, { x: 160, y: 100 }, { x: 160, y: 100 },
  ];
  const h = harness({
    readUi: ({ state }) => {
      if (state === 'clean') return clean;
      if (state === 'menu') {
        const p = positions[Math.min(reads++, positions.length - 1)];
        return menuAt(p.x, p.y);
      }
      return confirmSurface();
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.deepEqual(h.inputs.taps[0], { x: 220, y: 122, target: 'exit-menu' });
  assert.ok(reads >= 4);
});

test('slow pre-tap evidence followed by control movement stops before tapping', async () => {
  const h = harness({
    preTapCheck: async ({ target }) => {
      if (target === 'exit-menu') h.setMenuX(300);
      return { ok: true, enabledVerified: true };
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'data-precondition: ui-leave-control-moved');
  assert.equal(result.stage, 'tap-exit');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('fresh binding/viewport shrinking after pre-tap evidence stops as viewport change', async () => {
  const h = harness({
    binding: n => binding({
      viewport: n >= 2 ? { width: 100, height: 80, dpr: 2 } : { width: 1000, height: 500, dpr: 2 },
    }),
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'data-precondition: ui-leave-viewport-changed');
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('transient coordinate mismatch during menu animation is retried; stable/fresh reads still required', async () => {
  let menuReads = 0;
  const h = harness({
    readUi: ({ state }) => {
      if (state === 'clean') return clean;
      if (state === 'menu') {
        menuReads += 1;
        if (menuReads === 1) return { ...menuAt(), ok: false, reason: 'ui-coordinate-mismatch', controls: [] };
        return menuAt();
      }
      return confirmSurface();
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'left-save-unverified');
  assert.ok(menuReads >= 3);
  assert.deepEqual(h.inputs.taps.map(t => t.target), ['exit-menu', 'confirm-leave']);
});

test('fresh coordinate mismatch at pre-tap read stops without tapping', async () => {
  let afterPre = false;
  const h = harness({
    preTapCheck: async () => { afterPre = true; return { ok: true, enabledVerified: true }; },
    readUi: ({ state }) => {
      if (state === 'clean') return clean;
      if (state === 'menu') return afterPre ? { ...menuAt(), ok: false, reason: 'ui-coordinate-mismatch', controls: [] } : menuAt();
      return confirmSurface();
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-ui-coordinate-mismatch');
  assert.equal(result.stage, 'tap-exit-fresh-ui');
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('fresh control disabled or missing after pre-tap evidence stops without tapping', async () => {
  for (const [controls, expected] of [
    [[control('退出', { disabled: true, enabled: false })], 'env-block: ui-leave-ui-control-disabled'],
    [[control('设置', { enabled: true })], 'env-block: ui-leave-ui-control-missing'],
  ]) {
    let afterPre = false;
    const h = harness({
      preTapCheck: async () => { afterPre = true; return { ok: true, enabledVerified: true }; },
      readUi: ({ state }) => {
        if (state === 'clean') return clean;
        if (state === 'menu') return afterPre ? { ...menuAt(), controls } : menuAt();
        return confirmSurface();
      },
    });
    const result = await leaveIntroViaUi(h.base);
    assert.equal(result.ok, false);
    assert.equal(result.reason, expected);
    assert.equal(h.inputs.taps.length, 0);
    assert.equal(result.ui.tapRequests, 0);
    assert.equal(h.calls.cleanup, 1);
  }
});

test('fresh scene CDP target change between binding reads stops before tapping', async () => {
  const h = harness({
    binding: n => {
      const base = binding({ cdpTargetId: n >= 2 ? 'target-2' : 'target-1', cdpOrigin: 'https://rn-ui.local' });
      return base;
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-binding-changed');
  assert.equal(result.stage, 'tap-exit-fresh-binding');
  assert.equal(h.inputs.backs, 1);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('live surface enabled/confirm attributes are accepted without a slow accessibility probe', async () => {
  const liveMenu = () => ({
    ...menuAt(), source: 'qa-ui+cdp',
    controls: [
      control('退出', { enabled: true, disabled: false, clickable: true, dataEsc: 'exit' }),
      control('设置', { enabled: true, disabled: false, clickable: true }),
    ],
  });
  const liveConfirm = () => ({
    ...confirmSurface(), source: 'qa-ui+cdp', danger: true, cancelPresent: true,
    controls: [
      control('退出到主菜单', { enabled: true, disabled: false, clickable: true, dataConfirm: 'ok', box: box(200, 300, 160, 44), tap: { x: 280, y: 322 } }),
      control('取消', { enabled: true, disabled: false, clickable: true, dataConfirm: 'cancel', box: box(380, 300, 120, 44), tap: { x: 440, y: 322 } }),
    ],
  });
  const h = harness({
    readUi: ({ state }) => state === 'clean' ? clean : state === 'menu' ? liveMenu() : liveConfirm(),
    preTapCheck: async () => ({ ok: true }), // no separate live-enabled probe
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'left-save-unverified');
  assert.equal(result.ui.exitControl.enabledEvidence, 'surface');
  assert.equal(result.ui.exitControl.source, 'qa-ui+cdp');
  assert.equal(result.ui.confirmControl.dialogSemanticsVerified, true);
  assert.deepEqual(h.inputs.taps.map(t => t.target), ['exit-menu', 'confirm-leave']);
});

test('late readUi result after cancellation is ignored and sends no tap', async () => {
  const controller = new AbortController();
  let resolveMenu;
  const pendingMenu = new Promise(resolve => { resolveMenu = resolve; });
  let readStarted = false;
  const h = harness({
    signal: controller.signal,
    readUi: ({ state }) => {
      if (state === 'clean') return clean;
      if (state === 'menu') { readStarted = true; return pendingMenu; }
      return confirmSurface();
    },
  });
  const running = leaveIntroViaUi(h.base);
  for (let i = 0; i < 50 && !readStarted; i += 1) await new Promise(resolve => setImmediate(resolve));
  assert.equal(readStarted, true);
  controller.abort();
  resolveMenu(menuAt());
  const result = await running;
  assert.equal(result.ok, false);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.reason, 'env-block: ui-leave-cancelled');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.backs, 1);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('without live enabled evidence, source contract cannot substitute and no tap occurs', async () => {
  const h = harness({ preTapCheck: async () => ({ ok: true }) }); // no enabledVerified
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-ui-control-enabled-unverified');
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('pre-tap accessibility failure stops without tap', async () => {
  const h = harness({ preTapCheck: async () => { throw new Error('env-block: ui-leave-a11y-not-exposed'); } });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-a11y-not-exposed');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.taps.length, 0);
});

test('confirm dialog requires live confirm+cancel pair; source contract cannot substitute', async () => {
  const h = harness({
    readUi: ({ state }) => {
      if (state === 'clean') return clean;
      if (state === 'menu') return menuAt();
      if (state === 'confirm') return confirmSurface([], { controls: [confirmSurface().controls[0]] });
      return clean;
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-ui-confirm-semantics-unverified');
  assert.equal(result.ui.tapRequests, 1);
  assert.deepEqual(h.inputs.taps.map(t => t.target), ['exit-menu']);
});

test('confirm missing after exit tap stops with one exit tap and no retry', async () => {
  const h = harness({ readUi: ({ state }) => state === 'menu' ? menuAt() : state === 'clean' ? clean : menuAt() });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-confirm-not-observed');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 1);
  assert.deepEqual(h.inputs.taps.map(t => t.target), ['exit-menu']);
  assert.equal(h.calls.cleanup, 1);
});

test('stops before exit tap when live binding changed after observing menu', async () => {
  const h = harness({
    binding: n => {
      const b = binding();
      return n >= 2 ? { ...b, connectionId: 'wire:5:init:3', sceneInstance: 'prison:wire:5:init:3' } : b;
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-binding-changed');
  assert.equal(result.stage, 'tap-exit-fresh-binding');
  assert.equal(result.ui.backRequests, 1);
  assert.equal(result.ui.tapRequests, 0);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('shell foreground with returning journal is accepted as returning-lobby without claiming ack', async () => {
  const h = harness({
    readJournal: ({ state }) => state === 'leaving'
      ? sceneJournal({ phase: 'returning', owner: null, revision: 73 })
      : sceneJournal(),
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'left-save-unverified');
  assert.equal(result.shell.restored, true);
  assert.equal(result.shell.mode, 'returning-lobby');
  assert.equal(result.shell.foreground, 'shell');
  assert.equal(result.shell.journalPhase, 'returning');
  assert.equal(result.journal.sessionBound, true);
  assert.equal(result.journal.transitionBound, true);
  assert.equal(result.journal.revisionAdvanced, true);
  assert.equal(result.journal.ackBound, false);
  assert.equal(result.seat.released, true);
  assert.equal(h.calls.cleanup, 1);
});

test('latest journal from unrelated session/transition or stale revision never satisfies shell recovery', async () => {
  const unrelated = harness({
    readJournal: ({ state }) => state === 'leaving'
      ? shellJournal({ transitionId: 'trans-other', revision: 80 })
      : sceneJournal(),
  });
  const u = await leaveIntroViaUi(unrelated.base);
  assert.equal(u.ok, false);
  assert.equal(u.reason, 'env-block: ui-leave-journal-not-bound');
  assert.equal(u.journal.transitionBound, false);
  assert.equal(u.seat.released, false);

  const stale = harness({
    readJournal: ({ state }) => state === 'leaving'
      ? shellJournal({ revision: 71 })
      : sceneJournal(),
  });
  const s = await leaveIntroViaUi(stale.base);
  assert.equal(s.ok, false);
  assert.equal(s.reason, 'env-block: ui-leave-journal-not-advanced');
  assert.equal(s.journal.revisionAdvanced, false);
  assert.equal(s.seat.released, false);

  const missing = harness({
    readJournal: ({ state }) => {
      if (state === 'leaving') throw new Error('env-block: ui-leave-journal-unavailable');
      return sceneJournal();
    },
  });
  const m = await leaveIntroViaUi(missing.base);
  assert.equal(m.ok, false);
  assert.equal(m.reason, 'env-block: ui-leave-journal-unavailable');
  assert.equal(m.seat.released, false);
});

test('shell restoration timeout fails closed after the single confirm tap', async () => {
  const h = harness({
    readForeground: () => 'unity',
    readJournal: ({ state }) => state === 'leaving' ? shellJournal() : sceneJournal(),
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-shell-restore-timeout');
  assert.equal(result.ui.tapRequests, 2);
  assert.equal(result.seat.released, false);
  assert.equal(h.inputs.taps.length, 2);
});

test('seat not released after shell recovery reports unconfirmed leave separately from save', async () => {
  const h = harness({ seatAfter: true });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'env-block: ui-leave-seat-unconfirmed');
  assert.equal(result.shell.restored, true);
  assert.equal(result.journal.ackBound, true);
  assert.equal(result.seat.released, false);
  assert.equal(result.seat.after.seated, true);
  assert.equal(result.save.status, 'unverified');
  assert.equal(h.calls.cleanup, 1);
});

test('cleanup failure does not hide primary leave evidence or error', async () => {
  const h = harness({ cleanup: async () => { throw new Error('lease-release-failed'); } });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'cleanup-failed');
  assert.equal(result.reason, 'env-block: ui-leave-cleanup-failed');
  assert.equal(result.seat.released, true);
  assert.equal(result.shell.restored, true);
  assert.equal(result.cleanup.status, 'failed');
  assert.equal(result.cleanup.error.message, 'lease-release-failed');
});

test('optional save proof is reported separately and only verified with explicit proof', async () => {
  const verified = harness({ readSaveProof: async () => ({ verified: true, source: 'mock-save-receipt' }) });
  const v = await leaveIntroViaUi(verified.base);
  assert.equal(v.ok, true);
  assert.equal(v.status, 'left-save-verified');
  assert.equal(v.save.status, 'verified');
  assert.equal(v.save.source, 'mock-save-receipt');

  const unverified = harness({ readSaveProof: async () => ({ verified: false, reason: 'no-authoritative-receipt' }) });
  const u = await leaveIntroViaUi(unverified.base);
  assert.equal(u.ok, true);
  assert.equal(u.status, 'left-save-unverified');
  assert.equal(u.save.status, 'unverified');
  assert.equal(u.save.reason, 'no-authoritative-receipt');
});

test('optional signOut runs after seat release and reports server/local evidence separately', async () => {
  const order = [];
  const h = harness({
    signOut: async args => {
      order.push('signOut');
      assert.equal(args.seatAfter.seated, false);
      assert.equal(args.realmId, 'intro');
      return {
        status: 'signed-out',
        logout: { status: 'ok', http: 200, code: 0, loggedOut: true },
        me: { http: 401, code: 10002, unauthenticated: true },
        local: { realmSessionCleared: true, aceRegistrationCleared: true },
      };
    },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'left-save-unverified');
  assert.deepEqual(order, ['signOut']);
  assert.equal(result.signOut.status, 'signed-out');
  assert.equal(result.signOut.logout.loggedOut, true);
  assert.equal(result.signOut.me.unauthenticated, true);
  assert.equal(result.signOut.local.realmSessionCleared, true);
  assert.equal(result.signOut.local.aceRegistrationCleared, true);
  assert.equal(h.inputs.taps.length, 2);
  assert.equal(h.calls.cleanup, 1);
});

test('signOut failure fails the leave after seat release, preserves failure evidence and still runs cleanup', async () => {
  const h = harness({
    signOut: async () => ({
      status: 'failed', reason: 'me-still-authenticated',
      logout: { status: 'ok', http: 200, code: 0, loggedOut: true },
      me: { http: 200, code: 0, unauthenticated: false },
      local: { realmSessionCleared: true, aceRegistrationCleared: true },
    }),
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason, 'env-block: ui-leave-sign-out-me-still-authenticated');
  assert.equal(result.stage, 'sign-out');
  assert.equal(result.seat.released, true);
  assert.equal(result.signOut.status, 'failed');
  assert.equal(result.signOut.reason, 'me-still-authenticated');
  assert.equal(result.signOut.me.unauthenticated, false);
  assert.equal(h.calls.cleanup, 1);
});

test('tap failure stops further input and still runs cleanup with sanitized error', async () => {
  const h = harness({ tap: async ({ target }) => { if (target === 'confirm-leave') throw new Error('adb tap failed token=secret-value'); } });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'tap-confirm');
  assert.equal(result.ui.tapRequests, 2);
  assert.equal(result.cleanup.status, 'passed');
  assert.equal(JSON.stringify(result).includes('secret-value'), false);
});

test('cancellation before first input performs no back/tap and runs cleanup', async () => {
  const controller = new AbortController();
  const h = harness({
    signal: controller.signal,
    readSeat: async () => { controller.abort(); return seat(true); },
  });
  const result = await leaveIntroViaUi(h.base);
  assert.equal(result.ok, false);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.reason, 'env-block: ui-leave-cancelled');
  assert.equal(h.inputs.backs, 0);
  assert.equal(h.inputs.taps.length, 0);
  assert.equal(h.calls.cleanup, 1);
});

test('mobile HUD menu control resolver validates unique visible unobstructed control and projects device tap', () => {
  assert.equal(typeof MOBILE_MENU_CONTROL_READ_EXPRESSION, 'string');
  assert.ok(MOBILE_MENU_CONTROL_READ_EXPRESSION.includes('[data-tctl="settings"]'));
  const observed = {
    ok: true, origin: 'https://rn-ui.local',
    viewport: { cssW: 792, cssH: 360, dpr: 3 },
    count: 1,
    visible: [{ tctl: 'settings', text: '菜单', boxCss: { x: 749, y: 1, w: 44, h: 44 }, pointerEvents: 'auto', hitInside: true }],
  };
  const ok = resolveMobileMenuControl(observed);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.control.tap, { x: 2313, y: 69 });
  assert.deepEqual(ok.control.viewport, { width: 2376, height: 1080, dpr: 3 });
  assert.equal(ok.control.tctl, 'settings');
  assert.equal(ok.control.text, '菜单');
  assert.equal(resolveMobileMenuControl({ ...observed, origin: 'https://evil.local' }).reason, 'mobile-menu-target-unverified');
  assert.equal(resolveMobileMenuControl({ ...observed, visible: [] }).reason, 'mobile-menu-control-missing');
  assert.equal(resolveMobileMenuControl({ ...observed, visible: [...observed.visible, ...observed.visible] }).reason, 'mobile-menu-control-ambiguous');
  assert.equal(resolveMobileMenuControl({ ...observed,
    visible: [{ ...observed.visible[0], hitInside: false }] }).reason, 'mobile-menu-control-obstructed');
  assert.equal(resolveMobileMenuControl({ ...observed,
    visible: [{ ...observed.visible[0], pointerEvents: 'none' }] }).reason, 'mobile-menu-control-obstructed');
  assert.equal(resolveMobileMenuControl({ ...observed,
    visible: [{ ...observed.visible[0], text: '设置' }] }).reason, 'mobile-menu-control-mismatch');
  assert.equal(resolveMobileMenuControl({ ...observed,
    visible: [{ ...observed.visible[0], boxCss: { x: 780, y: 1, w: 44, h: 44 } }] }).reason, 'mobile-menu-control-offscreen');
  assert.equal(resolveMobileMenuControl({ ...observed, viewport: { cssW: 0, cssH: 360, dpr: 3 } }).reason, 'mobile-menu-viewport-invalid');
});
