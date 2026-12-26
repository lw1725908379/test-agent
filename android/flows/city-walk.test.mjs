/**
 * Offline 2D physics simulation & unit tests for `city-walk.mjs`.
 *
 * Reproduces the real RN-028 smuggler-van + cash-table obstacle geometry
 * (van rear at (225.95, 410.8), cash table stand at (227.7, 407.75), solid
 * van AABB blocking the straight line between them) and verifies:
 *   1. Obstacle-avoiding `/__qa/path` waypoints + corner-cutting guard walk
 *      cleanly around the van with 0 collisions and 0 stalls.
 *   2. Mid-route stall triggers back-off/sidestep unstuck + replan and arrives.
 *   3. Off-path drift (>3m) triggers replan and recovers.
 *   4. Persistent blockage fails closed after `maxReplans` and releases stick.
 *   5. Unreachable path fails closed with 0 stick input when fallback disabled.
 *   6. Already-at-target short-circuits with 0 stick input.
 *   7. Non-zero camera yaw (PI/2, -PI/3) steers along the polyline accurately.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildWalkPolyline, selectAimPoint, walkToTarget} from './city-walk.mjs';
import {
  buildLocalObstaclesFromEntities, buildObstacleIndex, buildSmugglerVanSolids,
  chooseLocalWalkHeading, createObbSolid, pointToObbDistance, sweepWalkCapsule,
} from './walk-obstacles.mjs';

/**
 * Create a deterministic 2D physics simulator using the exact QA joystick
 * kinematics (`mx = sin(yaw)*forward - cos(yaw)*right`,
 * `mz = cos(yaw)*forward + sin(yaw)*right`, `qaReadonlyDiag.ts:637`) and solid
 * AABB obstacles with player radius.
 */
function createWalkSimulator({
  start,
  camYaw = 0,
  obstacles = [],
  pathPlanner,
  playerRadius = 0.35,
  maxSpeed = 4.25,
  onTick = null,
} = {}) {
  const player = {x: start.x, y: start.y ?? 0.19, z: start.z, camYaw, speed: 0};
  let stick = {right: 0, forward: 0};
  let stickActive = false;
  let clockMs = 0;
  let setStickCalls = 0;
  let releaseCalls = 0;
  let pathCalls = 0;
  let collisions = 0;
  const trace = [{x: player.x, z: player.z}];

  /** Test whether circle (x, z, playerRadius) intersects any active AABB obstacle. */
  const hitsObstacle = (x, z) => obstacles.some(box => {
    if (box.active === false) return false;
    const cx = Math.max(box.minX, Math.min(x, box.maxX));
    const cz = Math.max(box.minZ, Math.min(z, box.maxZ));
    return Math.hypot(x - cx, z - cz) < playerRadius;
  });

  /** Advance simulated time by `dtMs` in 20ms substeps with axis-slide collision. */
  const advance = dtMs => {
    const steps = Math.max(1, Math.ceil(dtMs / 20));
    const stepS = (dtMs / steps) / 1000;
    for (let i = 0; i < steps; i += 1) {
      clockMs += dtMs / steps;
      if (onTick) onTick({clockMs, player, obstacles});
      if (!stickActive || (stick.right === 0 && stick.forward === 0)) {
        player.speed = 0;
        continue;
      }
      const mx = Math.sin(player.camYaw) * stick.forward - Math.cos(player.camYaw) * stick.right;
      const mz = Math.cos(player.camYaw) * stick.forward + Math.sin(player.camYaw) * stick.right;
      const mag = Math.min(1, Math.hypot(mx, mz));
      const vx = mx * maxSpeed;
      const vz = mz * maxSpeed;
      const nx = player.x + vx * stepS;
      const nz = player.z + vz * stepS;
      if (!hitsObstacle(nx, nz)) {
        player.x = nx;
        player.z = nz;
        player.speed = mag * maxSpeed;
      } else {
        collisions += 1;
        // Axis-aligned wall slide; if both axes blocked, player stalls.
        const slideX = !hitsObstacle(nx, player.z);
        const slideZ = !hitsObstacle(player.x, nz);
        if (slideX) {
          player.x = nx;
          player.speed = Math.abs(vx);
        } else if (slideZ) {
          player.z = nz;
          player.speed = Math.abs(vz);
        } else {
          player.speed = 0;
        }
      }
    }
    trace.push({x: player.x, z: player.z});
  };

  const runtime = {
    readStatus: async () => ({
      ok: true,
      scene: {locId: 'roam'},
      player: {
        x: player.x, y: player.y, z: player.z, camYaw: player.camYaw,
        speed: player.speed, grounded: true, swimming: false, inVehicle: false,
      },
    }),
    readPath: async (tx, tz, ty) => {
      pathCalls += 1;
      return pathPlanner({from: {x: player.x, y: player.y, z: player.z}, to: {x: tx, y: ty, z: tz}, call: pathCalls});
    },
    setWalkStick: async ({right = 0, forward = 0}) => {
      setStickCalls += 1;
      stick = {right, forward};
      stickActive = true;
      return {ok: true};
    },
    releaseWalkStick: async () => {
      releaseCalls += 1;
      stick = {right: 0, forward: 0};
      stickActive = false;
      player.speed = 0;
      return {released: true};
    },
  };

  return {
    runtime,
    player,
    sleep: async ms => { advance(ms); },
    now: () => clockMs,
    stats: () => ({
      clockMs, setStickCalls, releaseCalls, pathCalls, collisions, stickActive, trace,
    }),
  };
}

