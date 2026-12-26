/**
 * g6-dev-g6-02（ROW-342）专属 flow：迈阿密海滨特区（roam）城市撤离区（exit_west/exit_east）步行/驾车撤离、读条/加载观测、
 * 到达火烈鸟礁（motel）判定与落点自由移动探测；同时被 G6-03/G6-04 复用（城市撤离节点）。
 * - 切项：render/input.ts:307-317 canvas wheel 与 :1003-1007 window ArrowUp/Down 同调 cycleOption
 *   （core/systems/menu.ts:40-51 stepMenuOption 跳过 blocked 并环绕）；驾车 HUD 可能盖住 canvas，
 *   故 selectCityExitUse 以 __loop.input.option 为准，滚轮不中再方向键，避免 DOM readMenuPrompt 与产品态不一致。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 城市撤离点：core/data/cityMaps.ts:58-73 MIAMI_EXITS（exit_west x=22 z=772「西跨海大桥」/ exit_east x=1270 z=772「东跨海大桥」，
 *   minCross 750 maxCross 794 gateX/inset 8）；miami-base.ts:608-622 注册 exit inter 与 def.borderExits。
 * - 菜单：core/systems/drops.ts:852-889 registerInteraction("exit")：city 分支 title 固定「撤离区」；
 *   options=[{id:"use", text: 车内物资弃车提示?`徒步离开（车内 N 件物资将掉落原地）`:"离开", blocked: exitRefusal}]；
 *   vehicleOk:true；驾驶位世界菜单把 exit 选项追加并带 targetId=exitId（core/systems/menu.ts:102-107）；
 *   读条 EXIT_CONFIG.castSec=1.5 hold=true canMove=true（drops.ts:619-621,869-877）。
 * - 离场：done → c.loc.leaveExit(ch)（location.ts:5206-5253）→ 普通 city exit 由 room.ts:171-182/2789-2795/3033-3113 释放回大厅，
 *   联机 realmScene.ts:1258-1311 仅 city→tavern(destination=tavern) 才直接 pageHop；本场景走 else → lobbyURL() 全局地图；
 *   之后地图选「火烈鸟礁」pin（map.ts:1412-1426）→ 信息卡进入按钮 .rn-pc-rm-enter（cards.ts:297-301,354-359）
 *   → onEnterDestination 发 travel.go{id:"motel"}（map.ts:1859-1886），到达 locId=motel；guide.ts:524-536 的提示
 *   「在全局地图上选择火烈鸟礁，完成返程。」与实测一致。本 flow 若撤离先到全局地图则真实点击火烈鸟礁并进入 motel。
 * - 加载屏：main.ts:1557,1663-1675 `[data-rn-component="loading-screen"]` 显示/隐藏；本 flow 用 framenavigated + loadingVisible 双证观测。
 */
import { pollUntil } from "./poll.mjs";
import { readWorldMenuState, wheelStep } from "./multi-option.mjs";
import { faceTarget } from "./stand.mjs";
import { tpToPoint } from "./start.mjs";
import { act } from "./guard.mjs";
import { gmCall } from "./gm.mjs";
import { waitPendingClear } from "./pending.mjs";
import { boardVehicleByCommand } from "./g2-dev-g2-02.mjs";
import { exitVehicle } from "./vehicle-case.mjs";
import { readRealmMapState, clickRealmPoint } from "./realm-map.mjs";
import {
  RENTAL_ID, readInteractKey, findExitStand, findCarSpawnStandNearExit, closeResidualPanels,
} from "./b00-dev-b00-03.mjs";

