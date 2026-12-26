/** Offline gate: PC OBB/capsule character-walking obstacle handling. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {WALK_CAPSULE, buildWalkObstacleIndex, evaluateWalkRoute, buildWalkDetour,
  createWalkRouteGate, boxSolid} from './walk-avoid.mjs';

const straight = [[112.3, 279.3], [130, 279.3], [159.45, 282.34]];

test('character capsule is product-authored, not the car capsule', () => {
  assert.equal(WALK_CAPSULE.half, 0);
  assert.ok(WALK_CAPSULE.r >= 0.3 && WALK_CAPSULE.r <= 0.4);
});

test('dynamic vehicle OBB and interactable box block a straight route; detour restores it', () => {
  const obstacle = boxSolid({x: 125, z: 279.3, hx: 1.2, hz: 1.2, tag: 'motel_parking'});
  const built = buildWalkObstacleIndex({staticSolids: [obstacle]});
  assert.equal(built.ok, true);
  assert.equal(built.sources.static, 1);
  const check = evaluateWalkRoute(straight, built.index);
  assert.equal(check.ok, false);
  assert.equal(check.reason, 'data-precondition: walk-route-blocked');
  assert.equal(check.badSegment, 0);
  const detour = buildWalkDetour(straight, check.badSegment, built.index, built.solids);
  assert.equal(detour.ok, true);
  assert.ok(detour.points.length > straight.length);
  assert.equal(evaluateWalkRoute(detour.points, built.index).ok, true);
});

test('injectable route gate is idempotent with no observable obstacles', async () => {
  const gate = createWalkRouteGate({readEntities: async () => ({vehicles: [], interactables: []})});
  assert.equal((await gate({points: straight})).ok, true);
  const obstacle = boxSolid({x: 125, z: 279.3, hx: 1.2, hz: 1.2, tag: 'motel_parking'});
  const blocked = createWalkRouteGate({readEntities: async () => ({vehicles: [], interactables: [],
    staticSolids: []})});
  assert.equal((await blocked({points: straight})).ok, true);
  assert.throws(() => createWalkRouteGate({}), /readEntities/);
});
