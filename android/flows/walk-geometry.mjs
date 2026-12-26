/*
 * Pure XZ route geometry helper for Android walk navigation (flows layer).
 * Turns a validated [x, z] polyline into arc-length progress and a per-sample
 * steering/speed advisory consumed by walk-coach. No device, QA bridge or game
 * state is read or written here: callers own scene/floor/route-clearance checks,
 * sample freshness, all real touch I/O and the resulting evidence.
 */
// Adapted from tools/recorder/lumine2/walk-coach.mjs (progress, pointAt, speed profile).
// XZ only. Callers must validate the scene, floor, route clearance and sample freshness.
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const finite = Number.isFinite;
// Angle helpers in degrees: bearing measures +Z=0 turning toward +X; wrap
// normalizes to [-180, 180) for shortest-turn error math.
const bearing = (x, z) => Math.atan2(x, z) * 180 / Math.PI;
const wrap = n => ((n + 180) % 360 + 360) % 360 - 180;

/**
 * Build a pure XZ route advisor over a validated polyline of finite [x, z]
 * metre points (at least two, non-zero length). Precomputes segment lengths and
 * cumulative arc length, then returns a `suggest` closure. Throws TypeError for
 * malformed points and RangeError for a zero-length route. No I/O: the caller
 * must have already validated scene, floor and route clearance.
 */
export function createWalkGeometry(points) {
  if (!Array.isArray(points) || points.length < 2 ||
      Array.from(points).some(p => !Array.isArray(p) || p.length !== 2 || !finite(p[0]) || !finite(p[1]))) {
    throw new TypeError("Expected a validated route of finite [x, z] points");
  }
  let total = 0;
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const [x, z] = points[i - 1];
    const dx = points[i][0] - x, dz = points[i][1] - z;
    const len = Math.hypot(dx, dz);
    if (len) segments.push({ x, z, dx, dz, len, start: total });
    total += len;
  }
  if (!finite(total) || total <= 0) throw new RangeError("Invalid route length");

  // Maps arc-length s (metres, clamped to [0, total]) to an interpolated [x, z]
  // point; the final segment absorbs rounding past the route end.
  function pointAt(s) {
    s = clamp(s, 0, total);
    const g = segments.find(g => s <= g.start + g.len) ?? segments.at(-1);
    const t = (s - g.start) / g.len;
    return [g.x + t * g.dx, g.z + t * g.dz];
  }

  /**
   * Per-sample steering advisory. `x`/`z` are current world position in metres,
   * `speed` is ground speed in m/s, `cameraYaw` is normalized degrees (+Z=0,
   * positive toward +X). Optional `lastS` (metres) bounds projection to the
   * [-1.5, +6] m window so a folded route cannot snap to the wrong branch.
   * Returns {ok:false, reason:'off-path'} when the sample is more than 3 m from
   * the route; otherwise {ok, s, distance, remaining, lookahead, targetSpeed,
   * direction}, with `direction` a unit vector in camera-relative right/forward
   * axes and targetSpeed/lookahead in m/s and metres. Optional `lookaheadM`
   * overrides the speed-based lookahead (metres, clamped 0.9–6) for segmented
   * Android control. Throws TypeError on an invalid sample or out-of-range
   * lastS/override. No arrival verdict: that needs a live target and a verified
   * release, which belong to the caller.
   */
  return function suggest({ x, z, speed, cameraYaw }, lastS = null, { lookaheadM = null } = {}) {
    // Normalized yaw: degrees, +Z = 0, positive toward +X.
    if (![x, z, speed, cameraYaw].every(finite) || speed < 0 ||
        (lastS !== null && (!finite(lastS) || lastS < 0 || lastS > total)) ||
        (lookaheadM !== null && !finite(lookaheadM))) {
      throw new TypeError("Invalid walk sample or prior progress");
    }
    const lo = lastS === null ? 0 : Math.max(0, lastS - 1.5);
    const hi = lastS === null ? total : Math.min(total, lastS + 6);
    let best = null;
    for (const g of segments) {
      if (g.start > hi) break;
      if (g.start + g.len < lo) continue;
      const t = clamp(((x - g.x) * g.dx + (z - g.z) * g.dz) / g.len ** 2,
        Math.max(0, (lo - g.start) / g.len), Math.min(1, (hi - g.start) / g.len));
      const distance = Math.hypot(x - g.x - t * g.dx, z - g.z - t * g.dz);
      if (!best || distance < best.distance) best = { distance, s: g.start + t * g.len };
    }
    if (!best || best.distance > 3) return { ok: false, reason: "off-path" };

    let lookahead = lookaheadM === null ? clamp(0.9 + 0.2 * speed, 0.9, 1.8) : clamp(lookaheadM, 0.9, 6);
    // Signed camera-relative yaw error (degrees) toward a point `lookahead`
    // metres ahead; the caller shortens lookahead when the error exceeds 20 deg.
    let aimX = 0, aimZ = 0;
    const aim = () => {
      const [tx, tz] = pointAt(best.s + lookahead);
      aimX = tx; aimZ = tz;
      return wrap(bearing(tx - x, tz - z) - cameraYaw);
    };
    let offset = aim();
    if (Math.abs(offset) > 20) {
      lookahead = Math.min(lookahead, 1.2);
      offset = aim();
    }
    const remaining = Math.max(0, total - best.s);
    let targetSpeed = remaining > 8 ? 6 : Math.max(1.8, 4.25 * Math.min(1, remaining / 6));
    if (remaining < 1.5) targetSpeed = Math.min(targetSpeed, 0.8);
    if (best.s < 1.2) targetSpeed = Math.min(targetSpeed, 2.4);
    if (Math.abs(offset) > 20) targetSpeed = Math.min(targetSpeed, 3);
    if (remaining === 0) targetSpeed = 0;
    // No arrival verdict here: it requires a live target and a verified release.
    const angle = offset * Math.PI / 180;
    return { ok: true, ...best, remaining, lookahead, targetSpeed,
      aim: { x: aimX, z: aimZ },
      direction: { right: Math.sin(angle), forward: Math.cos(angle) } };
  };
}
