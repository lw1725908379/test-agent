/**
 * Android driving obstacle geometry: a THIN adapter over the mature PC pure
 * geometry module (`tools/recorder/lumine2/vehicle-geom.mjs`). No device I/O,
 * no game state writes, no new controller: the same OBB/capsule/sweep math is
 * fed with live QA entities and product-authored constants.
 *
 * Product evidence:
 * - `core/world/vehicle.ts:117-130 vehicleShape`: hw=w/2, hl=l/2,
 *   r=min(CIRCLE_R=1.0,hw,hl), offs=[-end,0,end]; `:2474 clearHalfW=hw+CFG.charRadius`.
 * - `:2391 v.def.phys?.wheelbase ?? 2.6`; `:37 CIRCLE_R=1.0`.
 * - `platform/qaReadonlyDiag.ts` exposes `vehicles[].body=[w,h,l]`, `yaw`, and
 *   `interactables[]` but NO solids/geometry. `/__qa/path` uses a 0.3m RADIUS
 *   character NavGrid (`core/world/location.ts:4354`), so it is not a car path.
 * - Experience `:37/:38/:39/:44`, `.codebuddy/skills/rn-driving/SKILL.md`:
 *   capsule = three circles along the heading, trackMargin 0.35, yawSpread 0.3,
 *   minClearance halfW+0.15, interactable blockers 0.6m, pull-out 6m.
 */
import {
  CAR, boxSolid, vehicleSolid, pointObbDist, buildIndex, pointClear,
  capsuleClear, sweepClear, pathClear,
} from '../../tools/recorder/lumine2/vehicle-geom.mjs';

export const DRIVE_CLEARANCE = Object.freeze({
  trackMargin: 0.35,
  yawSpread: 0.3,
  minClearance: +(CAR.halfW + 0.15).toFixed(2),
  sweepStep: 0.5,
  interHalf: 0.6,
  interNearestSolid: 0.6,
  cellSize: 8,
});
/** Same regex as PC `drive-planner.mjs:52` (`inter-obstacles`). */
export const INTER_OBSTACLE_RE = /parking|terminal|kiosk|vend|valet|atm|locker|fridge|ice/i;

const finite = Number.isFinite;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Product `vehicleShape`-equivalent capsule for the live QA car body. Pure. */
export function driveCapsule(car) {
  const body = Array.isArray(car?.body) ? car.body : null;
  if (!body || body.length < 3 || !body.slice(0, 3).every(finite) || !(body[0] > 0) || !(body[2] > 0))
    return {ok: false, reason: 'oracle-invalid: drive-body-unexposed', capsule: null};
  const hw = body[0] / 2, hl = body[2] / 2;
  const r = Math.min(1.0, hw, hl);
  return {ok: true, reason: null,
    capsule: {halfW: hw, halfL: hl, half: Math.max(0, hl - r), r: +(r + 0.05).toFixed(3)}};
}

/**
 * Build the product-shaped obstacle index from live QA data plus optional
 * static solids (PC real-time map / exported motel map). Dynamic vehicles are
 * OBBs (excluding self), interactables become 0.6m boxes only when no static
 * solid is already within 0.6m (experience `:38`). Pure and fail-closed.
 */
export function buildDriveObstacleIndex({interactables = [], vehicles = [], selfUid = null, staticSolids = []} = {}) {
  if (!Array.isArray(interactables) || !Array.isArray(vehicles) || !Array.isArray(staticSolids))
    return {ok: false, reason: 'oracle-invalid: drive-obstacles-unexposed', index: null, solids: null};
  const solids = staticSolids.filter(s => s && s.rot).map(s => ({...s}));
  const sources = {static: solids.length, dynamic: 0, interact: 0};
  for (const v of vehicles) {
    if (!v || !finite(v.x) || !finite(v.z)) continue;
    if (selfUid && v.uid === selfUid) continue;
    const capsule = driveCapsule(v);
    if (!capsule.ok) continue;
    solids.push(vehicleSolid({x: v.x, z: v.z, yaw: finite(v.yaw) ? v.yaw : 0,
      hx: capsule.capsule.halfW, hz: capsule.capsule.halfL}, {pad: 0}));
    sources.dynamic += 1;
  }
  for (const it of interactables) {
    if (!it || typeof it.id !== 'string' || !finite(it.x) || !finite(it.z)) continue;
    if (!INTER_OBSTACLE_RE.test(it.id)) continue;
    const nearest = solids.filter(s => !s._inter)
      .reduce((min, s) => Math.min(min, pointObbDist(it.x, it.z, s)), Infinity);
    if (nearest <= DRIVE_CLEARANCE.interNearestSolid) continue;
    const h = DRIVE_CLEARANCE.interHalf;
    solids.push({...boxSolid({x: it.x, z: it.z, yaw: finite(it.yaw) ? it.yaw : 0,
      hx: h, hz: h, tag: `inter:${it.id}`, kind: 'inter'}), _inter: true});
    sources.interact += 1;
  }
  if (!solids.length) return {ok: true, reason: null, index: null, solids: [], sources};
  return {ok: true, reason: null, index: buildIndex(solids, DRIVE_CLEARANCE.cellSize), solids, sources};
}

/** `sweepClear` with product capsule + PC track margin / yaw spread. Pure. */
export function driveSegmentClear(index, a, b, capsule = null, extra = {}) {
  if (!index || !a || !b || !finite(a.x) || !finite(a.z) || !finite(b.x) || !finite(b.z))
    return {ok: false, reason: 'oracle-invalid: drive-segment-unexposed'};
  const cap = capsule?.ok === true ? capsule.capsule : null;
  return sweepClear(index, a.x, a.z, b.x, b.z, {
    step: DRIVE_CLEARANCE.sweepStep, pad: DRIVE_CLEARANCE.trackMargin,
    yawSpread: DRIVE_CLEARANCE.yawSpread,
    ...(cap ? {half: cap.half, r: cap.r} : {}), ...extra,
  });
}

/** Whole-path capsule sweep gate, same as PC `pathClear`. Pure. */
export function drivePathClear(index, points, capsule = null) {
  if (!index || !Array.isArray(points) || points.length < 2)
    return {ok: false, reason: 'oracle-invalid: drive-path-unexposed'};
  const cap = capsule?.ok === true ? capsule.capsule : null;
  const opts = {step: DRIVE_CLEARANCE.sweepStep, pad: DRIVE_CLEARANCE.trackMargin,
    yawSpread: DRIVE_CLEARANCE.yawSpread, ...(cap ? {half: cap.half, r: cap.r} : {})};
  const polyline = points.map(p => Array.isArray(p) ? p : [p.x, p.z]);
  return pathClear(index, polyline, opts);
}

export {CAR, boxSolid, vehicleSolid, pointClear, capsuleClear, sweepClear, pathClear, pointObbDist, buildIndex, dist};
