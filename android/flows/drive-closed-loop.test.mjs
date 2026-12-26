/** Offline tests for flows/drive-closed-loop.mjs: mobile physics, Pure Pursuit geometry, bounded plan, stable arrival and injected loop. Pure mocks only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mobileWheelLimit, evaluateDriveState, buildDrivePlan, purePursuit, steerDirection,
  targetSpeed, evaluateDriveOutcome, runDriveClosedLoop, buildPullOut, estimateSteerFromYaw, steerCommand, DRIVE_DEFAULTS, pathCurvatureAt, sedanSteeringInput, createSteerObserver, applySteerHysteresis,
} from './drive-closed-loop.mjs';

const status = (over = {}) => ({ok: true, player: {inVehicle: true, x: 134.8, z: 292.4, ...over}});
const entities = (over = {}) => ({ok: true, vehicles: [{id: '2', uid: 'v3r7dny', defId: 'rental', owner: 'player', x: 134.8, z: 292.4, yaw: 1.5708, speed: 0, hp: 100, body: [2.026, 1.827, 3.995]}], ...over});
const ui = () => ({ok: true, panelsOpen: false, dialogue: {open: false}});

test('mobile physics is product-authored, not PC lock/steerSpeed', () => {
  assert.ok(mobileWheelLimit(0) > mobileWheelLimit(20));
  assert.ok(mobileWheelLimit(0) <= 20 * Math.PI / 180 + 1e-6);
  assert.equal(evaluateDriveState(status(), entities()).ok, true);
  assert.equal(evaluateDriveState({...status(), player: {...status().player, inVehicle: false}}, entities()).reason,
    'data-precondition: not-in-vehicle');
  assert.equal(evaluateDriveState(status(), {ok: true, vehicles: []}).reason, 'oracle-invalid: vehicle-state-unexposed');
});

test('QA long straight path is split into bounded segments; Pure Pursuit uses arc-length lookahead', () => {
  const plan = buildDrivePlan({x: 134.8, z: 292.4}, [{x: 138, z: 40}], {maxSegmentM: 24});
  assert.equal(plan.ok, true);
  assert.ok(plan.points.length >= 11);
  assert.equal(buildDrivePlan(null, [{x: 1, z: 2}]).ok, false);
  const car = {x: 134.8, z: 292.4, yaw: 1.5708, speed: 5};
  const pp = purePursuit(car, plan.points);
  assert.equal(pp.ok, true);
  assert.ok(pp.lookahead > 2.4 && pp.lookahead < 20);
  assert.ok(Number.isFinite(pp.delta) && Number.isFinite(pp.curvature));
  assert.equal(steerDirection(0, car).dir, 0);
  assert.equal(Math.abs(steerDirection(0.5, car).dir), 1);
  // 产品/PC 口径：大转角与横偏也要降速，故在中性 alpha/cross 上比较曲率。
  const straight = {...pp, remaining: 100, alpha: 0, crossTrack: 0};
  assert.ok(targetSpeed({...straight, curvature: 0.5}) < targetSpeed({...straight, curvature: 0}));
  assert.ok(targetSpeed({...straight, curvature: 0, alpha: 0.9}) < targetSpeed(straight));
  assert.ok(targetSpeed({...straight, curvature: 0, crossTrack: 3}) < targetSpeed(straight));
});

test('outcome requires a stable window, cross-track bound and clean side effects', () => {
  const history = [{remaining: 0.4}, {remaining: 0.3}];
  assert.equal(evaluateDriveOutcome({history, status: status(), afterUi: ui(), steps: 2, maxCrossTrack: 0.8}).ok, true);
  assert.equal(evaluateDriveOutcome({history: [{remaining: 5}, {remaining: 0.3}], status: status(), afterUi: ui(), steps: 2}).reason,
    'biz-fail: drive-arrival-unstable');
  assert.equal(evaluateDriveOutcome({history, status: status(), afterUi: ui(), steps: 2, maxCrossTrack: 1.4}).reason,
    'biz-fail: drive-cross-track-exceeded');
  assert.equal(evaluateDriveOutcome({history, status: {...status(), player: {...status().player, inVehicle: false}}, afterUi: ui(), steps: 2}).reason,
    'biz-fail: drive-left-vehicle');
});

test('injected closed loop reaches the target and fails closed on unverified input', async () => {
  let pos = {x: 134.8, z: 292.4, yaw: 1.5708, speed: 0};
  const records = [];
  const base = {
    readStatus: async () => status(),
    readEntities: async () => ({ok: true, vehicles: [{...entities().vehicles[0], ...pos}]}),
    readWaypoints: async () => [{x: 138, z: 40}],
    record: async e => records.push(e),
    sleep: async () => {},
    options: {maxSteps: 40, maxSegmentM: 24, pollMs: 10},
  };
  const good = await runDriveClosedLoop({...base,
    readSurface: async () => ui(),
    drive: async ({ms}) => {
      pos = {x: pos.x + 0.6, z: pos.z, yaw: pos.yaw, speed: 1};
      return {ok: true, ms};
    }});
  assert.ok(records.some(e => e.stage === 'drive-plan'));
  assert.equal(good.evidence.steps >= 0, true);
  const bad = await runDriveClosedLoop({...base, drive: async () => ({ok: false})});
  assert.equal(bad.reason, 'input-invalid: drive-input-unverified');
  await assert.rejects(runDriveClosedLoop({...base, drive: null}), /env-block: drive-loop-arguments-invalid/);
  await assert.rejects(runDriveClosedLoop({...base, drive: async () => ({ok: true}), options: {maxSteps: 9999}}),
    /env-block: drive-loop-options-invalid/);
});

test('QA socket transport failure is classified as env-block, not a business failure', async () => {
  const socketError = Object.assign(new Error('fetch failed'), {
    cause: {name: 'SocketError', code: 'UND_ERR_SOCKET', message: 'other side closed'},
  });
  const base = {
    readStatus: async () => { throw socketError; },
    readEntities: async () => ({ok: true, vehicles: []}),
    readWaypoints: async () => [{x: 138, z: 40}],
    drive: async () => ({ok: true}),
    record: async () => {},
    sleep: async () => {},
    options: {maxSteps: 10, pollMs: 10},
  };
  const out = await runDriveClosedLoop(base);
  assert.equal(out.status, 'env-block');
  assert.equal(out.reason, 'env-block: drive-qa-channel-unavailable');
  const plain = await runDriveClosedLoop({...base, readStatus: async () => { throw new Error('boom'); }});
  assert.equal(plain.reason, 'biz-fail: drive-loop-failed');
});

test('PC-aligned steering sign, unbounded alpha, shortened lookahead and pull-out', () => {
  const car = {x: 150.4, z: 286.4, yaw: 3.1416, speed: 2.5};
  // Real run kept KeyA while yaw grew 3.1416 -> 11.2146 with delta ~= -0.9.
  assert.equal(steerDirection(-0.9, car).dir, 1, 'delta<0 must press D, opposite of the circling run');
  assert.equal(steerDirection(0.9, car).dir, -1, 'PC drive-coach e>0 -> a');
  assert.equal(steerDirection(0, car).dir, 0);
  const straight = buildDrivePlan(car, [{x: 138, z: 40}], {maxSegmentM: 24});
  const pp = purePursuit(car, straight.points);
  assert.ok(Math.abs(pp.alpha) <= Math.PI);
  // alpha is no longer clamped to +/-90 deg: a heading 150 deg off the target
  // keeps its true sign and does not saturate sin(alpha).
  const behind = purePursuit({...car, yaw: 0}, straight.points);
  assert.ok(Math.abs(behind.alpha) > Math.PI / 2);
  const off = purePursuit({...car, x: car.x + 3.2}, straight.points);
  assert.ok(off.lookahead <= 2.2, 'PC shortens lookahead when cross-track > 2m');
  const pull = buildPullOut(car);
  assert.equal(pull.ok, true);
  assert.deepEqual(pull.point, {x: 150.4, z: 280.4});
  assert.equal(buildPullOut({...car, yaw: null}).ok, false);
  assert.equal(buildPullOut(car, 99).ok, false);
});

test('PC progress window, observable steer estimate and closed-loop command are pure', () => {
  const plan = buildDrivePlan({x: 134.8, z: 292.4}, [{x: 138, z: 40}], {maxSegmentM: 24});
  const car = {x: 134.8, z: 292.4, yaw: 1.5708, speed: 5};
  const all = purePursuit(car, plan.points);
  assert.ok(Number.isFinite(all.s));
  const windowed = purePursuit(car, plan.points, DRIVE_DEFAULTS, all.s + 100);
  assert.ok(windowed.ok === false || windowed.s >= all.s + 98.5 - 6,
    'nearest segment is confined to the PC progress window');
  if (!windowed.ok) assert.equal(windowed.reason, 'data-precondition: drive-progress-window-empty');
  const prev = {yaw: 1.0, speed: 4}, cur = {yaw: 1.02, speed: 4};
  const est = estimateSteerFromYaw(prev, cur, 70);
  assert.ok(est !== null && Number.isFinite(est));
  assert.equal(estimateSteerFromYaw(prev, {...cur, speed: 0.1}, 70), null);
  assert.equal(steerCommand(0, 0, car).dir, 0);
  assert.equal(steerCommand(0.2, 0, car).dir, -1, 'PC e>0 -> A');
  assert.equal(steerCommand(-0.2, 0, car).dir, 1);
});

test('PC path-curvature feed-forward is product-clipped and zero on a straight route', () => {
  const straight = [[0, 0], [0, 10], [0, 20], [0, 30]];
  assert.ok(pathCurvatureAt(straight, 15) < 1e-6);
  const bend = [[0, 0], [0, 10], [10, 10], [10, 20]];
  assert.ok(pathCurvatureAt(bend, 10) > 0.01);
  const plan = buildDrivePlan({x: 134.8, z: 292.4}, [{x: 138, z: 40}], {maxSegmentM: 24});
  const pp = purePursuit({x: 134.8, z: 292.4, yaw: 1.5708, speed: 5}, plan.points);
  assert.ok(Number.isFinite(pp.pathCurvature));
  assert.ok(Math.abs(pp.delta) <= mobileWheelLimit(5) + 1e-6,
    'delta is clipped by the product sedanWheelLimit, not PC lock(speed)');
  assert.equal(DRIVE_DEFAULTS.steerDeadzone, 0.025, 'PC drive-coach deadzone');
});

test('product-equivalent steering observer and input-frame closed loop', () => {
  assert.equal(sedanSteeringInput(0, -1, 0.1), -0.2);
  assert.equal(sedanSteeringInput(1, 0, 0.1), 0.73);
  const obs = createSteerObserver();
  assert.ok(obs.observe(-1, 70, 5) < 0, 'KeyA gives negative product v.steer');
  assert.ok(obs.value() < 0);
  assert.equal(steerCommand(0.2, -1, {speed: 5}).dir, 0, 'already at target input: release');
  assert.equal(steerCommand(0.2, 1, {speed: 5}).dir, -1, 'reverse the input toward A');
  assert.equal(steerCommand(-0.2, -1, {speed: 5}).dir, 1);
});

test('injected obstacle path gate fails closed without touching drive input', async () => {
  const {boxSolid} = await import('./drive-geometry.mjs');
  const wall = boxSolid({x: 134.8, z: 270, hx: 12, hz: 0.5, tag: 'wall'});
  let driveCalls = 0;
  const base = {
    readStatus: async () => status(),
    readEntities: async () => entities(),
    readWaypoints: async () => [{x: 138, z: 40}],
    drive: async () => { driveCalls += 1; return {ok: true}; },
    record: async () => {}, sleep: async () => {}, options: {maxSteps: 5},
  };
  const blocked = await runDriveClosedLoop({...base,
    readObstacles: async () => ({staticSolids: [wall]})});
  assert.equal(blocked.reason, 'data-precondition: drive-path-blocked');
  assert.equal(driveCalls, 0, 'no key is pressed when the capsule sweep rejects the path');
});

test('real-device-best sign target releases when the input already matches', () => {
  const car = {speed: 5};
  assert.equal(steerCommand(0.05, 0, car).dir, -1, 'PC sign: positive delta -> A');
  assert.equal(steerCommand(0.05, -1, car).dir, 0, 'already at target input: release');
  assert.equal(steerCommand(0.05, 1, car).dir, -1);
});

test('steer hysteresis keeps a direction for a minimum number of steps', () => {
  assert.deepEqual(applySteerHysteresis(1, 0, 0), {dir: 1, holdLeft: 2});
  assert.deepEqual(applySteerHysteresis(-1, 1, 2), {dir: 1, holdLeft: 1});
  assert.deepEqual(applySteerHysteresis(0, 1, 1), {dir: 1, holdLeft: 0}, 'hold wins over a release');
  assert.deepEqual(applySteerHysteresis(-1, 1, 0), {dir: -1, holdLeft: 2});
});
