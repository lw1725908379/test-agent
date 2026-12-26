/**
 * Offline geometry gate: product-authored car capsule + PC obstacle geometry.
 * Reuses tools/recorder/lumine2/vehicle-geom.mjs; no device or QA calls.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DRIVE_CLEARANCE, INTER_OBSTACLE_RE, CAR, driveCapsule, buildDriveObstacleIndex,
  boxSolid, driveSegmentClear, drivePathClear, capsuleClear,
} from './drive-geometry.mjs';

const car = {id: '2', uid: 'v1yieyq', defId: 'rental', x: 150.4, z: 286.4, yaw: 3.1416,
  body: [2.026, 1.827, 3.995]};

test('drive capsule comes from the live product body (vehicleShape equivalent)', () => {
  const c = driveCapsule(car);
  assert.equal(c.ok, true);
  assert.equal(c.capsule.halfW, 2.026 / 2);
  assert.equal(c.capsule.halfL, 3.995 / 2);
  assert.ok(Math.abs(c.capsule.half - 1.0) < 0.01);
  assert.ok(Math.abs(c.capsule.r - CAR.capsuleR) < 0.01);
  assert.equal(driveCapsule({...car, body: null}).reason, 'oracle-invalid: drive-body-unexposed');
  assert.equal(DRIVE_CLEARANCE.minClearance, 1.17);
});

test('obstacle index excludes self, uses dynamic OBBs and adds interactable boxes', () => {
  assert.equal(INTER_OBSTACLE_RE.test('motel_parking'), true);
  const r = buildDriveObstacleIndex({
    vehicles: [car, {...car, uid: 'other', x: 156, z: 286.4}], selfUid: car.uid,
    interactables: [{id: 'motel_parking', x: 130.05, z: 295.35},
      {id: 'lenny', x: 110.8, z: 279.4}],
  });
  assert.equal(r.ok, true);
  assert.equal(r.sources.dynamic, 1);
  assert.equal(r.sources.interact, 1);
  assert.equal(r.solids.length, 2);
  assert.ok(r.solids.some(s => s.tag === 'inter:motel_parking'));
  // A nearby static solid suppresses the synthetic interactable box (经验 :38).
  const near = boxSolid({x: 130.6, z: 295.35, hx: 0.3, hz: 0.3, tag: 'reefCayV2'});
  const r2 = buildDriveObstacleIndex({interactables: [{id: 'motel_parking', x: 130.05, z: 295.35}], staticSolids: [near]});
  assert.equal(r2.sources.interact, 0);
  assert.equal(buildDriveObstacleIndex({vehicles: null}).ok, false);
});

test('track margin / yaw spread reproduce the PC clearance lessons (经验 :37)', () => {
  const c = driveCapsule(car);
  // Wall whose inner face is 1.30m to the side of the car centre.
  const wall = boxSolid({x: 1.8, z: 0, hx: 0.5, hz: 6, tag: 'wall'});
  const idx = buildDriveObstacleIndex({staticSolids: [wall]}).index;
  assert.equal(capsuleClear(idx, 0, 0, 0, {half: c.capsule.half, r: c.capsule.r, pad: 0}), true);
  assert.equal(capsuleClear(idx, 0, 0, 0, {half: c.capsule.half, r: c.capsule.r,
    pad: DRIVE_CLEARANCE.trackMargin}), false, 'pad 0 clear / pad 0.35 blocked at 1.30m');
  // A parallel wall at 1.15m: yaw=0 clear, yaw=+0.3 (car corner swing) blocked.
  const near = boxSolid({x: 1.65, z: 0, hx: 0.5, hz: 6, tag: 'near'});
  const idx2 = buildDriveObstacleIndex({staticSolids: [near]}).index;
  assert.equal(capsuleClear(idx2, 0, 0, 0, {half: 1, r: 1.05}), true, 'yawSpread 0 clear at 1.15m');
  assert.equal(capsuleClear(idx2, 0, 0, 0.3, {half: 1, r: 1.05}), false, 'yawSpread 0.3 blocked');
  const straight = boxSolid({x: 2.4, z: 0, hx: 0.5, hz: 6, tag: 'far'});
  const idx3 = buildDriveObstacleIndex({staticSolids: [straight]}).index;
  assert.equal(driveSegmentClear(idx3, {x: 0, z: -2}, {x: 0, z: 2}, c,
    {yawSpread: 0}).ok, true);
  assert.equal(driveSegmentClear(idx3, {x: 0, z: -2}, {x: 0, z: 2}, c).ok, true);
  const blocking = boxSolid({x: 0, z: 1.2, hx: 2, hz: 0.3, tag: 'block'});
  const idx4 = buildDriveObstacleIndex({staticSolids: [blocking]}).index;
  assert.equal(drivePathClear(idx4, [[0, -3], [0, 3]], c).ok, false);
  assert.equal(drivePathClear(idx4, [[-4, -3], [-4, 3]], c).ok, true);
  assert.equal(drivePathClear(idx4, [[0, -3]], c).ok, false);
  assert.equal(driveSegmentClear(null, {x: 0, z: 0}, {x: 1, z: 1}, c).ok, false);
});
