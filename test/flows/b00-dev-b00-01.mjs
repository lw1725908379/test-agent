/**
 * b00-dev-b00-01（ROW-471）专属 flow：红名号序章状态 / 入场说明（intake）/ 突围弹窗（prisonBreak）/ 选州（servers）/ 走位小工具。
 *
 * 只读产品状态与稳定语义锚点：
 * - 序章：`g.profile.sys.guide.flags.kol`、`g.profile.sys.guide.done`、`g.p.stats.{prison_spit,prison_escaped,prison_intake}`、
 *   `pl.action{kind,label,t,dur,itId}`（guide.ts:191-216；prison.ts:246-272,339-357）；
 * - 入场说明：`#ui .panel[data-panel="intake"]` / `[data-rn-component="prison-intake-view"]`（ui/panels/prison.ts:100-190；
 *   ui-components/web/police/prison-intake-view/index.ts:161-171,117-132；dossier.ts:135-138）；
 * - 突围弹窗：`#ui .panel[data-panel="prisonBreak"]` / `[data-rn-component="prison-break-dialog"]`，`[data-role="choose"]` /
 *   `[data-role="closest"]`（ui-components/web/police/prison-break-dialog/index.ts:127-160,214）；
 * - 选州：`#ui .panel[data-panel="servers"]`、`.rn-pc-server-card[data-realm]`、`input[name="escape-realm"]`、`[data-role="escape-confirm"]` /
 *   `[data-role="join"]`（ui-components/web/launch/server-list-view/index.ts:154,251-252；ui/panels/servers.ts:795-830,997-1014）。
 *
 * 走位复用 prologue.interact（interact-walk --reach-only，产品 findWalkPath 优先）；TP 仅兜底（intro 态服务端拒绝 GM TP）。
 */
import { pollUntil } from "./poll.mjs";
import { interact } from "./prologue.mjs";
import { readInteractable, faceTarget } from "./stand.mjs";
import { findStandFor } from "./tp.mjs";
import { legacyMenuEntryUrl, openIsolatedGame, waitMainMenu, clickMainMenuRun, closeIsolated } from "./b02-dev-b02-01.mjs";

export const TATTOOIST_ID = "tattooist";
export const TRAY_ID = "prison_spit";

/** 单机新服入口：backend/factory.ts:14-23 显式 backend=local 选 LocalBackend；main.ts:1148-1149,1462 主菜单出发 → startSoloFromMenu；
 *  ui/panels/servers.ts:111-115 + ui-shared/joinFreshServer.ts:7-19 → servers.joinListed（core/systems/servers.ts:229-232）
 *  → joinListed:134-135 置 stats.prison_intake=1 并 enter(prison,intake)，prison.ts:354-359 打开 intake。 */
function soloIntakeEntryUrl() {
  return legacyMenuEntryUrl().replace("?online&backend=local", "?solo&backend=local");
}

/**
 * 自主构造「首次登船」入场说明前置（ROW-471 RN-1127-0014）：
 * 产品把 stats.prison_intake 置 1 的位置只有新角色首次登船（prison.ts:354-359 打开条件 ===1；
 * servers.ts:134-135 joinListed；host.ts:2102,2295-2297 fresh seat），Admin gm.guide.reset(RESET_PRISON)
 * 只删除该字段（redname-server services/economy/internal/entity/guide_patch.go:50-52）。
 * 因此走产品已有能力：隔离单机新服入口 → 真实点击主菜单「出发」→ joinFreshServer → 入场说明面板。
 * 返回 { ok, page, context, ui, state, reason, close }；ok 时调用方 finally 必须 close() 关隔离 context。
 */
