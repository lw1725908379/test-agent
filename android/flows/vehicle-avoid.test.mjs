/** Offline geometry tests for the live-vehicle detour planner. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {vehicleBodyBox, segmentCrossesBody, buildVehicleDetour} from './vehicle-avoid.mjs';

// Live QA observation from row023-boarding-breakpoint-20261223-1325.
const car = {id: '3', x: 150.4, z: 286.4, yaw: 3.1416,
  door: {x: 148.95, z: 286.82}, body: [2.026, 1.827, 3.995]};
const player = {x: 158.741, z: 283.002};
const approach = {x: 147.99, z: 287.1};
const entry = {x: 148.95, z: 286.82};

test('vehicle body box comes only from live QA geometry', () => {
  const p = vehicleBodyBox(car);
  assert.equal(p.ok, true);
  assert.equal(p.box.hw, 2.026 / 2);
  assert.equal(p.box.hl, 3.995 / 2);
  assert.ok(p.box.clearance > 0.4 && p.box.clearance < 0.6);
  assert.equal(vehicleBodyBox({...car, body: null}).reason, 'oracle-invalid: vehicle-body-unexposed');
  assert.equal(vehicleBodyBox({...car, door: null}).reason, 'oracle-invalid: vehicle-body-unexposed');
  assert.equal(vehicleBodyBox({...car, door: {x: 150.4, z: 286.4}}).reason,
    'oracle-invalid: vehicle-door-clearance-invalid');
});

test('the observed straight terminal -> approach route really crosses the car body', () => {
  const {box} = vehicleBodyBox(car);
  assert.equal(segmentCrossesBody(player, approach, box), true,
    'reproduces the walk-stuck / x constant at 151.813 evidence');
  assert.equal(segmentCrossesBody({x: 147.5, z: 287.2}, {x: 147.99, z: 287.1}, box), false);
  assert.equal(segmentCrossesBody(null, approach, box), true);
});

test('detour point keeps every segment outside the expanded body box', () => {
  const r = buildVehicleDetour({car, player, approach, entry});
  assert.equal(r.ok, true);
  assert.ok(r.points.length >= 1 && r.points.length <= 2);
  const chain = [player, ...r.points, approach];
  for (let i = 1; i < chain.length; i++)
    assert.equal(segmentCrossesBody(chain[i - 1], chain[i], r.box), false,
      `segment ${i - 1}->${i} must not cross the car`);
});

test('no detour when the direct approach is already clear, and fail closed on missing geometry', () => {
  const clear = buildVehicleDetour({car, player: {x: 147.5, z: 287.4}, approach, entry});
  assert.equal(clear.ok, true);
  assert.deepEqual(clear.points, []);
  assert.equal(buildVehicleDetour({car: {...car, body: null}, player, approach}).ok, false);
  assert.equal(buildVehicleDetour({car, player: null, approach}).reason,
    'oracle-invalid: vehicle-detour-points-unexposed');
});
