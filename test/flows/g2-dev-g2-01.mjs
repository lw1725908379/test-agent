/**
 * DEV-G2-01 / ROW-251：租车前进/倒车/转向、手刹、撞墙不穿模。
 *
 * 口径：CSV「本天思域 EK」当前构建对应 `rental`「海湾公社 租用掀背车」（`vehicles.ts:320`）。
 * 下车长按 F≥0.8s，不是瞬间。场景火烈鸟礁 = motel。
 */
import { holdVehicleKey, waitForVehicleState, readVehicleCaseState } from "./vehicle-case.mjs";

export const RENTAL_ID = "rental";

export async function holdDrive(page, act, testInfo, action, ms, reason) {
  return act(page, async () => { await holdVehicleKey(page, action, ms); },
    { testInfo, reason, aliveProbe: false, allowPromptMenu: true });
}

export function horizDist(a, b) {
  if (!a || !b || a.x == null || b.x == null) return null;
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function forwardDot(from, to) {
  if (!from || !to || from.yaw == null) return null;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return dx * Math.sin(from.yaw) + dz * Math.cos(from.yaw);
}

export { waitForVehicleState, readVehicleCaseState, holdVehicleKey };
