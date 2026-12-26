import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateCityReady, evaluateCityOnFoot, CITY_SCENE_ID} from './city-start.mjs';

test('evaluateCityReady accepts same-realm roam ready and exposes inVehicle', () => {
  const qa = {ok: true, connection: {realmId: '5', realmEpoch: 6, realmScene: 'city', routeReady: true},
    scene: {locId: 'roam'}, player: {present: true, alive: true, x: 1, y: 2, z: 3, identity: 'civilian', inVehicle: true,
      swimming: false, grounded: false, speed: 0}};
  const out = evaluateCityReady(qa, {realmId: '5', cycleEpoch: 6});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.player.inVehicle, true);
  assert.equal(CITY_SCENE_ID, 'roam');
  assert.ok(evaluateCityReady({...qa, connection: {...qa.connection, routeReady: false}}, {}).reasons.includes('route-not-ready'));
  assert.ok(evaluateCityReady({...qa, player: {present: false}}, {}).reasons.includes('player-not-ready'));
  assert.equal(evaluateCityReady(null).status, 'oracle-invalid');
});

test('evaluateCityOnFoot requires settled on-foot grounded non-swimming player', () => {
  const ok = {ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
    inVehicle: false, swimming: false, grounded: true, speed: 0.01, x: 10, y: 2, z: 20}};
  assert.equal(evaluateCityOnFoot(ok).ok, true);
  assert.ok(evaluateCityOnFoot({...ok, player: {...ok.player, inVehicle: true}}).reasons.includes('player-in-vehicle'));
  assert.ok(evaluateCityOnFoot({...ok, player: {...ok.player, swimming: true}}).reasons.includes('player-swimming'));
  assert.ok(evaluateCityOnFoot({...ok, player: {...ok.player, grounded: false}}).reasons.includes('player-not-grounded'));
  assert.ok(evaluateCityOnFoot({...ok, player: {...ok.player, speed: 0.5}}).reasons.includes('player-not-settled'));
  assert.ok(evaluateCityOnFoot({...ok, scene: {locId: 'motel'}}).reasons.includes('scene-not-roam'));
});