/** 动态选择城市 exit 交互（不写死坐标；优先 exit_west）。 */
export async function pickCityExit(page, { prefer = ["exit_west", "exit_east"] } = {}) {
  const raw = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const def = l?.def ?? null;
    if (!l || !def) return { ok: false, reason: "no-scene", exits: [] };
    const seen = new Set();
    const all = [];
    const push = (it) => {
      if (!it || !it.id || seen.has(it.id)) return;
      seen.add(it.id);
      if (it.kind !== "exit") return;
      all.push({
        id: String(it.id), kind: String(it.kind), label: it.label ?? null, name: it.data?.name ?? null,
        x: Number(it.x), z: Number(it.z),
        yOffset: Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null,
        enabled: it.enabled !== false, hidden: it.hidden === true,
      });
    };
    for (const it of (Array.isArray(def.inter) ? def.inter : [])) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    if (l.interById && typeof l.interById.values === "function") {
      for (const it of l.interById.values()) push(it);
    }
    let radius = null;
    if (all[0]) {
      try {
        const live = l.getInter?.(all[0].id) ?? all[0];
        if (typeof l.defaultInteractRadius === "function") {
          const r = l.defaultInteractRadius(live);
          if (Number.isFinite(r) && r > 0) radius = r;
        }
      } catch { radius = null; }
    }
    return {
      ok: true, locId: def.id ?? null, locKind: def.kind ?? null, locName: def.name ?? null,
      exits: all, radius,
      borderExits: Array.isArray(def.borderExits) ? def.borderExits.map((e) => ({ exitId: e.exitId ?? null, side: e.side ?? null, minCross: e.minCross ?? null, maxCross: e.maxCross ?? null, gateX: e.gateX ?? null, inset: e.inset ?? null })) : [],
      player: l.player ? { x: Number(l.player.x), y: Number(l.player.y), z: Number(l.player.z), inCar: Boolean(l.player.vehicle) } : null,
    };
  }).catch((err) => ({ ok: false, reason: `eval-err:${String(err?.message ?? err).slice(0, 100)}`, exits: [] }));
  if (!raw?.ok) return { ok: false, reason: raw?.reason ?? "pick-failed", exits: [], picked: null };
  const usable = (raw.exits ?? []).filter((e) => e.enabled !== false && e.hidden !== true);
  let picked = null;
  for (const id of prefer) {
    const hit = usable.find((e) => e.id === id);
    if (hit) { picked = hit; break; }
  }
  if (!picked) picked = usable[0] ?? null;
  return { ok: Boolean(picked), reason: picked ? null : "no-city-exit", exits: raw.exits ?? [], usable, picked, radius: raw.radius, borderExits: raw.borderExits ?? [], locId: raw.locId, locKind: raw.locKind, locName: raw.locName, player: raw.player ?? null };
}

/** 读城市撤离/场景/加载/读条综合状态（导航期容错返回 null）。 */
export async function readCityExitState(page, { exitId = "exit_west" } = {}) {
  return page.evaluate((wantExit) => {
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => Boolean(el && el.getClientRects().length > 0);
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g) return null;
    const loc = g.loc ?? null;
    const pl = loc?.player ?? null;
    const it = loc?.getInter?.(wantExit) ?? (loc?.def?.inter ?? []).find((x) => x && x.id === wantExit)
      ?? (loc?.def?.inter ?? []).find((x) => x && x.kind === "exit") ?? null;
    let radius = null;
    if (it) {
      try {
        if (typeof loc?.defaultInteractRadius === "function") {
          const r = loc.defaultInteractRadius(it);
          if (Number.isFinite(r) && r > 0) radius = r;
        }
      } catch { radius = null; }
      if (radius === null && Number.isFinite(Number(it.radius))) radius = Number(it.radius);
    }
    const a = pl?.action ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset?.panel ?? "");
    const taskEls = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id]')].filter(vis);
    const taskText = taskEls.map(tx).filter(Boolean).join(" | ");
    const bodyText = (document.body?.innerText || "").replace(/\s+/g, " ");
    return {
      url: String(location.href || ""),
      hasLoc: Boolean(loc),
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
      realm: g.realm?.realm ?? null, epoch: g.realm?.epoch ?? null,
      identity: g.p?.identity ?? null,
      player: pl ? {
        x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
        yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null,
        grounded: pl.grounded ?? null, swimming: pl.swimming === true,
        inCar: Boolean(pl.vehicle),
        vehicle: pl.vehicle ? { defId: pl.vehicle.def?.id ?? null, owner: pl.vehicle.owner ?? null, uid: pl.vehicle.uid ?? null, driverIsPlayer: pl.vehicle.driver === pl } : null,
      } : null,
      exit: it ? { id: it.id ?? null, label: it.label ?? null, name: it.data?.name ?? null, x: Number(it.x), z: Number(it.z) } : null,
      exitRadius: radius,
      distToExit: pl && it ? +Math.hypot(Number(pl.x) - Number(it.x), Number(pl.z) - Number(it.z)).toFixed(2) : null,
      borderDist: pl && typeof loc?.borderDistance === "function" ? (() => { try { const d = loc.borderDistance(pl); return Number.isFinite(d) ? +d.toFixed(2) : null; } catch { return null; } })() : null,
      action: a ? {
        label: a.label ?? "", kind: a.kind ?? null, itId: a.it?.id ?? a.itId ?? null,
        t: Number(a.t ?? 0), dur: Number(a.dur ?? 0), hold: a.hold === true, canMove: a.canMove !== false,
      } : null,
      loadingVisible, panels,
      quest: taskText, bodyHead: bodyText.slice(0, 240),
      evacTitleSeen: /撤离回火烈鸟礁/.test(`${taskText} ${bodyText}`),
      guideDone: Array.isArray(g.profile?.sys?.guide?.done) ? g.profile.sys.guide.done.slice(-12) : [],
      stats: { visit_city: g.p?.stats?.visit_city ?? 0, escapes: g.p?.stats?.escapes ?? 0, return_motel: g.p?.stats?.return_motel ?? 0 },
    };
  }, exitId).catch(() => null);
}

