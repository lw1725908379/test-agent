/**
 * g6-dev-g6-06（ROW-346）专属 flow：驾车到城市撤离区→跨图→核对乘员与车辆数量（单账号乘客构造能力只读判定）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 乘员：`core/world/vehicle.ts:748-790 canShareVehicle/pickSeat`（同 team 或共乘警车才可入乘客位）；`core/systems/boarding.ts` 定时上/下车；
 * - 场景切换车辆/乘员交接：`core/systems/garage.ts:1444-1521 partLocation`（cityReturn：仅乘坐在 g.p.vehicles 有 uid 的自有载具才
 *   carry→g.p.vehicleUid=uid，否则 walkIntoMotel=true；并 removeVehicle 清除旧场景实体防复制）；`:1318-1442 joinLocation`
 *   按 vehicleUid 在 exit_w 落点 spawnOwnedVehicle 并 enterVehicle(driver)（车数 1 不复制）；`net/host.ts:1408-1419,1560-1600`
 *   handoff/pendingExitRides/mapRides 按真实玩家席位 token 记录乘客；
 * - 单账号乘客构造：`core/systems/tools.ts:999-1073` GM bot 角色仅 criminal/driver/camper/police/civilian/hostile，无入座接口；
 *   canShareVehicle 要求同 team（bot 非同队）或警车同僚 → 单账号无法构造第二真人乘客（与仓库 ROW-253/254 口径一致，不伪造乘员）；
 * - GM 刷车 `core/systems/tools.ts:386-401 gmSpawnVehicle` 仅 owner=player、无 uid；`ownsVehicle` 要求 uid 属于 g.p.vehicles
 *   （`garage.ts:1297-1305`），因此运行时 GM 车不会随 city→motel 车载交接（到达后 walkIntoMotel=true，自有车数 0）。
 *
 * 本 flow 复用 g6-dev-g6-02 城市撤离节点（真实驾车菜单/滚轮/按住 E 读条/loading/nav/到达 motel），
 * 只读记录两侧乘员座位与车辆实体数量/uid 去重；不改产品状态。
 */
import { pollUntil } from "./poll.mjs";
import { readWorldMenuState } from "./multi-option.mjs";
import {
  pickCityExit, prepareDriveToCityExit, waitCityExitMenu, selectCityExitUse,
  holdCityExitAndObserve, waitArriveMotel, exitVehicleAndClose, readCityExitState, readCityNearbyCars,
} from "./g6-dev-g6-02.mjs";

export { pickCityExit, prepareDriveToCityExit, waitCityExitMenu, selectCityExitUse, holdCityExitAndObserve, waitArriveMotel, exitVehicleAndClose, readCityExitState, readCityNearbyCars };

/** 读当前场景乘员/车辆/玩家座位/名下 uid 车辆（只读产品权威字段）。 */
export async function readSceneOccupantsVehicles(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene", locId: null, vehicles: [], passengersTotal: 0, ownedLiveUids: [], duplicateUids: [] };
    const owned = (g?.p?.vehicles ?? []).map((o) => ({ uid: o.uid ?? null, def: o.def ?? null, rental: o.rental === true }));
    const ownedUidSet = new Set(owned.map((o) => o.uid).filter(Boolean));
    const inThis = pl.vehicle ?? null;
    const seatIndex = inThis ? (inThis.driver === pl ? 0 : ((inThis.passengers ?? []).indexOf(pl) + 1 || -1)) : -1;
    const vehicles = (l.vehicles ?? []).map((v) => ({
      id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null, uid: v.uid ?? null,
      x: +Number(v.x).toFixed(2), z: +Number(v.z).toFixed(2),
      destroyed: v.destroyed === true,
      driverId: v.driver?.id ?? null,
      driverIsPlayer: Boolean(v.driver && v.driver === pl),
      driverKind: v.driver?.kind ?? null,
      passengerCount: (v.passengers ?? []).filter(Boolean).length,
      passengerKinds: (v.passengers ?? []).map((p) => (p ? { kind: p.kind ?? null, id: p.id ?? null, isPlayer: p === pl } : null)),
      ownedByPlayer: Boolean(v.uid && ownedUidSet.has(v.uid)),
      isPlayerEntity: v.owner === "player",
    }));
    const uidCounts = {};
    for (const v of vehicles) if (v.uid) uidCounts[v.uid] = (uidCounts[v.uid] ?? 0) + 1;
    const duplicateUids = Object.entries(uidCounts).filter(([, n]) => n > 1).map(([uid, n]) => ({ uid, count: n }));
    const ownedLiveUids = vehicles.filter((v) => v.ownedByPlayer).map((v) => v.uid);
    const passengerEntries = [];
    for (const v of vehicles) {
      (v.passengerKinds ?? []).forEach((p, i) => { if (p) passengerEntries.push({ vehicleId: v.id, seat: i + 1, ...p }); });
    }
    const otherPlayers = (l.chars ?? []).filter((c) => c && c !== pl && c.kind === "player").length;
    return {
      ok: true,
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      identity: g?.p?.identity ?? null,
      player: {
        id: pl.id ?? null,
        x: +Number(pl.x).toFixed(2), y: +Number(pl.y).toFixed(2), z: +Number(pl.z).toFixed(2),
        inCar: Boolean(inThis), seatIndex,
        vehicleId: inThis?.id ?? null, vehicleDefId: inThis?.def?.id ?? null, vehicleUid: inThis?.uid ?? null,
        driverIsPlayer: Boolean(inThis && inThis.driver === pl),
      },
      vehicles,
      vehicleCount: vehicles.length,
      playerOwnedEntityCount: vehicles.filter((v) => v.isPlayerEntity).length,
      ownedLiveCount: ownedLiveUids.length,
      ownedLiveUids,
      duplicateUids,
      passengersTotal: passengerEntries.length,
      passengers: passengerEntries,
      otherPlayersInScene: otherPlayers,
      ownedRecords: owned,
      vehicleUid: g?.p?.vehicleUid ?? null,
      walkIntoMotel: g?.p?.walkIntoMotel === true,
      charsCount: (l.chars ?? []).length,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), locId: null, vehicles: [], passengersTotal: 0, ownedLiveUids: [], duplicateUids: [] }));
}

