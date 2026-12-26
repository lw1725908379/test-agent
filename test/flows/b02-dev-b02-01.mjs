/**
 * b02-dev-b02-01：B02 主菜单 / 建角页隔离验证通用助手（ROW-181 独占实现，ROW-182/183/184 复用通用部分）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 裸 `/game/` 主菜单：`main.ts:1144-1145` 非 resume 时 `waitForStartMenu` 打开 `mainMenu`；
 *   `ui/panels/servers.ts:102-106,562-592` → `[data-rn-component="main-menu-view"]`；
 *   开局循环视频 `ui/openingVideo.ts:6-10,63-91,119-176`（`video.mm-open-video`、muted/loop、`is-playing`）；
 * - Esc 不关主菜单：`mainMenu` 启动参数带 `{onStart}` → `modalFor=true`（`servers.ts:562-565`），
 *   `ui/panels.ts:783-790` 无 id 关闭时 `if (!id && o.modal) return`；
 * - 认证后未建角账号 → `net/realmClient.ts:1509-1595,1866-1884` `onlineOnboard`（`realmIdentity:true`）；
 *   `ui/panels/servers.ts:665-742,290-291`：角色名输入 `aria-label=角色名`（标签「角色代号」）、
 *   性别分组 `aria-label=角色性别`、出发按钮 `[data-role="run"]`；regionOptions=null → 无服务器大区（旧 CSV 口径差异）；
 * - 加载页：`main.ts:1557,1663-1675` + `loadingView.ts:108-121` + `loading-screen/style.css:29-31`
 *   （`data-location="prison"` → ship.webp，loc.def.kind='prison'，core/locations/prison.ts:207-209）。
 *
 * 隔离与凭据安全：
 * - 所有页面操作都在 `browser.newContext()` 新建的 incognito context 内，与 lane 页面存储/登录态隔离；
 * - 一次性随机 dev 账号经同源 `POST /api/realm/login` 创建（前缀 `gap_b02_`），token 仅保存在内存并注入
 *   该隔离页 sessionStorage（`redname.realm.session`），不写 bundle、不打印、不落盘，不触碰 lane/池账号；
 * - 输入走真实鼠标/键盘（`page.mouse.click` / `page.keyboard`），等待全部 `pollUntil` 产品状态驱动。
 */
import crypto from "node:crypto";
import { loadEnv } from "../env.mjs";
import { pollUntil } from "./poll.mjs";

const ORIGIN_FALLBACK = "https://rn-test.zaohua.top";

/** 游戏入口 URL：强制走 realm 模式（`?realm-online=1`，backend/factory.ts:14-23）。
 * 注意（2026-12-18 源码核对，D:/codes/redname @ e33eb722bb）：realmMode 下 main.ts:1148-1149 `startChoice="run"` 跳过
 * `waitForStartMenu`，未登录直接 `startRealmClient` 打开登录/建角框（realmClient.ts:1697-1730）→ **不会出现主菜单**；
 * 主菜单只在 legacy non-realm online（`?online&backend=local`）或本地单机路径出现，见 legacyMenuEntryUrl()。 */
export function gameEntryUrl() {
  try {
    const env = loadEnv();
    const u = new URL(env.RN_BASE_URL);
    if (!u.pathname.endsWith("/")) u.pathname += "/";
    u.search = "?realm-online=1";
    u.hash = "";
    return u.href;
  } catch {
    return `${ORIGIN_FALLBACK}/game/?realm-online=1`;
  }
}

/** 当前产品唯一能到主菜单的联机入口：legacy non-realm online（`?online&backend=local&desktop=1&pcUi=pc`）。
 * main.ts:264 `onlineLobby=bootQuery.has("online")`；factory.ts:14-22 显式 `backend=local` 覆盖发布态默认 realm；
 * main.ts:300,1148-1149 非 realmMode → `presentation.waitForStartMenu(true)` 渲染 mainMenu；
 * player.ts:13,20-21 非 solo 且 `window.top===window` 且无 `desktop` 时 mountOnlineViewport 把游戏包进同源 iframe，
 * 顶层 page.evaluate 读不到 `#ui`/`__game` → 必须带 `desktop=1` 关闭 iframe 包裹；
 * pcUiScheme.ts:6,81-83 桌面默认 UI 方案为 mobile，需 `pcUi=pc` 才渲染 PC 主菜单/建角 DOM
 * （`main-menu-view`/`profile-onboard-view`/`input.rn-pc-profile-onboard-input`，pcUiScheme.ts:7,68-93）；
 * 随后 servers.ts:689-742 `onlineOnboard`（`realmIdentity` 未设：角色代号/角色性别/出发 + 存档恢复码链接，regionOptions=[] 无大区控件）。
 * 未登录点击「出发」只打开建角页（纯客户端校验，不发网络），提交后才连 legacy `/game-ws`（main.ts:1197-1417）。 */
