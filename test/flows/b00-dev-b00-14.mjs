/**
 * b00-dev-b00-14：ROW-484（RN-1127-0151/0152/0153）车辆货物栏存取与走私货车交付助手（DEV-B00-14 独占）。
 *
 * 产品事实（D:\codes\redname）：
 *   - 装载：`core/systems/trunk.ts:231-238,379-387` 持货时车尾菜单出现 `load`「装载货物(used/cap)」→ v.cargo.push(ch.cargo) 并清空 ch.cargo；CARGO_LOAD_REACH=4.2。
 *   - 红名装车权限：`core/world/vehicle.ts:827-836` trunkRoleBlock 对 criminal+civilian 车辆返回 NOTICE.civilianVehicle，
 *     因此选车必须排除平民车/上锁车，没有合适车时 GM spawnVehicle("rental") 作独立 setup。
 *   - 取货：`trunk.ts:457-511` `unloadCargo(v,index)` → ch.cargo=id, v.cargo.splice；命令 `trunk.unload {vehicle,index,expectedCargo}` 需 boxView（后备箱菜单打开过）。
 *   - 面板：`ui/panels/trunk.ts:52-121,200-250` 后备箱/货物两个页签，货物页 `createCargoWindowView`（`.rn-pc-cargo-window-view`、`.rn-pc-cg-tile[data-bay][data-cargo]`、`.rn-pc-cg-take` 按钮 aria-label=`拿取 <name>`）；
 *     `ui-components/web/vehicle/cargo-window-view/index.ts:119-205,271-320`。
 *   - 走私货车：`core/systems/city/index.ts:1749-1785`（SmugglerQueueItem{id,owner}、smugglerOwnerKey）、`:1811-1830` takeOneOfferedCargo（优先手中 ch.cargo）、
 *     `:1905-1921` putCargoToSmuggler（queue.push({...id,owner})，清手部）、`:2050-2120` smugglerHandler（菜单标题=it.label「走私车」，红名且持可交货物时选项 `put`「交入队列」）。
 *   - 货物名称真源：`shared/dictionaries/items-weapons.json` cargo[]（id/name）。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { pressActionKey } from "./combat.mjs";
import { selectWorldActionByState, readWorldMenuState } from "./multi-option.mjs";
import { actMenu } from "./ui-bridge.mjs";
import { readMaskState } from "./mask.mjs";
import { gmSpawnVehicle } from "./vehicle-case.mjs";
import { openTrunkPanel, clickTrunkTab, readTrunkPanelState } from "./g2-dev-g2-02.mjs";
import {
  readVehicleCargoState, standAtVehicleTrunk, findSmuggler, readSmugglerQueue,
} from "./t1-safe-cargo.mjs";
import { prepareCityLootStand, readLootMenu } from "./loot-interact.mjs";

const PRODUCT_ROOT = path.resolve(import.meta.dirname, "../../../redname");
let cargoNameCache = null;

/** 产品货物字典（items-weapons.json cargo[]）→ id/name Map。 */
export function cargoNameOf(id) {
  if (!id) return null;
  if (!cargoNameCache) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT_ROOT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
      const rows = Array.isArray(doc.cargo) ? doc.cargo : Object.values(doc.cargo ?? {});
      cargoNameCache = new Map(rows.filter((r) => r?.id).map((r) => [String(r.id), String(r.name ?? r.id)]));
    } catch {
      cargoNameCache = new Map();
    }
  }
  return cargoNameCache.get(String(id)) ?? null;
}

/** 运行时读最近可用货物车辆（cargoCap>0、未毁、坐标有效；优先空货车辆）。 */
export async function readCargoVehicle(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = window.__game?.loc;
    const pl = l?.player;
    if (!l || !pl) return { ok: false, reason: "no-scene", vehicles: [] };
    const owned = new Set((Array.isArray(g?.p?.vehicles) ? g.p.vehicles : []).map((o) => o?.uid).filter(Boolean));
    const list = (Array.isArray(l.vehicles) ? l.vehicles : []).filter((v) => Number(v.cargoCap) > 0 && !v.destroyed
      && (!v.locked || (v.owner === "player" && v.uid && owned.has(v.uid))) && v.owner !== "civilian"
      && Number.isFinite(Number(v.x)) && Number.isFinite(Number(v.z)));
    const com = (v) => ({
      id: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, name: v.def?.name ?? null, model: v.def?.model ?? null,
      physBody: Array.isArray(v.def?.phys?.body) ? v.def.phys.body.map(Number) : null,
      x: Number(v.x), z: Number(v.z),
      y: Number.isFinite(Number(v.roadY)) ? Number(v.roadY) + (Number(v.alt) || 0) : Number(v.y ?? 0),
      yaw: Number(v.yaw ?? 0), cargoCap: Number(v.cargoCap), owner: v.owner ?? null, locked: Boolean(v.locked),
      cargo: [...(v.cargo ?? [])].map(String),
    });
    const sorted = list.map(com).sort((a, b) => Math.hypot(a.x - pl.x, a.z - pl.z) - Math.hypot(b.x - pl.x, b.z - pl.z));
    const empty = sorted.filter((v) => v.cargo.length === 0);
    const pick = empty[0] ?? sorted[0] ?? null;
    return { ok: Boolean(pick), emptyCount: empty.length, vehicle: pick, vehicles: sorted.slice(0, 6) };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), vehicles: [] }));
}

