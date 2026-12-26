import test from 'node:test';
import assert from 'node:assert/strict';
import {stickVectorAwayFromTarget, stickVectorTowardWorldDirection} from './movement-axes.mjs';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('camera yaw zero maps world forward to forward stick and world right to negative right stick', () => {
  const forward = stickVectorTowardWorldDirection({worldX: 0, worldZ: 1, cameraYaw: 0, magnitude: 0.8});
  close(forward.right, 0); close(forward.forward, 0.8);
  const right = stickVectorTowardWorldDirection({worldX: 1, worldZ: 0, cameraYaw: 0, magnitude: 0.8});
  close(right.right, -0.8); close(right.forward, 0);
});

test('away vector reverses the target radial direction and reports distance', () => {
  const out = stickVectorAwayFromTarget({player: {x: 2, z: 0}, target: {x: 0, z: 0}, cameraYaw: 0});
  close(out.distance, 2); close(out.right, -0.8); close(out.forward, 0);
});

test('invalid and coincident geometry fails closed', () => {
  assert.throws(() => stickVectorTowardWorldDirection({worldX: 0, worldZ: 0, cameraYaw: 0}), /movement-axis-input-invalid/);
  assert.throws(() => stickVectorAwayFromTarget({player: {x: 0, z: 0}, target: {x: 0, z: 0}, cameraYaw: 0}), /movement-axis-radial-direction-invalid/);
  assert.throws(() => stickVectorAwayFromTarget({player: {x: 1, z: 0}, target: {x: 0, z: 0}, cameraYaw: NaN}), /movement-axis-input-invalid/);
});
