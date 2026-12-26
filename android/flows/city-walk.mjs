/**
 * Obstacle-avoiding short-to-medium city walk helper for Android specs.
 *
 * Layer: flows/ — bridges product `/__qa/path` (`location.ts findWalkPath`,
 * which routes around buildings, furniture and parked vehicles) with the
 * ported Pure Pursuit route geometry (`walk-geometry.mjs`) and the calibrated
 * QA joystick transform (`movement-axes.mjs`).
 *
 * Features:
 *   - Uses product navmesh/grid waypoints via `runtime.readPath(x, z, y)`
 *     instead of blind straight-line walking.
 *   - Corner-cutting guard: aims directly at nearby interior waypoints so
 *     tight turns around vehicle corners or tables do not clip the obstacle.
 *   - Bounded unstuck + replan (up to `maxReplans = 2`, matching `qa-walk-run`):
 *     on stall or off-path, releases the stick, backs off + sidesteps when
 *     stalled, and re-queries `/__qa/path`.
 *   - Fail-closed and release-safe: always releases the walk stick on exit.
 */
import {createWalkGeometry} from './walk-geometry.mjs';
import {stickVectorTowardWorldDirection} from './movement-axes.mjs';
import {buildLocalObstaclesFromEntities, chooseLocalWalkHeading} from './walk-obstacles.mjs';

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const radToDeg = rad => rad * 180 / Math.PI;
const bearingDegOf = (dx, dz) => Math.atan2(dx, dz) * 180 / Math.PI;

/**
 * Normalize a QA `/__qa/path` payload into a deduplicated XZ polyline
 * `[[x, z], ...]` with cumulative arc lengths for each vertex.
 * Returns `{ok, source, points, cumS, pathLength, reason}`.
 */
export function buildWalkPolyline(start, target, pathResponse, {allowDirectFallback = false} = {}) {
  if (!start || ![start.x, start.z].every(Number.isFinite)
      || !target || ![target.x, target.z].every(Number.isFinite)) {
    return {ok: false, reason: 'walk-endpoints-invalid', source: null, points: [], cumS: [], pathLength: 0};
  }
  const raw = [];
  let source = null;
  const waypoints = Array.isArray(pathResponse?.waypoints) ? pathResponse.waypoints : [];
  if (pathResponse?.ok === true && waypoints.length > 0) {
    source = 'qa-path';
    const from = pathResponse.from && [pathResponse.from.x, pathResponse.from.z].every(Number.isFinite)
      ? [pathResponse.from.x, pathResponse.from.z] : [start.x, start.z];
    raw.push(from);
    for (const q of waypoints) {
      if (q && [q.x, q.z].every(Number.isFinite)) raw.push([q.x, q.z]);
    }
    const last = raw[raw.length - 1];
    if (!last || Math.hypot(last[0] - target.x, last[1] - target.z) >= 0.1) {
      raw.push([target.x, target.z]);
    }
  } else if (allowDirectFallback === true) {
    source = 'direct-fallback';
    raw.push([start.x, start.z], [target.x, target.z]);
  } else {
    return {ok: false, reason: 'walk-path-unavailable', source: null, points: [], cumS: [], pathLength: 0};
  }

  // Deduplicate near-coincident vertices (< 0.05m) so createWalkGeometry sees valid segments.
  const points = [raw[0]];
  for (let i = 1; i < raw.length; i += 1) {
    const prev = points[points.length - 1];
    if (Math.hypot(raw[i][0] - prev[0], raw[i][1] - prev[1]) >= 0.05) {
      points.push(raw[i]);
    }
  }
  if (points.length < 2) {
    return {ok: false, reason: 'walk-path-degenerate', source, points, cumS: [0], pathLength: 0};
  }
  const cumS = [0];
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    cumS.push(cumS[i - 1] + len);
  }
  const pathLength = cumS[cumS.length - 1];
  if (!Number.isFinite(pathLength) || pathLength <= 0) {
    return {ok: false, reason: 'walk-path-degenerate', source, points, cumS, pathLength: 0};
  }
  return {ok: true, reason: null, source, points, cumS, pathLength};
}

