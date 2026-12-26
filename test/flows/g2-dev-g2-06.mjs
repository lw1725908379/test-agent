/**
 * DEV-G2-06 / ROW-256：部件枪击。SHOT_PANEL_DAMAGE / COLLISION_PANEL_DAMAGE 当前均为 false，
 * 破损/脱落不可达：只记录 panelDamage/shotDamage 实际值，不得把 CSV 脱落写成通过。
 */
import { fireOnce, ensurePointerLock, gmEnsureWeapon } from "./combat.mjs";
import { ensureCriminal } from "./mask.mjs";
import { tpToPoint, precheckStandPoint } from "./start.mjs";
import { faceTarget } from "./stand.mjs";
import { readPanelDamageSwitches, readVehicleCaseState, gmSpawnVehicle, waitForVehicleState } from "./vehicle-case.mjs";
import { RENTAL_ID } from "./g2-dev-g2-01.mjs";

export { readPanelDamageSwitches, readVehicleCaseState, RENTAL_ID };

export function switchesClosed(sw = readPanelDamageSwitches()) {
  return sw?.ok === true && sw.shot === false && sw.collision === false;
}

function pickVehicleFor(st, target = null) {
  const list = st.vehicles || [];
  if (target?.uid) return list.find((x) => x.uid === target.uid) ?? null;
  if (target?.defId) return list.find((x) => x.defId === target.defId) ?? null;
  return list.find((x) => x.defId === RENTAL_ID) ?? list[0] ?? st.riding;
}

export async function snapshotParts(page, target = null) {
  const st = await readVehicleCaseState(page);
  const v = pickVehicleFor(st, target);
  return {
    ok: Boolean(v),
    uid: v?.uid ?? null,
    hp: v?.hp ?? null,
    panelDamage: v?.panelDamage ?? 0,
    shotDamage: v?.shotDamage ?? 0,
    destroyed: v?.destroyed === true,
  };
}

export async function standInFrontOfVehicle(page, target = null) {
  const st = await readVehicleCaseState(page);
  const v = pickVehicleFor(st, target);
  if (!v || v.x == null || v.z == null) return { ok: false, reason: "no-vehicle" };
  // 车头站位由运行时车身长度推得（不写死 4.2m），放车头外 1.8m；经 tpToPoint 校验落地/非水域/非车内，并面向车头。
  const halfLen = Array.isArray(v.physBody) && Number.isFinite(Number(v.physBody[2])) ? Number(v.physBody[2]) / 2 : 2.2;
  const distance = +(halfLen + 1.8).toFixed(2);
  const sin = Math.sin(v.yaw ?? 0);
  const cos = Math.cos(v.yaw ?? 0);
  const x = +(v.x + distance * sin).toFixed(2);
  const z = +(v.z + distance * cos).toFixed(2);
  // 先用产品 grid 预检支撑面/水域/碰撞，再用成熟 tpToPoint 单次传送。
  const check = await precheckStandPoint(page, { x, z, y: v.y ?? 0 });
  if (!check.ok) return { ok: false, reason: `front-stand:${check.reason}`, precheck: check, x, z };
  const tp = await tpToPoint(page, check.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
  if (!tp.ok) return { ok: false, reason: `front-tp:${tp.reason}`, tp, x: check.point.x, y: check.point.y, z: check.point.z };
  const facing = await faceTarget(page, { x: v.x, z: v.z }, { tolerance: 0.08, maxRounds: 3 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  return { ok: true, x: check.point.x, y: check.point.y, z: check.point.z, distance, vehicleBodyLen: halfLen * 2, precheck: check, tp, facing };
}

export async function ensureRentalForShoot(page, gmLog) {
  const st = await readVehicleCaseState(page);
  if (!(st.vehicles || []).some((v) => v.defId === RENTAL_ID)) {
    const spawn = await gmSpawnVehicle(page, RENTAL_ID);
    gmLog?.push({ action: "spawnVehicle(rental) setup", ok: spawn?.ok !== false });
    await waitForVehicleState(page, (s) => s.ok && (s.vehicles || []).some((v) => v.defId === RENTAL_ID), { timeoutMs: 8_000 });
  }
  return snapshotParts(page);
}

export async function prepShooter(page, gmLog) {
  const crim = await ensureCriminal(page);
  gmLog?.push({ action: "ensureCriminal", ok: crim?.ok === true, reason: crim?.reason });
  const gun = await gmEnsureWeapon(page, { weaponId: "dp9_mk1" });
  gmLog?.push({ action: "gmEnsureWeapon(dp9_mk1) 持枪前置", ok: gun?.ok !== false, granted: gun?.granted === true });
  return { crim, gun, granted: gun?.granted === true };
}

export async function fireN(page, act, testInfo, n, reason) {
  await ensurePointerLock(page).catch(() => undefined);
  for (let i = 0; i < n; i += 1) {
    await act(page, async () => { await fireOnce(page); },
      { testInfo, reason: `${reason}-${i}`, aliveProbe: false, allowPromptMenu: true });
  }
}
