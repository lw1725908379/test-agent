/**
 * ROW-312 RN-1127-0076~0078｜已有档进入续档首页并显示出发入口 / 续档点出发回到上次地点 / 无存档时续档首页只剩出发
 * 一句话目的：lane 页先经产品 travel.go 停在火烈鸟礁(motel) 并记录上次地点，再整页导航裸入口（同标签页保留会话）验证已有档续档首页
 *            （main-menu-view 的 navItems 与「出发」入口）；真实点击「出发」后轮询回到火烈鸟礁并记录落点与上次位置距离；
 *            另用全新隔离 incognito context（无 session/无存档）首次打开裸入口，记录「停在主菜单/登录框 → 点出发 → 进入建角页而非续档首页」
 *            且不出现「红名热度」「图鉴」等续档项。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 既有档行（0076/0077）复用 lane 页同一标签页会话（realm 会话在 sessionStorage，net/realmSession.ts:12；不新开标签页、不复制 token、不触碰其它账号）；
 *     先 `initTestEnv(motel,{force:false,ensureOnFoot:true})` 经产品 travel.go 设定上次停留地为火烈鸟礁（core/systems/travel.ts:194 REEF_CAY_NAME），
 *     再 `page.goto(裸入口 /game/?realm-online=1&desktop=1&pcUi=pc，无 resume/realm-scene)`（desktop=1/pcUi=pc 关 iframe 并渲染 PC DOM）；结束时若不在 motel 则 `initTestEnv(motel,{force:false})` 恢复并记录。
 *   - 无存档行（0078）用 `browser.newContext()` 独立 incognito context（空 localStorage/sessionStorage），不碰 lane 账号；
 *     仅当 realm 构建未登录显示登录表单时，用一次性 dev 账号会话（产品 POST /api/realm/login，b02 助手，仅内存注入）进入新档继续验证；
 *     不提交建角（不创建角色）。
 *   - 源码口径（D:\codes\redname @ 47d35716ec，只读；旧 CSV 差异写 limitations，不放宽断言）：
 *       已有档续档首页：`net/realmClient.ts:2080-2090` 裸入口无 resume/realm-scene → `panels.open("onlineOnboard",{contestLobby:true,enter})`
 *       → `ui/panels/servers.ts:423-443` `mountHomeShell` → `main-menu-view`（navItems 红名热度/外观定制/商城/玩法指南/设置/退出 + `.rn-pc-main-menu-run-btn`；已有档 contestLobby 下按钮文案取 `realm-ui/lobbyProgress.ts:5-7`：有州服「继续比赛」/无州服「返回红名号」）；`:1990-1999,2135-2180,2243-2255` 点击 → route → 进入上次场景。
 *       无存档：`realmClient.ts:1638-1660` realm 未登录 → `onlineOnboard{realmSignIn}` 登录表单；新号未建角 `:350-358,1972-1986` → `onlineOnboard{realmIdentity:true}` 建角页（无 home shell / 无续档 nav 项）；
 *       rn-test 发布构建默认 realm（backend/factory.ts:14-23），且 `/api/realm/login` 新号 require_activation=true（无邀请码不可激活，见 docs/tmp/test/blocker-evidence-activation-prison-intake-2026-12-18.md），故 realm 构建首次打开落登录框时按 ROW-311 同口径回退产品 legacy 非 realm 联机入口 `?online&backend=local&desktop=1&pcUi=pc`（main.ts:264,1148-1149,1206-1220）验证全新档主菜单→点出发→建角页；
 *       legacy non-realm：`main.ts:1148-1149,1206-1220` 主菜单 → 点出发 → 建角页。
 *       火烈鸟礁=`motel`（core/locations/motel.ts；core/systems/travel.ts:194）。
 *   - 全部等待 pollUntil 产品状态（入口屏幕分类/场景 locId+loading 隐藏+玩家就绪）；固定 sleep 仅截图重试与点击后短观察。
 *   - 硬断言只读产品状态/DOM；文案只记录；每行 problems 数组 + 末尾 toEqual([])；unmetRows 守卫；证据成对 >1KB。
 *
 * 业务流（单 test）：
 *   S0 前置（一次）
 *      前置：lane 页 `initTestEnv(motel,{force:false,ensureOnFoot:true})` 成功且 locId=motel（失败 → 0076/0077 scene skip）；closeIntro；closeAllVisiblePanels；记录基线坐标/场景名/账号档位摘要（不读 token）
 *      动作：截 00-env-motel.png
 *      证据：00-env-motel.png
 *   A 组 RN-1127-0076 已有档进入续档首页并显示出发入口
 *      前置：S0 基线 motel 成功；closeAllVisiblePanels
 *      动作：goto 裸入口（无 resume/realm-scene）→ poll 入口屏幕 ≤60s → readResumeHomeState → 截 01-resume-home.png
 *      断言：续档首页 main-menu-view 可见（onlineOnboard 或 mainMenu 面板内）、出发按钮可见且文案含「出发/继续比赛/返回红名号」（实际由 lobbyProgress.ts:5-7 决定）、navItems 含 authority(红名热度) 与 codex(玩法指南)；
 *            落 sign-in/onboard 等非续档首页 → 0076/0077 state skip 并记录；problems=[]
 *      证据：01-resume-home.png
 *   B 组 RN-1127-0077 续档点出发回到上次地点
 *      前置：0076 续档首页已就绪（否则 state skip）；上次地点基线=火烈鸟礁 motel 及坐标
 *      动作：记录上次地点/坐标 → 真实点击「出发」按钮 → 采样加载页是否出现（仅 info）→ poll 场景就绪（locId=motel、loading 隐藏、玩家坐标就绪 ≤90s）
 *            → 记录落点场景/名称/坐标/面板 → 计算与上次位置距离 → 截 02-resume-arrived.png
 *      断言：locId==="motel"（火烈鸟礁）、playerReady=true、与上次位置距离 ≤30 米；problems=[]
 *      证据：02-resume-arrived.png
 *   C 组 RN-1127-0078 无存档时续档首页只剩出发
 *      前置：全新隔离 incognito context 打开裸入口成功（失败 → scene skip）
 *      动作：记录空 localStorage/sessionStorage → poll 入口屏幕 ≤60s → 若 sign-in：记录 limitation 并回退 legacy 非 realm 联机入口（主菜单）→ 若 main-menu：记录 navItems 并真实点击「出发」→ 等下一屏幕（新档未建角应为 onboard；legacy 仍落 sign-in 时才尝试一次性 dev 账号会话）→ 截 03-no-save-onboard.png
 *      断言：最终 screenKind==="onboard"（profile-onboard-view 与角色代号输入/出发按钮可见）、非续档首页（无 main-menu-view 续档项，navItems 不含「红名热度」「图鉴/玩法指南」）；problems=[]
 *      证据：03-no-save-onboard.png
 *   Z 收尾（finally 必跑）
 *      动作：lane 页若不在 motel 则 initTestEnv(motel,{force:false}) 兜底恢复并记录 → closeAllVisiblePanels → 截 99-restored.png（lane 页）→ 关隔离 context → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；0076 homeShown=true；0077 locationMatched=true 且 nearEnough=true；0078 onboardReached=true、homeShown=false；unmetRows=[]
 *
 * 前置 / skip 条件（全部 前置未满足；行级不中断链）：
 *   - scene：lane 页 initTestEnv(motel) 失败；隔离 context 打开失败或入口页 fatal/超时；点出发后场景未就绪（scene：场景/入口未就绪）
 *   - state：重载裸入口后未出现续档首页（落登录框/建角页/其它）；一次性 dev 账号不可用或非未建角；新档未进入建角页（state：身份/一次性账号档案前置未满足）
 *   - inventory：无
 *   - input：「出发」按钮点击未命中（input：菜单按钮交互未就绪）
 *
 * 资源预算：无 GM / 无 TP / 不改背包/现金/身份/剧情；0076/0077 仅同标签页整页重载（保留 sessionStorage）并在收尾兜底恢复 motel；
 *          0078 隔离 context 结束关闭；一次性 dev 账号可能遗留空档案（沿用 ROW-181 授权口径，不触碰 lane/池账号）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel.png、01-resume-home.png、02-resume-arrived.png、03-no-save-onboard.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：2.5–4.5 分钟（init motel 10–30s + 重载/续档首页 10–30s + 点击出发回场景 10–40s + 隔离新档 10–30s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { openIsolatedGame, closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { waitEntryScreen, clickHomeRun, openOnboardWithDisposableAccount, legacyOnlineEntryUrl, readEntryScreen } from "../flows/g5-dev-g5-01.mjs";
import {
  gameEntryUrlBare, readResumeHomeState, readGameLocation, waitGameLocation, distance2d, gotoBareEntryAndRead,
} from "../flows/g5-dev-g5-02.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 跳过用例 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-312";
const ROW_0076 = "RN-1127-0076";
const ROW_0077 = "RN-1127-0077";
const ROW_0078 = "RN-1127-0078";
const NEAR_LIMIT_M = 30;

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0076]: { status: "pending" }, [ROW_0077]: { status: "pending" }, [ROW_0078]: { status: "pending" } };
const summary = { wi: "DEV-G5-02", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: "RN-1127-0076~0078",
      name: "RN-1127-0076~0078｜已有档进入续档首页并显示出发入口 / 续档点出发回到上次地点 / 无存档时续档首页只剩出发",
      module: "进入与准备", wi: "DEV-G5-02",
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

test.describe("ROW-312｜联机入口与续档入口", () => {
  test("RN-1127-0076~0078｜已有档进入续档首页并显示出发入口 / 续档点出发回到上次地点 / 无存档时续档首页只剩出发", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page, browser } = game;
    saveResult(testInfo);
    const bareUrl = gameEntryUrlBare();
    let baseline = null;
    let baselineOk = false;
    let iso = null;

    try {
      await test.step("S0 lane 页停在火烈鸟礁并记录上次地点基线", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 上次地点归一", "failed", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
          summary.setup.motel = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const loc = await readGameLocation(page);
        baseline = loc;
        summary.setup.motel = { ok: loc.locId === "motel" && loc.playerReady === true, locId: loc.locId, locName: loc.locName, locKind: loc.locKind, remote: loc.remote === true, playerReady: loc.playerReady, profileName: loc.profileName ?? null, realmProfile: loc.realmProfile ?? null };
        if (loc.locId !== "motel" || loc.playerReady !== true) {
          addStep(testInfo, "S0 上次地点归一", "failed", `未停在火烈鸟礁 motel（locId=${loc.locId ?? "无"} ready=${loc.playerReady}）`);
          summary.setup.motel = { ...summary.setup.motel, ok: false, reason: `loc=${loc.locId ?? "无"}` };
          return;
        }
        baselineOk = true;
        summary.observed.baseline = { locId: loc.locId, locName: loc.locName, player: loc.player, href: loc.href };
        await shot(page, testInfo, "00-env-motel.png", `上次停留地=${loc.locName || loc.locId}（火烈鸟礁 motel）`);
        addStep(testInfo, "S0 lane 页停在火烈鸟礁并记录上次地点基线", "passed", `场景=${loc.locId}(${loc.locName ?? "无名称"}) 坐标=(${loc.player?.x ?? "无"}, ${loc.player?.z ?? "无"}) 联机=${loc.remote ? "是" : "否"} 视角前存档位置已记录`);
      });

      await test.step("A 组 RN-1127-0076 已有档进入续档首页并显示出发入口", async () => {
        if (!baselineOk) {
          markRowFailed(testInfo, ROW_0076, "scene", `上次地点归一失败（${summary.setup.motel?.reason ?? summary.setup.motel?.stage ?? "unknown"}）`);
          markRowFailed(testInfo, ROW_0077, "scene", `上次地点归一失败（${summary.setup.motel?.reason ?? summary.setup.motel?.stage ?? "unknown"}）`);
          return;
        }
        const nav = await gotoBareEntryAndRead(page, bareUrl, { timeoutMs: 60_000 });
        const state = nav.state ?? await readResumeHomeState(page);
        summary.observed.resumeHome = { url: bareUrl, finalHref: state.href, screenKind: state.screenKind, panels: state.panels, resumeHome: state.resumeHome, errorText: state.onboard?.errorText ?? "", fatalText: state.fatalText ?? "" };
        if (!nav.ok || state.screenKind === "fatal") {
          const why = state.screenKind === "fatal" ? `裸入口致命错误（${state.fatalText || "未知"}）` : `裸入口屏幕未就绪（${nav.reason ?? state.screenKind ?? "unknown"}）`;
          markRowFailed(testInfo, ROW_0076, "scene", why);
          markRowFailed(testInfo, ROW_0077, "scene", why);
          return;
        }
        if (!state.resumeHome?.homeVisible) {
          const why = `重载裸入口后未出现续档首页（屏幕=${state.screenKind}；panels=${(state.panels ?? []).join("/") || "无"}）`;
          markRowFailed(testInfo, ROW_0076, "state", why);
          markRowFailed(testInfo, ROW_0077, "state", why);
          return;
        }
        await shot(page, testInfo, "01-resume-home.png", "已有档续档首页（主菜单 home + 出发入口）");
        const problems = [];
        const home = state.resumeHome;
        if (home.runBtn?.visible !== true) problems.push("续档首页「出发」按钮不可见");
        // 产品口径：contestLobby（已有档续档首页）按钮文案取 lobbyProgress(server).primary（realm-ui/lobbyProgress.ts:5-7）：有州服「继续比赛」/无州服「返回红名号」；保留「出发」兼容。
        if (!/出发|继续比赛|返回红名号/.test(String(home.runBtn?.text ?? ""))) problems.push(`续档首页出发按钮文案不含「出发/继续比赛/返回红名号」（实际=${home.runBtn?.text ?? "无"}）`);
        if (!home.hasAuthority) problems.push(`续档首页缺少「红名热度」项（nav=${home.navLabels.join("/") || "无"}）`);
        if (!home.hasCodex) problems.push(`续档首页缺少「图鉴/玩法指南」项（nav=${home.navLabels.join("/") || "无"}）`);
        rows[ROW_0076] = {
          status: "executed",
          homeShown: true,
          finalHref: state.href,
          panels: state.panels,
          homeInOnboardPanel: home.homeInOnboardPanel,
          homeInMainMenuPanel: home.homeInMainMenuPanel,
          navItems: home.navItems,
          navLabels: home.navLabels,
          runBtn: home.runBtn,
          runDestination: home.runDestination,
          lifetimeText: home.lifetimeText,
          problems,
          csvDiffNote: "当前产品无独立「续档首页」面板：裸入口已有档时以 onlineOnboard{contestLobby} 内的主菜单 home（main-menu-view：红名热度/外观定制/商城/玩法指南/设置/退出 + 出发入口）呈现（net/realmClient.ts:2080-2090；ui/panels/servers.ts:423-443）；已有档 contestLobby 下按钮文案为 lobbyProgress(server).primary=「继续比赛」（有州服）或「返回红名号」（无州服）（realm-ui/lobbyProgress.ts:5-7；servers.ts:435-439），非旧文档「出发」；按源码记录实际显示的续档项与出发入口，不硬断言文档未列明菜单项",
          sourceMap: "net/realmClient.ts:2080-2090；ui/panels/servers.ts:400-443；realm-ui/lobbyProgress.ts:5-7；ui-components/web/launch/main-menu-view/index.ts:109-118,238-250,314-320",
          visualEvidence: ["screenshot:01-resume-home.png"],
        };
        addStep(testInfo, "0076 已有档进入续档首页并显示出发入口", problems.length ? "failed" : "passed",
          `裸入口=${bareUrl} 最终地址=${state.pathname ?? "无"}${state.search ?? ""} 屏幕=${state.screenKind} 续档首页=${home.homeVisible ? "可见" : "不可见"} 面板=${(state.panels ?? []).join("/") || "无"} 续档项=${home.navLabels.join("/") || "无"} 出发=${home.runBtn?.visible ? `可见(${home.runBtn.text})` : "不可见"} 去向=${home.runDestination || "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("B 组 RN-1127-0077 续档点出发回到上次地点", async () => {
        if (rows[ROW_0076]?.status !== "executed" || !rows[ROW_0076]?.homeShown) {
          if (rows[ROW_0077]?.status !== "failed") markRowFailed(testInfo, ROW_0077, "state", `续档首页未就绪（0076=${rows[ROW_0076]?.status ?? "pending"}）`);
          return;
        }
        const beforeLoc = baseline;
        const before = { locId: beforeLoc.locId, locName: beforeLoc.locName, player: beforeLoc.player ? { x: beforeLoc.player.x, z: beforeLoc.player.z } : null };
        const click = await clickHomeRun(page);
        if (!click.ok) {
          markRowFailed(testInfo, ROW_0077, "input", `真实点击续档首页「出发」未命中（${click.reason ?? "unknown"}）`);
          return;
        }
        let loadingSeen = false;
        const loadProbe = await pollUntil(() => readGameLocation(page), (s) => Boolean(s?.loadingVisible === true), { timeoutMs: 8_000, pollMs: 120, label: "resume-loading", log: false }).catch(() => ({ ok: false }));
        loadingSeen = loadProbe.ok === true;
        const arrived = await waitGameLocation(page, "motel", { timeoutMs: 90_000 });
        const after = arrived.state ?? await readGameLocation(page);
        await shot(page, testInfo, "02-resume-arrived.png", `续档出发后场景=${after.locName || after.locId || "未就绪"}`);
        const problems = [];
        const dist = before.player && after.player ? distance2d(before.player, after.player) : null;
        const locationMatched = after.locId === "motel";
        const nearEnough = dist !== null && dist <= NEAR_LIMIT_M;
        if (!arrived.ok) problems.push(`点击出发后未回到火烈鸟礁 motel（${arrived.reason ?? "unknown"}）`);
        else if (!locationMatched) problems.push(`落点场景=${after.locId ?? "无"}（期望 motel 火烈鸟礁）`);
        if (!after.playerReady) problems.push("落点玩家坐标未就绪");
        if (dist === null) problems.push("未能计算落点与上次位置距离（坐标缺失）");
        else if (!nearEnough) problems.push(`落点距离上次位置 ${dist} 米（超过 ${NEAR_LIMIT_M} 米阈值，非上次位置附近）`);
        summary.observed.resumeArrive = { clicked: click.ok, loadingSeen, before, after: { locId: after.locId, locName: after.locName, locKind: after.locKind, player: after.player, playerReady: after.playerReady, panels: after.panels, href: after.href }, distanceM: dist };
        summary.limitations.push(`0077 续档落点：上次地点 ${before.locName || before.locId}（${before.player?.x ?? "?"}, ${before.player?.z ?? "?"}）→ 点击出发后 ${after.locId}(${after.locName ?? "无名称"})（${after.player?.x ?? "?"}, ${after.player?.z ?? "?"}），距离 ${dist ?? "未知"} 米（阈值 ≤${NEAR_LIMIT_M} 米）；加载页出现=${loadingSeen ? "是" : "否（采样窗口内未见）"}`);
        rows[ROW_0077] = {
          status: "executed",
          clicked: true,
          loadingSeen,
          before,
          after: { locId: after.locId, locName: after.locName, locKind: after.locKind, player: after.player, playerReady: after.playerReady, panels: after.panels, href: after.href },
          distanceM: dist,
          locationMatched,
          nearEnough,
          problems,
          sourceMap: "net/realmClient.ts:1990-1999,2135-2180,2243-2255；core/systems/travel.ts:194（motel=REEF_CAY_NAME 火烈鸟礁）；env-init.mjs#initTestEnv",
          visualEvidence: ["screenshot:02-resume-arrived.png"],
        };
        addStep(testInfo, "0077 续档点出发回到上次地点", problems.length ? "failed" : "passed",
          `上次地点=${before.locName || before.locId}(${before.player?.x ?? "?"}, ${before.player?.z ?? "?"}) 点击出发=${click.ok ? "成功" : "失败"} 加载页=${loadingSeen ? "出现" : "采样未见"} 落点=${after.locId ?? "无"}(${after.locName ?? "无名称"})(${after.player?.x ?? "?"}, ${after.player?.z ?? "?"}) 距离=${dist ?? "无"} 米 位置匹配=${locationMatched ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("C 组 RN-1127-0078 无存档时续档首页只剩出发", async () => {
        const opened = await openIsolatedGame(browser, { url: bareUrl, timeoutMs: 45_000 });
        iso = opened.ok ? { context: opened.context, page: opened.page } : { context: opened.context, page: null };
        if (!opened.ok || !opened.page) {
          markRowFailed(testInfo, ROW_0078, "scene", `隔离 incognito 页面打开裸入口失败（${opened.reason ?? "unknown"}）`);
          return;
        }
        const ipage = opened.page;
        const stores = await ipage.evaluate(() => {
          const ls = [];
          const ss = [];
          try { for (let i = 0; i < localStorage.length; i += 1) ls.push(localStorage.key(i)); } catch { /* ignore */ }
          try { for (let i = 0; i < sessionStorage.length; i += 1) ss.push(sessionStorage.key(i)); } catch { /* ignore */ }
          return { localKeys: ls.slice(0, 30), sessionKeys: ss.slice(0, 30), localCount: ls.length, sessionCount: ss.length };
        }).catch(() => ({ localKeys: [], sessionKeys: [], localCount: -1, sessionCount: -1 }));
        const wait0 = await waitEntryScreen(ipage, { timeoutMs: 60_000, label: "g5-nosave-entry" });
        const landing = wait0.state ?? await readResumeHomeState(ipage);
        if (!wait0.ok || landing.screenKind === "fatal") {
          markRowFailed(testInfo, ROW_0078, "scene", landing.screenKind === "fatal" ? `入口页致命错误（${landing.fatalText || "未知"}）` : `入口屏幕未就绪（${wait0.reason ?? landing.screenKind ?? "unknown"}）`);
          return;
        }
        const problems = [];
        let state = landing;
        let pathNote = `首次打开屏幕=${landing.screenKind}`;
        let landingNav = landing.mainMenu?.navLabels ?? [];
        if (state.screenKind === "sign-in") {
          summary.limitations.push("无存档（全新浏览器档）在 realm 构建首次打开显示登录表单（onlineOnboard{realmSignIn}；net/realmClient.ts:1638-1660），而非旧 CSV 的「停在主菜单」；rn-test 发布构建默认 backend=realm（backend/factory.ts:14-23）且新号 /api/realm/login 返回 require_activation=true（无邀请码不可激活，lobby/session.go:340-353 40014；Admin 无 player.invite.write/player.account.write），按 ROW-311 同口径回退产品 legacy 非 realm 联机入口 ?online&backend=local&desktop=1&pcUi=pc（main.ts:264,1148-1149,1206-1220）验证全新档主菜单→点出发→建角页");
          const legacyUrl = legacyOnlineEntryUrl();
          let navErr = null;
          await ipage.goto(legacyUrl, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch((e) => { navErr = String(e?.message ?? e).slice(0, 140); });
          if (navErr) {
            markRowFailed(testInfo, ROW_0078, "scene", `legacy 联机入口跳转失败（${navErr}）`);
            return;
          }
          const legacyWait = await waitEntryScreen(ipage, { timeoutMs: 60_000, accept: (s) => Boolean(s && ["main-menu", "onboard", "sign-in", "fatal"].includes(s.screenKind)), label: "g5-nosave-legacy-entry" });
          state = legacyWait.state ?? await readResumeHomeState(ipage);
          pathNote += ` → legacy联机入口屏幕=${state.screenKind}`;
        }
        if (state.screenKind === "main-menu") {
          landingNav = state.mainMenu?.navLabels ?? [];
          pathNote += `（主菜单 nav=${landingNav.join("/") || "无"} 出发=${landing.mainMenu?.runBtn?.visible ? landing.mainMenu.runBtn.text : "不可见"}）`;
          const click = await clickHomeRun(ipage);
          if (!click.ok) {
            markRowFailed(testInfo, ROW_0078, "input", `真实点击主菜单「出发」未命中（${click.reason ?? "unknown"}）`);
            return;
          }
          const nextWait = await waitEntryScreen(ipage, { timeoutMs: 30_000, accept: (s) => Boolean(s && ["onboard", "sign-in", "fatal", "main-menu"].includes(s.screenKind)), label: "g5-nosave-after-run" });
          state = nextWait.state ?? await readEntryScreen(ipage);
          pathNote += ` → 点击出发后屏幕=${state.screenKind}`;
        }
        if (state.screenKind === "sign-in") {
          const ob = await openOnboardWithDisposableAccount(ipage, bareUrl, { timeoutMs: 45_000 });
          summary.observed.noSaveAccount = { ok: ob.ok, stage: ob.stage, reason: ob.reason ?? null, profile: ob.profile ?? null, tagPrefix: ob.tagPrefix ?? null };
          if (!ob.ok) {
            const kind = ["account", "inject", "profile"].includes(ob.stage) ? "state" : "scene";
            markRowFailed(testInfo, ROW_0078, kind, `一次性 dev 账号会话进入新档建角页失败（stage=${ob.stage} reason=${ob.reason ?? "unknown"}）`);
            return;
          }
          state = ob.state ?? await waitEntryScreen(ipage, { timeoutMs: 20_000, label: "g5-nosave-onboard" }).then((w) => w.state ?? readResumeHomeState(ipage));
          pathNote += ` → 一次性账号会话重进裸入口后屏幕=${state.screenKind}`;
        }
        const finalState = await readResumeHomeState(ipage);
        if (finalState.screenKind) state = finalState;
        await shot(ipage, testInfo, "03-no-save-onboard.png", `无存档新档界面（${state.screenKind}）`);
        const ob = state.onboard ?? {};
        const homeShown = state.resumeHome?.homeVisible === true || state.mainMenu?.visible === true;
        const navLabels = state.mainMenu?.navLabels ?? [];
        const noResumeNav = !navLabels.some((l) => /红名热度|图鉴|玩法指南/.test(l));
        if (state.screenKind !== "onboard") problems.push(`无存档路径最终未进入建角页（屏幕=${state.screenKind}；路径=${pathNote}）`);
        else {
          if (ob.viewVisible !== true) problems.push("建角页 profile-onboard-view 不可见");
          if (ob.callsignVisible !== true) problems.push("建角页角色代号输入不可见");
          if (ob.runBtn?.visible !== true) problems.push("建角页「出发」按钮不可见");
        }
        if (homeShown) problems.push("无存档时显示了续档首页/主菜单 home（应进入建角页而非续档首页）");
        if (!noResumeNav) problems.push(`无存档界面出现续档项：${navLabels.join("/")}`);
        rows[ROW_0078] = {
          status: "executed",
          onboardReached: state.screenKind === "onboard",
          homeShown,
          noResumeNav,
          freshStore: stores,
          landingKind: landing.screenKind,
          landingNav,
          pathNote,
          finalScreen: { screenKind: state.screenKind, href: state.href, panels: state.panels, navLabels, labels: ob.labels ?? [], callsignVisible: ob.callsignVisible === true, runBtn: ob.runBtn ?? null, regionGroupPresent: ob.regionGroupPresent === true, secondaryLink: ob.secondaryLink ?? null },
          limitations: summary.limitations.filter((x) => /无存档|realm 构建/.test(x)),
          problems,
          sourceMap: "net/realmClient.ts:350-358,1638-1660,1972-1986；ui/panels/servers.ts:665-745,771-800；main.ts:1148-1149,1206-1220",
          visualEvidence: ["screenshot:03-no-save-onboard.png"],
        };
        addStep(testInfo, "0078 无存档时续档首页只剩出发", problems.length ? "failed" : "passed",
          `全新档存储键数=${stores.localCount}/${stores.sessionCount} 落地屏幕=${landing.screenKind} 路径=${pathNote} 最终屏幕=${state.screenKind} 建角页=${ob.viewVisible ? "可见" : "不可见"} 角色代号=${ob.callsignVisible ? "可见" : "不可见"} 续档首页=${homeShown ? "出现" : "未出现"} 续档项=${navLabels.join("/") || "无"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (iso?.context) await closeIsolated(iso.context).catch(() => undefined);
        if (!page.isClosed()) {
          const cur = await readGameLocation(page).catch(() => null);
          if (cur && cur.locId !== "motel") {
            const back = await initTestEnv(page, "motel", { force: false, ensureOnFoot: false, testInfo, why: `${CASE_ID}:cleanup` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            summary.cleanup.restore = { attempted: true, ok: back.ok === true, reason: back.reason ?? null, fromLoc: cur.locId ?? null };
          } else {
            summary.cleanup.restore = { attempted: false, already: true, locId: cur?.locId ?? null };
          }
          await shot(page, testInfo, "99-restored.png", "收尾：lane 页恢复火烈鸟礁就绪").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        summary.cleanup = { ...(summary.cleanup ?? {}), contextClosed: true };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0076]?.status === "executed") {
      expect(rows[ROW_0076].problems, `0076 续档首页问题：${(rows[ROW_0076].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0076].homeShown, "0076 应进入已有档续档首页（main-menu-view）").toBe(true);
    }
    if (rows[ROW_0077]?.status === "executed") {
      expect(rows[ROW_0077].problems, `0077 续档出发回上次地点问题：${(rows[ROW_0077].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0077].locationMatched, "0077 续档出发后应回到火烈鸟礁 motel").toBe(true);
      expect(rows[ROW_0077].nearEnough, "0077 落点应在火烈鸟礁上次位置附近（≤30 米）").toBe(true);
    }
    if (rows[ROW_0078]?.status === "executed") {
      expect(rows[ROW_0078].problems, `0078 无存档新档问题：${(rows[ROW_0078].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0078].onboardReached, "0078 无存档点出发应进入建角页").toBe(true);
      expect(rows[ROW_0078].homeShown, "0078 无存档不应出现续档首页").toBe(false);
    }

    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0076]?.status ?? "", "0076 应实际执行").toBe("executed");
    expect(rows[ROW_0077]?.status ?? "", "0077 应实际执行").toBe("executed");
    expect(rows[ROW_0078]?.status ?? "", "0078 应实际执行").toBe("executed");
    expect(unmetRows, "三行业务均应执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