/**
 * 确保有空的货物车辆：优先场景现有空货车辆（不 GM）；没有则 GM spawnVehicle("rental") 作独立环境 setup 并等空车出现。
 * 返回 { ok, spawned, gm, vehicle, reason, pick }。
 */
export async function ensureCargoVehicle(page, { timeoutMs = 8_000 } = {}) {
  const pick0 = await readCargoVehicle(page);
  if (pick0.ok && pick0.vehicle && pick0.vehicle.cargo.length === 0) {
    return { ok: true, spawned: false, gm: null, vehicle: pick0.vehicle, pick: pick0, reason: null };
  }
  const prevId = pick0.vehicle?.id ?? null;
  const spawn = await gmSpawnVehicle(page, "rental").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const hit = await pollUntil(() => readCargoVehicle(page), (s) => Boolean(s?.ok && s.vehicle && s.vehicle.cargo.length === 0
    && (prevId === null || s.vehicle.id !== prevId || s.emptyCount > 0)), {
    timeoutMs, pollMs: 250, label: "b00-14-spawn-vehicle", log: false,
  });
  const after = hit.value ?? (await readCargoVehicle(page));
  const vehicle = (after.vehicles ?? []).find((v) => v.cargo.length === 0 && v.id !== prevId)
    ?? (after.vehicle && after.vehicle.cargo.length === 0 ? after.vehicle : null);
  return {
    ok: Boolean(hit.ok && vehicle),
    spawned: true,
    gm: { action: "spawnVehicle(rental)", ok: spawn?.ok !== false, reason: spawn?.reason ?? spawn?.error ?? null },
    vehicle,
    pick: after,
    reason: hit.ok && vehicle ? null : (spawn?.reason ?? spawn?.error ?? "no-empty-vehicle"),
  };
}

/** 后备箱/货物页 DOM 语义状态（页签 aria-selected、货物格 data-bay/data-cargo、拿取按钮 aria-label）。 */
export async function readTrunkCargoUi(page) {
  return page.evaluate(() => {
    const vis = (el) => Boolean(el && el.getClientRects().length > 0 && !el.hidden);
    const panel = [...document.querySelectorAll('[data-panel="trunk"]')].find(vis) ?? null;
    const tabs = [...(panel?.querySelectorAll('[role="tab"][data-tab]') ?? [])].map((el) => ({
      id: el.getAttribute("data-tab"),
      selected: el.getAttribute("aria-selected") === "true" || el.classList.contains("is-active"),
      hidden: Boolean(el.hidden) || !vis(el),
    }));
    const cargoRoot = panel?.querySelector('.rn-pc-cargo-window-view, [data-rn-component="cargo-window-view"]') ?? null;
    const tiles = [...(cargoRoot?.querySelectorAll(".rn-pc-cg-tile[data-bay]") ?? [])].map((el) => {
      const btn = el.querySelector(".rn-pc-cg-take");
      return {
        bay: el.getAttribute("data-bay"),
        cargoId: el.getAttribute("data-cargo") || null,
        filled: el.classList.contains("is-filled"),
        takeHidden: Boolean(btn?.hidden) || !vis(btn),
        takeLabel: btn?.getAttribute("aria-label") || (btn?.textContent || "").trim(),
      };
    });
    return {
      panelOpen: Boolean(panel),
      panelVisible: vis(panel),
      activeTab: tabs.find((t) => t.selected)?.id ?? null,
      tabs,
      cargoViewVisible: vis(cargoRoot),
      tiles,
      filledCount: tiles.filter((t) => t.filled && t.cargoId).length,
      boxKey: window.__game?.mirrorBox?.key ?? null,
      playerBox: window.__game?.loc?.player?.box ?? null,
    };
  }).catch(() => ({ panelOpen: false, panelVisible: false, activeTab: null, tabs: [], cargoViewVisible: false, tiles: [], filledCount: 0, boxKey: null, playerBox: null }));
}

