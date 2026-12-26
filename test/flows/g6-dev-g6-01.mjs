/**
 * g6-dev-g6-01（ROW-341）专属 flow：火烈鸟礁 exit_w（跨海港口大桥）步行/驾车打开撤离区菜单。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 出口交互：motelV2.ts:139-142 `b.inter("exit", ...EXIT_W, "跨海港口大桥", {name:"跨海港口大桥"}, {id:"exit_w",...})`；
 * - 菜单：core/systems/drops.ts:852-889 `registerInteraction("exit")`：isMotel → title=`c.it.data.name||c.it.label`（跨海港口大桥），
 *   options=`[{id:"use", text:"打开全局地图"}, {id:"roam", text:"前往迈阿密海滨特区"}]`（isMotel 分支追加 roam）；
 *   `vehicleOk:true`，驾车世界菜单把 exit 选项追加并带 `targetId:"exit_w"`（core/systems/menu.ts:102-107）。
 * - 范围：本 flow 只验证菜单出现与两项可操作；不按 E 执行（避免跨图不可逆）。
 * - 站位/刷车全部运行时动态：b00-dev-b00-03 findExitStand/findCarSpawnStandNearExit；GM spawnVehicle 仅 setup；
 *   上车优先真实世界菜单 enter + E，失败用 g2-dev-g2-02 boardVehicleByCommand 兜底并记录 via。
 */
import { pollUntil } from "./poll.mjs";
import { readWorldMenuState, wheelToIndex } from "./multi-option.mjs";
import { faceTarget } from "./stand.mjs";
import { tpToPoint } from "./start.mjs";
import { act } from "./guard.mjs";
import { gmCall } from "./gm.mjs";
import { boardVehicleByCommand } from "./g2-dev-g2-02.mjs";
import { exitVehicle } from "./vehicle-case.mjs";
import {
  EXIT_ID, RENTAL_ID, readEscapeState, readInteractKey, findExitStand, findCarSpawnStandNearExit, closeResidualPanels,
} from "./b00-dev-b00-03.mjs";

export { EXIT_ID, readEscapeState };

/** 读角色/乘员/附近车辆状态（只读产品权威字段）。 */
export async function readRidingState(page, { exitId = EXIT_ID } = {}) {
  return page.evaluate((wantExit) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    if (!loc || !pl) return { ok: false, locId: null, inCar: false, driverIsPlayer: false, riding: null, nearby: [], exit: null, player: null };
    const v = pl.vehicle ?? null;
    const it = loc.getInter?.(wantExit) ?? (loc.def?.inter ?? []).find((x) => x && x.id === wantExit) ?? null;
    return {
      ok: true,
      locId: loc.def?.id ?? null, locKind: loc.def?.kind ?? null, locName: loc.def?.name ?? null,
      inCar: Boolean(v), driverIsPlayer: Boolean(v && v.driver === pl),
      riding: v ? {
        id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null, uid: v.uid ?? null,
        x: Number(v.x), z: Number(v.z), yaw: Number.isFinite(Number(v.yaw)) ? Number(v.yaw) : null,
        hp: v.hp ?? null, destroyed: v.destroyed === true,
      } : null,
      nearby: (loc.vehicles ?? []).map((c) => ({
        id: c.id ?? null, defId: c.def?.id ?? null, owner: c.owner ?? null, uid: c.uid ?? null,
        x: Number(c.x), z: Number(c.z), driverIsPlayer: c.driver === pl,
        dist: +Math.hypot(Number(c.x) - Number(pl.x), Number(c.z) - Number(pl.z)).toFixed(2),
        destroyed: c.destroyed === true,
      })),
      exit: it ? {
        id: it.id ?? null, label: it.label ?? null, x: Number(it.x), z: Number(it.z),
        name: it.data?.name ?? null,
      } : null,
      player: { x: Number(pl.x), y: Number(pl.y), z: Number(pl.z), yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null },
    };
  }, exitId).catch(() => ({ ok: false, locId: null, inCar: false, driverIsPlayer: false, riding: null, nearby: [], exit: null, player: null }));
}

/** 分析世界菜单中出口两项（打开全局地图 / 前往迈阿密海滨特区）及其可操作性/targetId。 */
export function analyzeExitMenu(menu, { exitId = EXIT_ID, inCar = false } = {}) {
  const st = menu ?? null;
  const opts = Array.isArray(st?.options) ? st.options : [];
  const targetOk = (o) => inCar
    ? o?.targetId === exitId
    : (o?.targetId === undefined || o?.targetId === null || o?.targetId === exitId);
  const pick = (id, re) => opts.find((o) => o.id === id && re.test(String(o?.text ?? ""))) ?? null;
  const useOpt = pick("use", /打开全局地图/);
  const roamOpt = pick("roam", /前往迈阿密海滨特区/);
  const useReady = Boolean(useOpt && !useOpt.blocked && targetOk(useOpt));
  const roamReady = Boolean(roamOpt && !roamOpt.blocked && targetOk(roamOpt));
  return {
    open: Boolean(st?.open),
    menuId: st?.id ?? null, title: String(st?.title ?? ""),
    options: opts.map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null, targetId: o.targetId ?? null, selected: o.selected === true })),
    selectedIndex: Number.isInteger(st?.selectedIndex) ? st.selectedIndex : -1,
    selectedId: st?.selectedId ?? null,
    use: useOpt ? { id: useOpt.id, text: String(useOpt.text ?? ""), blocked: useOpt.blocked ?? null, targetId: useOpt.targetId ?? null } : null,
    roam: roamOpt ? { id: roamOpt.id, text: String(roamOpt.text ?? ""), blocked: roamOpt.blocked ?? null, targetId: roamOpt.targetId ?? null } : null,
    useReady, roamReady,
    bothReady: useReady && roamReady,
    inCar: Boolean(inCar), exitId,
  };
}

