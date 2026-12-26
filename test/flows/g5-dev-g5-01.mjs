/**
 * g5-dev-g5-01：ROW-311（/online/ 入口进入联机建角 / 建角页恢复码入口 / ?online 与 /online/ 等价）专属能力 flow（DEV-G5-01 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec + D:\codes\redname-site，只读）：
 *   - 站点路由：`redname-site/site/edge.mjs:70-71,270-274`（正式站 K3D 启用时 `/online`、`/online/`、`/online/index.html` → 302 `/game/<search>`）；
 *     `redname-site/site/server.mjs:1388-1392`（`/game`、`/game/` → 302 `/online/ + search`）、`:1410-1415`（`/` 恒返回门户 homePage 不因 `?online` 进游戏）；
 *     2026-12-18 实测 rn-test.zaohua.top（太湖网关/TAPISIX）未部署站点 /`/online/` 路由（HTTP 404），仅承载 `/game/`；联机入口需带 `desktop=1&pcUi=pc`
 *     （否则 player.ts:13,19-21 把非 solo online 页包进 iframe，顶层无 #ui/canvas/__game）；发布构建默认 backend=realm，`/game/?online` 与 `/game/` 均显示 realm 登录框（sign-in）。
 *     `redname-site/site/home-page.mjs:723`（门户 CTA → `/online/`）。
 *   - 游戏入口：`game/src/main.ts:264`（`query.has("online") || /^\/online(\/|$)/.test(pathname)` → onlineLobby）；`backend/factory.ts:14-23`（环境/参数 → local|remote）。
 *   - realm 未登录：`net/realmClient.ts:1638-1660` → `onlineOnboard{realmSignIn}`（`ui-components/web/launch/realm-sign-in-form/index.ts:143-190,287`，
 *     `[data-rn-component="realm-sign-in-form"]`、headline「全城红名」、账号/密码输入 + 登录按钮）；
 *   - realm 新号建角：`net/realmClient.ts:350-358,1972-1986` → `runRealmAliasCreation` → `panels.open("onlineOnboard",{realmIdentity:true,defaultName:""})`
 *     → `ui/panels/servers.ts:665-745`（`recoveryLinkText` realmIdentity→null；`regionOptions:[]`；`recoveryVisible:!realmIdentity&&…`）
 *     → `profile-onboard-view`（`input.rn-pc-profile-onboard-input[aria-label="角色名"]`、`.rn-pc-profile-onboard-field-label`、`.rn-pc-profile-onboard-run`）；
 *   - legacy non-realm online：`main.ts:1148-1149,1206-1220` → 主菜单（`main-menu-view`）→ 点出发 → `onlineOnboard` 非 realmIdentity → `servers.ts:689-742` 显示恢复码链接与大区选项。
 *   - 会话存储：`net/realmSession.ts:12` sessionStorage `redname.realm.session`。
 *
 * 隔离与凭据：全部在 incognito context；一次性 dev 账号经同源 `POST /api/realm/login`（b02-dev-b02-01）创建，token 仅内存注入，不打印不落盘。
 */
import { loadEnv } from "../env.mjs";
import { pollUntil } from "./poll.mjs";
import { openIsolatedGame, closeIsolated, createDisposableDevAccount, injectRealmSession, readProfileViaApi } from "./b02-dev-b02-01.mjs";

const ORIGIN_FALLBACK = "https://rn-test.zaohua.top";

function envBase() {
  try {
    const env = loadEnv();
    const u = new URL(env.RN_BASE_URL);
    if (!u.pathname.endsWith("/")) u.pathname += "/";
    return u;
  } catch {
    return new URL(`${ORIGIN_FALLBACK}/game/`);
  }
}

/** 站点根 /online/ 入口（正式站 redname-site/site/edge.mjs:70-71,270-274 302 → /game/；rn-test 网关未部署该路由时实测 404）。 */
export function onlinePathUrl() {
  const origin = envBase().origin || ORIGIN_FALLBACK;
  return `${origin}/online/`;
}

/** 游戏页 query online 形态（基址 + ?online；带 desktop=1 关闭 online-viewport iframe 包裹、pcUi=pc 渲染 PC 入口 DOM）。 */
export function baseQueryOnlineUrl() {
  const u = envBase();
  u.search = "?online&desktop=1&pcUi=pc";
  u.hash = "";
  return u.href;
}

/** 路径形态的游戏入口（rn-test 网关实际承载的 /game/ 路径；发布构建 VITE_REDNAME_BACKEND=realm 下与 ?online 同落联机入口屏幕）。 */
export function gamePathEntryUrl() {
  const u = envBase();
  u.search = "?desktop=1&pcUi=pc";
  u.hash = "";
  return u.href;
}