export function legacyMenuEntryUrl() {
  try {
    const env = loadEnv();
    const u = new URL(env.RN_BASE_URL);
    if (!u.pathname.endsWith("/")) u.pathname += "/";
    u.search = "?online&backend=local&desktop=1&pcUi=pc";
    u.hash = "";
    return u.href;
  } catch {
    return `${ORIGIN_FALLBACK}/game/?online&backend=local&desktop=1&pcUi=pc`;
  }
}

export function gameOrigin() {
  try { return loadEnv().origin; } catch { return ORIGIN_FALLBACK; }
}

/** 新建隔离 incognito context 并打开裸游戏入口（空 localStorage/sessionStorage/cookies）。 */
export async function openIsolatedGame(browser, { url = gameEntryUrl(), timeoutMs = 45_000 } = {}) {
  let context = null;
  try {
    context = await browser.newContext({
      viewport: { width: 1440, height: 810 },
      deviceScaleFactor: 1,
      locale: "zh-CN",
      reducedMotion: "no-preference",
    });
    await context.addInitScript(() => {
      try { localStorage.setItem("robrun.lang.v1", "zh"); } catch { /* ignore */ }
    });
    const page = await context.newPage();
    await page.bringToFront().catch(() => undefined);
    page.setDefaultTimeout(timeoutMs);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    return { ok: true, context, page, url };
  } catch (err) {
    if (context) await context.close().catch(() => undefined);
    return { ok: false, context: null, page: null, url, reason: String(err?.message ?? err).slice(0, 200) };
  }
}

const EVAL_VISIBLE = `const vis = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
};
const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\\s+/g, " ").trim();`;

/** 读主菜单状态（面板、视图、出发按钮、开局循环视频、loading、可见面板、URL）。 */
export async function readMainMenuState(page) {
  try {
    return await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\s+/g, " ").trim();
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="mainMenu"]')].find(vis) ?? null;
      const view = [...document.querySelectorAll('[data-rn-component="main-menu-view"]')].find(vis) ?? null;
      const runBtn = panel ? [...panel.querySelectorAll('.rn-pc-main-menu-run-btn, [data-role="run"]')].find(vis) ?? null : null;
      const video = (panel ? panel.querySelector('video.mm-open-video') : null) ?? [...document.querySelectorAll('video.mm-open-video')].find(vis) ?? document.querySelector('video.mm-open-video');
      const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
      const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
      const g = window.__game;
      // 产品致命页：桌面/移动端统一走 service-notice-modal（bootFatalPresentation.ts:45-58 → service-notice-modal:49-64）。
      const errorEl = [...document.querySelectorAll('.fatal, .rn-pc-fatal, [data-rn-component="service-notice-modal"], [data-rn-component="service-notice-modal"] .rn-pc-snm-card')].find(vis) ?? null;
      const errorText = errorEl ? tx(errorEl).slice(0, 160) : "";
      return {
        hasGame: Boolean(g),
        panelOpen: Boolean(panel),
        viewVisible: Boolean(view),
        runBtn: runBtn ? {
          present: true,
          visible: vis(runBtn),
          text: tx(runBtn).slice(0, 40),
          ariaLabel: runBtn.getAttribute("aria-label") || "",
          disabled: runBtn.disabled === true,
          ariaBusy: runBtn.getAttribute("aria-busy") || "",
        } : { present: false, visible: false, text: "", ariaLabel: "", disabled: null, ariaBusy: "" },
        video: video ? {
          present: true,
          visible: vis(video),
          loop: video.loop === true,
          muted: video.muted === true,
          paused: video.paused === true,
          currentTime: Number(video.currentTime) || 0,
          readyState: Number(video.readyState) || 0,
          src: String(video.getAttribute("src") || video.currentSrc || ""),
          playingClass: video.classList.contains("is-playing"),
          errorCode: video.error ? (Number(video.error.code) || 1) : null,
        } : { present: false, visible: false, loop: false, muted: false, paused: true, currentTime: 0, readyState: 0, src: "", playingClass: false, errorCode: null },
        loadingVisible,
        locId: g && g.loc && g.loc.def ? (g.loc.def.id || null) : null,
        panels,
        urlPath: String(location.pathname || "") + String(location.search || ""),
        href: String(location.href || ""),
        errorText,
      };
    });
  } catch (err) {
    return {
      hasGame: false, panelOpen: false, viewVisible: false,
      runBtn: { present: false, visible: false, text: "", ariaLabel: "", disabled: null, ariaBusy: "" },
      video: { present: false, visible: false, loop: false, muted: false, paused: true, currentTime: 0, readyState: 0, src: "", playingClass: false, errorCode: null },
      loadingVisible: false, locId: null, panels: [], urlPath: "", href: "", errorText: String(err?.message ?? err).slice(0, 120),
    };
  }
}