/** 打开后备箱面板（若未开）并真实切到「货物」页签；返回 UI/页签状态。 */
export async function ensureTrunkCargoTab(page, { testInfo = null } = {}) {
  let ps = await readTrunkPanelState(page);
  let opened = null;
  if (!ps.panel) {
    opened = await openTrunkPanel(page, act, testInfo);
    if (!opened.ok) return { ok: false, reason: `panel:${opened.reason ?? "not-open"}`, opened, panelState: await readTrunkPanelState(page), ui: await readTrunkCargoUi(page) };
    ps = await readTrunkPanelState(page);
  }
  let tab = await clickTrunkTab(page, "cargo");
  if (!tab.ok) {
    const again = await readTrunkPanelState(page);
    if (again.activeTab === "cargo") tab = { ok: true, tab: "cargo", already: true, activeTab: again.activeTab, state: again };
  }
  const ui = await readTrunkCargoUi(page);
  const panelState = await readTrunkPanelState(page);
  const ok = Boolean(tab.ok && ui.panelVisible && ui.activeTab === "cargo" && ui.cargoViewVisible);
  return { ok, opened, tab, ui, panelState, reason: ok ? null : `cargo-tab-not-ready(tab=${JSON.stringify(tab)},ui=${JSON.stringify({ panelVisible: ui.panelVisible, activeTab: ui.activeTab, cargoViewVisible: ui.cargoViewVisible })})` };
}

/**
 * 持货装车：车尾站位 → 等世界菜单出现可用 load → 真实组选 + 按交互键（失败 actMenu 兜底记 via）→
 * 轮询 v.cargo 增长 1 且 ch.cargo 清空。返回 before/after/via/stand。
 */