/** legacy 联机入口（?online&backend=local&desktop=1&pcUi=pc）：产品仍支持的主菜单→建角页路径（factory.ts:14-23；servers.ts:689-742）。 */
export function legacyOnlineEntryUrl() {
  const u = envBase();
  u.search = "?online&backend=local&desktop=1&pcUi=pc";
  u.hash = "";
  return u.href;
}

/** 站点根 /?online（仅作补充记录：当前站点源码 `/` 恒返回门户）。 */
export function siteRootOnlineUrl() {
  const origin = envBase().origin || ORIGIN_FALLBACK;
  return `${origin}/?online`;
}

/** 读隔离页入口屏幕分类与 DOM 摘要（main-menu / onboard / sign-in / portal / loading / fatal / unknown / in-game）。 */
export function readEntryScreen(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game ?? null;
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const mainView = [...document.querySelectorAll('[data-rn-component="main-menu-view"]')].find(vis) ?? null;
    const mainNav = mainView ? [...mainView.querySelectorAll(".rn-pc-main-menu-big[data-nav]")].map((b) => ({
      id: b.dataset.nav || "", label: tx(b), disabled: b.disabled === true, visible: vis(b),
    })) : [];
    const mainRunBtn = mainView ? mainView.querySelector(".rn-pc-main-menu-run-btn") : null;
    const onboardPanel = [...document.querySelectorAll('#ui .panel[data-panel="onlineOnboard"]')].find(vis) ?? null;
    const onboardView = [...document.querySelectorAll('[data-rn-component="profile-onboard-view"]')].find(vis) ?? null;
    const scope = onboardView || onboardPanel || null;
    const inputs = scope ? [...scope.querySelectorAll("input.rn-pc-profile-onboard-input")].filter(vis) : [];
    let callsign = null;
    for (const el of inputs) {
      const aria = String(el.getAttribute("aria-label") || "");
      if (/角色/.test(aria)) { callsign = el; break; }
      if (!callsign) callsign = el;
    }
    const labels = scope ? [...scope.querySelectorAll(".rn-pc-profile-onboard-field-label")].filter(vis).map((e) => tx(e)) : [];
    const groups = scope ? [...scope.querySelectorAll('[role="group"]')].filter(vis).map((grp) => ({
      label: String(grp.getAttribute("aria-label") || ""),
      visible: vis(grp),
      choices: [...grp.querySelectorAll("[data-choice]")].filter(vis).map((b) => ({ id: b.dataset.choice || "", text: tx(b).slice(0, 30) })),
    })) : [];
    const regionGroup = groups.find((x) => /大区/.test(x.label)) ?? null;
    const sexGroup = groups.find((x) => /性别/.test(x.label)) ?? null;
    const linkEl = scope ? scope.querySelector(".rn-pc-profile-onboard-link") : null;
    const recoveryEl = scope ? scope.querySelector('[data-section="recovery"]') : null;
    const obRun = scope ? scope.querySelector(".rn-pc-profile-onboard-run") : null;
    const signIn = [...document.querySelectorAll('[data-rn-component="realm-sign-in-form"]')].find(vis) ?? null;
    const signInInputs = signIn ? [...signIn.querySelectorAll("input")].filter(vis) : [];
    const signInSubmit = signIn ? signIn.querySelector(".rn-pc-realm-sign-in-submit") : null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    const hasUi = Boolean(document.querySelector("#ui"));
    const hasCanvas = Boolean(document.querySelector("canvas"));
    const locId = g && g.loc && g.loc.def ? (g.loc.def.id || null) : null;
    const onboard = {
      panelOpen: Boolean(onboardPanel), viewVisible: Boolean(onboardView),
      callsignPresent: Boolean(callsign), callsignVisible: Boolean(callsign && vis(callsign)),
      callsignAriaLabel: callsign ? String(callsign.getAttribute("aria-label") || "") : "",
      labels,
      regionGroupPresent: Boolean(regionGroup), regionChoices: regionGroup ? regionGroup.choices.map((c) => c.id) : [],
      regionLabel: regionGroup ? regionGroup.label : "",
      sexGroupPresent: Boolean(sexGroup),
      secondaryLink: linkEl ? { present: true, hidden: linkEl.hidden === true, visible: vis(linkEl), text: tx(linkEl) } : { present: false, hidden: null, visible: false, text: "" },
      recovery: recoveryEl ? { present: true, hidden: recoveryEl.hidden === true, visible: vis(recoveryEl) } : { present: false, hidden: null, visible: false },
      runBtn: obRun ? { present: true, visible: vis(obRun), text: tx(obRun).slice(0, 40), disabled: obRun.disabled === true } : { present: false, visible: false, text: "", disabled: null },
      errorText: scope ? tx(scope.querySelector(".rn-pc-profile-onboard-err[role=alert]")).slice(0, 120) : "",
    };
    const signInInfo = {
      visible: Boolean(signIn),
      headline: tx(signIn?.querySelector(".rn-pc-realm-sign-in-headline")),
      lead: tx(signIn?.querySelector(".rn-pc-realm-sign-in-lead")),
      inputCount: signInInputs.length,
      submit: signInSubmit ? { visible: vis(signInSubmit), text: tx(signInSubmit).slice(0, 30) } : { visible: false, text: "" },
    };
    const mainMenu = {
      visible: Boolean(mainView),
      navItems: mainNav,
      navLabels: mainNav.map((n) => n.label),
      runBtn: mainRunBtn ? { present: true, visible: vis(mainRunBtn), text: tx(mainRunBtn).slice(0, 30), disabled: mainRunBtn.disabled === true } : { present: false, visible: false, text: "", disabled: null },
      runDestination: tx(mainView?.querySelector(".rn-pc-main-menu-run-label")),
      lifetimeText: tx(mainView?.querySelector(".rn-pc-main-menu-lifetime-text")),
    };
    let screenKind = "unknown";
    if (fatalEl) screenKind = "fatal";
    else if (signIn) screenKind = "sign-in";
    else if (onboardView) screenKind = "onboard";
    else if (mainView) screenKind = "main-menu";
    else if (loadingVisible) screenKind = "loading";
    else if (g && locId) screenKind = "in-game";
    else if (!g && !hasUi && !hasCanvas) screenKind = "portal";
    return {
      href: String(location.href || ""),
      pathname: String(location.pathname || ""),
      search: String(location.search || ""),
      title: String(document.title || ""),
      hasGame: Boolean(g),
      hasUi,
      hasCanvas,
      panels,
      locId,
      loadingVisible,
      fatalText: fatalEl ? tx(fatalEl).slice(0, 140) : "",
      screenKind,
      mainMenu,
      onboard,
      signIn: signInInfo,
      bodyText: tx(document.body).slice(0, 220),
    };
  }).catch((e) => ({ screenKind: "error", error: String(e?.message ?? e).slice(0, 140), panels: [], mainMenu: { visible: false, navItems: [], navLabels: [] }, onboard: { panelOpen: false, viewVisible: false, callsignVisible: false, labels: [], secondaryLink: { visible: false, text: "" }, recovery: { visible: false }, runBtn: { visible: false, text: "" } }, signIn: { visible: false } }));
}