/** 轮询世界菜单出现 motel exit_w 两项（use=打开全局地图 / roam=前往迈阿密海滨特区）且非 blocked/targetId 匹配。 */
export async function waitMotelExitMenu(page, { exitId = EXIT_ID, inCar = false, timeoutMs = 10_000, pollMs = 150 } = {}) {
  const res = await pollUntil(() => readWorldMenuState(page), (s) => {
    const a = analyzeExitMenu(s, { exitId, inCar });
    return Boolean(a.open && a.bothReady);
  }, { timeoutMs, pollMs, label: `g6-exit-menu-${inCar ? "car" : "walk"}`, log: false });
  const state = res.last ?? (await readWorldMenuState(page));
  const analysis = analyzeExitMenu(state, { exitId, inCar });
  return { ok: Boolean(res.ok && analysis.open && analysis.bothReady), ms: res.ms ?? null, reason: res.reason ?? null, state, analysis };
}

/** 从菜单中按 predicate 选下标并用真实滚轮切到该项（产品 input.option 为准）；返回选中态。 */
export async function selectMenuOption(page, predicate, { maxSteps = 12 } = {}) {
  let st = await readWorldMenuState(page);
  if (!st?.open) return { ok: false, reason: "menu-not-open", state: st };
  const idx = (st.options ?? []).findIndex((o) => predicate(o, st));
  if (idx < 0) return { ok: false, reason: "option-not-found", state: st };
  if (st.selectedIndex !== idx) {
    await wheelToIndex(page, idx, { maxSteps }).catch(() => undefined);
    st = await readWorldMenuState(page);
  }
  const opt = st?.options?.[idx] ?? null;
  return { ok: Boolean(st?.open && st.selectedIndex === idx && opt), selectedIndex: st?.selectedIndex ?? -1, selectedId: st?.selectedId ?? null, option: opt, state: st };
}