/** 读流程简况（场景 locId / loading / 可见面板 / URL / fatal 文案）。 */
export async function readFlowState(page) {
  try {
    return await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\s+/g, " ").trim();
      const g = window.__game;
      const loc = g && g.loc ? g.loc : null;
      const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
      const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
      // 致命阻断页（连接失败/强更/维护）：product bootFatalPresentation → [data-rn-component="service-notice-modal"]
      //（web/dialog/service-notice-modal/index.ts:49-64；标题 .rn-pc-snm-title、正文 .rn-pc-snm-body）。
      const fatalEl = [...document.querySelectorAll('[data-rn-component="service-notice-modal"], .fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]')].find(vis) ?? null;
      let fatalText = "";
      if (fatalEl) {
        const ft = tx(fatalEl.querySelector(".rn-pc-snm-title, h2")) || "";
        const fb = tx(fatalEl.querySelector(".rn-pc-snm-body, p")) || "";
        fatalText = (ft || fb ? [ft, fb].filter(Boolean).join("：") : tx(fatalEl)).slice(0, 160);
      }
      const player = loc && loc.player ? loc.player : null;
      return {
        hasGame: Boolean(g),
        locId: loc && loc.def ? (loc.def.id || null) : null,
        locName: loc && loc.def ? (loc.def.name || null) : null,
        loadingVisible,
        panels,
        urlPath: String(location.pathname || "") + String(location.search || ""),
        href: String(location.href || ""),
        downstream: Boolean(g && g.link && g.link.downstream),
        playerReady: Boolean(player && Number.isFinite(Number(player.x)) && Number.isFinite(Number(player.z))),
        fatalText,
      };
    });
  } catch (err) {
    return {
      hasGame: false, locId: null, locName: null, loadingVisible: false, panels: [],
      urlPath: "", href: "", downstream: false, playerReady: false, fatalText: String(err?.message ?? err).slice(0, 120),
    };
  }
}

/** 读建角页状态（面板/组件/角色名输入/性别与服务器大区分组/出发按钮/错误提示/阶段模式）。 */
export async function readOnboardState(page) {
  try {
    return await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\s+/g, " ").trim();
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="onlineOnboard"]')].find(vis) ?? null;
      const view = [...document.querySelectorAll('[data-rn-component="profile-onboard-view"]')].find(vis) ?? null;
      const scope = view || panel;
      const inputs = scope ? [...scope.querySelectorAll("input.rn-pc-profile-onboard-input")].filter(vis) : [];
      let callsign = null;
      for (const el of inputs) {
        const aria = String(el.getAttribute("aria-label") || "");
        if (/角色/.test(aria)) { callsign = el; break; }
        if (!callsign) callsign = el;
      }
      const labels = scope ? [...scope.querySelectorAll(".rn-pc-profile-onboard-field-label")].filter(vis).map((e) => tx(e)) : [];
      const groups = scope ? [...scope.querySelectorAll('[role="group"]')].filter(vis).map((g) => ({
        label: String(g.getAttribute("aria-label") || ""),
        choices: [...g.querySelectorAll("[data-choice]")].filter(vis).map((b) => ({
          id: String(b.dataset.choice || ""),
          text: tx(b).slice(0, 40),
          ariaPressed: b.getAttribute("aria-pressed"),
          selected: b.classList.contains("is-selected"),
          visible: vis(b),
        })),
      })) : [];
      const findGroup = (re) => {
        for (const g of groups) if (re.test(g.label)) return g;
        return null;
      };
      const regionGroup = findGroup(/服务器大区/);
      const sexGroup = findGroup(/角色性别/);
      const runBtn = scope ? [...scope.querySelectorAll('.rn-pc-profile-onboard-run, [data-role="run"]')].find(vis) ?? null : null;
      const alerts = scope ? [...scope.querySelectorAll('.rn-pc-profile-onboard-err[role="alert"]')].map((e) => ({
        text: tx(e).slice(0, 80),
        visible: vis(e),
      })).filter((a) => a.visible || a.text.length > 0) : [];
      const shownAlert = alerts.find((a) => a.visible && a.text.length > 0) ?? null;
      const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
      const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
      const g = window.__game;
      const iframe = scope ? scope.querySelector("iframe.mm-intake-frame") : null;
      return {
        hasGame: Boolean(g),
        panelOpen: Boolean(panel),
        viewVisible: Boolean(view),
        stageMode: view ? (view.dataset.stageMode || null) : null,
        intakeFrame: iframe ? { present: true, ready: iframe.classList.contains("is-ready") } : { present: false, ready: false },
        callsignPresent: Boolean(callsign),
        callsignVisible: Boolean(callsign && vis(callsign)),
        callsignValue: callsign ? String(callsign.value ?? "") : null,
        callsignPlaceholder: callsign ? String(callsign.getAttribute("placeholder") || "") : "",
        callsignAriaLabel: callsign ? String(callsign.getAttribute("aria-label") || "") : "",
        labels,
        groups,
        regionGroupPresent: Boolean(regionGroup),
        regionChoices: regionGroup ? regionGroup.choices.map((c) => c.id) : [],
        sexGroupPresent: Boolean(sexGroup),
        runBtn: runBtn ? {
          present: true,
          visible: vis(runBtn),
          text: tx(runBtn).slice(0, 40),
          disabled: runBtn.disabled === true,
          ariaDisabled: runBtn.getAttribute("aria-disabled") || "",
          ariaBusy: runBtn.getAttribute("aria-busy") || "",
          busy: runBtn.classList.contains("is-busy"),
        } : { present: false, visible: false, text: "", disabled: null, ariaDisabled: "", ariaBusy: "", busy: false },
        alerts,
        errorVisible: Boolean(shownAlert),
        errorText: shownAlert ? shownAlert.text : "",
        loadingVisible,
        locId: g && g.loc && g.loc.def ? (g.loc.def.id || null) : null,
        urlPath: String(location.pathname || "") + String(location.search || ""),
        bodyText: tx(document.body).slice(0, 400),
      };
    });
  } catch (err) {
    return {
      hasGame: false, panelOpen: false, viewVisible: false, stageMode: null,
      intakeFrame: { present: false, ready: false },
      callsignPresent: false, callsignVisible: false, callsignValue: null, callsignPlaceholder: "", callsignAriaLabel: "",
      labels: [], groups: [], regionGroupPresent: false, regionChoices: [], sexGroupPresent: false,
      runBtn: { present: false, visible: false, text: "", disabled: null, ariaDisabled: "", ariaBusy: "", busy: false },
      alerts: [], errorVisible: false, errorText: "", loadingVisible: false, locId: null, urlPath: "",
      bodyText: String(err?.message ?? err).slice(0, 120),
    };
  }
}

