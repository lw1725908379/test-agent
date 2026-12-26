/**
 * ROW-182 RN-1127-0004~0006｜主菜单刷新后回到主菜单 / 默认代号Drifter选EU后出发 / 自定义代号创建角色
 * 一句话目的：逐行验证：① 隔离页打开 legacy 联机入口（`/game/?online&backend=local&desktop=1&pcUi=pc`，当前产品唯一可见 PC 主菜单的路径）整页刷新（等价 F5）后仍回到主菜单且未自动进建角页/加载页；② 优先一次性 realm dev 账号，若被邀请码激活拦截（40014）则回退 legacy 无账号建角页：默认代号按入口口径（legacy=Drifter / realm=档案名(新档空)，旧 CSV「Drifter / 服务器大区 EU」写 legacyCsvDiff），输入 Drifter 后提交观察加载页/监狱船；③ 同路径新隔离页输入自定义代号 RedTester01 提交；提交后若产品落致命页（service-notice-modal，如 rn-test legacy /game-ws 未部署）则执行行 failed + blocker 证据（不放宽 prison 断言）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 刷新回主菜单：`main.ts:1144-1145`（裸启动重新 `waitForStartMenu`）→ `servers.ts:102-106,562-592`（mainMenu/main-menu-view）；`ui/panels.ts:783-790`（启动菜单 modal 不随 Esc 关闭）；
 *   `realmClient.ts:1866-1884`（仅认证后按 needsRealmCreation 打开 onlineOnboard）；F5 在 CDP 渲染进程不触发浏览器级刷新，使用等价 `page.reload()`；
 * - 建角页与默认代号：`realmClient.ts:1509-1595`（`runRealmAliasCreation`：candidate=v.name；`onlineOnboard{realmIdentity:true, defaultName}`）→ `:1698-1701`（`v.name=profile.name||sessionStorage nameKey||""`）；
 *   新档案默认 `alias=""`（`redname-server/services/lobby/internal/repo/realmstore/profile_progress.go:683`）；旧 Drifter 仅 `ui-shared/onlineSession.ts:63`；
 *   `servers.ts:665-742,290-291`（regionOptions=null → regionField hidden；角色名 aria-label=角色名、角色性别、出发按钮）→ `profile-onboard-view/index.ts:240-267`；
 * - 建角提交：`servers.ts:604-640`（submitCreate → checkCallsign → onSubmit）→ `realmClient.ts:1519-1573`（POST profile.alias + confirmIntakeStage 转场）→
 *   `:1976-1989,2115-2143`（intro prison 连接）→ `main.ts:1557,1663-1675`（showLoading/hideLoading）→ `core/locations/prison.ts:207-209`（kind=prison）→
 *   `ui-components/web/feedback/loading-screen/style.css:29-31`（`[data-location="prison"]` → ship.webp）；
 * - 昵称规则：`core/data/nickname.ts:9-31`（长度 3..24、拉丁字母/数字/空格、不可纯数字；Drifter / RedTester01 均合法）。
 * - 一次性 dev 账号：`redname-server/services/lobby/internal/ingress/http.go:235-250` → `repo/account/mysql.go:204-224`（Development + dev_login 自动建号）；凭据与 token 只在内存、注入隔离页 sessionStorage，不打印/不落盘/不碰 lane 池账号。
 *
 * 业务流（单 test，一次前置）：三行各自独立隔离 incognito context（行间互不共享档案状态），行末关闭 context。
 *   S0 RN-1127-0004 主菜单刷新
 *      前置：隔离页打开裸 `/game/?realm-online=1`，主菜单面板/main-menu-view 可见（失败→该行 scene skip）
 *      动作：截 00-mainmenu-before-refresh.png → page.reload() → 轮询主菜单恢复（≤60s）+ 短观察窗 → 截 01-after-refresh.png
 *      断言：A1 刷新后可见面板 includes mainMenu；A2 loading 不可见；A3 未进入建角页/场景且 URL 无 resume/realm-scene
 *      证据：00-mainmenu-before-refresh.png、01-after-refresh.png
 *   S1 RN-1127-0005 默认代号与有效代号 Drifter 进入加载页
 *      前置：隔离页 + 一次性 dev 账号 + 进入 realm 建角页成功，profile.view 确认未建角（否则 state/input/scene skip）
 *      动作：读默认输入值/profile → 截 02-onboard-default.png → 真实键盘输入 Drifter 并轮询回读 → 截 03-onboard-filled.png
 *            → 先安装页面侧 80ms 加载页采样器再真实点击出发（ACE/审核不可用退避重试 ≤4 次）→ 首次见加载页即截 04-loading.png
 *            → 轮询 locId=prison 且 loading 隐藏（≤120s）→ 截 05-prison.png
 *      断言：A4 默认代号等于档案名（新档案为空）；A5 输入后回读 Drifter；A6 加载页 data-location=prison；A7 加载页背景图匹配 ship.webp
 *      证据：02-onboard-default.png、03-onboard-filled.png、04-loading.png、05-prison.png
 *   S2 RN-1127-0006 自定义代号 RedTester01 创建角色并进入监狱船
 *      前置：新隔离页 + 新一次性 dev 账号进入建角页（否则 skip）
 *      动作：真实键盘输入 RedTester01 并回读 → 截 06-onboard-custom.png → 安装加载采样器后点出发 → 截 07-loading-custom.png
 *            → 轮询 locId=prison 且 loading 隐藏（≤120s）→ 截 08-prison-custom.png
 *      断言：A8 输入回读 RedTester01；A9 加载页 data-location=prison；A10 加载页背景图 ship.webp；A11 最终 locId=prison；A12 loading 隐藏
 *      证据：06-onboard-custom.png、07-loading-custom.png、08-prison-custom.png
 *   Z 收尾（finally 必跑）：每行关闭隔离 context；attach steps + result.json；已执行行硬断言不被其它行 skip 掩盖；
 *          存在行级 skip 先 data-precondition skip；证据完整性/清单（>1KB）与多行守卫 skippedRows 为空。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离 context 创建失败/主菜单未可见/加载后进入监狱船未就绪/刷新后页面无产品信号
 *   - input：真实点击主菜单出发或建角页出发未命中、键盘输入回读不一致、提交后未捕获到加载页可见样本
 *   - state：一次性 dev 账号登录失败（dev_login 未开启/注册关闭/需激活）、档案非未建角、点击出发未进入建角页、提交被 ACE 审核/内容安全持续拒绝
 *
 * 资源预算：无 GM、无 travel.go、无 TP、不读/不改背包/现金/任务/身份；本用例为 0005/0006 各创建 1 个一次性 dev 账号并提交建角（进入 intro 监狱，测试库侧遗留 2 个一次性角色，已获总控授权；不触碰 lane/池账号）；finally 关闭所有隔离 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-mainmenu-before-refresh.png、01-after-refresh.png、02-onboard-default.png、03-onboard-filled.png、04-loading.png、05-prison.png、
 *   06-onboard-custom.png、07-loading-custom.png、08-prison-custom.png
 *   （若某行前置不足被跳过，该行截图不产生，末尾整测 data-precondition skip）
 *
 * 断言顺序：已执行行硬断言（A1–A13）→ 若有 skippedRows 先 data-precondition skip → 证据完整性/截图清单（A14）→ 多行守卫 skippedRows 为空。
 * 预期耗时：2–4 分钟（0004 主菜单+刷新 15–30s；0005/0006 各建角+进监狱 40–90s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  openIsolatedGame, waitMainMenu, closeIsolated, fillCallsignAndVerify, prepareIsolatedOnboard, legacyMenuEntryUrl,
} from "../flows/b02-dev-b02-01.mjs";
import { reloadAndWaitMainMenu, submitOnboardAndObserve } from "../flows/b02-dev-b02-02.mjs";

const CASE_ID = "ROW-182";
const SCENE_ID = "motel";
const ROW_REFRESH = "RN-1127-0004";
const ROW_DRIFTER = "RN-1127-0005";
const ROW_CUSTOM = "RN-1127-0006";
const CASE_IDS = [ROW_REFRESH, ROW_DRIFTER, ROW_CUSTOM];
const SHOT_NAMES = [
  "00-mainmenu-before-refresh.png", "01-after-refresh.png",
  "02-onboard-default.png", "03-onboard-filled.png", "04-loading.png", "05-prison.png",
  "06-onboard-custom.png", "07-loading-custom.png", "08-prison-custom.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-02", scene: SCENE_ID, targetSceneNote: "本用例验证主菜单刷新与 realm 建角提交至 intro 监狱船（motel 仅 cases.json 登记）",
  rows: {}, gm: [], observed: { accounts: {} }, legacyCsvDiff: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0004~0006｜主菜单刷新后回到主菜单 / 默认代号Drifter选EU后出发 / 自定义代号创建角色",
      module: "进入与准备", wi: "DEV-B02-02",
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
const submitBrief = (r) => ({
  clickOk: r?.click?.ok === true, attempts: r?.attempts ?? 0,
  loadingSeen: r?.loadingSeen === true, loadingShotTaken: r?.loadingShotTaken === true,
  reached: r?.reached === true, completed: r?.completed === true, timeout: r?.timeout === true,
  errorText: r?.errorText ?? null, elapsedMs: r?.elapsedMs ?? null,
  loadingFirst: r?.loadingFirst ? {
    location: r.loadingFirst.location, backgroundImage: r.loadingFirst.backgroundImage,
    state: r.loadingFirst.state, logoAlt: r.loadingFirst.logoAlt ?? "",
  } : null,
  finalFlow: r?.finalFlow ? {
    locId: r.finalFlow.locId ?? null, loadingVisible: r.finalFlow.loadingVisible,
    fatalText: r.finalFlow.fatalText || "",
  } : null,
  samples: Array.isArray(r?.loadingSamples) ? r.loadingSamples.slice(0, 6) : [],
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-182｜主菜单刷新与建角提交", () => {
  test("RN-1127-0004~0006｜主菜单刷新后回到主菜单 / 默认代号Drifter选EU后出发 / 自定义代号创建角色", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { browser } = game;
    saveResult(testInfo);

    // 供收尾断言使用的只读快照
    let refreshBefore = null;
    let refreshResult = null;
    let prep5 = null;
    let default5 = null;
    let fill5 = null;
    let submit5 = null;
    let sample5 = null;
    let prep6 = null;
    let fill6 = null;
    let submit6 = null;
    let sample6 = null;

    // S0 RN-1127-0004：主菜单整页刷新
    let ctx4 = null;
    try {
      const iso = await openIsolatedGame(browser, { url: legacyMenuEntryUrl(), timeoutMs: 45_000 });
      ctx4 = iso.context;
      if (!iso.ok || !iso.page) {
        markRowSkipped(testInfo, ROW_REFRESH, "scene", `隔离 incognito 页面打开失败（${iso.reason ?? "unknown"}）`);
      } else {
        const page = iso.page;
        const menuWait = await waitMainMenu(page, { timeoutMs: 60_000 });
        if (!menuWait.ok) {
          const st = menuWait.state ?? null;
          markRowSkipped(testInfo, ROW_REFRESH, "scene", `刷新前主菜单未就绪（面板可见=${st?.panelOpen ? "是" : "否"} 视图可见=${st?.viewVisible ? "是" : "否"} 错误=${st?.errorText || "无"}）`);
        } else {
          refreshBefore = await readMenuViaWait(menuWait);
          await shot(page, testInfo, "00-mainmenu-before-refresh.png", "刷新前主菜单");
          refreshResult = await reloadAndWaitMainMenu(page, { timeoutMs: 60_000, settleMs: 800 });
          await shot(page, testInfo, "01-after-refresh.png", "刷新后回到主菜单");
          const af = refreshResult.after;
          const productSignal = Boolean(af && (af.panelOpen || af.viewVisible || (af.panels && af.panels.length) || af.loadingVisible || af.locId));
          summary.observed.refresh = {
            ok: refreshResult.ok, reloadError: refreshResult.reloadError ?? null, ms: refreshResult.ms ?? null,
            before: { panelOpen: refreshBefore.panelOpen, viewVisible: refreshBefore.viewVisible, href: refreshBefore.href, urlPath: refreshBefore.urlPath },
            after: af ? {
              panelOpen: af.panelOpen, viewVisible: af.viewVisible, panels: af.panels,
              loadingVisible: af.loadingVisible, locId: af.locId, href: af.href, urlPath: af.urlPath,
              errorText: af.errorText || "",
            } : null,
            flow: refreshResult.flow ? { downstream: refreshResult.flow.downstream, loadingVisible: refreshResult.flow.loadingVisible, locId: refreshResult.flow.locId } : null,
          };
          if (!refreshResult.ok && !productSignal) {
            markRowSkipped(testInfo, ROW_REFRESH, "scene", `刷新后主菜单未恢复且页面无产品状态信号（reloadError=${refreshResult.reloadError ?? "无"} after=${JSON.stringify({ panelOpen: af?.panelOpen, viewVisible: af?.viewVisible, panels: af?.panels ?? [], loadingVisible: af?.loadingVisible, locId: af?.locId ?? null, errorText: af?.errorText || "" }).slice(0, 260)}）`);
          } else {
            const sameUrl = Boolean(af && af.urlPath === refreshBefore.urlPath);
            const cleanUrl = Boolean(af && !/resume|realm-scene/.test(af.urlPath));
            const noOnboard = Boolean(af && !af.panels.includes("onlineOnboard"));
            summary.rows[ROW_REFRESH] = {
              status: "executed",
              panelOpen: af?.panelOpen === true, viewVisible: af?.viewVisible === true,
              panels: af?.panels ?? [], loadingVisible: af?.loadingVisible === true,
              locId: af?.locId ?? null, onboardOpen: !noOnboard, urlSame: sameUrl, urlClean: cleanUrl,
              urlPath: af?.urlPath ?? "", reloadOk: refreshResult.ok === true,
              downstream: refreshResult.flow?.downstream === true,
            };
            addStep(testInfo, `${ROW_REFRESH} 刷新后验证`,
              af && af.panelOpen && af.viewVisible && af.loadingVisible === false && !af.locId && noOnboard && sameUrl && cleanUrl ? "passed" : "failed",
              `刷新后主菜单面板：${af?.panelOpen ? "可见" : "不可见"}；视图：${af?.viewVisible ? "可见" : "不可见"}；可见面板：${JSON.stringify(af?.panels ?? [])}；加载页：${af?.loadingVisible ? "可见" : "隐藏"}；场景：${af?.locId ?? "无"}；地址未变化：${sameUrl ? "是" : "否"}；无续档参数：${cleanUrl ? "是" : "否"}`);
          }
        }
      }
    } finally {
      await closeIsolated(ctx4);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // S1 RN-1127-0005：默认代号（新档案为空）+ 输入 Drifter → 加载页（prison/ship.webp）
    let ctx5 = null;
    try {
      prep5 = await prepareIsolatedOnboard(browser, { menuTimeoutMs: 60_000, onboardTimeoutMs: 30_000, allowLegacyNoAccount: true });
      ctx5 = prep5.context;
      if (!prep5.ok) {
        if (prep5.page && prep5.stage === "onboard") {
          await shot(prep5.page, testInfo, "02-onboard-default.png", "点击出发后未进入建角页现场");
        }
        markRowSkipped(testInfo, ROW_DRIFTER, prep5.kind ?? "state", prep5.reason ?? "建角页前置未就绪");
      } else {
        const page = prep5.page;
        default5 = prep5.onboardState;
        summary.observed.accounts[ROW_DRIFTER] = { tagPrefix: prep5.tagPrefix, via: prep5.via, profile: prep5.profile, accountNote: prep5.accountNote ?? null };
        summary.legacyCsvDiff = prep5.legacyCsvDiff;
        summary.observed.onboard0005 = {
          via: prep5.via ?? null, accountNote: prep5.accountNote ?? null,
          panelOpen: default5.panelOpen, viewVisible: default5.viewVisible, panels: prep5.onboardFlow.panels,
          callsignValue: default5.callsignValue, callsignAriaLabel: default5.callsignAriaLabel,
          labels: default5.labels, sexGroupPresent: default5.sexGroupPresent,
          regionGroupPresent: default5.regionGroupPresent, runBtn: default5.runBtn,
          profile: prep5.profile, legacyCsvDiff: prep5.legacyCsvDiff,
        };
        await shot(page, testInfo, "02-onboard-default.png", "建角页默认输入（legacy 路径 Drifter / realm 路径空；大区控件已移除记 legacyCsvDiff）");
        fill5 = await fillCallsignAndVerify(page, "Drifter");
        await shot(page, testInfo, "03-onboard-filled.png", "建角页输入 Drifter 后");
        if (!fill5.ok) {
          markRowSkipped(testInfo, ROW_DRIFTER, "input", `真实键盘输入 Drifter 后回读不一致（${fill5.reason ?? "unknown"}）`);
        } else {
          submit5 = await submitOnboardAndObserve(page, {
            expectedLoc: "prison", timeoutMs: 120_000, requireLoc: true, maxErrorRetries: 4,
            onLoadingSample: async (ls) => {
              summary.observed.loading0005Callback = { location: ls.location, backgroundImage: ls.backgroundImage, state: ls.state ?? null };
              await shot(page, testInfo, "04-loading.png", "加载页（Drifter 提交后，prison → ship.webp）");
            },
          });
          sample5 = submit5.loadingFirst
            || (Array.isArray(submit5.loadingSamples) && submit5.loadingSamples[0])
            || null;
          summary.observed.submit0005 = submitBrief(submit5);
          const fatal5 = submit5.fatalText || submit5.finalFlow?.fatalText || "";
          if (!submit5.click?.ok) {
            markRowSkipped(testInfo, ROW_DRIFTER, "input", `点击建角页出发未命中（${submit5.click?.reason ?? "unknown"}）`);
          } else if (submit5.errorText) {
            markRowSkipped(testInfo, ROW_DRIFTER, "state", `建角提交被拒或审核暂不可用（${submit5.errorText}；尝试=${submit5.attempts}）`);
          } else if (!submit5.loadingSeen || !submit5.reached) {
            await shot(page, testInfo, "04-loading.png", fatal5 ? `建角提交后产品致命页（${fatal5.slice(0, 40)}）` : "建角提交后未进入监狱船现场");
            summary.rows[ROW_DRIFTER] = {
              status: "executed",
              defaultCallsign: default5.callsignValue, profileName: prep5.profile?.name ?? null,
              filledCallsign: fill5.state?.callsignValue ?? null,
              loadingLocation: sample5?.location ?? null, loadingBackground: sample5?.backgroundImage ?? null,
              loadingSeen: submit5.loadingSeen === true, reachedPrison: submit5.reached === true,
              finalLocId: submit5.finalFlow?.locId ?? null, finalLoadingVisible: submit5.finalFlow?.loadingVisible ?? null,
              attempts: submit5.attempts ?? 0, elapsedMs: submit5.elapsedMs ?? null,
              fatalText: fatal5, accountPath: prep5.via ?? "legacy-no-account",
              legacyCsvDiff: prep5.legacyCsvDiff,
              blocker: fatal5
                ? `产品致命页「${fatal5}」：${prep5.via === "legacy-no-account" ? "legacy 建角提交连 /game-ws（main.ts:1231-1234；rn-test /game-ws/ HTTP 404 只读探测 2026-12-18）" : "realm 建角需已激活账号（lobby session.go:340-353 40014；admin.proto:282-308 当前无 player.invite.write/player.account.write）"}`
                : "提交后未到达监狱船（加载页样本/场景就绪超时）",
            };
            addStep(testInfo, `${ROW_DRIFTER} 输入 Drifter 并提交`,
              (sample5?.location === "prison" && submit5.reached) ? "passed" : "failed",
              `默认代号：${default5.callsignValue || "空"}；入口=${prep5.via ?? "无"}；输入回读：${fill5.state?.callsignValue ?? "无"}；加载页场景标记：${sample5?.location ?? "无"}；加载页背景：${sample5?.backgroundImage ?? "无"}；到达场景：${submit5.finalFlow?.locId ?? "无"}；加载页隐藏：${submit5.finalFlow?.loadingVisible === false ? "是" : "否"}；致命页：${fatal5 || "无"}；耗时=${submit5.elapsedMs ?? 0}ms`);
          } else {
            await shot(page, testInfo, "05-prison.png", "加载结束进入监狱船（Drifter）");
            summary.rows[ROW_DRIFTER] = {
              status: "executed",
              defaultCallsign: default5.callsignValue, profileName: prep5.profile?.name ?? null,
              filledCallsign: fill5.state?.callsignValue ?? null,
              loadingLocation: sample5?.location ?? null, loadingBackground: sample5?.backgroundImage ?? null,
              loadingSeen: submit5.loadingSeen === true, reachedPrison: submit5.reached === true,
              finalLocId: submit5.finalFlow?.locId ?? null, finalLoadingVisible: submit5.finalFlow?.loadingVisible ?? null,
              attempts: submit5.attempts ?? 0, elapsedMs: submit5.elapsedMs ?? null,
              accountPath: prep5.via ?? "legacy-no-account",
              legacyCsvDiff: prep5.legacyCsvDiff,
            };
            addStep(testInfo, `${ROW_DRIFTER} 输入 Drifter 并提交`, "passed",
              `默认代号：${default5.callsignValue || "空"}；档案名：${prep5.profile?.name || "空"}；入口=${prep5.via ?? "无"}；输入回读：${fill5.state?.callsignValue ?? "无"}；加载页场景标记：${sample5?.location ?? "无"}；加载页背景：${sample5?.backgroundImage ?? "无"}；到达场景：${submit5.finalFlow?.locId ?? "无"}；加载页隐藏：${submit5.finalFlow?.loadingVisible === false ? "是" : "否"}`);
          }
        }
      }
    } finally {
      await closeIsolated(ctx5);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // S2 RN-1127-0006：自定义代号 RedTester01 → 加载页 → 进入监狱船
    let ctx6 = null;
    try {
      prep6 = await prepareIsolatedOnboard(browser, { menuTimeoutMs: 60_000, onboardTimeoutMs: 30_000, allowLegacyNoAccount: true });
      ctx6 = prep6.context;
      if (!prep6.ok) {
        if (prep6.page && prep6.stage === "onboard") {
          await shot(prep6.page, testInfo, "06-onboard-custom.png", "点击出发后未进入建角页现场");
        }
        markRowSkipped(testInfo, ROW_CUSTOM, prep6.kind ?? "state", prep6.reason ?? "建角页前置未就绪");
      } else {
        const page = prep6.page;
        if (!summary.legacyCsvDiff && prep6.legacyCsvDiff) summary.legacyCsvDiff = prep6.legacyCsvDiff;
        summary.observed.accounts[ROW_CUSTOM] = { tagPrefix: prep6.tagPrefix, via: prep6.via, profile: prep6.profile, accountNote: prep6.accountNote ?? null };
        summary.observed.onboard0006 = {
          via: prep6.via ?? null, accountNote: prep6.accountNote ?? null,
          panelOpen: prep6.onboardState.panelOpen, viewVisible: prep6.onboardState.viewVisible,
          panels: prep6.onboardFlow.panels, defaultCallsign: prep6.onboardState.callsignValue,
          labels: prep6.onboardState.labels, regionGroupPresent: prep6.onboardState.regionGroupPresent,
        };
        fill6 = await fillCallsignAndVerify(page, "RedTester01");
        await shot(page, testInfo, "06-onboard-custom.png", "建角页输入 RedTester01 后");
        if (!fill6.ok) {
          markRowSkipped(testInfo, ROW_CUSTOM, "input", `真实键盘输入 RedTester01 后回读不一致（${fill6.reason ?? "unknown"}）`);
        } else {
          submit6 = await submitOnboardAndObserve(page, {
            expectedLoc: "prison", timeoutMs: 120_000, requireLoc: true, maxErrorRetries: 4,
            onLoadingSample: async (ls) => {
              summary.observed.loading0006Callback = { location: ls.location, backgroundImage: ls.backgroundImage, state: ls.state ?? null };
              await shot(page, testInfo, "07-loading-custom.png", "加载页（RedTester01 提交后，prison → ship.webp）");
            },
          });
          sample6 = submit6.loadingFirst
            || (Array.isArray(submit6.loadingSamples) && submit6.loadingSamples[0])
            || null;
          summary.observed.submit0006 = submitBrief(submit6);
          const fatal6 = submit6.fatalText || submit6.finalFlow?.fatalText || "";
          if (!submit6.click?.ok) {
            markRowSkipped(testInfo, ROW_CUSTOM, "input", `点击建角页出发未命中（${submit6.click?.reason ?? "unknown"}）`);
          } else if (submit6.errorText) {
            markRowSkipped(testInfo, ROW_CUSTOM, "state", `建角提交被拒或审核暂不可用（${submit6.errorText}；尝试=${submit6.attempts}）`);
          } else if (!submit6.loadingSeen || !submit6.reached) {
            await shot(page, testInfo, "07-loading-custom.png", fatal6 ? `建角提交后产品致命页（${fatal6.slice(0, 40)}）` : "建角提交后未进入监狱船现场");
            summary.rows[ROW_CUSTOM] = {
              status: "executed",
              callsign: fill6.state?.callsignValue ?? null,
              loadingLocation: sample6?.location ?? null, loadingBackground: sample6?.backgroundImage ?? null,
              loadingSeen: submit6.loadingSeen === true, reachedPrison: submit6.reached === true,
              finalLocId: submit6.finalFlow?.locId ?? null, finalLoadingVisible: submit6.finalFlow?.loadingVisible ?? null,
              attempts: submit6.attempts ?? 0, elapsedMs: submit6.elapsedMs ?? null,
              fatalText: fatal6, accountPath: prep6.via ?? "legacy-no-account",
              blocker: fatal6
                ? `产品致命页「${fatal6}」：${prep6.via === "legacy-no-account" ? "legacy 建角提交连 /game-ws（main.ts:1231-1234；rn-test /game-ws/ HTTP 404 只读探测 2026-12-18）" : "realm 建角需已激活账号（lobby session.go:340-353 40014；admin.proto:282-308 当前无 player.invite.write/player.account.write）"}`
                : "提交后未到达监狱船（加载页样本/场景就绪超时）",
            };
            addStep(testInfo, `${ROW_CUSTOM} 输入 RedTester01 并提交`,
              (sample6?.location === "prison" && submit6.reached) ? "passed" : "failed",
              `输入回读：${fill6.state?.callsignValue ?? "无"}；入口=${prep6.via ?? "无"}；加载页场景标记：${sample6?.location ?? "无"}；加载页背景：${sample6?.backgroundImage ?? "无"}；到达场景：${submit6.finalFlow?.locId ?? "无"}；加载页隐藏：${submit6.finalFlow?.loadingVisible === false ? "是" : "否"}；致命页：${fatal6 || "无"}；耗时=${submit6.elapsedMs ?? 0}ms`);
          } else {
            await shot(page, testInfo, "08-prison-custom.png", "加载结束进入监狱船（RedTester01）");
            summary.rows[ROW_CUSTOM] = {
              status: "executed",
              callsign: fill6.state?.callsignValue ?? null,
              loadingLocation: sample6?.location ?? null, loadingBackground: sample6?.backgroundImage ?? null,
              loadingSeen: submit6.loadingSeen === true, reachedPrison: submit6.reached === true,
              finalLocId: submit6.finalFlow?.locId ?? null, finalLoadingVisible: submit6.finalFlow?.loadingVisible ?? null,
              attempts: submit6.attempts ?? 0, elapsedMs: submit6.elapsedMs ?? null,
              accountPath: prep6.via ?? "legacy-no-account",
            };
            addStep(testInfo, `${ROW_CUSTOM} 输入 RedTester01 并提交`, "passed",
              `输入回读：${fill6.state?.callsignValue ?? "无"}；加载页场景标记：${sample6?.location ?? "无"}；加载页背景：${sample6?.backgroundImage ?? "无"}；到达场景：${submit6.finalFlow?.locId ?? "无"}；加载页隐藏：${submit6.finalFlow?.loadingVisible === false ? "是" : "否"}`);
          }
        }
      }
    } finally {
      await closeIsolated(ctx6);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（不被其它行 skip 掩盖）
    if (summary.rows[ROW_REFRESH]?.status === "executed") {
      expect(refreshResult.after.panels.includes("mainMenu"), "刷新后可见面板应包含主菜单 mainMenu").toBe(true); // A1
      expect(refreshResult.after.loadingVisible, "刷新后加载页应不可见").toBe(false); // A2
      expect(Boolean(refreshResult.after.viewVisible && !refreshResult.after.panels.includes("onlineOnboard") && !refreshResult.after.locId && refreshResult.after.urlPath === refreshBefore.urlPath && !/resume|realm-scene/.test(refreshResult.after.urlPath)), `刷新后不应自动进入建角页/加载页/场景且 URL 无 resume/realm-scene（视图=${refreshResult.after.viewVisible} 面板=${JSON.stringify(refreshResult.after.panels)} loc=${refreshResult.after.locId ?? "无"} 地址前=${refreshBefore.urlPath} 地址后=${refreshResult.after.urlPath}）`).toBe(true); // A3
    }
    if (summary.rows[ROW_DRIFTER]?.status === "executed") {
      const expectedDefault = prep5.via === "legacy-no-account" ? "Drifter" : String(prep5.profile?.name || "");
      expect(String(default5.callsignValue ?? ""), `建角页默认代号应符合入口口径（legacy 无账号路径=Drifter onlineSession.ts:63；realm 路径=档案名(新档空) realmClient.ts:1639；入口=${prep5.via} 实际=${default5.callsignValue ?? "无"} 期望=${expectedDefault}）`).toBe(expectedDefault); // A4
      expect(Boolean(prep5.onboardState?.panelOpen && prep5.onboardState?.viewVisible && prep5.onboardState?.callsignVisible && fill5.state?.callsignValue === "Drifter"), `建角页应显示 onlineOnboard/profile-onboard-view/角色名输入且真实键盘输入 Drifter 后回读一致（面板=${prep5.onboardState?.panelOpen} 视图=${prep5.onboardState?.viewVisible} 输入可见=${prep5.onboardState?.callsignVisible} 回读=${fill5.state?.callsignValue ?? "无"}）`).toBe(true); // A5
      expect(String(sample5?.location ?? ""), `提交 Drifter 后加载页 data-location 应为 prison（实际=${sample5?.location ?? "无"}）`).toBe("prison"); // A6
      expect(String(sample5?.backgroundImage ?? ""), `加载页背景图应匹配 prison 对应 ship.webp（实际=${sample5?.backgroundImage ?? "无"}）`).toMatch(/ship[^/"')]*\.webp/); // A7
    }
    if (summary.rows[ROW_CUSTOM]?.status === "executed") {
      expect(fill6.state?.callsignValue, "真实键盘输入 RedTester01 后输入框回读应为 RedTester01").toBe("RedTester01"); // A8
      expect(String(sample6?.location ?? ""), `提交 RedTester01 后加载页 data-location 应为 prison（实际=${sample6?.location ?? "无"}）`).toBe("prison"); // A9
      expect(String(sample6?.backgroundImage ?? ""), `加载页背景图应匹配 prison 对应 ship.webp（实际=${sample6?.backgroundImage ?? "无"}）`).toMatch(/ship[^/"')]*\.webp/); // A10
      expect(String(submit6?.finalFlow?.locId ?? ""), `自定义代号提交后最终应进入监狱船（实际=${submit6?.finalFlow?.locId ?? "无"}）`).toBe("prison"); // A11
      expect(submit6?.finalFlow?.loadingVisible, "加载结束后加载页应隐藏").toBe(false); // A12
    }
    if (summary.legacyCsvDiff) {
      expect(Boolean(summary.legacyCsvDiff?.regionControl?.source && summary.legacyCsvDiff?.defaultCallsign?.source), "旧 CSV 的服务器大区/默认 Drifter 差异应写入 legacyCsvDiff 并附源码依据").toBe(true); // A13 info
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A14
    const expectedShots = [];
    if (refreshBefore) expectedShots.push("00-mainmenu-before-refresh.png", "01-after-refresh.png");
    if (prep5?.ok) expectedShots.push("02-onboard-default.png", "03-onboard-filled.png");
    else if (prep5?.stage === "onboard" && prep5?.page) expectedShots.push("02-onboard-default.png");
    if (submit5) expectedShots.push("04-loading.png");
    if (submit5?.reached) expectedShots.push("05-prison.png");
    if (prep6?.ok) expectedShots.push("06-onboard-custom.png");
    else if (prep6?.stage === "onboard" && prep6?.page) expectedShots.push("06-onboard-custom.png");
    if (submit6) expectedShots.push("07-loading-custom.png");
    if (submit6?.reached) expectedShots.push("08-prison-custom.png");
    expect(shots.map((s) => s.name), `证据截图清单应与本次实际执行路径一致（期望=${JSON.stringify(expectedShots)} 实际=${JSON.stringify(shots.map((s) => s.name))}）`).toEqual(expectedShots); // A15
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});

/** 从 waitMainMenu 结果中补全刷新前主菜单必要字段（只读）。 */
function readMenuViaWait(menuWait) {
  const st = menuWait.state ?? {};
  return {
    panelOpen: st.panelOpen === true, viewVisible: st.viewVisible === true,
    panels: Array.isArray(st.panels) ? st.panels : [],
    href: String(st.href ?? ""), urlPath: String(st.urlPath ?? ""),
  };
}