/** 分析城市撤离世界菜单（步行：title 含撤离区 + use 项文本含「离开」；驾车：载具菜单附加 targetId=exitId 的 use 项）。 */
export function analyzeCityExitMenu(menu, { exitId = "exit_west", inCar = false } = {}) {
  const st = menu ?? null;
  const opts = Array.isArray(st?.options) ? st.options : [];
  const targetOk = (o) => inCar
    ? o?.targetId === exitId
    : (o?.targetId === undefined || o?.targetId === null || o?.targetId === exitId);
  const exitOpt = opts.find((o) => o.id === "use" && targetOk(o) && /离开/.test(String(o?.text ?? "")))
    ?? opts.find((o) => targetOk(o) && /离开/.test(String(o?.text ?? "")) && (inCar || o.id === "use"))
    ?? null;
  const title = String(st?.title ?? "");
  const titleOk = inCar ? true : /撤离区/.test(title);
  return {
    open: Boolean(st?.open), menuId: st?.id ?? null, title, titleOk,
    options: opts.map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null, targetId: o.targetId ?? null, selected: o.selected === true })),
    selectedIndex: Number.isInteger(st?.selectedIndex) ? st.selectedIndex : -1,
    selectedId: st?.selectedId ?? null,
    exitOption: exitOpt ? { id: exitOpt.id, text: String(exitOpt.text ?? ""), blocked: exitOpt.blocked ?? null, targetId: exitOpt.targetId ?? null } : null,
    exitReady: Boolean(exitOpt && !exitOpt.blocked),
    inCar: Boolean(inCar), exitId,
  };
}

/** 等待城市撤离菜单出现可用「离开」项并校验 title/target。 */
export async function waitCityExitMenu(page, { exitId = "exit_west", inCar = false, timeoutMs = 10_000, pollMs = 150 } = {}) {
  const res = await pollUntil(() => readWorldMenuState(page), (s) => {
    const a = analyzeCityExitMenu(s, { exitId, inCar });
    return Boolean(a.open && a.exitReady && a.titleOk);
  }, { timeoutMs, pollMs, label: `g6-city-exit-menu-${inCar ? "car" : "walk"}`, log: false });
  const state = res.last ?? (await readWorldMenuState(page));
  const analysis = analyzeCityExitMenu(state, { exitId, inCar });
  return { ok: Boolean(res.ok && analysis.open && analysis.exitReady && analysis.titleOk), ms: res.ms ?? null, reason: res.reason ?? null, state, analysis };
}

/** 按产品 `__loop.input.option` 真实切项（canvas 滚轮 + window 方向键同源 cycleOption，input.ts:307-317,1003-1007）。 */
async function selectWorldOptionIndex(page, index) {
  let st = await readWorldMenuState(page);
  const max = Math.max(2, (st.options ?? []).length * 2);
  for (let n = 0; n < max && st.open && st.selectedIndex !== index; n += 1) {
    const forward = index > st.selectedIndex;
    await wheelStep(page, { deltaY: forward ? 120 : -120, settleMs: 140 }).catch(() => undefined);
    st = await readWorldMenuState(page);
    if (st.selectedIndex === index) break;
    await page.keyboard.press(forward ? "ArrowDown" : "ArrowUp").catch(() => undefined);
    await page.waitForTimeout(120).catch(() => undefined);
    st = await readWorldMenuState(page);
  }
  return st;
}