/** 等主菜单面板与视图可见。 */
export async function waitMainMenu(page, { timeoutMs = 60_000 } = {}) {
  const res = await pollUntil(() => readMainMenuState(page), (s) => Boolean(s && s.panelOpen && s.viewVisible), {
    timeoutMs, pollMs: 250, label: "b02-main-menu",
  });
  return { ok: res.ok, state: res.last ?? (await readMainMenuState(page)), ms: res.ms, reason: res.reason ?? null };
}

/** 等建角页面板/组件/角色名输入可见。 */
export async function waitOnboard(page, { timeoutMs = 25_000 } = {}) {
  const res = await pollUntil(() => readOnboardState(page), (s) => Boolean(s && s.panelOpen && s.viewVisible && s.callsignPresent), {
    timeoutMs, pollMs: 200, label: "b02-onboard",
  });
  return { ok: res.ok, state: res.last ?? (await readOnboardState(page)), ms: res.ms, reason: res.reason ?? null };
}

/** 等目标场景 locId 且加载页隐藏。 */
export async function waitLoc(page, locId, { timeoutMs = 120_000 } = {}) {
  const res = await pollUntil(() => readFlowState(page), (s) => Boolean(s && s.locId === locId && s.loadingVisible === false), {
    timeoutMs, pollMs: 300, label: `b02-loc-${locId}`,
  });
  const st = res.last ?? (await readFlowState(page));
  return { ok: res.ok, state: st, ms: res.ms, reason: res.reason ?? (st.fatalText || null) };
}

/** 等主菜单开局循环视频进入播放态（静音自动播放；产品 opening-video-browser 测试同口径）。 */
export async function waitVideoPlaying(page, { timeoutMs = 15_000 } = {}) {
  const res = await pollUntil(() => readMainMenuState(page), (s) => Boolean(s && s.video && s.video.present && s.video.loop && s.video.muted && s.video.playingClass && s.video.paused === false), {
    timeoutMs, pollMs: 200, label: "b02-opening-video",
  });
  const st = res.last ?? (await readMainMenuState(page));
  return { ok: res.ok, state: st, ms: res.ms, reason: res.reason ?? null };
}

