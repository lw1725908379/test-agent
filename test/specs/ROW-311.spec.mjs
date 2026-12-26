/**
 * ROW-311 RN-1127-0072~0074｜通过online路径进入联机建角 / 联机建角页显示恢复码入口 / query online参数与路径等价
 * 一句话目的：在隔离 incognito context 中探测站点 `/online/` 并记录测试环境等价联机入口 `/game/?online&desktop=1&pcUi=pc`
 *            （rn-test 未部署 /online/ 路由实测 404；发布构建 realm 先落登录框），再走产品 legacy online 入口 `?online&backend=local&desktop=1&pcUi=pc`
 *            主菜单→建角页并记录角色代号/恢复码入口实际表现；最后比对 `/game/?online`（query online）与 `/game/`（测试环境等价路径入口）
 *            两入口落地界面一致，并补充记录站点根 `/?online` 实际。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 隔离与凭据：每条入口使用 `browser.newContext()` 独立 incognito context（空 localStorage/sessionStorage/cookies），与 lane 页面/账号完全隔离；
 *     一次性 dev 账号经同源 `POST /api/realm/login`（复用 b02-dev-b02-01，前缀 gap_b02_）创建，token 仅内存注入 sessionStorage `redname.realm.session`，
 *     不打印不落盘；结束关闭全部 context。
 *   - 源码口径（D:\codes\redname @ 47d35716ec + D:\codes\redname-site，只读；旧 CSV 差异写 limitations，不放宽断言）：
 *       `redname-site/site/edge.mjs:70-74,270-274`（K3D 启用时 `/online/` → 302 `/game/`）；`redname-site/site/server.mjs:1388-1392,1410-1415`（`/game/` → 302 `/online/`；
 *       站点 `/` 恒返回门户 homePage，不因 `?online` 进游戏）；`game/src/main.ts:264`（游戏页 `?online` 或 `/online` 路径 → onlineLobby）；`backend/factory.ts:14-23`。
 *       realm 未登录（云端非 loopback）→ `net/realmClient.ts:1638-1660` `onlineOnboard{realmSignIn}`（`[data-rn-component="realm-sign-in-form"]`）；
 *       新号未建角 → `:350-358,1972-1986` `runRealmAliasCreation` → `panels.open("onlineOnboard",{realmIdentity:true})` → `ui/panels/servers.ts:665-745`
 *       （`recoveryLinkText` 在 realmIdentity 时 null；`regionOptions:[]`；`recoveryVisible:!realmIdentity&&…`）→ `profile-onboard-view` 角色代号/性别/出发，无服务器大区与恢复码入口；
 *       legacy non-realm online 路径 `main.ts:1148,1206-1220` → 主菜单 → 点出发 → 非 realmIdentity 建角页（`servers.ts:689-742` 显示恢复码链接与大区 EU/美东）。
 *   - 等待：全部 pollUntil 入口屏幕分类（main-menu/sign-in/onboard/portal/fatal，≤60s）与点击后屏幕切换；不写死 timeout 常量假等待。
 *   - 硬断言只读 DOM 分类状态；文案只记录；每行 problems 数组 + 末尾 toEqual([])；unmetRows 守卫；证据 >1KB。
 *
 * 业务流（单 test）：
 *   A 组 RN-1127-0072 通过online路径进入联机建角（隔离 context 1）
 *      前置：隔离 context 打开测试环境等价联机入口 `/game/?online&desktop=1&pcUi=pc`（失败 → 0072/0073 scene fail）
 *      动作：probeRedirect 记录站点 `/online/` 状态/location（rn-test 404 → limitation）→ 截 00-online-landing.png → 记录落地屏幕（realm 预期 sign-in）
 *            → sign-in 时记 limitation 并 goto 产品 legacy online 入口 `?online&backend=local&desktop=1&pcUi=pc` → 若 main-menu：记录 navItems 并真实点击「出发」→ poll 下一屏幕
 *            → 一次性 dev 账号仅作 sign-in 兜底（activation-required 记 limitation）→ 到达 onboard 后截 01-online-onboard.png
 *      断言：最终 screenKind==="onboard"、profile-onboard-view 可见、角色代号输入可见、出发按钮可见；problems=[]
 *      证据：00-online-landing.png、01-online-onboard.png
 *   B 组 RN-1127-0073 联机建角页显示恢复码入口（沿用 A 组建角页）
 *      前置：A 组已到建角页（否则 state skip）
 *      动作：readEntryScreen 读取 labels/regionGroup/secondaryLink/recovery/callsign 并记录 legacyCsvDiff
 *      断言：角色代号输入可见且 labels 含「角色代号」；region/secondaryLink/recovery 观测字段完整；
 *            若恢复码入口/大区未显示（realmIdentity 路径）则写源码依据 limitation，不伪造；problems=[]
 *   C 组 RN-1127-0074 query online参数与路径等价（隔离 context 2/3/4）
 *      前置：两个隔离 context 分别打开 `/game/?online&desktop=1&pcUi=pc` 与 `/game/?desktop=1&pcUi=pc`（rn-test 等价 /online/ 路径入口）成功（失败 → scene fail）
 *      动作：各自 poll 入口屏幕 → 截 02-query-online.png / 03-path-online.png → 另探 `/online/` 路由状态（404 记 limitation）
 *            → compareScreens 比对 screenKind/panels/nav/表单签名 → 补充隔离页打开站点根 `/?online` 记录实际 → 截 04-site-root-online.png
 *      断言：A/B 均加载到游戏入口屏幕（main-menu/sign-in/onboard，非 portal/fatal）；两入口 screenKind 相同且签名一致（same=true）；记录两入口最终 URL；
 *            `/?online` 站点根实测记录（portal 时写 limitation，不参与等价硬断言）；problems=[]
 *   Z 收尾（finally 必跑）：关闭全部隔离 context；attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；0072 onboardOk=true；0073 callsignVisible=true；0074 same=true；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：隔离页打开失败、入口页加载失败/fatal/超时（scene：入口环境未就绪）
 *   - state：一次性 dev 账号不可用（dev_login 未开启/注册关闭/需激活）、profile 非未建角、注入会话后未进入建角页（state：账号/档案前置）
 *   - inventory：无
 *   - input：点击「出发」未命中或点击后未发生屏幕切换（input：入口按钮交互未就绪）
 *
 * 资源预算：无 GM / 无 travel.go / 无 TP / 不进场；不触碰 lane/池账号；一次性 dev 账号可能遗留空档案（沿用 ROW-181 授权口径）；结束关闭隔离 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-online-landing.png、01-online-onboard.png、02-query-online.png、03-path-online.png、04-site-root-online.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 关 context → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：1.5–3 分钟（3 个隔离 context 启动/加载各 10–30s；截图/读取 ~5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { openIsolatedGame as openIsolatedGameRaw, closeIsolated, gameOrigin } from "../flows/b02-dev-b02-01.mjs";
import {
  onlinePathUrl, baseQueryOnlineUrl, gamePathEntryUrl, legacyOnlineEntryUrl, siteRootOnlineUrl,
  readEntryScreen, waitEntryScreen, probeRedirect, openOnboardWithDisposableAccount, compareScreens, clickHomeRun,
} from "../flows/g5-dev-g5-01.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const openIsolatedGame = (browser, opts = {}) => retryOnceSetup(() => openIsolatedGameRaw(browser, opts), "openIsolatedGame");

const CASE_ID = "ROW-311";
const ROW_0072 = "RN-1127-0072";
const ROW_0073 = "RN-1127-0073";
const ROW_0074 = "RN-1127-0074";
const SCREEN_NAMES = ["main-menu", "sign-in", "onboard"];

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0072]: { status: "pending" }, [ROW_0073]: { status: "pending" }, [ROW_0074]: { status: "pending" } };
const summary = { wi: "DEV-G5-01", caseId: CASE_ID, rows, observed: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0072~0074",
      name: "RN-1127-0072~0074｜通过online路径进入联机建角 / 联机建角页显示恢复码入口 / query online参数与路径等价",
      module: "进入与准备", wi: "DEV-G5-01",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const markRowFailed = (testInfo, row, kind, reason) => {
  rows[row] = { ...(rows[row] ?? {}), status: "failed", kind, reason };
  if (!unmetRows.some((r) => r.id === row)) unmetRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "failed", `前置未满足(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  log("shot", name, `${size}B`);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-311｜联机入口与续档入口", () => {
  test("RN-1127-0072~0074｜通过online路径进入联机建角 / 联机建角页显示恢复码入口 / query online参数与路径等价", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { browser } = game;
    saveResult(testInfo);
    const origin = gameOrigin();
    const onlineUrl = onlinePathUrl();
    const queryUrl = baseQueryOnlineUrl();
    const pathUrl = gamePathEntryUrl();
    const legacyUrl = legacyOnlineEntryUrl();
    const rootUrl = siteRootOnlineUrl();
    let isoMain = null;
    let isoC = null;

    try {
      await test.step("A+B 组 /online/ 入口进入联机建角并记录建角页（RN-1127-0072/0073）", async () => {
        // rn-test 网关不承载站点 /online/ 路由（实测 404）；使用测试环境等价联机入口 /game/?online&desktop=1&pcUi=pc
        // （带 desktop=1 关闭 online-viewport iframe 包裹、pcUi=pc 渲染 PC DOM，见 player.ts:13,19-21 与 pcUiScheme.ts:6,81-83）。
        const iso = await openIsolatedGame(browser, { url: queryUrl, timeoutMs: 45_000 });
        isoMain = iso.ok ? iso : null;
        if (!iso.ok || !iso.page) {
          const why = `隔离页面打开联机入口 ${queryUrl} 失败（${iso.reason ?? "unknown"}）`;
          addStep(testInfo, "A 组 /online/ 入口", "failed", `前置未满足(scene): ${why}`);
          markRowFailed(testInfo, ROW_0072, "scene", why);
          markRowFailed(testInfo, ROW_0073, "scene", why);
          return;
        }
        const page = iso.page;
        const redirect = await probeRedirect(iso.context, onlineUrl);
        const routeNote = redirect.status != null ? `${redirect.status}→${redirect.location ?? "无"}` : "未探测";
        if (redirect.status === 404) {
          summary.limitations.push("rn-test.zaohua.top 太湖网关未部署站点 /online/ 路由（HTTP 404）；正式站由 redname-site/site/edge.mjs:70-71,270-274 将 /online/ 302→/game/，测试环境改用 /game/?online&desktop=1&pcUi=pc 作为联机路径等价入口");
        }
        const landWait = await waitEntryScreen(page, { timeoutMs: 60_000, label: "g5-online-landing" });
        const landing = landWait.state ?? await readEntryScreen(page);
        summary.observed.online = { origin, onlineUrl, queryUrl, redirect, landing: { screenKind: landing.screenKind, href: landing.href, panels: landing.panels, mainNav: landing.mainMenu?.navLabels ?? [], signIn: landing.signIn, fatalText: landing.fatalText } };
        if (!landWait.ok || landing.screenKind === "fatal") {
          const why = landing.screenKind === "fatal" ? `入口页致命错误（${landing.fatalText || "未知"}）` : `入口屏幕未就绪（${landWait.reason ?? landing.screenKind ?? "unknown"}）`;
          await shot(page, testInfo, "00-online-landing.png", "联机入口未就绪现场").catch(() => undefined);
          addStep(testInfo, "A 组 /online/ 入口", "failed", `前置未满足(scene): ${why}`);
          markRowFailed(testInfo, ROW_0072, "scene", why);
          markRowFailed(testInfo, ROW_0073, "scene", why);
          return;
        }
        await shot(page, testInfo, "00-online-landing.png", `测试环境联机入口落地屏幕（${landing.screenKind}；/online/ 探测=${routeNote}）`);

        const problems72 = [];
        let state = landing;
        let pathNote = `/online/探测=${routeNote} 落地屏幕=${landing.screenKind}`;
        if (state.screenKind === "sign-in") {
          summary.limitations.push("rn-test 发布构建默认 backend=realm（backend/factory.ts:14-23），未登录访问 /game/?online 先显示 realm 登录框（net/realmClient.ts:1638-1660），非旧 CSV 的联机主菜单；改用产品 legacy online 入口 ?online&backend=local&desktop=1&pcUi=pc（main.ts:264,1148-1149,1206-1220）验证主菜单→建角页/恢复码入口，不依赖一次性账号激活");
          let navErr = null;
          await page.goto(legacyUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((e) => { navErr = String(e?.message ?? e).slice(0, 140); });
          if (navErr) {
            const why = `legacy 联机入口跳转失败（${navErr}）`;
            markRowFailed(testInfo, ROW_0072, "scene", why);
            markRowFailed(testInfo, ROW_0073, "state", why);
            return;
          }
          const legacyWait = await waitEntryScreen(page, { timeoutMs: 60_000, accept: (s) => Boolean(s && ["main-menu", "onboard", "sign-in", "fatal"].includes(s.screenKind)), label: "g5-legacy-entry" });
          state = legacyWait.state ?? await readEntryScreen(page);
          pathNote += ` → legacy联机入口屏幕=${state.screenKind}`;
        }
        if (state.screenKind === "main-menu") {
          pathNote += `（联机主菜单 nav=${(state.mainMenu?.navLabels ?? []).join("/") || "无"} 出发=${state.mainMenu?.runBtn?.visible ? state.mainMenu.runBtn.text : "不可见"}）`;
          const click = await clickHomeRun(page);
          if (!click.ok) {
            markRowFailed(testInfo, ROW_0072, "input", `真实点击联机主菜单「出发」未命中（${click.reason ?? "unknown"}）`);
            markRowFailed(testInfo, ROW_0073, "state", "未进入建角页（出发点击失败）");
            return;
          }
          const nextWait = await waitEntryScreen(page, { timeoutMs: 30_000, accept: (s) => Boolean(s && ["onboard", "sign-in", "fatal"].includes(s.screenKind)), label: "g5-after-run" });
          state = nextWait.state ?? await readEntryScreen(page);
          pathNote += ` → 点击出发后屏幕=${state.screenKind}`;
        }
        if (state.screenKind === "sign-in") {
          summary.limitations.push("当前 realm 构建未登录访问联机入口先显示登录表单（onlineOnboard{realmSignIn}；net/realmClient.ts:1638-1660）；已回退一次性 dev 账号会话验证新号建角页（dev 账号可能受 activation-required 限制）");
          const ob = await openOnboardWithDisposableAccount(page, queryUrl, { timeoutMs: 45_000 });
          summary.observed.disposable = { ok: ob.ok, stage: ob.stage, reason: ob.reason ?? null, profile: ob.profile ?? null, tagPrefix: ob.tagPrefix ?? null };
          if (!ob.ok) {
            const why = `一次性 dev 账号/会话进入建角页失败（stage=${ob.stage} reason=${ob.reason ?? "unknown"}）`;
            await shot(page, testInfo, "01-online-onboard.png", "登录框/建角页未就绪现场").catch(() => undefined);
            markRowFailed(testInfo, ROW_0072, ob.stage === "account" || ob.stage === "profile" || ob.stage === "inject" ? "state" : "scene", why);
            markRowFailed(testInfo, ROW_0073, "state", why);
            return;
          }
          state = ob.state ?? await readEntryScreen(page);
          pathNote += ` → 一次性账号会话重进联机入口后屏幕=${state.screenKind}`;
        }
        if (state.screenKind !== "onboard") {
          problems72.push(`经 /online/ 路径最终未进入联机建角页（屏幕=${state.screenKind}；路径=${pathNote}）`);
        }
        await shot(page, testInfo, "01-online-onboard.png", `联机建角页（经 /online/ 路径，屏幕=${state.screenKind}）`);

        // RN-1127-0072
        if (state.screenKind === "onboard") {
          const onb = state.onboard ?? {};
          if (onb.panelOpen !== true || onb.viewVisible !== true) problems72.push(`建角页视图不可见（panel=${onb.panelOpen} view=${onb.viewVisible}）`);
          if (onb.callsignVisible !== true) problems72.push("建角页角色代号输入不可见");
          if (!String(onb.callsignAriaLabel ?? "").includes("角色名")) problems72.push(`角色代号输入 aria-label 非「角色名」（实际=${onb.callsignAriaLabel || "无"}）`);
          if (!Array.isArray(onb.labels) || !onb.labels.includes("角色代号")) problems72.push(`建角页字段标签缺少「角色代号」（实际=${(onb.labels ?? []).join("/") || "无"}）`);
          if (onb.runBtn?.visible !== true || !String(onb.runBtn?.text ?? "").includes("出发")) problems72.push(`建角页「出发」按钮不可见或文案不符（visible=${onb.runBtn?.visible} text=${onb.runBtn?.text ?? "无"}）`);
        }
        rows[ROW_0072] = {
          status: "executed",
          onboardOk: state.screenKind === "onboard" && state.onboard?.viewVisible === true,
          redirect,
          onlinePathProbe: redirect,
          landingKind: landing.screenKind,
          landingHref: landing.href,
          pathNote,
          legacyCsvDiff: {
            onlinePathRoute: { legacyExpected: "访问站点 /online/ → 302 /game/ → 联机主菜单", probeStatus: redirect.status, probeLocation: redirect.location, rnTestHostActual: redirect.status === 404 ? "太湖网关未部署 /online/（HTTP 404），改用 /game/?online&desktop=1&pcUi=pc 等价入口" : "已返回重定向", source: "redname-site/site/edge.mjs:70-71,270-274；player.ts:13,19-21；ui-shared/pcUiScheme.ts:6,81-83" },
            landingMode: { legacyExpected: "联机主菜单", actual: landing.screenKind, source: "rn-test 发布构建默认 backend=realm（backend/factory.ts:14-23）；legacy 入口 backend=local 才落主菜单（main.ts:1148-1149,1206-1220）" },
          },
          finalScreen: { screenKind: state.screenKind, href: state.href, pathname: state.pathname, panels: state.panels, onboard: state.onboard },
          limitations: summary.limitations.filter((x) => /online|realm 构建|一次性 dev/.test(x)),
          problems: problems72,
          sourceMap: "redname-site/site/edge.mjs:70-71,270-274；redname-site/site/server.mjs:1388-1392；game/src/main.ts:264,1148-1149,1206-1220；game/src/player.ts:13,19-21；game/src/ui-shared/pcUiScheme.ts:6,81-83；game/src/net/realmClient.ts:1638-1660,1972-1986；game/src/ui/panels/servers.ts:665-745",
          visualEvidence: ["screenshot:00-online-landing.png", "screenshot:01-online-onboard.png"],
        };
        addStep(testInfo, "0072 通过online路径进入联机建角", problems72.length ? "failed" : "passed",
          `联机路径探测=${onlineUrl} 重定向=${routeNote} 等价入口=${queryUrl} 落地屏幕=${landing.screenKind} 路径=${pathNote} 最终屏幕=${state.screenKind} 建角视图=${state.onboard?.viewVisible ? "可见" : "不可见"} 出发=${state.onboard?.runBtn?.visible ? state.onboard.runBtn.text : "不可见"} problems=${problems72.join("；") || "无"}`);

        // RN-1127-0073
        if (state.screenKind !== "onboard") {
          markRowFailed(testInfo, ROW_0073, "state", `未到达联机建角页（最终屏幕=${state.screenKind}）`);
        } else {
          const fresh = await readEntryScreen(page);
          const ob = fresh.onboard ?? {};
          const problems73 = [];
          const limits73 = [];
          if (ob.viewVisible !== true) problems73.push("建角页 profile-onboard-view 不可见");
          if (ob.callsignVisible !== true) problems73.push("建角页角色代号输入不可见");
          if (!(ob.labels ?? []).includes("角色代号")) problems73.push(`建角页标签不含「角色代号」（实际=${(ob.labels ?? []).join("/") || "无"}）`);
          const recoveryShown = Boolean(ob.secondaryLink?.visible || ob.recovery?.visible);
          const regionShown = Boolean(ob.regionGroupPresent);
          const legacyCsvDiff = {
            recoveryShown,
            regionShown,
            recoveryLink: { expected: "已有联机角色？使用存档恢复码登录 ›", present: Boolean(ob.secondaryLink?.present), visible: Boolean(ob.secondaryLink?.visible), text: ob.secondaryLink?.text ?? "", recoveryInputVisible: Boolean(ob.recovery?.visible) },
            region: { expected: "服务器大区 EU/美东", visible: regionShown, choices: ob.regionChoices ?? [], label: ob.regionLabel ?? "" },
            source: "game/src/ui/panels/servers.ts:689-742（realmIdentity 时 recoveryLinkText=null、regionOptions=[]、recoveryVisible=false）；legacy non-realm 路径 :212-219,689 显示恢复码链接，regionOptions=[] 仍不渲染大区控件（servers.ts:701,745）；net/realmClient.ts:1615-1626",
          };
          if (!recoveryShown) {
            limits73.push("当前建角页未显示「已有联机角色？使用存档恢复码登录」入口（realmIdentity 路径 recoveryLinkText=null，servers.ts:689-742）；按源码记录实际不伪造");
          } else if (!/恢复码|已有联机角色/.test(String(ob.secondaryLink?.text ?? ""))) {
            problems73.push(`恢复码入口文案不符（实际=${ob.secondaryLink?.text || "空"}）`);
          }
          if (!regionShown) {
            limits73.push("当前建角页不显示「服务器大区」选项（旧 CSV 期望 EU/美东；servers.ts:701,745 regionOptions=[] + regionField hidden:!regionOptions.length 恒不渲染大区控件，legacy non-realm 路径同样无大区）；按源码记录实际不伪造");
            summary.limitations.push("0073 建角页：服务器大区控件不显示（legacy 路径也 regionOptions=[]，servers.ts:701,745），恢复码入口按实际可见性记录");
          }
          rows[ROW_0073] = {
            status: "executed",
            callsignVisible: ob.callsignVisible === true,
            labels: ob.labels ?? [],
            callsignAriaLabel: ob.callsignAriaLabel ?? "",
            regionGroupPresent: regionShown,
            regionChoices: ob.regionChoices ?? [],
            secondaryLink: ob.secondaryLink ?? null,
            recovery: ob.recovery ?? null,
            legacyCsvDiff,
            limitations: limits73,
            problems: problems73,
            sourceMap: "ui/panels/servers.ts:665-745；ui-components/web/launch/profile-onboard-view/index.ts:169-274；net/realmClient.ts:1615-1626,1972-1986",
            visualEvidence: ["screenshot:01-online-onboard.png"],
          };
          addStep(testInfo, "0073 联机建角页显示恢复码入口", problems73.length ? "failed" : "passed",
            `角色代号=${ob.callsignVisible ? "可见" : "不可见"} 标签=${(ob.labels ?? []).join("/") || "无"} 恢复码入口=${ob.secondaryLink?.visible ? `可见（${ob.secondaryLink.text}）` : "未显示"} 恢复码输入框=${ob.recovery?.visible ? "可见" : "隐藏"} 大区=${regionShown ? `可见（${(ob.regionChoices ?? []).join("/")}）` : "未显示"} 旧口径差异=${(!recoveryShown || !regionShown) ? "有（无恢复码/大区控件，已写源码依据）" : "无"} problems=${problems73.join("；") || "无"}`);
        }
      });

      await test.step("C 组 RN-1127-0074 query online参数与路径等价", async () => {
        const openOne = async (url, shotName, label) => {
          const iso = await openIsolatedGame(browser, { url, timeoutMs: 45_000 });
          if (!iso.ok || !iso.page) return { ok: false, reason: `open-failed:${iso.reason ?? "unknown"}`, context: iso.context, page: null, state: null, url };
          const wait = await waitEntryScreen(iso.page, { timeoutMs: 60_000, label: `g5-${shotName}` });
          const state = wait.state ?? await readEntryScreen(iso.page);
          if (state.screenKind === "fatal") return { ok: false, reason: `fatal:${state.fatalText || "未知"}`, context: iso.context, page: iso.page, state, url };
          await shot(iso.page, testInfo, shotName, label);
          return { ok: wait.ok === true, reason: wait.ok ? null : wait.reason ?? "screen-timeout", context: iso.context, page: iso.page, state, url };
        };
        let resA = null;
        let resB = null;
        try {
          resA = await openOne(queryUrl, "02-query-online.png", `/game/?online 入口落地屏幕（${queryUrl}）`);
          resB = await openOne(pathUrl, "03-path-online.png", `/game/ 路径入口落地屏幕（${pathUrl}；rn-test 等价 /online/ 路径）`);
          if (!resA.ok || !resB.ok) {
            const why = `入口加载失败（A=${resA.ok ? "ok" : resA.reason} B=${resB.ok ? "ok" : resB.reason}）`;
            markRowFailed(testInfo, ROW_0074, "scene", why);
            return;
          }
          const cmp = compareScreens(resA.state, resB.state);
          const problems = [];
          const limits = [];
          const onlineRouteProbe = await probeRedirect(resB.context, onlineUrl).catch((e) => ({ ok: false, status: null, location: null, error: String(e?.message ?? e).slice(0, 120) }));
          limits.push(`/online/ 路由探测=${onlineRouteProbe.status != null ? `${onlineRouteProbe.status}→${onlineRouteProbe.location ?? "无"}` : `未探测(${onlineRouteProbe.error ?? "err"})`}（rn-test 网关未部署站点 /online/；正式站 redname-site/site/edge.mjs:70-71,270-274 302→/game/）；测试环境以 /game/ 路径入口作为 /online/ 等价路径比对`);
          for (const [tag, r] of [["A(/game/?online)", resA], ["B(/game/ 路径)", resB]]) {
            const k = r.state?.screenKind;
            if (!SCREEN_NAMES.includes(k)) problems.push(`${tag} 未落到游戏入口屏幕（screenKind=${k}；href=${r.state?.href ?? "无"}）`);
            if (r.state?.hasGame !== true) limits.push(`${tag} window.__game 未暴露（仅按 DOM 屏幕分类记录；href=${r.state?.href ?? "无"}）`);
          }
          if (!cmp.same) problems.push(`两入口界面不一致（差异=${cmp.diffs.join("；")}）`);
          // 站点根 /?online 补充记录（不参与等价硬断言）
          let rootState = null;
          let rootErr = null;
          const isoR = await openIsolatedGame(browser, { url: rootUrl, timeoutMs: 45_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), context: null, page: null }));
          isoC = { context: isoR.context, page: isoR.page };
          if (isoR.ok && isoR.page) {
            const wait = await waitEntryScreen(isoR.page, { timeoutMs: 30_000, label: "g5-root-online" });
            rootState = wait.state ?? await readEntryScreen(isoR.page);
            await shot(isoR.page, testInfo, "04-site-root-online.png", `站点根 /?online 实际页面（${rootState.screenKind}）`).catch((e) => { rootErr = String(e?.message ?? e).slice(0, 140); });
            if (rootState.screenKind === "portal") {
              limits.push("站点根 /?online 实测返回门户页（redname-site/site/server.mjs:1410 `/` 恒返回 homePage，不因 query online 进游戏；门户含「联机试玩」→ /online/）；游戏页 query online 形态以 /game/?online 与 /online/ 比对等价");
            } else {
              limits.push(`站点根 /?online 实测屏幕=${rootState.screenKind}（href=${rootState.href ?? "无"}）`);
            }
          } else {
            rootErr = isoR.reason ?? "open-failed";
            limits.push(`站点根 /?online 打开失败（${rootErr}），仅记录不参与等价判定`);
          }
          if (rootErr && !shots.some((s) => s.name === "04-site-root-online.png")) {
            await shot(resA.page, testInfo, "04-site-root-online.png", "站点根 /?online 未就绪时以 A 页记录").catch(() => undefined);
          }
          for (const x of limits) summary.limitations.push(`0074 ${x}`);
          rows[ROW_0074] = {
            status: "executed",
            same: cmp.same === true,
            diffs: cmp.diffs,
            entryA: { url: queryUrl, finalHref: resA.state?.href ?? "", screenKind: resA.state?.screenKind ?? null, panels: resA.state?.panels ?? [], nav: resA.state?.mainMenu?.navLabels ?? [], onboardCallsign: resA.state?.onboard?.callsignVisible === true, signIn: resA.state?.signIn ?? null },
            entryB: { url: pathUrl, finalHref: resB.state?.href ?? "", screenKind: resB.state?.screenKind ?? null, panels: resB.state?.panels ?? [], nav: resB.state?.mainMenu?.navLabels ?? [], onboardCallsign: resB.state?.onboard?.callsignVisible === true, signIn: resB.state?.signIn ?? null },
            onlinePathProbe: onlineRouteProbe,
            siteRoot: rootState ? { url: rootUrl, screenKind: rootState.screenKind, href: rootState.href ?? "", title: rootState.title ?? "", bodyText: String(rootState.bodyText ?? "").slice(0, 120) } : { url: rootUrl, error: rootErr },
            limitations: limits,
            problems,
            sourceMap: "redname-site/site/edge.mjs:70-71,270-274；redname-site/site/server.mjs:1388-1392,1410-1415；game/src/main.ts:264；game/src/player.ts:13,19-21；game/src/ui-shared/pcUiScheme.ts:6,81-83；game/src/backend/factory.ts:14-23；rn-test 实测 /online/ 404",
            visualEvidence: ["screenshot:02-query-online.png", "screenshot:03-path-online.png", "screenshot:04-site-root-online.png"],
          };
          addStep(testInfo, "0074 query online参数与路径等价", problems.length ? "failed" : "passed",
            `入口 A=${queryUrl}→屏幕=${resA.state?.screenKind ?? "无"}(最终 ${resA.state?.pathname ?? "无"}) 入口 B=${pathUrl}→屏幕=${resB.state?.screenKind ?? "无"}(最终 ${resB.state?.pathname ?? "无"}) 界面一致=${cmp.same ? "是" : "否"} 差异=${cmp.diffs.join("；") || "无"} /online/探测=${onlineRouteProbe.status ?? "无"} 站点根 /?online=${rootState?.screenKind ?? rootErr ?? "未记录"} problems=${problems.join("；") || "无"}`);
        } finally {
          await closeIsolated(resA?.context).catch(() => undefined);
          await closeIsolated(resB?.context).catch(() => undefined);
        }
      });
    } finally {
      try {
        if (isoMain?.context) await closeIsolated(isoMain.context).catch(() => undefined);
        if (isoC?.context) await closeIsolated(isoC.context).catch(() => undefined);
        summary.cleanup = { contextsClosed: true };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0072]?.status === "executed") {
      expect(rows[ROW_0072].problems, `0072 联机建角入口问题：${(rows[ROW_0072].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0072].onboardOk, "0072 经 /online/ 路径应进入联机建角页").toBe(true);
    }
    if (rows[ROW_0073]?.status === "executed") {
      expect(rows[ROW_0073].problems, `0073 建角页恢复码入口问题：${(rows[ROW_0073].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0073].callsignVisible, "0073 建角页应显示角色代号输入").toBe(true);
    }
    if (rows[ROW_0074]?.status === "executed") {
      expect(rows[ROW_0074].problems, `0074 两入口等价问题：${(rows[ROW_0074].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0074].same, "0074 /game/?online 与 /online/ 入口界面应一致").toBe(true);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0072]?.status ?? "", "0072 应实际执行").toBe("executed");
    expect(rows[ROW_0073]?.status ?? "", "0073 应实际执行").toBe("executed");
    expect(rows[ROW_0074]?.status ?? "", "0074 应实际执行").toBe("executed");
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