/** 选中城市撤离「离开」项（真实滚轮切到对应 index，按 target/文本校验）。 */
export async function selectCityExitUse(page, { exitId = "exit_west", inCar = false } = {}) {
  const st0 = await readWorldMenuState(page);
  const a0 = analyzeCityExitMenu(st0, { exitId, inCar });
  if (!a0.open) return { ok: false, reason: "menu-not-open", state: st0, analysis: a0 };
  const targetOk = (o) => inCar ? o.targetId === exitId : (o.targetId == null || o.targetId === exitId);
  const idx = (st0.options ?? []).findIndex((o) => o.id === "use" && targetOk(o) && /离开/.test(String(o?.text ?? "")));
  if (idx < 0) return { ok: false, reason: "exit-option-not-found", state: st0, analysis: a0 };
  let st = st0;
  if (st.selectedIndex !== idx) {
    st = await selectWorldOptionIndex(page, idx);
  }
  const a = analyzeCityExitMenu(st, { exitId, inCar });
  const option = (st?.options ?? [])[idx] ?? null;
  return { ok: Boolean(st?.open && st.selectedIndex === idx && option && !option.blocked), selectedIndex: st?.selectedIndex ?? -1, option, state: st, analysis: a };
}

/** 动态找城市 exit 旁站位并 TP/朝向（setup；失败返回 tried）。 */
export async function prepareWalkToCityExit(page, { testInfo = null, exitId = "exit_west", reason = "G6-walk-city-exit" } = {}) {
  const scan = await findExitStand(page, { exitId, mode: "normal" });
  if (!scan.ok || !scan.pick) return { ok: false, stage: "stand", reason: scan.reason ?? "no-valid-stand", scan: { radius: scan.radius, side: scan.side, inset: scan.inset, trace: (scan.trace ?? []).slice(0, 8) } };
  const tp = await tpToPoint(page, scan.pick, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!tp.ok) return { ok: false, stage: "tp", reason: tp.reason ?? "tp-rejected", scan: { pick: scan.pick } };
  const st = await readCityExitState(page, { exitId });
  if (!st?.exit) return { ok: false, stage: "exit-inter", reason: "no-exit-inter", scan: { pick: scan.pick } };
  await faceTarget(page, { x: st.exit.x, z: st.exit.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
  await page.waitForTimeout(280).catch(() => undefined);
  return { ok: true, stage: "ready", stand: scan.pick, radius: st.exitRadius, exit: st.exit, tp };
}

/** 城市 exit 附近构造 rental 并上车（GM spawnVehicle setup；真实菜单 enter 优先，失败 ctl.vehicle 兜底）。 */
export async function prepareDriveToCityExit(page, { testInfo = null, exitId = "exit_west", reason = "G6-drive-city-exit" } = {}) {
  const tried = [];
  let standPick = null;
  const scanCar = await findCarSpawnStandNearExit(page, { exitId });
  if (scanCar.ok && scanCar.pick) {
    standPick = { player: scanCar.pick.player, source: "findCarSpawnStandNearExit" };
  } else {
    tried.push({ step: "findCarSpawnStandNearExit", ok: false, reason: scanCar.reason ?? "no-car-stand" });
    const scanWalk = await findExitStand(page, { exitId, mode: "normal" });
    if (scanWalk.ok && scanWalk.pick) standPick = { player: scanWalk.pick, source: "findExitStand" };
  }
  if (!standPick) return { ok: false, stage: "scan", reason: "no-stand-near-exit", tried };
  const tp = await tpToPoint(page, standPick.player, { tolX: 1.2, tolZ: 1.2, tolY: 1.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!tp.ok) return { ok: false, stage: "tp", reason: tp.reason ?? "tp-rejected", standPick, tried };
  const yaw = Number.isFinite(Number(standPick.player.yaw)) ? Number(standPick.player.yaw) : 0;
  await page.evaluate((y) => {
    const pl = window.__game?.loc?.player;
    const v = window.__view;
    if (v && "yaw" in v) v.yaw = y;
    if (pl) pl.yaw = y;
  }, yaw).catch(() => undefined);
  await page.waitForTimeout(280).catch(() => undefined);
  const spawn = await gmCall(page, "spawnVehicle", [RENTAL_ID]).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
  const spawnOk = spawn?.ok !== false && !spawn?.skip;
  tried.push({ step: "gmCall:spawnVehicle", ok: spawnOk, data: spawn?.data ?? null, error: spawn?.error ?? null });
  if (!spawnOk) return { ok: false, stage: "spawn", reason: `spawn-failed:${spawn?.error ?? spawn?.data ?? "unknown"}`, standPick, spawn, tried };
  // 附近车辆用独立读取（readCityExitState 只含自身乘员）
  const carWait = await pollUntil(() => readCityNearbyCars(page, { exitId }), (s) => Boolean(s?.ok && s.nearest && s.nearest.distExit <= (s.exitRadius ?? 22) - 2), { timeoutMs: 8_000, pollMs: 200, label: "g6-city-car-near-exit", log: false });
  const nearState = carWait.last ?? (await readCityNearbyCars(page, { exitId }));
  if (!carWait.ok || !nearState?.nearest) return { ok: false, stage: "car-appear", reason: "rental-not-near-exit", nearState, standPick, spawn, tried };
  // 优先真实菜单 enter + E
  let board = { ok: false, via: null, menuActions: [] };
  const menWait = await pollUntil(() => readWorldMenuState(page), (s) => Boolean(s?.open && (s.options ?? []).some((o) => o.id === "enter" && !o.blocked)), { timeoutMs: 4_000, pollMs: 150, label: "g6-city-enter-menu", log: false });
  const menuState = menWait.last ?? (await readWorldMenuState(page));
  board.menuActions = (menuState?.options ?? []).map((o) => o.id);
  if (menWait.ok) {
    const idx = (menuState.options ?? []).findIndex((o) => o.id === "enter" && !o.blocked);
    if (idx >= 0) {
      if (menuState.selectedIndex !== idx) await selectWorldOptionIndex(page, idx);
      const key = await readInteractKey(page);
      await act(page, async () => { await page.keyboard.press(key); }, { aliveProbe: false, allowPromptMenu: true, testInfo, reason: `${reason}-enter` }).catch(() => null);
      const ride = await pollUntil(() => readCityExitState(page, { exitId }), (s) => Boolean(s?.player?.inCar && s.player.vehicle?.driverIsPlayer && s.player.vehicle?.defId === RENTAL_ID), { timeoutMs: 5_000, pollMs: 150, label: "g6-city-board-enter", log: false });
      if (ride.ok) board = { ok: true, via: "menu-enter+E", menuActions: board.menuActions };
    }
  }
  if (!board.ok) {
    const alt = await boardVehicleByCommand(page, act, testInfo, RENTAL_ID).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    tried.push({ step: "boardVehicleByCommand", ok: alt?.ok === true, reason: alt?.reason ?? null });
    if (alt?.ok) board = { ok: true, via: "ctl.vehicle-fallback", menuActions: board.menuActions };
    else return { ok: false, stage: "board", reason: alt?.reason ?? "board-failed", menuActions: board.menuActions, nearState, tried };
  }
  const rideState = await readCityExitState(page, { exitId });
  if (rideState?.exit) {
    await faceTarget(page, { x: rideState.exit.x, z: rideState.exit.z }, { tolerance: 0.12, maxRounds: 2 }).catch(() => null);
    await page.waitForTimeout(320).catch(() => undefined);
  }
  const ok = Boolean(rideState?.player?.inCar && rideState.player.vehicle?.driverIsPlayer);
  return { ok, stage: ok ? "ready" : "not-in-car", standPick, tp, spawn, board, nearState, exit: rideState?.exit ?? null, riding: rideState?.player?.vehicle ?? null, tried };
}

/** 读 exit 附近车辆（rental owner=player）距 exit 最近者。 */
export async function readCityNearbyCars(page, { exitId = "exit_west" } = {}) {
  return page.evaluate((wantExit) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, cars: [], nearest: null, exitRadius: null };
    const it = l.getInter?.(wantExit) ?? (l.def?.inter ?? []).find((x) => x && x.id === wantExit) ?? null;
    let radius = null;
    if (it) {
      try { const r = l.defaultInteractRadius ? l.defaultInteractRadius(it) : null; if (Number.isFinite(r) && r > 0) radius = r; } catch { radius = null; }
      if (radius === null && Number.isFinite(Number(it.radius))) radius = Number(it.radius);
    }
    const cars = (l.vehicles ?? []).map((v) => ({
      id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null, uid: v.uid ?? null,
      x: Number(v.x), z: Number(v.z), destroyed: v.destroyed === true, driverIsPlayer: v.driver === pl,
      distPlayer: +Math.hypot(Number(v.x) - Number(pl.x), Number(v.z) - Number(pl.z)).toFixed(2),
      distExit: it ? +Math.hypot(Number(v.x) - Number(it.x), Number(v.z) - Number(it.z)).toFixed(2) : null,
    }));
    const mine = cars.filter((c) => c.defId === "rental" && c.owner === "player" && !c.destroyed);
    mine.sort((a, b) => (a.distPlayer ?? 999) - (b.distPlayer ?? 999));
    return { ok: true, exitId: wantExit, exit: it ? { x: Number(it.x), z: Number(it.z) } : null, exitRadius: radius, cars, nearest: mine[0] ?? null };
  }, exitId).catch(() => ({ ok: false, cars: [], nearest: null, exitRadius: null }));
}

/**
 * 在城市撤离菜单已选中「离开」后：真实按住交互键完成读条→观测 loading/navigation→到达 motel（loading 隐藏+pending 清）。
 * 返回 cast/loading/nav/arrival 明细；不修改产品状态。
 */
export async function holdCityExitAndObserve(page, { exitId = "exit_west", testInfo = null, reason = "G6-city-evac", timeoutMs = 12_000, onCastMid = null } = {}) {
  const key = await readInteractKey(page);
  const before = await readCityExitState(page, { exitId });
  let navCount = 0;
  const navUrls = [];
  const onNav = (frame) => {
    try {
      if (frame !== page.mainFrame()) return;
      navCount += 1;
      if (navUrls.length < 6) navUrls.push(String(frame.url() || "").split(/[?#]/, 1)[0]);
    } catch { /* ignore */ }
  };
  page.on("framenavigated", onNav);
  let castStarted = false;
  let castDuration = null;
  let lastT = 0;
  let castCompleted = false;
  let loadingSeen = false;
  let loadingSamples = 0;
  let midFired = false;
  const actionSamples = [];
  let error = null;
  try {
    await act(page, async () => {
      await page.keyboard.down(key).catch(() => undefined);
      try {
        const t0 = Date.now();
        while (Date.now() - t0 < timeoutMs) {
          const s = await readCityExitState(page, { exitId });
          if (!s) { await page.waitForTimeout(100).catch(() => undefined); continue; }
          if (s.loadingVisible) { loadingSeen = true; loadingSamples += 1; }
          if (s.action && s.action.itId === exitId) {
            castStarted = true;
            castDuration = Number(s.action.dur) || castDuration;
            lastT = Math.max(lastT, Number(s.action.t) || 0);
            if (actionSamples.length < 6) actionSamples.push({ t: Number(s.action.t) || 0, dur: Number(s.action.dur) || 0, label: s.action.label ?? "" });
            if (!midFired && lastT >= 0.25 && typeof onCastMid === "function") {
              midFired = true;
              await onCastMid({ t: lastT, dur: castDuration, action: s.action }).catch(() => undefined);
            }
          } else if (castStarted && !s.action) {
            castCompleted = true;
          }
          if (s.locId && s.locId !== (before?.locId ?? "roam")) break;
          if (navCount > 0 && ((s.locId && s.locId !== (before?.locId ?? "roam")) || s.loadingVisible)) break;
          await page.waitForTimeout(80).catch(() => undefined);
        }
      } finally {
        await page.keyboard.up(key).catch(() => undefined);
      }
    }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason });
  } catch (err) {
    error = String(err?.message ?? err).slice(0, 160);
  }
  const arrival = await waitArriveMotel(page, { testInfo, timeoutMs: 120_000, reason: `${reason}-arrive` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), state: null, ms: 0 }));
  page.off("framenavigated", onNav);
  const after = arrival.state ?? (await readCityExitState(page, { exitId }));
  const arrived = Boolean(arrival.ok && after?.locId === "motel" && after?.player && after?.loadingVisible === false);
  return {
    ok: arrived,
    reason: arrived ? null : (error ?? arrival.reason ?? `arrive-failed:loc=${after?.locId ?? "null"}`),
    key, castStarted, castDuration, lastT, castCompleted,
    loadingSeen, loadingSamples, navCount, navUrls, actionSamples,
    transitionObserved: Boolean(navCount > 0 || loadingSeen || castCompleted),
    before: before ? { locId: before.locId, exitRadius: before.exitRadius, distToExit: before.distToExit, identity: before.identity, action: before.action } : null,
    arrival: { ok: arrival.ok, ms: arrival.ms ?? null, reason: arrival.reason ?? null, pendingOk: arrival.pending?.ok ?? null, mapHandoff: arrival.mapHandoff ?? null },
    after: after ? { locId: after.locId, locKind: after.locKind, locName: after.locName, loadingVisible: after.loadingVisible, identity: after.identity, player: after.player, panels: after.panels, stats: after.stats, guideDone: after.guideDone, evacTitleSeen: after.evacTitleSeen, quest: after.quest } : null,
  };
}

/**
 * 在全局地图上真实点击「火烈鸟礁」pin 并点信息卡进入按钮（map.ts:1412-1426,1859-1886；cards.ts:98-100,354-359）；
 * 落全局地图时由 waitArriveMotel 调用；到达 motel 后等待 pending 清。
 */
async function enterMotelViaRealmMap(page, { testInfo = null, reason = "G6-arrive-motel", timeoutMs = 60_000 } = {}) {
  const readMap = () => readRealmMapState(page).catch(() => null);
  const waitMap = await pollUntil(readMap, (s) => Boolean(s?.rootVis && (s?.panelMap || (s?.pins ?? []).length)), {
    timeoutMs: Math.min(15_000, timeoutMs), pollMs: 250, label: `${reason}-map-ready`, log: false,
  });
  let st = waitMap.value ?? (await readMap());
  if (!st?.rootVis) return { ok: false, reason: "realm-map-not-visible", state: null };
  const cardIsMotel = (s) => Boolean(s?.infoCard?.visible && /火烈鸟礁/.test(String(s.infoCard?.title ?? "")));
  if (!cardIsMotel(st)) {
    const pin = (st.pins ?? []).find((p) => p && !p.hidden && p.rect && /火烈鸟礁/.test(String(p.name ?? "")));
    if (!pin) return { ok: false, reason: "motel-pin-not-found", state: st };
    await page.mouse.move(pin.rect.cx, pin.rect.cy).catch(() => undefined);
    await clickRealmPoint(page, pin.rect.cx, pin.rect.cy);
    const cardWait = await pollUntil(readMap, cardIsMotel, { timeoutMs: 6_000, pollMs: 180, label: `${reason}-motel-card`, log: false });
    st = cardWait.value ?? (await readMap());
    if (!cardIsMotel(st)) return { ok: false, reason: "motel-card-not-open", state: st };
  }
  const enterRect = await page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const vis = (e) => Boolean(e && e.getClientRects().length > 0 && !e.hidden);
    const btns = [...(root?.querySelectorAll(".rn-pc-rm-enter") ?? [])];
    const btn = btns.find((b) => vis(b) && !b.disabled && /进入/.test(String(b.textContent || "")));
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), label: String(btn.textContent || "").trim() };
  }).catch(() => null);
  if (!enterRect) return { ok: false, reason: "motel-enter-button-not-ready", state: st };
  await page.mouse.move(enterRect.cx, enterRect.cy).catch(() => undefined);
  await clickRealmPoint(page, enterRect.cx, enterRect.cy);
  const hit = await pollUntil(() => readCityExitState(page), (s) => Boolean(s && s.locId === "motel" && s.player && s.loadingVisible === false), {
    timeoutMs, pollMs: 300, label: `${reason}-map-enter`, log: false,
  });
  if (!hit.ok) return { ok: false, reason: hit.reason ?? "map-enter-timeout", state: hit.last ?? (await readCityExitState(page)), enter: enterRect };
  const pending = await waitPendingClear(page, { testInfo, reason }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) }));
  return { ok: pending?.ok !== false, reason: pending?.ok === false ? "pending-not-clear" : null, state: hit.value ?? hit.last, pending, enter: enterRect };
}