export async function loadHeldCargoIntoVehicle(page, vehicleId, cargoId, { testInfo = null, timeoutMs = 8_000, vehicleHint = null } = {}) {
  let before = await readVehicleCargoState(page, vehicleId);
  const hint = vehicleHint;
  // AOI (aoi.ts:487-503, vehicle.exitMeters=350) trims distant owned vehicles; after salescenter TP,
  // stand at the captured vehicle point once and let it re-enter AOI, then read authoritative v.cargo.
  if (!before.ok && hint) {
    const standHint = await standAtVehicleTrunk(page, hint, { tolX: 1.2, tolZ: 1.2 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (standHint.ok) {
      const back = await pollUntil(() => readVehicleCargoState(page, vehicleId), (s) => Boolean(s?.ok), {
        timeoutMs: 5_000, pollMs: 200, label: "b00-14-vehicle-reenter-aoi", log: false,
      });
      before = back.value ?? back.last ?? before;
    }
  }
  if (!before.ok) return { ok: false, reason: before.reason ?? "vehicle-missing", before };
  const pick = await readCargoVehicle(page);
  const matches = (v) => Boolean(v) && (v.id === vehicleId || (hint?.uid && v.uid === hint.uid));
  let veh = (pick.vehicles ?? []).find(matches) ?? (matches(pick.vehicle) ? pick.vehicle : null);
  if (!veh) return { ok: false, reason: "vehicle-not-in-list", before, pick };
  const entId = veh.id ?? before.vehicleId ?? vehicleId;
  let stand = await standAtVehicleTrunk(page, veh, { tolX: 1.2, tolZ: 1.2 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, before, stand };
  const readReach = () => page.evaluate(({ centerX, centerZ, trunkX, trunkZ }) => {
    const player = window.__game?.loc?.player;
    if (!player) return null;
    return {
      distToCenter: Math.hypot(Number(player.x) - centerX, Number(player.z) - centerZ),
      distToTrunk: Math.hypot(Number(player.x) - trunkX, Number(player.z) - trunkZ),
    };
  }, { centerX: veh.x, centerZ: veh.z, trunkX: stand.x, trunkZ: stand.z });
  let reach = await readReach();
  if (!reach || reach.distToCenter > 3.8 || reach.distToTrunk > 2.2) {
    const fresh = await readCargoVehicle(page).catch(() => null);
    const freshVehicle = (fresh?.vehicles ?? []).find(matches)
      ?? (matches(fresh?.vehicle) ? fresh.vehicle : null)
      ?? veh;
    const retry = await standAtVehicleTrunk(page, freshVehicle, { tolX: 0.8, tolZ: 0.8 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (retry.ok) {
      stand = retry;
      veh = freshVehicle;
      reach = await readReach();
    }
  }
  const menuHit = await pollUntil(() => readWorldMenuState(page), (m) => Boolean(m?.ok && m.open
    && (m.options ?? []).some((o) => o.id === "load" && o.blocked == null)), {
    timeoutMs: 6_000, pollMs: 200, label: "b00-14-load-menu", log: false,
  });
  let via = "key";
  let selected = false;
  if (menuHit.ok) selected = await selectWorldActionByState(page, "load").catch(() => false);
  if (selected) {
    try {
      await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, {
        testInfo, reason: "b00-14-load-cargo", aliveProbe: false, allowPromptMenu: true,
      });
    } catch (error) {
      via = `key-failed:${String(error?.message ?? error).slice(0, 90)}`;
    }
  } else {
    via = menuHit.ok ? "select-failed" : "menu-unavailable";
  }
  if (via !== "key") {
    const bridge = await actMenu(page, `veh:${entId}:trunk`, "load").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    via = `${via}->actMenu:${bridge?.ok ? "ok" : `fail(${bridge?.reason ?? "unknown"})`}`;
  }
  const loadedPred = (s) => Boolean(s?.ok
    && s.cargo.length === before.cargo.length + 1
    && s.cargo.includes(String(cargoId))
    && (s.playerCargo ?? null) === null);
  let hit = await pollUntil(() => readVehicleCargoState(page, entId), loadedPred, {
    timeoutMs, pollMs: 200, label: "b00-14-cargo-loaded", log: false,
  });
  // 2026-12-18：真实 E 可能被菜单焦点/面板吞掉（ack 成功但权威 v.cargo 未变）；未落库时再走产品交互桥 actMenu 同一条 useVehicleOption(load)。
  if (!hit.ok || !loadedPred(hit.value ?? hit.last ?? null)) {
    const bridge = await actMenu(page, `veh:${entId}:trunk`, "load").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    via = `${via}->actMenu:${bridge?.ok ? "ok" : `fail(${bridge?.reason ?? "unknown"})`}`;
    hit = await pollUntil(() => readVehicleCargoState(page, entId), loadedPred, {
      timeoutMs, pollMs: 200, label: "b00-14-cargo-loaded-after-bridge", log: false,
    });
  }
  const after = hit.value ?? hit.last ?? (await readVehicleCargoState(page, entId));
  return { ok: Boolean(loadedPred(after)), before, after, via, stand, reach, menuOpen: Boolean(menuHit.ok), menuSelected: menuHit.last?.selectedId ?? null, menuOptions: (menuHit.last?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null, targetId: o.targetId ?? null })), reason: loadedPred(after) ? null : `cargo-not-loaded(center=${reach?.distToCenter?.toFixed(1) ?? "-"},trunk=${reach?.distToTrunk?.toFixed(1) ?? "-"},via=${via})` };
}

/**
 * 从车辆货物栏取货：确保后备箱货物页签打开 → 真实点击该货物格「拿取」按钮（.rn-pc-cg-take）；
 * 点击失败时走产品命令 trunk.unload（记录 via）→ 轮询 v.cargo 清空且 ch.cargo=该货物。
 */
export async function takeCargoFromTrunkByUi(page, vehicleId, cargoId, { testInfo = null, timeoutMs = 8_000 } = {}) {
  const before = await readVehicleCargoState(page, vehicleId);
  if (!before.ok) return { ok: false, reason: before.reason ?? "vehicle-missing", before };
  const tabs = await ensureTrunkCargoTab(page, { testInfo });
  if (!tabs.ok) return { ok: false, reason: tabs.reason ?? "cargo-tab-not-ready", before, tabs };
  const beforeUi = tabs.ui;
  let via = "ui-button";
  try {
    await act(page, async () => {
      const btn = page.locator(`[data-panel="trunk"] .rn-pc-cg-tile[data-cargo="${cargoId}"] .rn-pc-cg-take`).first();
      await btn.click({ timeout: 3_500 });
    }, { testInfo, reason: "b00-14-take-cargo-ui", aliveProbe: false, allowPromptMenu: true, keepPanels: true });
  } catch (error) {
    via = `ui-failed:${String(error?.message ?? error).slice(0, 100)}`;
  }
  if (via !== "ui-button") {
    const index = before.cargo.indexOf(String(cargoId));
    const bridge = await act(page, async () => page.evaluate((cfg) => {
      const g = window.__game;
      const err = g.act("trunk.unload", { vehicle: cfg.vehicleId, index: cfg.index, expectedCargo: cfg.expectedCargo });
      return { ok: !err, error: err ?? null };
    }, { vehicleId, index: index >= 0 ? index : 0, expectedCargo: before.cargo }), {
      testInfo, reason: "b00-14-take-cargo-cmd", aliveProbe: false, allowPromptMenu: true, keepPanels: true,
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    via = `${via}->command:${bridge?.out?.ok ? "ok" : `fail(${bridge?.out?.error ?? bridge?.reason ?? "unknown"})`}`;
  }
  const hit = await pollUntil(() => readVehicleCargoState(page, vehicleId), (s) => Boolean(s?.ok
    && s.cargo.length === 0
    && String(s.playerCargo ?? "") === String(cargoId)), {
    timeoutMs, pollMs: 200, label: "b00-14-cargo-unloaded", log: false,
  });
  const after = hit.value ?? (await readVehicleCargoState(page, vehicleId));
  const mask = await readMaskState(page).catch(() => null);
  return { ok: Boolean(hit.ok), before, beforeUi, after, mask, tabs, via, reason: hit.ok ? null : "cargo-not-unloaded" };
}

/**
 * 把手持货物搬到走私货车并「交入队列」：findSmuggler → prepareCityLootStand（put 可用）→ 真实菜单 put + 交互键（失败 actMenu 兜底）→
 * 轮询 readSmugglerQueue 新增 {id:cargoId} 且手部清空。返回队列前后（含 owner/expectedOwner）与菜单。
 */
export async function deliverCargoToSmuggler(page, cargoId, { testInfo = null, timeoutMs = 8_000, beforeAction = null } = {}) {
  const found = await findSmuggler(page);
  if (!found.ok) return { ok: false, reason: "no-smuggler", found };
  const target = found.target;
  const queueBefore = await readSmugglerQueue(page, target.id);
  const prep = await prepareCityLootStand(page, target, {
    distance: 1.2, requireMenu: true, timeoutMs: 6_000,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "put" && o.blocked == null),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!prep.ok) {
    return { ok: false, reason: `stand-or-put:${prep.reason ?? "menu-not-ready"}`, target: { id: target.id, label: target.label ?? null, x: Number(target.x), z: Number(target.z) }, queueBefore, prep };
  }
  const menu = prep.menu ?? (await readLootMenu(page, target.id).catch(() => null));
  const menuState = await readWorldMenuState(page).catch(() => null);
  const putOpt = (menu?.options ?? []).find((o) => o.id === "put") ?? null;
  if (beforeAction) await beforeAction({ target, menu, putOpt, queueBefore });
  let via = "key";
  const selected = await selectWorldActionByState(page, "put").catch(() => false);
  if (selected) {
    try {
      await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, {
        testInfo, reason: "b00-14-smuggler-put", aliveProbe: false, allowPromptMenu: true,
      });
    } catch (error) {
      via = `key-failed:${String(error?.message ?? error).slice(0, 90)}`;
    }
  } else {
    via = "select-failed";
  }
  if (via !== "key") {
    const bridge = await actMenu(page, `inter:${target.id}`, "put").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    via = `${via}->actMenu:${bridge?.ok ? "ok" : `fail(${bridge?.reason ?? "unknown"})`}`;
  }
  const hit = await pollUntil(async () => ({
    q: await readSmugglerQueue(page, target.id),
    st: await readMaskState(page).catch(() => null),
  }), (x) => Boolean(x?.q?.ok
    && x.q.queue.length === queueBefore.queue.length + 1
    && x.q.queue.some((it) => String(it.id) === String(cargoId))
    && (x.st?.cargo ?? null) === null), {
    timeoutMs, pollMs: 200, label: "b00-14-smuggler-queued", log: false,
  });
  const out = hit.value ?? { q: await readSmugglerQueue(page, target.id), st: await readMaskState(page).catch(() => null) };
  return {
    ok: Boolean(hit.ok),
    target: { id: target.id, label: target.label ?? null, x: Number(target.x), z: Number(target.z) },
    queueBefore, queueAfter: out.q, state: out.st,
    menu: { title: menu?.title ?? menuState?.title ?? "", note: menu?.note ?? null, options: (menu?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) },
    putOption: putOpt ? { id: putOpt.id, text: putOpt.text, blocked: putOpt.blocked ?? null } : null,
    via, reason: hit.ok ? null : "not-queued",
  };
}
