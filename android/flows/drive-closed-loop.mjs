/**
 * Shared Android driving closed loop (flows layer, injected, QA-state-first).
 *
 * PC layering (`test/flows/drive.mjs`, `tools/recorder/lumine2/drive-coach.mjs`):
 * low-frequency plan (A-star / QA path waypoints) -> high-frequency Pure Pursuit
 * tracking -> bounded recovery. Mobile differences are product-authored, not
 * guessed: `game/src/core/data/mobileDriving.ts` uses `sedanSteering` slope
 * limiting and `sedanWheelLimit` (20° * scale by km/h), and QA
 * `/__qa/entities.vehicles` exposes {x,y,z,yaw,speed,hp,body} but NO steer.
 * Therefore the tracking loop observes (x,z,yaw,speed) and verifies input with
 * yaw change rate + displacement/speed consistency (industry state-oracle
 * practice), never a copied `lock(speed)`/steerSpeed constant.
 *
 * No game state, yaw or input is written directly: reads, drive actions,
 * surface reads, records and sleeps are injected. Fail-closed on missing state,
 * missing controls, unverified input effect, budget/step limits and side effects.
 */
import {sanitizeError} from '../framework/error-evidence.mjs';
import {buildDriveObstacleIndex, driveCapsule, drivePathClear} from './drive-geometry.mjs';

export const DRIVE_DEFAULTS = Object.freeze({
  maxSteps: 240, pollMs: 70, maxMs: 180000,
  arrivalRadius: 2.5, maxSegmentM: 24,
  lookaheadBase: 2.4, lookaheadGain: 0.75,
  lateralAccel: 3.2, vmax: 17.85, nearTargetSpeed: 3,
  steerDeadzone: 0.025, maxCrossTrack: 1.0,
  stuckMs: 1600, recoveryCycles: 3, stableSamples: 2,
});

const finite = v => Number.isFinite(v);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/** Product `sedanWheelLimit` (game/src/core/data/mobileDriving.ts:12-20). Pure. */
export function mobileWheelLimit(speedMps) {
  const kmh = Math.abs(speedMps) * 3.6;
  let scale = 0.38;
  if (kmh < 38) scale = 1 - 0.1 * kmh / 38;
  else if (kmh < 60) scale = 0.9 - 0.3 * (kmh - 38) / 22;
  else if (kmh < 90) scale = 0.6 - 0.22 * (kmh - 60) / 30;
  return 20 * Math.PI / 180 * scale;
}

/** Authoritative drive state from projected QA status/entities. Pure. */
export function evaluateDriveState(status, entities, {uid = null} = {}) {
  if (!status || status.ok !== true || status.player?.inVehicle !== true)
    return {ok: false, reason: 'data-precondition: not-in-vehicle', car: null};
  const list = Array.isArray(entities?.vehicles) ? entities.vehicles : [];
  const car = (uid && list.find(item => item?.uid === uid)) ||
    list.find(item => item?.defId && (item?.owner === 'player' || item?.mine === true));
  if (!car || !finite(car.x) || !finite(car.z) || !finite(car.yaw) || !finite(car.speed))
    return {ok: false, reason: 'oracle-invalid: vehicle-state-unexposed', car: null};
  return {ok: true, reason: null, car: {x: car.x, y: car.y, z: car.z, yaw: car.yaw,
    speed: car.speed, hp: car.hp ?? null, id: car.id ?? null, uid: car.uid ?? null,
    defId: car.defId ?? null, body: car.body ?? null}};
}

/**
 * Split the QA `/__qa/path` waypoint list into bounded segments so a 252m
 * straight line never becomes one blind dash (industry low-frequency planning).
 * Pure; never fabricates geometry beyond interpolated segment ends.
 */
export function buildDrivePlan(from, waypoints, {maxSegmentM = DRIVE_DEFAULTS.maxSegmentM} = {}) {
  if (!from || !finite(from.x) || !finite(from.z))
    return {ok: false, reason: 'oracle-invalid: drive-plan-start-unexposed', points: []};
  const raw = Array.isArray(waypoints) ? waypoints.filter(p => p && finite(p.x) && finite(p.z)) : [];
  if (!raw.length) return {ok: false, reason: 'oracle-invalid: drive-waypoints-unexposed', points: []};
  const points = [[from.x, from.z]];
  for (const wp of raw) {
    const [px, pz] = points.at(-1);
    const dist = Math.hypot(wp.x - px, wp.z - pz);
    const steps = Math.max(1, Math.ceil(dist / maxSegmentM));
    for (let i = 1; i <= steps; i++)
      points.push([+(px + (wp.x - px) * i / steps).toFixed(2), +(pz + (wp.z - pz) * i / steps).toFixed(2)]);
  }
  return {ok: true, reason: null, points};
}

