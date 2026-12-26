/**
 * b00-dev-b00-03（ROW-473）专属 flow：motel 跨海港口大桥出口（exit_w）与车辆读条/上车辅助。
 *
 * 只读产品状态与稳定语义锚点：
 * - 出口交互：`loc.def.inter` 中 `kind==="exit"` 的 `exit_w`（motelV2.ts:139-142；drops.ts:840-875）；
 * - 出口读条：`EXIT_CONFIG.castSec=1.5`（drops.ts:609-611）、`hold:true`、`canMove:true`；`location.ts:5253-5285`
 *   保持/越界取消/完成；`actionInterrupt.ts:103` hold 动作松键/取消；
 * - 车辆菜单：`trunk.ts:291-328`（door `enter` / seat `exit`）；`worldMenu` 在驾驶位追加 exit 选项并带 targetId（menu.ts:110-120）；
 * - 载具：`tools.ts:386-400` GM 刷车（owner=player），`vehicles.ts:320` rental；`bodyActions.ts:47-48` 上车动作 1.0s；
 * - 出口半径：`SERVICE_REACH.exitFootM/exitVehicleM`（levelBlueprints.ts:468-476,520-521，默认 22m）。
 *
 * 输入只走真实键鼠（经 guard.act 的 precheck 后 down，up 在 finally 保证）；等待全部 pollUntil；不写死站位坐标。
 */
import { pollUntil } from "./poll.mjs";
import { readWorldMenuState, selectWorldActionByState } from "./multi-option.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";

export const EXIT_ID = "exit_w";
export const EXIT_OPTION = "roam";
export const CAST_SEC_FALLBACK = 1.5;
export const RENTAL_ID = "rental";

/** 读交互键（默认 e；支持 robrun.keymap.v1 改键）。 */
export async function readInteractKey(page) {
  return page.evaluate(() => {
    try {
      const o = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {};
      const code = o.interact;
      if (typeof code === "string" && /^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    } catch { /* ignore */ }
    return "e";
  }).catch(() => "e");
}

/** 读 motel 出口读条/车辆/角色权威状态。 */
export async function readEscapeState(page, { exitId = EXIT_ID } = {}) {
  try {
    return await page.evaluate((wantExit) => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game?.link?.g ?? window.__game ?? null;
      const loc = g?.loc ?? null;
      const pl = loc?.player ?? null;
      const it = loc?.getInter?.(wantExit) ?? null;
      const exList = (loc?.def?.inter ?? []).filter((x) => x && x.kind === "exit");
      const exitInter = exList.find((x) => x.id === wantExit) ?? exList[0] ?? null;
      const exitInfo = exitInter ? {
        id: exitInter.id ?? null, label: exitInter.label ?? null,
        x: Number(exitInter.x), y: Number.isFinite(Number(exitInter.y)) ? Number(exitInter.y) : null,
        z: Number(exitInter.z),
        yOffset: Number.isFinite(Number(exitInter.yOffset)) ? Number(exitInter.yOffset) : null,
        radius: Number.isFinite(Number(exitInter.radius)) ? Number(exitInter.radius) : null,
      } : null;
      let radius = null;
      if (it) {
        try {
          if (typeof loc.defaultInteractRadius === "function") {
            const r = loc.defaultInteractRadius(it);
            if (Number.isFinite(r) && r > 0) radius = r;
          }
        } catch { /* ignore */ }
        if (radius === null && Number.isFinite(Number(it.radius))) radius = Number(it.radius);
      }
      const a = pl?.action ?? null;
      const v = pl?.vehicle ?? null;
      const borderExits = loc?.def?.borderExits ?? null;
      let borderDist = null;
      try {
        if (pl && typeof loc.borderDistance === "function") {
          const d = loc.borderDistance(pl);
          borderDist = Number.isFinite(d) ? d : null;
        }
      } catch { /* ignore */ }
      const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
      const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => e.dataset.panel);
      const taskEl = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id]')]
        .find((e) => e.getClientRects().length > 0) ?? null;
      let distToExit = null;
      if (pl && it) distToExit = +Math.hypot(pl.x - it.x, pl.z - it.z).toFixed(3);
      return {
        hasGame: Boolean(g), hasLoc: Boolean(loc),
        locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
        player: pl ? {
          x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
          yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null,
          grounded: pl.grounded ?? null, swimming: Boolean(pl.swimming),
          inCar: Boolean(v), dpr: null,
          vehicle: v ? {
            id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null,
            x: Number(v.x), y: Number(v.roadY ?? 0) + Number(v.alt ?? 0), z: Number(v.z),
            yaw: Number.isFinite(Number(v.yaw)) ? Number(v.yaw) : null,
            hp: v.hp ?? null, destroyed: Boolean(v.destroyed),
            driverIsPlayer: v.driver === pl,
          } : null,
        } : null,
        identity: g?.p?.identity ?? null,
        stats: {
          visit_city: g?.p?.stats?.visit_city ?? 0,
          vehicle_entered: g?.p?.stats?.vehicle_entered ?? 0,
        },
        guideDone: g?.profile?.sys?.guide?.done ?? [],
        quest: tx(taskEl),
        exitId: exitInfo?.id ?? wantExit,
        exitInter: exitInfo,
        exitKindIds: exList.map((x) => ({ id: x.id ?? null, label: x.label ?? null, x: Number(x.x), z: Number(x.z) })),
        exitRadius: radius,
        distToExit, borderDist, borderExits,
        action: a ? {
          label: a.label ?? "", kind: a.kind ?? null,
          t: Number(a.t ?? 0), dur: Number(a.dur ?? 0),
          hold: Boolean(a.hold), canMove: a.canMove !== false,
          itId: a.it?.id ?? null, veh: a.veh ?? null,
        } : null,
        viewYaw: Number.isFinite(Number(window.__view?.yaw)) ? Number(window.__view.yaw) : null,
        loadingVisible, panels,
        loadingRootHidden: loadEl ? loadEl.hidden === true : null,
      };
    }, exitId);
  } catch {
    return {
      hasGame: false, hasLoc: false, locId: null, locKind: null, locName: null, player: null,
      identity: null, stats: { visit_city: 0, vehicle_entered: 0 }, guideDone: [], quest: "",
      exitId, exitInter: null, exitKindIds: [], exitRadius: null, distToExit: null, borderDist: null, borderExits: null,
      action: null, viewYaw: null, loadingVisible: false, panels: [], loadingRootHidden: null,
    };
  }
}