test('buildWalkPolyline normalizes QA waypoints, appends target, and rejects unavailable paths by default', () => {
  const missing = buildWalkPolyline({x: 0, z: 0}, {x: 5, z: 0}, {ok: false});
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'walk-path-unavailable');

  const fallback = buildWalkPolyline({x: 0, z: 0}, {x: 5, z: 0}, {ok: false}, {allowDirectFallback: true});
  assert.equal(fallback.ok, true);
  assert.equal(fallback.source, 'direct-fallback');
  assert.deepEqual(fallback.points, [[0, 0], [5, 0]]);

  const qa = buildWalkPolyline(
    {x: 225.95, z: 410.8},
    {x: 227.7, z: 407.75},
    {ok: true, from: {x: 225.95, z: 410.8}, waypoints: [{x: 225.95, z: 410.8}, {x: 225.2, z: 408.2}, {x: 227.65, z: 407.75}]},
  );
  assert.equal(qa.ok, true);
  assert.equal(qa.source, 'qa-path');
  // Duplicate start removed, close end (<0.1m) not duplicated.
  assert.equal(qa.points.length, 3);
  assert.ok(qa.pathLength > 4);
});

test('selectAimPoint guards tight interior corners against Pure Pursuit corner cutting', () => {
  const poly = buildWalkPolyline(
    {x: 225.95, z: 410.8},
    {x: 227.7, z: 407.75},
    {ok: true, from: {x: 225.95, z: 410.8}, waypoints: [{x: 225.2, z: 408.0}, {x: 227.7, z: 407.75}]},
  );
  // Approaching the van's rear-left corner (0.8m away): must aim at the corner, not cut across to x=227.
  const aim = selectAimPoint(poly, 2.1, {x: 225.4, z: 408.75}, {lookahead: 1.2, aim: {x: 226.4, z: 407.85}});
  assert.equal(aim.kind, 'corner-waypoint');
  assert.equal(aim.x, 225.2);
  assert.equal(aim.z, 408.0);
});

test('Case 1: RN-028 smuggler van rear -> cash table avoids van collision with 0 collisions and 0 stalls', async () => {
  // Van body occupies x=[226.5, 232.0], z=[408.8, 412.2]; straight line from
  // (225.95, 410.8) to (227.7, 407.75) cuts straight through the left corner.
  const vanBody = {minX: 226.5, maxX: 232.0, minZ: 408.8, maxZ: 412.2};
  const sim = createWalkSimulator({
    start: {x: 225.95, z: 410.8},
    camYaw: Math.PI / 2,
    obstacles: [vanBody],
    pathPlanner: ({from, to}) => ({
      ok: true,
      from,
      to,
      waypoints: [{x: 225.4, z: 408.0}, {x: to.x, z: to.z}],
    }),
  });

  const res = await walkToTarget(sim.runtime, {x: 227.7, y: 0.19, z: 407.75}, {
    sleep: sim.sleep, now: sim.now,
  });
  const st = sim.stats();
  assert.equal(res.ok, true);
  assert.equal(res.source, 'qa-path');
  assert.equal(res.replans, 0);
  assert.equal(res.unstuckCount, 0);
  assert.equal(st.collisions, 0);
  assert.equal(st.stickActive, false);
  assert.ok(st.releaseCalls >= 1);
  assert.ok(res.dist <= 0.55);
});