/** Pure Pursuit on a polyline: nearest segment + arc-length lookahead point. Pure. */
/** PC `drive-coach.mjs:186-190 curvatureAt(s)`: heading change over +/-3m of
 * arc length on the planned polyline. Pure, clamped at route ends. */
export function pathCurvatureAt(points, s, span = 3) {
  const at = arc => {
    let left = Math.max(0, Math.min(arc, points.reduce((sum, q, i) =>
      i ? sum + Math.hypot(q[0] - points[i - 1][0], q[1] - points[i - 1][1]) : 0, 0)));
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1], [bx, bz] = points[i];
      const len = Math.hypot(bx - ax, bz - az) || 1;
      if (left <= len || i === points.length - 1) {
        const t = Math.max(0, Math.min(1, left / len));
        return [ax + (bx - ax) * t, az + (bz - az) * t];
      }
      left -= len;
    }
    return points.at(-1);
  };
  const a = at(s - span), b = at(s), c = at(s + span);
  const h1 = Math.atan2(b[0] - a[0], b[1] - a[1]);
  const h2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
  return Math.abs(wrap(h2 - h1)) / (2 * span);
}

export function purePursuit(car, points, o = DRIVE_DEFAULTS, lastS = null) {
  if (!car || !Array.isArray(points) || points.length < 2)
    return {ok: false, reason: 'oracle-invalid: drive-route-unexposed'};
  let best = {s: 0, d: Infinity, x: points[0][0], z: points[0][1], seg: 0};
  let acc = 0;
  // PC drive-coach `progress(x,z,lastS)` / sim-walk `projectXzWindowed`:
  // bound the nearest-segment search to [-1.5,+6]m of last progress so a
  // folded/parallel route cannot snap to the wrong branch.
  const loS = lastS === null ? -Infinity : lastS - 1.5;
  const hiS = lastS === null ? Infinity : lastS + 6;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    if (acc + Math.hypot(bx - ax, bz - az) < loS || acc > hiS) {
      acc += Math.hypot(bx - ax, bz - az); continue;
    }
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
    const t = Math.max(0, Math.min(1, ((car.x - ax) * dx + (car.z - az) * dz) / (len * len)));
    const qx = ax + dx * t, qz = az + dz * t;
    const sProj = acc + len * t;
    // Projected progress must itself lie in the window (PC progress(x,z,lastS)),
    // not merely overlap the segment's arc-length span.
    if (sProj < loS || sProj > hiS) { acc += len; continue; }
    const d = Math.hypot(car.x - qx, car.z - qz);
    if (d < best.d) best = {s: sProj, d, x: qx, z: qz, seg: i};
    acc += len;
  }
  const Ld0 = Math.max(2.8, o.lookaheadBase + o.lookaheadGain * Math.abs(car.speed));
  // PC drive-coach: shorten the lookahead when far off-track or in a sharp
  // bend, otherwise pure pursuit cuts the corner / saturates at full lock.
  const Ld = best.d > 2 ? Math.min(Ld0, 2.2) : Ld0;
  const targetS = best.s + Ld;
  let target = points.at(-1), acc2 = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, az] = points[i], [bx, bz] = points[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    if (acc2 + len >= targetS) {
      const t = Math.max(0, Math.min(1, (targetS - acc2) / (len || 1)));
      target = [ax + (bx - ax) * t, az + (bz - az) * t];
      break;
    }
    acc2 += len;
  }
  const alphaRaw = Math.atan2(target[0] - car.x, target[1] - car.z) - car.yaw;
  // PC drive-coach uses `wrap(...)` only. Clamping alpha to +/-90 deg made
  // sin(alpha) saturate at +/-1, so delta stayed ~-0.9 and the car circled.
  const alpha = wrap(alphaRaw);
  if (!Number.isFinite(best.d)) return {ok: false, reason: 'data-precondition: drive-progress-window-empty'};
  // PC `drive-coach.mjs:256-259`: Pure Pursuit + path-curvature feed-forward,
  // clipped by the product-authored wheel limit at the current speed.
  const kNow = pathCurvatureAt(points, best.s);
  const rawDelta = alpha === 0 && Ld === 0 ? 0
    : Math.atan2(2 * DRIVE_WHEELBASE_M * Math.sin(alpha), Ld)
      + Math.sign(alpha || 1) * Math.atan(DRIVE_WHEELBASE_M * kNow);
  const limit = mobileWheelLimit(Math.abs(car.speed));
  const delta = Math.max(-limit, Math.min(limit, rawDelta));
  return {ok: true, reason: null, s: +best.s.toFixed(2), lookahead: +Ld.toFixed(2), alpha: +alpha.toFixed(4),
    delta: +delta.toFixed(4), pathCurvature: +kNow.toFixed(4), crossTrack: +best.d.toFixed(3), target,
    curvature: +(2 * Math.sin(alpha) / Ld || 0).toFixed(4),
    remaining: +Math.hypot(points.at(-1)[0] - car.x, points.at(-1)[1] - car.z).toFixed(2)};
}

