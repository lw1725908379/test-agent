/**
 * Offline counterexample tests for ROW-012-014 preflight/walk/cleanup gates.
 * Covers wrong account, scene/connection change, missing story fields, reset
 * readback, path/target availability, input echo/UP/neutral/arrival/reach,
 * screenshot redaction and cleanup failures without any device access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSessionReadback, evaluateResetReadback, evaluateStoryStart,
  summarizeWalkEvents, evaluateWalkPlan, evaluateWalkStage,
  evaluateScreenshotEvidence, evaluateCleanupGate, parsePngHeader, captureScreenshotEvidence,
} from './row-012-014-preflight.mjs';

const sceneToken = 'a'.repeat(32);
const validState = () => ({locId:'prison', downstream:true, kol:0, spit:0, escaped:0, guideDone:[]});
const plan = (overrides = {}) => ({
  sceneToken, scene:'prison',
  binding:{accountMatch:true, connectionStable:true, agentGenerationStable:true, statusReady:true},
  blockers:['waypoint-height-missing'],
  target:{id:'tattooist', label:'tattooist', xyz:[64,8.5,17], radius:2.8},
  stand:{xyz:[64,8.4,17.95], source:'qa-stand', pathReachableFromPlayer:true, pathLength:40},
  path:{pathLength:39.75, routePoints:[
    {x:25, y:8.4, z:23.5}, {x:61.75, y:null, z:18.75}, {x:64, y:8.4, z:17.95},
  ]},
  current:{xyz:[25,8.4,23.5], canInteractNow:false},
  ...overrides,
});
const walk = (overrides = {}) => ({
  status:'arrived-at-stand-point', p0Verified:true, stickP1Verified:false, replanCount:0,
  yPolicy:'operator-authorized-flat-plane', outcome:{status:'arrived-at-stand-point', end:{x:63.6, y:8.4, z:18.2}},
  ...overrides,
});
const goodEvents = () => ([
  {event:'stick-requested'}, {event:'stick'},
  {event:'motion-observed', inputAligned:true},
  {event:'hold-closed', upWriteVerified:true},
  {event:'segment-neutral'}, {event:'settling'},
  {event:'resource-cleanup', verified:true, settled:true},
]);
const live = (overrides = {}) => {
  const base = plan();
  return {
    ...base,
    current:{xyz:[63.8,8.4,18.0], canInteractNow:true},
    ...overrides,
  };
};
function fakePng(width = 100, height = 50, pad = 1024) {
  const buffer = Buffer.alloc(Math.max(33, pad));
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}
const goodScreenshot = name => ({
  name, step:'S1:intro-ready', runId:'run-1', capturedAt:'2026-12-19T00:00:00.000Z',
  binding:{verified:true, unityPid:123, sceneTokenBound:true}, bytes:2048,
  dimensions:{width:2376, height:1080}, file:'redacted/00.png', status:'verified',
  redaction:{status:'verified', verified:true, method:'provider'},
});

test('session readback requires API login or reused verified session and matching identity', () => {
  assert.equal(evaluateSessionReadback({authStatus:'signed-in-api', identityStatus:'verified'}).ok, true);
  assert.equal(evaluateSessionReadback({authStatus:'reused', identityStatus:'verified'}).ok, true);
  const ui = evaluateSessionReadback({authStatus:'signed-in', identityStatus:'verified'});
  assert.equal(ui.ok, false);
  assert.deepEqual(ui.reasons, ['login-not-api']);
  const wrong = evaluateSessionReadback({authStatus:'reused', identityStatus:'mismatch'});
  assert.equal(wrong.ok, false);
  assert.deepEqual(wrong.reasons, ['identity-unverified']);
  const missing = evaluateSessionReadback({});
  assert.deepEqual(missing.reasons, ['login-not-api', 'identity-unverified']);
});

test('reset requires ACK plus profile and released-seat readback', () => {
  const ack = {ok:true, status:200, code:0, data:{prisonReset:true}};
  const profile = {hasName:false, aliasLocked:false, realm:'', epoch:0, prisonCleared:false, hasSentence:true};
  const seat = {ok:true, status:200, data:{seated:false, accountMatches:true}};
  assert.equal(evaluateResetReadback({ack, profile, seat}).ok, true);
  const ackOnly = evaluateResetReadback({ack, profile:null, seat:null});
  assert.equal(ackOnly.ok, false);
  assert.ok(ackOnly.reasons.includes('profile-not-read'));
  assert.ok(ackOnly.reasons.includes('seat-not-read'));
  assert.equal(evaluateResetReadback({ack:{...ack, data:{prisonReset:false}}, profile, seat}).ok, false);
  assert.ok(evaluateResetReadback({ack, profile:{...profile, aliasLocked:true}, seat}).reasons.includes('alias-locked'));
  assert.ok(evaluateResetReadback({ack, profile:{...profile, realm:'intro'}, seat}).reasons.includes('realm-not-empty'));
  assert.ok(evaluateResetReadback({ack, profile:{...profile, epoch:2}, seat}).reasons.includes('epoch-not-zero'));
  assert.ok(evaluateResetReadback({ack, profile:{...profile, prisonCleared:true}, seat}).reasons.includes('prison-cleared-not-false'));
  assert.ok(evaluateResetReadback({ack, profile, seat:{ok:true, data:{seated:true, accountMatches:true}}}).reasons.includes('seat-still-held'));
  assert.ok(evaluateResetReadback({ack, profile, seat:{ok:true, data:{seated:false, accountMatches:false}}}).reasons.includes('seat-account-mismatch'));
});

test('story start fails closed as oracle-invalid on missing fields and never zero-fills', () => {
  assert.equal(evaluateStoryStart(null).status, 'oracle-invalid');
  const missing = evaluateStoryStart({usable:false, reason:'oracle-invalid:kol-missing', state:null});
  assert.equal(missing.status, 'oracle-invalid');
  assert.equal(missing.state, null);
  const incomplete = evaluateStoryStart({usable:true, state:{locId:'prison'}});
  assert.equal(incomplete.status, 'oracle-invalid');
  assert.equal(incomplete.reason, 'oracle-invalid: story-state-incomplete');
  const progressed = evaluateStoryStart({usable:true, state:{...validState(), kol:1}});
  assert.equal(progressed.status, 'data-precondition');
  assert.equal(progressed.reason, 'data-precondition: story-start-not-zero');
  const ok = evaluateStoryStart({usable:true, state:validState(), reach:{tattooist:{state:'reachable'}}});
  assert.equal(ok.status, 'verified');
  assert.equal(ok.ok, true);
});

test('walk plan gate rejects wrong account, connection, scene, target, stand and path', () => {
  assert.equal(evaluateWalkPlan(plan()).ok, true);
  const badBinding = plan({binding:{accountMatch:false, connectionStable:false, agentGenerationStable:false, statusReady:false}});
  assert.deepEqual(evaluateWalkPlan(badBinding).reasons, ['binding-unverified']);
  assert.ok(evaluateWalkPlan(plan({scene:'motel'})).reasons.includes('scene-unverified'));
  assert.ok(evaluateWalkPlan(plan({target:{id:'prison_spit'}})).reasons.includes('target-unavailable'));
  assert.ok(evaluateWalkPlan(plan({stand:{xyz:[NaN,8.4,1], pathReachableFromPlayer:true}})).reasons.includes('stand-unavailable'));
  assert.ok(evaluateWalkPlan(plan({stand:{xyz:[64,8.4,17.95], pathReachableFromPlayer:false}})).reasons.includes('stand-unavailable'));
  assert.ok(evaluateWalkPlan(plan({path:{pathLength:1, routePoints:[{x:1,y:1,z:1}]}})).reasons.includes('path-unavailable'));
  assert.ok(evaluateWalkPlan(plan({path:{pathLength:1, routePoints:[{x:NaN,y:1,z:1},{x:2,y:1,z:2}]}})).reasons.includes('path-unavailable'));
  assert.ok(evaluateWalkPlan(plan({path:{pathLength:0, routePoints:[{x:1,y:1,z:1},{x:2,y:1,z:2}]}})).reasons.includes('path-length-unverified'));
  assert.ok(evaluateWalkPlan(plan({blockers:['waypoint-height-missing','path-blocked']})).reasons.includes('plan-path-blocked'));
  assert.ok(evaluateWalkPlan(plan({sceneToken:null})).reasons.includes('scene-token-unverified'));
});

test('walk stage passes only with arrival, echo, UP, neutral, cleanup and live reach', () => {
  const ok = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken});
  assert.equal(ok.ok, true, JSON.stringify(ok.reasons));
  assert.equal(ok.evidence.liveReach, 'reachable');
  assert.equal(ok.evidence.sceneTokenBound, true);

  const changed = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({sceneToken:'b'.repeat(32)}), walkSceneToken:sceneToken});
  assert.ok(changed.reasons.includes('scene-token-changed'));
  assert.ok(changed.reasons.includes('walk-scene-token-mismatch'));

  const wrongAccount = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({binding:{accountMatch:false, connectionStable:true, agentGenerationStable:true, statusReady:true}}), walkSceneToken:sceneToken});
  assert.ok(wrongAccount.reasons.includes('live-binding-unverified'));

  const noEcho = goodEvents().filter(e => e.event !== 'motion-observed');
  assert.ok(evaluateWalkStage({walk:walk(), events:noEcho, initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken}).reasons.includes('input-echo-unverified'));

  const upUnverified = goodEvents().map(e => e.event === 'hold-closed' ? {event:'hold-closed', upWriteVerified:false} : e);
  assert.ok(evaluateWalkStage({walk:walk(), events:upUnverified, initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken}).reasons.includes('touch-release-unverified'));

  const releaseFailure = [...goodEvents(), {event:'release-unverified-on-failure', neutralSampleObserved:false}];
  assert.ok(evaluateWalkStage({walk:walk(), events:releaseFailure, initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken}).reasons.includes('touch-release-unverified'));

  const oneNeutral = goodEvents().filter(e => e.event !== 'settling');
  assert.ok(evaluateWalkStage({walk:walk(), events:oneNeutral, initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken}).reasons.includes('neutral-unverified'));

  const noCleanup = goodEvents().filter(e => e.event !== 'resource-cleanup');
  assert.ok(evaluateWalkStage({walk:walk(), events:noCleanup, initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken}).reasons.includes('walk-resource-cleanup-unverified'));

  const notArrived = evaluateWalkStage({walk:walk({status:'walk-stuck', outcome:{end:{x:25,y:8.4,z:23.5}}}), events:goodEvents(), initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken});
  assert.equal(notArrived.ok, false);
  assert.ok(notArrived.reasons.some(r => r.includes('not-arrived') || r.includes('walk-walk-stuck') || r.includes('arrival-stand-mismatch')));
  assert.ok(notArrived.reasons.includes('arrival-stand-mismatch'));

  const farEnd = evaluateWalkStage({walk:walk({outcome:{end:{x:66,y:8.4,z:19}}}), events:goodEvents(), initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken});
  assert.ok(farEnd.reasons.includes('arrival-stand-mismatch'));

  const reachMissing = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({current:{xyz:[63.8,8.4,18]}}), walkSceneToken:sceneToken});
  assert.ok(reachMissing.reasons.includes('reach-missing'));

  const reachBlocked = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({current:{xyz:[63.8,8.4,18], canInteractNow:false}}), walkSceneToken:sceneToken});
  assert.ok(reachBlocked.reasons.includes('reach-not-reachable'));

  const standChanged = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({stand:{xyz:[64.5,8.4,17.95], pathReachableFromPlayer:true}}), walkSceneToken:sceneToken});
  assert.ok(standChanged.reasons.includes('stand-changed'));

  // Multi-level dock: QA may rebind a different but reachable stand inside the
  // same target's interact radius. Default (flat) stays strict; opt-in dynamic
  // policy accepts the rebound and still fails on target change/out-of-radius.
  const reboundEnd = {x:64.5, y:8.4, z:17.5};
  const reboundLive = live({stand:{xyz:[64.5,8.4,17.5], source:'navFallback', pathReachableFromPlayer:true}});
  const dynamicOk = evaluateWalkStage({walk:walk({outcome:{end:reboundEnd}}), events:goodEvents(),
    initialPlan:plan(), livePlan:reboundLive, walkSceneToken:sceneToken, allowDynamicStand:true});
  assert.equal(dynamicOk.ok, true, JSON.stringify(dynamicOk.reasons));
  assert.ok(evaluateWalkStage({walk:walk({outcome:{end:reboundEnd}}), events:goodEvents(),
    initialPlan:plan(), livePlan:reboundLive, walkSceneToken:sceneToken}).reasons.includes('stand-changed'));
  // Dynamic stand may move again at arrival; arrival is verified against the
  // exact route target, while the live stand must remain a valid target stand.
  const farLive = live({stand:{xyz:[66.4,8.4,17.3], source:'navFallback', pathReachableFromPlayer:true}});
  const dynamicArrival = evaluateWalkStage({walk:walk({outcome:{end:reboundEnd},
      route:{points:[[25,8.4,23.5],[64.5,8.4,17.5]]}}), events:goodEvents(),
    initialPlan:plan(), livePlan:farLive, walkSceneToken:sceneToken, allowDynamicStand:true});
  assert.equal(dynamicArrival.ok, true, JSON.stringify(dynamicArrival.reasons));
  assert.ok(evaluateWalkStage({walk:walk({outcome:{end:reboundEnd}}), events:goodEvents(),
    initialPlan:plan(), livePlan:farLive, walkSceneToken:sceneToken, allowDynamicStand:true})
    .reasons.includes('arrival-stand-mismatch'));
  const dynamicOut = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(),
    livePlan:live({stand:{xyz:[70,8.4,17.95], pathReachableFromPlayer:true}}), walkSceneToken:sceneToken, allowDynamicStand:true});
  assert.ok(dynamicOut.reasons.includes('stand-changed'));
  const dynamicTarget = evaluateWalkStage({walk:walk({outcome:{end:reboundEnd}}), events:goodEvents(), initialPlan:plan(),
    livePlan:live({target:{id:'tattooist', label:'tattooist', xyz:[64.5,8.5,17], radius:2.8},
      stand:{xyz:[64.5,8.4,17.5], pathReachableFromPlayer:true}}), walkSceneToken:sceneToken, allowDynamicStand:true});
  assert.ok(dynamicTarget.reasons.includes('target-changed'));
  // Live plan at the stand may have a zero/one-point path with zero length.
  assert.equal(evaluateWalkPlan(plan({blockers:['path-unavailable','path-length-unverified','waypoint-height-missing']}),
    {requirePath:false}).ok, true);
  assert.ok(evaluateWalkPlan(plan({blockers:['path-length-unverified']}), {requirePath:true})
    .reasons.includes('plan-path-length-unverified'));

  const noFlatAuthorization = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan({blockers:[]}), livePlan:live({blockers:[]}), walkSceneToken:sceneToken});
  assert.ok(noFlatAuthorization.reasons.includes('flat-plane-not-authorized-by-plan'));

  const noMotionToken = evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live(), walkSceneToken:null});
  assert.ok(noMotionToken.reasons.includes('walk-scene-token-unverified'));

  const noP0 = evaluateWalkStage({walk:walk({p0Verified:false}), events:goodEvents(), initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken});
  assert.ok(noP0.reasons.includes('motion-p0-unverified'));

  // Real-run shape: after arrival the live plan has only one waypoint and the
  // QA plan legitimately reports path-unavailable/path-length 0.51 while reach
  // is reachable; the initial plan still had a full route.
  const liveAtStand = live({
    blockers:['path-unavailable','waypoint-height-missing'],
    path:{pathLength:0.51, routePoints:[
      {x:64.183, y:8.4, z:18.426}, {x:64, y:8.4, z:17.95},
    ]},
  });
  const arrivedShortLivePath = evaluateWalkStage({walk:walk({outcome:{end:{x:64.183, y:8.4, z:18.426}}}),
    events:goodEvents(), initialPlan:plan(), livePlan:liveAtStand, walkSceneToken:sceneToken});
  assert.equal(arrivedShortLivePath.ok, true, JSON.stringify(arrivedShortLivePath.reasons));
  assert.ok(Math.abs(arrivedShortLivePath.evidence.arrivalDistanceM - 0.51) < 0.01);
  // The initial plan still requires a two-point path; short path there fails.
  assert.ok(evaluateWalkPlan(plan({path:{pathLength:0.51, routePoints:[{x:64.183, y:8.4, z:18.426},{x:64, y:8.4, z:17.95}]}}),
    {requirePath:true}).reasons.length === 0);
  assert.ok(evaluateWalkPlan(plan({path:{pathLength:0.51, routePoints:[{x:64.183, y:8.4, z:18.426}]}}),
    {requirePath:true}).reasons.includes('path-unavailable'));
  assert.deepEqual(evaluateWalkPlan(plan({blockers:['path-unavailable']}), {requirePath:true}).reasons, ['plan-path-unavailable']);
  assert.equal(evaluateWalkPlan(plan({blockers:['path-unavailable']}), {requirePath:false}).ok, true);
  assert.ok(evaluateWalkStage({walk:walk(), events:goodEvents(), initialPlan:plan(), livePlan:live({target:{id:'prison_spit'}}), walkSceneToken:sceneToken})
    .reasons.includes('live-target-unavailable'));
});

test('walk event summary distinguishes verified UP/neutral from unverified release', () => {
  const verified = summarizeWalkEvents(goodEvents());
  assert.equal(verified.status, 'verified-neutral-samples');
  assert.equal(verified.stickRequests, 1);
  assert.equal(verified.stickUpdates, 1);
  assert.equal(verified.echoes, 1);
  assert.equal(verified.neutralSamples, 2);
  assert.equal(verified.holdClosed, 1);
  assert.equal(verified.upWriteVerified, 1);
  assert.equal(verified.resourceCleanupVerified, true);
  const unverified = summarizeWalkEvents([{event:'hold-closed', upWriteVerified:false}]);
  assert.equal(unverified.status, 'unverified');
  assert.equal(unverified.upWriteUnverified, 1);
  const upOnly = summarizeWalkEvents([{event:'hold-closed', upWriteVerified:true}]);
  assert.equal(upOnly.status, 'up-write-only');
  assert.equal(summarizeWalkEvents([]).status, 'not-attempted');
  // A failed attempt's release event that precedes a later verified hold from
  // a bounded route replan is recovered and must not fail the final cleanup.
  const recoveredEvents = [
    {event:'hold-closed', upWriteVerified:true},
    {event:'release-unverified-on-failure', neutralSampleObserved:true},
    {event:'resource-cleanup', verified:true, settled:true},
    ...goodEvents(),
  ];
  const recovered = summarizeWalkEvents(recoveredEvents);
  assert.equal(recovered.releaseUnverifiedFailures, 0);
  assert.equal(recovered.status, 'verified-neutral-samples');
  const recoveredStage = evaluateWalkStage({walk:walk(), events:recoveredEvents,
    initialPlan:plan(), livePlan:live(), walkSceneToken:sceneToken});
  assert.equal(recoveredStage.ok, true, JSON.stringify(recoveredStage.reasons));
});

test('cleanup gate fails on any unverified touch/forward/lease/log/shell item', () => {
  const touchRelease = {...summarizeWalkEvents(goodEvents())};
  const base = () => ({
    touchRelease:{...touchRelease}, touchOpened:true, touchClosed:true,
    forwards:{beforeQueryOk:true, beforeCount:0, afterQueryOk:true, afterCount:0},
    leaseReleased:true, productLogsGate:{ok:true, status:'ok'},
  });
  assert.equal(evaluateCleanupGate(base()).ok, true);
  const notAttempted = base();
  notAttempted.touchRelease = summarizeWalkEvents([]);
  notAttempted.touchOpened = false;
  assert.equal(evaluateCleanupGate(notAttempted).ok, true);
  const notAttemptedOpen = base();
  notAttemptedOpen.touchRelease = summarizeWalkEvents([]);
  notAttemptedOpen.touchClosed = false;
  assert.ok(evaluateCleanupGate(notAttemptedOpen).reasons.includes('touch-resource-close-unverified'));
  const unverifiedRelease = base();
  unverifiedRelease.touchRelease = {...touchRelease, status:'unverified'};
  assert.ok(evaluateCleanupGate(unverifiedRelease).reasons.includes('touch-release-unverified'));
  const noCleanup = base();
  noCleanup.touchRelease = {...touchRelease, resourceCleanupVerified:false};
  assert.ok(evaluateCleanupGate(noCleanup).reasons.includes('touch-release-unverified'));
  const openTouch = base();
  openTouch.touchClosed = false;
  assert.ok(evaluateCleanupGate(openTouch).reasons.includes('touch-resource-close-unverified'));
  const beforePresent = base();
  beforePresent.forwards.beforeCount = 1;
  assert.ok(evaluateCleanupGate(beforePresent).reasons.includes('forward-before-unknown'));
  const beforeFail = base();
  beforeFail.forwards.beforeQueryOk = false;
  assert.ok(evaluateCleanupGate(beforeFail).reasons.includes('forward-before-query-failed'));
  const afterPresent = base();
  afterPresent.forwards.afterCount = 1;
  assert.ok(evaluateCleanupGate(afterPresent).reasons.includes('forward-after-not-zero'));
  const afterFail = base();
  afterFail.forwards.afterQueryOk = false;
  assert.ok(evaluateCleanupGate(afterFail).reasons.includes('forward-after-query-failed'));
  const noLease = base();
  noLease.leaseReleased = false;
  assert.ok(evaluateCleanupGate(noLease).reasons.includes('lease-not-released'));
  const noLeaseRequired = base();
  noLeaseRequired.leaseReleased = false;
  noLeaseRequired.leaseRequired = false;
  assert.equal(evaluateCleanupGate(noLeaseRequired).ok, true);
  const logsFail = base();
  logsFail.productLogsGate = {ok:false, status:'incomplete'};
  assert.ok(evaluateCleanupGate(logsFail).reasons.includes('product-log-incomplete'));
  const noGate = base();
  noGate.productLogsGate = null;
  assert.ok(evaluateCleanupGate(noGate).reasons.includes('product-log-gate-missing'));
  const shellFail = base();
  shellFail.shellClosed = false;
  assert.ok(evaluateCleanupGate(shellFail).reasons.includes('shell-connection-cleanup-unverified'));
  const extraFail = base();
  extraFail.additionalFailures = ['shell-close-failed'];
  assert.ok(evaluateCleanupGate(extraFail).reasons.includes('cleanup-shell-close-failed'));
});

test('screenshot evidence requires verified redaction, >1KB file, metadata and binding', () => {
  const good = ['00-scene-ready','01-prison-start','02-broker-arrival'].map(goodScreenshot);
  assert.equal(evaluateScreenshotEvidence({entries:good}).ok, true);
  const missing = evaluateScreenshotEvidence({entries:good.slice(0, 1)});
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'missing');
  assert.ok(missing.reasons.includes('screenshot-01-prison-start-missing'));
  assert.ok(missing.reasons.includes('screenshot-02-broker-arrival-missing'));
  const unverifiedRedaction = good.map(e => e.name === '00-scene-ready' ? {...e, redaction:{status:'unverified', verified:false, reason:'no-approved-redactor'}} : e);
  const redactionGate = evaluateScreenshotEvidence({entries:unverifiedRedaction});
  assert.equal(redactionGate.ok, false);
  assert.equal(redactionGate.status, 'unverified');
  assert.ok(redactionGate.reasons.includes('screenshot-00-scene-ready-redaction-unverified'));
  const tiny = good.map(e => e.name === '00-scene-ready' ? {...e, bytes:512} : e);
  assert.ok(evaluateScreenshotEvidence({entries:tiny}).reasons.includes('screenshot-00-scene-ready-bytes-too-small'));
  const noMeta = good.map(e => e.name === '00-scene-ready' ? {...e, capturedAt:''} : e);
  assert.ok(evaluateScreenshotEvidence({entries:noMeta}).reasons.includes('screenshot-00-scene-ready-metadata-unverified'));
  const noBinding = good.map(e => e.name === '00-scene-ready' ? {...e, binding:{verified:false}} : e);
  assert.ok(evaluateScreenshotEvidence({entries:noBinding}).reasons.includes('screenshot-00-scene-ready-binding-unverified'));
});

test('captureScreenshotEvidence never emits raw pixels without a verified redactor', async () => {
  const png = fakePng();
  assert.deepEqual(parsePngHeader(png), {width:100, height:50});
  assert.equal(parsePngHeader(Buffer.from('not-a-png')), null);
  const base = {adb:'adb', serial:'serial', name:'00-scene-ready', step:'S1:intro-ready', runId:'run-1'};
  const unverified = await captureScreenshotEvidence({...base, capture:async()=>png});
  assert.equal(unverified.status, 'unverified');
  assert.equal(unverified.bytes, png.length);
  assert.deepEqual(unverified.dimensions, {width:100, height:50});
  assert.equal(unverified.file, null);
  assert.equal(unverified.redaction.verified, false);
  assert.equal(unverified.redaction.reason, 'no-approved-redactor');
  assert.equal(JSON.stringify(unverified).includes(png.toString('base64').slice(0, 20)), false);
  const failed = await captureScreenshotEvidence({...base, capture:async()=>{throw new Error('screencap failed');}});
  assert.equal(failed.status, 'missing');
  assert.equal(failed.bytes, 0);
  const invalid = await captureScreenshotEvidence({...base, capture:async()=>Buffer.from('bad')});
  assert.equal(invalid.status, 'missing');
  assert.equal(invalid.reason, 'invalid-png');
  const verified = await captureScreenshotEvidence({...base, capture:async()=>png,
    redactor:async()=>({redactionVerified:true, path:'redacted/00.png', bytes:2048, method:'test-provider'})});
  assert.equal(verified.status, 'verified');
  assert.equal(verified.file, 'redacted/00.png');
  assert.equal(verified.redaction.verified, true);
  const refused = await captureScreenshotEvidence({...base, capture:async()=>png,
    redactor:async()=>({redactionVerified:false, reason:'region-mask-only'})});
  assert.equal(refused.status, 'unverified');
  assert.equal(refused.redaction.reason, 'region-mask-only');
  const noArgs = await captureScreenshotEvidence({capture:async()=>png});
  assert.equal(noArgs.status, 'missing');
  assert.equal(noArgs.reason, 'arguments-invalid');
});

test('explicit rawDir persists a local-only unredacted screenshot while keeping gate unverified', async () => {
  const {mkdtempSync, readFileSync, rmSync, existsSync} = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'rn-shot-'));
  try {
    const png = fakePng();
    const entry = await captureScreenshotEvidence({
      adb:'adb', serial:'serial', name:'04-dialogue-open', step:'S3:dialogue-open', runId:'run-1',
      binding:{verified:true, unityPid:1, sceneTokenBound:true}, capture:async()=>png, rawDir:dir,
    });
    assert.equal(entry.status, 'unverified');
    assert.equal(entry.redaction.verified, false);
    assert.equal(entry.redaction.localOnly, true);
    assert.equal(entry.file, path.basename(dir) + '/04-dialogue-open.png');
    const saved = path.join(dir, '04-dialogue-open.png');
    assert.equal(existsSync(saved), true);
    assert.equal(readFileSync(saved).length, png.length);
    const gate = evaluateScreenshotEvidence({entries:[entry], required:['04-dialogue-open']});
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 'unverified');
  } finally { rmSync(dir, {recursive:true, force:true}); }
});