export async function openFreshIntakePage(browser, { timeoutMs = 60_000 } = {}) {
  const opened = await openIsolatedGame(browser, { url: soloIntakeEntryUrl(), timeoutMs: 45_000 });
  if (!opened.ok) return { ok: false, page: null, context: null, ui: null, state: null, reason: `单机首登入口未打开：${opened.reason ?? "unknown"}`, close: async () => undefined };
  const { page, context } = opened;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await closeIsolated(context);
  };
  const fail = async (reason) => { await close(); return { ok: false, page: null, context: null, ui: null, state: null, reason, close: async () => undefined }; };
  try {
    const menu = await waitMainMenu(page, { timeoutMs });
    if (!menu.ok) return fail(`单机主菜单未就绪（面板可见=${menu.state?.panelOpen ? "是" : "否"} 视图可见=${menu.state?.viewVisible ? "是" : "否"}）`);
    const click = await clickMainMenuRun(page);
    if (!click.ok) return fail(`真实点击主菜单「出发」失败（${click.reason ?? "unknown"}）`);
    const wait = await pollUntil(() => readIntakeUi(page), (u) => Boolean(u?.open), { timeoutMs: 12_000, pollMs: 150, label: "ROW-471-fresh-intake-open" });
    const ui = wait.last ?? await readIntakeUi(page);
    const state = await readPrisonState(page);
    if (!ui?.open) return fail(`单机首登入场说明未出现（场景=${state.locId ?? "无"} 首次登船标记=${state.stats?.prison_intake ?? "无"} 面板=${state.panels.join("/") || "无"} 地址=${new URL(page.url()).search || "无"}）`);
    return { ok: true, page, context, ui, state, reason: null, close };
  } catch (err) {
    return fail(`首次登船前置异常：${String(err?.message ?? err).slice(0, 160)}`);
  }
}

/** 真实确认首次接触提示卡：panelHints.defer:116-151 把 pending 面板延后到 onConfirm；
 *  hint-card-view/index.ts:156,167 的 [data-role=acknowledge] → confirmHintCard → onClose 才打开 prisonBreak。 */
export async function acknowledgeHintCard(page) {
  const target = await page.evaluate(() => {
    const visible = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const scope = [...document.querySelectorAll('#ui .panel[data-panel="hintCard"], [data-rn-component="hint-card-view"]')].find(visible) ?? null;
    if (!scope) return null;
    const btn = [...scope.querySelectorAll('[data-role="acknowledge"]')].find(visible) ?? null;
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { label: tx(btn).slice(0, 32), cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
  }).catch(() => null);
  if (!target) return { ok: false, reason: "hint-card-ack-missing", target: null, panels: (await readPrisonState(page)).panels };
  const panelGone = () => pollUntil(async () => (await readPrisonState(page)).panels.includes("hintCard"),
    (open) => open === false, { timeoutMs: 3_000, pollMs: 120, label: "ROW-471-hint-card-closed" });
  await page.mouse.click(target.cx, target.cy).catch(() => undefined);
  let closed = await panelGone();
  if (!closed.ok) {
    await page.evaluate(() => {
      const visible = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const scope = [...document.querySelectorAll('#ui .panel[data-panel="hintCard"], [data-rn-component="hint-card-view"]')].find(visible) ?? null;
      [...(scope?.querySelectorAll('[data-role="acknowledge"]') ?? [])].find(visible)?.click?.();
    }).catch(() => undefined);
    closed = await panelGone();
  }
  return { ok: closed.ok, via: "hint-acknowledge", target, panels: (await readPrisonState(page)).panels };
}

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

/** 读红名号序章权威状态。 */
export async function readPrisonState(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const g = window.__game?.link?.g ?? window.__game ?? null;
      const loc = g?.loc ?? null;
      const pl = loc?.player ?? null;
      const stats = g?.p?.stats ?? g?.profile?.stats ?? {};
      const guide = g?.profile?.sys?.guide ?? g?.sys?.guide ?? {};
      const flags = guide.flags ?? {};
      const done = guide.done ?? [];
      const a = pl?.action ?? null;
      const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
      const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => e.dataset.panel);
      const taskRows = [...document.querySelectorAll('[data-rn-component="task-list"] [data-task-id]')].filter((e) => e.getClientRects().length > 0);
      const primary = taskRows.find((e) => e.dataset.taskId === "guide_next") ?? taskRows[0] ?? null;
      const inters = (loc?.def?.inter ?? []).map((it) => ({
        id: it.id ?? null, kind: it.kind ?? null, label: it.label ?? null,
        x: Number(it.x), z: Number(it.z),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : null,
      }));
      let distTray = null;
      const tray = (loc?.def?.inter ?? []).find((it) => it.id === "prison_spit") ?? null;
      if (pl && tray) distTray = +Math.hypot(pl.x - tray.x, pl.z - tray.z).toFixed(3);
      return {
        hasGame: Boolean(g), hasLoc: Boolean(loc),
        locId: loc?.def?.id ?? null, locName: loc?.def?.name ?? null,
        shipV3: Boolean(loc?.def?.prisonShipV3), shipV2: Boolean(loc?.def?.prisonShipV2),
        kol: Number(flags.kol ?? 0),
        guideDone: Array.isArray(done) ? done.slice() : [],
        stats: {
          prison_spit: Number(stats.prison_spit ?? 0),
          prison_escaped: Number(stats.prison_escaped ?? 0),
          prison_intake: stats.prison_intake === undefined ? null : Number(stats.prison_intake),
          visit_motel: Number(stats.visit_motel ?? 0),
        },
        identity: g?.p?.identity ?? null,
        player: pl ? {
          x: Number(pl.x), y: Number(pl.y), z: Number(pl.z),
          grounded: pl.grounded ?? null, swimming: Boolean(pl.swimming), inCar: Boolean(pl.vehicle),
          yaw: Number.isFinite(Number(pl.yaw)) ? Number(pl.yaw) : null,
        } : null,
        action: a ? {
          label: a.label ?? "", kind: a.kind ?? null,
          t: Number(a.t ?? 0), dur: Number(a.dur ?? 0),
          hold: Boolean(a.hold), itId: a.it?.id ?? null,
        } : null,
        quest: primary ? (tx(primary.querySelector("strong")) || tx(primary)) : "",
        distToTray: distTray,
        interIds: inters,
        loadingVisible, panels,
      };
    });
  } catch {
    return {
      hasGame: false, hasLoc: false, locId: null, locName: null, shipV3: false, shipV2: false, kol: 0, guideDone: [],
      stats: { prison_spit: 0, prison_escaped: 0, prison_intake: null, visit_motel: 0 }, identity: null, player: null,
      action: null, quest: "", distToTray: null, interIds: [], loadingVisible: false, panels: [],
    };
  }
}

