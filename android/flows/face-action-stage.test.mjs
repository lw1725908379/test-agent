/**
 * Offline tests for flows/face-action-stage.mjs: shared surface probe/safe
 * region interface and injected face stage execution (happy path, blocked
 * surface, viewport/read/observe/record/hook failures, wrong account).
 * No device, socket, forward or network is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACE_STAGE_OPTIONS, FACE_STAGE_MAX_STEP_PX, FACE_STAGE_MAX_CANDIDATES, buildFaceSurfaceProbe, evaluateFaceSurface,
  normalizeFaceStageError, faceStageStatusFromReason, runFaceActionStage,
} from './face-action-stage.mjs';

const openid = 'face-stage-account-01';
const screen = {widthPx: 2376, heightPx: 1080};
const dpr = 3;

/** Build a raw QA triple with current camera/body yaw and stand reachability. */
function rawTriple({camYaw = 0, charYaw = 0, camPitch = 0.2, account = openid, viewport = {cssW: 792, cssH: 360, dpr: 3}} = {}) {
  return {
    rawHost: {ok: true, agents: [{hostKind: 'hybrid-scene', agentId: 'agent-stage', ageMs: 40}],
      journalPhase: 'scene', journalOwner: 'scene'},
    rawStatus: {
      ok: true,
      host: {kind: 'hybrid-scene', hybrid: {mode: 'online', host3dWorldReady: true}, viewport, loadingHidden: true},
      connection: {hasServer: true, remote: true, openid: account, realmId: null, realmEpoch: 0,
        realmScene: 'prison', wireEpoch: 2, initLoadGen: 1, locSeq: 1, routeReady: true,
        awaitingInit: false, helloReceived: true},
      scene: {locId: 'prison', locKind: 'prison'},
      player: {id: 1, alive: true, grounded: true, x: 0, y: 8.4, z: 0, speed2d: 0,
        camYaw, camPitch, freeLookEyeYaw: 0, charYaw},
    },
    rawStand: {
      ok: true, found: true,
      target: {id: 'tattooist', label: '烙印经纪人', x: 2, y: 8.5, z: 0, yaw: 0, radius: 2.8},
      tpCheck: {canInteract: true, blockReason: null, inHudMenu: true,
        hudOptions: [{id: 'speak', text: '交谈', hold: false, blocked: null}]},
    },
  };
}

/** Build a CDP surface observation whose candidate probes are all clear. */
function clearSurface(maxStepPx) {
  const probe = buildFaceSurfaceProbe({screen, dpr, maxStepPx});
  return {
    ok: true,
    origin: 'https://rn-ui.local',
    viewport: {cssW: 792, cssH: 360, dpr},
    controls: [{tag: 'BUTTON', dataTctl: 'jump', component: null, text: '跳', rect: {x: 700, y: 230, w: 44, h: 44}}],
    hits: probe.points.map(point => ({
      x: point.x, y: point.y, label: point.label,
      tag: 'DIV', dataTctl: null, component: 'touch-pad-controls',
      className: 'touch-layer field-controls', insideButton: false, insideInteract: false, insideDialogue: false,
    })),
  };
}

/** Create a deterministic happy-path harness with a fake physically responding camera/body. */
function makeHarness({gain = -0.0025, surface = null, raw = rawTriple(), failRead = false, observeError = null,
  recordErrorAt = -1, hookError = false} = {}) {
  let now = 1000;
  let yaw = raw.rawStatus.player.camYaw;
  const events = [], reads = [], drags = [], states = [];
  let releaseCalls = 0, recordCalls = 0;
  const currentRaw = () => {
    const next = structuredClone(raw);
    next.rawStatus.player.camYaw = yaw;
    next.rawStatus.player.charYaw = yaw;
    return next;
  };
  const readRaw = async () => {
    now += 3;
    if (failRead) throw new Error('qa-http-500');
    return currentRaw();
  };
  const observeSurface = async ({maxStepPx}) => {
    now += 2;
    if (observeError) throw observeError;
    return surface ?? clearSurface(maxStepPx);
  };
  const touch = {
    async drag(spec) {
      now += 70;
      drags.push({...spec});
      yaw += (spec.dxPx ?? 0) * gain;
      return {delivered: true, released: true, cancelled: false, touchRequests: 6, method: 'fake-drag'};
    },
    async release() {
      releaseCalls += 1;
      return {released: true, alreadyReleased: releaseCalls > 1};
    },
  };
  const record = async event => {
    recordCalls += 1;
    if (recordCalls === recordErrorAt) throw new Error('disk-full');
    events.push({...event});
  };
  const onRead = async entry => { reads.push(entry); };
  const onState = async (name, context) => {
    if (hookError) throw new Error('hook-boom');
    states.push({name, context});
  };
  const base = {
    readRaw, observeSurface, touch, clock: () => now, record, onRead, onState,
    screen, expectedOpenid: openid, environmentVerified: true,
  };
  return {base, events, reads, drags, states, currentRaw,
    get releaseCalls() { return releaseCalls; }, get yaw() { return yaw; }};
}

