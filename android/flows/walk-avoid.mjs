/**
 * Character-walking OBB obstacle gate (flows layer, pure).
 *
 * Reuses the mature PC geometry in tools/recorder/lumine2/vehicle-geom.mjs via
 * flows/drive-geometry.mjs. PC character practice: `test/flows/stand.mjs:135`
 * `gr.circleBlocked(x,z,0.35,gy)`, `test/flows/start.mjs:374-375`
 * `gr.circleBlocked` + `gr.resolveCircle` capsule, `packages/precise-interact/
 * index.mjs:55,158` capsule + barrierBetween, `tools/recorder/lumine2/wall-sweep.mjs`
 * resolveCircle sweep. Product: `core/world/location.ts:4254-4290` pad=0.3
 * character-radius nav grid; `isRemoteNavCellFree` uses `grid.query` static
 * solids but NOT dynamic vehicles / collision-less interactables (经验 :37/:38).
 *
 * Android QA does not project static solids; this gate therefore consumes
 * observable QA vehicles (dynamic OBB), interactables (0.6m boxes per PC
 * `inter-obstacles` rule) and optional PC/QA static solids injected by callers.
 */
import {
  buildDriveObstacleIndex, sweepClear, pointClear, pointObbDist, boxSolid, DRIVE_CLEARANCE,
} from './drive-geometry.mjs';

/** Product `CFG.charRadius` ~0.32m; a single circle (half=0) is the walking capsule. */
export const WALK_CAPSULE = Object.freeze({half: 0, r: 0.32, pad: 0.05, step: 0.5});

export function buildWalkObstacleIndex({vehicles = [], interactables = [], staticSolids = []} = {}) {
  return buildDriveObstacleIndex({vehicles, interactables, staticSolids});
}

/** PC sweepClear per route segment with the character capsule. Pure. */
export function evaluateWalkRoute(points, index) {
  if (!Array.isArray(points) || points.length < 2)
    return {ok: false, reason: 'oracle-invalid: walk-route-unexposed', badSegment: null, bad: null};
  const cap = {half: WALK_CAPSULE.half, r: WALK_CAPSULE.r, pad: WALK_CAPSULE.pad,
    step: WALK_CAPSULE.step, yawSpread: 0};
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const [ax, az] = Array.isArray(a) ? a : [a.x, a.z];
    const [bx, bz] = Array.isArray(b) ? b : [b.x, b.z];
    const sweep = sweepClear(index, ax, az, bx, bz, cap);
    if (!sweep.ok) return {ok: false, reason: 'data-precondition: walk-route-blocked',
      badSegment: i - 1, bad: sweep.bad};
  }
  return {ok: true, reason: null, badSegment: null, bad: null};
}

/**
 * PC wall-sweep style detour: walk around the blocking OBB's outer corners.
 * Pure, bounded, and verified by the same character-capsule sweep before use.
 */
export function buildWalkDetour(points, badSegment, index, solids = null) {
  if (!Array.isArray(points) || !Number.isInteger(badSegment) || badSegment < 0 ||
      badSegment >= points.length - 1 || !index)
    return {ok: false, reason: 'oracle-invalid: walk-detour-unexposed', points};
  const a = points[badSegment], b = points[badSegment + 1];
  const [ax, az] = Array.isArray(a) ? a : [a.x, a.z];
  const [bx, bz] = Array.isArray(b) ? b : [b.x, b.z];
  const margin = WALK_CAPSULE.r + WALK_CAPSULE.pad + 0.15;
  const solid = (Array.isArray(solids) ? solids : []).find(item => {
    const d = pointObbDist((ax + bx) / 2, (az + bz) / 2, item);
    return Number.isFinite(d) && d < margin + 4;
  }) ?? null;
  const mid = solid ? [solid.rot.cx, solid.rot.cz] : null;
  const r = solid ? Math.max(solid.rot.hx, solid.rot.hz) + margin : margin * 2;
  const cx = mid ? mid[0] : (ax + bx) / 2, cz = mid ? mid[1] : (az + bz) / 2;
  const ex = solid ? solid.rot.hx + margin : r, ez = solid ? solid.rot.hz + margin : r;
  // PC wall-sweep / A* style: two outer-corner hops, not a single midpoint.
  const corners = [[cx - ex, cz - ez], [cx + ex, cz - ez], [cx + ex, cz + ez], [cx - ex, cz + ez]]
    .map(c => [+c[0].toFixed(2), +c[1].toFixed(2)]);
  if (!solid) corners.push([+(cx + r).toFixed(2), +cz.toFixed(2)], [+(cx - r).toFixed(2), +cz.toFixed(2)]);
  for (const first of corners) {
    for (const second of corners) {
      if (first === second) continue;
      const next = points.map(p => Array.isArray(p) ? p : [p.x, p.z]);
      next.splice(badSegment + 1, 0, first, second);
      if (evaluateWalkRoute(next, index).ok)
        return {ok: true, reason: null, points: next, via: [first, second]};
    }
  }
  return {ok: false, reason: 'data-precondition: walk-detour-unavailable', points};
}

/** Injectable adapter for `runQaWalkToTarget`: verify, detour, or fail closed. */
export function createWalkRouteGate({readEntities}) {
  if (typeof readEntities !== 'function') throw new TypeError('walk route gate needs readEntities');
  return async function assertRouteClear(route) {
    const e = await readEntities();
    const built = buildWalkObstacleIndex({
      vehicles: Array.isArray(e?.vehicles) ? e.vehicles : [],
      interactables: Array.isArray(e?.interactables) ? e.interactables : [],
    });
    if (!built.ok || !built.index) return {ok: true, reason: null}; // no observable obstacles
    const check = evaluateWalkRoute(route?.points, built.index);
    if (check.ok) return {ok: true, reason: null};
    const detour = buildWalkDetour(route?.points, check.badSegment, built.index, built.solids);
    return detour.ok ? {ok: true, points: detour.points, reason: null, detour: detour.via}
      : {ok: false, reason: detour.reason, bad: check.bad};
  };
}

export {boxSolid, pointClear, DRIVE_CLEARANCE};
