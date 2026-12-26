import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nearbyHostiles, evaluateExitHoldLeftCity} from './evacuation-guard.mjs';

const entities = (npcs, playerPos = {x: 0, z: 0}) => ({ok: true, playerPos, npcs});

test('nearbyHostiles lists living police/criminal/fed inside the radius', () => {
  const out = nearbyHostiles(entities([
    {id: 'p1', faction: 'police', alive: true, dist2d: 12, kind: 'cop'},
    {id: 'c1', faction: 'criminal', alive: true, dist2d: 8, kind: 'bot'},
    {id: 'n1', faction: 'civilian', alive: true, dist2d: 4, kind: 'ped'},
    {id: 'p2', faction: 'police', alive: false, dist2d: 3, kind: 'cop'},
    {id: 'p3', faction: 'police', alive: true, dist2d: 80, kind: 'cop'},
  ]), {radiusM: 40});
  assert.equal(out.ok, true);
  assert.equal(out.count, 2);
  assert.deepEqual(out.hostiles.map(h => h.id).sort(), ['c1', 'p1']);
});

test('nearbyHostiles falls back to xz distance when dist2d is missing', () => {
  const out = nearbyHostiles(entities([
    {id: 'near', faction: 'fed', alive: true, x: 3, z: 4},
    {id: 'far', faction: 'police', alive: true, x: 100, z: 0},
  ], {x: 0, z: 0}), {radiusM: 10});
  assert.equal(out.ok, true);
  assert.equal(out.count, 1);
  assert.equal(out.hostiles[0].id, 'near');
});

test('nearbyHostiles fails closed when entities are unavailable', () => {
  assert.equal(nearbyHostiles({ok: false}).ok, false);
  assert.equal(nearbyHostiles(null).reason, 'entities-unavailable');
});

test('evaluateExitHoldLeftCity treats a locId change as departed', () => {
  const left = evaluateExitHoldLeftCity({ok: true, scene: {locId: 'motel'}, player: {alive: true}});
  assert.equal(left.ok, true);
  assert.equal(left.left, true);
  const stay = evaluateExitHoldLeftCity({ok: true, scene: {locId: 'roam'}, player: {alive: true}});
  assert.equal(stay.ok, false);
  assert.equal(stay.reason, 'still-in-city');
});