/** 读入场说明（intake）面板与内容布局。 */
export async function readIntakeUi(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const visible = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="intake"]')].find(visible) ?? null;
      const root = [...document.querySelectorAll('[data-rn-component="prison-intake-view"], .rn-pc-prison-intake-view')].find(visible) ?? null;
      const viewport = { w: window.innerWidth, h: window.innerHeight };
      if (!panel && !root) return { open: false, panel: false, root: false, viewport };
      const scope = root ?? panel;
      const stageAttr = root?.dataset?.stage ?? panel?.dataset?.stage ?? null;
      const stage = stageAttr === null ? null : Number(stageAttr);
      const shown = [...scope.querySelectorAll(".rn-pc-pi-card.is-shown, .rn-pc-pi-line.is-shown, .rn-pc-pi-file.is-shown")]
        .filter(visible)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return {
            cls: String(e.className || ""), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
            cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
            inside: r.left >= -2 && r.top >= -2 && r.right <= viewport.w + 2 && r.bottom <= viewport.h + 2,
            textLen: tx(e).length,
          };
        });
      const main = shown.find((s) => /rn-pc-pi-file/.test(s.cls)) ?? shown.find((s) => /rn-pc-pi-line/.test(s.cls)) ?? shown.find((s) => /rn-pc-pi-card/.test(s.cls)) ?? null;
      const centered = Boolean(main && main.inside && main.textLen > 0
        && Math.abs(main.cx - viewport.w / 2) <= viewport.w * 0.28
        && Math.abs(main.cy - viewport.h / 2) <= viewport.h * 0.32);
      const rootRect = scope.getBoundingClientRect();
      const buttons = [...scope.querySelectorAll("button")].filter(visible).map((b) => {
        const r = b.getBoundingClientRect();
        return {
          cls: String(b.className || "").slice(0, 80),
          label: tx(b).slice(0, 24),
          hotkey: b.dataset?.hotkey ?? null,
          ariaLabel: b.getAttribute("aria-label") ?? null,
          cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
          w: Math.round(r.width), h: Math.round(r.height),
        };
      });
      const text = tx(scope);
      return {
        open: Boolean(panel || root), panel: Boolean(panel), root: Boolean(root),
        stage, stageAttr, viewport,
        rootRect: { x: Math.round(rootRect.left), y: Math.round(rootRect.top), w: Math.round(rootRect.width), h: Math.round(rootRect.height) },
        shown, main, centered, text: text.slice(0, 220), textLen: text.length,
        buttons, hasDossier: Boolean(scope.querySelector(".rn-pc-pi-file")), hasLine: Boolean(scope.querySelector(".rn-pc-pi-line")),
      };
    });
  } catch {
    return { open: false, panel: false, root: false, stage: null, centered: false, shown: [], buttons: [], text: "", textLen: 0 };
  }
}