/**
 * Convert Pure Pursuit delta to a bounded steering direction under mobile physics.
 * No PC `lock`/`steerSpeed` constants are used; the wheel limit is product-authored.
 */
export function steerDirection(delta, car, o = DRIVE_DEFAULTS) {
  const limit = mobileWheelLimit(car?.speed ?? 0);
  const clipped = Math.max(-limit, Math.min(limit, delta));
  if (Math.abs(clipped) <= o.steerDeadzone) return {ok: true, reason: null, dir: 0, wheelLimit: +limit.toFixed(4), target: +clipped.toFixed(4)};
  // Product input chain: `render/input.ts:1611` steerIn = carRight(D) - carLeft(A),
  // `core/data/controls.ts:90-91` A=carLeft/D=carRight, and `vehicle.ts:1088`
  // v.steer = mobileSteerInput * sedanWheelLimit. PC drive-coach horizontal
  // loop is `e>0 -> down('a')` (A=+), i.e. delta>0 must press A (dir=-1 here,
  // since createDriveKeyAdapter maps dir<0 to KeyA). The old `clipped>0?1:-1`
  // pressed D and was the opposite sign: real run kept KeyA while yaw grew
  // 3.1416 -> 11.2146 (two turns) with delta ~= -0.9.
  return {ok: true, reason: null, dir: clipped > 0 ? -1 : 1,
    wheelLimit: +limit.toFixed(4), target: +clipped.toFixed(4)};
}

/** Curvature-bounded target speed (PC drive-coach, Nav2 RPP practice). Pure. */
export function buildPullOut(car, metres = 6) {
  if (!car || !Number.isFinite(car?.x) || !Number.isFinite(car?.z) || !Number.isFinite(car?.yaw) ||
      !(metres > 0) || !(metres <= 20)) return {ok: false, reason: 'oracle-invalid: pull-out-car-unexposed', point: null};
  // Product `boardDoorWorld` convention (core/world/vehicle.ts:765-772):
  // local +z (car heading) maps to world (sin(yaw), cos(yaw)).
  return {ok: true, reason: null,
    point: {x: +(car.x + Math.sin(car.yaw) * metres).toFixed(2),
      z: +(car.z + Math.cos(car.yaw) * metres).toFixed(2)}};
}

/** Product `core/data/mobileDriving.ts:3-8 sedanSteering` (pure): input inertia
 * rising 2/s, falling 2.7/s. `dir` is the controller's steering command. */
export function sedanSteeringInput(previous, dir, dt) {
  const raw = dir > 0 ? 1 : dir < 0 ? -1 : 0;
  const delta = raw - previous;
  const rising = previous === 0 || (delta > 0) === (previous > 0);
  const step = (rising ? 2 : 2.7) * Math.max(0, dt);
  return previous + Math.max(-step, Math.min(step, delta));
}

/**
 * PC `e = delta - v.steer` equivalent WITHOUT a QA `steer` field: the product
 * computes `v.steer = mobileSteerInput * sedanWheelLimit(speed)`
 * (`core/world/vehicle.ts:1088`) and `mobileSteerInput` is a deterministic
 * integral of OUR steering input (`sedanSteering`). Reconstructing it from the
 * verified command history is exact under the product model, unlike a noisy
 * yaw-rate inversion. Injected state machine, zero I/O.
 */
