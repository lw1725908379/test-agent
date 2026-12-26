import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RESET_LENNY_MODE, MOTEL_REALM_SCENE, MOTEL_START, MOTEL_START_RADIUS_M,
  evaluateLennyResetAck, evaluateLennyReadback, buildRealmSceneRoute, evaluateMotelStart} from './lenny-start.mjs';

test('RESET_LENNY mode and motel scene constants match the product contract', () => {
  assert.equal(RESET_LENNY_MODE, 'ADMIN_GM_GUIDE_MODE_RESET_LENNY');
  assert.equal(MOTEL_REALM_SCENE, 'tavern');
  assert.equal(MOTEL_START.x, 111);
  assert.equal(MOTEL_START.z, 288.8);
  assert.equal(MOTEL_START_RADIUS_M, 3);
});

test('evaluateLennyResetAck passes for a real in-realm RESET_LENNY ACK', () => {
  const ack = {ok:true, status:200, code:0, data:{prisonReset:false, accountUpdated:true,
    evictedFromScene:true, realmId:'5', cycleEpoch:5}};
  const out = evaluateLennyResetAck(ack, {realmId:'5', cycleEpoch:5});
  assert.equal(out.ok, true);
  assert.deepEqual(out.reasons, []);
  assert.equal(out.evidence.prisonReset, false);
  assert.equal(out.evidence.accountUpdated, true);
  assert.equal(out.evidence.evictedFromScene, true);
});

test('evaluateLennyResetAck rejects prison mode, missing update and scope mismatch', () => {
  const base = {ok:true, data:{prisonReset:false, accountUpdated:true, realmId:'5', cycleEpoch:5}};
  assert.ok(evaluateLennyResetAck({...base, data:{...base.data, prisonReset:true}}, {realmId:'5', cycleEpoch:5}).reasons.includes('wrong-mode-prison-reset'));
  assert.ok(evaluateLennyResetAck({...base, data:{...base.data, accountUpdated:false}}, {realmId:'5', cycleEpoch:5}).reasons.includes('account-not-updated'));
  assert.ok(evaluateLennyResetAck(base, {realmId:'6', cycleEpoch:5}).reasons.includes('ack-realm-mismatch'));
  assert.ok(evaluateLennyResetAck(base, {realmId:'5', cycleEpoch:6}).reasons.includes('ack-epoch-mismatch'));
  assert.ok(evaluateLennyResetAck({ok:false, data:null}, {}).reasons.includes('reset-not-acknowledged'));
  // evictedFromScene may be false when no scene was held; not a gate.
  assert.equal(evaluateLennyResetAck({...base, data:{...base.data, evictedFromScene:false}}, {}).ok, true);
});

test('evaluateLennyReadback requires same-account seat and cleared guide markers', () => {
  // RESET_LENNY re-enters the scene: seat is active again, which is valid.
  const seat = {ok:true, data:{seated:true, accountMatches:true, scene:'tavern'}};
  const qa = {ok:true, guide:{done:['prison_talk']}};
  assert.equal(evaluateLennyReadback({seat, qaStatus:qa}).ok, true);
  assert.ok(evaluateLennyReadback({seat:{...seat, data:{...seat.data, accountMatches:false}}, qaStatus:qa}).reasons.includes('seat-not-verified'));
  assert.ok(evaluateLennyReadback({seat, qaStatus:{ok:true, guide:{done:['prison_talk','lenny_talk']}}}).reasons.includes('guide-not-cleared'));
  const noGuide = evaluateLennyReadback({seat, qaStatus:{ok:true, guide:null}});
  assert.equal(noGuide.ok, false);
  assert.equal(noGuide.status, 'oracle-invalid');
  assert.ok(noGuide.reasons.includes('guide-done-unexposed'));
});

test('buildRealmSceneRoute targets tavern and strips stale route/secret keys', () => {
  const url = buildRealmSceneRoute(
    'http://127.0.0.1:12345/index.html?lang=zh&resume=1&realm-scene=prison&token=secret&main-menu=1',
    {realmScene:MOTEL_REALM_SCENE, realmId:'5', cycleEpoch:5});
  const u = new URL(url);
  assert.equal(u.searchParams.get('realm-scene'), 'tavern');
  assert.equal(u.searchParams.get('realm'), '5');
  assert.equal(u.searchParams.get('epoch'), '5');
  assert.equal(u.searchParams.get('resume'), '1');
  assert.equal(u.searchParams.get('lang'), 'zh');
  assert.equal(u.searchParams.has('token'), false);
  assert.equal(u.searchParams.has('main-menu'), false);
  assert.equal(u.searchParams.has('realm-scene') && u.searchParams.getAll('realm-scene').length, 1);
  assert.throws(() => buildRealmSceneRoute('http://evil.example/index.html', {realmScene:'tavern', realmId:'5', cycleEpoch:1}), /shell target invalid/);
  assert.throws(() => buildRealmSceneRoute('http://127.0.0.1:1/index.html', {realmScene:'bad scene', realmId:'5', cycleEpoch:1}), /realm scene invalid/);
  assert.throws(() => buildRealmSceneRoute('http://127.0.0.1:1/index.html', {realmScene:'tavern', realmId:'5', cycleEpoch:0}), /cycle epoch invalid/);
});

test('evaluateMotelStart verifies same-realm motel ready and start normalization', () => {
  const qa = {ok:true, connection:{realmId:'5', realmEpoch:5, realmScene:'tavern', routeReady:true},
    scene:{locId:'motel'}, player:{present:true, alive:true, grounded:true, inVehicle:false, x:112.193, y:2.08, z:288.419},
    guide:{done:['prison_talk']}};
  const out = evaluateMotelStart(qa, {realmId:'5', cycleEpoch:5});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.locId, 'motel');
  assert.ok(out.evidence.dist2d < MOTEL_START_RADIUS_M);
  assert.ok(evaluateMotelStart({...qa, scene:{locId:'prison'}}, {}).reasons.includes('loc-not-motel'));
  assert.ok(evaluateMotelStart({...qa, player:{...qa.player, inVehicle:true}}, {}).reasons.includes('player-in-vehicle'));
  assert.ok(evaluateMotelStart({...qa, player:{...qa.player, x:200, z:300}}, {}).reasons.includes('start-out-of-radius'));
  assert.ok(evaluateMotelStart({...qa, connection:{...qa.connection, routeReady:false}}, {}).reasons.includes('route-not-ready'));
  assert.equal(evaluateMotelStart(null, {}).status, 'oracle-invalid');
});

test('buildRealmSceneRoute can omit resume=1 for a cross-scene seat hop', () => {
  const url = 'http://127.0.0.1:19001/index.html?mobile=&resume=1&realm-scene=city&realm=5&epoch=6';
  const target = {realmScene:'tavern', realmId:'5', cycleEpoch:6};
  const normal = buildRealmSceneRoute(url, target);
  const hop = buildRealmSceneRoute(url, {...target, resume:false});
  assert.ok(normal.includes('resume=1'));
  assert.equal(hop.includes('resume=1'), false);
  assert.ok(hop.includes('realm-scene=tavern'));
});