/** 真实鼠标点击主菜单「出发」按钮。 */
export async function clickMainMenuRun(page) {
  try {
    const loc = page.locator('#ui .panel[data-panel="mainMenu"] .rn-pc-main-menu-run-btn, #ui .panel[data-panel="mainMenu"] [data-role="run"]').first();
    await loc.waitFor({ state: "visible", timeout: 5_000 });
    await loc.click({ timeout: 5_000 });
    return { ok: true, via: "locator-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 真实鼠标点击建角页「出发」按钮。 */
export async function clickOnboardRun(page) {
  try {
    const loc = page.locator('#ui .panel[data-panel="onlineOnboard"] [data-role="run"], #ui .panel[data-panel="onlineOnboard"] .rn-pc-profile-onboard-run').first();
    await loc.waitFor({ state: "visible", timeout: 5_000 });
    await loc.click({ timeout: 5_000 });
    return { ok: true, via: "locator-click" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 真实点击角色代号输入框并确认焦点落在该输入（PC aria-label=角色名）。 */
export async function focusOnboardCallsign(page) {
  try {
    const target = await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const view = [...document.querySelectorAll('[data-rn-component="profile-onboard-view"]')].find(vis) ?? null;
      const scope = view || document.querySelector('#ui .panel[data-panel="onlineOnboard"]');
      if (!scope) return null;
      const inputs = [...scope.querySelectorAll("input.rn-pc-profile-onboard-input")].filter(vis);
      let input = null;
      for (const el of inputs) {
        if (/角色/.test(String(el.getAttribute("aria-label") || ""))) { input = el; break; }
        if (!input) input = el;
      }
      if (!input) return null;
      const r = input.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2);
      const cy = Math.round(r.top + r.height / 2);
      const top = document.elementFromPoint(cx, cy);
      return {
        cx, cy,
        topmost: Boolean(top && (top === input || input.contains(top) || top.contains(input))),
        ariaLabel: String(input.getAttribute("aria-label") || ""),
      };
    });
    if (!target) return { ok: false, reason: "no-callsign-input" };
    await page.mouse.click(target.cx, target.cy);
    const focused = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a) return { focused: false, tag: "", ariaLabel: "" };
      return {
        focused: a.tagName === "INPUT" && a.classList.contains("rn-pc-profile-onboard-input"),
        tag: a.tagName,
        ariaLabel: String(a.getAttribute("aria-label") || ""),
      };
    });
    if (!focused.focused) return { ok: false, reason: `not-focused(${focused.tag}:${focused.ariaLabel})`, topmost: target.topmost };
    return { ok: true, topmost: target.topmost, ariaLabel: focused.ariaLabel };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 真实键盘清空角色代号输入框（Ctrl+A + Backspace）。 */
export async function clearCallsign(page) {
  const focused = await focusOnboardCallsign(page);
  if (!focused.ok) return focused;
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  return { ok: true };
}

/** 真实键盘输入角色代号（先 Ctrl+A 清空再逐字符输入）。 */
export async function typeCallsign(page, text) {
  const focused = await focusOnboardCallsign(page);
  if (!focused.ok) return focused;
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type(String(text ?? ""), { delay: 18 });
  return { ok: true };
}

function tokenExpSeconds(token) {
  try {
    const part = String(token || "").split(".")[1] || "";
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const exp = Number(payload && payload.exp);
    return Number.isFinite(exp) && exp > 0 ? exp : null;
  } catch {
    return null;
  }
}

function normalizeExpires(raw, token) {
  const exp = tokenExpSeconds(token);
  if (exp) return exp;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 1e12) return Math.floor(n / 1000);
  return Math.floor(n);
}

/**
 * 在隔离页同源注册/登录一次性随机 dev 账号（前缀 gap_b02_），或登录调用方传入的专用已激活账号。
 * 传入 account={id,password} 时不再随机开号：ROW-185 用产品 GM `gm.guide.reset(RESET_PRISON)`
 * （admin/internal/service/gm/guide.go:124-140 → progress.go:283 → realmstore/profile_progress.go:567-577,669-686
 * 清 alias/alias_locked）把专用账号复位成「已激活且未建角」，绕开 rn-test 的 account.activate 邀请码门禁。
 * 凭据与 token 只在内存中流转，不打印、不写 bundle；返回 openid/token/expires 供 sessionStorage 注入。
 */
export async function createDisposableDevAccount(page, { account = null } = {}) {
  const name = account?.id || `gap_b02_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
  const pass = account?.password || crypto.randomBytes(12).toString("hex");
  let r;
  try {
    r = await page.evaluate(async (cfg) => {
      const verMatch = String(document.body ? document.body.innerText : "").match(/\bv(\d{2,})\b/);
      const version = verMatch ? `0.1.${verMatch[1]}` : "0.1.0";
      let device = "";
      try {
        device = localStorage.getItem("redname.tlog.device_id") || "";
        if (!device) {
          device = crypto.randomUUID();
          localStorage.setItem("redname.tlog.device_id", device);
        }
      } catch { device = crypto.randomUUID(); }
      const res = await fetch("/api/realm/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Redname-Client-Version": version,
          "X-Redname-Client-Proto": "83",
          "X-Redname-Client-Platform": "web",
          "X-Redname-Client-Channel": "web",
          "X-Redname-Ace-Platform": "2",
          "X-Redname-Device-Id": device,
        },
        body: JSON.stringify({ name: cfg.name, password: cfg.pass, op_id: crypto.randomUUID() }),
      });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch { /* ignore non-json */ }
      const d = j && j.data ? j.data : j;
      return {
        ok: res.ok && Boolean(d && d.openid && d.token) && (j == null || j.code == null || Number(j.code) === 0),
        status: res.status,
        code: j && j.code != null ? Number(j.code) : null,
        message: j && (j.message || j.reason) ? String(j.message || j.reason).slice(0, 120) : null,
        openid: d && d.openid ? String(d.openid) : null,
        token: d && d.token ? String(d.token) : null,
        expires: d && d.expires != null ? Number(d.expires) : null,
        activated: d ? d.activated : null,
        requireActivation: d ? d.require_activation === true : false,
      };
    }, { name, pass });
  } catch (err) {
    return { ok: false, reason: `login-error:${String(err?.message ?? err).slice(0, 120)}` };
  }
  if (!r || !r.ok) {
    return {
      ok: false,
      reason: `login-${r && r.status != null ? r.status : "fail"}${r && r.code != null ? `-${r.code}` : ""}${r && r.message ? `:${r.message}` : ""}`,
    };
  }
  if (r.requireActivation && r.activated !== true) {
    // 可选邀请码激活：仅当显式设置 RN_INVITE_CODE 时，对本函数刚创建的一次性 gap_b02_* 账号调用产品接口
    // POST /api/realm/account.activate {invite_code, op_id}（Authorization: Bearer 该一次性账号 token；不打印/不落盘）。
    // 2026-12-18 实测：rn-test require_activation=true，当前 Admin 会话无 player.invite.read/write / player.account.write 权限
    // （见 docs/tmp/test/skip-remediation-B01-B02-B04-G5-15-18-2026-12-18.md），未提供邀请码时保持 activation-required，
    // 不伪造激活、绝不触碰 lane/池账号。
    const invite = String(process.env.RN_INVITE_CODE ?? "").trim();
    if (!invite) return { ok: false, reason: "activation-required", activationHint: "no-invite-code" };
    const act = await page.evaluate(async (cfg) => {
      try {
        const res = await fetch("/api/realm/account.activate", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${cfg.tok}`,
            "X-Redname-Client-Version": "0.1.0",
            "X-Redname-Client-Proto": "83",
            "X-Redname-Client-Platform": "web",
            "X-Redname-Client-Channel": "web",
          },
          body: JSON.stringify({ invite_code: cfg.invite, op_id: crypto.randomUUID() }),
        });
        const j = await res.json().catch(() => null);
        const d = j && j.data ? j.data : j;
        return {
          ok: res.ok && Boolean(d && d.activated === true) && (j == null || j.code == null || Number(j.code) === 0),
          status: res.status,
          code: j && j.code != null ? Number(j.code) : null,
          reason: j && (j.message || j.reason) ? String(j.message || j.reason).slice(0, 120) : null,
        };
      } catch (err) {
        return { ok: false, status: 0, code: null, reason: String(err?.message ?? err).slice(0, 120) };
      }
    }, { tok: r.token, invite });
    if (!act || !act.ok) {
      return {
        ok: false,
        reason: `activation-failed:${act?.code ?? act?.status ?? "err"}${act?.reason ? `:${act.reason}` : ""}`,
        activationAttempted: true,
      };
    }
    r.activatedViaInvite = true;
  }
  const expires = normalizeExpires(r.expires, r.token);
  if (!r.openid || !r.token || !expires) return { ok: false, reason: "login-response-incomplete" };
  return { ok: true, openid: r.openid, token: r.token, expires, activated: r.activated === true, via: r.activatedViaInvite ? "api-dev+invite" : account ? "api-provisioned" : "api-dev", tagPrefix: account ? null : "gap_b02_" };
}

