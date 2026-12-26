/**
 * ROW-320 RN-1127-0516~0518｜刷新后教程进度保留 / 倒地状态刷新后的规则 / 成交未取货款时刷新后的实际恢复表现
 * 一句话目的：隔离单机 slot（?backend=local&slot=b09_320）顺序覆盖三行：
 *            ① 监狱内站位烙印经纪人 → 真实交互打开对话并点答案完成首个教程目标（kol=1、done 含 prison_talk）→ 记录教程目标 → g.save → 刷新先主菜单 → 点「出发」→ 回监狱场景 → 教程目标与刷新前一致；
 *            ② 产品 travel.go 进迈阿密城市 → 非 kill 自伤触发倒地 → g.save → 刷新先主菜单 → 点「出发」（按源码落 map）→ 产品 travel.go 回城 → 记录刷新后续档实际状态与提示原文（记录型，不预设恢复规则/不判通过或失败）；
 *            ③ 城内建立红名（真实按 T 优先，失败回退 GM，记录 method；入口在 flow helper 内）→ 搜刮城市容器拿可售物品 → 销赃成交且不领取待领货款 → 记录待领货款金额
 *            → g.save → 刷新先主菜单 → 点「出发」→ 回城到现金区核对并记录待领货款（记录型，不判未确认规则通过或失败）。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1）：
 *   - 隔离：incognito 新 context + 独立 slot b09_320；GM 仅：自伤触发倒地（setup）、红名回退（仅真实按 T 失败时 setup，记录 method）、收尾必要恢复；
 *     不刷敌/不发枪/不刷车；结束关闭 context，不触碰 lane/共享房/联机会话。不写死坐标（findStandFor 运行时读取交互点 + 单次 tpToPoint；容器/销赃/现金区目标运行时读取）。
 *   - HP/红名守卫口径：本 spec 含 0517 倒地/HP 真实链路 → 禁止锁血（保留真实伤害链路）；0518 红名入口封装在独占 flow helper（soloSwitchToCriminal）内；
 *     已在 merge 请求登记 ROW-320 至 test/tools/check-god-guard.mjs 的 HP_EXEMPT（校验倒地/HP 刷新后表现，保留真实伤害链路）。
 *   - 源码口径（D:\codes\redname @ c911bce52c 只读）：
 *       教程：core/systems/guide.ts:82-92,153-162,202-259,367-386,669-704（profile.sys.guide {done,flags}；CHAIN 首步 prison_talk「和烙印经纪人谈谈」done=kol>=1；
 *             次步 prison_spit「挑衅转播镜头」done=kol>=2；setGuideFlag→syncTutorial 立即写 done；currentObjective）；core/systems/talks.ts:18-126（首次对话 stage kol 0→1 outcome kol_quest）；
 *             core/systems/shop.ts:777-805 registerInteraction("tattooist")（菜单「交谈」→ dialogue kolschikTalk）；core/locations/prison.ts:145-146,175-176 交互点 radius 2.8；
 *             core/systems/controls.ts:184-198 ctl.interact（需在交互半径内）；flows/dialogue.mjs openDialogue（ctl.interact menu inter:tattooist option speak）。
 *       倒地：core/systems/downed.ts（city/演练场 eligible）；backend/local/gm.ts:49-51 selfDamage→tools.selfDamage；flows/g5-dev-g5-03.mjs readDownedSnapshot/triggerDownedForRefresh；
 *             刷新落点 core/game.ts:802,842 + ui/panels/servers.ts:1152-1172 registerBootStep（where=roam → showHome → panels.open("map") → 产品 travel.go roam 回城）。
 *       成交未取货款：service-blueprints.json svc_fence_buyer.allowedFactions=["criminal"]（core/systems/city/index.ts:1687-1695 fenceRoleBlock 仅红名可成交）；
 *             core/systems/city/index.ts:1698-1740 sellSlots/city_fence；core/systems/city/cashSettlement.ts:206-227 putCash、:174-180 projectCashZoneData（city_cash inter.data 投影）；
 *             flows/b02-dev-b02-10.mjs（容器搜刮/销赃面板/现金区状态）；flows/g6-dev-g6-03.mjs readAllCashZones。
 *       存档/主菜单：core/soloSave.ts:4-89；core/game.ts:492-520,802,842；main.ts:1138-1149,1462；ui/boot.ts:18-27；ui/panels/servers.ts:104-116,1152-1172。
 *   - 等待全部 pollUntil（对话/教程/倒地/销赃结算/刷新主菜单/出发续档/待领货款）；不写死 sleep 代替回读。
 *   - 硬断言只读产品状态/DOM：0516 完成部分教程目标+刷新续档成功+目标一致；0517 触发倒地+刷新续档成功+after 状态/提示原文记录完整（不判恢复方式）；
 *     0518 成交且待领>0+刷新续档成功+after 待领金额/分区/菜单原文记录完整（不判未确认规则）；problems=[]；unmetRows=[]；证据 >1KB。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame(browser,{slot:"b09_320"}) 成功（失败 → 三行 scene skip）
 *      动作：closeAllVisiblePanels；readTutorialState；截 00-env-solo.png
 *   A1 组 RN-1127-0516 刷新后教程进度保留
 *      前置：S0 就绪；completeTattooistTalk（findStandFor({id:"tattooist"}) → openDialogue 交谈 → 点答案/按 E → 轮询 done 含 prison_talk 且 kol>=1）；失败按 stage 行级 skip（input/state）
 *      动作：教程 before（done/flags/当前目标/HUD 任务卡）→ 截 01-tutorial-before-refresh.png → flushSoloSave → reloadSoloWaitMainMenu → 截 02-mainmenu-tutorial.png →
 *            clickRunResumeSolo({targetLocId:"prison"})（where=prison boot step 直接回监狱）→ 教程 after → 对比 done/flags/当前目标一致
 *      断言：完成部分教程目标（done 含 prison_talk、kol>=1）；刷新主菜单→出发→回监狱成功；after 与 before 教程目标一致（tutorialPreserved=true）；problems=[]
 *      证据：01-tutorial-before-refresh.png、02-mainmenu-tutorial.png
 *   A2 组 RN-1127-0517 倒地状态刷新后的规则
 *      前置：S0 就绪；产品 travel.go 进 roam；triggerDownedForRefresh（等免疫结束 → 非 kill 致命伤 → 等 downed）；失败按 stage 行级 skip（scene/state）
 *      动作：读刷新前倒地快照 → 截 03-downed-before-refresh.png → flushSoloSave → reloadSoloWaitMainMenu → 截 04-mainmenu-downed.png →
 *            clickRunResumeSolo({targetLocId:"roam"})（where=roam 落 map 再产品 travel.go 回城）→ 读刷新后状态/提示原文 → 截 05-after-resume-state.png →
 *            recoverDownedSolo（产品 ctl.respawn 恢复，隔离档收尾；不改断言）
 *      断言：触发倒地成功（beforeDowned=true）；刷新主菜单→出发→回城成功；after 状态/提示原文记录完整（记录型，不预设恢复规则、不判通过或失败）；problems=[]
 *      证据：03-downed-before-refresh.png、04-mainmenu-downed.png、05-after-resume-state.png
 *   A3 组 RN-1127-0518 成交未取货款时刷新后的实际恢复表现
 *      前置：S0 就绪；确保角色在城市存活；soloSwitchToCriminal（真实按 T 优先 / GM 回退，flow helper）；stageFencePendingCash（搜刮容器→销赃成交→不领取，待领>0）
 *      动作：readPendingCashSummary before（待领金额/分区明细）→ 截 06-pending-before-refresh.png → flushSoloSave → reloadSoloWaitMainMenu → 截 07-mainmenu-pending.png →
 *            clickRunResumeSolo({targetLocId:"roam"}) → readPendingCashSummary after（含现金区站位读菜单原文，不领取）→ 截 08-pending-after-reload.png
 *      断言：销赃成交成功且未领取（pendingBeforePositive=true、待领金额与分区记录）；刷新主菜单→出发→回城成功；after 待领货款金额/分区/菜单原文如实记录
 *            （记录型，不判未确认规则通过或失败）；problems=[]
 *      证据：06-pending-before-refresh.png、07-mainmenu-pending.png、08-pending-after-reload.png
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → closeIsolated(context) → attach/save
 *      断言：badShots=[]；三行 executed；各行 problems=[]；关键字段；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：openSoloGame 失败、reload 后主菜单未出现、点出发续档回场景失败、travel.go roam 进城失败、首次打开/新建角色进入场景失败
 *   - state：烙印经纪人站位/对话未推进教程；倒地未触发；角色身份/状态前置未恢复；红名身份前置未构造成功；城市容器/销赃目标一次性前置未满足；待领货款未产生
 *   - inventory：无
 *   - input：对话答案点击失败；销赃面板/物品选择交互未就绪；主菜单「出发」点击失败
 *
 * 资源预算：隔离 incognito context + slot b09_320；GM 仅自伤触发倒地/红名回退/收尾恢复；不锁血（HP/倒地校验）；不改 lane/共享房；结束关闭 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-tutorial-before-refresh.png、02-mainmenu-tutorial.png、03-downed-before-refresh.png、04-mainmenu-downed.png、05-after-resume-state.png、
 *   06-pending-before-refresh.png、07-mainmenu-pending.png、08-pending-after-reload.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言 → 截图完整性 → unmetRows===[]。
 * 预期耗时：4–8 分钟（openSolo 15–40s + 对话/教程 10–30s + reload 20–40s + travel roam + 倒地 + reload 30–60s + 红名/搜刮/销赃 30–90s + reload 30–60s + 收尾；test.setTimeout 720s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame as openSoloGameRaw, closeAllVisiblePanels, readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { flushSoloSave } from "../flows/g5-dev-g5-06.mjs";
import { readDownedSnapshot, triggerDownedForRefresh } from "../flows/g5-dev-g5-03.mjs";
import { reloadSoloWaitMainMenu, clickRunResumeSolo } from "../flows/g5-dev-g5-08.mjs";
import {
  readTutorialState, normalizeTutorial, completeTattooistTalk, soloSwitchToCriminal,
  stageFencePendingCash, readPendingCashSummary, recoverDownedSolo, travelAndRead,
} from "../flows/g5-dev-g5-10.mjs";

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

const CASE_ID = "ROW-320";
const ROW_0516 = "RN-1127-0516";
const ROW_0517 = "RN-1127-0517";
const ROW_0518 = "RN-1127-0518";
const SOLO_SLOT = "b09_320";

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0516]: { status: "pending" }, [ROW_0517]: { status: "pending" }, [ROW_0518]: { status: "pending" } };
const summary = { wi: "DEV-G5-10", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRows: [ROW_0516, ROW_0517, ROW_0518],
      name: "RN-1127-0516~0518｜刷新后教程进度保留 / 倒地状态刷新后的规则 / 成交未取货款时刷新后的实际恢复表现",
      module: "存档与联机", wi: "DEV-G5-10",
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
const downBrief = (st) => (st ? {
  ok: st.ok === true, locId: st.locId ?? null, locName: st.locName ?? null, locKind: st.locKind ?? null, stateKind: st.stateKind ?? null,
  downed: st.downed === true, downLeftSec: st.downLeftSec ?? null,
  player: st.player ? { x: st.player.x, y: st.player.y, z: st.player.z, hp: st.player.hp, maxHp: st.player.maxHp, alive: st.player.alive, downPool: st.player.downPool } : null,
  action: st.action ?? null, panels: st.panels ?? [], fatalText: st.fatalText ?? "",
  downedScreen: st.downedScreen ? { present: st.downedScreen.present, visible: st.downedScreen.visible, title: st.downedScreen.title, desc: st.downedScreen.desc, actions: st.downedScreen.actions ?? [] } : null,
  loadingVisible: st.loadingVisible === true,
} : null);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-320｜单机存档刷新与安全重进", () => {
  test("RN-1127-0516~0518｜教程进度 / 倒地状态 / 成交未取货款刷新", async ({ game }, testInfo) => {
    test.setTimeout(720_000);
    const { browser } = game;
    saveResult(testInfo);
    let solo = null;
    let page = null;
    let context = null;

    try {
      await test.step("S0 隔离单机档（slot b09_320）", async () => {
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
        const tut = normalizeTutorial(await readTutorialState(page));
        summary.setup.solo = { ok: tut.ok === true, locId: tut.locId ?? null, identity: tut.identity ?? null, step: tut.currentStepId ?? null, title: tut.currentTitle ?? null, url: solo.url };
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_320）初始现场");
        addStep(testInfo, "S0 隔离单机档", tut.ok ? "passed" : "failed", `URL=${solo.url} 场景=${tut.locId ?? "无"} 身份=${tut.identity ?? "无"} 当前教程目标=${tut.currentTitle ?? "无"}（${tut.currentStepId ?? "无"}）`);
      });

      await test.step("A1 组 RN-1127-0516 刷新后教程进度保留", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0516, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const initialTut = normalizeTutorial(await readTutorialState(page));
        summary.observed.tutorialInitial = { done: initialTut.done ?? [], flags: initialTut.flags ?? {}, currentStepId: initialTut.currentStepId ?? null, currentTitle: initialTut.currentTitle ?? null, locId: initialTut.locId ?? null };
        const talk = await completeTattooistTalk(page, { timeoutMs: 6_000 });
        summary.observed.tattooistTalk = { ok: talk.ok, stage: talk.stage, reason: talk.reason ?? null, stand: talk.stand, open: talk.open, dialogue: talk.dialogue, click: talk.click };
        if (!talk.ok) {
          const kind = (talk.stage === "stand" || talk.stage === "input") ? "input" : "state";
          markRowFailed(testInfo, ROW_0516, kind, `教程首个目标未完成（${talk.stage}:${talk.reason ?? "unknown"}）`);
          return;
        }
        const beforeTut = await (async () => {
          const st = normalizeTutorial(await readTutorialState(page));
          return { ...st, talkDone: true };
        })();
        await shot(page, testInfo, "01-tutorial-before-refresh.png", "刷新前教程目标（已完成首个目标：和烙印经纪人谈谈）");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0516 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0516, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuTut = reload.menu;
        await shot(page, testInfo, "02-mainmenu-tutorial.png", "刷新后主菜单（教程进度续档前）");
        const resume = await clickRunResumeSolo(page, { targetLocId: "prison", reason: "ROW-320-0516" });
        summary.observed.resume0516 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0516, kind, `点「出发」续档回红名号失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const afterTut = normalizeTutorial(await readTutorialState(page));
        const doneSame = JSON.stringify(beforeTut.done ?? []) === JSON.stringify(afterTut.done ?? []);
        const flagsSame = JSON.stringify(beforeTut.flags ?? {}) === JSON.stringify(afterTut.flags ?? {});
        const stepSame = (beforeTut.currentStepId ?? null) === (afterTut.currentStepId ?? null);
        const titleSame = (beforeTut.currentTitle ?? null) === (afterTut.currentTitle ?? null);
        const tutorialCompleted = (beforeTut.done ?? []).includes("prison_talk") && Number(beforeTut.flags?.kol ?? 0) >= 1;
        const tutorialPreserved = doneSame && flagsSame && stepSame && titleSame;
        const problems = [];
        const limits = [];
        if (!tutorialCompleted) problems.push(`完成部分教程目标失败（done=${(beforeTut.done ?? []).join(",") || "空"} kol=${beforeTut.flags?.kol ?? 0}）`);
        if (!afterTut.ok) problems.push(`刷新后教程状态不可读（${afterTut.reason ?? "unknown"}）`);
        if (afterTut.ok && !tutorialPreserved) problems.push(`刷新后教程目标与刷新前不一致（doneSame=${doneSame} flagsSame=${flagsSame} stepSame=${stepSame} titleSame=${titleSame}；before done=${(beforeTut.done ?? []).join(",") || "空"} kol=${beforeTut.flags?.kol ?? 0} step=${beforeTut.currentStepId ?? "无"} → after done=${(afterTut.done ?? []).join(",") || "空"} kol=${afterTut.flags?.kol ?? 0} step=${afterTut.currentStepId ?? "无"}）`);
        if (!save?.ok) limits.push(`g.save() 落盘回读异常（${save?.reason ?? "unknown"} state=${save?.state ?? "无"}）；pagehide 仍会触发保存`);
        limits.push(`教程目标判定：profile.sys.guide done/flags + CHAIN 首位未完成步骤（core/systems/guide.ts:202-259）；刷新前 done=${(beforeTut.done ?? []).join(",") || "空"} flags.kol=${beforeTut.flags?.kol ?? 0} 当前目标「${beforeTut.currentTitle ?? "无"}」；刷新后 done=${(afterTut.done ?? []).join(",") || "空"} flags.kol=${afterTut.flags?.kol ?? 0} 当前目标「${afterTut.currentTitle ?? "无"}」`);
        limits.push(`交互路径：findStandFor({id:"tattooist"}) 运行时站位 → ctl.interact menu inter:tattooist option speak 打开对话 → 真实点击答案按钮（outcome kol_quest）→ setGuideFlag→syncTutorial 写 done；刷新落屏：where=prison → registerBootStep 直接 travel.go prison（主菜单→出发→回监狱）`);
        limits.push("HUD 任务卡文本：before=" + JSON.stringify(beforeTut.hudTexts ?? []) + " after=" + JSON.stringify(afterTut.hudTexts ?? []));
        for (const x of limits) summary.limitations.push(`0516 ${x}`);
        rows[ROW_0516] = {
          status: "executed",
          recorded: true,
          tutorialCompleted,
          tutorialPreserved,
          resumeOk: resume.ok === true,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: beforeTut,
          after: afterTut,
          compare: { doneSame, flagsSame, stepSame, titleSame },
          menuAfterReload: { panelOpen: menuTut?.panelOpen === true, viewVisible: menuTut?.viewVisible === true, runBtn: menuTut?.runBtn ?? null, where: menuTut?.where ?? null, slotKeys: menuTut?.slotKeys ?? [], hasSlotSave: menuTut?.hasSlotSave === true },
          talk: { ok: talk.ok === true, stand: talk.stand, dialogue: talk.dialogue, click: talk.click },
          limitations: limits,
          problems,
          sourceMap: "core/systems/guide.ts:82-92,153-162,202-259,367-386,669-704；core/systems/talks.ts:18-126；core/systems/shop.ts:777-805；core/locations/prison.ts:145-146,175-176；core/systems/controls.ts:184-198；ui/panels/codex.ts:492-520；ui/hudRegistry.ts:105-200；flows/dialogue.mjs；flows/tp.mjs findStandFor；flows/g5-dev-g5-10.mjs readTutorialState/completeTattooistTalk；flows/g5-dev-g5-08.mjs reloadSoloWaitMainMenu/clickRunResumeSolo",
          visualEvidence: ["screenshot:01-tutorial-before-refresh.png", "screenshot:02-mainmenu-tutorial.png"],
        };
        addStep(testInfo, "0516 刷新后教程进度保留", problems.length ? "failed" : "passed",
          `已完成目标=和烙印经纪人谈谈 刷新前 done=${(beforeTut.done ?? []).join(",") || "空"} kol=${beforeTut.flags?.kol ?? 0} 当前目标=${beforeTut.currentTitle ?? "无"} → 刷新续档后 done=${(afterTut.done ?? []).join(",") || "空"} kol=${afterTut.flags?.kol ?? 0} 当前目标=${afterTut.currentTitle ?? "无"} 一致=${tutorialPreserved ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("A2 组 RN-1127-0517 倒地状态刷新后的规则", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0517, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const cur0 = await readSoloState(page);
        if (cur0?.locId !== "roam") {
          const travel = await travelAndRead(page, "roam", { reason: "ROW-320-0517-roam" });
          summary.observed.travelRoam0517 = travel;
          if (!travel.ok) { markRowFailed(testInfo, ROW_0517, "scene", `产品 travel.go 进入迈阿密城市失败（${travel.reason ?? "unknown"}；场景/入口未就绪）`); return; }
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        }
        const trig = await triggerDownedForRefresh(page, { timeoutMs: 8_000 });
        summary.observed.triggerDowned = { ok: trig.ok, fate: trig.fate, reason: trig.reason ?? null, dmg: trig.dmg ?? null, immune: trig.immune ?? null };
        if (!trig.ok) { markRowFailed(testInfo, ROW_0517, "state", `倒地一次性前置未满足（${trig.reason ?? "unknown"}）`); return; }
        const beforeDown = await readDownedSnapshot(page);
        await shot(page, testInfo, "03-downed-before-refresh.png", "刷新前角色倒地状态（hp/action/倒地屏）现场");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0517 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0517, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuDown = reload.menu;
        await shot(page, testInfo, "04-mainmenu-downed.png", "刷新后主菜单（倒地状态续档前）");
        const resume = await clickRunResumeSolo(page, { targetLocId: "roam", reason: "ROW-320-0517" });
        summary.observed.resume0517 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0517, kind, `点「出发」续档回迈阿密城市失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const afterDown = await readDownedSnapshot(page);
        await shot(page, testInfo, "05-after-resume-state.png", "刷新续档进游戏后角色实际状态与提示原文现场");
        const recover = await recoverDownedSolo(page, { timeoutMs: 9_000 });
        summary.observed.recover0517 = { ok: recover.ok, method: recover.method, reason: recover.reason ?? null, before: recover.before, after: recover.after };
        const promptOriginal = afterDown?.fatalText || afterDown?.downedScreen?.desc || afterDown?.downedScreen?.title || "";
        const problems = [];
        const limits = [];
        if (!beforeDown?.ok || beforeDown.downed !== true) problems.push("刷新前倒地状态未记录（downed!=true）");
        if (!afterDown?.ok) problems.push(`刷新后续档角色状态不可读（${afterDown?.reason ?? "unknown"}）`);
        if (afterDown?.locId !== "roam") problems.push(`续档后未回到迈阿密城市场景（loc=${afterDown?.locId ?? "无"}）`);
        limits.push(`刷新前：scene=${beforeDown?.locId ?? "无"} stateKind=${beforeDown?.stateKind ?? "无"} downed=${beforeDown?.downed === true ? "是" : "否"} hp=${beforeDown?.player?.hp ?? "无"} action=${beforeDown?.action?.kind ?? "无"}`);
        limits.push(`刷新后续档实际表现（记录型，不预设未确认恢复规则、不判通过或失败）：scene=${afterDown?.locId ?? "无"} stateKind=${afterDown?.stateKind ?? "无"} downed=${afterDown?.downed === true ? "是" : "否"} hp=${afterDown?.player?.hp ?? "无"} alive=${afterDown?.player?.alive ?? "无"} action=${afterDown?.action?.kind ?? "无"} downedScreen可见=${afterDown?.downedScreen?.visible === true ? "是" : "否"} 提示原文=「${promptOriginal || "无"}」`);
        limits.push(`刷新落屏路径：where=roam 非 prison/range → showHome → panels.open("map")（resumedViaMap=${resume.resumedViaMap ? "是" : "否"}）→ 产品 travel.go roam（miami.ts:24-35 pick→enterCity(g,"civilian",MIAMI_ID)）回城；收尾恢复=${recover.ok ? "成功(" + recover.method + ")" : "失败(" + (recover.reason ?? "unknown") + ")"}`);
        limits.push("HP/倒地守卫：本 spec 校验倒地/HP 真实链路，未锁血；GM 仅自伤触发倒地（setup）与收尾恢复；ROW-320 已在 merge 请求登记 HP_EXEMPT（待 merger 合并）");
        for (const x of limits) summary.limitations.push(`0517 ${x}`);
        rows[ROW_0517] = {
          status: "executed",
          recorded: Boolean(beforeDown?.ok && afterDown?.ok),
          beforeDowned: trig.ok === true && beforeDown?.downed === true,
          resumeOk: resume.ok === true,
          resumedViaMap: resume.resumedViaMap === true,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: downBrief(beforeDown),
          after: downBrief(afterDown),
          afterStateKind: afterDown?.stateKind ?? null,
          promptOriginal: String(promptOriginal).slice(0, 240),
          recover,
          menuAfterReload: { panelOpen: menuDown?.panelOpen === true, viewVisible: menuDown?.viewVisible === true, runBtn: menuDown?.runBtn ?? null, where: menuDown?.where ?? null, slotKeys: menuDown?.slotKeys ?? [], hasSlotSave: menuDown?.hasSlotSave === true },
          limitations: limits,
          problems,
          sourceMap: "core/systems/downed.ts；core/systems/tools.ts:864；backend/local/gm.ts:49-51；flows/g5-dev-g5-03.mjs readDownedSnapshot/triggerDownedForRefresh；flows/g1-dev-g1-10.mjs forceDowned；core/game.ts:492-520,802,842；ui/panels/servers.ts:104-116,1152-1172；core/locations/miami.ts:24-35；core/systems/city/index.ts:466-481；flows/g5-dev-g5-10.mjs recoverDownedSolo/travelAndRead；flows/g5-dev-g5-08.mjs reloadSoloWaitMainMenu/clickRunResumeSolo",
          visualEvidence: ["screenshot:03-downed-before-refresh.png", "screenshot:04-mainmenu-downed.png", "screenshot:05-after-resume-state.png"],
        };
        addStep(testInfo, "0517 倒地状态刷新后的规则", problems.length ? "failed" : "passed",
          `刷新前 倒地=${beforeDown?.downed ? "是" : "否"} hp=${beforeDown?.player?.hp ?? "无"} → 刷新续档后 场景=${afterDown?.locId ?? "无"} 状态=${afterDown?.stateKind ?? "无"} hp=${afterDown?.player?.hp ?? "无"} 提示原文=「${(promptOriginal || "无").slice(0, 60)}」 落屏经地图=${resume.resumedViaMap ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });

      await test.step("A3 组 RN-1127-0518 成交未取货款时刷新后的实际恢复表现", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0518, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        let cur = await readDownedSnapshot(page);
        if (cur?.locId !== "roam") {
          const tr = await travelAndRead(page, "roam", { reason: "ROW-320-0518-roam" });
          if (!tr.ok) { markRowFailed(testInfo, ROW_0518, "scene", `产品 travel.go 进入迈阿密城市失败（${tr.reason ?? "unknown"}；场景/入口未就绪）`); return; }
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          cur = await readDownedSnapshot(page);
        }
        if (!(cur?.stateKind === "alive" && cur?.player?.alive === true && cur?.downed !== true)) {
          const rec = await recoverDownedSolo(page, { timeoutMs: 9_000 });
          summary.observed.recoverBefore0518 = { ok: rec.ok, method: rec.method, reason: rec.reason ?? null };
          cur = await readDownedSnapshot(page);
        }
        if (!(cur?.stateKind === "alive" && cur?.player?.alive === true && cur?.downed !== true)) {
          markRowFailed(testInfo, ROW_0518, "state", `角色身份/状态前置未满足（state=${cur?.stateKind ?? "无"} loc=${cur?.locId ?? "无"}）`);
          return;
        }
        const crim = await soloSwitchToCriminal(page);
        summary.setup.criminal = { ok: crim.ok, method: crim.method, before: crim.before, after: crim.after ? { identity: crim.after.identity, masked: crim.after.masked, locId: crim.after.locId } : null, reason: crim.reason ?? null, gm: crim.gm ?? null };
        if (!crim.ok) { markRowFailed(testInfo, ROW_0518, "state", `红名身份前置未构造成功（${crim.reason ?? "unknown"}）`); return; }
        const stage = await stageFencePendingCash(page, { testInfo, why: "ROW-320" });
        summary.setup.fence = { ok: stage.ok, stage: stage.stage, reason: stage.reason ?? null, loot: stage.loot, fence: stage.fence, deal: stage.deal, pending: stage.pending };
        if (!stage.ok) {
          const inputStages = ["fence-panel", "fence-stage", "fence-click"];
          if (inputStages.includes(stage.stage)) markRowFailed(testInfo, ROW_0518, "input", `销赃交互未就绪（${stage.stage}:${stage.reason ?? "unknown"}；menu/站位）`);
          else markRowFailed(testInfo, ROW_0518, "state", `城市容器/销赃目标一次性前置未满足（${stage.stage}:${stage.reason ?? "unknown"}）`);
          return;
        }
        const beforePending = await readPendingCashSummary(page, { standForCash: false });
        await shot(page, testInfo, "06-pending-before-refresh.png", "刷新前销赃成交未领取：现金区待领货款现场");
        const save = await flushSoloSave(page);
        const reload = await reloadSoloWaitMainMenu(page);
        summary.observed.reload0518 = { ok: reload.ok, stage: reload.stage, reason: reload.reason ?? null, ms: reload.ms ?? null, reloadError: reload.reloadError ?? null };
        if (!reload.ok) { markRowFailed(testInfo, ROW_0518, "scene", `刷新后未出现主菜单（${reload.stage}:${reload.reason ?? "unknown"}）`); return; }
        const menuPending = reload.menu;
        await shot(page, testInfo, "07-mainmenu-pending.png", "刷新后主菜单（待领货款续档前）");
        const resume = await clickRunResumeSolo(page, { targetLocId: "roam", reason: "ROW-320-0518" });
        summary.observed.resume0518 = { ok: resume.ok, stage: resume.stage, reason: resume.reason ?? null, runClick: resume.runClick, afterRun: resume.afterRun, travel: resume.travel, resumedViaMap: resume.resumedViaMap };
        if (!resume.ok) {
          const kind = resume.stage === "click" ? "input" : "scene";
          markRowFailed(testInfo, ROW_0518, kind, `点「出发」续档回迈阿密城市失败（${resume.stage}:${resume.reason ?? "unknown"}）`);
          return;
        }
        const afterPending = await readPendingCashSummary(page, { standForCash: true, testInfo, reason: "ROW-320-cash-after" });
        await shot(page, testInfo, "08-pending-after-reload.png", "刷新续档回城后到现金区核对并记录待领货款现场");
        const problems = [];
        const limits = [];
        if (!beforePending.ok) problems.push("刷新前待领货款未记录");
        if (!afterPending.ok) problems.push("续档后待领货款未记录");
        if (beforePending.totalCash <= 0) problems.push(`刷新前待领货款应 > 0（total=${beforePending.totalCash}）`);
        if (afterPending.identity !== "criminal" && afterPending.identity !== null) limits.push(`续档后身份为 ${afterPending.identity}（红名离城/刷新后按实测记录）`);
        limits.push(`待领货款记录（记录型，不判未确认规则通过或失败）：刷新前 total=${beforePending.totalCash} 分区=${JSON.stringify((beforePending.zonesWithCash ?? []).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners })))} 现金=${beforePending.cash ?? "无"}；刷新后 total=${afterPending.totalCash} 分区=${JSON.stringify((afterPending.zonesWithCash ?? []).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners })))} 现金=${afterPending.cash ?? "无"}`);
        limits.push(`现金区站位核对（不领取）：ok=${afterPending.menu?.ok ?? false} 区域=${afterPending.menu?.zoneId ?? "无"} 待领=${afterPending.menu?.zoneCash ?? "无"} 菜单=${JSON.stringify((afterPending.menu?.menu?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked })))}`);
        limits.push(`成交链：红名 method=${crim.method}（真实按 T 优先，失败回退 GM，记录 method）→ 搜刮容器 ${stage.loot?.container?.id ?? "无"}（${stage.loot?.pick?.id ?? "无"}）→ 销赃成交（不领取）；待领货款读 city_cash inter.data 投影（cashSettlement.ts:174-180 projectCashZoneData；客户端剥离 cashSettlement）`);
        limits.push(`刷新落屏路径：where=roam → 主菜单 → 出发 → ${resume.resumedViaMap ? "全局地图 map → " : ""}产品 travel.go roam 回城；刷新期间 offline advance 不改变已结算待领 ledger（按实测记录）`);
        limits.push("红名入口封装在 flow helper；本 spec 含 0517 倒地/HP 真实链路未锁血，ROW-320 已登记 merge 请求 HP_EXEMPT");
        for (const x of limits) summary.limitations.push(`0518 ${x}`);
        rows[ROW_0518] = {
          status: "executed",
          recorded: Boolean(beforePending.ok && afterPending.ok),
          pendingBeforePositive: beforePending.totalCash > 0,
          resumeOk: resume.ok === true,
          resumedViaMap: resume.resumedViaMap === true,
          criminalMethod: crim.method,
          save: { ok: save?.ok === true, state: save?.state ?? null, reason: save?.reason ?? null },
          before: beforePending,
          after: afterPending,
          pendingBefore: beforePending.totalCash,
          pendingAfter: afterPending.totalCash,
          samePending: beforePending.totalCash === afterPending.totalCash,
          deal: stage.deal ?? null,
          loot: stage.loot ? { ok: stage.loot.ok, container: stage.loot.container, pick: stage.loot.pick, conserved: stage.loot.conserved } : null,
          fence: stage.fence ?? null,
          menuAfterReload: { panelOpen: menuPending?.panelOpen === true, viewVisible: menuPending?.viewVisible === true, runBtn: menuPending?.runBtn ?? null, where: menuPending?.where ?? null, slotKeys: menuPending?.slotKeys ?? [], hasSlotSave: menuPending?.hasSlotSave === true },
          limitations: limits,
          problems,
          sourceMap: "shared/dictionaries/service-blueprints.json svc_fence_buyer(allowedFactions=[criminal])；core/systems/city/index.ts:1643-1740（fenceRoleBlock/sellSlots/city_fence）；core/systems/city/cashSettlement.ts:174-227（projectCashZoneData/putCash）；core/systems/miami.ts:24-35；core/systems/city/index.ts:466-481；flows/b02-dev-b02-10.mjs；flows/g6-dev-g6-03.mjs readAllCashZones；flows/mask.mjs:185-213（真实 T 优先+GM 回退口径）；flows/g5-dev-g5-10.mjs soloSwitchToCriminal/stageFencePendingCash/readPendingCashSummary；flows/g5-dev-g5-08.mjs reloadSoloWaitMainMenu/clickRunResumeSolo",
          visualEvidence: ["screenshot:06-pending-before-refresh.png", "screenshot:07-mainmenu-pending.png", "screenshot:08-pending-after-reload.png"],
        };
        addStep(testInfo, "0518 成交未取货款时刷新后的实际恢复表现", problems.length ? "failed" : "passed",
          `红名方式=${crim.method} 成交物品=${stage.loot?.pick?.id ?? "无"} 刷新前待领=${beforePending.totalCash}（分区 ${(beforePending.zonesWithCash ?? []).length} 个）→ 刷新续档后待领=${afterPending.totalCash} 相同=${beforePending.totalCash === afterPending.totalCash ? "是" : "否"} 现金区菜单/提示=${(afterPending.menu?.menu?.options ?? []).map((o) => o.text).join("/") || "无"} 落屏经地图=${resume.resumedViaMap ? "是" : "否"} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readSoloState(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.locId ?? null };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
        }
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0516]?.status === "executed") {
      expect(rows[ROW_0516].problems, `0516 教程刷新问题：${(rows[ROW_0516].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0516].tutorialCompleted, "0516 应先完成部分教程目标（prison_talk/kol>=1）").toBe(true);
      expect(rows[ROW_0516].resumeOk, "0516 刷新续档应成功").toBe(true);
      expect(rows[ROW_0516].tutorialPreserved, "0516 刷新后教程目标应与刷新前一致").toBe(true);
      expect(rows[ROW_0516].recorded, "0516 应记录刷新前后教程目标").toBe(true);
    }
    if (rows[ROW_0517]?.status === "executed") {
      expect(rows[ROW_0517].problems, `0517 倒地刷新问题：${(rows[ROW_0517].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0517].beforeDowned, "0517 刷新前应处于倒地状态").toBe(true);
      expect(rows[ROW_0517].resumeOk, "0517 刷新续档应成功").toBe(true);
      expect(rows[ROW_0517].recorded, "0517 应记录刷新后实际状态与提示原文").toBe(true);
    }
    if (rows[ROW_0518]?.status === "executed") {
      expect(rows[ROW_0518].problems, `0518 待领货款刷新问题：${(rows[ROW_0518].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0518].pendingBeforePositive, "0518 刷新前应存在待领货款").toBe(true);
      expect(rows[ROW_0518].resumeOk, "0518 刷新续档应成功").toBe(true);
      expect(rows[ROW_0518].recorded, "0518 应记录刷新前后待领货款实际表现").toBe(true);
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0516]?.status ?? "", "0516 应实际执行").toBe("executed");
    expect(rows[ROW_0517]?.status ?? "", "0517 应实际执行").toBe("executed");
    expect(rows[ROW_0518]?.status ?? "", "0518 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
