/**
 * Pure 2D obstacle modeling, pedestrian capsule sweep, and VFH local heading
 * selection for Android city walking.
 *
 * Adapted from PC `tools/recorder/lumine2/vehicle-geom.mjs` and `vfh.mjs`,
 * calibrated to product pedestrian radius (`CFG.charRadius = 0.35m` + safety
 * margin -> `0.42m`) and product fixture collision geometry
 * (`location.ts:1084-1108`, `miami-cashout-fixtures.json`).
 *
 * Layer: flows/ — pure geometry with cached read-only fixture lookup. No ADB,
 * QA HTTP, or touch I/O happens here.
 */
import {readCashoutVanSpec} from './target-prefilter.mjs';

/** Default pedestrian capsule radius (metres): product 0.35m + 0.07m margin. */
export const PEDESTRIAN_CAPSULE_R = 0.42;

/** Default parked-vehicle half extents when QA entities omit dimensions. */
const DEFAULT_VEHICLE_HALF_W = 1.02;
const DEFAULT_VEHICLE_HALF_L = 2.05;

/** Default cashout payout table half extents (`miamiCashout.ts:57` foot pads). */
const DEFAULT_CASH_TABLE_HALF_W = 0.78;
const DEFAULT_CASH_TABLE_HALF_L = 0.42;

/**
 * Build one oriented bounding box (OBB) solid in world XZ coordinates.
 * Convention matches product `location.ts` / `orientedSolid`:
 * local +Z (hz) points along `(sin(yaw), cos(yaw))`;
 * local +X (hx) points along `(cos(yaw), -sin(yaw))`.
 */
export function createObbSolid({x, z, yaw = 0, hx, hz, pad = 0, id = null, kind = 'box'}) {
  if (![x, z, yaw, hx, hz, pad].every(Number.isFinite) || hx <= 0 || hz <= 0) return null;
  const ehx = hx + Math.max(0, pad);
  const ehz = hz + Math.max(0, pad);
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  const ex = Math.abs(cos) * ehx + Math.abs(sin) * ehz;
  const ez = Math.abs(sin) * ehx + Math.abs(cos) * ehz;
  return {
    id, kind,
    x0: x - ex, x1: x + ex,
    z0: z - ez, z1: z + ez,
    rot: {cx: x, cz: z, hx: ehx, hz: ehz, sin, cos},
  };
}

/**
 * Shortest Euclidean distance from point `(px, pz)` to an OBB solid (0 inside).
 * Inverse rotation matches `location.ts:4451-4453`:
 *   across = dx * cos - dz * sin  (local X)
 *   along  = dx * sin + dz * cos  (local Z)
 */
export function pointToObbDistance(px, pz, solid) {
  const r = solid?.rot;
  if (!r) {
    const dx = Math.max(solid.x0 - px, 0, px - solid.x1);
    const dz = Math.max(solid.z0 - pz, 0, pz - solid.z1);
    return Math.hypot(dx, dz);
  }
  const dx = px - r.cx;
  const dz = pz - r.cz;
  const lx = dx * r.cos - dz * r.sin;
  const lz = dx * r.sin + dz * r.cos;
  const ox = Math.max(Math.abs(lx) - r.hx, 0);
  const oz = Math.max(Math.abs(lz) - r.hz, 0);
  return Math.hypot(ox, oz);
}

/**
 * Spatial hash grid (default 8m cells) for fast local OBB queries during
 * capsule sweeps and VFH sector scans.
 */
export function buildObstacleIndex(solids, cellSize = 8) {
  const buckets = new Map();
  const key = (i, j) => `${i},${j}`;
  const list = Array.isArray(solids) ? solids.filter(Boolean) : [];
  for (const s of list) {
    const i0 = Math.floor(s.x0 / cellSize);
    const i1 = Math.floor(s.x1 / cellSize);
    const j0 = Math.floor(s.z0 / cellSize);
    const j1 = Math.floor(s.z1 / cellSize);
    for (let i = i0; i <= i1; i += 1) {
      for (let j = j0; j <= j1; j += 1) {
        const k = key(i, j);
        let bucket = buckets.get(k);
        if (!bucket) { bucket = []; buckets.set(k, bucket); }
        bucket.push(s);
      }
    }
  }
  return {
    count: list.length,
    /** Return all OBBs in the 3x3 cell neighborhood of `(x, z)`. */
    near(x, z) {
      const i = Math.floor(x / cellSize);
      const j = Math.floor(z / cellSize);
      const seen = new Set();
      const out = [];
      for (let di = -1; di <= 1; di += 1) {
        for (let dj = -1; dj <= 1; dj += 1) {
          const b = buckets.get(key(i + di, j + dj));
          if (!b) continue;
          for (const s of b) {
            if (!seen.has(s)) { seen.add(s); out.push(s); }
          }
        }
      }
      return out;
    },
  };
}