/**
 * Select the world-space aim point for the current control tick.
 * Prevents Pure Pursuit from cutting tight corners (such as rounding the rear
 * corner of a smuggler van or a cash table): when an interior waypoint lies
 * ahead within `cornerGuardM` (and > 0.25m away), aim directly at that corner
 * before looking past it onto the next segment.
 */
export function selectAimPoint(polyline, progressS, player, advisory, {cornerGuardM = 1.25} = {}) {
  const {points, cumS} = polyline;
  for (let i = 1; i < points.length - 1; i += 1) {
    if (cumS[i] <= progressS + 0.05) continue;
    const [wx, wz] = points[i];
    const distToCorner = Math.hypot(wx - player.x, wz - player.z);
    if (distToCorner > 0.25 && distToCorner <= Math.max(cornerGuardM, advisory.lookahead ?? 0.9)) {
      return {x: wx, z: wz, kind: 'corner-waypoint', waypointIndex: i};
    }
    break;
  }
  return {x: advisory.aim.x, z: advisory.aim.z, kind: 'lookahead', waypointIndex: null};
}

/**
 * Execute a short back-off + sidestep maneuver (adapted from PC `walk-coach`
 * stall recovery) to free a player wedged against a vehicle corner or wall.
 */
async function performUnstuck(runtime, {player, blockedDir, attemptIndex, sleep}) {
  const len = Math.hypot(blockedDir.x, blockedDir.z);
  const bx = len > 1e-4 ? -blockedDir.x / len : -Math.sin(player.camYaw);
  const bz = len > 1e-4 ? -blockedDir.z / len : -Math.cos(player.camYaw);
  // Alternate left/right perpendicular sidestep across retries.
  const sign = attemptIndex % 2 === 0 ? 1 : -1;
  const sx = -bz * sign;
  const sz = bx * sign;

  const backVec = stickVectorTowardWorldDirection({
    worldX: bx, worldZ: bz, cameraYaw: player.camYaw, magnitude: 0.65,
  });
  await runtime.setWalkStick({right: backVec.right, forward: backVec.forward});
  await sleep(300);

  const sideVec = stickVectorTowardWorldDirection({
    worldX: sx, worldZ: sz, cameraYaw: player.camYaw, magnitude: 0.65,
  });
  await runtime.setWalkStick({right: sideVec.right, forward: sideVec.forward});
  await sleep(320);

  await runtime.releaseWalkStick();
  await sleep(120);
}

/**
 * Walk the player from their current position to `target` using product
 * `/__qa/path` obstacle avoidance, `walk-geometry` Pure Pursuit steering with
 * corner-cutting guard, and bounded unstuck + replan recovery.
 *
 * Always releases the walk stick in `finally` if any stick input was sent.
 */