/** 真实点击关闭入场说明：优先档案阶段的「关闭」(.rn-pc-pi-close)，否则 ESC 热键按钮（跳过/关闭）。 */
export async function clickIntakeClose(page) {
  const target = await page.evaluate(() => {
    const visible = (e) => {
      if (!e) return false;
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const scope = [...document.querySelectorAll('[data-rn-component="prison-intake-view"], .rn-pc-prison-intake-view, #ui .panel[data-panel="intake"]')]
      .filter(visible)[0] ?? null;
    if (!scope) return null;
    const pickBtn = () => {
      const closes = [...scope.querySelectorAll(".rn-pc-pi-close")].filter(visible);
      if (closes.length) return { el: closes[0], kind: "close" };
      const escBtns = [...scope.querySelectorAll('[data-hotkey="esc"]')].filter(visible);
      if (escBtns.length) return { el: escBtns[0], kind: "esc-hotkey" };
      const any = [...scope.querySelectorAll("button")].filter(visible).at(-1);
      return any ? { el: any, kind: "last-button" } : null;
    };
    const picked = pickBtn();
    if (!picked) return null;
    const r = picked.el.getBoundingClientRect();
    return {
      kind: picked.kind,
      label: tx(picked.el).slice(0, 24),
      ariaLabel: picked.el.getAttribute("aria-label") ?? null,
      cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
    };
  }).catch(() => null);
  if (!target) return { ok: false, reason: "no-close-button" };
  await page.mouse.click(target.cx, target.cy).catch(() => undefined);
  await page.waitForTimeout(150);
  let after = await readIntakeUi(page);
  if (after.open) {
    // 真实点击未关闭时补一次 DOM click（同一产品按钮回调）
    await page.evaluate(() => {
      const visible = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const scope = [...document.querySelectorAll('[data-rn-component="prison-intake-view"], .rn-pc-prison-intake-view, #ui .panel[data-panel="intake"]')]
        .filter(visible)[0] ?? null;
      if (!scope) return;
      const closes = [...scope.querySelectorAll(".rn-pc-pi-close")].filter(visible);
      const escBtns = [...scope.querySelectorAll('[data-hotkey="esc"]')].filter(visible);
      const any = [...scope.querySelectorAll("button")].filter(visible).at(-1);
      const btn = closes[0] ?? escBtns[0] ?? any ?? null;
      btn?.click?.();
    }).catch(() => undefined);
    await page.waitForTimeout(300);
    after = await readIntakeUi(page);
  }
  return { ok: !after.open, target, closed: !after.open, after };
}

/** 读交互点产品菜单（loc.menuOf）。 */
export async function readPrisonMenu(page, pointId) {
  try {
    return await page.evaluate((id) => {
      const loc = window.__game?.link?.g?.loc ?? window.__game?.loc ?? null;
      const pl = loc?.player ?? null;
      const it = loc?.getInter?.(id) ?? null;
      if (!loc || !pl || !it) return null;
      let menu = null;
      try { menu = loc.menuOf(pl, it); } catch { menu = null; }
      if (!menu) return null;
      return {
        title: menu.title ?? "",
        options: (menu.options ?? []).map((o) => ({
          id: o.id ?? null, text: o.text ?? "", blocked: o.blocked ?? null,
          hold: Boolean(o.hold), seconds: o.seconds ?? 0,
        })),
        dist: +Math.hypot(pl.x - it.x, pl.z - it.z).toFixed(2),
      };
    }, pointId);
  } catch {
    return null;
  }
}

/** 走位到交互点（interact-walk --reach-only；失败才产品 TP 兜底，intro 态 TP 会被服务端拒绝）。 */
export async function reachPoint(page, pointId, { route = "", args = [] } = {}) {
  let walk = null;
  try {
    walk = interact(pointId, [...args, "--reach-only", ...(route ? [`--route=${route}`] : [])]);
  } catch {
    walk = { ok: false, reason: "walk-error" };
  }
  const reachable = Boolean(walk && (walk.inReach === null || walk.prompt));
  if (reachable) return { ok: true, via: "walk", reach: walk };
  const target = await readInteractable(page, pointId);
  if (!target) return { ok: false, via: "none", reach: walk, reason: "no-target" };
  const tp = await findStandFor(page, target, { dists: [1.2, 1.6, 2.2], requireMenu: false, settleMs: 250 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!tp?.ok) return { ok: false, via: "walk-failed", reach: walk, tp, reason: tp?.reason ?? "tp-failed" };
  await faceTarget(page, target, { tolerance: 0.08 }).catch(() => null);
  return { ok: true, via: "tp", reach: walk, tp };
}

/** 读突围确认弹窗（prisonBreak）结构。 */
export async function readPrisonBreakUi(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const visible = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="prisonBreak"]')].find(visible) ?? null;
      const root = [...document.querySelectorAll('[data-rn-component="prison-break-dialog"]')].find(visible) ?? null;
      const scope = panel ?? root;
      if (!scope) return { open: false, panel: false, root: false };
      const btnInfo = (sel) => {
        const el = [...scope.querySelectorAll(sel)].find(visible) ?? null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          label: tx(el).slice(0, 32),
          disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true" || el.classList.contains("is-disabled")),
          cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2),
        };
      };
      const choose = btnInfo('[data-role="choose"]');
      const closest = btnInfo('[data-role="closest"]');
      const text = tx(scope);
      const rect = scope.getBoundingClientRect();
      return {
        open: true, panel: Boolean(panel), root: Boolean(root),
        choose, closest,
        text: text.slice(0, 240), textLen: text.length,
        rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
      };
    });
  } catch {
    return { open: false, panel: false, root: false, choose: null, closest: null, text: "" };
  }
}