/** 轮询入口屏幕到期望类别（支持自定义谓词）。 */
export async function waitEntryScreen(page, { timeoutMs = 60_000, accept = null, label = "entry-screen" } = {}) {
  const ok = typeof accept === "function"
    ? accept
    : (s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind));
  const hit = await pollUntil(() => readEntryScreen(page), ok, { timeoutMs, pollMs: 300, label, log: false });
  const state = hit.value ?? hit.last ?? await readEntryScreen(page);
  return { ok: Boolean(hit.ok), state, ms: hit.ms, reason: hit.ok ? null : `entry-screen-timeout:${state?.screenKind ?? "unknown"}` };
}

/** 探测 URL 的 HTTP 重定向链（隔离 context.request，maxRedirects:0；返回 status/location）。 */
export async function probeRedirect(context, url) {
  try {
    const resp = await context.request.get(url, { maxRedirects: 0, failOnStatusCode: false, timeout: 15_000 });
    return { ok: true, url, status: resp.status(), location: resp.headers()["location"] ?? null, error: null };
  } catch (e) {
    return { ok: false, url, status: null, location: null, error: String(e?.message ?? e).slice(0, 160) };
  }
}

/** 一次性 dev 账号（未建角档案）：登录 + 读 profile 摘要（不返回 token）。 */
export async function openOnboardWithDisposableAccount(page, url, { timeoutMs = 45_000 } = {}) {
  const acct = await createDisposableDevAccount(page);
  if (!acct.ok) return { ok: false, stage: "account", reason: acct.reason ?? "login-failed" };
  const injected = await injectRealmSession(page, acct);
  if (!injected.ok) return { ok: false, stage: "inject", reason: injected.reason ?? "inject-failed", tagPrefix: acct.tagPrefix };
  const prof = await readProfileViaApi(page, acct.token);
  const profile = { ok: prof.ok, name: prof.name, realm: prof.realm, epoch: prof.epoch, aliasLocked: prof.aliasLocked, prisonCleared: prof.prisonCleared, code: prof.code ?? null, message: prof.message ?? null };
  const uncreated = prof.ok && String(prof.name ?? "") === "" && prof.aliasLocked !== true && !prof.realm && !(prof.epoch > 0) && prof.prisonCleared !== true;
  if (!uncreated) return { ok: false, stage: "profile", reason: `uncreated-profile-check-failed(name=${prof.name || "无"} realm=${prof.realm || "无"} locked=${prof.aliasLocked ? "是" : "否"})`, profile, tagPrefix: acct.tagPrefix };
  let navErr = null;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs }).catch((e) => { navErr = String(e?.message ?? e).slice(0, 140); });
  if (navErr) return { ok: false, stage: "navigate", reason: `reload-failed:${navErr}`, profile, tagPrefix: acct.tagPrefix };
  const wait = await waitEntryScreen(page, { timeoutMs: 45_000, accept: (s) => Boolean(s && ["onboard", "sign-in", "main-menu", "fatal"].includes(s.screenKind)), label: "disposable-onboard" });
  return { ok: wait.state?.screenKind === "onboard", stage: wait.state?.screenKind === "onboard" ? "done" : "screen", reason: wait.state?.screenKind === "onboard" ? null : `unexpected-screen:${wait.state?.screenKind ?? "unknown"}`, state: wait.state, profile, tagPrefix: acct.tagPrefix };
}