/** True when a circle of radius `r` centered at `(x, z)` clears every OBB. */
export function isCircleClear(index, x, z, r = PEDESTRIAN_CAPSULE_R) {
  if (!index || index.count === 0) return true;
  for (const s of index.near(x, z)) {
    if (pointToObbDistance(x, z, s) < r) return false;
  }
  return true;
}

/**
 * Sweep a pedestrian capsule of radius `r` from `(x, z)` along `bearingDeg`
 * (+Z = 0, positive toward +X) up to `maxDist` in `step` increments.
 * Returns the clearance distance (metres) before the first hit.
 */
export function sweepWalkCapsule(index, x, z, bearingDeg, {
  maxDist = 2.4, step = 0.2, r = PEDESTRIAN_CAPSULE_R,
} = {}) {
  if (!index || index.count === 0) return maxDist;
  const rad = bearingDeg * Math.PI / 180;
  const sx = Math.sin(rad);
  const sz = Math.cos(rad);
  let clear = 0;
  for (let t = step; t <= maxDist + 1e-6; t += step) {
    if (!isCircleClear(index, x + sx * t, z + sz * t, r)) return Math.max(0, t - step);
    clear = t;
  }
  return Math.min(clear, maxDist);
}

/**
 * Vector Field Histogram (VFH) local heading selector using pedestrian capsule
 * sweeps. When the desired `goalDeg` has sufficient clearance, returns it
 * unchanged (`deflected: false`); otherwise scans `[-span, +span]` in
 * `stepDeg` increments and picks the direction maximizing
 * `wClear * (clear / maxDist) + wGoal * cos(angleDiff)`.
 */
export function chooseLocalWalkHeading(index, x, z, goalDeg, {
  maxDist = 2.0,
  minClear = 0.9,
  span = 105,
  stepDeg = 15,
  step = 0.2,
  r = PEDESTRIAN_CAPSULE_R,
  wClear = 0.6,
  wGoal = 0.4,
  preferredSide = 0,
} = {}) {
  const directClear = sweepWalkCapsule(index, x, z, goalDeg, {maxDist, step, r});
  if (directClear >= Math.min(maxDist, minClear)) {
    return {
      bearingDeg: goalDeg,
      clear: +directClear.toFixed(2),
      directClear: +directClear.toFixed(2),
      offsetDeg: 0,
      deflected: false,
      blocked: false,
    };
  }
  // When a direct heading is blocked, prefer directions with full clearance
  // (clear >= maxDist - step) so the walker cleanly clears a wide obstacle
  // edge instead of oscillating between slightly-forward and slightly-back.
  let best = null;
  for (let a = -span; a <= span; a += stepDeg) {
    const b = goalDeg + a;
    const c = sweepWalkCapsule(index, x, z, b, {maxDist, step, r});
    const fullClearBonus = c >= maxDist - step ? 0.35 : 0;
    const sideBonus = preferredSide !== 0 && Math.sign(a) === Math.sign(preferredSide) ? 0.25 : 0;
    const score = wClear * Math.min(1, c / maxDist) + wGoal * Math.cos(a * Math.PI / 180)
      + fullClearBonus + sideBonus;
    if (!best || score > best.score) {
      best = {bearingDeg: b, clear: +c.toFixed(2), score, offsetDeg: a};
    }
  }
  return {
    bearingDeg: best.bearingDeg,
    clear: best.clear,
    directClear: +directClear.toFixed(2),
    offsetDeg: best.offsetDeg,
    deflected: best.offsetDeg !== 0,
    blocked: best.clear < 0.45,
  };
}

/**
 * Build the 3 OBBs of a Miami smuggler cargo van: main body + two rear doors
 * swung outward by `angleFromSide` degrees (`location.ts:1089-1107`).
 */
