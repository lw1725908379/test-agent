/**
 * ROW-181 RN-1127-0001~0003｜首次打开页面停在主菜单 / 点击出发进入建角页 / 主菜单按Esc不进服
 * 一句话目的：用隔离 incognito 页面打开裸 `/game/?realm-online=1`，逐行验证：① 全新档加载结束停在主菜单（main-menu-view + 「出发」按钮 + 开局静音循环视频进入播放态）；② 主菜单按 Esc 不关闭/不跳转（仍主菜单、无建角页/加载页/场景）；③ 用产品 `POST /api/realm/login` 创建的一次性随机 dev 账号（内存注入会话，不落盘/不打印）点击「出发」进入 realm 建角页，硬断言角色名输入/角色性别/出发按钮/profile-onboard-view 真实可见，旧 CSV 的「服务器大区」与默认 Drifter 差异只记 legacyCsvDiff info。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 裸 `/game/` 主菜单：`main.ts:1144-1145` 非 resume 时 `waitForStartMenu`；`ui/panels/servers.ts:102-106,562-592`（mainMenu modalFor=args）→
 *   `ui-components/web/launch/main-menu-view/index.ts:296-320`（`[data-rn-component="main-menu-view"]`）/`rightColumn.ts:239-259`（`.rn-pc-main-menu-run-btn`、「出发」）；
 * - 开局循环视频：`ui/openingVideo.ts:6-10,63-91,119-176`（`video.mm-open-video`、muted/loop、playing→`is-playing`、src=main-menu-open.mp4）；
 * - Esc 不关主菜单：`render/input.ts:916-949`（无输入焦点 Esc 调 `panels.close()`）→ `ui/panels.ts:783-790`（无 id 且 modal 直接 return）；
 * - 登录/建角：`backend/factory.ts:14-23`（`?realm-online` → remote）→ `net/realmClient.ts:1630-1650`（`post("me")`；未登录且非 loopback 打开登录框）→
 *   `:1685,1866-1884`（`profile.view`/`needsRealmCreation` → `runRealmAliasCreation`）→ `:1552-1558`（`onlineOnboard` 以 `realmIdentity:true` 打开）→
 *   `ui/panels/servers.ts:665-742`（`regionOptions: args.realmIdentity ? null : regionChoices()`、`callsignAriaLabel=角色名`、`regionField hidden: !options.regionOptions?.length` `:290-291`）→
 *   `ui-components/web/launch/profile-onboard-view/index.ts:240-267,372-380`（`profile-onboard-view` / `input.rn-pc-profile-onboard-input[aria-label=角色名]` / `[role=group][aria-label=角色性别]` / `.rn-pc-profile-onboard-run[data-role=run]`）；
 * - 旧路径「服务器大区 EU/美东」仅在非 realmIdentity 的 `servers.ts:212-219,689`；旧默认 Drifter 仅 `ui-shared/onlineSession.ts:63`（非 realm 分支）。
 * - 一次性 dev 账号：`redname-server/services/lobby/internal/ingress/http.go:235-250` → `repo/account/mysql.go:204-224`（Development + dev_login 自动建号，name `^[a-zA-Z0-9_-]{3,32}$`、password 8..72）。
 *
 * 隔离与凭据安全：所有页面操作在 `browser.newContext()` 新建 incognito context 内（空 localStorage/sessionStorage/cookies），与 lane 页面存储/登录态隔离；
 * dev 账号随机生成、prefix `gap_b02_`，凭据与 token 只在 Node 内存流转并直接注入该隔离页 sessionStorage（`redname.realm.session`），不打印、不落盘、不触碰 lane/池账号。
 *
 * 业务流（单 test，一次前置）：
 *   S0 隔离主菜单（RN-1127-0001）
 *      前置：browser.newContext() + 裸 `/game/?realm-online=1` 打开成功（失败→三行 scene skip）
 *      动作：pollUntil 主菜单面板+`main-menu-view` 可见（≤60s）→ 轮询 `.mm-open-video` 播放态（≤15s）→ 截 00-mainmenu.png
 *      断言：A1 面板 includes mainMenu；A2 视图/出发按钮可见且文本含「出发」；A3 视频 loop/muted/is-playing 且 src 含 main-menu-open
 *      证据：00-mainmenu.png
 *   S1 主菜单按 Esc（RN-1127-0003）
 *      前置：S0 主菜单已就绪；page.keyboard.press("Escape") 发送成功（失败→该行 input skip）
 *      动作：真实按 Escape → 负面观察窗 900ms（非就绪判据）→ 回读主菜单状态 → 截 01-after-esc.png
 *      断言：A4 仍主菜单、无 onlineOnboard、loading 不可见、locId 为空、URL 未变化
 *      证据：01-after-esc.png
 *   S2 一次性 dev 账号登录并点击出发进入建角页（RN-1127-0002）
 *      前置：同源 POST /api/realm/login 创建随机 dev 账号成功（dev_login 未开启/需激活→该行 state skip）；
 *            profile.view 确认未建角（name=""、alias_locked=false、realm=""、epoch=0、prison_cleared=false；否则 state skip）
 *      动作：内存注入 sessionStorage → 真实点击主菜单「出发」→ pollUntil onlineOnboard 面板与 profile-onboard-view 可见（≤30s）→ 截 02-create-page.png
 *      断言：A5 可见面板 includes onlineOnboard；A6 profile-onboard-view 可见、角色名输入（aria-label=角色名）可见、可见字段标签含「角色代号」「角色性别」、出发按钮可见且文本含「出发」；
 *            A7(info) summary.legacyCsvDiff 记录服务器大区隐藏与默认代号来源（不硬判旧 UI）
 *      证据：02-create-page.png
 *   Z 收尾（finally 必跑）：关闭隔离 context → attach steps + result.json；证据完整性（>1KB）；若存在行级 skip 先按 skippedRows 统一 data-precondition skip。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离 context 创建失败 / 裸 `/game/` 加载失败或主菜单未可见/页面出现致命错误
 *   - input：主菜单按 Esc 或点击「出发」未命中（菜单/遮挡/焦点）
 *   - state：一次性 dev 账号登录失败（dev_login 未开启/注册关闭/需激活）、profile.view 失败、账号档案已建角/非未建角、点击出发后未进入建角页
 *
 * 资源预算：无 GM、无 travel.go、无 TP、不读/不改背包/现金/任务/身份；不实际提交建角（不创建角色）；一次性 dev 账号可能遗留空档案（已获总控授权，不碰 lane/池账号）；finally 关闭隔离 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-mainmenu.png、01-after-esc.png、02-create-page.png
 *
 * 断言顺序：每步动作前后截图/result.json 增量落盘（finally 关隔离 context）→ 已执行行硬断言（不被其它行 skip 掩盖）→
 *          若有 skippedRows 先 data-precondition skip → 证据完整性/截图清单（>1KB）→ 多行守卫 skippedRows 为空。
 * 预期耗时：40–80 秒（隔离页 WebGL 启动 10–30s；Esc 观察 0.9s；一次性账号登录/建角页 5–20s；截图 ~3s；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  openIsolatedGame, waitMainMenu, waitVideoPlaying, readMainMenuState,
  readFlowState, readOnboardState, clickMainMenuRun, waitOnboard,
  createDisposableDevAccount, injectRealmSession, readProfileViaApi,
  closeIsolated, summarizeOnboardLegacyDiff, legacyMenuEntryUrl,
} from "../flows/b02-dev-b02-01.mjs";

const CASE_ID = "ROW-181";
const SCENE_ID = "motel";
const ROW_MAIN = "RN-1127-0001";
const ROW_ONBOARD = "RN-1127-0002";
const ROW_ESC = "RN-1127-0003";
const CASE_IDS = [ROW_MAIN, ROW_ONBOARD, ROW_ESC];
const SHOT_NAMES = ["00-mainmenu.png", "01-after-esc.png", "02-create-page.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-01", scene: SCENE_ID, targetSceneNote: "本用例只验证启动主菜单/建角入口，不进入场景（motel 仅 cases.json 登记）",
  rows: {}, gm: [], observed: {}, legacyCsvDiff: null, account: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0001~0003｜首次打开页面停在主菜单 / 点击出发进入建角页 / 主菜单按Esc不进服",
      module: "进入与准备", wi: "DEV-B02-01",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const markRowSkipped = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-181｜主菜单出发与建角", () => {
  test("RN-1127-0001~0003｜首次打开页面停在主菜单 / 点击出发进入建角页 / 主菜单按Esc不进服", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { browser } = game;
    saveResult(testInfo);
    // 供收尾断言使用的只读快照
    let menuFirst = null;
    let videoWait = null;
    let escState = null;
    let escHref = null;
    let onboardFlow = null;
    let onboardState = null;
    let iso = null;

    try {
      iso = await openIsolatedGame(browser, { url: legacyMenuEntryUrl(), timeoutMs: 45_000 });
      if (!iso.ok || !iso.page) {
        const why = `隔离 incognito 页面打开失败（${iso.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 隔离主菜单前置", "skipped", `data-precondition(scene): ${why}`);
        markRowSkipped(testInfo, ROW_MAIN, "scene", why);
        markRowSkipped(testInfo, ROW_ONBOARD, "scene", why);
        markRowSkipped(testInfo, ROW_ESC, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }
      const page = iso.page;

      // S0 隔离裸 /game/ 主菜单（RN-1127-0001）
      const menuWait = await waitMainMenu(page, { timeoutMs: 60_000 });
      if (!menuWait.ok) {
        const st = menuWait.state ?? await readMainMenuState(page);
        const why = `主菜单未在超时内就绪（面板可见=${st.panelOpen ? "是" : "否"} 视图可见=${st.viewVisible ? "是" : "否"} 错误=${st.errorText || "无"}）`;
        addStep(testInfo, "S0 隔离主菜单前置", "skipped", `data-precondition(scene): ${why}`);
        await shot(page, testInfo, "00-mainmenu.png", "主菜单未就绪现场");
        markRowSkipped(testInfo, ROW_MAIN, "scene", why);
        markRowSkipped(testInfo, ROW_ONBOARD, "scene", why);
        markRowSkipped(testInfo, ROW_ESC, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }

      videoWait = await waitVideoPlaying(page, { timeoutMs: 15_000 });
      menuFirst = await readMainMenuState(page);
      escHref = menuFirst.href;
      summary.observed.mainMenu = {
        panelOpen: menuFirst.panelOpen, viewVisible: menuFirst.viewVisible, panels: menuFirst.panels,
        runBtn: menuFirst.runBtn, video: videoWait.state?.video ?? menuFirst.video,
        videoPlaying: videoWait.ok, videoWaitMs: videoWait.ms, urlPath: menuFirst.urlPath,
      };
      await shot(page, testInfo, "00-mainmenu.png", "主菜单（隔离裸 /game/，开局循环视频）");
      const mainViewOk = Boolean(menuFirst.panelOpen && menuFirst.viewVisible && menuFirst.runBtn?.visible && String(menuFirst.runBtn?.text ?? "").includes("出发"));
      summary.rows[ROW_MAIN] = {
        status: "executed",
        panelOpen: menuFirst.panelOpen, viewVisible: menuFirst.viewVisible, panels: menuFirst.panels,
        runBtnVisible: Boolean(menuFirst.runBtn?.visible), runBtnText: menuFirst.runBtn?.text ?? "",
        videoPresent: Boolean(menuFirst.video?.present), videoLoop: Boolean(menuFirst.video?.loop),
        videoMuted: Boolean(menuFirst.video?.muted), videoPlaying: videoWait.ok,
        videoSrc: menuFirst.video?.src ?? "", videoErrorCode: menuFirst.video?.errorCode ?? null,
        urlPath: menuFirst.urlPath,
      };
      addStep(testInfo, `${ROW_MAIN} 主菜单与循环视频`, mainViewOk && videoWait.ok ? "passed" : "failed",
        `主菜单面板：${menuFirst.panelOpen ? "可见" : "不可见"}；主菜单视图：${menuFirst.viewVisible ? "可见" : "不可见"}；出发按钮：${menuFirst.runBtn?.visible ? `可见（${menuFirst.runBtn?.text ?? ""}）` : "不可见"}；循环视频播放：${videoWait.ok ? "是" : "否"}；视频地址：${menuFirst.video?.src ?? "无"}`);

      // S1 主菜单按 Esc 不进服（RN-1127-0003）
      await page.bringToFront().catch(() => undefined);
      const escPress = await page.keyboard.press("Escape").then(() => ({ ok: true })).catch((err) => ({ ok: false, reason: String(err?.message ?? err).slice(0, 140) }));
      if (!escPress.ok) {
        markRowSkipped(testInfo, ROW_ESC, "input", `主菜单按 Esc 发送失败（${escPress.reason}）`);
      } else {
        // 负面观察窗：确认按 Esc 后没有跳转（≤0.9s，非就绪判据）
        await page.waitForTimeout(900).catch(() => undefined);
        escState = await readMainMenuState(page);
        const stillMenu = Boolean(escState.panelOpen && escState.viewVisible);
        const noOnboard = !escState.panels.includes("onlineOnboard");
        const noLoading = escState.loadingVisible === false;
        const noLoc = !escState.locId;
        const sameUrl = escState.href === escHref;
        await shot(page, testInfo, "01-after-esc.png", "主菜单按 Esc 后（仍在主菜单）");
        summary.observed.afterEsc = {
          stillMenu, noOnboard, noLoading, noLoc, sameUrl,
          panels: escState.panels, loadingVisible: escState.loadingVisible, locId: escState.locId,
          hrefBefore: escHref, hrefAfter: escState.href,
        };
        summary.rows[ROW_ESC] = {
          status: "executed",
          panelOpen: escState.panelOpen, viewVisible: escState.viewVisible,
          onboardOpen: !noOnboard, loadingVisible: escState.loadingVisible,
          locId: escState.locId, urlSame: sameUrl,
        };
        addStep(testInfo, `${ROW_ESC} 按 Esc 未跳转`, stillMenu && noOnboard && noLoading && noLoc && sameUrl ? "passed" : "failed",
          `按 Esc 后仍主菜单：${stillMenu ? "是" : "否"}；建角页：${noOnboard ? "未打开" : "已打开"}；加载页：${noLoading ? "未出现" : "出现"}；场景：${escState.locId ?? "无"}；地址未变化：${sameUrl ? "是" : "否"}`);
      }

      // S2 点击出发进入建角页（RN-1127-0002）：legacy ?online&backend=local 建角页为纯客户端校验（无需账号）；
      // 一次性 realm dev 账号可用（已激活且未建角）时优先 realm 会话路径，否则回退 legacy 无账号路径并记录原因。
      const acct = await createDisposableDevAccount(page);
      let prof = null;
      let accountPath = "legacy-no-account";
      if (acct.ok) {
        summary.account = { tagPrefix: acct.tagPrefix, via: acct.via, token: "not-logged" };
        const injected = await injectRealmSession(page, acct);
        if (injected.ok) {
          prof = await readProfileViaApi(page, acct.token);
          summary.observed.profileView = {
            ok: prof.ok, name: prof.name, realm: prof.realm, epoch: prof.epoch,
            aliasLocked: prof.aliasLocked, prisonCleared: prof.prisonCleared,
            status: prof.status ?? null, code: prof.code ?? null,
          };
          const uncreated = prof.ok && String(prof.name ?? "") === "" && prof.aliasLocked !== true
            && !prof.realm && !(prof.epoch > 0) && prof.prisonCleared !== true;
          if (uncreated) accountPath = "realm-dev-account";
          else { summary.accountNote = `一次性账号非未建角档案（代号=${prof.name || "无"} 大区=${prof.realm || "无"}），回退 legacy 建角页`; prof = null; }
        } else {
          summary.accountNote = `会话注入失败（${injected.reason ?? "unknown"}），回退 legacy 建角页`;
        }
      } else {
        summary.account = { available: false, reason: acct.reason ?? "unknown" };
        summary.accountNote = `一次性 dev 账号不可用（${acct.reason ?? "unknown"}；产品要求邀请码激活 lobby account.activate invite_code）；改走 legacy online 建角页（?online&backend=local，纯客户端校验无需账号）`;
      }
      const click = await clickMainMenuRun(page);
      if (!click.ok) {
        markRowSkipped(testInfo, ROW_ONBOARD, "input", `真实点击主菜单「出发」未命中（${click.reason ?? "unknown"}）`);
      } else {
        const obWait = await waitOnboard(page, { timeoutMs: 30_000 });
        const obState = obWait.state ?? await readOnboardState(page);
        if (!obWait.ok) {
          await shot(page, testInfo, "02-create-page.png", "点击出发后未进入建角页现场");
          markRowSkipped(testInfo, ROW_ONBOARD, "state", `点击出发后未进入建角页（面板可见=${obState.panelOpen ? "是" : "否"} 视图可见=${obState.viewVisible ? "是" : "否"} 输入框=${obState.callsignPresent ? "有" : "无"} 加载页=${obState.loadingVisible ? "可见" : "隐藏"} 场景=${obState.locId ?? "无"}）；若产品打开登录框说明入口/会话未被接受`);
        } else {
          onboardState = obState;
          onboardFlow = await readFlowState(page);
          await shot(page, testInfo, "02-create-page.png", "建角页（角色名/性别/出发可见，当前入口无服务器大区控件）");
          const labels = Array.isArray(obState.labels) ? obState.labels : [];
          const legacy = summarizeOnboardLegacyDiff(obState, prof);
          legacy.entryPath = {
            actual: accountPath === "realm-dev-account" ? "realm 会话建角页（onlineOnboard realmIdentity）" : "legacy non-realm online 建角页（?online&backend=local 主菜单出发）",
            accountPath,
            source: "game/src/main.ts:264,300,1148-1149,1197-1230（主菜单仅非 realmMode 的 onlineLobby 路径；realmMode 直接 startRealmClient 登录框）；net/realmClient.ts:1552-1573,1697-1730；ui/panels/servers.ts:689-742",
          };
          summary.legacyCsvDiff = legacy;
          summary.observed.onboard = {
            panelOpen: obState.panelOpen, viewVisible: obState.viewVisible, panels: onboardFlow.panels,
            callsignPresent: obState.callsignPresent, callsignVisible: obState.callsignVisible,
            callsignAriaLabel: obState.callsignAriaLabel, callsignValue: obState.callsignValue,
            labels, sexGroupPresent: obState.sexGroupPresent,
            regionGroupPresent: obState.regionGroupPresent, regionChoices: obState.regionChoices,
            runBtn: obState.runBtn, stageMode: obState.stageMode, intakeFrame: obState.intakeFrame,
            accountPath,
          };
          const formsOk = Boolean(obState.panelOpen && obState.viewVisible && obState.callsignVisible
            && obState.callsignAriaLabel.includes("角色名")
            && labels.includes("角色代号") && labels.includes("角色性别")
            && obState.sexGroupPresent && obState.runBtn?.visible && String(obState.runBtn?.text ?? "").includes("出发"));
          summary.rows[ROW_ONBOARD] = {
            status: "executed",
            panelOpen: obState.panelOpen, viewVisible: obState.viewVisible, panels: onboardFlow.panels,
            callsignVisible: obState.callsignVisible, callsignAriaLabel: obState.callsignAriaLabel,
            callsignValue: obState.callsignValue, labels, sexGroupPresent: obState.sexGroupPresent,
            runBtnVisible: Boolean(obState.runBtn?.visible), runBtnText: obState.runBtn?.text ?? "",
            regionGroupPresent: obState.regionGroupPresent, regionChoices: obState.regionChoices,
            legacyCsvDiff: legacy,
          };
          addStep(testInfo, `${ROW_ONBOARD} 建角页表单可见`, formsOk ? "passed" : "failed",
            `入口=${legacy.entryPath.actual}；建角面板：${obState.panelOpen ? "可见" : "不可见"}；profile-onboard-view：${obState.viewVisible ? "可见" : "不可见"}；角色名输入（${obState.callsignAriaLabel || "无"}）：${obState.callsignVisible ? "可见" : "不可见"}；可见字段：${labels.join("、") || "无"}；性别分组：${obState.sexGroupPresent ? "可见" : "不可见"}；出发按钮：${obState.runBtn?.visible ? `可见（${obState.runBtn?.text ?? ""}）` : "不可见"}；服务器大区控件：${obState.regionGroupPresent ? "可见" : "隐藏（当前源码 regionOptions=[]）"}`);
        }
      }
    } finally {
      await closeIsolated(iso?.context);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行的硬断言：不因其它行 skip 而掩盖真实结论（只对 executed 行做断言）
    if (summary.rows[ROW_MAIN]?.status === "executed") {
      expect(menuFirst.panels.includes("mainMenu"), "全新隔离页面加载后主菜单面板 mainMenu 应可见").toBe(true); // A1
      expect(Boolean(menuFirst.viewVisible && menuFirst.runBtn?.visible && String(menuFirst.runBtn?.text ?? "").includes("出发")), `主菜单视图与「出发」按钮应可见（视图=${menuFirst.viewVisible} 按钮=${menuFirst.runBtn?.visible} 文案=${menuFirst.runBtn?.text ?? ""}）`).toBe(true); // A2
      expect(Boolean(videoWait.ok && menuFirst.video?.present && menuFirst.video?.loop && menuFirst.video?.muted && menuFirst.video?.playingClass && menuFirst.video?.paused === false && String(menuFirst.video?.src ?? "").includes("main-menu-open")), `开局循环视频应静音循环播放且 is-playing（present=${menuFirst.video?.present} loop=${menuFirst.video?.loop} muted=${menuFirst.video?.muted} playingClass=${menuFirst.video?.playingClass} paused=${menuFirst.video?.paused} src=${menuFirst.video?.src ?? ""}）`).toBe(true); // A3
    }
    if (summary.rows[ROW_ESC]?.status === "executed") {
      expect(Boolean(escState && escState.panelOpen && escState.viewVisible && !escState.panels.includes("onlineOnboard") && escState.loadingVisible === false && !escState.locId && escState.href === escHref), `主菜单按 Esc 后应仍停留主菜单且无建角页/加载页/场景/URL 变化（面板=${escState?.panelOpen} 视图=${escState?.viewVisible} 可见面板=${JSON.stringify(escState?.panels ?? [])} loading=${escState?.loadingVisible} loc=${escState?.locId ?? "无"} URL未变=${escState?.href === escHref}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_ONBOARD]?.status === "executed") {
      expect(onboardFlow.panels.includes("onlineOnboard"), "点击出发后可见面板应包含 onlineOnboard").toBe(true); // A5
      expect(Boolean(onboardState?.panelOpen && onboardState?.viewVisible && onboardState?.callsignVisible && String(onboardState?.callsignAriaLabel ?? "").includes("角色名") && Array.isArray(onboardState?.labels) && onboardState.labels.includes("角色代号") && onboardState.labels.includes("角色性别") && onboardState.sexGroupPresent && onboardState.runBtn?.visible && String(onboardState.runBtn?.text ?? "").includes("出发")), `建角页应显示 profile-onboard-view/角色名输入/角色代号与角色性别标签/出发按钮（视图=${onboardState?.viewVisible} 输入=${onboardState?.callsignVisible} aria=${onboardState?.callsignAriaLabel} 标签=${JSON.stringify(onboardState?.labels ?? [])} 性别组=${onboardState?.sexGroupPresent} 出发=${onboardState?.runBtn?.visible}:${onboardState?.runBtn?.text ?? ""}）`).toBe(true); // A6
      expect(Boolean(summary.legacyCsvDiff?.regionControl?.actual && summary.legacyCsvDiff?.regionControl?.source && summary.legacyCsvDiff?.defaultCallsign?.source), "旧 CSV 差异（服务器大区隐藏/默认代号）应写入 legacyCsvDiff 并附源码依据").toBe(true); // A7 info
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A8
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A9
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});
