/**
 * DEV-G1-05 / ROW-240 专属：下车后开火、RMB 瞄准、越肩、换弹中受击。
 *
 * 产品事实（`redname@47d35716ec`）：
 *   - 下车长按 vehicle 键 ≥ LEAVE_HOLD_SEC=0.8s；上车后 0.3s 内禁止下车（`vehicle.ts:701-702`）。
 *     CSV「按 F 瞬间下车」与源码不一致，脚本按长按。
 *   - 越肩默认 KeyX（`controls.ts:68`），CSV 写 N / 中键 → 口径差异，按源码 KeyX。
 *   - RMB 瞄准：`aim()` 映射 `intent.aimed`（`combat.mjs`）。
 *   - `interruptOnHit` 只 `interruptAction(INTERRUPT.Damage)`（`combat.ts:567-569`），
 *     换弹走 `w.reload` 计时，不是 `ch.action` → 受击不取消换弹（「按规则继续」）。
 */
import { pollUntil } from "./poll.mjs";
import { gmSpawnVehicle } from "./gm.mjs";
import { readCombatState } from "./combat.mjs";
import {
  boardVehicleByKey, exitVehicle, waitForVehicleState, LEAVE_BLOCK_AFTER_ENTER_SEC,
} from "./vehicle-case.mjs";
import { findVehicleStandFor } from "./vehicle-stand.mjs";
import { pressActionKey } from "./combat.mjs";
import { selectWorldActionByState } from "./multi-option.mjs";

export const VEHICLE_DEF = "rental";

export async function readAimView(page) {
  return page.evaluate(() => {
    const pl = window.__game?.loc?.player;
    const v = window.__view;
    return {
      ok: Boolean(pl),
      aimed: Boolean(pl?.intent?.aimed),
      shoulder: Number.isFinite(v?.shoulder) ? Number(v.shoulder) : null,
      camMode: v?.footCamera?.mode ?? v?.camera?.mode ?? null,
      yaw: Number.isFinite(v?.yaw) ? Number(v.yaw) : null,
    };
  }).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 120) }));
}

export async function waitAimed(page, want, { timeoutMs = 2_500 } = {}) {
  return pollUntil(
    () => readAimView(page),
    (s) => s?.ok === true && s.aimed === want,
    { label: want ? "aimed-on" : "aimed-off", timeoutMs, pollMs: 80 },
  );
}

export async function waitReloadStart(page, { timeoutMs = 2_500 } = {}) {
  return pollUntil(
    () => readCombatState(page),
    (s) => s?.ok === true && (s.action?.kind === "reload" || (s.weapons?.[s.active]?.reload ?? 0) > 0),
    { label: "reload-start", timeoutMs, pollMs: 60 },
  );
}

export async function waitShoulderFlip(page, prev, { timeoutMs = 2_000 } = {}) {
  return pollUntil(
    () => readAimView(page),
    (s) => s?.ok === true && s.shoulder != null && prev != null && s.shoulder !== prev,
    { label: "shoulder-flip", timeoutMs, pollMs: 80 },
  );
}

/** GM 刷车 → 车门站位 → 上车 → 冷却后长按 F 下车。失败返回 {ok:false,reason}。 */
export async function boardThenExit(page, act, testInfo) {
  const spawn = await gmSpawnVehicle(page, VEHICLE_DEF);
  const appeared = await waitForVehicleState(page, (s) => s.ok && (s.vehicles?.length ?? 0) > 0, {
    timeoutMs: 8_000, label: "gm-car",
  });
  if (!appeared.ok) {
    return { ok: false, reason: `刷车未出现（${spawn?.error ?? spawn?.reason ?? appeared.reason}）`, spawn };
  }
  const uid = appeared.last.vehicles[0]?.uid ?? null;
  const stand = await findVehicleStandFor(page, { uid, defId: VEHICLE_DEF }, {});
  if (!stand.ok) return { ok: false, reason: `找不到车门站位（${stand.reason}）`, spawn, stand };

  await act(page, async () => {
    await selectWorldActionByState(page, "enter").catch(() => undefined);
    await pressActionKey(page, "interact", { settleMs: 0 });
  }, { testInfo, reason: "240-board-e", aliveProbe: false, allowPromptMenu: true });
  let boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true, {
    timeoutMs: 8_000, label: "in-car",
  });
  if (!boarded.ok) {
    await act(page, async () => { await boardVehicleByKey(page); },
      { testInfo, reason: "240-board-f", aliveProbe: false, allowPromptMenu: true });
    boarded = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true, {
      timeoutMs: 6_000, label: "in-car-f",
    });
  }
  if (!boarded.ok) return { ok: false, reason: "上车失败", spawn, stand, boarded };

  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 150);
  await act(page, async () => { await exitVehicle(page); },
    { testInfo, reason: "240-exit-f", aliveProbe: false, allowPromptMenu: true });
  const exited = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, {
    timeoutMs: 8_000, label: "on-foot",
  });
  if (!exited.ok) return { ok: false, reason: "下车失败（需长按 F≥0.8s）", spawn, stand, boarded, exited };
  return { ok: true, spawn, stand, boarded: boarded.last, exited: exited.last };
}