export function buildSmugglerVanSolids(vanEntity, {spec = null} = {}) {
  if (!vanEntity || ![vanEntity.x, vanEntity.z].every(Number.isFinite)) return [];
  const resolved = spec ?? readCashoutVanSpec();
  const yaw = Number.isFinite(vanEntity.yaw) ? vanEntity.yaw : 0;
  const out = [];
  const body = createObbSolid({
    x: vanEntity.x, z: vanEntity.z, yaw,
    hx: resolved.width / 2, hz: resolved.depth / 2,
    id: `${vanEntity.id ?? 'smuggler'}:body`, kind: 'smuggler-body',
  });
  if (body) out.push(body);

  // Match location.ts:1095-1108 rearDoor collision leaves verbatim.
  const door = resolved.rearDoor ?? {
    pinX: 1.075, pinZ: -2.496, angleFromSide: 20, length: 0.984, thickness: 0.088,
  };
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  for (const side of [-1, 1]) {
    const leafYaw = yaw + side * door.angleFromSide * Math.PI / 180;
    const lx = vanEntity.x + side * door.pinX * cos + door.pinZ * sin + (door.length / 2) * Math.sin(leafYaw);
    const lz = vanEntity.z - side * door.pinX * sin + door.pinZ * cos + (door.length / 2) * Math.cos(leafYaw);
    const leaf = createObbSolid({
      x: lx, z: lz, yaw: leafYaw,
      hx: door.thickness / 2, hz: door.length / 2,
      id: `${vanEntity.id ?? 'smuggler'}:door:${side}`, kind: 'smuggler-rear-door',
    });
    if (leaf) out.push(leaf);
  }
  return out;
}

/**
 * Convert a live `/__qa/entities` snapshot into a local OBB spatial index for
 * capsule sweep / VFH avoidance. Includes parked vehicles, smuggler vans
 * (with both open rear doors), fence vans, and cash tables within `maxRangeM`
 * of `origin`. Targets in `ignoreIds` (e.g. a cash table we are walking right
 * up to) can be excluded or kept at tighter padding.
 */
export function buildLocalObstaclesFromEntities(entities, {
  origin = null,
  maxRangeM = 28,
  ignoreIds = [],
  vanSpec = null,
} = {}) {
  const ignore = new Set(Array.isArray(ignoreIds) ? ignoreIds : []);
  const solids = [];
  const inRange = ent => {
    if (!ent || ![ent.x, ent.z].every(Number.isFinite)) return false;
    if (!origin || ![origin.x, origin.z].every(Number.isFinite)) return true;
    return Math.hypot(ent.x - origin.x, ent.z - origin.z) <= maxRangeM;
  };

  for (const v of entities?.vehicles ?? []) {
    if (ignore.has(v.id) || !inRange(v)) continue;
    const s = createObbSolid({
      x: v.x, z: v.z, yaw: Number.isFinite(v.yaw) ? v.yaw : 0,
      hx: Number.isFinite(v.hx) ? v.hx : DEFAULT_VEHICLE_HALF_W,
      hz: Number.isFinite(v.hz) ? v.hz : DEFAULT_VEHICLE_HALF_L,
      pad: 0.08, id: `vehicle:${v.id}`, kind: 'vehicle',
    });
    if (s) solids.push(s);
  }

  for (const it of entities?.interactables ?? []) {
    if (ignore.has(it.id) || !inRange(it)) continue;
    if (it.kind === 'city_smuggler') {
      solids.push(...buildSmugglerVanSolids(it, {spec: vanSpec}));
    } else if (it.kind === 'city_cash') {
      const s = createObbSolid({
        x: it.x, z: it.z, yaw: Number.isFinite(it.yaw) ? it.yaw : 0,
        hx: DEFAULT_CASH_TABLE_HALF_W, hz: DEFAULT_CASH_TABLE_HALF_L,
        id: `cash:${it.id}`, kind: 'city_cash',
      });
      if (s) solids.push(s);
    } else if (it.kind === 'city_fence') {
      const s = createObbSolid({
        x: it.x, z: it.z, yaw: Number.isFinite(it.yaw) ? it.yaw : 0,
        hx: 1.35, hz: 3.72, id: `fence:${it.id}`, kind: 'city_fence',
      });
      if (s) solids.push(s);
    }
  }
  return buildObstacleIndex(solids);
}