export async function walkToTarget(runtime, target, {
  radius = 0.55,
  timeoutMs = 18_000,
  pollMs = 120,
  stuckMs = 1800,
  maxReplans = 2,
  lookaheadM = 0.9,
  expectedScene = 'roam',
  allowDirectFallback = false,
  obstacleIndex = null,
  ignoreObstacleIds = [],
  useLocalCapsuleAvoidance = true,
  sleep = defaultSleep,
  now = () => Date.now(),
} = {}) {
  if (!target || ![target.x, target.z].every(Number.isFinite)) {
    return {ok: false, reason: 'walk-point-invalid'};
  }
  const readValidStatus = async () => {
    const s = await runtime.readStatus().catch(() => null);
    const p = s?.player;
    const valid = s?.ok === true && s.scene?.locId === expectedScene
      && p?.inVehicle !== true && p?.swimming !== true
      && [p?.x, p?.z, p?.camYaw].every(Number.isFinite);
    return valid ? {ok: true, status: s, player: p} : {ok: false, status: s, player: null};
  };

  const initial = await readValidStatus();
  if (!initial.ok) return {ok: false, reason: 'walk-status-unavailable'};

  const initialDist = Math.hypot(target.x - initial.player.x, target.z - initial.player.z);
  if (initialDist <= radius && Number.isFinite(initial.player.speed) && initial.player.speed <= 0.3) {
    return {
      ok: true, method: 'walk', alreadyThere: true, source: 'already-there',
      waypointsCount: 0, replans: 0, unstuckCount: 0, dist: initialDist, elapsedMs: 0,
    };
  }

  const planFrom = async player => {
    let pathRes = null;
    if (typeof runtime.readPath === 'function') {
      pathRes = await runtime.readPath(target.x, target.z, target.y ?? null).catch(() => null);
    }
    const poly = buildWalkPolyline(player, target, pathRes, {allowDirectFallback});
    if (!poly.ok) return {ok: false, reason: poly.reason, poly};
    return {ok: true, poly, suggest: createWalkGeometry(poly.points)};
  };

  const loadObstacles = async origin => {
    if (!useLocalCapsuleAvoidance) return null;
    if (obstacleIndex) return obstacleIndex;
    if (typeof runtime.readEntities !== 'function') return null;
    const entities = await runtime.readEntities(
      '?includeInteractables=true&includeContainers=false&includeVehicles=true&limit=96',
    ).catch(() => null);
    if (entities?.ok !== true) return null;
    return buildLocalObstaclesFromEntities(entities, {origin, ignoreIds: ignoreObstacleIds});
  };

  let activeObstacles = await loadObstacles(initial.player);

  let plan = await planFrom(initial.player);
  if (!plan.ok) {
    return {
      ok: false, reason: plan.reason, source: null,
      waypointsCount: 0, replans: 0, unstuckCount: 0,
      obstacleCount: activeObstacles?.count ?? 0, vfhDeflections: 0,
      dist: initialDist, elapsedMs: 0,
    };
  }

  const startedAt = now();
  let stickDown = false;
  let lastS = null;
  let replans = 0;
  let unstuckCount = 0;
  let vfhDeflections = 0;
  let avoidSide = 0;
  let lastProgressPos = {x: initial.player.x, z: initial.player.z};
  let lastProgressAt = startedAt;
  let lastAimDir = {x: target.x - initial.player.x, z: target.z - initial.player.z};
  let lastDist = initialDist;

  try {
    while (now() - startedAt <= timeoutMs) {
      const sample = await readValidStatus();
      if (!sample.ok) return {ok: false, reason: 'walk-status-unavailable', replans, unstuckCount, dist: lastDist};
      const p = sample.player;
      const dist = Math.hypot(target.x - p.x, target.z - p.z);
      lastDist = dist;

      if (dist <= radius) {
        if (stickDown) {
          await runtime.releaseWalkStick();
          stickDown = false;
        }
        const settleDeadline = now() + 2500;
        let settled = Number.isFinite(p.speed) && p.speed <= 0.3;
        while (!settled && now() <= settleDeadline) {
          await sleep(100);
          const st = await runtime.readStatus().catch(() => null);
          if (Number.isFinite(st?.player?.speed) && st.player.speed <= 0.3) {
            settled = true;
            break;
          }
        }
        return settled
          ? {
            ok: true, method: 'walk', alreadyThere: false, source: plan.poly.source,
            waypointsCount: plan.poly.points.length, replans, unstuckCount,
            obstacleCount: activeObstacles?.count ?? 0, vfhDeflections,
            dist, elapsedMs: now() - startedAt,
          }
          : {
            ok: false, reason: 'walk-stop-unverified', source: plan.poly.source,
            waypointsCount: plan.poly.points.length, replans, unstuckCount,
            obstacleCount: activeObstacles?.count ?? 0, vfhDeflections,
            dist, elapsedMs: now() - startedAt,
          };
      }

      if (Math.hypot(p.x - lastProgressPos.x, p.z - lastProgressPos.z) >= 0.06) {
        lastProgressPos = {x: p.x, z: p.z};
        lastProgressAt = now();
      }

      const speed = Number.isFinite(p.speed) && p.speed >= 0 ? p.speed : 0;
      const advisory = plan.suggest(
        {x: p.x, z: p.z, speed, cameraYaw: radToDeg(p.camYaw)},
        lastS,
        {lookaheadM},
      );
      const stalled = now() - lastProgressAt >= stuckMs;
      const offPath = advisory.ok !== true;

      if (offPath || stalled) {
        const failureReason = stalled ? 'walk-stuck' : 'walk-off-path';
        if (stickDown) {
          await runtime.releaseWalkStick();
          stickDown = false;
        }
        if (replans >= maxReplans) {
          return {
            ok: false, reason: failureReason, source: plan.poly.source,
            waypointsCount: plan.poly.points.length, replans, unstuckCount,
            dist, elapsedMs: now() - startedAt,
          };
        }
        if (stalled) {
          stickDown = true;
          await performUnstuck(runtime, {player: p, blockedDir: lastAimDir, attemptIndex: unstuckCount, sleep});
          stickDown = false;
          unstuckCount += 1;
        }
        const after = await readValidStatus();
        if (!after.ok) return {ok: false, reason: 'walk-status-unavailable', replans, unstuckCount, dist};
        const replanned = await planFrom(after.player);
        if (!replanned.ok) {
          return {
            ok: false, reason: replanned.reason, source: plan.poly.source,
            waypointsCount: plan.poly.points.length, replans, unstuckCount,
            dist, elapsedMs: now() - startedAt,
          };
        }
        plan = replanned;
        if (!obstacleIndex) activeObstacles = await loadObstacles(after.player);
        lastS = null;
        avoidSide = 0;
        replans += 1;
        lastProgressPos = {x: after.player.x, z: after.player.z};
        lastProgressAt = now();
        continue;
      }

      lastS = advisory.s;
      const aim = selectAimPoint(plan.poly, advisory.s, p, advisory);
      let worldX = aim.x - p.x;
      let worldZ = aim.z - p.z;
      if (Math.hypot(worldX, worldZ) < 1e-4) {
        await sleep(pollMs);
        continue;
      }
      // Local pedestrian capsule sweep + VFH deflection (aligned with PC
      // vehicle-geom / vfh): catches dynamic vehicles, open van rear doors,
      // and tight table corners before the player wedges into a narrow gap.
      if (activeObstacles && activeObstacles.count > 0 && dist > radius + 0.15) {
        // While wall-following around a wide obstacle, evaluate clearance
        // toward the target itself (not the 0.9m near lookahead that pulls
        // the walker back onto the blocked centerline) and only exit wall-mode
        // once a longer clear corridor opens (matching PC walk-coach wallMode).
        const refX = avoidSide !== 0 ? target.x - p.x : worldX;
        const refZ = avoidSide !== 0 ? target.z - p.z : worldZ;
        const goalDeg = bearingDegOf(refX, refZ);
        const sweepMax = clamp(dist, 0.8, 2.2);
        const minClear = avoidSide !== 0
          ? Math.min(1.8, dist * 0.85)
          : Math.min(1.05, Math.max(0.55, dist * 0.75));
        const local = chooseLocalWalkHeading(activeObstacles, p.x, p.z, goalDeg, {
          maxDist: sweepMax, minClear, preferredSide: avoidSide,
        });
        if (local.deflected && !local.blocked) {
          vfhDeflections += 1;
          avoidSide = Math.sign(local.offsetDeg);
          const rad = local.bearingDeg * Math.PI / 180;
          worldX = Math.sin(rad);
          worldZ = Math.cos(rad);
        } else if (!local.deflected) {
          avoidSide = 0;
        }
      }
      lastAimDir = {x: worldX, z: worldZ};
      const mag = dist < 0.9 ? 0.28
        : dist < 1.5 ? 0.42
          : clamp(advisory.targetSpeed / 4.25, 0.45, 0.85);
      const vector = stickVectorTowardWorldDirection({
        worldX, worldZ, cameraYaw: p.camYaw, magnitude: mag,
      });
      await runtime.setWalkStick({right: vector.right, forward: vector.forward});
      stickDown = true;
      await sleep(pollMs);
    }
    return {
      ok: false, reason: 'walk-timeout', source: plan.poly.source,
      waypointsCount: plan.poly.points.length, replans, unstuckCount,
      dist: lastDist, elapsedMs: now() - startedAt,
    };
  } finally {
    if (stickDown) {
      await runtime.releaseWalkStick().catch(() => null);
    }
  }
}