/** 真实点击突围弹窗「从可选项中挑选」。 */
export async function clickPrisonBreakChoose(page) {
  const info = await readPrisonBreakUi(page);
  if (!info.open || !info.choose) return { ok: false, reason: "choose-missing", ui: info };
  if (info.choose.disabled) return { ok: false, reason: "choose-disabled", ui: info };
  await page.mouse.click(info.choose.cx, info.choose.cy).catch(() => undefined);
  await page.waitForTimeout(200);
  return { ok: true, label: info.choose.label, ui: info };
}

/** 读选州面板（servers）与卡片结构。 */
export async function readServersUi(page) {
  try {
    return await page.evaluate(() => {
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const visible = (e) => {
        if (!e) return false;
        const r = e.getBoundingClientRect();
        const cs = getComputedStyle(e);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="servers"]')].find(visible) ?? null;
      const confirmPanel = [...document.querySelectorAll('#ui .panel[data-panel="confirmDialog"]')].find(visible) ?? null;
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).map((e) => e.dataset.panel);
      if (!panel) return { open: false, cards: [], panels, confirmPanel: Boolean(confirmPanel) };
      const confirmEl = panel.querySelector('[data-role="escape-confirm"]');
      const confirmVisible = visible(confirmEl);
      const cards = [...panel.querySelectorAll(".rn-pc-server-card[data-realm]")].map((card) => {
        const id = card.dataset.realm ?? null;
        const radioInput = card.querySelector('input[type="radio"]');
        const radioWrap = card.querySelector(".rn-pc-server-radio");
        const joinBtn = card.querySelector('.rn-pc-server-action[data-role="join"]');
        const rect = card.getBoundingClientRect();
        return {
          id, name: tx(card.querySelector(".rn-pc-server-card-name")),
          badge: tx(card.querySelector(".rn-pc-server-badge")),
          text: tx(card).slice(0, 120),
          selected: card.classList.contains("is-selected"),
          current: card.classList.contains("is-current"),
          fresh: card.classList.contains("is-fresh"),
          visible: visible(card),
          radioVisible: visible(radioWrap) || visible(radioInput),
          radioChecked: Boolean(radioInput?.checked),
          radioDisabled: Boolean(radioInput?.disabled || radioWrap?.dataset?.disabled === "true"),
          joinVisible: visible(joinBtn),
          joinDisabled: Boolean(joinBtn && (joinBtn.disabled || joinBtn.getAttribute("aria-disabled") === "true")),
          joinLabel: joinBtn ? tx(joinBtn).slice(0, 24) : "",
          cx: Math.round(rect.left + rect.width / 2), cy: Math.round(rect.top + rect.height / 2),
        };
      }).filter((c) => c.visible);
      return {
        open: true, panels, confirmPanel: Boolean(confirmPanel),
        chooseOnShip: confirmVisible || cards.some((c) => c.radioVisible),
        escapeConfirm: confirmVisible ? {
          label: tx(confirmEl).slice(0, 24),
          disabled: Boolean(confirmEl.disabled || confirmEl.getAttribute("aria-disabled") === "true"),
        } : null,
        cards,
      };
    });
  } catch {
    return { open: false, cards: [], panels: [], confirmPanel: false, chooseOnShip: false, escapeConfirm: null };
  }
}