test('Case 2: mid-route stall triggers back-off/sidestep unstuck + replan and reaches target', async () => {
  // A closed gate blocks the first straight path; after first replan, planner routes around it.
  const gate = {minX: 2.0, maxX: 3.0, minZ: -1.5, maxZ: 1.5};
  const sim = createWalkSimulator({
    start: {x: 0, z: 0},
    camYaw: -Math.PI / 3,
    obstacles: [gate],
    pathPlanner: ({from, to, call}) => {
      if (call === 1) {
        return {ok: true, from, to, waypoints: [{x: to.x, z: to.z}]};
      }
      return {ok: true, from, to, waypoints: [{x: 1.2, z: 2.6}, {x: 3.8, z: 2.6}, {x: to.x, z: to.z}]};
    },
  });

  const res = await walkToTarget(sim.runtime, {x: 5, y: 0, z: 0}, {
    sleep: sim.sleep, now: sim.now, stuckMs: 600, maxReplans: 2,
  });
  const st = sim.stats();
  assert.equal(res.ok, true);
  assert.equal(res.replans, 1);
  assert.equal(res.unstuckCount, 1);
  assert.equal(st.stickActive, false);
  assert.ok(res.dist <= 0.55);
});

test('Case 3: off-path drift (>3m) triggers replan and recovers without unstuck', async () => {
  let teleportedOnce = false;
  const sim = createWalkSimulator({
    start: {x: 0, z: 0},
    camYaw: 0,
    obstacles: [],
    onTick: ({clockMs, player}) => {
      if (!teleportedOnce && clockMs >= 300) {
        teleportedOnce = true;
        player.z += 5.0; // Knocked 5m off the planned x-axis route.
      }
    },
    pathPlanner: ({from, to}) => ({
      ok: true, from, to, waypoints: [{x: to.x, z: to.z}],
    }),
  });

  const res = await walkToTarget(sim.runtime, {x: 8, y: 0, z: 0}, {
    sleep: sim.sleep, now: sim.now, maxReplans: 2,
  });
  assert.equal(res.ok, true);
  assert.equal(res.replans, 1);
  assert.equal(res.unstuckCount, 0);
  assert.equal(sim.stats().stickActive, false);
});

test('Case 4: persistent blockage fails closed after maxReplans and always releases stick', async () => {
  const wall = {minX: 1.5, maxX: 2.5, minZ: -50, maxZ: 50};
  const sim = createWalkSimulator({
    start: {x: 0, z: 0},
    camYaw: 0,
    obstacles: [wall],
    pathPlanner: ({from, to}) => ({ok: true, from, to, waypoints: [{x: to.x, z: to.z}]}),
  });

  const res = await walkToTarget(sim.runtime, {x: 5, y: 0, z: 0}, {
    sleep: sim.sleep, now: sim.now, stuckMs: 500, maxReplans: 2,
  });
  const st = sim.stats();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'walk-stuck');
  assert.equal(res.replans, 2);
  assert.equal(res.unstuckCount, 2);
  assert.equal(st.stickActive, false);
  assert.ok(st.releaseCalls >= 1);
});

