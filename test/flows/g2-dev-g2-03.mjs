import { humanStepName, humanStepMessage } from "./step-text.mjs";
/**
 * g2-dev-g2-03：DEV-G2-03 / ROW-253（RN-1127-0311、0312、0313）专属 flow。
 *
 * 产品事实（`D:\codes\redname` @ 47d35716ec）：
 *   - 后备箱页签：`core/systems/trunk.ts:52-106` registerBox("trunk")；`PanelArgs.trunk = {vehicle,tab}`，
 *     `TrunkTab = "trunk" | "cargo"`（77）；`openTrunk`（84-87）→ `openPanel("trunk",{vehicle,tab})`；
 *     菜单选项 `open / cargo / load`（`trunk.ts:231-247,438-448`），`cargo` 单件直接 `unloadCargo`，多件开 cargo 页签。
 *   - 货物存取：`useVehicleOption("load")` 把 `ch.cargo` push 进 `v.cargo`（`trunk.ts:380-387`）；
 *     `unloadCargo`（457-477）→ `ch.cargo = id`；命令 `trunk.unload {vehicle,index,expectedCargo}`（497-511），
 *     需 `boxView` 已打开（即必须由后备箱菜单替玩家打开过）；`cargoCap` / `CARGO_LOAD_REACH=4.2`（trunk.ts:106）。
 *   - 容量：`v.trunk.slots` 决定后备箱格数，`trunkCashCap = slots.length * CASH_STACK`（trunk.ts:33-35）；
 *     存普通物品走 `player.transfer {from:"bag",to:`trunk:${v.id}`}`（core/systems/boxCommands.ts:60-135）。
 *   - 上下车：`core/systems/boarding.ts:43` + `core/world/vehicle.ts:701-702` LEAVE_HOLD_SEC=0.8s、
 *     上车后 0.3s 冷却；`core/world/vehicle.ts:815-823` 同阵营才可坐乘客座。
 *   - GM 能力缺口（G2-plan §2 / prompt §2）：无「设置/修复 HP、清空后备箱、生成乘客/货物」GM；
 *     `cutting_give_cargo` 只是 GM 面板调试动作，未进 `GM_RUN_COMMANDS` 远程白名单 → 不用 GM 伪造货物或乘客。
 *
 * 约束：复用 g2-dev-g2-02 / vehicle-case.mjs 的已有能力（不编辑其它 WI 文件）；输入经 guard.act；
 *       等待走 waitForVehicleState / pollUntil；容量与乘客行只记录产品实际状态，不预设容量 N、不用 GM 制造断言值。
 */
import fs from "node:fs";
import { initTestEnv } from "./env-init.mjs";
import { ensureScene } from "./stand.mjs";
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";
import { pressActionKey } from "./combat.mjs";
import { registryKey, isConsumed } from "./resource-budget.mjs";
import { readVehicleCaseState, waitForVehicleState, exitVehicle, boardVehicleByKey, readPanelDamageSwitches, LEAVE_BLOCK_AFTER_ENTER_SEC } from "./vehicle-case.mjs";
import {
  boardRental, findTrunkStand, openTrunkPanel, clickTrunkTab, readBagTrunk, putBagItemToTrunk, readTrunkHud, readTrunkPanelState, RENTAL_ID,
} from "./g2-dev-g2-02.mjs";
import { selectWorldActionByState } from "./multi-option.mjs";
import { findCargoSource } from "./t1-safe-cargo.mjs";
import { prepareCityLootStand, pressInteractE } from "./loot-interact.mjs";

export const G2_03_CARGO_TAB = "cargo";

/**
 * A1 前置：从城市货物点真实抱起 1 件 city_cargo（红名必需；菜单「拿走货物」cast 0.5s → ch.cargo=cargoId）。
 * 不写死货箱 id/坐标：枚举 city_cargo 按到玩家距离排序，逐个尝试产品站位预计算 + 按 E，直到 hands.cargo 出现。
 */
