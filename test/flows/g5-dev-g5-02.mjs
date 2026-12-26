/**
 * g5-dev-g5-02：ROW-312（已有档续档首页与出发入口 / 续档点出发回到上次地点 / 无存档时直接建角页）专属能力 flow（DEV-G5-02 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 已有档续档首页：realm 模式裸入口（无 resume/realm-scene）且已建角 → `net/realmClient.ts:2080-2090`
 *     `panels.open("onlineOnboard",{contestLobby:true,region,heat,enter})` → `ui/panels/servers.ts:771-774` `mountHomeShell(...)` →
 *     `ui-components/web/launch/main-menu-view/index.ts:109-118,238-250,314-320`（`main-menu-view`、`button.rn-pc-main-menu-big[data-nav]`、
 *     `.rn-pc-main-menu-run-btn`「出发」、`.rn-pc-main-menu-run-label` 去向）；`ui/panels/servers.ts:400-426 buildMainMenuPatch`
 *     （navItems：authority 红名热度 / skins 外观定制 / mall 商城 / codex 玩法指南 / settings 设置 / quit）。
 *   - 点击出发续档：`realmClient.ts:1990-1999 readRoute()` → `:2135-2180`（route.next/route.scene → `realm-scene`/`location`，无 seat 则开 map）
 *     → `:2243-2255 enterRealmScene`；场景 locId 与玩家坐标由 `window.__game.loc` 提供（`flow` 只读）。
 *   - 无存档：realm 未登录 → `realmClient.ts:1638-1660` `onlineOnboard{realmSignIn}` 登录表单（`[data-rn-component="realm-sign-in-form"]`）；
 *     新号会话（name 空/alias_locked=false）→ `creating=true`（`:350-358,1972-1986`）→ `onlineOnboard{realmIdentity:true}` 建角页
 *     （`[data-rn-component="profile-onboard-view"]`，无 home shell）；legacy non-realm → 主菜单 → 点出发 → 建角页。
 *   - 火烈鸟礁 = motel（`core/systems/travel.ts:194 REEF_CAY_NAME`）。
 *
 * 约束：不写死坐标；0076/0077 由 spec 在同一标签页整页重载以保留 sessionStorage 会话；0078 用隔离 context；只读 window.__game/DOM。
 */
import { pollUntil } from "./poll.mjs";
import { gameEntryUrl } from "./b02-dev-b02-01.mjs";
import { readEntryScreen, waitEntryScreen } from "./g5-dev-g5-01.mjs";

/** 裸游戏入口（无 resume/realm-scene，`/game/?realm-online=1&desktop=1&pcUi=pc`；\n * desktop=1 关闭 online-viewport iframe 包裹、pcUi=pc 渲染 PC 续档首页/建角页 DOM，见 player.ts:13,19-21 与 ui-shared/pcUiScheme.ts:6,81-83）。 */
export function gameEntryUrlBare() {
  const u = new URL(gameEntryUrl());
  u.searchParams.set("desktop", "1");
  u.searchParams.set("pcUi", "pc");
  return u.href;
}

/** 读续档首页/入口屏幕（readEntryScreen + 续档首页派生字段）。 */
export async function readResumeHomeState(page) {
  const base = await readEntryScreen(page);
  const navLabels = base?.mainMenu?.navLabels ?? [];
  const navIds = (base?.mainMenu?.navItems ?? []).map((n) => n.id);
  // readEntryScreen 的 panels 是可见 [data-panel] id 数组（flows/g5-dev-g5-01.mjs:86,166）；这里直接对数组做 includes，不能用 Boolean 包裹。
  const panels = Array.isArray(base?.panels) ? base.panels : [];
  const resumeHome = {
    homeVisible: Boolean(base?.mainMenu?.visible),
    homeInOnboardPanel: panels.includes("onlineOnboard"),
    homeInMainMenuPanel: panels.includes("mainMenu"),
    navItems: base?.mainMenu?.navItems ?? [],
    navLabels,
    navIds,
    hasAuthority: navIds.includes("authority") || navLabels.some((l) => /红名热度/.test(l)),
    hasCodex: navIds.includes("codex") || navLabels.some((l) => /玩法指南|图鉴/.test(l)),
    runBtn: base?.mainMenu?.runBtn ?? { present: false, visible: false, text: "" },
    runDestination: base?.mainMenu?.runDestination ?? "",
    lifetimeText: base?.mainMenu?.lifetimeText ?? "",
    onboardingOrSignIn: base?.screenKind === "onboard" || base?.screenKind === "sign-in",
  };
  return { ...base, resumeHome };
}