/** 轮询到达火烈鸟礁（motel）：locId=motel、player 存在、loading 隐藏、pending 清；撤离落全局地图时先真实点击火烈鸟礁并进入。 */
export async function waitArriveMotel(page, { timeoutMs = 120_000, pollMs = 300, testInfo = null, reason = "G6-arrive-motel", exitId = "exit_west" } = {}) {
  const t0 = Date.now();
  let mapHandoff = null;
  let hit = await pollUntil(async () => {
    const st = await readCityExitState(page, { exitId });
    if (st && st.locId === "motel" && st.player && st.loadingVisible === false) return { kind: "motel", st };
    const map = st && !st.locId ? await readRealmMapState(page).catch(() => null) : null;
    if (!st || (!st.locId && (st.panels ?? []).includes("map")) || (map?.rootVis && (map?.panelMap || (map?.pins ?? []).length))) return { kind: "map", st };
    return { kind: "wait", st };
  }, (v) => v?.kind === "motel", { timeoutMs: Math.min(timeoutMs, 30_000), pollMs, label: "g6-arrive-motel", log: false });
  if (!hit.ok && hit.last?.kind === "map") {
    const remain = Math.max(15_000, timeoutMs - (Date.now() - t0));
    mapHandoff = await enterMotelViaRealmMap(page, { testInfo, reason: `${reason}-map`, timeoutMs: remain })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), state: null }));
    if (mapHandoff.ok) hit = { ok: true, value: mapHandoff, last: mapHandoff, ms: Date.now() - t0 };
  }
  let pending = null;
  if (hit.ok) pending = await waitPendingClear(page, { testInfo, reason }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 100) }));
  return {
    ok: Boolean(hit.ok && (pending?.ok !== false)),
    ms: Date.now() - t0,
    reason: hit.ok ? (pending?.ok === false ? "pending-not-clear" : null) : (mapHandoff?.reason ?? hit.reason ?? "arrive-timeout"),
    pending, mapHandoff,
    state: hit.value?.st ?? hit.last?.st ?? mapHandoff?.state ?? (await readCityExitState(page, { exitId })),
  };
}

