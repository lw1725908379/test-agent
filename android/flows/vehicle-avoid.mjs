/**
 * Pure XZ detour planning around a live vehicle body (flows layer, zero I/O).
 *
 * Product evidence: `/__qa/entities.vehicles[]` exposes `body=[w,h,l]`, `yaw`,
 * `x/z` and the product `seatEntryPoint`-equivalent `door` (`qa-diag.mjs:496-510`,
 * `qaReadonlyDiag.ts` vehicle projection). `core/world/vehicle.ts:117 vehicleShape`
 * uses `hw=w/2`, `hl=l/2`; `:758 boardDoorLocal` puts the door point at
 * `hw+CFG.charRadius+BOARD_BODY_GAP` so `hypot(door-car)-hw` is the product's
 * own clearance outside the body; `:2474 clearHalfW=hw+CFG.charRadius` +
 * `resolveVehiclePush` is the runtime collision that stops an x-approach when
 * a straight route crosses the car. `platform/qaReadonlyDiag.ts:883-916` /
 * `core/world/location.ts:4341-4361` build `/__qa/path` from a STATIC nav grid
 * only (dynamic `loc.vehicles[].body` is not in the mask), so a straight
 * waypoint pair can cross the vehicle. PC `test/flows/vehicle-stand.mjs`
 * checks `gr.clear(..., v.body)` and walks `from -> approach(+1m) -> entry`.
 *
 * This module never fabricates coordinates: every length comes from the live
 * QA vehicle, the caller supplies the current/stand points, and missing
 * geometry fails closed.
 */
const finite = Number.isFinite;

/** Body OBB in world terms plus the product-derived clearance. Pure, fail-closed. */
export function vehicleBodyBox(car) {
  const body = Array.isArray(car?.body) ? car.body : null;
  if (!body || body.length < 3 || !body.slice(0, 3).every(finite) ||
      !finite(car?.x) || !finite(car?.z) || !finite(car?.yaw) ||
      !finite(car?.door?.x) || !finite(car?.door?.z) ||
      !(body[0] > 0) || !(body[2] > 0))
    return {ok: false, reason: 'oracle-invalid: vehicle-body-unexposed', box: null};
  const hw = body[0] / 2, hl = body[2] / 2;
  const clearance = Math.hypot(car.door.x - car.x, car.door.z - car.z) - hw;
  if (!(clearance >= 0.1) || !(clearance <= 3))
    return {ok: false, reason: 'oracle-invalid: vehicle-door-clearance-invalid', box: null};
  return {ok: true, reason: null,
    box: {cx: car.x, cz: car.z, yaw: car.yaw, hw, hl, clearance}};
}

/** World -> body-local rotation (inverse of `boardDoorWorld` in vehicle.ts:765). */
function toLocal(box, p) {
  const cos = Math.cos(box.yaw), sin = Math.sin(box.yaw);
  const dx = p.x - box.cx, dz = p.z - box.cz;
  return {x: dx * cos - dz * sin, z: dx * sin + dz * cos};
}

/** Body-local -> world rotation (same convention as `boardDoorWorld`). */
function toWorld(box, p) {
  const cos = Math.cos(box.yaw), sin = Math.sin(box.yaw);
  return {x: +(box.cx + p.x * cos + p.z * sin).toFixed(2),
    z: +(box.cz - p.x * sin + p.z * cos).toFixed(2)};
}

/** Liang-Barsky segment vs the clearance-expanded body AABB in local axes. Pure. */
export function segmentCrossesBody(a, b, box) {
  if (!a || !b || !finite(a.x) || !finite(a.z) || !finite(b.x) || !finite(b.z) || !box)
    return true;
  const p = toLocal(box, a), q = toLocal(box, b);
  const dx = q.x - p.x, dz = q.z - p.z;
  const limX = box.hw + box.clearance, limZ = box.hl + box.clearance;
  let t0 = 0, t1 = 1;
  for (const [start, delta, limit] of [[p.x, dx, limX], [p.z, dz, limZ]]) {
    if (Math.abs(delta) < 1e-9) {
      if (Math.abs(start) > limit) return false;
      continue;
    }
    let lo = (-limit - start) / delta, hi = (limit - start) / delta;
    if (lo > hi) [lo, hi] = [hi, lo];
    t0 = Math.max(t0, lo); t1 = Math.min(t1, hi);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * Return the detour points that must be walked BEFORE `approach` so no segment
 * crosses the vehicle body. Uses only live geometry; no candidate is invented
 * when the direct approach is already clear. Pure and fail-closed.
 */
export function buildVehicleDetour({car, player, approach, entry} = {}) {
  const projected = vehicleBodyBox(car);
  if (!projected.ok) return {ok: false, reason: projected.reason, points: [], box: null};
  const box = projected.box;
  if (!player || !finite(player.x) || !finite(player.z) ||
      !approach || !finite(approach.x) || !finite(approach.z))
    return {ok: false, reason: 'oracle-invalid: vehicle-detour-points-unexposed', points: [], box};
  const crosses = segmentCrossesBody(player, approach, box);
  if (!crosses) return {ok: true, reason: null, points: [], box};
  const localDoor = toLocal(box, car.door);
  const side = localDoor.x >= 0 ? 1 : -1;
  // Keep corner waypoints strictly OUTSIDE the expanded box so a side-hop
  // between corners is not itself classified as crossing the body.
  const pad = box.clearance;
  const ex = box.hw + box.clearance + pad, ez = box.hl + box.clearance + pad;
  const candidates = [
    {x: side * ex, z: ez}, {x: side * ex, z: -ez},
    {x: -side * ex, z: ez}, {x: -side * ex, z: -ez},
    {x: side * ex, z: 0}, {x: -side * ex, z: 0},
  ].map(p => toWorld(box, p));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const clear = (a, b) => !segmentCrossesBody(a, b, box);
  // A body-crossing approach from the opposite side needs one or two corner
  // waypoints; enumerate short chains instead of inventing a single detour.
  const chains = [];
  for (const first of candidates) {
    if (!clear(player, first)) continue;
    if (clear(first, approach)) chains.push([first]);
    for (const second of candidates) {
      if (second === first || !clear(first, second) || !clear(second, approach)) continue;
      chains.push([first, second]);
    }
  }
  if (!chains.length)
    return {ok: false, reason: 'data-precondition: vehicle-detour-unavailable', points: [], box};
  const length = chain => {
    const seq = [player, ...chain, approach];
    let sum = 0;
    for (let i = 1; i < seq.length; i++) sum += dist(seq[i - 1], seq[i]);
    return sum;
  };
  chains.sort((a, b) => length(a) - length(b));
  // `entry` is the product `seatEntryPoint`-equivalent door point and may lie
  // inside the conservative clearance box; the final approach->entry step is
  // the product's own radial door step, so it must not veto the detour.
  return {ok: true, reason: null, points: chains[0], box};
}
