/*
 * Offline tests for flows/face-action.mjs (cancellation-safe injectable flow).
 *
 * All side effects are injected stubs; no game, device, ADB, scrcpy or product
 * source is touched. The suite verifies combined external+timeout cancellation,
 * monotonic same-connection reads, conservative pre-drag freshness, redaction,
 * realm/epoch protocol handling, policy validation, budget clamping, and the
 * separation of primary vs cleanup errors plus the unresolved/tainted channel
 * signal.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {faceToTarget, evaluateFaceRead, validateFaceOptions, DEFAULT_FACE_OPTIONS} from './face-action.mjs';

const π = Math.PI;

const BINDING = {
  environment:'test', deviceAccountAssociation:'verified', sceneOwnership:'verified',
  connectionId:'conn-1', sceneInstance:'scene-1', realm:'prison', epoch:7,
  realmScene:'prison', realmExposed:true, epochExposed:true, realmSceneExposed:true,
  actorId:1001, sceneLocId:'prison', generationToken:'gen-token-1',
};

const SCREEN = {widthPx:2400, heightPx:1080};

function makeSample(over = {}) {
  const targetX = over.targetX ?? 2;
  const targetZ = over.targetZ ?? 0;
  const playerX = over.playerX ?? 0;
  const playerZ = over.playerZ ?? 0;
  const cameraYawRad = over.cameraYawRad === undefined ? 0 : over.cameraYawRad;
  const actorYawRad = over.actorYawRad === undefined ? Math.atan2(targetX - playerX, targetZ - playerZ) : over.actorYawRad;
  const sampleSeq = over.sampleSeq ?? 1;
  const sampleMonoMs = over.sampleMonoMs ?? (over.observedAtMonoMs ?? 100) - 10;
  const observedAtMonoMs = over.observedAtMonoMs ?? sampleMonoMs + 10;
  return {
    ok: over.ok ?? true,
    session: over.session ?? BINDING,
    reach: over.reach ?? 'reachable',
    player: {present:true, alive:true, x:playerX, z:playerZ},
    target: {id:over.targetId ?? 'tattooist', present:true, alive:true, x:targetX, z:targetZ, menuId:over.menuId ?? 'inter:tattooist'},
    cameraYawRad,
    cameraYawSource: over.cameraYawSource ?? 'camera',
    cameraPitchRad: over.cameraPitchRad,
    cameraSourceProof: over.cameraSourceProof,
    actorYawRad,
    screen: over.screen ?? SCREEN,
    safeDragRegion: over.safeDragRegion ?? {x:1400, y:400, w:500, h:200},
    inHudMenu: over.inHudMenu ?? true,
    hudOptions: over.hudOptions ?? [{id:'talk', text:'对话', hold:false}],
    sampleSeq,
    sampleMonoMs,
    observedAtMonoMs,
  };
}

function seqReads(samples, {startSeq = 1, baseMs = 1000, stepMs = 50} = {}) {
  return samples.map((s, i) => makeSample({
    ...s,
    sampleSeq: s.sampleSeq ?? startSeq + i,
    observedAtMonoMs: s.observedAtMonoMs ?? baseMs + i * stepMs + 10,
    sampleMonoMs: s.sampleMonoMs ?? baseMs + i * stepMs,
  }));
}

function makeDeps({reads, clock, drag, release, record, signal} = {}) {
  let idx = 0;
  return {
    read: async ({signal}) => reads[idx++],
    touch: {
      drag: drag ?? (async (spec, {signal}) => ({delivered:true, released:true})),
      release: release ?? (async () => ({released:true})),
    },
    clock: clock ?? (() => 0),
    record: record ?? (async () => {}),
    signal,
  };
}

test('evaluateFaceRead derives device age from monotonic clock', () => {
  const r = evaluateFaceRead(makeSample({sampleMonoMs:100, observedAtMonoMs:140}));
  assert.equal(r.deviceAgeMsUpper, 40);
  assert.equal(r.session.realm, 'prison');
  assert.equal(r.cameraYawSource, 'camera');
});

test('evaluateFaceRead accepts legal realm null and realmEpoch 0', () => {
  const s = {...BINDING, realm:null, epoch:0, realmScene:null};
  const r = evaluateFaceRead(makeSample({session:s}));
  assert.equal(r.session.realm, null);
  assert.equal(r.session.epoch, 0);
  assert.equal(r.session.realmScene, null);
});

test('evaluateFaceRead fails closed on missing realm key and invalid realm epoch', () => {
  assert.throws(() => evaluateFaceRead(makeSample({session:{...BINDING, realmExposed:false}})), /face-realm-binding-missing/);
  assert.throws(() => evaluateFaceRead(makeSample({session:{...BINDING, epoch:-1}})), /face-realm-binding-invalid/);
});

test('evaluateFaceRead rejects actor/char-yaw fallback for camera yaw', () => {
  assert.throws(() => evaluateFaceRead(makeSample({cameraYawSource:'charYaw'})), /face-camera-yaw-source-unverified/);
  assert.throws(() => evaluateFaceRead(makeSample({cameraYawRad:null})), /face-camera-yaw-unavailable/);
});

test('evaluateFaceRead fails closed on stale, missing, or backward sample clock', () => {
  assert.throws(() => evaluateFaceRead(makeSample({sampleMonoMs:100, observedAtMonoMs:1400})), /face-read-stale/);
  assert.throws(() => evaluateFaceRead(makeSample({sampleSeq:-1})), /face-sample-clock-missing/);
  assert.throws(() => evaluateFaceRead(makeSample({sampleMonoMs:200, observedAtMonoMs:100})), /face-sample-clock-backwards/);
});

test('validateFaceOptions rejects non-finite, zero, and negative budgets', () => {
  assert.throws(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, maxAgeMs:0}), /face-options-invalid/);
  assert.throws(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, maxAgeMs:-1}), /face-options-invalid/);
  assert.throws(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, maxSteps:0}), /face-options-invalid/);
  assert.throws(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, maxSteps:1.5}), /face-options-invalid/);
  assert.throws(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, dragTimeoutMs:Number.NaN}), /face-options-invalid/);
  assert.doesNotThrow(() => validateFaceOptions({...DEFAULT_FACE_OPTIONS, maxAgeMs:1250}));
});

test('faces a target across +/-pi and reports camera+actor aligned without any drag', async () => {
  const reads = seqReads([{targetX:-0.01, targetZ:-1, cameraYawRad:π - 0.02, actorYawRad:π - 0.02}]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0}));
  assert.equal(out.ok, true);
  assert.equal(out.cameraAligned, true);
  assert.equal(out.actorAligned, true);
  assert.equal(out.steps, 0);
  assert.equal(out.cleanup.unresolved, false);
});

test('calibrates once then corrects camera and body through bounded drags with monotonic reads', async () => {
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.1, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.35, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:π/2},
  ]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag:async(s,{signal})=>({delivered:true,released:true})}));
  assert.equal(out.ok, true);
  assert.ok(out.steps >= 1);
  assert.ok(out.gainRadPerPx > 0);
  assert.equal(out.binding.bindingTag.length, 16);
});

test('adaptive gain recovers from underestimated calibration instead of oscillating to step limit', async () => {
  // Calibration drag (40px) moves only 0.04 rad (estimated gain 0.001/px) while
  // real drags move 0.003/px. Fixed-gain steps would alternate ±maxStepPx and
  // hit face-step-limit; re-estimating from observed deltas converges.
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:1.27, actorYawRad:π/2},
    {targetX:2, targetZ:0, cameraYawRad:1.31, actorYawRad:π/2},
    {targetX:2, targetZ:0, cameraYawRad:1.76, actorYawRad:π/2},
    {targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:π/2},
  ]);
  const out = await faceToTarget({...makeDeps({reads, clock:()=>0, drag:async()=>({delivered:true, released:true})}),
    options:{maxStepPx:150, calibrationDragPx:40, maxSteps:8, maxTotalDragPx:600}});
  assert.equal(out.ok, true, JSON.stringify(out.primary));
  assert.ok(out.steps <= 4);
  assert.ok(Math.abs(out.gainRadPerPx - 0.003) < 0.0002);
});

test('rejects non-increasing sample seq and device clock across reads', async () => {
  const reads = [
    makeSample({targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0, sampleSeq:10, sampleMonoMs:1000, observedAtMonoMs:1010}),
    makeSample({targetX:2, targetZ:0, cameraYawRad:0.1, actorYawRad:0, sampleSeq:10, sampleMonoMs:1050, observedAtMonoMs:1060}),
  ];
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag:async(s,{signal})=>({delivered:true,released:true})}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-read-seq-not-increasing/);
});

test('direction reversal after calibration is oracle-invalid and never fabricates success', async () => {
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.1, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:-0.05, actorYawRad:0},
  ]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag:async(s,{signal})=>({delivered:true,released:true})}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-direction-reversed/);
});

test('invalid gain (camera did not move) stops with oracle-invalid', async () => {
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
  ]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag:async(s,{signal})=>({delivered:true,released:true})}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-gain-invalid/);
});

test('identity or generation change after start is oracle-invalid', async () => {
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.1, actorYawRad:0, session:{...BINDING, generationToken:'gen-token-2'}},
  ]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag:async(s,{signal})=>({delivered:true,released:true})}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-binding-changed/);
});

test('missing actor yaw can never be reported as facing success', async () => {
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:null}]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0}));
  assert.equal(out.ok, false);
  assert.match(out.reason, /face-actor-yaw-unavailable/);
  assert.equal(out.actorAligned, null);
});

test('menu presence is reported but cannot replace live reach', async () => {
  const reads = seqReads([{reach:'blocked', inHudMenu:true}]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-target-not-live-reachable/);
});

test('external abort before any drag stops and still releases touch', async () => {
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  let released = false;
  const ac = new AbortController();
  ac.abort();
  const out = await faceToTarget(makeDeps({
    reads, clock:()=>0, signal:ac.signal,
    drag:async(s,{signal})=>({delivered:true,released:true}),
    release:async()=>{released=true; return {released:true};},
  }));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-aborted/);
  assert.equal(released, true);
  assert.equal(out.steps, 0);
});

test('external abort during an in-flight drag propagates promptly and forbids new action', async () => {
  let aborted = false;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const drag = (spec, {signal}) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { aborted = true; resolve({delivered:false, released:false}); });
  });
  const ac = new AbortController();
  const run = faceToTarget(makeDeps({reads, clock:()=>0, drag, signal:ac.signal}));
  setTimeout(() => ac.abort(), 10);
  const out = await run;
  assert.equal(out.ok, false);
  assert.equal(aborted, true);
  assert.match(out.primary.reason, /face-aborted/);
  assert.equal(out.steps, 0);
  assert.equal(out.cleanup.unresolved, true);
});

test('drag timeout aborts, waits bounded, fails unsettled, and latches unresolved channel', async () => {
  let aborted = false;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const drag = (spec, {signal}) => new Promise((resolve) => {
    signal.addEventListener('abort', () => { aborted = true; });
  });
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag}));
  assert.equal(out.ok, false);
  assert.equal(aborted, true);
  assert.match(out.primary.reason, /face-drag-unsettled/);
  assert.equal(out.cleanup.unresolved, true);
  assert.equal(out.steps, 0);
});

test('a drag that settles late after abort is a hard failure and latches tainted channel', async () => {
  let aborted = false;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const drag = (spec, {signal}) => new Promise((resolve) => {
    signal.addEventListener('abort', () => {
      aborted = true;
      setTimeout(() => resolve({delivered:true, released:true}), 5);
    });
  });
  const out = await faceToTarget({...makeDeps({reads, clock:()=>0, drag}), options:{dragTimeoutMs:1, dragSettleGraceMs:50}});
  assert.equal(out.ok, false);
  assert.equal(aborted, true);
  assert.match(out.primary.reason, /face-drag-cancelled-late/);
  assert.equal(out.cleanup.unresolved, true);
});

test('a signal-ignoring drag stand-in is explicitly unresolved, no hard guarantee claimed', async () => {
  let aborted = false;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const drag = (spec, {signal}) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); });
  const ac = new AbortController();
  const run = faceToTarget({...makeDeps({reads, clock:()=>0, drag, signal:ac.signal}), options:{dragTimeoutMs:1000, dragSettleGraceMs:20}});
  setTimeout(() => ac.abort(), 5);
  const out = await run;
  assert.equal(out.ok, false);
  assert.equal(aborted, true);
  assert.match(out.primary.reason, /face-aborted/);
  assert.equal(out.cleanup.unresolved, true);
  assert.equal(out.cleanup.released, true);
});

test('drag that reports not-released is input-invalid', async () => {
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const drag = async (s, {signal}) => ({delivered:true, released:false});
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, drag}));
  assert.equal(out.ok, false);
  assert.match(out.primary.reason, /face-drag-unverified/);
});

test('remaining pixel budget clamps each drag and forbids overshoot', async () => {
  const drags = [];
  const reads = seqReads([
    {targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.1, actorYawRad:0},
    {targetX:2, targetZ:0, cameraYawRad:0.2, actorYawRad:0},
  ]);
  const drag = async (spec, {signal}) => { drags.push(spec.dxPx); return {delivered:true, released:true}; };
  const out = await faceToTarget({...makeDeps({reads, clock:()=>0, drag}), options:{maxTotalDragPx:60, calibrationDragPx:40, maxStepPx:100}});
  assert.equal(out.ok, false);
  assert.ok(drags.every(d => Math.abs(d) <= 60));
  assert.ok(out.totalDragPx <= 60);
});

test('record failure during the action phase stops further drags', async () => {
  let drags = 0;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0}]);
  const out = await faceToTarget(makeDeps({
    reads, clock:()=>0,
    drag:async(s,{signal})=>{drags++; return {delivered:true, released:true};},
    record:async()=>{throw new Error('env-block: face-record-timeout');},
  }));
  assert.equal(out.ok, false);
  assert.equal(drags, 0);
  assert.match(out.primary.reason, /face-record-timeout/);
});

test('pre-drag freshness uses host elapsed + transport upper bound, not just device sample age', async () => {
  const reads = [makeSample({targetX:2, targetZ:0, cameraYawRad:0, actorYawRad:0, sampleMonoMs:100, observedAtMonoMs:110})];
  let host = 0;
  let idx = 0;
  let drags = 0;
  let recordCalls = 0;
  const deps = {
    read: async () => reads[idx++],
    touch: {drag:async(s,{signal})=>{drags++; return {delivered:true, released:true};}, release:async()=>({released:true})},
    clock: () => host,
    record: async () => { recordCalls++; if (recordCalls === 1) host = 5000; },
  };
  const out = await faceToTarget(deps);
  assert.equal(out.ok, false);
  assert.equal(drags, 0);
  assert.match(out.primary.reason, /face-read-stale-before-drag/);
});

test('release failure is reported separately from primary and overrides success', async () => {
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:π/2}]);
  const out = await faceToTarget(makeDeps({reads, clock:()=>0, release:async()=>{throw new Error('input-invalid: face-release-timeout');}}));
  assert.equal(out.ok, false);
  assert.equal(out.facingVerified, false);
  assert.equal(out.primary.reason, null);
  assert.match(out.cleanup.reason, /face-release-timeout/);
});

test('cleanup record failure is kept in cleanup evidenceError without masking primary', async () => {
  let calls = 0;
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:π/2}]);
  const out = await faceToTarget(makeDeps({
    reads, clock:()=>0,
    record: async () => { calls++; if (calls >= 2) throw new Error('env-block: face-record-timeout'); },
  }));
  assert.equal(out.primary.reason, null);
  assert.match(out.cleanup.evidenceError, /face-record-timeout/);
  assert.equal(out.cleanup.released, true);
  assert.equal(out.ok, false);
});

test('events never contain raw connection identifiers', async () => {
  const events = [];
  const reads = seqReads([{targetX:2, targetZ:0, cameraYawRad:π/2, actorYawRad:π/2}]);
  await faceToTarget(makeDeps({reads, clock:()=>0, record:async e => events.push(e)}));
  assert.ok(events.length > 0);
  for (const e of events) {
    const json = JSON.stringify(e);
    assert.ok(!json.includes('conn-1'));
    assert.ok(!json.includes('scene-1'));
    assert.ok(!json.includes('gen-token-1'));
    assert.ok(!json.includes('prison'));
  }
  assert.match(events[0].bindingTag, /^[0-9a-f]{16}$/);
});

test('camera-observed provenance is accepted only when fallback pitch 0 is excluded', () => {
  const observed = makeSample({
    cameraYawSource: 'camera-observed', cameraPitchRad: 0.2,
    cameraSourceProof: {verified: true, method: 'nonzero-camera-pitch', camPitch: 0.2, fallbackPitch: 0},
  });
  const ok = evaluateFaceRead(observed);
  assert.equal(ok.cameraYawSource, 'camera-observed');
  assert.equal(ok.cameraPitchRad, 0.2);
  assert.equal(ok.cameraSourceProof.verified, true);
  assert.equal(ok.cameraSourceProof.method, 'nonzero-camera-pitch');
  const fallbackPitch = makeSample({
    cameraYawSource: 'camera-observed', cameraPitchRad: 0,
    cameraSourceProof: {verified: true, method: 'nonzero-camera-pitch', camPitch: 0, fallbackPitch: 0},
  });
  assert.throws(() => evaluateFaceRead(fallbackPitch), /face-camera-yaw-source-unverified/);
  assert.throws(() => evaluateFaceRead(makeSample({cameraYawSource: 'camera-observed', cameraPitchRad: 0.2})),
    /face-camera-yaw-source-unverified/);
  assert.throws(() => evaluateFaceRead(makeSample({cameraYawSource: 'body', cameraPitchRad: 0.2})),
    /face-camera-yaw-source-unverified/);
  const mismatch = makeSample({
    cameraYawSource: 'camera-observed', cameraPitchRad: 0.2,
    cameraSourceProof: {verified: true, method: 'nonzero-camera-pitch', camPitch: 0.3, fallbackPitch: 0},
  });
  assert.throws(() => evaluateFaceRead(mismatch), /face-camera-yaw-source-unverified/);
});
