/**
 * t1-safe-cargo：B00 T1 拾取钻保险箱与货物搬运 共享受 helper。
 * 只读产品状态 + 真实输入；GM 仅身份/场景/站位 setup，禁止 GM 发 minidrill/货物/钱/车。
 * 产品事实（源码 2026-12-16，D:\codes\redname）：
 *   - minidrill 保险箱：loot-blueprints.json unlock_minidrill_safes（bp_safe_minidrill 等），
 *     menu「架设钻机」blocked/missingTool 由 studioLootRules.ts:1689-1729 生成；
 *     begin 消耗 minidrill（studioLootRules.ts:2114-2120），架设完成进入 drilling/drillEnd（2087-2120），
 *     到时 tickStudioLootDrills 置 unlocked/opened（791-803）；中断由 keep() 检查离开距离后取消（未给奖励）。
 *   - 货物：city_cargo 菜单「拿走货物」（city/index.ts:1500-1506），mid 时 ch.cargo=cargoId（1478-1494）；
 *     holdingCargo 阻止再拿第二件（cargoPickupBlock，city/index.ts:1468-1471）；
 *     放下按键 dropCargo=Backquote（controls.ts:71），location.ts:3987-3999 落地为 kind:"cargo"。
 *   - 车辆货物：trunk.ts:231-233「装载货物」，load 把 ch.cargo push 进 v.cargo 并清空手部（380-387）；
 *     cargo 单件直接 unloadCargo（458-477）；cargoCap/CARGO_LOAD_REACH=4.2（trunk.ts:91,106）。
 */
import { listCityLootTargets, readLootMenu, prepareCityLootStand, pressInteractE, tpAwayFromTarget } from "./loot-interact.mjs";
import { readMaskState, waitActionGone } from "./mask.mjs";
import { tpToPoint, precheckStandPoint } from "./start.mjs";
import { trunkPointForVehicle } from "./vehicle-case.mjs";

export const MINIDRILL_BLUEPRINTS = new Set([
  "bp_safe_minidrill",
]);

export function isMinidrillSafe(target) {
  if (!target) return false;
  if (target.kind === "city_safe" && Number(target.drillSec ?? 0) > 0) return true;
  if (target.kind === "city_safe" && MINIDRILL_BLUEPRINTS.has(target.blueprintId)) return true;
  return false;
}

/** 读取单个城市战利品交互物（safe/cargo）的产品权威状态。 */
export async function readStudioInterState(page, id) {
  return page.evaluate((targetId) => {
    const l = window.__game?.loc;
    const it = l?.getInter?.(targetId) ?? null;
    const d = it?.data ?? {};
    const v = { ...(d.drillSec ? { drillSec: Number(d.drillSec) } : {}) };
    return {
      ok: Boolean(it),
      id: it?.id ?? targetId,
      kind: it?.kind ?? null,
      label: it?.label ?? null,
      zone: it?.zone ?? null,
      x: Number(it?.x), z: Number(it?.z),
      blueprintId: d.blueprintId ?? null,
      cargoId: d.cargo ?? null,
      unlocked: d.unlocked === true,
      opened: d.opened === true,
      looted: d.looted === true,
      hidden: it?.hidden === true,
      enabled: it?.enabled !== false,
      drilling: d.drilling === true,
      drillEnd: Number.isFinite(Number(d.drillEnd)) ? Number(d.drillEnd) : null,
      ...v,
    };
  }, id).catch(() => ({ ok: false }));
}

/** 枚举可用 minidrill 保险箱（未钻/未开/未搜刮）；优先已流式实例化（live）且最近的，便于预计算站位后单次 TP。 */
export async function findMinidrillSafe(page) {
  const list = await listCityLootTargets(page, ["city_safe"]);
  const all = (list ?? []).filter((t) => t.enabled !== false && !t.hidden && isMinidrillSafe(t) && !t.unlocked && !t.opened && !t.looted);
  const live = all.filter((t) => t.live === true);
  const ordered = live.length ? live : all;
  return { ok: ordered.length > 0, all: ordered, target: ordered[0] ?? null, liveCount: live.length };
}

/** 枚举可用 city_cargo 货位（含地面 cargo 掉落）。 */
export async function findCargoSource(page, cargoId = null) {
  const city = await listCityLootTargets(page, ["city_cargo"]);
  const dropped = await page.evaluate(() => {
    const l = window.__game?.loc;
    const list = l?.interById && typeof l.interById.values === "function" ? [...l.interById.values()] : [];
    return list.filter((it) => it?.kind === "cargo" && it?.enabled !== false && it?.hidden !== true).map((it) => ({
      id: it.id, kind: it.kind, label: it.label ?? null, x: Number(it.x), z: Number(it.z),
      cargoId: it.data?.cargo ?? null, enabled: it.enabled !== false, hidden: it.hidden === true,
    }));
  }).catch(() => []);
  const all = [...(city ?? []), ...dropped].filter((t) => t.enabled && !t.hidden && (!cargoId || t.cargoId === cargoId));
  return { ok: all.length > 0, all, target: all[0] ?? null };
}

/** 读取角色手持货物与武器状态（mask 契约只读，不额外造 GM）。 */
export async function readCarryState(page) {
  return readMaskState(page);
}

/** 统计场景内指定货物 ID 的落地件数（用于放下不复制校验）。 */
export async function countGroundCargo(page, cargoId) {
  return page.evaluate((want) => {
    const l = window.__game?.loc;
    const list = l?.interById && typeof l.interById.values === "function" ? [...l.interById.values()] : [];
    return list.filter((it) => it?.kind === "cargo" && it?.data?.cargo === want).length;
  }, cargoId).catch(() => -1);
}

