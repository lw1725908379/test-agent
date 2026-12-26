/**
 * Offline tests for the shared teleport gate (four gates + orchestration).
 * All IO is stubbed; no device, adb, WebView, network or credentials.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyTpGates, verifyTpInteraction, runVerifiedTeleport, evaluateSceneLoadGate,
  waitSceneLoadGate, evaluatePendingClear, waitPendingClear, TP_GATE_DEFAULTS} from './tp-gate.mjs';
import {normalizeStandSnapshot, HALF_STEP_BACK_M} from './resource-tp.mjs';

const standRaw = () => ({
  ok: true, found: true, matchedBy: 'inter_id',
  target: {id: 'hide_1', menuId: 'inter:hide_1', kind: 'hide_object',
    x: 100, y: 0.15, z: 110, radius: 3, nearestPoint: {x: 100, z: 109}},
  stand: {x: 100, y: 0.15, z: 108.5, faceYaw: 0, source: 'navFallback', pathReachableFromPlayer: true},
  tpCheck: {playerX: 100, playerY: 0.15, playerZ: 108.5, grounded: true, speed2d: 0,
    dist2d: 0.5, surfaceDist2d: 0.5, canInteract: true, blockReason: null, inHudMenu: true},
});
const stand = normalizeStandSnapshot(standRaw());
const status = (over = {}) => ({ok: true, scene: {locId: 'roam'}, host: {loadingHidden: true},
  connection: {routeReady: true, awaitingInit: false, helloReceived: true, locSeq: 1},
  player: {present: true, alive: true, identity: 'civilian', x: 100, y: 0.15, z: 108.5,
    camYaw: 0, charYaw: 0, grounded: true, swimming: false, inVehicle: false, speed: 0, ...over}});
const point = {x: 100, y: 0.15, z: 108.5};

test('verifyTpGates passes all four gates on a clean product-shaped observation', () => {
  const v = verifyTpGates({status: status(), requested: point, stand, targetId: 'hide_1'});
  assert.equal(v.ok, true, v.reason);
  assert.equal(v.status, 'verified');
  assert.deepEqual(Object.keys(v.gates), ['water', 'capsule', 'backstep', 'facing']);
  assert.ok(Object.values(v.gates).every(g => g.ok));
  assert.equal(v.evidence.xzError, 0);
  assert.equal(v.evidence.yError, 0);
  assert.equal(v.evidence.facing.actorAligned, true);
});

test('gate 1 water: swimming / not grounded / in vehicle / unsettled fail closed', () => {
  for (const [over, reason] of [
    [{swimming: true, grounded: false}, 'player-swimming'],
    [{inVehicle: true}, 'player-in-vehicle'],
    [{speed: 0.5}, 'player-not-settled'],
    [{scene: {locId: 'motel'}}, 'scene-not-roam'],
  ]) {
    const st = status(over);
    if (over.scene) st.scene = over.scene;
    const v = verifyTpGates({status: st, requested: point, stand, targetId: 'hide_1'});
    assert.equal(v.gates.water.ok, false);
    assert.ok(v.gates.water.reasons.includes(reason), reason);
    assert.match(v.reason, /tp-gate-water/);
  }
});

test('gate 2 capsule: xz/y drift from the requested point is rejected', () => {
  const drift = status({x: 101.2, z: 108.5});
  const v1 = verifyTpGates({status: drift, requested: point, stand, targetId: 'hide_1'});
  assert.equal(v1.gates.capsule.ok, false);
  assert.ok(v1.gates.capsule.reasons.includes('landing-xz-out-of-tolerance'));
  const sunk = status({y: -2.45, swimming: true, grounded: false});
  const v2 = verifyTpGates({status: sunk, requested: point, stand, targetId: 'hide_1'});
  assert.ok(v2.gates.capsule.reasons.includes('landing-y-out-of-tolerance'));
  assert.equal(v2.gates.water.ok, false, 'water and capsule both detect the water landing');
});

test('gate 3 backstep: product stand/nearestPoint yields a 0.5m retreat and faceYaw', () => {
  const v = verifyTpGates({status: status(), requested: point, stand, targetId: 'hide_1'});
  assert.equal(v.gates.backstep.ok, true);
  assert.equal(v.evidence.backstepPoint.z, 108.5);
  assert.equal(Math.abs(v.evidence.backstepPoint.z - stand.target.nearestPoint.z), HALF_STEP_BACK_M);
  assert.equal(v.evidence.faceYaw, 0);
  const broken = verifyTpGates({status: status(), requested: point, stand: {ok: true, target: {id: 'x', x: 100, z: 110}},
    targetId: 'x'});
  assert.equal(broken.gates.backstep.ok, false);
});

test('gate 4 facing: yaw error fails and alignment evidence is preserved', () => {
  const v = verifyTpGates({status: status({camYaw: Math.PI, charYaw: Math.PI}),
    requested: point, stand, targetId: 'hide_1'});
  assert.equal(v.gates.facing.ok, false);
  assert.match(v.reason, /tp-gate-facing/);
  const ok = verifyTpGates({status: status(), requested: point, stand, targetId: 'hide_1'});
  assert.equal(ok.gates.facing.ok, true);
});

test('verifyTpInteraction requires product stand tpCheck + target HUD menu', () => {
  const ui = {ok: true, hudMenu: {id: 'inter:hide_1', options: [{id: 'hide'}]}};
  assert.equal(verifyTpInteraction({stand, ui, targetId: 'hide_1'}).ok, true);
  assert.equal(verifyTpInteraction({stand: null, ui, targetId: 'hide_1'}).ok, false);
});

test('runVerifiedTeleport orchestrates stand -> backstep -> TP -> gates -> record', async () => {
  const events = [], calls = [];
  const out = await runVerifiedTeleport({
    targetId: 'hide_1',
    readStatus: async () => status(),
    readStand: async () => standRaw(),
    teleport: async p => { calls.push(p); return {ok: true}; },
    record: async e => events.push(e),
    sleep: async () => {}, landTimeoutMs: 30, pollMs: 1,
  });
  assert.equal(out.ok, true, out.reason);
  assert.equal(out.plan.stepBackM, HALF_STEP_BACK_M);
  assert.deepEqual(calls[0], point);
  assert.ok(events.some(e => e.event === 'tp-gate-verified'));
  assert.ok(Object.values(out.evidence.gates).every(g => g.ok));
});

test('runVerifiedTeleport fails closed on water, missing stand and teleport rejection', async () => {
  const water = await runVerifiedTeleport({targetId: 'hide_1',
    readStatus: async () => status({swimming: true, grounded: false, y: -2.45}),
    readStand: async () => standRaw(), teleport: async () => ({ok: true}),
    sleep: async () => {}, landTimeoutMs: 5, pollMs: 1});
  assert.equal(water.ok, false);
  assert.match(water.reason, /tp-gate-water|tp-gate-capsule/);
  const missing = await runVerifiedTeleport({targetId: 'hide_1', readStatus: async () => status(),
    readStand: async () => ({ok: false, reason: 'target-not-found'}), teleport: async () => ({ok: true})});
  assert.equal(missing.status, 'oracle-invalid');
  const rejected = await runVerifiedTeleport({targetId: 'hide_1', readStatus: async () => status(),
    readStand: async () => standRaw(), teleport: async () => ({ok: false, reason: 'permission_denied'})});
  assert.match(rejected.reason, /tp-gate-teleport-permission_denied/);
  assert.equal((await runVerifiedTeleport({targetId: null})).status, 'env-block');
});

test('facing failure is corrected through injected alignFacing when needed', async () => {
  let aligned = 0;
  const out = await runVerifiedTeleport({
    targetId: 'hide_1',
    readStatus: async () => status({camYaw: Math.PI, charYaw: Math.PI}),
    readStand: async () => standRaw(),
    teleport: async () => ({ok: true}),
    alignFacing: async () => { aligned += 1; return {ok: true}; },
    sleep: async () => {}, landTimeoutMs: 30, pollMs: 1,
  });
  assert.equal(out.ok, true, out.reason);
  assert.equal(aligned, 1);
  assert.equal(out.evidence.facingAlign.ok, true);
  assert.equal(TP_GATE_DEFAULTS.stepBackM, 0.5);
});


test('gate 0 scene load: hidden loading + connection steady state are required', () => {
  assert.equal(evaluateSceneLoadGate({status: status()}).ok, true);
  for (const [over, reason] of [
    [{host: {loadingHidden: false}}, 'load-loading-visible'],
    [{connection: {routeReady: false, awaitingInit: true, helloReceived: false}}, 'load-route-not-ready'],
  ]) {
    const st = status(); Object.assign(st, over);
    const v = evaluateSceneLoadGate({status: st});
    assert.ok(v.reasons.includes(reason), reason);
  }
  assert.ok(evaluateSceneLoadGate({status: {ok: true, scene: {locId: 'roam'}}}).reasons.includes('load-loading-hidden-unexposed'));
});

test('waitSceneLoadGate needs consecutive stable samples and fails closed on timeout', async () => {
  let n = 0;
  const ok = await waitSceneLoadGate({readStatus: async () => status(), stableSamples: 2,
    timeoutMs: 100, pollMs: 1, sleep: async () => {}});
  assert.equal(ok.ok, true);
  assert.equal(ok.attempts, 2);
  const bad = await waitSceneLoadGate({readStatus: async () => { n += 1; return {...status(), host: {loadingHidden: false}}; },
    stableSamples: 2, timeoutMs: 5, pollMs: 1, sleep: async () => {}});
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /scene-load-not-ready/);
  assert.ok(n >= 1);
});


test('evaluatePendingClear mirrors PC readPending reason vocabulary', () => {
  assert.equal(evaluatePendingClear({status: status()}).clear, true);
  const loading = {...status(), host: {loadingHidden: false}};
  assert.ok(evaluatePendingClear({status: loading}).reasons.includes('loading-screen'));
  const boot = {...status(), connection: {...status().connection, awaitingInit: true, routeReady: false}};
  assert.ok(evaluatePendingClear({status: boot}).reasons.includes('client-loading'));
  const pending = {...status(), connection: {...status().connection, helloReceived: false, locSeq: 0}};
  assert.ok(evaluatePendingClear({status: pending}).reasons.includes('pending'));
  assert.equal(evaluatePendingClear({status: null}).reasons[0], 'nav');
  assert.ok(evaluatePendingClear({status: status(), host: {journalPhase: 'scene-load-error'}}).reasons.includes('load-failure'));
});

test('waitPendingClear needs stable samples and returns load-failure immediately', async () => {
  const ok = await waitPendingClear({readStatus: async () => status(), stableSamples: 3,
    minStableMs: 0, timeoutMs: 200, pollMs: 1, sleep: async () => {}});
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.samples, 3);
  const blocked = await waitPendingClear({readStatus: async () => ({...status(), host: {loadingHidden: false}}),
    stableSamples: 2, minStableMs: 0, timeoutMs: 5, pollMs: 1, sleep: async () => {}});
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /pending-not-clear:loading-screen/);
  const failed = await waitPendingClear({readStatus: async () => status(),
    readHost: async () => ({journalPhase: 'error'}), stableSamples: 2, minStableMs: 0,
    timeoutMs: 200, pollMs: 1, sleep: async () => {}});
  assert.equal(failed.reason, 'load-failure');
});
