/*
 * Offline tests for sim-walk.mjs: deterministic multi-segment replay over
 * straight, curved, reversing and near-target routes with several delays.
 * Verifies lateral deviation aggregation, travel caps, arrival and fail-closed
 * behavior, and that simulation assumptions are always recorded.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectXz,
  projectXzWindowed,
  pointAtRoute,
  toWorldUnit,
  controlStep,
  simulateWalkRun,
} from './sim-walk.mjs';
import { createWalkGeometry } from '../flows/walk-geometry.mjs';

test('projectXz/pointAtRoute round-trip on straight and L-shaped routes', () => {
  const straight = [[0, 0], [10, 0]];
  assert.deepEqual(projectXz(4, 0, straight), { d: 0, s: 4, total: 10 });
  assert.deepEqual(pointAtRoute(straight, 4), [4, 0]);
  assert.deepEqual(pointAtRoute(straight, 12), [10, 0]);

  const elbow = [[0, 0], [10, 0], [10, 10]];
  assert.deepEqual(projectXz(10, 3, elbow), { d: 0, s: 13, total: 20 });
  assert.deepEqual(pointAtRoute(elbow, 13), [10, 3]);
});

test('windowed projection avoids folding route false nearest branch', () => {
  const fold = [[0, 0], [6, 0], [6, 2], [0, 2]];
  // 当前位置在第一段上，弧长 s=2；折返后靠近全局投影到第四段，但窗口应锁定第一段。
  const windowed = projectXzWindowed(5, 0, fold, 2);
  assert.equal(windowed.s, 5);
  assert.equal(windowed.d, 0);
  const off = projectXzWindowed(2, 4, fold, 2);
  assert.ok(off.d > 3);
});

test('toWorldUnit converts product touch axes for camera yaw 0 and 90', () => {
  assert.deepEqual(toWorldUnit(0, 1, 0), { dx: 0, dz: 1 });
  const right = toWorldUnit(1, 0, 0);
  assert.ok(Math.abs(right.dx + 1) < 1e-9);
  assert.ok(Math.abs(right.dz) < 1e-9);
  const forwardTurned = toWorldUnit(0, 1, 90);
  assert.ok(Math.abs(forwardTurned.dx - 1) < 1e-9);
  assert.ok(Math.abs(forwardTurned.dz) < 1e-9);
});

test('controlStep longLookahead variant only changes lookahead and direction', () => {
  const route = [[0, 0], [10, 0], [10, 10]];
  const geometry = createWalkGeometry(route);
  const state = { x: 0, z: 0, speed: 0, cameraYaw: 0 };
  const current = controlStep(geometry, route, state, 0, 'current');
  const long = controlStep(geometry, route, state, 0, 'longLookahead');
  assert.ok(current && long);
  assert.equal(current.targetSpeed, long.targetSpeed);
  assert.notEqual(current.lookahead, long.lookahead);
  assert.equal(JSON.stringify(current.world), JSON.stringify(long.world));
});

test('straight route sim arrives and records deterministic assumptions', () => {
  const result = simulateWalkRun({
    route: [[0, 0], [20, 0]],
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    sampleDelayMs: 1400,
    segmentTravelCapM: 2,
    dtMs: 50,
  });
  assert.equal(result.status, 'arrived');
  assert.ok(result.segments.length > 0);
  assert.ok(result.aggregate.max <= 0.001);
  assert.equal(result.failures.length, 0);
  assert.ok(result.dynamicsAssumptions.length >= 4);
  assert.ok(result.segments.every(segment => segment.durationMs <= 1400.1));
});

test('fail-closed mode stops at lateral exceedance and cannot mark arrived', () => {
  const result = simulateWalkRun({
    route: [[0, 0], [12, 0], [12, 8]],
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    variant: 'current',
    sampleDelayMs: 1200,
    segmentTravelCapM: 4,
    dtMs: 50,
    overThresholdM: 1.3,
    failClosed: true,
  });
  assert.equal(result.status, 'stopped-off-path');
  assert.equal(result.failures.some(f => f.reason === 'observed-lateral-exceeded-stop'), true);
  assert.equal(result.assumptionLevel, 'observed-fail-closed-idealized');
  assert.ok(result.dynamicsAssumptions.some(assumption => assumption.includes('fail-closed')));
  assert.ok(result.segments.at(-1)?.observedExceeded === true);
});

test('idealized mode is explicitly marked and may continue past exceedance', () => {
  const result = simulateWalkRun({
    route: [[0, 0], [12, 0], [12, 8]],
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    variant: 'current',
    sampleDelayMs: 1200,
    segmentTravelCapM: 4,
    dtMs: 50,
    overThresholdM: 1.3,
    failClosed: false,
  });
  assert.equal(result.assumptionLevel, 'idealized-upper-bound');
  assert.ok(result.dynamicsAssumptions.some(assumption => assumption.includes('idealized')));
  assert.ok(result.status === 'arrived' || result.status === 'timeout');
});

test('curved route penalizes short lookahead more than long lookahead', () => {
  const route = [[0, 0], [12, 0], [12, 8]];
  const current = simulateWalkRun({
    route,
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    variant: 'current',
    sampleDelayMs: 1600,
    segmentTravelCapM: 4,
    dtMs: 50,
    overThresholdM: 1.3,
  });
  const long = simulateWalkRun({
    route,
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    variant: 'longLookahead',
    sampleDelayMs: 1600,
    segmentTravelCapM: 4,
    dtMs: 50,
    overThresholdM: 1.3,
  });
  assert.equal(current.status, 'arrived');
  assert.equal(long.status, 'arrived');
  assert.ok(long.aggregate.max < current.aggregate.max,
    `long=${long.aggregate.max} should beat current=${current.aggregate.max}`);
});

test('reversing route (fold) can stay within a per-segment travel cap', () => {
  const route = [[0, 0], [6, 0], [6, 2], [0, 2]];
  const capped = simulateWalkRun({
    route,
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    variant: 'current',
    sampleDelayMs: 1600,
    segmentTravelCapM: 1.5,
    dtMs: 40,
  });
  assert.equal(capped.status, 'arrived');
  assert.ok(capped.segments.every(segment => segment.travel <= 1.51));
});

test('near-target route slows and does not overshoot beyond the cap', () => {
  const route = [[0, 0], [2, 0]];
  const result = simulateWalkRun({
    route,
    start: { x: 0, z: 0 },
    cameraYaw: 0,
    sampleDelayMs: 1400,
    segmentTravelCapM: 2,
    dtMs: 50,
    arrivalRadius: 1.2,
  });
  assert.equal(result.status, 'arrived');
  assert.ok(result.segments.length <= 2);
});

test('invalid simulation inputs fail closed before any integration', () => {
  assert.throws(() => simulateWalkRun({ route: [[0, 0]], start: { x: 0, z: 0 } }), /finite/);
  assert.throws(() => simulateWalkRun({
    route: [[0, 0], [1, 0]],
    start: { x: 0, z: 0 },
    sampleDelayMs: 0,
  }), /positive/);
});

test('simulation returns fail-closed result when start is already off route', () => {
  const result = simulateWalkRun({
    route: [[0, 0], [10, 0]],
    start: { x: 5, z: 5 },
    cameraYaw: 0,
    sampleDelayMs: 1400,
    overThresholdM: 1.3,
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.failures[0].reason, 'start-out-of-range');
  assert.equal(result.segments.length, 0);
});