/** 只读判定当前环境能否构造“车辆乘客”（单账号 + GM bot 角色口径；不伪造）。 */
export async function readPassengerCapability(page) {
  const [occ, snap] = await Promise.all([
    readSceneOccupantsVehicles(page),
    page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game ?? null;
      const l = g?.loc ?? null;
      const pl = l?.player ?? null;
      return {
        ok: Boolean(g && l && pl),
        locId: l?.def?.id ?? null,
        playerId: pl?.id ?? null,
        playerKind: pl?.kind ?? null,
        playerTeam: pl?.team ?? null,
        chars: (l?.chars ?? []).map((c) => ({ kind: c?.kind ?? null, id: c?.id ?? null, team: c?.team ?? null, hasSeat: Boolean(c?.vehicle) })),
        otherPlayers: (l?.chars ?? []).filter((c) => c && c.kind === "player" && c !== pl).length,
      };
    }).catch(() => ({ ok: false })),
  ]);
  const reasons = [];
  if (!occ?.ok) reasons.push("scene-not-ready");
  if (Number(snap?.otherPlayers ?? 0) <= 0) reasons.push("single-account：场景内没有第二真人玩家可入乘客位");
  reasons.push("GM bot 角色仅 criminal/driver/camper/police/civilian/hostile，没有把 bot 放入玩家车乘客位的接口（tools.ts:999-1073）");
  reasons.push("canShareVehicle 要求同 team 或共乘警车同僚，玩家无法与 bot 同乘自有车（vehicle.ts:748-751）");
  return {
    ok: Boolean(snap?.ok && occ?.ok),
    constructible: false,
    reasons,
    playerTeam: snap?.playerTeam ?? null,
    otherPlayers: snap?.otherPlayers ?? 0,
    chars: snap?.chars ?? [],
    scene: { locId: snap?.locId ?? null, passengersTotal: occ?.passengersTotal ?? 0, vehicleCount: occ?.vehicleCount ?? 0 },
  };
}

/**
 * 真实驾车到城市撤离区并执行离开（不可逆跨图）：
 * pickCityExit → prepareDriveToCityExit（GM 车 setup + 真实菜单/ctl.vehicle 上车）→ waitCityExitMenu(inCar) → selectCityExitUse
 * → holdCityExitAndObserve（真实按住 E 观测 cast/loading/nav→到达 motel）。
 * 返回 before/after 乘员车辆快照与转场观测明细；不修改产品状态（GM 车为运行时实体）。
 */
export async function observeDriveExitHandoff(page, {
  testInfo = null, reason = "ROW-346-drive-exit", exitId = null, onCastMid = null, hooks = null,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const before = await readSceneOccupantsVehicles(page);
  const pick = await pickCityExit(page);
  if (!pick.ok || !pick.picked) return { ok: false, stage: "pick", reason: pick.reason ?? "no-city-exit", pick, before, after: null };
  const exit = exitId || pick.picked.id;
  const prep = await prepareDriveToCityExit(page, { testInfo, exitId: exit, reason: `${reason}-prep` }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) return { ok: false, stage: "prep", reason: prep.reason ?? "prepare-drive-failed", pick, exit, prep, before, after: null };
  await callHook("onPrepared", { prep, pick, exit, before });
  let menu = await waitCityExitMenu(page, { exitId: exit, inCar: true, timeoutMs: 8_000 });
  if (!menu.ok) {
    menu = await waitCityExitMenu(page, { exitId: exit, inCar: true, timeoutMs: 3_000 });
  }
  if (!menu.ok) return { ok: false, stage: "menu", reason: menu.reason ?? "drive-exit-menu-not-ready", pick, exit, prep, menu, before, after: null };
  await callHook("onMenuReady", { menu, prep, exit, before });
  const sel = await selectCityExitUse(page, { exitId: exit, inCar: true });
  if (!sel.ok) return { ok: false, stage: "select", reason: sel.reason ?? "select-exit-failed", pick, exit, prep, menu, sel, before, after: null };
  const beforeDrive = await readSceneOccupantsVehicles(page);
  const evac = await holdCityExitAndObserve(page, { exitId: exit, testInfo, reason: `${reason}-evac`, timeoutMs: 12_000, onCastMid });
  const after = evac.ok ? await readSceneOccupantsVehicles(page) : await readSceneOccupantsVehicles(page);
  await callHook("onArrived", { evac, after, exit });
  return {
    ok: Boolean(evac.ok && after?.ok && after.locId === "motel"),
    stage: evac.ok ? "arrived" : "evac",
    reason: evac.ok ? null : (evac.reason ?? "evac-failed"),
    pick: pick.ok ? { picked: pick.picked, exits: pick.exits, radius: pick.radius } : pick,
    exit, prep, menu: { ok: menu.ok, analysis: menu.analysis, ms: menu.ms }, sel: { ok: sel.ok, selectedIndex: sel.selectedIndex, option: sel.option },
    beforeDrive, evac, before, after,
  };
}

export default {
  readPassengerCapability, readSceneOccupantsVehicles, observeDriveExitHandoff,
  pickCityExit, prepareDriveToCityExit, waitCityExitMenu, selectCityExitUse,
  holdCityExitAndObserve, waitArriveMotel, exitVehicleAndClose, readCityExitState, readCityNearbyCars,
};