/** 到达 motel 后真实多方向按 W 探查可自由移动（>0.3m 即通过；不写死落点）。 */
export async function probeFreeMove(page, { testInfo = null, reason = "G6-motel-free-move", wantMs = 450 } = {}) {
  const dirs = [0, 90, 180, 270];
  const tries = [];
  for (const deg of dirs) {
    await page.evaluate((d) => {
      const pl = window.__game?.loc?.player;
      const v = window.__view;
      const yaw = Number(pl?.yaw ?? 0) + (d * Math.PI) / 180;
      if (v && "yaw" in v) v.yaw = yaw;
      if (pl) pl.yaw = yaw;
    }, deg).catch(() => undefined);
    await page.waitForTimeout(180).catch(() => undefined);
    let before = null;
    let after = null;
    try {
      await act(page, async () => {
        before = await readCityExitState(page);
        await page.keyboard.down("w").catch(() => undefined);
        try { await page.waitForTimeout(wantMs); } finally { await page.keyboard.up("w").catch(() => undefined); }
        await page.waitForTimeout(140).catch(() => undefined);
        after = await readCityExitState(page);
      }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason: `${reason}-${deg}` });
    } catch (err) {
      tries.push({ deg, ok: false, reason: String(err?.message ?? err).slice(0, 100) });
      continue;
    }
    const moved = before?.player && after?.player ? +Math.hypot(after.player.x - before.player.x, after.player.z - before.player.z).toFixed(2) : 0;
    const row = { deg, moved, from: before?.player ? { x: +before.player.x.toFixed(2), z: +before.player.z.toFixed(2) } : null, to: after?.player ? { x: +after.player.x.toFixed(2), z: +after.player.z.toFixed(2) } : null };
    tries.push(row);
    if (moved > 0.3) return { ok: true, moved, dir: deg, tries, before: before?.player ?? null, after: after?.player ?? null };
  }
  return { ok: false, moved: tries.at(-1)?.moved ?? 0, dir: null, tries, reason: "all-directions-blocked" };
}