export function createSteerObserver(initial = 0) {
  let input = Number.isFinite(initial) ? Math.max(-1, Math.min(1, initial)) : 0;
  return {
    observe(dir, dtMs, speed) {
      input = sedanSteeringInput(input, dir, dtMs / 1000);
      return input * mobileWheelLimit(speed);
    },
    value: () => input,
  };
}

export const DRIVE_WHEELBASE_M = 2.6;

/** PC `e = delta - v.steer` equivalent when QA exposes no `steer` field.
 * Product `core/world/vehicle.ts:1088-1108`: yawRate ~= -steer*speed/WHEELBASE.
 * Pure; unidentifiable at low speed returns null (PC: car cannot turn standing). */
export function estimateSteerFromYaw(prev, cur, dtMs) {
  if (!prev || !cur || !finite(prev.yaw) || !finite(cur.yaw) || !finite(dtMs) || dtMs <= 0 ||
      !finite(cur.speed)) return null;
  const speed = Math.abs(cur.speed);
  if (speed < 0.5) return null;
  const yawRate = wrap(cur.yaw - prev.yaw) / (dtMs / 1000);
  return Math.atan(-DRIVE_WHEELBASE_M * yawRate / speed);
}

/** PC `e = delta - v.steer` loop, expressed in the PRODUCT MOBILE input frame.
 * `core/world/vehicle.ts:1088`: v.steer = mobileSteerInput * sedanWheelLimit,
 * and `render/input.ts:1611`: steerIn = carRight(D) - carLeft(A). PC's "A=+"
 * refers to its own v.steer sign; on mobile the reconstructed authoritative
 * value is `mobileSteerInput` ([-1,1]). So e = targetInput - currentInput and
 * dir>0 (KeyD) raises steerIn; deadzone releases so the product's 2.7/s
 * return-to-centre can work. Pure. */
export function steerCommand(delta, inputEst, car, o = DRIVE_DEFAULTS) {
  const limit = mobileWheelLimit(car?.speed ?? 0);
  const clipped = Math.max(-limit, Math.min(limit, delta));
  // Real-device A/B (2026-12-23): a continuous normalized target (1.941m
  // cross-track) and a minimum-hold hysteresis (2.348m) were both WORSE than
  // the sign target (1.259m), although the idealized simulator preferred them:
  // the reconstructed mobileSteerInput desynchronizes from the product under
  // real CDP/QA latency. Keep the真机-best sign target until QA exposes v.steer.
  const targetInput = Math.abs(clipped) <= o.steerDeadzone ? 0 : (clipped > 0 ? -1 : 1);
  const e = targetInput - (inputEst ?? 0);
  if (Math.abs(e) <= o.steerDeadzone) return {ok: true, reason: null, dir: 0,
    wheelLimit: +limit.toFixed(4), target: +clipped.toFixed(4), e: +e.toFixed(4)};
  return {ok: true, reason: null, dir: e > 0 ? 1 : -1,
    wheelLimit: +limit.toFixed(4), target: +clipped.toFixed(4), e: +e.toFixed(4)};
}

/** PC `drive-coach` 450/500ms short-press rhythm equivalent: keep a steering
 * direction for a minimum number of control steps to avoid 70ms chattering
 * (real run: 334 direction changes in 536 steps made the reconstructed
 * mobileSteerInput desynchronize from the product). Pure. */
export function applySteerHysteresis(dir, lastDir, holdLeft, minSteps = 3) {
  if (holdLeft > 0 && dir !== lastDir && lastDir !== 0)
    return {dir: lastDir, holdLeft: holdLeft - 1};
  if (dir !== lastDir && dir !== 0) return {dir, holdLeft: minSteps - 1};
  return {dir, holdLeft: 0};
}

export function targetSpeed(pursuit, o = DRIVE_DEFAULTS) {
  const kappa = Math.abs(pursuit.curvature ?? 0);
  const byCurvature = kappa > 1e-4 ? Math.sqrt(o.lateralAccel / kappa) : o.vmax;
  const near = (pursuit.remaining ?? Infinity) < 8 ? o.nearTargetSpeed : o.vmax;
  const alpha = Math.abs(pursuit.alpha ?? 0), cross = Math.abs(pursuit.crossTrack ?? 0);
  let v = Math.min(o.vmax, byCurvature, near);
  // PC drive-coach: slow down for cross-track error and large heading error;
  // keep >=2.2 m/s because the product car cannot turn while standing.
  if (cross > 2) v = Math.min(v, 2.2);
  if (alpha > 0.7) v = Math.min(v, 2.2);
  else if (alpha > 0.35) v = Math.min(v, 3.0);
  return +Math.max(0, v).toFixed(2);
}