/** 两个入口屏幕签名对比（等价性判定）。 */
export function compareScreens(a, b) {
  const diffs = [];
  if (!a || !b) return { same: false, diffs: ["screen-missing"] };
  if (a.screenKind !== b.screenKind) diffs.push(`screenKind:${a.screenKind}≠${b.screenKind}`);
  const pa = [...(a.panels ?? [])].sort().join(",");
  const pb = [...(b.panels ?? [])].sort().join(",");
  if (pa !== pb) diffs.push(`panels:${pa || "无"}≠${pb || "无"}`);
  if (a.screenKind === "main-menu") {
    const na = (a.mainMenu?.navLabels ?? []).join(",");
    const nb = (b.mainMenu?.navLabels ?? []).join(",");
    if (na !== nb) diffs.push(`nav:${na}≠${nb}`);
  }
  if (a.screenKind === "onboard") {
    if (Boolean(a.onboard?.callsignVisible) !== Boolean(b.onboard?.callsignVisible)) diffs.push("callsign-visible-diff");
    const la = (a.onboard?.labels ?? []).join(",");
    const lb = (b.onboard?.labels ?? []).join(",");
    if (la !== lb) diffs.push(`labels:${la}≠${lb}`);
  }
  if (a.screenKind === "sign-in") {
    if (Boolean(a.signIn?.visible) !== Boolean(b.signIn?.visible)) diffs.push("sign-in-visible-diff");
    if (a.signIn?.headline !== b.signIn?.headline) diffs.push(`headline:${a.signIn?.headline ?? "无"}≠${b.signIn?.headline ?? "无"}`);
  }
  return { same: diffs.length === 0, diffs };
}

/** 打开隔离页并等入口屏幕就绪；失败返回 context/page 供调用方留证。 */
export async function openEntryIsolated(browser, { url, timeoutMs = 45_000, pKind = null } = {}) {
  const iso = await openIsolatedGame(browser, { url, timeoutMs });
  if (!iso.ok || !iso.page) return { ok: false, stage: "open", reason: iso.reason ?? "open-failed", url, context: iso.context, page: iso.page };
  const wait = await waitEntryScreen(iso.page, { timeoutMs: 60_000, accept: pKind ?? ((s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind))), label: "g5-entry" });
  if (!wait.ok || wait.state?.screenKind === "fatal") {
    return { ok: false, stage: "screen", reason: wait.state?.screenKind === "fatal" ? `fatal:${wait.state.fatalText || "未知"}` : (wait.reason ?? "screen-timeout"), url, context: iso.context, page: iso.page, state: wait.state };
  }
  return { ok: true, stage: "done", url, context: iso.context, page: iso.page, state: wait.state, waitMs: wait.ms };
}

/** 真实点击主菜单 home 的「出发」按钮（mainMenu 或 onlineOnboard contestLobby 内同一组件）。 */
export async function clickHomeRun(page, { timeoutMs = 5_000 } = {}) {
  try {
    const target = page.locator("#ui .rn-pc-main-menu-run-btn:visible").first();
    if (!(await target.count().catch(() => 0))) return { ok: false, reason: "run-button-missing" };
    await target.click({ timeout: timeoutMs });
    return { ok: true, via: "locator-click" };
  } catch (e) {
    return { ok: false, reason: String(e?.message ?? e).slice(0, 160) };
  }
}

export { closeIsolated };

export default {
  onlinePathUrl,
  baseQueryOnlineUrl,
  gamePathEntryUrl,
  legacyOnlineEntryUrl,
  siteRootOnlineUrl,
  readEntryScreen,
  waitEntryScreen,
  probeRedirect,
  openOnboardWithDisposableAccount,
  compareScreens,
  openEntryIsolated,
  clickHomeRun,
  closeIsolated,
};