export async function pickupCityCargoForTrunk(page, { testInfo = null } = {}) {
  const src = await findCargoSource(page);
  if (!src.ok) return { ok: false, reason: "no-cargo-source" };
  const pos = await page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p ? { x: Number(p.x), z: Number(p.z) } : null;
  }).catch(() => null);
  const list = [...src.all].sort((a, b) => {
    const da = pos ? Math.hypot((Number(a.x) || 0) - pos.x, (Number(a.z) || 0) - pos.z) : 0;
    const db = pos ? Math.hypot((Number(b.x) || 0) - pos.x, (Number(b.z) || 0) - pos.z) : 0;
    return da - db;
  });
  const tried = [];
  for (const t of list.slice(0, 6)) {
    const stand = await prepareCityLootStand(page, t, { distance: 1.2, timeoutMs: 5_000 })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
    if (!stand.ok) { tried.push({ id: t.id, reason: `stand:${stand.reason}` }); continue; }
    await pressInteractE(page, { testInfo, reason: "ROW-253-cargo-pick" }).catch(() => null);
    const waited = await pollUntil(
      () => readG2CargoState(page),
      (s) => Boolean(s?.ok && s.playerCargo),
      { label: "cargo-picked", timeoutMs: 4_500, pollMs: 150 },
    );
    const state = waited.value ?? waited.last ?? null;
    if (waited.ok && state?.playerCargo) return { ok: true, target: { id: t.id, label: t.label ?? null, cargoId: t.cargoId ?? null }, state, tried };
    tried.push({ id: t.id, reason: `no-cargo-after-E(${state?.playerCargo ?? "null"})` });
  }
  return { ok: false, reason: `pickup-failed(${JSON.stringify(tried).slice(0, 220)})`, tried };
}

export function saveG2Result(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps attachment */ }
}

export function addG2Step(testInfo, result, name, status, detail = null) {
  name = humanStepName(name);
  const message = humanStepMessage(detail ?? "");
  result.steps.push({ name, status, message, at: new Date().toISOString(), detail });
  console.log(new Date().toISOString(), "[chain]", result.caseId, status, name, message);
  saveG2Result(testInfo, result);
}

export async function shotG2Evidence(page, testInfo, result, name) {
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { /* recorded below */ }
  result.shots.push({ name, path: file, bytes, error });
  if (bytes > 1_000) await testInfo.attach(name, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveG2Result(testInfo, result);
  if (bytes <= 1_000) throw new Error(`[evidence] ${name} 截图不可读（${bytes} 字节，error=${error ?? "无"}）`);
  return { name, path: file, bytes, error };
}

/** 单一前置：initTestEnv(roam) → ensureScene → 租车/上驾驶座 → 长按 F 下车 → 车尾站位 → 预算读活。 */
export async function initG2TrunkCase(page, { test, testInfo, reuseScene = false }) {
  const gmLog = [];
  const init = reuseScene
    ? { ok: true, skipped: true }
    : await initTestEnv(page, "roam", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: "ROW-253" });
  if (!init.ok) return { ok: false, reason: `env-init:${init.reason ?? "unknown"}`, init, gmLog };
  const scene = await ensureScene(page, { test, testInfo, locId: "roam", reason: "ROW-253" });
  // GM 刷车授权理由：本 WI 只把车当作后备箱/乘员载体前置（CSV「车辆停稳」），不制造被测断言值；
  // boardRental 优先复用场景内已有 rental，确实没有才 gm.spawnVehicle(rental) 作 setup。
  const board = await boardRental(page, act, testInfo, gmLog).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!board.ok) return { ok: false, reason: `rental-board:${board.reason ?? "unknown"}`, init, scene, gmLog };
  // 产品上车后 LEAVE_BLOCK_AFTER_ENTER_SEC（0.3s）内忽略下车输入，先等冷却再长按交互键。
  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 150);
  await act(page, () => exitVehicle(page), { testInfo, reason: "ROW-253-leave-driver", aliveProbe: false });
  const left = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  if (!left.ok) return { ok: false, reason: "leave-driver-failed", init, scene, board, gmLog };
  const stand = await findTrunkStand(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `trunk-stand:${stand.reason ?? "unknown"}`, init, scene, board, gmLog };
  const state = await readVehicleCaseState(page);
  const key = await registryKey(page, "g2-trunk-case", "ROW-253").catch(() => null);
  return {
    ok: state.ok, reason: state.ok ? null : `vehicle-state:${state.reason}`,
    init, scene, board, gmLog, stand, state,
    switches: readPanelDamageSwitches(),
    budget: { key, consumedBefore: isConsumed(key) },
  };
}

/** 打开后备箱并切到「货物」页签；返回页签可见性与产品权威货物/玩家状态。 */
export async function openG2CargoTab(page, { testInfo }) {
  const opened = await openTrunkPanel(page, act, testInfo);
  const tab = opened.ok ? await clickTrunkTab(page, G2_03_CARGO_TAB).catch((e) => ({ ok: false, reason: String(e?.message ?? e) })) : { ok: false, reason: "panel-not-open" };
  const hud = await readTrunkHud(page);
  const state = await readG2CargoState(page);
  return { ok: opened.ok, panel: { ok: opened.ok, reason: opened.reason ?? null }, tab, hud, state };
}