/** Evaluate terminal arrival with a stable window; never a single frame. Pure. */
export function evaluateDriveOutcome({history = [], status = null, afterUi = null,
  steps = 0, maxCrossTrack = 0, driveMs = 0} = {}) {
  const near = history.slice(-DRIVE_DEFAULTS.stableSamples).every(h => h?.remaining <= DRIVE_DEFAULTS.arrivalRadius);
  const evidence = {steps, maxCrossTrack: +maxCrossTrack.toFixed(3), driveMs,
    stableWindow: DRIVE_DEFAULTS.stableSamples, near, inVehicle: status?.player?.inVehicle ?? null,
    panelsOpen: afterUi?.panelsOpen ?? null, dialogueOpen: afterUi?.dialogue?.open ?? null};
  if (!status || status.ok !== true) return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: drive-status-unexposed', evidence};
  if (status.player?.inVehicle !== true) return {ok: false, status: 'biz-fail', reason: 'biz-fail: drive-left-vehicle', evidence};
  if (!near) return {ok: false, status: 'biz-fail', reason: 'biz-fail: drive-arrival-unstable', evidence};
  if (maxCrossTrack > DRIVE_DEFAULTS.maxCrossTrack)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: drive-cross-track-exceeded', evidence};
  if (afterUi?.panelsOpen !== false || afterUi?.dialogue?.open !== false)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: unexpected-side-effects', evidence};
  return {ok: true, status: 'passed', reason: null, evidence};
}

/**
 * Run the bounded closed loop over injected adapters.
 * Required: `readStatus`, `readEntities`, `readWaypoints`, `drive`, `record`,
 * `sleep`; `readSurface`/`onState` optional. `drive({dir, throttle, brake, ms})`
 * is the injected high-frequency action channel (scrcpy stick / HUD rects).
 * Returns `{ok,status,reason,steps,evidence,textInfo}`; throws canonical reasons.
 */
