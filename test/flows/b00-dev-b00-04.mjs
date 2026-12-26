/**
 * b00-dev-b00-04（ROW-474）专属 flow：motel 跨海港口大桥出口（exit_w）步行读条状态与 Esc 取消/到达读取。
 *
 * 只读产品状态与稳定语义锚点：
 * - 出口交互：`loc.def.inter` 中 `kind==="exit"` 的 `exit_w`（motelV2.ts:139-142；drops.ts:840-875）；
 * - 读条：`EXIT_CONFIG.castSec=1.5`（drops.ts:609-611）、`hold:true`、`canMove:true`；`location.ts:5253-5285`；
 * - Esc 取消：`render/input.ts:942-949`（无面板按 Esc 打开 escMenu）→ `panels.onToggle` 调 `input.release()`（`:321-325`）
 *   → `release()` 记录 heldInteraction 并 `ctl.release`（`:565-600`）→ `actionInterrupt.ts:103` hold 动作命中 ReleaseKey 取消；
 * - 到达：`done` 调 `travel.go roam`（drops.ts:869-873）→ 城市 `enterCity(g,"civilian")`（miami.ts:24-27）。
 *
 * 输入只走真实键鼠；等待全部 pollUntil；不写死站位坐标；按键 up 在调用方 finally 保证。
 */
import { pollUntil } from "./poll.mjs";
import { readWorldMenuState, selectWorldActionByState } from "./multi-option.mjs";
import { selectWorldAction } from "../../tools/recorder/lumine2/case-point-lib.mjs";

export const EXIT_ID = "exit_w";
export const EXIT_OPTION = "roam";
export const CAST_SEC_FALLBACK = 1.5;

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

/** 读出口读条/角色/场景权威状态。 */
export async function readExitState(page, { exitId = EXIT_ID } = {}) {
  try {
    return await page.evaluate((wantExit) => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game?.link?.g ?? window.__game ?? null;
      const loc = g?.loc ?? null;
      const pl = loc?.player ?? null;
      const it = loc?.getInter?.(wantExit) ?? (loc?.def?.inter ?? []).find((x) => x && x.kind === "exit") ?? null;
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
      return {
        hasGame: Boolean(g), hasLoc: Boolean(loc),
        locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
        player: pl ? {
          x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
          yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null,
          grounded: pl.grounded ?? null, swimming: Boolean(pl.swimming), inCar: Boolean(pl.vehicle),
        } : null,
        identity: g?.p?.identity ?? null,
        stats: { visit_city: g?.p?.stats?.visit_city ?? 0 },
        guideDone: g?.profile?.sys?.guide?.done ?? [],
        quest: tx(taskEl),
        exitInter: it ? {
          id: it.id ?? null, label: it.label ?? null,
          x: Number(it.x), z: Number(it.z),
          yOffset: Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null,
        } : null,
        exitRadius: radius,
        distToExit: pl && it ? +Math.hypot(pl.x - it.x, pl.z - it.z).toFixed(3) : null,
        borderDist, borderExits: loc?.def?.borderExits ?? null,
        action: a ? {
          label: a.label ?? "", kind: a.kind ?? null,
          t: Number(a.t ?? 0), dur: Number(a.dur ?? 0),
          hold: Boolean(a.hold), canMove: a.canMove !== false,
          itId: a.it?.id ?? null,
        } : null,
        viewYaw: Number.isFinite(Number(window.__view?.yaw)) ? Number(window.__view.yaw) : null,
        loadingVisible, panels,
      };
    }, exitId);
  } catch {
    return {
      hasGame: false, hasLoc: false, locId: null, locKind: null, locName: null, player: null, identity: null,
      stats: { visit_city: 0 }, guideDone: [], quest: "", exitInter: null, exitRadius: null, distToExit: null,
      borderDist: null, borderExits: null, action: null, viewYaw: null, loadingVisible: false, panels: [],
    };
  }
}

/** 轮询读条启动（action.itId=exitId 且 t>0）。 */
export async function waitCastStarted(page, { exitId = EXIT_ID, timeoutMs = 4_000 } = {}) {
  const res = await pollUntil(() => readExitState(page, { exitId }),
    (s) => Boolean(s?.hasLoc && s.action && s.action.itId === exitId && s.action.t > 0),
    { timeoutMs, pollMs: 40, label: "exit-cast-start" });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 读 Esc/系统面板状态（#ui .panel[data-panel] 可见栈）。 */
export async function readEscMenuState(page) {
  try {
    return await page.evaluate(() => {
      const visible = (e) => Boolean(e && e.getClientRects().length > 0);
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).map((e) => e.dataset.panel);
      const escPanels = panels.filter((id) => id === "escMenu" || id === "mainMenu");
      return {
        open: escPanels.length > 0,
        panelId: escPanels[0] ?? null,
        panels,
        hasEscDom: [...document.querySelectorAll(".esc-menu, [data-panel=\"escMenu\"]")].some(visible),
      };
    });
  } catch {
    return { open: false, panelId: null, panels: [], hasEscDom: false };
  }
}