/** 只读：车/后备箱/货物栏/玩家手持货物/乘员 + HUD 页签。 */
export async function readG2CargoState(page) {
  const vehicleState = await readVehicleCaseState(page);
  const extra = await page.evaluate(() => {
    const g = window.__game;
    const pl = g?.loc?.player ?? null;
    const all = g?.loc?.vehicles ?? [];
    const rentals = all.filter((x) => x?.def?.id === "rental");
    rentals.sort((a, b) => Math.hypot((a.x ?? 0) - (pl?.x ?? 0), (a.z ?? 0) - (pl?.z ?? 0)) - Math.hypot((b.x ?? 0) - (pl?.x ?? 0), (b.z ?? 0) - (pl?.z ?? 0)));
    const v = pl?.vehicle ?? rentals[0] ?? all[0] ?? null;
    if (!v) return { ok: false, reason: "no-vehicle" };
    const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);
    const trunkKey = `trunk:${v.id}`;
    const mb = g?.mirrorBox && g.mirrorBox.key === trunkKey ? g.mirrorBox : null;
    const slotsRaw = mb?.inv?.slots ?? v.trunk?.slots ?? [];
    return {
      ok: true,
      vehicleId: v.id ?? null, uid: v.uid ?? null, defId: v.def?.id ?? null, name: v.def?.name ?? null,
      cargo: [...(v.cargo ?? [])].map(String), cargoCap: num(v.cargoCap),
      trunkSlots: slotsRaw.map((s) => (s ? { id: s.id ?? null, n: num(s.n) } : null)),
      trunkSource: mb ? "mirrorBox" : "vehicle-copy",
      driver: v.driver ? { id: v.driver.id ?? null, kind: v.driver.kind ?? null } : null,
      passengers: (v.passengers ?? []).map((p) => (p ? { id: p.id ?? null } : null)),
      playerCargo: pl?.cargo ? String(pl.cargo) : null,
      inVehicle: Boolean(pl?.vehicle), speed: num(v.speed),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  return { ok: Boolean(vehicleState.ok && extra.ok), reason: extra.reason ?? vehicleState.reason ?? null, vehicleState, ...extra };
}

/** 产品菜单「装载货物」：真实选菜单 + 按 E → 轮询 v.cargo 增长与 ch.cargo 清空（不写固定 sleep 当就绪判据）。 */
export async function loadG2Cargo(page, { testInfo }) {
  const before = await readG2CargoState(page);
  if (!before.ok || !before.playerCargo) return { ok: false, reason: "no-cargo-in-hands", before };
  const input = await act(page, async () => {
    await selectWorldActionByState(page, "load").catch(() => undefined);
    await pressActionKey(page, "interact", { settleMs: 0 });
  }, { testInfo, reason: "ROW-253-cargo-load", aliveProbe: false, allowPromptMenu: true });
  const waited = await pollUntil(() => readG2CargoState(page), (s) => s.ok && s.cargo.length > before.cargo.length && s.playerCargo === null, {
    timeoutMs: 8_000, pollMs: 200, label: "cargo-loaded",
  });
  return { ok: waited.ok, before, after: waited.value ?? waited.last, input, reason: waited.reason ?? null };
}

/** 产品命令 trunk.unload（需后备箱菜单已打开）→ 轮询货物回到手上且 v.cargo 清空。 */
export async function unloadG2Cargo(page, { testInfo }) {
  const before = await readG2CargoState(page);
  if (!before.ok || !before.cargo.length) return { ok: false, reason: "no-vehicle-cargo", before };
  // trunk.unload 需产品后备箱 box 处于持有状态（ch.box===trunk:<id>）：先真实打开后备箱并切到货物页签。
  const panel0 = await readTrunkPanelState(page);
  if (!panel0.productHeld || !panel0.panel) {
    await openTrunkPanel(page, act, testInfo);
    await clickTrunkTab(page, G2_03_CARGO_TAB).catch(() => null);
  }
  const input = await act(page, () => page.evaluate((cfg) => {
    const g = window.__game;
    const err = g.act("trunk.unload", { vehicle: cfg.vehicleId, index: 0, expectedCargo: cfg.expectedCargo });
    return { ok: !err, error: err ? String(err) : null };
  }, { vehicleId: before.vehicleId, expectedCargo: before.cargo }), {
    testInfo, reason: "ROW-253-cargo-unload", aliveProbe: false, allowPromptMenu: true, keepPanels: true,
  });
  const waited = await pollUntil(() => readG2CargoState(page), (s) => s.ok && s.cargo.length === 0 && Boolean(s.playerCargo), {
    timeoutMs: 8_000, pollMs: 200, label: "cargo-unloaded",
  });
  return { ok: waited.ok, before, after: waited.value ?? waited.last, input, reason: waited.reason ?? null };
}

/** 容量边界实测：逐件把背包物品转入后备箱，直到无物可存或产品拒绝；只记录实际容量与满载去向，不预设 N。 */
export async function probeG2TrunkCapacity(page, { testInfo, maxTries = 8 } = {}) {
  const attempts = [];
  // 转移需产品后备箱 box 保持持有（ch.box === trunk:<id>）；未持有则真实打开后备箱面板。
  const panel = await readTrunkPanelState(page);
  if (!panel.productHeld || !panel.panel) {
    await openTrunkPanel(page, act, testInfo);
    await clickTrunkTab(page, "trunk").catch(() => null);
  }
  let before = await readBagTrunk(page);
  for (let i = 0; i < maxTries; i += 1) {
    const now = await readBagTrunk(page);
    const slot = now.firstBag?.slot ?? null;
    if (slot === null) { attempts.push({ try: i + 1, reason: "no-bag-item", bagCount: now.bagCount, trunkCount: now.trunkCount }); break; }
    const input = await act(page, () => putBagItemToTrunk(page, slot), {
      testInfo, reason: `ROW-253-capacity-${i + 1}`, aliveProbe: false, allowPromptMenu: true, keepPanels: true,
    });
    const movedWait = await pollUntil(() => readBagTrunk(page), (s) => s.bagCount !== now.bagCount || s.trunkCount !== now.trunkCount, {
      timeoutMs: 1_500, pollMs: 120, label: `capacity-${i + 1}`,
    });
    const after = movedWait.value ?? await readBagTrunk(page);
    const out = input.out ?? {};
    attempts.push({
      try: i + 1, fromSlot: slot, itemId: now.firstBag?.id ?? null,
      productError: out.error ?? null, commandOk: out.ok !== false,
      bagBefore: now.bagCount, trunkBefore: now.trunkCount,
      bagAfter: after.bagCount, trunkAfter: after.trunkCount,
      guardOk: input.guard?.ok !== false,
    });
    if (out.ok === false || after.trunkCount === now.trunkCount) break;
  }
  const after = await readBagTrunk(page);
  const state = await readG2CargoState(page);
  const capacity = Number(state.trunkSlots?.length ?? 0);
  return {
    ok: true, capacity, freeSlotsAtEnd: (state.trunkSlots ?? []).filter((s) => !s).length,
    trunkCountBefore: before.trunkCount, trunkCountAfter: after.trunkCount,
    bagCountBefore: before.bagCount, bagCountAfter: after.bagCount,
    attempts, stoppedAt: attempts.at(-1)?.productError ?? attempts.at(-1)?.reason ?? "max-tries",
    itemDestination: "按 id/件数差核对背包与后备箱去向；满载时产品返回拒绝原因，不预设容量数值",
  };
}

/** 读指定车辆的座位占用（driver / passengers）与玩家是否在其内；用于乘员上下车前后对比。 */
export async function readSeatState(page, vehicleId) {
  return page.evaluate((vid) => {
    const g = window.__game;
    const loc = g?.loc;
    const pl = loc?.player ?? null;
    const v = (loc?.vehicles ?? []).find((x) => x.id === vid) ?? null;
    if (!v) return { ok: false, reason: "vehicle-missing", vehicleId: vid };
    const seat = !pl?.vehicle || pl.vehicle.id !== v.id ? -1
      : (v.driver === pl ? 0 : (v.passengers ?? []).indexOf(pl) + 1 || -1);
    return {
      ok: true, vehicleId: v.id, uid: v.uid ?? null, defId: v.def?.id ?? null,
      inVehicle: seat >= 0,
      seat,
      driver: v.driver ? { id: v.driver.id ?? null, kind: v.driver.kind ?? null } : null,
      passengers: (v.passengers ?? []).map((p, i) => (p ? { id: p.id ?? null, kind: p.kind ?? null, seat: i + 1 } : null)),
      seatCount: v.def?.seats?.length ?? null,
      playerId: pl?.id ?? null,
    };
  }, vehicleId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), vehicleId }));
}