test('surface probe converts physical candidates to CSS points with bounded candidate count', () => {
  const probe = buildFaceSurfaceProbe({screen, dpr, maxStepPx: 150});
  assert.equal(probe.ok, true);
  assert.ok(probe.candidates.length > 0 && probe.candidates.length <= FACE_STAGE_MAX_CANDIDATES);
  assert.equal(probe.points.length, probe.candidates.length * 4);
  for (const point of probe.points) {
    assert.ok(Number.isInteger(point.x) && point.x >= 0 && point.x < 792);
    assert.ok(Number.isInteger(point.y) && point.y >= 0 && point.y < 360);
    assert.equal(point.x, Math.round(point.px / dpr));
  }
  const capped = buildFaceSurfaceProbe({screen, dpr, maxStepPx: 150, maxCandidates: 3});
  assert.equal(capped.candidates.length, 3);
  assert.throws(() => buildFaceSurfaceProbe({screen: {widthPx: 1080, heightPx: 2376}, dpr}),
    /face-stage-arguments-invalid/);
  assert.throws(() => buildFaceSurfaceProbe({screen, dpr: 0}), /face-stage-arguments-invalid/);
  assert.throws(() => buildFaceSurfaceProbe({screen, dpr, maxCandidates: 9}), /face-stage-arguments-invalid/);
});

test('surface evaluation selects the first clear right-half region and rejects blocked or mismatched surfaces', () => {
  const surface = clearSurface(FACE_STAGE_MAX_STEP_PX);
  const evaluated = evaluateFaceSurface({surface, screen, dpr, maxStepPx: FACE_STAGE_MAX_STEP_PX});
  assert.equal(evaluated.ok, true);
  assert.ok(evaluated.region.x >= screen.widthPx / 2);
  assert.equal(evaluated.probe.length, 4);
  assert.ok(evaluated.probe.every(item => item.insideButton === false));
  assert.equal(evaluated.origin, 'https://rn-ui.local');

  const blocked = {...surface, hits: surface.hits.map(hit => ({...hit, insideButton: true, dataTctl: 'jump'}))};
  const blockedEval = evaluateFaceSurface({surface: blocked, screen, dpr, maxStepPx: FACE_STAGE_MAX_STEP_PX});
  assert.equal(blockedEval.ok, false);
  assert.equal(blockedEval.reason, 'oracle-invalid: face-safe-region-unavailable');

  const mismatched = {...surface, viewport: {cssW: 600, cssH: 360, dpr}};
  const mismatchEval = evaluateFaceSurface({surface: mismatched, screen, dpr, maxStepPx: FACE_STAGE_MAX_STEP_PX});
  assert.equal(mismatchEval.ok, false);
  assert.equal(mismatchEval.reason, 'oracle-invalid: face-viewport-unverified');

  assert.equal(evaluateFaceSurface({surface: null, screen, dpr}).reason, 'oracle-invalid: face-surface-unavailable');
});

test('runFaceActionStage calibrates and drags to face the target through injected touch, recording evidence', async () => {
  const h = makeHarness();
  const out = await runFaceActionStage(h.base);
  assert.equal(out.ok, true);
  assert.equal(out.status, 'facing-verified');
  assert.equal(out.reason, null);
  assert.equal(out.surface.ok, true);
  assert.equal(out.surface.origin, 'https://rn-ui.local');
  assert.ok(out.surface.region.x >= screen.widthPx / 2);
  assert.equal(out.options.maxStepPx, 150);
  assert.equal(out.flow.ok, true);
  assert.equal(out.flow.facingVerified, true);
  assert.equal(out.flow.cameraAligned, true);
  assert.equal(out.flow.actorAligned, true);
  assert.equal(out.flow.calibration.dxPx, 40);
  assert.ok(out.flow.steps >= 2);
  assert.equal(h.drags.length, out.flow.steps);
  assert.ok(h.drags.every(spec => spec.x >= screen.widthPx / 2 && spec.y > 0 && spec.dyPx === 0));
  assert.ok(out.flow.cameraErrorRad > -0.08 && out.flow.cameraErrorRad < 0.08);
  assert.ok(Math.abs(h.yaw - Math.PI / 2) < 0.08);
  assert.equal(out.flow.cleanup.released, true);
  assert.equal(out.flow.cleanup.unresolved, false);
  assert.ok(h.releaseCalls >= 1);
  assert.equal(out.reads, h.reads.length);
  assert.ok(h.reads.length >= 2);
  assert.equal(h.reads[0].sample.cameraYawSource, 'camera-observed');
  assert.equal(h.reads[0].sample.cameraSourceProof.verified, true);
  assert.equal(h.states.length, 1);
  assert.equal(h.states[0].name, 'face-verified');
  assert.equal(h.events[0].type, 'face-stage-surface');
  assert.ok(h.events.some(event => event.type === 'face-start'));
  assert.ok(h.events.some(event => event.type === 'face-calibrate'));
  assert.ok(h.events.some(event => event.type === 'face-release'));
  assert.equal(JSON.stringify(h.reads).includes(openid), false);
});

