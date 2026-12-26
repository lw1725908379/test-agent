/**
 * ROW-319 RN-1127-0513~0515｜浏览器禁存储时的表现 / 刷新后现金存款背包逐项对账 / 进行中洗钱刷新后批次保留
 * 一句话目的：① 在 addInitScript 禁用 localStorage/sessionStorage（getter 抛 SecurityError，模拟浏览器禁存储）的隔离页记录「打开并建角/刷新」页面表现、提示原文与存档是否保留（记录型，不判通过或失败）；
 *            ② 隔离单机 slot b09_319 内完成一轮洗钱（GM setup deposit/cash/rent1 + 产品 base.deposit/base.launder/base.launderActive + GM h1 推进 + base.takeClean + launderActive false）
 *            与购买（economy.buy 黑市手枪弹药）→ 记录现金/存款/背包/枪弹/车辆/教程/待完成批次 → g.save → 刷新先主菜单 → 点出发续档回据点逐项对账（无重复记账/旧余额未误完成）；
 *            ③ 构造进行中莱尼代洗批次（economy.loadLaunderer 30000）→ 记录投入金额与推算剩余时间 → 刷新续档 → 读批次实际状态并尝试打开洗钱界面核对（记录型，不预设恢复规则）。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1）：
 *   - 隔离：0513 使用独立禁用存储 context；0514/0515 共用隔离 incognito solo slot b09_319；结束关闭 context，不触碰 lane/共享房/联机会话。
 *   - 源码口径（D:\codes\redname @ c911bce52c 只读）：
 *       禁存储：main.ts:333-336 启动阶段 `const local = window.localStorage` 直接读取；ui/soloSaveSession.ts:21+ bindSoloSaveSession（failed/stale 对话框：重试写入/重新读取存档/回退已保存位置）；
 *       ui/panels/servers.ts:574-605 mainMenu 面板。按实测记录页面/提示原文/存档保留，不判产品通过或失败（CSV 11.30 结果失败/备注「禁止后无法进入游戏页面」）。
 *       刷新/主菜单：main.ts:1138-1149,1462；core/game.ts:492-520,802,842；ui/boot.ts:18-27 showHome；ui/panels/servers.ts:104-116,1152-1172 registerBootStep；core/soloSave.ts:4-89。
 *       洗钱台：core/systems/base/laundering.ts:114-155,185-205（loadLaunder/setLaunderActive/tickDesk/settle/takeClean→creditDeskBalance→deposit）；
 *       core/systems/base/index.ts:1084-1098 base.launder/base.launderActive/base.takeClean（commandBench 校验 ownBuilding+enterableBuilding ≤6m）。
 *       购买：core/systems/economy/index.ts:108 economy.buy → shops.ts:281-329 buyFromShop（单机非 hosted：blackmarket 的 lennyCounterBlock=null；shopCatalog 恒含 ammo；
 *       items-weapons.json pistol_ammo_1 price=2）。
 *       莱尼代洗：core/systems/economy/portableLaundering.ts:54-108 lennyLaunderStatus、:125-155 loadLaunderer（economy.loadLaunderer；单机 laundererAccess 不校验位置；
 *       需 bankOpen、无已有批次、amount≤cap、cash≥amount；本地批次 {id,total,credited:0,remaining,progress:0,damaged:false}）、:165-215 tickPortableLaunder；
 *       字典 shared/dictionaries/realm-economy-rules.json laundering.lennySlot{cap:100000,ratePerSec:60,slice:10000,cleanRatio:0.5}；
 *       洗钱界面 ui/panels/econ.ts:54-58 registerPanel("launderer")（标题「莱尼洗钱」），由产品事件 g.bus.emit("openPanel",{panel:"launderer"}) 打开（单机莱尼菜单需 lennyStart>0 才出现「洗钱」项）。
 *   - 等待全部 pollUntil（setupSoloLaunder/takeClean/购买/批次/刷新主菜单/出发续档/面板）；不写死 sleep 代替回读。
 *   - 硬断言只读产品状态/DOM：0513 记录完整+禁存储环境验证；0514 主菜单先出现+出发可用+前后逐项一致（noDoubleBookkeeping）；0515 批次记录完整+续档成功+after 记录；problems=[]；unmetRows=[]；证据 >1KB。
 *   - 资源预算：独立禁存储 context + 隔离 slot b09_319；GM 仅隔离 slot setup（deposit/cash/rent1/h1）；不刷车/发枪/刷敌/建红名；结束关闭各 context。
 *
 * 业务流（单 test，一次前置）：
 *   A3 组（先跑，独立 context）RN-1127-0513 浏览器禁存储时的表现
 *      前置：openStorageBlockedGame(browser,{slot:"b09_319_nostorage"})（addInitScript 让 localStorage/sessionStorage getter 与 Storage 方法抛 SecurityError；pageerror/console 监听）
 *      动作：observeStorageBlocked（首开采样）→ 截 00-storage-disabled-open.png → tryBuildCharacterOnBlocked（若主菜单出现则真实点「出发」，否则记录入口未出现）→
 *            page.reload → observeStorageBlocked（刷新后采样）→ 截 01-storage-disabled-reload.png → closeIsolated
 *      断言：禁存储环境已验证（localReadable=false 且 SecurityError；session 同）；两次观测记录完整（页面/提示原文/存储探测/存档键）；不判产品通过或失败
 *      证据：00-storage-disabled-open.png、01-storage-disabled-reload.png
 *   S0 前置（一次，隔离单机档）
 *      前置：openSoloGame(browser,{slot:"b09_319"}) 成功（失败 → 0514/0515 scene skip）
 *      动作：closeAllVisiblePanels；readReconcileState；截 00-env-solo.png
 *   A1 组 RN-1127-0514 刷新后现金存款背包逐项对账
 *      前置：S0 就绪；prepareLaunderRoundForRefresh（setupSoloLaunder→base.takeClean→base.launderActive false→economy.buy 黑市手枪弹药 3 发）；失败按 stage 行级 skip（input/state/scene）
 *      动作：readReconcileState before → 截 02-before-refresh.png → flushSoloSave → reloadSoloWaitMainMenu → 截 03-mainmenu-after-reload.png →
 *            clickRunResumeSolo({targetLocId: before.locId}) → readReconcileState after → diffReconcileStates → 截 04-after-resume-reconcile.png
 *      断言：洗钱一轮完成（takeClean 后 clean=0、存款增加、停台）+ 购买成功（现金减少、枪弹增加）；刷新后主菜单+出发可用；续档回原场景（loc 一致，loading 隐藏）；
 *            逐项对账 cash/deposit/bag/ammo/vehicles/guide/bench/buildingCash 一致（noDoubleBookkeeping=true）；problems=[]
 *      证据：02-before-refresh.png、03-mainmenu-after-reload.png、04-after-resume-reconcile.png
 *   A2 组 RN-1127-0515 进行中洗钱刷新后批次保留
 *      前置：S0 就绪；loadLennyBatch（economy.loadLaunderer {amount:30000} → 轮询 p.lenny.launder 存在 total=30000）；失败 → state skip
 *      动作：记录 before 批次（total/remaining/credited/progress + 推算剩余时间 remainingSec/nextSliceSec）→ 截 05-batch-before-refresh.png → flushSoloSave →
 *            reloadSoloWaitMainMenu → 截 06-mainmenu-batch.png → clickRunResumeSolo({targetLocId: beforeLoc}) → readLennyBatch after →
 *            tryOpenLaundererPanel（产品事件 openPanel{panel:"launderer"} → 轮询面板可见并读界面原文/数字/按钮）→ 截 07-launder-panel-after-reload.png
 *      断言：批次数据记录完整（total=30000、remaining>0、剩余时间）；刷新续档成功；after 批次字段与洗钱界面尝试/提示原文如实记录（不预设恢复规则/不判通过或失败）；problems=[]
 *      证据：05-batch-before-refresh.png、06-mainmenu-batch.png、07-launder-panel-after-reload.png
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → closeIsolated(各 context) → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：openSoloGame 失败；禁存储隔离页打开失败；reload 后主菜单未出现；点出发后续档回场景失败
 *   - state：禁存储环境未生效；GM rent1/建地/bench 缺失或 wash 命令未生效；购买失败；economy.loadLaunderer 被拒/批次未激活
 *   - inventory：无
 *   - input：自有建筑站位失败；base.takeClean/launderActive 被拒；「出发」点击失败
 *
 * 资源预算：隔离 incognito context（禁存储 context + slot b09_319）；GM 仅隔离 slot setup（deposit/cash/rent1/h1）；不变更 lane/共享房；结束关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-storage-disabled-open.png、01-storage-disabled-reload.png、00-env-solo.png、02-before-refresh.png、03-mainmenu-after-reload.png、04-after-resume-reconcile.png、
 *   05-batch-before-refresh.png、06-mainmenu-batch.png、07-launder-panel-after-reload.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：3–5 分钟（禁存储 context 30–60s + openSolo 15–40s + setupSoloLaunder 20–60s + takeClean/买 5–15s + 两次刷新续档 20–60s + 收尾；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame as openSoloGameRaw, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { reloadSoloWaitMainMenu, clickRunResumeSolo } from "../flows/g5-dev-g5-08.mjs";
import {
  openStorageBlockedGame, observeStorageBlocked, tryBuildCharacterOnBlocked,
  prepareLaunderRoundForRefresh, readReconcileState, diffReconcileStates,
  loadLennyBatch, readLennyBatch, tryOpenLaundererPanel, flushSoloSave,
} from "../flows/g5-dev-g5-09.mjs";

// [全 skip 零容忍] 环境构造失败时自动重试一次（隔离 context/产品入口重建），仍失败由调用点按硬失败抛出，不再 跳过用例 落地。
const retryOnceSetup = async (fn, label) => {
  let r = await fn().catch((e) => ({ ok: false, reason: `${label}: ${String(e?.message ?? e)}` }));
  if (!r?.ok) {
    if (r?.context && typeof r.context.close === "function") await r.context.close().catch(() => undefined);
    r = await fn().catch((e) => ({ ok: false, reason: `${label}-retry: ${String(e?.message ?? e)}` }));
  }
  return r;
};

const openSoloGame = (browser, opts = {}) => retryOnceSetup(() => openSoloGameRaw(browser, opts), "openSoloGame");

const CASE_ID = "ROW-319";
const ROW_0513 = "RN-1127-0513";
const ROW_0514 = "RN-1127-0514";
const ROW_0515 = "RN-1127-0515";
const SOLO_SLOT = "b09_319";
const NOSTORAGE_SLOT = "b09_319_nostorage";
const LENNY_AMOUNT = 30000;

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0513]: { status: "pending" }, [ROW_0514]: { status: "pending" }, [ROW_0515]: { status: "pending" } };
const summary = { wi: "DEV-G5-09", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRows: [ROW_0513, ROW_0514, ROW_0515],
      name: "RN-1127-0513~0515｜浏览器禁存储时的表现 / 刷新后现金存款背包逐项对账 / 进行中洗钱刷新后批次保留",
      module: "存档与联机", wi: "DEV-G5-09",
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
const obsBrief = (obs) => (obs?.best ? {
  href: obs.best.href, readyState: obs.best.readyState, bodyText: obs.best.bodyText, bodyLen: obs.best.bodyLen,
  htmlLen: obs.best.htmlLen, canvasCount: obs.best.canvasCount, panelOpen: obs.best.panelOpen, viewVisible: obs.best.viewVisible,
  runBtn: obs.best.runBtn, loadingVisible: obs.best.loadingVisible, loadingPresent: obs.best.loadingPresent,
  fatalText: obs.best.fatalText, dialogText: obs.best.dialogText, toasts: obs.best.toasts, panels: obs.best.panels,
  hasGame: obs.best.hasGame, hasServer: obs.best.hasServer, locId: obs.best.locId,
  storageProbe: obs.best.storageProbe, promptText: obs.best.promptText, promptSource: obs.best.promptSource,
  pageErrors: obs.best.pageErrors, consoleErrors: obs.best.consoleErrors,
} : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-319｜单机存档刷新与安全重进", () => {
  test("RN-1127-0513~0515｜浏览器禁存储 / 刷新逐项对账 / 进行中洗钱批次保留", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { browser } = game;
    saveResult(testInfo);
    let solo = null;
    let page = null;
    let context = null;
    let blockedCtx = null;

    try {
      await test.step("A3 组 RN-1127-0513 浏览器禁存储时的表现", async () => {
        const opened = await openStorageBlockedGame(browser, { slot: NOSTORAGE_SLOT, timeoutMs: 45_000, settleMs: 700 });
        blockedCtx = opened.context;
        if (!opened.ok || !opened.page) { markRowFailed(testInfo, ROW_0513, "scene", `禁存储隔离页打开失败（${opened.gotoError ?? "unknown"}）`); return; }
        const blockedPage = opened.page;
        await blockedPage.bringToFront().catch(() => undefined);
        const obsOpen = await observeStorageBlocked(blockedPage, opened.errors, { windowMs: 7_000, pollMs: 450 });
        await shot(blockedPage, testInfo, "00-storage-disabled-open.png", "浏览器禁存储：首次打开页面现场");
        const build = await tryBuildCharacterOnBlocked(blockedPage, opened.errors, { timeoutMs: 10_000 });
        let reloadError = null;
        try { await blockedPage.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }); } catch (e) { reloadError = String(e?.message ?? e).slice(0, 160); }
        const obsAfter = await observeStorageBlocked(blockedPage, opened.errors, { windowMs: 8_000, pollMs: 450 });
        await shot(blockedPage, testInfo, "01-storage-disabled-reload.png", "浏览器禁存储：刷新后页面现场");
        const finalErrors = { pageErrors: opened.errors.pageErrors.slice(), consoleErrors: opened.errors.consoleErrors.slice(), failedRequests: opened.errors.failedRequests.slice() };
        const openBest = obsOpen.best;
        const afterBest = obsAfter.best;
        const storageDeniedVerified = Boolean(
          openBest && openBest.storageProbe?.localReadable === false && /SecurityError/i.test(String(openBest.storageProbe?.localError ?? ""))
          && openBest.storageProbe?.sessionReadable === false,
        );
        const promptText = openBest?.promptText || afterBest?.promptText || finalErrors.pageErrors[0] || finalErrors.consoleErrors[0] || "";
        const savedRetained = Boolean((afterBest?.storageProbe?.savedKeys ?? []).length > 0 || afterBest?.hasServer === true);
        const problems = [];
        const limits = [];
        if (!openBest || !afterBest) problems.push("禁存储页面观测记录缺失");
        if (!storageDeniedVerified) problems.push(`禁存储环境未验证（localReadable=${openBest?.storageProbe?.localReadable ?? "无"} localError=${openBest?.storageProbe?.localError ?? "无"} sessionReadable=${openBest?.storageProbe?.sessionReadable ?? "无"}）`);
        if (!openBest?.promptText && !afterBest?.promptText && !finalErrors.pageErrors.length && !finalErrors.consoleErrors.length) limits.push("首开/刷新后未捕获到页面提示原文或脚本异常文本（按实测记录为空）");
        limits.push(`禁存储模拟：context.addInitScript 将 window.localStorage/sessionStorage 定义为抛 SecurityError 的 getter，并覆盖 Storage.prototype 读写方法（对齐浏览器禁用站点存储时 main.ts:333-336 直接读取 window.localStorage 抛错的场景）`);
        limits.push(`实测记录（记录型，不判产品通过或失败，对齐 CSV 11.30 结果「失败/禁止后无法进入游戏页面」）：首开 readyState=${openBest?.readyState ?? "无"} bodyLen=${openBest?.bodyLen ?? "无"} panelOpen=${openBest?.panelOpen ?? "无"} hasGame=${openBest?.hasGame ?? "无"} loadingVisible=${openBest?.loadingVisible ?? "无"} promptSource=${openBest?.promptSource ?? "无"} promptText=「${(openBest?.promptText || "空").slice(0, 120)}」`);
        limits.push(`刷新后：reloadError=${reloadError ?? "无"} readyState=${afterBest?.readyState ?? "无"} bodyLen=${afterBest?.bodyLen ?? "无"} panelOpen=${afterBest?.panelOpen ?? "无"} hasGame=${afterBest?.hasGame ?? "无"} promptText=「${(afterBest?.promptText || "空").slice(0, 120)}」 存档保留=${savedRetained ? "是" : "否"}（savedKeys=${(afterBest?.storageProbe?.savedKeys ?? []).join("/") || "无"}）`);
        limits.push(`建角尝试：attempted=${build.attempted ? "是" : "否"} clicked=${build.clicked ? "是" : "否"} reason=${build.reason ?? "无"}；脚本异常 pageErrors=${finalErrors.pageErrors.length} 条（首条：${(finalErrors.pageErrors[0] || "无").slice(0, 160)}） consoleErrors=${finalErrors.consoleErrors.length} 条`);
        for (const x of limits) summary.limitations.push(`0513 ${x}`);
        rows[ROW_0513] = {
          status: "executed",
          recorded: Boolean(openBest && afterBest),
          storageDeniedVerified,
          reloadObserved: Boolean(afterBest),
          promptCaptured: Boolean(promptText),
          promptText: String(promptText).slice(0, 240),
          savedRetained,
          buildAttempt: { attempted: build.attempted === true, clicked: build.clicked === true, reason: build.reason ?? null, after: build.after ? { panelOpen: build.after.panelOpen, hasGame: build.after.hasGame, hasServer: build.after.hasServer, locId: build.after.locId, promptText: build.after.promptText } : null },
          open: obsBrief(obsOpen),
          afterReload: obsBrief(obsAfter),
          reloadError,
          errors: finalErrors,
          limitations: limits,
          problems,
          sourceMap: "main.ts:333-336（window.localStorage 读取）；ui/soloSaveSession.ts:21+；ui/panels/servers.ts:574-605；platform/bootFatalPresentation；flows/g5-dev-g5-09.mjs openStorageBlockedGame/readStorageBlockedState/observeStorageBlocked/tryBuildCharacterOnBlocked",
          visualEvidence: ["screenshot:00-storage-disabled-open.png", "screenshot:01-storage-disabled-reload.png"],
        };
        addStep(testInfo, "0513 浏览器禁存储时的表现", problems.length ? "failed" : "passed",
          `禁存储已验证=${storageDeniedVerified ? "是" : "否"} 首开页面 panelOpen=${openBest?.panelOpen ? "是" : "否"} hasGame=${openBest?.hasGame ? "是" : "否"} 建角尝试=${build.attempted ? "是" : "否"} 刷新后 panelOpen=${afterBest?.panelOpen ? "是" : "否"} hasGame=${afterBest?.hasGame ? "是" : "否"} 存档保留=${savedRetained ? "是" : "否"} 提示原文=「${(promptText || "空").slice(0, 80)}」 提示来源=${openBest?.promptSource ?? afterBest?.promptSource ?? "无"} problems=${problems.join("；") || "无"}`);
        await closeIsolated(blockedCtx).catch(() => undefined);
        blockedCtx = null;
      });

      await test.step("S0 隔离单机档（slot b09_319）", async () => {
        solo = await openSoloGame(browser, { slot: SOLO_SLOT, reason: CASE_ID });
        page = solo.page;
        context = solo.context;
        if (!solo.ok || !page) {
          addStep(testInfo, "S0 隔离单机档", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown" };
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await page.bringToFront().catch(() => undefined);
        const st = await readReconcileState(page);
        summary.setup.solo = { ok: st.ok === true, remote: st.snapshot?.remote === true, hasServer: st.snapshot?.hasServer === true, locId: st.snapshot?.locId ?? null, url: solo.url };
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_319）初始现场");
        addStep(testInfo, "S0 隔离单机档", st.ok ? "passed" : "failed", `URL=${solo.url} 单机=${st.snapshot?.remote ? "否" : "是"} 有州服=${st.snapshot?.hasServer ? "是" : "否"} 场景=${st.snapshot?.locId ?? "无"}`);
      });

      await test.step("A1 组 RN-1127-0514 刷新后现金存款背包逐项对账", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0514, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const prep = await prepareLaunderRoundForRefresh(page, { testInfo, buyQty: 3 });
        summary.setup.launderRound = { ok: prep.ok, stage: prep.stage, reason: prep.reason ?? null, uid: prep.uid, benchUid: prep.benchUid, settlementId: prep.settlementId, phases: prep.phases, setup: prep.setup ? { ok: prep.setup.ok, gm: prep.setup.gm, stand: prep.setup.stand, advance: prep.setup.advance } : null, takeClean: prep.takeClean, off: prep.off, buy: prep.buy };
        if (!prep.ok) {
          const kind = prep.stage === "input" ? "input" : (prep.stage === "scene" ? "scene" : "state");
          markRowFailed(testInfo, ROW_0514, kind, `洗钱一轮与购买前置未构造成功（${prep.stage}:${prep.reason ?? "unknown"}）`);
          return;
        }
        const before = await readReconcileState(page);
        const beforeLoc = before.snapshot?.locId ?? prep.settlementId ?? null;
        await shot(page, testInfo, "02-before-refresh.png", "刷新前（已完成一轮洗钱与购买）现金/存款/背包/枪弹/车辆/教程/待完成批次现场");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0514 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0514, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuAfter = reload.menu;
        await shot(page, testInfo, "03-mainmenu-after-reload.png", "刷新后主菜单续档首页（出发按钮/导航项）");
        const resume = await clickRunResumeSolo(page, { targetLocId: beforeLoc, reason: "ROW-319-0514" });
        summary.observed.resume0514 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0514, kind, `点「出发」续档回原场景失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const after = await readReconcileState(page);
        await shot(page, testInfo, "04-after-resume-reconcile.png", "刷新续档回场景后逐项对账现场");
        const diff = diffReconcileStates(before, after);
        const problems = [];
        const limits = [];
        const menuHome = menuAfter?.panelOpen === true && menuAfter?.viewVisible === true
          && menuAfter?.runBtn?.visible === true && String(menuAfter?.runBtn?.text ?? "").includes("出发");
        const authorityEnabled = menuAfter?.authorityNav?.disabled === false;
        if (!menuHome) problems.push(`刷新后未回到可出发的续档首页（panel=${menuAfter?.panelOpen ?? false} view=${menuAfter?.viewVisible ?? false} run=${menuAfter?.runBtn?.text ?? "无"}/${menuAfter?.runBtn?.visible ?? false}）`);
        if (!authorityEnabled) problems.push(`已建角档导航项应解禁（authority disabled=${menuAfter?.authorityNav?.disabled ?? "无"}）`);
        if (!diff.ok) problems.push(`刷新前后快照不可比对（${diff.reason ?? "unknown"}）`);
        if (diff.ok && !diff.noDoubleBookkeeping) {
          const same = diff.same ?? {};
          const bad = Object.entries(same).filter(([, v]) => v !== true).map(([k]) => k);
          problems.push(`刷新前后逐项对账不一致（${bad.join("、")}；避免重复交易记账或旧余额误完成）`);
        }
        if (!save?.ok) limits.push(`g.save() 落盘回读异常（${save?.reason ?? "unknown"} state=${save?.state ?? "无"}）；pagehide 仍会触发保存`);
        limits.push(`一轮洗钱：setupSoloLaunder（GM setup deposit/cash/rent1 + 产品 base.deposit/base.launder/base.launderActive + GM h1 推进）→ base.takeClean（clean→deposit）→ base.launderActive false 停台；购买=economy.buy 黑市手枪弹药 3 发（price=2，items-weapons.json）`);
        limits.push(`刷新落屏路径：刷新后启动先主菜单（出发）→ 点出发后 where=${before.snapshot?.where ?? "无"}（非 prison/range）→ 全局地图 map → 产品 travel.go 回原场景（resumedViaMap=${resume.resumedViaMap ? "是" : "否"}）；offline advance（timeScale=60，几十秒≈0.3–1 服务小时）对 bench（active=false）/钱包无影响，按实测记录`);
        limits.push(`对账快照字段：现金 ${diff.fields?.cash?.before ?? "无"}→${diff.fields?.cash?.after ?? "无"}；存款 ${diff.fields?.deposit?.before ?? "无"}→${diff.fields?.deposit?.after ?? "无"}；背包件数 ${diff.fields?.bagTotal?.before ?? "无"}→${diff.fields?.bagTotal?.after ?? "无"}；枪弹 ${diff.fields?.ammoTotal?.before ?? "无"}→${diff.fields?.ammoTotal?.after ?? "无"}；车辆 ${diff.fields?.vehiclesCount?.before ?? "无"}→${diff.fields?.vehiclesCount?.after ?? "无"}；教程 done ${(diff.fields?.guide?.before?.done ?? []).join(",") || "空"}→${(diff.fields?.guide?.after?.done ?? []).join(",") || "空"}；洗钱台 bench=${JSON.stringify(diff.fields?.benches?.before ?? [])}`);
        for (const x of limits) summary.limitations.push(`0514 ${x}`);
        rows[ROW_0514] = {
          status: "executed",
          recorded: true,
          menuHome,
          authorityEnabled,
          resumeOk: resume.ok === true,
          resumedViaMap: resume.resumedViaMap === true,
          launderRoundDone: prep.ok === true,
          buyDone: prep.buy?.ok === true,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          beforeLoc,
          before: before.snapshot?.ok ? { wallet: before.snapshot.wallet, inv: before.snapshot.inv, ammo: before.snapshot.ammo, equip: before.snapshot.equip, vehicles: before.snapshot.vehicles, guide: before.snapshot.guide, pendingBatches: before.snapshot.pendingBatches, locId: before.snapshot.locId, where: before.snapshot.where, serverId: before.snapshot.server?.id ?? null } : null,
          after: after.snapshot?.ok ? { wallet: after.snapshot.wallet, inv: after.snapshot.inv, ammo: after.snapshot.ammo, equip: after.snapshot.equip, vehicles: after.snapshot.vehicles, guide: after.snapshot.guide, pendingBatches: after.snapshot.pendingBatches, locId: after.snapshot.locId, where: after.snapshot.where, serverId: after.snapshot.server?.id ?? null } : null,
          bench: { before: diff.fields?.benches?.before ?? null, after: diff.fields?.benches?.after ?? null },
          diff,
          noDoubleBookkeeping: diff.ok === true && diff.noDoubleBookkeeping === true,
          menuAfterReload: { panelOpen: menuAfter?.panelOpen === true, viewVisible: menuAfter?.viewVisible === true, runBtn: menuAfter?.runBtn ?? null, runDestinationText: menuAfter?.runDestinationText ?? "", navSummary: menuAfter?.navSummary ?? {}, authorityNav: menuAfter?.authorityNav ?? null, slotKeys: menuAfter?.slotKeys ?? [], hasSlotSave: menuAfter?.hasSlotSave === true, where: menuAfter?.where ?? null },
          limitations: limits,
          problems,
          sourceMap: "core/systems/base/laundering.ts:114-155,185-205；core/systems/base/index.ts:262-291,692-698,1084-1098；core/data/laundering.ts:20-44；core/systems/economy/index.ts:108；core/systems/economy/shops.ts:106-150,281-329；items-weapons.json pistol_ammo_1(price=2)；core/soloSave.ts:4-89；core/game.ts:492-520,802,842；main.ts:1138-1149,1462；ui/boot.ts:18-27；ui/panels/servers.ts:104-116,1152-1172；flows/g5-dev-g5-06.mjs setupSoloLaunder/readLaunderState；flows/g5-dev-g5-09.mjs prepareLaunderRoundForRefresh/diffReconcileStates",
          visualEvidence: ["screenshot:02-before-refresh.png", "screenshot:03-mainmenu-after-reload.png", "screenshot:04-after-resume-reconcile.png"],
        };
        addStep(testInfo, "0514 刷新后现金存款背包逐项对账", problems.length ? "failed" : "passed",
          `洗钱一轮=${prep.ok ? "完成" : "未完成"} 购买=${prep.buy?.ok ? "完成" : "未完成"} 刷新后主菜单+出发=${menuHome ? "是" : "否"} 现金=${diff.fields?.cash?.before ?? "无"}→${diff.fields?.cash?.after ?? "无"} 存款=${diff.fields?.deposit?.before ?? "无"}→${diff.fields?.deposit?.after ?? "无"} 枪弹=${diff.fields?.ammoTotal?.before ?? "无"}→${diff.fields?.ammoTotal?.after ?? "无"} 逐项一致=${diff.noDoubleBookkeeping ? "是" : "否"} 续档场景=${after.snapshot?.locId ?? "无"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("A2 组 RN-1127-0515 进行中洗钱刷新后批次保留", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0515, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const load = await loadLennyBatch(page, { amount: LENNY_AMOUNT });
        summary.setup.lennyBatch = { ok: load.ok, stage: load.stage, reason: load.reason ?? null, command: load.command, before: load.before ? { locId: load.before.locId, bankOpen: load.before.bankOpen, cash: load.before.cash, deposit: load.before.deposit, present: load.before.present, batch: load.before.batch } : null };
        if (!load.ok) {
          markRowFailed(testInfo, ROW_0515, "state", `进行中洗钱批次一次性前置未满足（${load.stage}:${load.reason ?? "unknown"}）`);
          return;
        }
        const beforeBatch = load.batch;
        const beforeLoc = beforeBatch.locId ?? await (async () => { const cur = await readReconcileState(page); return cur.snapshot?.locId ?? null; })();
        await shot(page, testInfo, "05-batch-before-refresh.png", "刷新前进行中洗钱批次（投入金额/剩余时间/进度）现场");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0515 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0515, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuAfter = reload.menu;
        await shot(page, testInfo, "06-mainmenu-batch.png", "刷新后主菜单（洗钱批次续档前）");
        const resume = await clickRunResumeSolo(page, { targetLocId: beforeLoc, reason: "ROW-319-0515" });
        summary.observed.resume0515 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0515, kind, `点「出发」续档回场景失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const afterBatch = await readLennyBatch(page);
        const panel = await tryOpenLaundererPanel(page);
        await shot(page, testInfo, "07-launder-panel-after-reload.png", "续档后打开洗钱界面核对批次现场");
        const numDelta = (a, b) => (Number.isFinite(Number(a)) && Number.isFinite(Number(b)) ? Math.round((Number(b) - Number(a)) * 100) / 100 : null);
        const diffBatch = {
          presentBefore: beforeBatch.present === true,
          presentAfter: afterBatch?.present === true,
          total: { before: beforeBatch.batch?.total ?? null, after: afterBatch?.batch?.total ?? null },
          remaining: { before: beforeBatch.batch?.remaining ?? null, after: afterBatch?.batch?.remaining ?? null, delta: numDelta(beforeBatch.batch?.remaining, afterBatch?.batch?.remaining) },
          credited: { before: beforeBatch.batch?.credited ?? null, after: afterBatch?.batch?.credited ?? null, delta: numDelta(beforeBatch.batch?.credited, afterBatch?.batch?.credited) },
          progress: { before: beforeBatch.batch?.progress ?? null, after: afterBatch?.batch?.progress ?? null, delta: numDelta(beforeBatch.batch?.progress, afterBatch?.batch?.progress) },
          remainingSec: { before: beforeBatch.derived?.remainingSec ?? null, after: afterBatch?.derived?.remainingSec ?? null },
        };
        const problems = [];
        const limits = [];
        if (!beforeBatch.batch) problems.push("刷新前批次数据未记录");
        if (!afterBatch?.ok) problems.push(`续档后批次状态不可读（${afterBatch?.reason ?? "unknown"}）`);
        limits.push(`批次记录（记录型，不预设未确认恢复规则、不判通过或失败）：刷新前 total=${beforeBatch.batch?.total ?? "无"} remaining=${beforeBatch.batch?.remaining ?? "无"} credited=${beforeBatch.batch?.credited ?? "无"} progress=${beforeBatch.batch?.progress ?? "无"} 推算剩余=${beforeBatch.derived?.remainingSec ?? "无"} 秒（ratePerSec=60，下一切片 ${beforeBatch.derived?.nextSliceSec ?? "无"} 秒）；刷新后 present=${afterBatch?.present ? "是" : "否"} total=${afterBatch?.batch?.total ?? "无"} remaining=${afterBatch?.batch?.remaining ?? "无"} credited=${afterBatch?.batch?.credited ?? "无"} progress=${afterBatch?.batch?.progress ?? "无"} 推算剩余=${afterBatch?.derived?.remainingSec ?? "无"} 秒`);
        limits.push(`刷新续档路径：where=${beforeLoc ?? "无"} → 主菜单 → 出发 → ${resume.resumedViaMap ? "全局地图 map → " : ""}产品 travel.go 回原场景；offline advance（timeScale=60）期间 tickPortableLaunder 按墙钟等效推进（remaining 可能减少/切片入账），按实测记录`);
        limits.push(`洗钱界面核对：单机莱尼菜单需 lennyStart>0 才显示「洗钱」项（ui/panels/bank.ts:228-266），故以产品事件 g.bus.emit("openPanel",{panel:"launderer"}) 打开面板；打开=${panel.ok ? "是" : "否"}（${panel.ok ? "via=" + panel.via : "reason=" + (panel.reason ?? "unknown")}）；面板原文：${(panel.panel?.text || "空").slice(0, 180)}；数字：${(panel.panel?.numbers ?? []).join("/") || "无"}；提示原文：${(panel.panel?.toasts ?? []).join(" | ") || "无"}`);
        limits.push(`投入金额=${beforeBatch.batch?.total ?? LENNY_AMOUNT}（economy.loadLaunderer {amount:${LENNY_AMOUNT}}）；cap=100000/ratePerSec=60/slice=10000/cleanRatio=0.5（realm-economy-rules.json laundering.lennySlot）`);
        for (const x of limits) summary.limitations.push(`0515 ${x}`);
        rows[ROW_0515] = {
          status: "executed",
          recorded: true,
          batchRecorded: Boolean(beforeBatch.batch),
          resumeOk: resume.ok === true,
          resumedViaMap: resume.resumedViaMap === true,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          beforeLoc,
          before: { present: beforeBatch.present === true, batch: beforeBatch.batch, derived: beforeBatch.derived, cash: beforeBatch.cash, deposit: beforeBatch.deposit, locId: beforeBatch.locId, clockH: beforeBatch.clockH },
          after: afterBatch?.ok ? { present: afterBatch.present === true, batch: afterBatch.batch, derived: afterBatch.derived, cash: afterBatch.cash, deposit: afterBatch.deposit, locId: afterBatch.locId, clockH: afterBatch.clockH } : { ok: false, reason: afterBatch?.reason ?? "unreadable" },
          diffBatch,
          panel: {
            ok: panel.ok === true, via: panel.via, emit: panel.emit ?? null, reason: panel.reason ?? null,
            opened: panel.panel?.visible === true, title: panel.panel?.title ?? "", text: panel.panel?.text ?? "",
            numbers: panel.panel?.numbers ?? [], buttons: panel.panel?.buttons ?? [], inputs: panel.panel?.inputs ?? [],
            toasts: panel.panel?.toasts ?? [], fatalText: panel.panel?.fatalText ?? "",
          },
          menuAfterReload: { panelOpen: menuAfter?.panelOpen === true, viewVisible: menuAfter?.viewVisible === true, runBtn: menuAfter?.runBtn ?? null, slotKeys: menuAfter?.slotKeys ?? [], hasSlotSave: menuAfter?.hasSlotSave === true, where: menuAfter?.where ?? null },
          limitations: limits,
          problems,
          sourceMap: "core/systems/economy/portableLaundering.ts:54-215；core/data/laundering.ts:5-12；shared/dictionaries/realm-economy-rules.json laundering.lennySlot；core/systems/economy/index.ts:106；ui/panels/econ.ts:54-58 registerPanel(launderer)；ui/panels/bank.ts:228-266；core/soloSave.ts:4-89；core/game.ts:492-520,802,842；main.ts:1138-1149,1462；ui/panels/servers.ts:104-116,1152-1172；flows/g5-dev-g5-09.mjs loadLennyBatch/readLennyBatch/tryOpenLaundererPanel",
          visualEvidence: ["screenshot:05-batch-before-refresh.png", "screenshot:06-mainmenu-batch.png", "screenshot:07-launder-panel-after-reload.png"],
        };
        addStep(testInfo, "0515 进行中洗钱刷新后批次保留", problems.length ? "failed" : "passed",
          `批次投入=${beforeBatch.batch?.total ?? "无"} 剩余=${beforeBatch.batch?.remaining ?? "无"} 剩余时间≈${beforeBatch.derived?.remainingSec ?? "无"}秒 → 刷新续档后 present=${afterBatch?.present ? "是" : "否"} 剩余=${afterBatch?.batch?.remaining ?? "无"} 已入账=${afterBatch?.batch?.credited ?? "无"} 洗钱界面打开=${panel.ok ? "是" : "否"} 面板原文=${(panel.panel?.text || "空").slice(0, 60)} 提示原文=${(panel.panel?.toasts ?? []).join(" | ") || "无"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readReconcileState(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.snapshot?.locId ?? null };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
        }
        await closeIsolated(blockedCtx).catch(() => undefined);
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0513]?.status === "executed") {
      expect(rows[ROW_0513].problems, `0513 禁存储记录问题：${(rows[ROW_0513].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0513].recorded, "0513 应记录首开与刷新后的页面表现及提示原文").toBe(true);
      expect(rows[ROW_0513].storageDeniedVerified, "0513 禁存储环境应已验证（localStorage/sessionStorage 抛 SecurityError）").toBe(true);
      expect(rows[ROW_0513].reloadObserved, "0513 应记录刷新后的页面表现").toBe(true);
    }
    if (rows[ROW_0514]?.status === "executed") {
      expect(rows[ROW_0514].problems, `0514 刷新对账问题：${(rows[ROW_0514].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0514].launderRoundDone, "0514 洗钱一轮应完成").toBe(true);
      expect(rows[ROW_0514].buyDone, "0514 购买应完成").toBe(true);
      expect(rows[ROW_0514].menuHome, "0514 刷新后应回到续档首页并可出发").toBe(true);
      expect(rows[ROW_0514].resumeOk, "0514 点出发应续档成功").toBe(true);
      expect(rows[ROW_0514].recorded, "0514 应记录各项数值/状态").toBe(true);
      expect(rows[ROW_0514].noDoubleBookkeeping, "0514 逐项对账应一致（避免重复交易记账/旧余额误完成）").toBe(true);
    }
    if (rows[ROW_0515]?.status === "executed") {
      expect(rows[ROW_0515].problems, `0515 洗钱批次问题：${(rows[ROW_0515].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0515].batchRecorded, "0515 应记录批次投入金额与剩余时间").toBe(true);
      expect(rows[ROW_0515].resumeOk, "0515 刷新续档应成功").toBe(true);
      expect(rows[ROW_0515].recorded, "0515 应记录刷新后续档结果与实际表现").toBe(true);
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0513]?.status ?? "", "0513 应实际执行").toBe("executed");
    expect(rows[ROW_0514]?.status ?? "", "0514 应实际执行").toBe("executed");
    expect(rows[ROW_0515]?.status ?? "", "0515 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