export async function runDriveClosedLoop({
  readStatus, readEntities, readWaypoints, drive,
  readSurface = null, readObstacles = null, record = async () => {}, sleep = async () => {}, onState = null, options = {},
} = {}) {
  for (const [name, fn] of Object.entries({readStatus, readEntities, readWaypoints, drive, record, sleep}))
    if (typeof fn !== 'function') throw new Error('env-block: drive-loop-arguments-invalid');
  if (onState !== null && typeof onState !== 'function') throw new Error('env-block: drive-loop-arguments-invalid');
  const o = {...DRIVE_DEFAULTS, ...options};
  if (![o.maxSteps, o.pollMs, o.maxMs, o.stuckMs, o.recoveryCycles].every(Number.isSafeInteger) ||
      o.maxSteps < 1 || o.maxSteps > 2000 || o.pollMs < 10 || o.pollMs > 2000 ||
      o.arrivalRadius <= 0 || o.maxSegmentM <= 0)
    throw new Error('env-block: drive-loop-options-invalid');
  const reasonOf = (message, error) => {
    const text = typeof message === 'string' ? message : '';
    if (/^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(text)) return text;
    // High-frequency polling can exhaust the persistent QA/socket channel;
    // classify transport failures honestly instead of calling it a business failure.
    const chain = `${text} ${String(error?.cause?.message ?? '')} ${String(error?.cause?.code ?? '')}`;
    if (/fetch failed|UND_ERR_SOCKET|other side closed|ECONNRESET|socket hang up/i.test(chain))
      return 'env-block: drive-qa-channel-unavailable';
    return 'biz-fail: drive-loop-failed';
  };
  const history = [], textInfo = [];
  const started = Date.now();
  let status = null, afterUi = null, steps = 0, maxCrossTrack = 0, reason = null, terminal = null;
  try {
    status = await readStatus();
    const entities = await readEntities();
    const gate = evaluateDriveState(status, entities);
    if (!gate.ok) throw new Error(gate.reason);
    const waypoints = await readWaypoints(gate.car);
    const plan = buildDrivePlan(gate.car, waypoints, {maxSegmentM: o.maxSegmentM});
    if (!plan.ok) throw new Error(plan.reason);
    await record({stage: 'drive-plan', points: plan.points.length, from: gate.car});
    textInfo.push({stage: 'drive-plan', points: plan.points.length});
    // PC `drive-planner` clearance ladder / capsule sweep gate, injected so the
    // loop can be verified offline before any real car is driven.
    if (typeof readObstacles === 'function') {
      const built = buildDriveObstacleIndex(await readObstacles(gate.car));
      if (!built.ok) throw new Error(built.reason);
      if (built.index) {
        const sweep = drivePathClear(built.index, plan.points, driveCapsule(gate.car));
        await record({stage: 'drive-path-clear', ok: sweep.ok === true,
          seg: sweep.seg ?? null, bad: sweep.bad ?? null, sources: built.sources});
        if (!sweep.ok) throw new Error('data-precondition: drive-path-blocked');
      }
    }
    let lastS = null, arrivalStable = 0;
    const steerObserver = createSteerObserver();
    while (steps < o.maxSteps && Date.now() - started < o.maxMs) {
      status = await readStatus();
      afterUi = readSurface ? await readSurface() : null;
      const live = await readEntities();
      const state = evaluateDriveState(status, live, {uid: gate.car.uid});
      if (!state.ok) throw new Error(state.reason);
      const pp = purePursuit(state.car, plan.points, o, lastS);
      if (!pp.ok) throw new Error(pp.reason);
      const steer = steerCommand(pp.delta, steerObserver.value(), state.car, o);
      lastS = Number.isFinite(pp.s) ? pp.s : lastS;
      const vTarget = targetSpeed(pp, o);
      history.push({step: steps + 1, x: state.car.x, z: state.car.z, yaw: state.car.yaw,
        speed: state.car.speed, remaining: pp.remaining, crossTrack: pp.crossTrack,
        delta: pp.delta, dir: steer.dir, vTarget});
      maxCrossTrack = Math.max(maxCrossTrack, pp.crossTrack);
      await record({stage: 'drive-track', step: steps + 1, ...history.at(-1)});
      // PC drive-coach `distEnd<2.5 -> releaseAll(); arrived`: do not demand a
      // low-speed stable window (the product needs >=2.2m/s to steer at all).
      if (pp.remaining <= o.arrivalRadius) {
        arrivalStable += 1;
        const stop = await drive({dir: 0, throttle: false, brake: true, ms: o.pollMs,
          car: state.car, pursuit: pp});
        if (!stop || stop.ok !== true) throw new Error('input-invalid: drive-input-unverified');
        if (arrivalStable >= o.stableSamples) { terminal = 'arrived-at-stand-point'; break; }
        steps += 1;
        await sleep(o.pollMs);
        continue;
      }
      arrivalStable = 0;
      const action = await drive({dir: steer.dir, throttle: state.car.speed < Math.max(vTarget, 2.2),
        brake: state.car.speed > vTarget + 1, ms: o.pollMs, car: state.car, pursuit: pp});
      if (!action || action.ok !== true) throw new Error('input-invalid: drive-input-unverified');
      // Feed the VERIFIED command into the product-equivalent wheel-angle
      // observer; a failed/unverified command must never advance it.
      steerObserver.observe(steer.dir, o.pollMs, state.car.speed);
      steps += 1;
      await sleep(o.pollMs);
    }
    const outcome = evaluateDriveOutcome({history, status, afterUi, steps, maxCrossTrack,
      driveMs: Date.now() - started});
    await onState?.(outcome.ok ? 'drive-advanced' : 'drive-failed', {terminal, outcome});
    return {ok: outcome.ok, status: outcome.status, reason: outcome.ok ? null : outcome.reason,
      terminal: terminal ?? (outcome.ok ? 'arrived-at-stand-point' : null),
      steps, evidence: outcome.evidence, textInfo};
  } catch (error) {
    reason = reasonOf(error?.message, error);
    await record({stage: 'drive-loop-error', reason, error: sanitizeError(error)});
    await onState?.('drive-failed', {reason});
    return {ok: false, status: reason.split(': ')[0], reason, terminal, steps,
      evidence: {steps, maxCrossTrack: +maxCrossTrack.toFixed(3), driveMs: Date.now() - started}, textInfo};
  }
}