/**
 * 乘员上下车循环：驾驶员长按交互键下车 → 核车内座位/乘员保留 → 按 F 回驾驶座。
 * 单账号下产品无第二乘员可坐（party 需真人、GM 无生成乘员能力）：乘员数如实记录为 0，
 * 仍硬核驾驶员离座/回座、车辆内乘员列表在上下车前后未被清空/改变（有乘员时同样成立）。
 */
export async function runG2PassengerCycle(page, { testInfo, act: actFn = act } = {}) {
  let before = await readG2CargoState(page);
  let boarded = null;
  if (!(before.ok && before.inVehicle && before.defId === RENTAL_ID)) {
    boarded = await boardRental(page, actFn, testInfo, []).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!boarded.ok) return { ok: false, reason: `board-driver:${boarded.reason ?? "failed"}`, before, boarded };
    before = await readG2CargoState(page);
  }
  if (!before.ok || !before.inVehicle || !before.vehicleId) return { ok: false, reason: before.reason ?? "not-in-vehicle", before };
  const vehicleId = before.vehicleId;
  const seatBefore = await readSeatState(page, vehicleId);
  const passengerBefore = (seatBefore.passengers ?? []).filter(Boolean);
  await page.waitForTimeout(Math.ceil(LEAVE_BLOCK_AFTER_ENTER_SEC * 1000) + 200);
  const exit = await actFn(page, () => exitVehicle(page), { testInfo, reason: "ROW-253-passenger-exit", aliveProbe: false });
  const left = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === false, { timeoutMs: 8_000 });
  const outsideSeat = await readSeatState(page, vehicleId);
  const outside = await readG2CargoState(page);
  // 产品当前 F 键不绑定上车（render/input.ts:1151 仅倒地放弃）：再上车走真实交互菜单 enter（ctl.interact）。
  const board = await boardRental(page, actFn, testInfo, []).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const back = await waitForVehicleState(page, (s) => s.ok && s.player?.inVehicle === true, { timeoutMs: 8_000 });
  const afterSeat = await readSeatState(page, vehicleId);
  const after = await readVehicleCaseState(page);
  const passengerOutside = (outsideSeat.passengers ?? []).filter(Boolean);
  const passengerAfter = (afterSeat.passengers ?? []).filter(Boolean);
  const ids = (list) => list.map((p) => `${p.id ?? "?"}@${p.seat ?? p.id ?? "?"}`).join(",");
  const preserved = seatBefore.ok === true && outsideSeat.ok === true && afterSeat.ok === true
    && ids(passengerBefore) === ids(passengerOutside) && ids(passengerBefore) === ids(passengerAfter);
  const driverRestored = seatBefore.ok && afterSeat.ok
    && seatBefore.driver?.id != null && afterSeat.driver?.id === seatBefore.driver?.id
    && afterSeat.seat === 0;
  const ok = left.ok && board.ok && back.ok && preserved && driverRestored;
  return {
    ok, before, exit, left, outside, board, back, after,
    seatBefore, outsideSeat, afterSeat,
    passengerBefore, passengerOutside, passengerAfter,
    passengersPreserved: preserved, driverRestored,
    driverBeforeId: seatBefore.driver?.id ?? null, driverAfterId: afterSeat.driver?.id ?? null,
    seatAfter: afterSeat.seat ?? null,
    note: passengerBefore.length
      ? "车内已有乘员：核下/上车前后乘员座位列表一致"
      : "单账号无第二真人乘员（party 需真人、无 GM 生成乘员）：乘客列表如实为 []，硬核驾驶员离座/回座与座位占用前后一致",
    reason: ok ? null : `exit=${left.ok} board=${back.ok} preserved=${preserved} driverRestored=${driverRestored}`,
  };
}

/** 收尾：按 Esc 关后备箱面板（真实输入经 act）→ 回读状态；GM 车与物品去向的限制如实留痕。 */
export async function cleanupG2TrunkCase(page, { testInfo } = {}) {
  const cleanup = { panel: null, state: null };
  cleanup.panel = await act(page, () => page.keyboard.press("Escape"), {
    testInfo, reason: "ROW-253-close-trunk", aliveProbe: false,
  }).then((r) => ({ ok: r.guard?.ok !== false })).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  cleanup.state = await readG2CargoState(page).catch(() => null);
  cleanup.limitations = "GM 刷的 rental 由产品在下次刷车时自动收走（tools.ts:397）；本轮不回收车辆、不清空后备箱（无清空 GM），已存入物品与货物去向写 attempts/summary。";
  return cleanup;
}

export { RENTAL_ID };