test('Case 5: unavailable path fails closed with 0 stick input when fallback is disabled', async () => {
  const sim = createWalkSimulator({
    start: {x: 0, z: 0},
    pathPlanner: () => ({ok: false, waypoints: []}),
  });
  const res = await walkToTarget(sim.runtime, {x: 5, y: 0, z: 0}, {
    sleep: sim.sleep, now: sim.now, allowDirectFallback: false,
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'walk-path-unavailable');
  assert.equal(sim.stats().setStickCalls, 0);
  assert.equal(sim.stats().releaseCalls, 0);
});

test('Case 6: already inside arrival radius short-circuits with 0 stick input', async () => {
  const sim = createWalkSimulator({
    start: {x: 227.6, z: 407.8},
    pathPlanner: () => { throw new Error('should not query path'); },
  });
  const res = await walkToTarget(sim.runtime, {x: 227.7, y: 0.19, z: 407.75}, {
    sleep: sim.sleep, now: sim.now,
  });
  assert.equal(res.ok, true);
  assert.equal(res.alreadyThere, true);
  assert.equal(sim.stats().setStickCalls, 0);
  assert.equal(sim.stats().pathCalls, 0);
});

test('Case 7: smuggler van 3-OBB model (body + two 20-deg rear doors) blocks narrow left gap in capsule sweep', () => {
  const van = {id: 'smuggler', kind: 'city_smuggler', x: 229.5, z: 410.8, yaw: Math.PI / 2};
  const solids = buildSmugglerVanSolids(van);
  assert.equal(solids.length, 3);
  assert.deepEqual(solids.map(s => s.kind), ['smuggler-body', 'smuggler-rear-door', 'smuggler-rear-door']);

  const idx = buildObstacleIndex(solids);
  // From van rear stand (225.95, 410.8) straight toward cash stand (227.7, 407.75):
  // bearing points across the rear-left corner + open left door -> capsule sweep must see obstruction.
  const goalDeg = Math.atan2(227.7 - 225.95, 407.75 - 410.8) * 180 / Math.PI;
  const clear = sweepWalkCapsule(idx, 225.95, 410.8, goalDeg, {maxDist: 2.5});
  assert.ok(clear < 1.5, `expected rear-left corner/door to restrict clearance, got ${clear}`);

  const chosen = chooseLocalWalkHeading(idx, 225.95, 410.8, goalDeg, {maxDist: 2.0, minClear: 1.2});
  assert.equal(chosen.deflected, true);
  assert.ok(chosen.clear > chosen.directClear);
});

test('Case 8: local capsule sweep + VFH steers around a dynamic parked vehicle even when /__qa/path gives a straight line', async () => {
  // Dynamic vehicle parked directly on the straight path between (0,0) and (8,0);
  // QA static path is unaware of it and returns a straight line.
  const parkedCar = {id: 'veh_1', x: 4.0, z: 0.2, yaw: 0, hx: 1.02, hz: 2.05};
  const carObb = createObbSolid({x: parkedCar.x, z: parkedCar.z, yaw: parkedCar.yaw, hx: parkedCar.hx, hz: parkedCar.hz});
  const sim = createWalkSimulator({
    start: {x: 0, z: 0},
    camYaw: Math.PI / 4,
    obstacles: [{minX: carObb.x0, maxX: carObb.x1, minZ: carObb.z0, maxZ: carObb.z1}],
    pathPlanner: ({from, to}) => ({ok: true, from, to, waypoints: [{x: to.x, z: to.z}]}),
  });
  sim.runtime.readEntities = async () => ({ok: true, vehicles: [parkedCar], interactables: []});

  const res = await walkToTarget(sim.runtime, {x: 8.0, y: 0, z: 0}, {
    sleep: sim.sleep, now: sim.now,
  });
  const st = sim.stats();
  assert.equal(res.ok, true);
  assert.equal(res.obstacleCount, 1);
  assert.ok(res.vfhDeflections > 0, 'expected VFH capsule sweep to deflect around dynamic car');
  assert.equal(st.collisions, 0);
  assert.equal(st.stickActive, false);
  assert.ok(res.dist <= 0.55);
});

test('Case 9: buildLocalObstaclesFromEntities honors ignoreIds so target cash table does not block arrival', () => {
  const idx = buildLocalObstaclesFromEntities({
    vehicles: [],
    interactables: [
      {id: 'smuggler', kind: 'city_smuggler', x: 229.5, z: 410.8, yaw: Math.PI / 2},
      {id: 'cash_1', kind: 'city_cash', x: 227.7, z: 407.75, yaw: 0},
    ],
  }, {origin: {x: 226, z: 410}, ignoreIds: ['cash_1']});
  assert.equal(idx.count, 3); // 3 van OBBs only; ignored cash_1 excluded.
  // Point at cash_1 center has positive distance to all remaining OBBs.
  for (const s of idx.near(227.7, 407.75)) {
    assert.ok(pointToObbDistance(227.7, 407.75, s) > 0);
  }
});