/** 等动作结束并返回状态（drill/pickup 等，状态驱动，不写死 sleep 当判据）。 */
export async function waitStudioActionEnd(page, { timeoutMs = 30_000, pollMs = 120 } = {}) {
  const t0 = Date.now();
  let last = await readMaskState(page);
  while (Date.now() - t0 < timeoutMs) {
    if (last && last.action === null) return { ok: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(pollMs);
    last = await readMaskState(page);
  }
  return { ok: false, state: last, ms: Date.now() - t0 };
}

export { listCityLootTargets, readLootMenu, prepareCityLootStand, pressInteractE, tpAwayFromTarget, waitActionGone };

/** 找一台 cargoCap>0 且未毁坏、有坐标的车辆（产品场景内已有，禁止 GM 刷车）。 */
export async function findVehicleCargo(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const list = Array.isArray(l?.vehicles) ? l.vehicles : [];
    const pick = list.find((v) => Number(v.cargoCap) > 0 && !v.destroyed && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.z)));
    if (!pick) return null;
    return {
      id: pick.id ?? null,
      uid: pick.uid ?? null,
      defId: pick.def?.id ?? null,
      name: pick.def?.name ?? null,
      model: pick.def?.model ?? null,
      physBody: Array.isArray(pick.def?.phys?.body) ? pick.def.phys.body.map(Number) : null,
      x: Number(pick.x), z: Number(pick.z), y: Number.isFinite(Number(pick.roadY)) ? Number(pick.roadY) + (Number(pick.alt) || 0) : Number(pick.y ?? 0), yaw: Number(pick.yaw ?? 0),
      cargo: [...(pick.cargo ?? [])].map(String),
      cargoCap: Number(pick.cargoCap),
      trunkSlots: (pick.trunk?.slots ?? []).map((s) => (s ? { id: s.id ?? null, n: Number(s.n ?? 1) } : null)),
    };
  }).catch(() => null);
}

/** 读指定/任一 cargo 车辆的货物与手部状态（产品权威，v.cargo / ch.cargo）。 */
export async function readVehicleCargoState(page, vehicleId = null) {
  return page.evaluate((vid) => {
    const g = window.__game;
    const l = g?.loc;
    const pl = l?.player ?? null;
    const list = Array.isArray(l?.vehicles) ? l.vehicles : [];
    const v = (vid ? list.find((x) => x.id === vid || x.uid === vid) : null)
      ?? list.find((x) => Number(x.cargoCap) > 0 && !x.destroyed)
      ?? null;
    if (!v) return { ok: false, reason: "no-vehicle" };
    return {
      ok: true,
      vehicleId: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, name: v.def?.name ?? null,
      cargo: [...(v.cargo ?? [])].map(String), cargoCap: Number(v.cargoCap),
      playerCargo: pl?.cargo ? String(pl.cargo) : null,
      playerWeapon: pl?.weapons?.[pl?.active] ? { id: pl.weapons[pl.active].id ?? null, ammo: pl.weapons[pl.active].ammo ?? null } : null,
      playerActive: pl?.active ?? -1,
    };
  }, vehicleId).catch(() => ({ ok: false, reason: "eval-error" }));
}

/** 站在车辆尾箱位置（GM 站位 setup，不刷车、不改车）：按产品 trunkPoint（车型锚点/车身长度）+ tpToPoint 校验。 */
export async function standAtVehicleTrunk(page, v, { tolX = 2, tolZ = 2.5 } = {}) {
  const pt = trunkPointForVehicle(v);
  if (!pt) return { ok: false, reason: "no-trunk-point" };
  const check = await precheckStandPoint(page, { x: pt.x, z: pt.z, y: Number(v?.y ?? 0) });
  if (!check.ok) return { ok: false, reason: `trunk-stand:${check.reason}`, point: pt, precheck: check };
  const tp = await tpToPoint(page, check.point, { tolX, tolZ, tolY: 1.2 });
  if (!tp.ok) return { ok: false, reason: tp.reason ?? "teleport-fail", tp, point: check.point, precheck: check };
  return { ok: true, x: check.point.x, y: check.point.y, z: check.point.z, pointSource: pt.source, precheck: check, tp };
}

/** 找走私点 city_smuggler（产品场景内已有）。 */
export async function findSmuggler(page) {
  const list = await listCityLootTargets(page, ["city_smuggler"]);
  const all = (list ?? []).filter((t) => t.enabled && !t.hidden);
  return { ok: all.length > 0, all, target: all[0] ?? null };
}

/** 读走私点待结算队列（buyer.data.smugglerQueue 副本）。 */
export async function readSmugglerQueue(page, id) {
  return page.evaluate((targetId) => {
    const g = window.__game;
    const l = g?.loc;
    const it = l?.getInter?.(targetId) ?? null;
    const d = it?.data ?? {};
    const q = Array.isArray(d.smugglerQueue) ? d.smugglerQueue : [];
    const ch = l?.player ?? null;
    let expectedOwner = null;
    if (g && ch) {
      const po = g.playerOf ? g.playerOf(ch) : null;
      expectedOwner = (po && po.payoutOwner) ? po.payoutOwner : (g.hosted ? (ch.seat ? `seat:${ch.seat}` : `character:${ch.id}`) : "local");
    }
    return {
      ok: Boolean(it),
      stored: Number(d.smugglerStored ?? 0),
      expectedOwner,
      queue: q.map((x) => ({ id: x?.id ?? null, owner: x?.owner ?? null })),
    };
  }, id).catch(() => ({ ok: false, stored: 0, expectedOwner: null, queue: [] }));
}
