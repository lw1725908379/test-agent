/**
 * Offline tests for device/face-adapter.mjs: same-session QA sample
 * normalization, camera provenance fallback exclusion, reach/target/account
 * failures, safe drag-region selection and read-only CDP expression checks.
 * No device or network is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFaceReadSample, summarizeFaceQa, chooseSafeDragRegion, buildFaceRegionCandidates,
  buildFaceTouchSurfaceExpression, buildRouteFaceStand, FACE_ROUTE_TARGET_ID,
} from './face-adapter.mjs';
import {evaluateFaceRead} from '../flows/face-action.mjs';

const openid = 'face-test-account-01';
const screen = {widthPx: 2376, heightPx: 1080};
const safeDragRegion = {x: 1450, y: 360, w: 320, h: 110};
const rawHost = (over = {}) => ({ok: true, agents: [{hostKind: 'hybrid-scene', agentId: 'agent-1', ageMs: 100}],
  journalPhase: 'scene', journalOwner: 'scene', ...over});
const rawStatus = (over = {}) => ({
  ok: true,
  host: {kind: 'hybrid-scene', hybrid: {mode: 'online', host3dWorldReady: true}, viewport: {cssW: 792, cssH: 360, dpr: 3}, loadingHidden: true},
  connection: {hasServer: true, remote: true, openid, realmId: null, realmEpoch: 0, realmScene: 'prison',
    wireEpoch: 2, initLoadGen: 1, locSeq: 1, routeReady: true, awaitingInit: false, helloReceived: true},
  scene: {locId: 'prison', locKind: 'prison'},
  player: {id: 1, alive: true, grounded: true, x: 64.183, y: 8.4, z: 18.426, speed2d: 0,
    camYaw: 1.5708, camPitch: 0.2, freeLookEyeYaw: 0, charYaw: 1.5708,
    stick: {active: false, phase: 'up', moveX: 0, moveY: 0, sprint: false, stopped: true}},
  ...over,
});
const rawStand = (over = {}) => ({
  ok: true, found: true,
  target: {id: 'tattooist', label: '烙印经纪人', x: 64, y: 8.5, z: 17, yaw: 0, radius: 2.8},
  stand: {x: 64, y: 8.4, z: 17.95, faceYaw: 3.1416, source: 'navFallback', pathReachableFromPlayer: true},
  tpCheck: {playerX: 64.183, playerY: 8.4, playerZ: 18.426, dist2d: 1.437, canInteract: true,
    blockReason: null, inHudMenu: true, hudOptions: [{id: 'speak', text: '交谈', hold: false, blocked: null}]},
  ...over,
});
const sample = (over = {}) => buildFaceReadSample({
  rawHost: rawHost(), rawStatus: rawStatus(), rawStand: rawStand(),
  expectedOpenid: openid, environmentVerified: true, screen, safeDragRegion,
  sampleSeq: 1, sampleMonoMs: 1000, observedAtMonoMs: 1050, ...over,
});

test('buildFaceReadSample binds session, target/reach, clock and observed camera provenance', () => {
  const s = sample();
  assert.equal(s.ok, true);
  assert.equal(s.session.environment, 'test');
  assert.equal(s.session.deviceAccountAssociation, 'verified');
  assert.equal(s.session.sceneOwnership, 'verified');
  assert.equal(s.session.connectionId, 'wire:2:init:1:loc:1');
  assert.equal(s.session.realm, null);
  assert.equal(s.session.epoch, 0);
  assert.equal(s.session.realmScene, 'prison');
  assert.equal(s.session.realmExposed, true);
  assert.equal(s.session.epochExposed, true);
  assert.equal(s.session.realmSceneExposed, true);
  assert.equal(s.session.actorId, 1);
  assert.equal(s.session.sceneLocId, 'prison');
  assert.equal(s.reach, 'reachable');
  assert.deepEqual(s.player, {present: true, alive: true, x: 64.183, z: 18.426});
  assert.deepEqual(s.target, {id: 'tattooist', present: true, alive: true, x: 64, z: 17, menuId: 'inter:tattooist'});
  assert.equal(s.cameraYawRad, 1.5708);
  assert.equal(s.actorYawRad, 1.5708);
  assert.equal(s.cameraPitchRad, 0.2);
  assert.equal(s.cameraYawSource, 'camera-observed');
  assert.equal(s.cameraSourceProof.verified, true);
  assert.equal(s.cameraSourceProof.method, 'nonzero-camera-pitch');
  assert.equal(s.inHudMenu, true);
  assert.deepEqual(s.hudOptions, [{id: 'speak', text: '交谈', hold: false}]);
  assert.equal(s.sampleSeq, 1);
  assert.equal(s.sampleMonoMs, 1000);
  assert.equal(s.observedAtMonoMs, 1050);
  const evaluated = evaluateFaceRead(s);
  assert.equal(evaluated.ok, true);
  assert.equal(evaluated.cameraYawSource, 'camera-observed');
  assert.equal(evaluated.cameraSourceProof.verified, true);
  assert.equal(JSON.stringify(s).includes(openid), false, 'raw openid never copied');
});

test('wrong account, missing realm keys, ambiguous agent or non-test environment fail closed', () => {
  const wrong = sample({expectedOpenid: 'another-account'});
  assert.equal(wrong.session.deviceAccountAssociation, 'unverified');
  assert.equal(wrong.session.sceneOwnership, 'unverified');
  assert.throws(() => evaluateFaceRead(wrong), /face-session-unverified/);

  const noRealmKey = rawStatus();
  delete noRealmKey.connection.realmEpoch;
  const noRealm = sample({rawStatus: noRealmKey});
  assert.equal(noRealm.session.realmExposed, false);
  assert.throws(() => evaluateFaceRead(noRealm), /face-realm-binding-missing/);

  const twoAgents = rawHost({agents: [{hostKind: 'hybrid-scene', agentId: 'a', ageMs: 10}, {hostKind: 'hybrid-scene', agentId: 'b', ageMs: 20}]});
  const ambiguous = sample({rawHost: twoAgents});
  assert.equal(ambiguous.session.sceneOwnership, 'unverified');
  assert.throws(() => evaluateFaceRead(ambiguous), /face-session-unverified/);

  const env = sample({environmentVerified: false});
  assert.equal(env.session.environment, 'unverified');
  assert.throws(() => evaluateFaceRead(env), /face-session-unverified/);

  const notReady = rawStatus();
  notReady.connection.awaitingInit = true;
  const stale = sample({rawStatus: notReady});
  assert.equal(stale.session.sceneOwnership, 'unverified');
  assert.throws(() => evaluateFaceRead(stale), /face-session-unverified/);
});

test('camera fallback is rejected when camera pitch is zero or missing', () => {
  const zeroPitch = rawStatus();
  zeroPitch.player.camPitch = 0;
  const zero = sample({rawStatus: zeroPitch});
  assert.equal(zero.cameraYawSource, 'unverified');
  assert.equal(zero.cameraSourceProof, null);
  assert.throws(() => evaluateFaceRead(zero), /face-camera-yaw-source-unverified/);

  const missingPitch = rawStatus();
  delete missingPitch.player.camPitch;
  const missing = sample({rawStatus: missingPitch});
  assert.equal(missing.cameraYawSource, 'unverified');
  assert.throws(() => evaluateFaceRead(missing), /face-camera-yaw-source-unverified/);
});

test('reach and target failures are data-precondition/oracle-invalid rather than accepted', () => {
  const blockedStand = rawStand({tpCheck: {...rawStand().tpCheck, canInteract: false, blockReason: '离目标太远'}});
  const blocked = sample({rawStand: blockedStand});
  assert.equal(blocked.reach, 'blocked');
  assert.throws(() => evaluateFaceRead(blocked), /face-target-not-live-reachable/);

  const missingStand = rawStand({found: false, target: null});
  const missing = sample({rawStand: missingStand});
  assert.equal(missing.reach, 'missing');
  assert.equal(missing.target.present, false);
  assert.throws(() => evaluateFaceRead(missing), /face-target-not-live-reachable/);

  const unavailable = sample({rawStand: {ok: false}});
  assert.equal(unavailable.reach, 'unavailable');
  assert.throws(() => evaluateFaceRead(unavailable), /face-target-not-live-reachable/);

  const wrongTarget = rawStand({target: {...rawStand().target, id: 'prison_spit'}});
  const wrong = sample({rawStand: wrongTarget});
  assert.equal(wrong.reach, 'reachable');
  assert.equal(wrong.target.present, false);
  assert.throws(() => evaluateFaceRead(wrong), /face-target-missing/);

  const badStatus = sample({rawStatus: {ok: false}});
  assert.equal(badStatus.ok, false);
  assert.throws(() => evaluateFaceRead(badStatus), /face-read-unavailable/);
});

test('targetId supports exit_e and synthetic route lookahead without HUD menu', () => {
  const exitStand = rawStand({
    target: {id: 'exit_e', menuId: 'inter:exit_e', label: '快艇码头', x: 87.2, y: 2.32, z: 36.4, radius: 2.8},
    tpCheck: {...rawStand().tpCheck, canInteract: true, inHudMenu: false, blockReason: null},
  });
  const exitSample = sample({rawStand: exitStand, targetId: 'exit_e'});
  assert.equal(exitSample.reach, 'reachable');
  assert.equal(exitSample.target.present, true);
  assert.equal(exitSample.target.id, 'exit_e');
  assert.deepEqual({x: exitSample.target.x, z: exitSample.target.z}, {x: 87.2, z: 36.4});
  assert.equal(exitSample.target.menuId, 'inter:exit_e');
  const evaluatedExit = evaluateFaceRead(exitSample);
  assert.equal(evaluatedExit.ok, true);
  assert.equal(evaluatedExit.target.id, 'exit_e');
  const defaultTarget = sample({rawStand: exitStand});
  assert.equal(defaultTarget.reach, 'reachable');
  assert.equal(defaultTarget.target.present, false);
  assert.throws(() => evaluateFaceRead(defaultTarget), /face-target-missing/);

  const routeStand = buildRouteFaceStand({x: 0, z: 2});
  assert.equal(routeStand.ok, true);
  const routeSample = sample({rawStand: routeStand, targetId: FACE_ROUTE_TARGET_ID});
  assert.equal(routeSample.reach, 'reachable');
  assert.equal(routeSample.target.present, true);
  assert.equal(routeSample.target.id, FACE_ROUTE_TARGET_ID);
  assert.equal(routeSample.target.menuId, null);
  assert.equal(routeSample.inHudMenu, false);
  assert.equal(evaluateFaceRead(routeSample).ok, true);
  assert.equal(buildRouteFaceStand({x: NaN, z: 1}).ok, false);
  assert.equal(buildRouteFaceStand({targetId: 'bad id', x: 1, z: 1}).ok, false);
});

test('summarizeFaceQa omits raw openid and keeps bounded evidence fields', () => {
  const summary = summarizeFaceQa({rawHost: rawHost(), rawStatus: rawStatus(), rawStand: rawStand()});
  assert.equal(summary.status.player.camYaw, 1.5708);
  assert.equal(summary.status.player.camPitch, 0.2);
  assert.equal(summary.status.connection.accountBound, true);
  assert.equal(summary.stand.tpCheck.canInteract, true);
  assert.equal(summary.stand.tpCheck.hudOptions[0].id, 'speak');
  assert.equal(JSON.stringify(summary).includes(openid), false);
  assert.equal(JSON.stringify(summary).includes('agent-1'), false);
});

test('safe drag region chooser skips blocked points and selects a clear right-half region', () => {
  const candidates = buildFaceRegionCandidates({screen, maxStepPx: 160});
  assert.ok(candidates.length >= 4);
  const vp = {cssW: 792, cssH: 360, dpr: 3};
  const points = candidates.flatMap(c => c.points.map(p => ({label: c.region.x + ':' + p.label,
    x: Math.round(p.px / vp.dpr), y: Math.round(p.py / vp.dpr)})));
  const hits = points.map(p => ({x: p.x, y: p.y, tag: 'DIV', dataTctl: null, className: 'touch-layer field-controls',
    insideButton: false, insideInteract: false, insideDialogue: false, component: 'touch-pad-controls'}));
  const first = candidates[0];
  const firstHitIndex = hits.findIndex(h => h.x === Math.round(first.region.x / vp.dpr) && h.y === Math.round((first.region.y + Math.floor(first.region.h / 2)) / vp.dpr));
  hits[firstHitIndex] = {...hits[firstHitIndex], tag: 'BUTTON', dataTctl: 'jump', insideButton: true};
  const chosen = chooseSafeDragRegion({surface: {ok: true, viewport: vp, hits}, candidates, screen, maxStepPx: 160});
  assert.equal(chosen.ok, true);
  assert.notDeepEqual(chosen.region, first.region);
  assert.equal(chosen.probe.length, 4);
  assert.ok(chosen.probe.every(item => item.insideButton === false));

  const allBlocked = chooseSafeDragRegion({surface: {ok: true, viewport: vp,
    hits: hits.map(h => ({...h, insideButton: true, dataTctl: 'jump'}))}, candidates, screen, maxStepPx: 160});
  assert.equal(allBlocked.ok, false);
  assert.equal(allBlocked.reason, 'face-safe-region-unavailable');
  assert.equal(chooseSafeDragRegion({surface: null, candidates, screen}).ok, false);
  assert.equal(chooseSafeDragRegion({surface: {ok: true, viewport: {cssW: 0, cssH: 0, dpr: 0}, hits}, candidates, screen}).ok, false);
});

test('touch-surface expression is read-only and includes candidate points/controls selectors', () => {
  const expr = buildFaceTouchSurfaceExpression([{x: 480, y: 120, label: 'left-anchor'}]);
  assert.ok(expr.includes('"x":480'));
  assert.ok(expr.includes('left-anchor'));
  assert.ok(expr.includes('data-tctl'));
  assert.ok(expr.includes('closest'));
  assert.ok(expr.includes('elementFromPoint'));
  for (const forbidden of ['localStorage', 'sessionStorage', '.click(', 'dispatchEvent', 'fetch(',
    'innerHTML', 'appendChild', 'removeChild', 'setAttribute', 'removeAttribute', '.value =']) {
    assert.equal(expr.includes(forbidden), false, `expression must not contain ${forbidden}`);
  }
});
