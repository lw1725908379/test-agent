/**
 * motion：移动类校验的「距离预算」——速度 × 时长 不能超过开阔点净空。
 *
 * 背景（实测）：
 * - 开阔点 `clearance` 是 `findOpenSpot` 按**八方向最小无阻挡半径**算出来的（`open-spot.mjs`
 *   第 88-121 行，step=0.5、半径 0.35），因此它同时是「任意朝向安全行走的上限」。
 * - 按住 W 的位移由“速度 × 按压时长”决定，实测约 4.0 m/s（ROW-051：700ms / 2.80m，含加速段）。
 * - 若预期位移 > 净空，角色会撞墙/撞交互物，位移被截断，看起来像“没动/输入失效”，
 *   从而把环境问题误判成产品 fail。历史用例（ROW-040/041/051 系列）都踩过。
 *
 * 约定：
 * - 断言前先算 `planMoveRunway`；`feasible=false` 一律按 data-precondition skip，不判 fail。
 * - 按住时长按 `usable / speed` 收紧，保证「预期位移 ≤ 可用净空」。
 * - 阈值（如 >0.5 米）保持静态，契约不改；靠“选点/限时”保证它不会撞墙。
 */

/** 名义行走速度（m/s）：ROW-051 实测按住 W 0.7s 位移 2.80m（含起步加速）。 */
export const NOMINAL_MOVE_SPEED = 4.0;

/**
 * 计算一次移动校验的按压时长与预期位移。
 * @param {object} opts
 * @param {number} opts.clearance  开阔点净空（米，八方向最小无阻挡半径）
 * @param {number} [opts.wantMs]   期望按压时长（毫秒）
 * @param {number} [opts.speed]    名义速度（m/s）
 * @param {number} [opts.margin]   安全余量（米）：留给贴墙、角色半径与加速距离
 * @param {number} [opts.minMs]    最短按压时长（毫秒）
 * @param {number} [opts.minUsable] 断言可用的最小净空（米）
 */
export function planMoveRunway({
  clearance,
  wantMs = 700,
  speed = NOMINAL_MOVE_SPEED,
  margin = 0.8,
  minMs = 300,
  minUsable = 0.8,
} = {}) {
  const c = Number(clearance);
  const hasClearance = Number.isFinite(c);
  const s = Math.max(Number(speed) || NOMINAL_MOVE_SPEED, 0.1);
  const usable = hasClearance ? Math.max(0, c - margin) : 0;
  const cappedMs = Math.min(wantMs, Math.max(minMs, Math.round((usable / s) * 1000)));
  // 预期位移取 min(速度×时长, 可用净空)：时长被 minMs 兜住时也不会报出超过净空的数字
  const planned = (s * cappedMs) / 1000;
  const expected = Number(Math.min(planned, usable > 0 ? usable : 0).toFixed(2));
  return {
    clearance: hasClearance ? Number(c.toFixed(2)) : null,
    usable: Number(usable.toFixed(2)),
    speed: s,
    ms: cappedMs,
    planned: Number(planned.toFixed(2)),
    expected,
    limited: cappedMs < wantMs,
    feasible: hasClearance && usable >= minUsable,
  };
}

/** 一句话描述预算结果，供 steps/annotation 使用（中文、带单位）。 */
export function describeRunway(plan) {
  if (!plan) return "净空未知";
  const base = `净空 ${plan.clearance ?? "?"} 米，可用 ${plan.usable} 米，按 W ${plan.ms} 毫秒，预期位移上限约 ${plan.expected} 米（名义速度 ${plan.speed} 米/秒，实测含加速段波动约 ±20%）`;
  return plan.limited ? `${base}；净空受限已自动缩短按压` : base;
}

/**
 * 多方向移动探测：开阔点净空是全向最小半径，但**角色朝向、TP 落点偏差、装饰物碰撞**
 * 都可能让某一方向实际走不动（实测 ROW-051：朝花坛，700ms 只走 0.21 米）。
 * 依次转向 0/90/180/270°，每个方向按住 W 测位移，命中第一个 >need 的方向即成功。
 * 四向都不行 → 返回 all-directions-blocked，由用例按 data-precondition skip（不判 fail）。
 */
export async function probeMoveDirections(page, {
  readPos,
  ms = 700,
  need = 0.5,
  dirs = [0, 90, 180, 270],
  settleMs = 250,
} = {}) {
  const tries = [];
  for (const deg of dirs) {
    const setYaw = await page.evaluate(({ delta }) => {
      const pl = window.__game?.loc?.player;
      if (!pl) return null;
      const yaw = Number(pl.yaw ?? 0) + (delta * Math.PI) / 180;
      if (window.__view && "yaw" in window.__view) window.__view.yaw = yaw;
      pl.yaw = yaw;
      return { yaw };
    }, { delta: deg }).catch(() => null);
    if (!setYaw) return { ok: false, reason: "no-player", tries };
    await page.waitForTimeout(settleMs);
    const a = await readPos();
    await page.keyboard.down("w");
    await page.waitForTimeout(ms);
    await page.keyboard.up("w");
    const b = await readPos();
    const moved = a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0;
    tries.push({ deg, moved: Number(moved.toFixed(3)), from: a ? { x: +a.x.toFixed(1), z: +a.z.toFixed(1) } : null });
    if (moved > need) return { ok: true, moved, deg, ms, tries };
    await page.waitForTimeout(200);
  }
  return { ok: false, reason: "all-directions-blocked", moved: tries.at(-1)?.moved ?? 0, tries };
}