/** 关闭 escMenu/主菜单面板（真实 Esc 优先 → 产品面板 API 兜底 → 轮询确认）。 */
export async function closeEscMenu(page) {
  if (!(await readEscMenuState(page)).open) return { ok: true, via: "already" };
  await page.keyboard.press("Escape").catch(() => undefined);
  const res = await pollUntil(() => readEscMenuState(page), (s) => Boolean(s && !s.open), { timeoutMs: 2_500, pollMs: 120, label: "esc-menu-close" });
  if (res.ok) return { ok: true, via: "esc" };
  await page.evaluate(() => {
    try {
      for (const id of ["escMenu", "mainMenu"]) window.__panels?.close?.(id);
    } catch { /* ignore */ }
  }).catch(() => undefined);
  const res2 = await pollUntil(() => readEscMenuState(page), (s) => Boolean(s && !s.open), { timeoutMs: 2_000, pollMs: 120, label: "esc-menu-close-api" });
  return { ok: res2.ok, via: res2.ok ? "panel-api" : "failed" };
}

/** 关闭所有残留 #ui 面板并松开常见按键（收尾兜底）。 */
export async function closeResidualPanels(page) {
  for (let i = 0; i < 4; i += 1) {
    const st = await readEscMenuState(page);
    if (!st.panels.length) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(220);
    if (!(await readEscMenuState(page)).panels.length) break;
    await page.evaluate(() => {
      try {
        const ids = [...document.querySelectorAll("#ui .panel[data-panel]")]
          .filter((e) => e.getClientRects().length > 0)
          .map((e) => e.dataset.panel);
        for (const id of ids) window.__panels?.close?.(id);
      } catch { /* ignore */ }
    }).catch(() => undefined);
    await page.waitForTimeout(180);
  }
  for (const k of ["e", "w", "a", "s", "d", "ArrowRight", "ArrowLeft"]) {
    await page.keyboard.up(k).catch(() => undefined);
  }
  return await readEscMenuState(page);
}

/** 轮询世界菜单出现指定出口选项（on-foot: inter:exit_w 的 roam，targetId 缺省或等于 exitId）。 */
export async function waitExitMenuOption(page, { exitId = EXIT_ID, optionId = EXIT_OPTION, timeoutMs = 10_000 } = {}) {
  const res = await pollUntil(() => readWorldMenuState(page),
    (s) => Boolean(s && s.open && (s.options ?? []).some((o) => o.id === optionId && !o.blocked
      && (o.targetId === undefined || o.targetId === null || o.targetId === exitId))),
    { timeoutMs, pollMs: 150, label: `exit-menu-${optionId}` });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 用真实滚轮把世界菜单切到 optionId；返回最终选中态。 */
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

/** 用产品 grid 动态扫描 exit_w 附近可站立、未越边界线、能触发菜单的点位（不写死坐标）。 */
export async function findExitStand(page, { exitId = EXIT_ID } = {}) {
  return page.evaluate((wantExit) => {
    const out = { ok: false, reason: null, pick: null, radius: null, inset: null, side: null, trace: [] };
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
    let best = null;
    for (const d of [2, 2.5, 3, 4, 5, 6, 8]) {
      for (const lat of [0, -2, 2, -4, 4]) {
        const x = Number(it.x) + inx * d + px * lat;
        const z = Number(it.z) + inz * d + pz * lat;
        if (!inMap(x, z) || !playable(x, z)) continue;
        const y = heightAt(x, z);
        if (y === null || waterAt(y)) continue;
        if (refY !== null && Math.abs(y - refY) > 2.8) continue;
        if (blocked(x, z, 0.35, y)) continue;
        const dist = Math.hypot(x - Number(it.x), z - Number(it.z));
        if (dist > radius - 0.5 || dist < 0.6) continue;
        const bd = borderDist(x, z);
        if (!(bd > 0.8)) continue;
        const rec = { x: +x.toFixed(2), y: +y.toFixed(2), z: +z.toFixed(2), dist: +dist.toFixed(2), lat, borderDist: +bd.toFixed(2) };
        if (out.trace.length < 16) out.trace.push(rec);
        const score = Math.abs(dist - 2.5) + Math.abs(lat) * 0.05;
        if (!best || score < best.score) best = { ...rec, score };
      }
    }
    if (best) {
      out.ok = true;
      out.pick = { x: best.x, y: best.y, z: best.z, dist: best.dist, borderDist: best.borderDist, radius: out.radius, inset, side };
    } else {
      out.reason = "no-valid-stand";
    }
    return out;
  }, exitId).catch((e) => ({ ok: false, reason: `eval-err:${String(e?.message ?? e).slice(0, 100)}`, pick: null, trace: [] }));
}

/** 读 loading 可见性（容错）。 */
export async function readLoadingVisible(page) {
  try {
    return await page.evaluate(() => {
      const el = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
      if (!el) return { present: false, visible: false, hidden: true };
      const cs = getComputedStyle(el);
      return { present: true, visible: el.hidden !== true && cs.display !== "none" && cs.visibility !== "hidden", hidden: el.hidden === true };
    });
  } catch {
    return null;
  }
}

/** 轮询场景切换（导航期 evaluate 异常吞掉继续）。 */
export async function waitForLocId(page, wantLocId, { timeoutMs = 120_000, pollMs = 500 } = {}) {
  const res = await pollUntil(() => readExitState(page),
    (s) => Boolean(s && s.hasLoc && s.locId === wantLocId),
    { timeoutMs, pollMs, label: `wait-loc-${wantLocId}` });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}