/** 读 motel 落点是否在准备区/安全区（motel_safe 或 kind=motel）。 */
export async function readMotelLanding(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene" };
    let zone = null;
    try { zone = typeof l.zoneAt === "function" ? l.zoneAt(pl.x, pl.z, "safe") : null; } catch { zone = null; }
    return {
      ok: true, locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      player: { x: +Number(pl.x).toFixed(2), y: +Number(pl.y).toFixed(2), z: +Number(pl.z).toFixed(2), inCar: Boolean(pl.vehicle) },
      safeZone: zone ? { id: zone.id ?? null, name: zone.name ?? null, kind: zone.kind ?? null } : null,
      evacTitleSeen: /撤离回火烈鸟礁/.test(String(document.body?.innerText || "")),
      guideDone: Array.isArray(g.profile?.sys?.guide?.done) ? g.profile.sys.guide.done.slice(-12) : [],
    };
  }).catch(() => ({ ok: false, reason: "eval-error" }));
}

/** 收尾：若在车内长按 E 下车；关闭残留面板。 */
export async function exitVehicleAndClose(page, { testInfo = null, reason = "G6-cleanup" } = {}) {
  const st = await readCityExitState(page).catch(() => null);
  let exitResult = { ok: true, already: true };
  if (st?.player?.inCar) {
    exitResult = await exitVehicle(page, { holdMs: 1300 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    let cleared = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 6_000) {
      const now = await readCityExitState(page).catch(() => null);
      if (now?.player && !now.player.inCar) { cleared = true; break; }
      await page.waitForTimeout(150).catch(() => undefined);
    }
    exitResult = { ...exitResult, ok: Boolean(exitResult.ok !== false && cleared), inCarAfter: !cleared };
  }
  const panels = await closeResidualPanels(page).catch(() => null);
  return { ok: exitResult.ok !== false, exitResult, panels };
}