/** 把一次性账号会话注入隔离页 sessionStorage（不 reload、不落盘、不打印 token）。 */
export async function injectRealmSession(page, session) {
  try {
    const ok = await page.evaluate((cfg) => {
      try {
        window.sessionStorage.setItem("redname.realm.session", JSON.stringify({
          openid: cfg.openid,
          token: cfg.token,
          expires: cfg.expires,
        }));
        return true;
      } catch {
        return false;
      }
    }, { openid: session.openid, token: session.token, expires: session.expires });
    return { ok: Boolean(ok), reason: ok ? null : "session-storage-denied" };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 读当前一次性账号 profile.view（确认未建角）；不返回 token。 */
export async function readProfileViaApi(page, token) {
  try {
    const r = await page.evaluate(async (cfg) => {
      const res = await fetch("/api/realm/profile.view", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.tok}`,
          "X-Redname-Client-Version": "0.1.0",
          "X-Redname-Client-Proto": "83",
          "X-Redname-Client-Platform": "web",
          "X-Redname-Client-Channel": "web",
        },
        body: JSON.stringify({ realm_id: "permanent", cycle_epoch: 1, op_id: crypto.randomUUID() }),
      });
      const j = await res.json().catch(() => null);
      const d = j && j.data ? j.data : j;
      return {
        ok: res.ok && Boolean(d) && (j == null || j.code == null || Number(j.code) === 0),
        status: res.status,
        code: j && j.code != null ? Number(j.code) : null,
        message: j && (j.message || j.reason) ? String(j.message || j.reason).slice(0, 120) : null,
        name: d && d.name != null ? String(d.name) : "",
        realm: d && d.realm != null ? String(d.realm) : "",
        epoch: d && d.epoch != null ? Number(d.epoch) || 0 : 0,
        aliasLocked: Boolean(d && d.alias_locked === true),
        prisonCleared: Boolean(d && d.prison_cleared === true),
      };
    }, { tok: token });
    return r;
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 120), name: "", realm: "", epoch: 0, aliasLocked: null, prisonCleared: null };
  }
}

/** 安装页面侧 80ms 加载页采样器（先于点击出发安装，保留可见样本首现/变化序列）。 */
export async function installLoadingSampler(page) {
  try {
    return await page.evaluate(() => {
      try {
        const prev = window.__b02LoadingSampler;
        if (prev && prev.timer) clearInterval(prev.timer);
        const state = { samples: [], timer: 0, startedAt: Date.now() };
        const readOnce = () => {
          const root = document.querySelector('[data-rn-component="loading-screen"]');
          if (!root) return null;
          const cs = getComputedStyle(root);
          const r = root.getBoundingClientRect();
          const visible = root.hidden !== true && cs.display !== "none" && cs.visibility !== "hidden" && r.width > 2 && r.height > 2;
          if (!visible) return null;
          const logo = root.querySelector(".rn-pc-loading-logo");
          const statusEl = root.querySelector(".rn-pc-loading-status");
          return {
            at: Date.now(),
            location: String(root.dataset ? (root.dataset.location || "") : ""),
            state: root.dataset ? (root.dataset.state || "") : "",
            backgroundImage: cs.backgroundImage || "",
            logoSrc: logo ? String(logo.getAttribute("src") || "") : "",
            logoAlt: logo ? String(logo.getAttribute("alt") || "") : "",
            statusText: statusEl ? String(statusEl.innerText || statusEl.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80) : "",
          };
        };
        const tick = () => {
          const s = readOnce();
          if (!s) return;
          const samples = state.samples;
          const last = samples.length ? samples[samples.length - 1] : null;
          if (!last || last.location !== s.location || last.backgroundImage !== s.backgroundImage || last.statusText !== s.statusText) {
            samples.push(s);
            if (samples.length > 40) samples.splice(1, 1);
          }
        };
        state.timer = window.setInterval(tick, 80);
        window.__b02LoadingSampler = state;
        tick();
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** 停止采样器并返回样本（无样本返回空数组）。 */
export async function stopLoadingSampler(page) {
  try {
    return await page.evaluate(() => {
      try {
        const state = window.__b02LoadingSampler;
        if (!state) return { samples: [], startedAt: null };
        if (state.timer) clearInterval(state.timer);
        state.timer = 0;
        window.__b02LoadingSampler = null;
        return { samples: Array.isArray(state.samples) ? state.samples.slice() : [], startedAt: state.startedAt || null };
      } catch {
        return { samples: [], startedAt: null };
      }
    });
  } catch {
    return { samples: [], startedAt: null };
  }
}

/** 关闭隔离 context（best-effort）。 */
export async function closeIsolated(context) {
  try { if (context) await context.close(); } catch { /* ignore */ }
}

/** 真实键盘输入角色代号并轮询回读一致（失败返回最后一次状态与原因）。 */
export async function fillCallsignAndVerify(page, text, { timeoutMs = 4_000 } = {}) {
  const target = String(text ?? "");
  const typed = await typeCallsign(page, target);
  if (!typed.ok) return { ok: false, reason: typed.reason || "type-failed", state: await readOnboardState(page) };
  const res = await pollUntil(() => readOnboardState(page), (s) => Boolean(s && s.callsignPresent && s.callsignValue === target), {
    timeoutMs, pollMs: 100, label: `b02-callsign-${target}`,
  });
  const state = res.last ?? (await readOnboardState(page));
  return { ok: res.ok && state.callsignValue === target, reason: res.ok ? null : `value-mismatch(${state.callsignValue ?? "null"})`, state };
}

/**
 * 隔离 incognito 页面 + 一次性 dev 账号 + 进入 realm 建角页的统一前置（ROW-182/183/184 复用）。
 * 不截图、不打印凭据/token；任何一步失败都返回已创建的 context/page 供调用方留证并在 finally 关闭。
 * 返回 { ok, stage, kind, reason, context, page, profile?, onboardState?, onboardFlow?, legacyCsvDiff? }。
 */
export async function prepareIsolatedOnboard(browser, { menuTimeoutMs = 60_000, onboardTimeoutMs = 30_000, allowLegacyNoAccount = false } = {}) {
  // [2026-12-18] 主菜单仅 legacy non-realm online（?online&backend=local）可见；realm 入口直接登录/建角框无主菜单。
  const iso = await openIsolatedGame(browser, { url: legacyMenuEntryUrl(), timeoutMs: 45_000 });
  if (!iso.ok || !iso.page) {
    return { ok: false, stage: "open", kind: "scene", reason: `隔离 incognito 页面打开失败（${iso.reason ?? "unknown"}）`, context: iso.context, page: iso.page };
  }
  const { context, page } = iso;
  const menu = await waitMainMenu(page, { timeoutMs: menuTimeoutMs });
  if (!menu.ok) {
    const st = menu.state ?? (await readMainMenuState(page));
    return {
      ok: false, stage: "menu", kind: "scene",
      reason: `主菜单未在超时内就绪（面板可见=${st.panelOpen ? "是" : "否"} 视图可见=${st.viewVisible ? "是" : "否"} 错误=${st.errorText || "无"}）`,
      context, page, menuState: st,
    };
  }
  const acct = await createDisposableDevAccount(page);
  let profile = null;
  let profileBrief = null;
  let tagPrefix = null;
  let via = "legacy-no-account";
  let accountNote = null;
  if (!acct.ok) {
    if (!allowLegacyNoAccount) {
      return { ok: false, stage: "account", kind: "state", reason: `一次性 dev 账号不可用（${acct.reason ?? "unknown"}；dev_login 未开启/注册关闭/需激活）`, context, page, menuState: menu.state };
    }
    accountNote = `一次性 dev 账号不可用（${acct.reason ?? "unknown"}；产品要求邀请码激活 account.activate invite_code）→ 改走 legacy non-realm 建角页（?online&backend=local，纯客户端校验无需账号）`;
  } else {
    tagPrefix = acct.tagPrefix;
    via = acct.via;
    const injected = await injectRealmSession(page, acct);
    if (!injected.ok) {
      if (!allowLegacyNoAccount) {
        return { ok: false, stage: "inject", kind: "state", reason: `一次性账号会话注入 sessionStorage 失败（${injected.reason ?? "unknown"}）`, context, page, tagPrefix: acct.tagPrefix };
      }
      accountNote = `会话注入失败（${injected.reason ?? "unknown"}）→ 改走 legacy 无账号建角页`;
      via = "legacy-no-account";
    } else {
      profile = await readProfileViaApi(page, acct.token);
      profileBrief = {
        ok: profile.ok, name: profile.name, realm: profile.realm, epoch: profile.epoch,
        aliasLocked: profile.aliasLocked, prisonCleared: profile.prisonCleared,
        status: profile.status ?? null, code: profile.code ?? null, message: profile.message ?? profile.reason ?? null,
      };
      const uncreated = profile.ok && String(profile.name ?? "") === "" && profile.aliasLocked !== true
        && !profile.realm && !(profile.epoch > 0) && profile.prisonCleared !== true;
      if (!uncreated) {
        if (!allowLegacyNoAccount) {
          return {
            ok: false, stage: "profile", kind: "state",
            reason: `一次性账号不是未建角档案（读取成功=${profile.ok ? "是" : "否"} 代号=${profile.name || "无"} 大区=${profile.realm || "无"} 周期=${profile.epoch} 锁定=${profile.aliasLocked ? "是" : "否"} 已越狱=${profile.prisonCleared ? "是" : "否"} 错误=${profile.message ?? profile.reason ?? "无"}）`,
            context, page, profile: profileBrief,
          };
        }
        accountNote = `一次性账号非未建角档案（代号=${profile.name || "无"}）→ 改走 legacy 无账号建角页`;
        profile = null;
        profileBrief = null;
        via = "legacy-no-account";
      }
    }
  }
  const click = await clickMainMenuRun(page);
  if (!click.ok) {
    return { ok: false, stage: "click", kind: "input", reason: `真实点击主菜单「出发」未命中（${click.reason ?? "unknown"}）`, context, page, profile: profileBrief };
  }
  const ob = await waitOnboard(page, { timeoutMs: onboardTimeoutMs });
  const onboardState = ob.state ?? (await readOnboardState(page));
  if (!ob.ok) {
    return {
      ok: false, stage: "onboard", kind: "state",
      reason: `点击出发后未进入建角页（面板可见=${onboardState.panelOpen ? "是" : "否"} 视图可见=${onboardState.viewVisible ? "是" : "否"} 输入框=${onboardState.callsignPresent ? "有" : "无"} 加载页=${onboardState.loadingVisible ? "可见" : "隐藏"} 场景=${onboardState.locId ?? "无"}）；若产品打开登录框说明入口/会话未被接受`,
      context, page, profile: profileBrief, onboardState,
    };
  }
  const onboardFlow = await readFlowState(page);
  return {
    ok: true, stage: "ready", kind: null, reason: null,
    context, page, profile: profileBrief, onboardState, onboardFlow,
    legacyCsvDiff: summarizeOnboardLegacyDiff(onboardState, profile),
    tagPrefix, via, accountNote,
  };
}

/** 从建角页状态提取旧 CSV 差异摘要（大区/默认代号），只写 info，不参与硬断言。 */
export function summarizeOnboardLegacyDiff(state, profile) {
  return {
    regionControl: {
      legacyExpected: "服务器大区 EU/美东（旧 CSV 0005/0008/0009）",
      actual: state && state.regionGroupPresent ? "可见" : "隐藏（mountOnlineOnboard 固定 regionOptions: []，regionField hidden:!options.regionOptions?.length）",
      source: "game/src/ui/panels/servers.ts:701,745（mountOnlineOnboard 初始/语言切换均 regionOptions: []）；game/src/ui-components/web/launch/profile-onboard-view/index.ts:261（regionField hidden）,388（regions 为空）；regionChoices() 仅用于州服列表 servers.ts:214-219,955",
    },
    defaultCallsign: {
      legacyExpected: "Drifter（旧 CSV 0005）",
      actual: state ? state.callsignValue : null,
      profileName: profile ? profile.name : null,
      source: "game/src/ui-shared/onlineSession.ts:63（legacy 非 realm 默认输入名 Drifter）；game/src/net/realmClient.ts:1639（realm 建角 defaultName 固定空串）",
    },
  };
}