/** 步行站到 motel exit_w 并朝向出口（TP 仅站位 setup）。 */
export async function prepareWalkAtMotelExit(page, { testInfo = null, exitId = EXIT_ID, reason = "ROW-341-walk" } = {}) {
  const scan = await findExitStand(page, { exitId, mode: "normal" });
  if (!scan.ok || !scan.pick) {
    return { ok: false, stage: "stand", reason: scan.reason ?? "no-valid-stand", scan: { radius: scan.radius, side: scan.side, inset: scan.inset, trace: (scan.trace ?? []).slice(0, 8) } };
  }
  const tp = await tpToPoint(page, scan.pick, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!tp.ok) return { ok: false, stage: "tp", reason: tp.reason ?? "tp-rejected", scan: { pick: scan.pick, radius: scan.radius } };
  const esc = await readEscapeState(page, { exitId });
  if (!esc.exitInter) return { ok: false, stage: "exit-inter", reason: "no-exit-inter", scan: { pick: scan.pick } };
  await faceTarget(page, { x: esc.exitInter.x, z: esc.exitInter.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
  await page.waitForTimeout(280).catch(() => undefined);
  return { ok: true, stage: "ready", stand: scan.pick, radius: scan.radius ?? esc.exitRadius, exit: esc.exitInter, tp };
}

/**
 * 构造 motel exit_w 附近 rental 并使用真实菜单 enter + E 上车；失败用 ctl.vehicle 兜底并记录 via。
 * 返回车辆/上车/菜单信息（GM spawnVehicle 仅 setup，记录 summary.gm 由 spec 做）。
 */
export async function prepareDriveAtMotelExit(page, { testInfo = null, exitId = EXIT_ID, reason = "ROW-341-drive" } = {}) {
  const tried = [];
  const scan = await findCarSpawnStandNearExit(page, { exitId });
  if (!scan.ok || !scan.pick) return { ok: false, stage: "scan", reason: scan.reason ?? "no-car-stand", tried, trace: (scan.trace ?? []).slice(0, 6) };
  const tp = await tpToPoint(page, scan.pick.player, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!tp.ok) return { ok: false, stage: "tp", reason: tp.reason ?? "tp-rejected", scan: { pick: scan.pick }, tried };
  await page.evaluate(() => {
    const pl = window.__game?.loc?.player;
    const v = window.__view;
    if (v && "yaw" in v) v.yaw = 0;
    if (pl) pl.yaw = 0;
  }).catch(() => undefined);
  await page.waitForTimeout(280).catch(() => undefined);
  const spawn = await gmCall(page, "spawnVehicle", [RENTAL_ID]).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
  const spawnOk = spawn?.ok !== false && !spawn?.skip;
  tried.push({ step: "gmCall:spawnVehicle", ok: spawnOk, data: spawn?.data ?? null, error: spawn?.error ?? null });
  if (!spawnOk) return { ok: false, stage: "spawn", reason: `spawn-failed:${spawn?.error ?? spawn?.data ?? "unknown"}`, scan: { pick: scan.pick }, spawn, tried };
  const near = await pollUntil(() => readRidingState(page, { exitId }), (s) => {
    if (!s?.ok) return false;
    const car = (s.nearby ?? []).find((c) => c.defId === RENTAL_ID && c.owner === "player" && !c.destroyed);
    if (!car) return false;
    const dist = s.exit ? Math.hypot(car.x - s.exit.x, car.z - s.exit.z) : 999;
    return dist <= (scan.pick.radius ?? 22) - 2;
  }, { timeoutMs: 8_000, pollMs: 200, label: "g6-car-near-exit", log: false });
  const nearState = near.last ?? (await readRidingState(page, { exitId }));
  const car = (nearState.nearby ?? []).find((c) => c.defId === RENTAL_ID && c.owner === "player" && !c.destroyed) ?? null;
  if (!near.ok || !car) return { ok: false, stage: "car-appear", reason: "rental-not-near-exit", state: nearState, scan: { pick: scan.pick }, spawn, tried };
  // 优先真实上车菜单 enter + E
  let board = { ok: false, via: null, menuActions: [] };
  const menWait = await pollUntil(() => readWorldMenuState(page), (s) => Boolean(s?.open && (s.options ?? []).some((o) => o.id === "enter" && !o.blocked)), { timeoutMs: 4_000, pollMs: 150, label: "g6-enter-menu", log: false });
  const menuState = menWait.last ?? (await readWorldMenuState(page));
  board.menuActions = (menuState?.options ?? []).map((o) => o.id);
  if (menWait.ok) {
    const sel = await selectMenuOption(page, (o) => o.id === "enter" && !o.blocked);
    if (sel.ok) {
      const key = await readInteractKey(page);
      await act(page, async () => { await page.keyboard.press(key); }, { aliveProbe: false, allowPromptMenu: true, testInfo, reason: `${reason}-enter` }).catch(() => null);
      const ride = await pollUntil(() => readRidingState(page, { exitId }), (s) => Boolean(s?.inCar && s.driverIsPlayer && s.riding?.defId === RENTAL_ID), { timeoutMs: 5_000, pollMs: 150, label: "g6-board-enter", log: false });
      if (ride.ok) board = { ok: true, via: "menu-enter+E", menuActions: board.menuActions, selIndex: sel.selectedIndex };
    }
  }
  if (!board.ok) {
    const alt = await boardVehicleByCommand(page, act, testInfo, RENTAL_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    tried.push({ step: "boardVehicleByCommand", ok: alt?.ok === true, reason: alt?.reason ?? null });
    if (alt?.ok) board = { ok: true, via: "ctl.vehicle-fallback", menuActions: board.menuActions };
    else return { ok: false, stage: "board", reason: alt?.reason ?? "board-failed", menuActions: board.menuActions, car, tried };
  }
  const rideAfter = await readRidingState(page, { exitId });
  const esc = await readEscapeState(page, { exitId });
  if (esc.exitInter) {
    await faceTarget(page, { x: esc.exitInter.x, z: esc.exitInter.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
    await page.waitForTimeout(320).catch(() => undefined);
  }
  return { ok: Boolean(rideAfter.inCar && rideAfter.driverIsPlayer), stage: rideAfter.inCar ? "ready" : "not-in-car", scan: { pick: scan.pick }, tp, spawn, car, board, riding: rideAfter, exit: esc.exitInter ?? null, tried };
}

/** 收尾：若在车内长按 E 下车；关闭残留面板。 */
export async function exitVehicleCleanup(page, { testInfo = null, reason = "ROW-341-cleanup" } = {}) {
  const st = await readRidingState(page).catch(() => null);
  let exitResult = { ok: true, already: true };
  if (st?.ok && st.inCar) {
    exitResult = await exitVehicle(page, { holdMs: 1300 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    const wait = await pollUntil(() => readRidingState(page), (s) => Boolean(s?.ok && !s.inCar), { timeoutMs: 6_000, pollMs: 150, label: "g6-exit-vehicle", log: false });
    exitResult = { ...exitResult, ok: Boolean(exitResult.ok && wait.ok), inCarAfter: !wait.ok };
  }
  const panels = await closeResidualPanels(page).catch(() => null);
  return { ok: exitResult.ok !== false, exitResult, panels };
}