/** 轮询读条动作启动：itId=exitId 且 t>0。 */
export async function waitCastStarted(page, { exitId = EXIT_ID, timeoutMs = 4_000 } = {}) {
  const res = await pollUntil(() => readEscapeState(page, { exitId }),
    (s) => Boolean(s?.action && s.action.itId === exitId && s.action.t > 0),
    { timeoutMs, pollMs: 40, label: "exit-cast-start" });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 轮询读条动作消失。 */
export async function waitCastCleared(page, { exitId = EXIT_ID, timeoutMs = 3_000 } = {}) {
  const res = await pollUntil(() => readEscapeState(page, { exitId }),
    (s) => Boolean(s && s.action === null),
    { timeoutMs, pollMs: 50, label: "exit-cast-clear" });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 轮询世界菜单出现指定出口选项（on-foot: inter:exit_w 的 roam；in-car: 载具菜单附加 targetId=exit_w 的 roam）。 */
export async function waitExitMenuOption(page, { exitId = EXIT_ID, optionId = EXIT_OPTION, timeoutMs = 10_000 } = {}) {
  const res = await pollUntil(() => readWorldMenuState(page),
    (s) => Boolean(s && s.open && (s.options ?? []).some((o) => o.id === optionId && !o.blocked
      && (o.targetId === undefined || o.targetId === null || o.targetId === exitId))),
    { timeoutMs, pollMs: 150, label: `exit-menu-${optionId}` });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 用真实滚轮把世界菜单切到 optionId（产品 `__loop.input.option` 为准）；返回最终选中态。 */
export async function selectExitOption(page, { exitId = EXIT_ID, optionId = EXIT_OPTION } = {}) {
  let st = await readWorldMenuState(page);
  if (st?.selectedId !== optionId) {
    const ok1 = await selectWorldActionByState(page, optionId, 12).catch(() => false);
    st = await readWorldMenuState(page);
    if (!ok1 || st?.selectedId !== optionId) {
      await selectWorldAction(page, optionId, 10).catch(() => false);
      st = await readWorldMenuState(page);
    }
  }
  const opt = (st?.options ?? []).find((o) => o.id === optionId) ?? null;
  const targetOk = Boolean(opt && (opt.targetId === undefined || opt.targetId === null || opt.targetId === exitId));
  return {
    ok: Boolean(st?.open && st.selectedId === optionId && opt && !opt.blocked && targetOk),
    selectedId: st?.selectedId ?? null, menuId: st?.id ?? null, option: opt ?? null, state: st,
  };
}

/** 读按键绑定：localStorage `robrun.keymap.v1` 覆盖（如 KeyW→w）；否则回退。 */
export async function readBoundKey(page, actionId, fallbackChar = "w") {
  return page.evaluate(({ id, fb }) => {
    try {
      const o = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {};
      const code = o[id];
      if (typeof code === "string" && /^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
      if (typeof code === "string" && code === "Space") return " ";
    } catch { /* ignore */ }
    return fb;
  }, { id: actionId, fb: fallbackChar }).catch(() => fallbackChar);
}

/** 读 loading 可见性（只读 DOM，导航期 evaluate 失败返回 null）。 */
export async function readLoadingVisible(page) {
  try {
    return await page.evaluate(() => {
      const el = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
      if (!el) return { present: false, visible: false, hidden: true };
      const cs = getComputedStyle(el);
      return {
        present: true,
        visible: el.hidden !== true && cs.display !== "none" && cs.visibility !== "hidden",
        hidden: el.hidden === true,
      };
    });
  } catch {
    return null;
  }
}

/** 轮询场景切换（导航期 evaluate 异常吞掉继续）；命中返回 locId 与最后一次容错状态。 */
export async function waitForLocId(page, wantLocId, { timeoutMs = 120_000, pollMs = 500 } = {}) {
  const res = await pollUntil(() => readEscapeState(page),
    (s) => Boolean(s && s.hasLoc && s.locId === wantLocId),
    { timeoutMs, pollMs, label: `wait-loc-${wantLocId}` });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/**
 * 用产品 loc.grid / loc.def 动态扫描 exit_w 附近可站立点（不写死坐标）。
 * mode=normal：离交互点约 2–8m、未越边界线、能触发菜单；mode=boundary：靠近交互半径内侧（约 0.25–1.2m），
 * 且身后（inland +1.6m）可走，用于“剩余约 0.1s 走出范围”。
 */
export async function findExitStand(page, { exitId = EXIT_ID, mode = "normal" } = {}) {
  return page.evaluate(({ wantExit, wantMode }) => {
    const out = { ok: false, mode: wantMode, reason: null, pick: null, radius: null, inset: null, side: null, trace: [] };
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc;
    const pl = loc?.player;
    const it = loc?.getInter?.(wantExit) ?? (loc?.def?.inter ?? []).find((x) => x && x.kind === "exit") ?? null;
    if (!loc) { out.reason = "no-scene"; return out; }
    if (!pl) { out.reason = "no-player"; return out; }
    if (!it) { out.reason = "no-exit-inter"; return out; }
    const grid = loc.grid;
    let radius = 22;
    try {
      if (typeof loc.defaultInteractRadius === "function") {
        const r = loc.defaultInteractRadius(it);
        if (Number.isFinite(r) && r > 0) radius = r;
      }
    } catch { /* ignore */ }
    out.radius = +Number(radius).toFixed(2);
    const def = loc.def ?? {};
    const w = Number(def.w) || 0;
    const h = Number(def.h) || 0;
    const be = (def.borderExits ?? []).find((e) => e.exitId === wantExit) ?? null;
    const side = be?.side ?? "n";
    const inset = Number.isFinite(Number(be?.inset)) ? Number(be.inset) : Number(it.z);
    out.side = side;
    out.inset = inset;
    let inx = 0;
    let inz = 1;
    if (side === "s") { inx = 0; inz = -1; }
    else if (side === "e") { inx = -1; inz = 0; }
    else if (side === "w") { inx = 1; inz = 0; }
    const px = -inz;
    const pz = inx;
    const waterY = Number.isFinite(Number(def.waterY)) ? Number(def.waterY) : null;
    const refY = Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null;
    const heightAt = (x, z) => {
      let v = null;
      try {
        if (typeof grid?.surfaceSupportAt === "function") v = grid.surfaceSupportAt(x, z, refY ?? (Number.isFinite(Number(pl.y)) ? Number(pl.y) : 0), 2, true);
      } catch { v = null; }
      if (!Number.isFinite(v)) { try { v = grid?.groundAt?.(x, z); } catch { v = null; } }
      return Number.isFinite(v) ? Number(v) : null;
    };
    const blocked = (x, z, r, y) => {
      try { return typeof grid?.circleBlocked === "function" ? Boolean(grid.circleBlocked(x, z, r, y)) : false; } catch { return true; }
    };
    const waterAt = (y) => waterY !== null && y !== null && y <= waterY + 0.12;
    const inMap = (x, z) => x > 0.5 && z > 0.5 && x < w - 0.5 && z < h - 0.5;
    const playable = (x, z) => typeof def.playableAt !== "function" || def.playableAt(x, z) !== false;
    const borderDist = (x, z) => {
      if (side === "n") return z - inset;
      if (side === "s") return h - inset - z;
      if (side === "e") return w - inset - x;
      return x - inset;
    };
    const distOf = (x, z) => Math.hypot(x - Number(it.x), z - Number(it.z));
    const ds = wantMode === "boundary"
      ? [0.25, 0.45, 0.7, 0.95, 1.2, 1.6].map((m) => radius - m).filter((d) => d > 0.5)
      : [2, 2.5, 3, 4, 5, 6, 8, 10].filter((d) => d < radius - 1.2);
    const lats = wantMode === "boundary" ? [0, -1, 1, -2, 2, -3, 3, -4, 4] : [0, -2, 2, -4, 4, -6, 6];
    let best = null;
    for (const d of ds) {
      for (const lat of lats) {
        const x = Number(it.x) + inx * d + px * lat;
        const z = Number(it.z) + inz * d + pz * lat;
        if (!inMap(x, z) || !playable(x, z)) continue;
        const y = heightAt(x, z);
        if (y === null || waterAt(y)) continue;
        if (refY !== null && Math.abs(y - refY) > 2.8) continue;
        if (blocked(x, z, 0.35, y)) continue;
        const dist = distOf(x, z);
        if (dist > radius - 0.08 || dist < 0.6) continue;
        const bd = borderDist(x, z);
        if (!(bd > 0.6)) continue;
        let behindClear = true;
        if (wantMode === "boundary") {
          const bx = x + inx * 1.6;
          const bz = z + inz * 1.6;
          const by = heightAt(bx, bz);
          behindClear = inMap(bx, bz) && playable(bx, bz) && by !== null && !waterAt(by)
            && Math.abs(by - y) <= 1.3 && !blocked(bx, bz, 0.35, by) && borderDist(bx, bz) > bd;
        }
        const rec = { x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), dist: +dist.toFixed(2), lat, borderDist: +bd.toFixed(2), behindClear };
        if (out.trace.length < 24) out.trace.push(rec);
        if (!behindClear) continue;
        const score = wantMode === "boundary" ? dist : Math.abs(dist - 2.2) + Math.abs(lat) * 0.05;
        const better = !best || (wantMode === "boundary" ? score > best.score : score < best.score);
        if (better) best = { ...rec, score };
      }
    }
    if (best) {
      out.ok = true;
      out.pick = {
        x: best.x, y: best.y, z: best.z, dist: best.dist, borderDist: best.borderDist,
        radius: out.radius, mode: wantMode, inset, side,
      };
    } else {
      out.reason = "no-valid-stand";
    }
    return out;
  }, { wantExit: exitId, wantMode: mode }).catch((e) => ({ ok: false, mode, reason: `eval-err:${String(e?.message ?? e).slice(0, 100)}`, pick: null, trace: [] }));
}

/**
 * 为 0035 动态扫描 exit_w 附近可同时容纳「玩家站位 + GM 车（yaw=0 朝南，车中心=玩家右侧 2.6m）」的河点。
 * 车体按产品同口径三圆 r=1.1 预检（tools.ts:386-400）。
 */
export async function findCarSpawnStandNearExit(page, { exitId = EXIT_ID } = {}) {
  return page.evaluate((wantExit) => {
    const out = { ok: false, reason: null, pick: null, radius: null, trace: [] };
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc;
    const pl = loc?.player;
    const it = loc?.getInter?.(wantExit) ?? (loc?.def?.inter ?? []).find((x) => x && x.kind === "exit") ?? null;
    if (!loc) { out.reason = "no-scene"; return out; }
    if (!pl) { out.reason = "no-player"; return out; }
    if (!it) { out.reason = "no-exit-inter"; return out; }
    const grid = loc.grid;
    let radius = 22;
    try {
      if (typeof loc.defaultInteractRadius === "function") {
        const r = loc.defaultInteractRadius(it);
        if (Number.isFinite(r) && r > 0) radius = r;
      }
    } catch { /* ignore */ }
    out.radius = +Number(radius).toFixed(2);
    const def = loc.def ?? {};
    const w = Number(def.w) || 0;
    const h = Number(def.h) || 0;
    const waterY = Number.isFinite(Number(def.waterY)) ? Number(def.waterY) : null;
    const refY = Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null;
    const heightAt = (x, z) => {
      let v = null;
      try {
        if (typeof grid?.surfaceSupportAt === "function") v = grid.surfaceSupportAt(x, z, refY ?? (Number.isFinite(Number(pl.y)) ? Number(pl.y) : 0), 2, true);
      } catch { v = null; }
      if (!Number.isFinite(v)) { try { v = grid?.groundAt?.(x, z); } catch { v = null; } }
      return Number.isFinite(v) ? Number(v) : null;
    };
    const blocked = (x, z, r, y) => {
      try { return typeof grid?.circleBlocked === "function" ? Boolean(grid.circleBlocked(x, z, r, y)) : false; } catch { return true; }
    };
    const waterAt = (y) => waterY !== null && y !== null && y <= waterY + 0.12;
    const inMap = (x, z) => x > 1 && z > 1 && x < w - 1 && z < h - 1;
    const playable = (x, z) => typeof def.playableAt !== "function" || def.playableAt(x, z) !== false;
    const distOf = (x, z) => Math.hypot(x - Number(it.x), z - Number(it.z));
    // 车头 yaw=0 → 前进方向 +z（朝桥内侧），GM 刷车在玩家右侧 +2.6m（x+2.6）
    for (const dz of [4, 5, 6, 7, 8, 10, 12]) {
      for (const pxOff of [0, -2, 2, -4, 4]) {
        const playerX = Number(it.x) - 2.6 + pxOff;
        const playerZ = Number(it.z) + dz;
        const carX = playerX + 2.6;
        const carZ = playerZ;
        if (!inMap(playerX, playerZ) || !inMap(carX, carZ) || !playable(playerX, playerZ) || !playable(carX, carZ)) continue;
        const py = heightAt(playerX, playerZ);
        const cy = heightAt(carX, carZ);
        if (py === null || cy === null || waterAt(py) || waterAt(cy)) continue;
        if (Math.abs(py - cy) > 0.8) continue;
        if (refY !== null && Math.abs(py - refY) > 3.2) continue;
        if (blocked(playerX, playerZ, 0.35, py)) continue;
        const carClear = [-1.3, 0, 1.3].every((off) => !blocked(carX, carZ + off, 1.1, cy));
        const carDist = distOf(carX, carZ);
        if (!carClear || carDist > radius - 3 || carDist < 2.5) continue;
        const borderOk = playerZ > Number(it.z) + 2 && carZ > Number(it.z) + 2;
        if (!borderOk) continue;
        const rec = {
          player: { x: +playerX.toFixed(2), y: +py.toFixed(2), z: +playerZ.toFixed(2), yaw: 0 },
          car: { x: +carX.toFixed(2), y: +cy.toFixed(2), z: +carZ.toFixed(2), yaw: 0 },
          dz, pxOff, carDist: +carDist.toFixed(2),
        };
        if (out.trace.length < 16) out.trace.push(rec);
        out.ok = true;
        out.pick = { ...rec, radius: out.radius };
        return out;
      }
    }
    out.reason = "no-car-stand-near-exit";
    return out;
  }, exitId).catch((e) => ({ ok: false, reason: `eval-err:${String(e?.message ?? e).slice(0, 100)}`, pick: null, trace: [] }));
}

/** 读 Esc 面板/关闭结果（供 ROW-474 风格复用；本 flow 也导出便于 03 的残留清理）。 */
export async function readEscMenuState(page) {
  try {
    return await page.evaluate(() => {
      const visible = (e) => Boolean(e && e.getClientRects().length > 0);
      const panel = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).find((e) => ["escMenu", "mainMenu"].includes(e.dataset.panel)) ?? null;
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).map((e) => e.dataset.panel);
      return { open: Boolean(panel), panelId: panel?.dataset?.panel ?? null, panels };
    });
  } catch {
    return { open: false, panelId: null, panels: [] };
  }
}

/** 关闭残留面板（ESC 优先；不行用产品面板 API 兜底）。 */
export async function closeResidualPanels(page, { testInfo = null } = {}) {
  const closed = [];
  for (let i = 0; i < 4; i += 1) {
    const st = await readEscMenuState(page);
    if (!st.panels.length) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(250);
    const now = await readEscMenuState(page);
    if (!now.panels.length) { closed.push("esc"); break; }
    await page.evaluate(() => {
      try {
        const ids = [...document.querySelectorAll("#ui .panel[data-panel]")]
          .filter((e) => e.getClientRects().length > 0)
          .map((e) => e.dataset.panel);
        for (const id of ids) window.__panels?.close?.(id);
      } catch { /* ignore */ }
    }).catch(() => undefined);
    closed.push("panel-api");
    await page.waitForTimeout(200);
  }
  await page.keyboard.up("e").catch(() => undefined);
  await page.keyboard.up("s").catch(() => undefined);
  await page.keyboard.up("w").catch(() => undefined);
  await page.keyboard.up("ArrowRight").catch(() => undefined);
  const last = await readEscMenuState(page);
  return { closed, remaining: last.panels, testInfo: Boolean(testInfo) };
}