/** 读场景位置与产品运行态（locId/名称/玩家坐标/加载/面板/profile 摘要；不读 token）。 */
export function readGameLocation(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    return {
      hasGame: Boolean(g),
      remote: Boolean(g?.remote),
      locId: loc?.def?.id ?? null,
      locName: loc?.def?.name ?? null,
      locKind: loc?.def?.kind ?? null,
      loadingVisible,
      panels,
      playerReady: Boolean(pl && Number.isFinite(Number(pl.x)) && Number.isFinite(Number(pl.z))),
      player: pl ? {
        x: Number.isFinite(Number(pl.x)) ? Math.round(Number(pl.x) * 10) / 10 : null,
        z: Number.isFinite(Number(pl.z)) ? Math.round(Number(pl.z) * 10) / 10 : null,
        y: Number.isFinite(Number(pl.y)) ? Math.round(Number(pl.y) * 10) / 10 : null,
        identity: g?.p?.identity ?? null,
        alive: pl.alive === true,
      } : null,
      profileName: g?.profile?.name ?? null,
      realmProfile: g?.realm?.realm ?? null,
      openidPresent: Boolean(g?.realm?.openid || g?.openid),
      href: String(location.href || ""),
      fatalText: fatalEl ? String(fatalEl.innerText || fatalEl.textContent || "").replace(/\s+/g, " ").trim().slice(0, 140) : "",
    };
  }).catch((e) => ({ hasGame: false, locId: null, locName: null, loadingVisible: false, panels: [], playerReady: false, player: null, error: String(e?.message ?? e).slice(0, 140) }));
}

/** 轮询场景就绪（locId 匹配 + 加载页隐藏 + 玩家坐标就绪）。 */
export async function waitGameLocation(page, locId, { timeoutMs = 90_000 } = {}) {
  const hit = await pollUntil(() => readGameLocation(page), (s) => Boolean(s?.locId === locId && s?.loadingVisible === false && s?.playerReady === true), { timeoutMs, pollMs: 400, label: `game-loc-${locId}`, log: false });
  const state = hit.value ?? hit.last ?? await readGameLocation(page);
  return { ok: Boolean(hit.ok), state, ms: hit.ms, reason: hit.ok ? null : `loc-not-ready:${locId}(loc=${state?.locId ?? "无"} loading=${state?.loadingVisible ?? "无"} ready=${state?.playerReady ?? false})` };
}

/** 二维距离（米，保留 1 位小数）。 */
export function distance2d(a, b) {
  if (!a || !b || !Number.isFinite(Number(a.x)) || !Number.isFinite(Number(b.x))) return null;
  return Math.round(Math.hypot(Number(a.x) - Number(b.x), Number(a.z) - Number(b.z)) * 10) / 10;
}

/** 整页导航到裸入口并等续档/入口屏幕（同标签页保留 sessionStorage 会话）。 */
export async function gotoBareEntryAndRead(page, url = gameEntryUrlBare(), { timeoutMs = 60_000 } = {}) {
  let navErr = null;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((e) => { navErr = String(e?.message ?? e).slice(0, 160); });
  if (navErr) return { ok: false, reason: `goto-failed:${navErr}`, url, state: await readResumeHomeState(page) };
  const wait = await waitEntryScreen(page, { timeoutMs, accept: (s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind)), label: "bare-entry" });
  const state = await readResumeHomeState(page);
  return { ok: wait.ok === true || Boolean(state?.screenKind && !["loading", "unknown", "error"].includes(state.screenKind)), reason: wait.ok ? null : (wait.reason ?? "screen-timeout"), url, state, finalHref: state?.href ?? null };
}

export default {
  gameEntryUrlBare,
  readResumeHomeState,
  readGameLocation,
  waitGameLocation,
  distance2d,
  gotoBareEntryAndRead,
};