test('runFaceActionStage fails closed before any touch when no clear region exists or observation fails', async () => {
  const surface = clearSurface(FACE_STAGE_MAX_STEP_PX);
  const blocked = {...surface, hits: surface.hits.map(hit => ({...hit, insideInteract: true}))};
  const h1 = makeHarness({surface: blocked});
  const out = await runFaceActionStage(h1.base);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'oracle-invalid: face-safe-region-unavailable');
  assert.equal(out.status, 'oracle-invalid');
  assert.equal(out.flow, null);
  assert.equal(h1.drags.length, 0);
  assert.equal(h1.releaseCalls, 0);
  assert.equal(h1.states.length, 0);
  assert.equal(h1.events.length, 0);

  const h2 = makeHarness({observeError: new Error('cdp-closed')});
  await assert.rejects(runFaceActionStage(h2.base), /env-block: face-surface-observe-failed/);
  assert.equal(h2.drags.length, 0);

  const canonical = makeHarness({observeError: new Error('oracle-invalid: cdp-target-changed')});
  await assert.rejects(runFaceActionStage(canonical.base), /oracle-invalid: cdp-target-changed/);
});

test('runFaceActionStage rejects invalid arguments, bad viewport and read failures before touch', async () => {
  const h = makeHarness();
  await assert.rejects(runFaceActionStage({...h.base, readRaw: null}), /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, touch: {drag: async () => ({})}}), /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, touch: null}), /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, screen: {widthPx: 1080, heightPx: 2376}}),
    /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, transportUpperMs: 0}),
    /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, onRead: 'bad'}), /env-block: face-stage-arguments-invalid/);
  await assert.rejects(runFaceActionStage({...h.base, options: {maxStepPx: 0}}),
    /env-block: face-stage-arguments-invalid/);

  const badViewport = makeHarness({raw: rawTriple({viewport: {cssW: 0, cssH: 0, dpr: 0}})});
  await assert.rejects(runFaceActionStage(badViewport.base), /oracle-invalid: face-viewport-unverified/);
  assert.equal(badViewport.drags.length, 0);

  const failedRead = makeHarness({failRead: true});
  await assert.rejects(runFaceActionStage(failedRead.base), /oracle-invalid: face-read-unavailable/);
  assert.equal(failedRead.drags.length, 0);
});

test('runFaceActionStage stops before drag on wrong account and on surface record failure', async () => {
  const wrongAccount = makeHarness({raw: rawTriple({account: 'another-account'})});
  const out = await runFaceActionStage(wrongAccount.base);
  assert.equal(out.ok, false);
  assert.equal(out.status, 'failed');
  assert.match(out.reason, /face-session-unverified/);
  assert.equal(wrongAccount.drags.length, 0);
  assert.equal(wrongAccount.releaseCalls, 1);
  assert.equal(wrongAccount.states.length, 1);
  assert.equal(wrongAccount.states[0].name, 'face-failed');

  const recordFail = makeHarness({recordErrorAt: 1});
  await assert.rejects(runFaceActionStage(recordFail.base), /env-block: face-stage-record-failed/);
  assert.equal(recordFail.drags.length, 0);
});

test('runFaceActionStage propagates hook failure and normalizes reason helpers', async () => {
  const hookFail = makeHarness({hookError: true});
  await assert.rejects(runFaceActionStage(hookFail.base), /env-block: face-stage-hook-failed/);
  assert.ok(hookFail.drags.length >= 1);
  assert.equal(normalizeFaceStageError(new Error('face-safe-region-unavailable'), 'env-block: x').message,
    'oracle-invalid: face-safe-region-unavailable');
  assert.equal(normalizeFaceStageError(new Error('boom'), 'env-block: fallback').message, 'env-block: fallback');
  assert.equal(faceStageStatusFromReason('data-precondition: face-target-not-live-reachable'), 'data-precondition');
  assert.equal(faceStageStatusFromReason('weird'), 'failed');
  assert.equal(FACE_STAGE_OPTIONS.maxStepPx, 150);
});