/**
 * 在 servers 面板选择目标州服并确认突围/加入：
 * - chooseOnShip（船上首次越狱）：点选目标卡片单选 → 轮询「确认突围」可用 → 真实点击确认；
 * - 否则：点目标卡片 / 首张可用卡的加入按钮（文案通常「突围此州服/突围至此」）→ 如弹 confirmDialog 则点确认。
 */
export async function pickEscapeRealm(page, realmId) {
  const st0 = await readServersUi(page);
  if (!st0.open) return { ok: false, reason: "servers-panel-missing", state: st0 };
  const cards = st0.cards ?? [];
  if (!cards.length) return { ok: false, reason: "no-server-cards", state: st0 };
  if (st0.chooseOnShip) {
    const pref = cards.find((c) => c.id === realmId && !c.radioDisabled)
      ?? cards.find((c) => !c.radioDisabled && (c.current || c.fresh))
      ?? cards.find((c) => !c.radioDisabled)
      ?? null;
    if (!pref) return { ok: false, reason: "no-selectable-realm-card", state: st0, realmId };
    const radio = page.locator(`#ui .panel[data-panel="servers"] .rn-pc-server-card[data-realm="${pref.id}"] input[type="radio"]`).first();
    let clickedRadio = false;
    if (await radio.count().catch(() => 0)) {
      clickedRadio = await radio.click({ force: true, timeout: 3_000 }).then(() => true, () => false);
    }
    if (!clickedRadio) {
      await page.evaluate((rid) => {
        const card = document.querySelector(`#ui .panel[data-panel="servers"] .rn-pc-server-card[data-realm="${rid}"]`);
        const input = card?.querySelector('input[type="radio"]');
        if (input) {
          input.click();
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }, pref.id).catch(() => undefined);
    }
    const selRes = await pollUntil(() => readServersUi(page),
      (s) => Boolean(s?.open && (s.cards ?? []).some((c) => c.id === pref.id && (c.radioChecked || c.selected))
        && s.escapeConfirm && !s.escapeConfirm.disabled),
      { timeoutMs: 5_000, pollMs: 150, label: "ROW-471-realm-select" });
    const stSel = selRes.last ?? await readServersUi(page);
    if (!selRes.ok) return { ok: false, reason: "escape-confirm-not-ready", realm: pref.id, state: stSel, selected: clickedRadio };
    const confirm = page.locator('#ui .panel[data-panel="servers"] [data-role="escape-confirm"]').first();
    let clickedConfirm = false;
    if (await confirm.count().catch(() => 0)) {
      clickedConfirm = await confirm.click({ timeout: 4_000 }).then(() => true, () => false);
    }
    if (!clickedConfirm) {
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('#ui .panel[data-panel="servers"] [data-role="escape-confirm"]')]
          .find((b) => b.getClientRects().length > 0);
        btn?.click?.();
      }).catch(() => undefined);
    }
    return { ok: true, via: "select-confirm", realm: pref.id, card: pref, state: stSel, clickedRadio, clickedConfirm };
  }
  const pref = cards.find((c) => c.id === realmId && c.joinVisible && !c.joinDisabled)
    ?? cards.find((c) => c.joinVisible && !c.joinDisabled && (c.current || c.fresh))
    ?? cards.find((c) => c.joinVisible && !c.joinDisabled)
    ?? null;
  if (!pref) return { ok: false, reason: "no-enabled-join-card", state: st0, realmId };
  const joinBtn = page.locator(`#ui .panel[data-panel="servers"] .rn-pc-server-card[data-realm="${pref.id}"] [data-role="join"]`).first();
  let clickedJoin = false;
  if (await joinBtn.count().catch(() => 0)) {
    clickedJoin = await joinBtn.click({ timeout: 4_000 }).then(() => true, () => false);
  }
  if (!clickedJoin) {
    await page.evaluate((rid) => {
      const card = document.querySelector(`#ui .panel[data-panel="servers"] .rn-pc-server-card[data-realm="${rid}"]`);
      card?.querySelector('[data-role="join"]')?.click?.();
    }, pref.id).catch(() => undefined);
  }
  await page.waitForTimeout(300);
  // 换州确认框（单机 escapeTo 非当前州会弹 confirmDialog）
  const dlg = await pollUntil(() => readServersUi(page), (s) => Boolean(s?.confirmPanel), { timeoutMs: 1_500, pollMs: 150, label: "ROW-471-confirm-dialog" });
  let clickedConfirm = false;
  if (dlg.ok) {
    clickedConfirm = await page.evaluate(() => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="confirmDialog"]')].find((e) => e.getClientRects().length > 0);
      if (!panel) return false;
      const tx = (n) => (n?.innerText || n?.textContent || "").trim();
      const btns = [...panel.querySelectorAll("button")].filter((b) => b.getClientRects().length > 0);
      const btn = btns.find((b) => /继续|确认|突围/.test(tx(b))) ?? btns.at(-1) ?? null;
      btn?.click?.();
      return Boolean(btn);
    }).catch(() => false);
  }
  return { ok: true, via: "join", realm: pref.id, card: pref, clickedJoin, confirmDialog: dlg.ok, clickedConfirm };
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
export async function waitForLocId(page, wantLocId, { timeoutMs = 90_000, pollMs = 500 } = {}) {
  const res = await pollUntil(() => readPrisonState(page),
    (s) => Boolean(s && s.hasLoc && s.locId === wantLocId),
    { timeoutMs, pollMs, label: `wait-loc-${wantLocId}` });
  return { ok: res.ok, state: res.last ?? null, reason: res.reason ?? null, ms: res.ms };
}

/** 关闭残留面板（Esc 优先；产品面板 API 兜底）并松开按键。 */
export async function closeResidualPanels(page) {
  for (let i = 0; i < 5; i += 1) {
    const panels = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel)).catch(() => []);
    if (!panels.length) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(250);
    const still = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel)).catch(() => []);
    if (!still.length) break;
    await page.evaluate(() => {
      try {
        const ids = [...document.querySelectorAll("#ui .panel[data-panel]")]
          .filter((e) => e.getClientRects().length > 0)
          .map((e) => e.dataset.panel);
        for (const id of ids) window.__panels?.close?.(id);
      } catch { /* ignore */ }
    }).catch(() => undefined);
    await page.waitForTimeout(200);
  }
  for (const k of ["e", "w", "a", "s", "d"]) await page.keyboard.up(k).catch(() => undefined);
  return await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")]
    .filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.panel)).catch(() => []);
}
