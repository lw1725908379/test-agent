/**
 * ROW-317 RN-1127-0502｜不满足可进入条件时检查战场入口（单机帮派冲突页）
 * 一句话目的：在隔离单机 slot（?backend=local&slot=b09_317）经 GM deposit（setup）+ 产品命令 gangs.foundGang 建单机帮派 → 按运行期键位打开帮派面板并真实点「冲突」页 →
 *            记录预约状态（wars/bids/时钟/冲突页空态或卡面原文）与 HUD 是否有可进入提示 → 在无可用入口时尝试进入（无入口记录 + 产品命令 gangs.joinWar 返回原文），
 *            验证不满足条件时提前进入被阻止；联机托管地盘战不纳入支持性结论。
 *
 * 设计原则（rn-spec-batch-upgrade §5.1）：
 *   - 隔离：incognito 新 context + 独立 slot b09_317（openSoloGame，空 localStorage）；GM 仅 deposit（开户+$500,000 存款）做 foundGang 门槛 setup；
 *     结束关闭 context，不触碰 lane/共享房/联机会话。不写死坐标（本行不涉及站位/TP）。
 *   - 源码口径（D:\codes\redname @ c911bce52c 只读）：
 *       帮派面板 `ui/panels/gang.ts:248-345`（mode=syncing|gate|main；main 四页签 帮派/冲突/生意控制/成员）；
 *       冲突页数据 `ui/panels/gangLive.ts:221-278 realmConflicts` ← `realm-ui/realmContest.ts:519-528 buildRealmConflictsData`
 *       （本地 `backend/local/clan.ts:107-196 contests()` 由 gangs.wars/businesses/districts bids 生成回合；`core/realm.ts:262-266 contestRole`
 *       仅 sides 含本帮(side)或有本帮出价(bidder) 才非 none）；冲突页 DOM `ui-components/web/gang-land/gang-view/conflictTab.ts:159-367`
 *       （`article.rn-pc-gv-war[data-war-id]`、空态「当前没有进行中的战争」、join 按钮仅 w.onJoin 存在时显示且 disabled 同步）；
 *       参战判定 `core/systems/gangs/wars.ts:36-67 warEntryStatus/warJoinBlock/canJoinWar`（!hasServer/resolved/未入围/未到 prepareH 等均不可进入）；
 *       `core/systems/gangs/index.ts:127-132 gangs.joinWar`（无未结算战争 → 「战争不存在」）；
 *       HUD chip `ui/panels/gang.ts:390-407 registerHudChip("war_entry")`（本地 worldContests:false 走 wars.find(canJoinWar)；label 源码「公会战可进入」，
 *       CSV 写「地盘战可进入」，两者都扫并按实测记录）；
 *       建帮 `core/systems/gangs/management.ts:245-256 foundGang`（需 bankOpen + 存款≥5500：realm-economy-rules.json gang.foundCost）；
 *       `main.ts:1138-1149` / `ui/panels/servers.ts:104-116,1152-1172`（单机启动先主菜单→出发→红名号）。
 *   - 等待全部 pollUntil（货梯过场门禁/deposit/foundGang/面板/页签/点击反馈）；无固定 sleep 代替回读。
 *   - 首次登船货梯过场输入门禁（2026-12-18 本地失败根因，按 #127 结论修根因、不放宽阈值）：
 *       `main.ts:1676-1683` 先隐藏 loading 再 `freight.enter(...)` 挂 `iframe.freight-arrival`（`freightArrival.ts:34-54`，z-index 200 + `frame.focus()`）；
 *       `render/input.ts:236,924-1002` 的 KeyL 菜单键分发只挂父 window → 过场 iframe 持焦时按键被吞；
 *       隔离 incognito 空 localStorage 每次首进 prison 必播（`freightArrival.ts:36-40` visitKey 去重），`intro.js:219-226,599-602,658-667` 典型 20~25s。
 *       故 `waitLoc` 的「locId + loading 隐藏」不等于输入就绪（rn-dialog 铁律：载入阶段禁止 GM/键盘）。
 *       `waitFreightIntroClear` 用 pollUntil 只读探针轮询 iframe 卸载 / `document.activeElement` 回游戏页 / 游戏 shell 就绪，
 *       连续 3 次稳定采样（≥500ms）才放行，40s 上限（覆盖典型时长、留环境余量但不无限放大）；超时记 failed 中文步骤并
 *       throw「前置未满足(输入): 货梯过场未结束…」，不 skip、不伪造 `__panels.open`、不固定 sleep。
 *   - 硬断言只读产品状态/DOM：建帮成功、帮派面板 main 模式 + 冲突页签选中、预约状态与入口反馈记录完整、提前进入被阻止（无可用入囗/命令拒绝/HUD 无提示）、
 *     onlineHostedConclusion=false、problems=[]、证据 >1KB（阈值未因门禁改动）。
 *   - 独立日志：`intro-gate.jsonl` 记 `introClearedMs` / `introProbe`（首次+末次采样、稳定次数）中文诊断；
 *     中文 steps 与 result.json 的 setup.introGate / observed.open / observed.introGateAtOpen 同源；finally attach 该日志。
 *   - 资源预算：隔离 incognito context + slot b09_317；GM 仅 deposit（setup）；不刷物品/车辆/敌人、不建红名；结束关闭 context；门禁最多多等 40s。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：openSoloGame(browser,{slot:"b09_317"}) 成功（隔离 incognito + 单机入口 + 主菜单出发 → 红名号；失败 → 0502 scene 硬失败留证）
 *      动作：page.bringToFront（不按键）→ waitFreightIntroClear（S0.1 过场门禁）→ closeAllVisiblePanels；读 readGangWarState；截 00-env-solo.png
 *   S0.1 货梯过场输入门禁（先于任何 GM/键盘）
 *      前置：隔离单机页已打开并置前；独立日志 intro-gate.jsonl 已初始化；探针只读 iframe/焦点/游戏态/加载层/视频字幕。
 *      动作：pollUntil 每 250ms 采 `readFreightIntroProbe`，连续 3 次 clean（iframe 卸载 + 焦点回游戏页 + g.p/loc/hasServer 就绪 + 无 loading 遮罩）才放行；上限 40s。
 *      断言：放行前不允许 GM deposit、 gangs.foundGang、KeyL 与页签点击；超时记 failed 步骤并 throw，不 skip。
 *      证据：intro-gate.jsonl（introClearedMs / introProbe / 首次+末次采样）、中文 steps「货梯过场输入门禁」、summary.setup.introGate；放行后 00-env-solo.png 才是正常 HUD。
 *      结果：GM/键盘通道解锁；门禁不改产品状态、无资源需清理；日志在 finally attach。
 *   A 组 RN-1127-0502 不满足可进入条件时检查战场入口
 *      前置：S0.1 过场门禁已放行；setupSoloGang（GM deposit 仅 setup → 产品命令 gangs.foundGang → 轮询 playerGang 存在）；失败 → state 硬失败留证
 *      动作：openGangConflictsTab（入口二次确认过场门禁 → 运行期键位 menu.gang 真实按键 → 帮派面板 main → 真实点「冲突」页签）→ 失败按 stage 行级留证（press/panel/tab→input；state→state）
 *            → 读 conflictState → 截 01-conflict-tab.png → attemptWarEntry（有可用 join 按钮则真实点击；否则记录无入口 + 产品命令 gangs.joinWar 返回原文）
 *            → 截 02-entry-attempt.png → closePanelsAndReadHud（关闭面板读 HUD 是否出现「公会战可进入/地盘战可进入」）→ 截 03-hud-no-entry.png
 *      断言：建帮成功（bankOpen+playerGang）；帮派面板 main + 冲突页签选中；预约状态/入口反馈记录完整；entryBlocked=true（未进入战场且入口不可用/命令拒绝）；
 *            hudEntryHintVisible=false；onlineHostedConclusion=false；problems=[]
 *      证据：01-conflict-tab.png、02-entry-attempt.png、03-hud-no-entry.png
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → closeIsolated(context) → attach/save
 *      断言：badShots=[]；0502 executed；problems=[]；unmetRows===[]。
 *
 * 前置 / skip 条件（全部 前置未满足）：
 *   - scene：openSoloGame 失败或出现致命提示页（场景/入口未就绪）
 *   - state：GM deposit 未生效/未开户；gangs.foundGang 被拒或无玩家帮派；帮派面板非 main 模式（gate/syncing）
 *   - inventory：无
 *   - input：货梯过场未结束（40s 门禁超时，failed 步骤 + throw，不 skip）；运行期帮派键按键失败；帮派面板打不开；冲突页签点击失败
 *
 * 资源预算：隔离 incognito context + slot b09_317；GM 仅 deposit（setup）；不改 lane/共享房；结束关闭 context；
 *           门禁无 GM/物品/身份/载具改动，只在最坏情况多等 40s；独立日志 intro-gate.jsonl 由 finally attach。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-env-solo.png、01-conflict-tab.png、02-entry-attempt.png、03-hud-no-entry.png、99-restored.png
 * 独立日志（assert.json evidence.logs）：intro-gate.jsonl、run.log；门禁超时仍写 failed 步骤与末次 introProbe 后抛错。
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → unmetRows 非空 跳过用例 → 已执行行硬断言（problems/recorded/entryBlocked/hud 无提示/onlineHostedConclusion）→ 截图完整性 → unmetRows===[]。
 * 预期耗时：1–2.5 分钟（openSolo 15–40s + 货梯过场门禁 0–40s（典型 20–25s）+ deposit/foundGang 5–15s + 按键/页签/尝试 5–10s + 收尾；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { openSoloGame as openSoloGameRaw, closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import {
  readGangWarState, setupSoloGang, openGangConflictsTab, attemptWarEntry, closePanelsAndReadHud, waitFreightIntroClear,
} from "../flows/g5-dev-g5-07.mjs";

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

const CASE_ID = "ROW-317";
const ROW_0502 = "RN-1127-0502";
const SOLO_SLOT = "b09_317";
const INTRO_LOG = "intro-gate.jsonl";
const INTRO_GATE_TIMEOUT_MS = 40_000;
const ONLINE_HOSTED = {
  included: false,
  status: "不纳入结论",
  reason: "联机托管地盘战（第二账号/共享据点/服务端 war 会话）不在本单机行支持性结论范围内；本行只验证单机帮派未预约开战/无 HUD 可进入提示时冲突页入口反馈与提前进入阻止",
};

const steps = [];
const shots = [];
const unmetRows = [];
const rows = { [ROW_0502]: { status: "pending" } };
const summary = { wi: "DEV-G5-07", caseId: CASE_ID, rows, observed: {}, setup: {}, cleanup: {}, limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: ROW_0502,
      name: "RN-1127-0502｜不满足可进入条件时检查战场入口",
      module: "基地经营与黑市劫案", wi: "DEV-G5-07",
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

test.describe("ROW-317｜单机帮派冲突页与战场入口", () => {
  test("RN-1127-0502｜不满足可进入条件时检查战场入口", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { browser } = game;
    saveResult(testInfo);
    // 独立诊断日志：货梯过场门禁的 introClearedMs / introProbe 中文诊断（与 steps、result.json 同源）。
    const introLogPath = testInfo.outputPath(INTRO_LOG);
    try { fs.writeFileSync(introLogPath, ""); } catch { /* 诊断日志不影响主流程 */ }
    const onIntroStep = (name, status, message) => addStep(testInfo, name, status, message);
    let solo = null;
    let page = null;
    let context = null;

    try {
      await test.step("S0 隔离单机档（slot b09_317）", async () => {
        solo = await openSoloGame(browser, { slot: SOLO_SLOT, reason: CASE_ID });
        page = solo.page;
        context = solo.context;
        if (!solo.ok || !page) {
          addStep(testInfo, "S0 隔离单机档", "failed", `隔离单机档未就绪（stage=${solo.stage} reason=${solo.reason ?? "unknown"}）`);
          summary.setup.solo = { ok: false, stage: solo.stage, reason: solo.reason ?? "unknown" };
          return;
        }
        // rn-dialog 铁律：载入/过场阶段禁止 GM 与键盘输入；bringToFront 不按键，门禁先于 closeAllVisiblePanels。
        await page.bringToFront().catch(() => undefined);
        let intro = null;
        try {
          intro = await waitFreightIntroClear(page, { timeoutMs: INTRO_GATE_TIMEOUT_MS, logPath: introLogPath, onStep: onIntroStep });
        } catch (err) {
          markRowFailed(testInfo, ROW_0502, "input", `货梯过场未结束（${String(err?.message ?? err).slice(0, 240)}）`);
          throw err;
        }
        summary.setup.introGate = {
          ok: intro.ok, introClearedMs: intro.introClearedMs, introProbe: intro.introProbe,
          firstProbe: intro.firstProbe, already: intro.already, samples: intro.samples,
          stableSamples: intro.stableSamples, introActiveSeen: intro.introActiveSeen, log: INTRO_LOG,
        };
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const st = await readGangWarState(page);
        summary.setup.solo = { ok: st.ok === true, remote: st.remote === true, hasServer: st.hasServer === true, locId: st.locId, url: solo.url };
        await shot(page, testInfo, "00-env-solo.png", "隔离单机档（slot b09_317）初始现场");
        addStep(testInfo, "S0 隔离单机档", st.ok ? "passed" : "failed", `URL=${solo.url} 单机=${st.remote ? "否" : "是"} 有州服=${st.hasServer ? "是" : "否"} 场景=${st.locId ?? "无"} 身份=${st.identity ?? "无"}`);
      });

      await test.step("A 组 RN-1127-0502 不满足可进入条件时检查战场入口", async () => {
        if (!solo?.ok || !page) {
          markRowFailed(testInfo, ROW_0502, "scene", `隔离单机档未就绪（${solo?.stage ?? "?"}:${solo?.reason ?? "unknown"}）`);
          return;
        }
        const setup = await setupSoloGang(page);
        summary.setup.gang = { ok: setup.ok, stage: setup.stage, reason: setup.reason ?? null, gm: setup.gm ?? [], found: setup.found ?? null, phases: setup.phases ?? [], playerGang: setup.state?.playerGang ?? null };
        if (!setup.ok) {
          const kind = setup.stage === "input" ? "input" : "state";
          markRowFailed(testInfo, ROW_0502, kind, `单机帮派前置未构造成功（${setup.stage}:${setup.reason ?? "unknown"}）`);
          return;
        }
        const open = await openGangConflictsTab(page, { introLogPath, onIntroStep });
        summary.observed.open = open;
        summary.observed.introGateAtOpen = { introClearedMs: open.introClearedMs, introProbe: open.introProbe, intro: open.intro };
        if (!open.ok) {
          const kind = (open.stage === "press" || open.stage === "panel" || open.stage === "tab" || open.stage === "input") ? "input" : (open.stage === "state" ? "state" : "scene");
          markRowFailed(testInfo, ROW_0502, kind, `帮派冲突页不可达（${open.stage}:${open.reason ?? "unknown"}）`);
          return;
        }
        const st = await readGangWarState(page);
        await shot(page, testInfo, "01-conflict-tab.png", "帮派面板「冲突」页（单机未预约开战/无进行中战争）");
        const attempt = await attemptWarEntry(page);
        await shot(page, testInfo, "02-entry-attempt.png", "无 HUD 可进入提示时尝试进入战场后的现场");
        const hudState = await closePanelsAndReadHud(page);
        await shot(page, testInfo, "03-hud-no-entry.png", "关闭面板后 HUD 无战场可进入提示");
        const reservation = {
          clockH: st.clockH, hourOfDay: st.hourOfDay,
          playerGang: st.playerGang,
          wars: st.wars, unresolvedWars: st.unresolvedWars, playerInvolvedWars: st.playerInvolvedWars,
          bidTargets: st.bidTargets, businessesCount: (st.businesses ?? []).length,
          conflictCards: st.conflictUi?.cardCount ?? 0,
          conflictCardsDetail: st.conflictUi?.cards ?? [],
          emptyTexts: st.conflictUi?.emptyTexts ?? [],
          claims: st.conflictUi?.claims ?? [],
          joinButtons: st.conflictUi?.joinButtons ?? [],
        };
        const cmdRejected = Boolean(attempt.command && attempt.command.ret !== null && attempt.command.ret !== undefined && String(attempt.command.ret).length > 0);
        const warSceneEntered = String(attempt.after?.locId ?? attempt.before?.locId ?? "").startsWith("war:");
        const entryBlocked = attempt.clicked ? !warSceneEntered : (attempt.uiEntryAvailable !== true && cmdRejected);
        const hudEntryHintVisible = Boolean(hudState.hud?.anyHintVisible);
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const problems = [];
        const limits = [];
        if (!st.ok) problems.push(`冲突页状态读取失败（${st.reason ?? "unknown"}）`);
        if (!reservation.playerGang) problems.push("未读到玩家帮派（playerGang 缺失）");
        if (!attempt.ok) problems.push(`尝试进入记录失败（${attempt.reason ?? "unknown"}）`);
        if (!attempt.command) problems.push("产品命令 gangs.joinWar 未执行（无目标）");
        if (entryBlocked !== true) problems.push(`提前进入未被阻止（clicked=${attempt.clicked} uiEntryAvailable=${attempt.uiEntryAvailable} cmdRet=${attempt.command?.ret ?? "无"} loc=${attempt.after?.locId ?? st.locId ?? "无"}）`);
        limits.push(`源码 HUD 提示文案为「公会战可进入」（ui/panels/gang.ts:390-407 registerHudChip war_entry），CSV 写「地盘战可进入」；本行同时扫描两种文本，均未出现`);
        limits.push("单机帮派未出价/未入围：本地 backend/local/clan.ts:107-196 contests() 仍会为 bidding 回合生成 claims 记录（本行按实测记录 claims 条数，不代表可进入）；冲突页 matches 仅取 contestRole==='side' 的回合");
        limits.push(`预约状态：wars=${(st.wars ?? []).length}（未结算=${st.unresolvedWars}，含玩家帮派=${st.playerInvolvedWars}），bidTargets=${(st.bidTargets ?? []).join("/") || "无"}，hourOfDay=${st.hourOfDay}`);
        limits.push(`联机托管地盘战：${ONLINE_HOSTED.reason} → 本行 onlineHostedConclusion=false，不写联机通过/失败结论`);
        for (const x of limits) summary.limitations.push(`0502 ${x}`);
        rows[ROW_0502] = {
          status: "executed",
          recorded: true,
          setup: { gm: setup.gm ?? [], found: setup.found ?? null, playerGang: setup.state?.playerGang ?? null },
          open: { keymap: open.keymap, press: open.press, panel: open.panel, tab: open.tab },
          reservation,
          entryAttempt: {
            clicked: attempt.clicked === true, uiEntryAvailable: attempt.uiEntryAvailable === true,
            uiFeedback: attempt.uiFeedback ?? null, click: attempt.click ?? null,
            command: attempt.command ?? null, after: attempt.after ?? null,
            warSceneEntered,
          },
          entryBlocked,
          hudEntryHintVisible,
          hudAfter: hudState.hud,
          onlineHostedConclusion: false,
          onlineHosted: ONLINE_HOSTED,
          limitations: limits,
          problems,
          sourceMap: "ui/panels/gang.ts:248-345,390-407；ui/panels/gangLive.ts:221-278；realm-ui/realmContest.ts:519-528；core/realm.ts:262-292；backend/local/clan.ts:107-196；core/systems/gangs/wars.ts:36-67；core/systems/gangs/index.ts:127-132；core/systems/gangs/management.ts:245-256；ui-components/web/gang-land/gang-view/conflictTab.ts:159-367；flows/g5-dev-g5-07.mjs；flows/b09-dev-b09-13.mjs",
          visualEvidence: ["screenshot:01-conflict-tab.png", "screenshot:02-entry-attempt.png", "screenshot:03-hud-no-entry.png"],
        };
        addStep(testInfo, "0502 不满足可进入条件时检查战场入口", problems.length ? "failed" : "passed",
          `帮派=${reservation.playerGang?.name ?? "无"} 战争数=${(st.wars ?? []).length} 冲突卡=${reservation.conflictCards} 空态=${reservation.emptyTexts.join("/") || "无"} 入口按钮=${(reservation.joinButtons ?? []).length} HUD提示=${hudEntryHintVisible ? "有" : "无"} 命令反馈=${attempt.command?.ret ?? "无"} 阻止提前进入=${entryBlocked ? "是" : "否"} 联机托管结论=${ONLINE_HOSTED.status} problems=${problems.join("；") || "无"}`);
      });
    } finally {
      try {
        if (page && !page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板（隔离单机档）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
          const cur = await readGangWarState(page).catch(() => null);
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT, locId: cur?.locId ?? null, panels: cur?.panels ?? [] };
        } else {
          summary.cleanup = { contextClosed: true, slot: SOLO_SLOT };
        }
        await closeIsolated(context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      // 门禁独立日志落盘/attach（超时也要留证，含末次 introProbe 与中文诊断）。
      try {
        if (fs.existsSync(introLogPath)) {
          summary.cleanup.introGateLog = { name: INTRO_LOG, size: fs.statSync(introLogPath).size };
          await testInfo.attach("货梯过场门禁诊断", { path: introLogPath, contentType: "text/plain" }).catch(() => undefined);
        }
      } catch { /* 诊断日志不影响收尾 */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (rows[ROW_0502]?.status === "executed") {
      expect(rows[ROW_0502].problems, `0502 战场入口问题：${(rows[ROW_0502].problems ?? []).join("；") || "无"}`).toEqual([]);
      expect(rows[ROW_0502].recorded, "0502 应记录预约状态与入口反馈").toBe(true);
      expect(rows[ROW_0502].entryBlocked, "0502 不满足条件时应阻止提前进入且无可用入口").toBe(true);
      expect(rows[ROW_0502].hudEntryHintVisible, "0502 HUD 不应出现可进入提示").toBe(false);
      expect(rows[ROW_0502].onlineHostedConclusion, "0502 不应把联机托管地盘战纳入支持性结论").toBe(false);
    }
    if (unmetRows.length) {
      addStep(testInfo, "Z 前置未满足汇总", "failed", `前置未满足： 存在未执行行（${unmetRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(rows[ROW_0502]?.status ?? "", "0502 应实际执行").toBe("executed");
    expect(unmetRows, "全部业务行应已执行（多行 spec 不允许跳过行冒充通过）").toEqual([]);
  });
});
