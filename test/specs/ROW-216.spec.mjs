/**
 * ROW-216 RN-1127-0257/0261/0262｜开始执勤换免费巡警套装 / 选择装备整体替换不叠加 / 有警徽时付费档切换并扣警徽
 * 一句话目的：在迈阿密海滨特区（roam）警局前台用真实产品流程验证：① 普通游客经前台「开始执勤」打开装备选择并确认免费巡警套装，
 * 落地身份 police、shift.preset=patrol、装备槽/执勤背包补给与 PATROL_STAGES[stage] 精确一致、配车为警车 patrol；② 执勤中（GM 仅 setup 发 1 枚
 * tier1 警徽）经前台「选择装备」切到 sergeant_1，整套装备/补给精确替换为新档（旧 kit 不残留、不叠加）、扣 1 枚 tier1 警徽、配车仍 patrol；
 * ③ 持有 tier2 警徽时切到 lieutenant_2：界面显示持有 1/需要 1，付费→付费出现「当前装备和警徽将会丢失」两步确认，二次确认后落地
 * lieutenant_2 整套装备/补给并扣 1 枚 tier2 警徽（tier1 不变）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 前台菜单：core/data/police.ts:239-249 DESK_ROWS；core/systems/police/index.ts:2525-2584 deskOptions + registerInteraction("policedesk")：
 *   duty 非警察→openPanel("policeEquip")；equip→openPanel("policeEquip")；
 * - 入职：police/index.ts:2773-2830 joinPolice/startDuty（保存 ownEquip/ownInv、outfit 整套替换+issueKit+refillAmmo、setIdentity police、issuePatrolCar）；
 * - 换装：police/index.ts:618-742 presetBlock/presetOffer/selectPreset（payBadge 先 stash 后 ownInv；outfit 整套替换；不自动换车仅清 carIssuedAt）；
 *   :646-661 presetSwitchWarning（付费→另一付费才返回 PAID_SWITCH_WARNING）；ui/confirmStep.ts 两步确认；
 * - 数据：data/police.ts:291-420 PATROL_STAGES（0/0.5/1.5h 三档 gear/kit）、PRESETS 五档、CAR_OF；shared/dictionaries/police-identity-rules.json:85-87 警徽物品；
 * - UI：ui/panels/policeEquip.ts:178-310 computeEquipModel/confirmPreset/executeChoose；ui-components/web/police/police-equip-view/{index,column,controls}.ts
 *   （[data-rn-component="police-equip-view"]、article.rn-pc-pe-col[data-preset][data-state][data-picked]、.rn-pc-pe-select-btn、.rn-pc-pe-reason、
 *   .rn-pc-pe-cost[data-cost-kind]/cost-main/cost-need、button[data-role="confirm"]、.rn-pc-pe-warn）；
 * - 联机：net/host.ts:1537-1550 openPanel 转发；net/client.ts:1409-1455 you 私有包刷新 g.s.player/g.s.sys.police（本 spec 只读同步副本 + DOM 契约）。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → preparePoliceDeskMenu（运行时定位 policedesk + 世界菜单模型）；
 * - 行级独立：RN-0257/0261/0262 各自记录 status（executed/skipped+kind+reason）；前置不足只 skip 对应行，末尾 skippedRows 非空统一 data-precondition skip；
 * - GM 仅 setup/清理：发 1 枚 badge_sergeant（tier1）与 1 枚 badge_lieutenant（tier2）供 0261/0262 扣徽（基线已有对应档位警徽或发放失败→对应行 state skip，避免消耗基线）；
 *   finally 关闭警局面板 → 若仍执勤则产品结束执勤（确认框/直发/命令回退）→ 按基线差回收未消耗警徽；
 * - 等待全部产品状态驱动：面板可见/列 picked/state、警告出现、you 快照 identity/shift/equip/inv/badges 更新；固定等待仅截图重试；
 * - 硬断言只读产品权威状态与 DOM 语义锚点；UI 警示/原因原文只记 summary；证据成对 >1KB，result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景/前台前置（一次）
 *      前置：initTestEnv(roam)→closeIntro→ensureInput→preparePoliceDeskMenu；若初始 salaryValue>0 先前台产品领薪清零（setup）
 *      动作：读初始状态（identity/equip/inv/警徽/薪资/现金）；截 00-desk-civilian.png
 *      结果：identity=civilian、salaryValue=0、deskId 就绪、badgeBaseline(tier1/2) 记录
 *   S1 GM 发警徽（setup）
 *      前置：badgeBaseline[tier]===0 的档位才发；已有则对应 0261/0262 记 state skip
 *      动作：gmGiveItemWithClaim(badge_sergeant×1, badge_lieutenant×1) → 回读入包；若发生离场重进则重跑 ensureInput+preparePoliceDeskMenu
 *   S2 RN-1127-0257 开始执勤→免费巡警套装
 *      动作：读前台菜单（duty=开始执勤 未 blocked）→ actMenu duty → 等 policeEquip 面板/视图 → 读五列（patrol ready/picked、confirm 可用）
 *            → 截 01-equip-join.png → 真实点击 confirm → 等 identity=police & shift.preset=patrol → 核对装备= PATROL_STAGES[stage].gear、
 *            背包计数= kit（精确、无私人残留）、shift.car 对应 loc.vehicles 警车 defId=patrol owner=police → 截 02-duty-patrol.png
 *      断言：A1 前台/面板就绪；A2 落地身份与 preset；A3 装备/kit/配车精确
 *   S3 RN-1127-0261 切换 sergeant_1 整体替换不叠加
 *      前置：0257 executed；tier1 警徽已按 setup 发放（基线为 0）且当前 badgeOwned(tier1)>=1（否则 state skip）
 *      动作：前台 equip 打开面板 → 截 03-equip-duty.png → 记录当前 patrol 装备/kit/配车 → selectPresetAndAwait(sergeant_1, 无警告) →
 *            核对 shift.preset=sergeant_1、装备= sergeant_1 gear、kit= sergeant_1 kit 精确（旧 medkit 等无残留）、tier1 警徽-1、配车仍 patrol → 截 04-gear-ser1.png
 *      断言：A4 preset/装备/kit 精确；A5 tier1 警徽-1 且配车仍 patrol 有效
 *   S4 RN-1127-0262 付费档切换并扣警徽
 *      前置：0257 executed 且仍执勤；tier2 警徽已按 setup 发放（基线 0）且当前 badgeOwned(tier2)>=1（否则 state skip）
 *      动作：打开/复用装备面板 → 读 lieutenant_2 列（ready、costMain=持有数、costNeed=/1）→ 点选该列（picked）→ 截 05-pay-selected.png
 *            → 真实点 confirm（若当前为付费档则出现 PAID_SWITCH_WARNING，记录并截 06-pay-warning.png → 再点 confirm）→ 等 preset=lieutenant_2 →
 *            核对装备= lieutenant_2 gear、kit= lieutenant_2 kit 精确、tier2 警徽-1、tier1 不变 → 截 07-pay-swapped.png
 *      断言：A6 界面显示所需警徽数量；A7 两步警告行为（源预期）；A8 preset/装备/kit 精确；A9 tier2 警徽-1/tier1 不变
 *   Z 收尾（finally 必跑）：关闭警局面板 → 若仍执勤则产品结束执勤（UI 确认/直发/命令回退）→ 按基线差清理 GM 警徽 → attach steps + result.json；
 *          证据完整性（>1KB）；若有 skippedRows 统一 data-precondition skip；末尾多行守卫 expect(skippedRows).toEqual([])。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/不在 roam 城市；准备进入场景失败
 *   - input：ensureInput 失败；preparePoliceDeskMenu 前台/世界菜单未就绪；点击开始执勤/确认/选择/真实点击失败
 *   - state：初始薪资箱无法清零；GM 发警徽失败或基线已有对应档位警徽；装备面板未打开/列不可选/确认不可用；接口落库超时
 *
 * 资源预算：GM 仅发警徽（成功时在选中中消耗；失败/未消耗由 cleanup 按差值回收）；GM 可能触发 pending_inbox 重进（记录 phase）；无容器/门/车辆/存档槽消耗；
 *   cleanup 结束执勤归还私人装备；预计遗留：结束后真实击杀不存在（本 WI 不刷敌），无持久收入。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-desk-civilian.png、01-equip-join.png、02-duty-patrol.png、03-equip-duty.png、04-gear-ser1.png、05-pay-selected.png、06-pay-warning.png、07-pay-swapped.png
 *   （某行前置不足被跳过时对应截图不产生，末尾整测 data-precondition skip）
 *
 * 断言顺序：已执行行硬断言（A1–A9，不被其它行 skip 掩盖）→ 若有 skippedRows 先 data-precondition skip → 证据完整性（A10）→ 截图清单（A11）→ 多行守卫 skippedRows=[]。
 * 预期耗时：60–120 秒（init/前台 20–40s；发徽章 5–20s；入职/两次换装/确认 15–40s；截图 5s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPoliceState, waitPoliceState, waitPanel, readDeskMenu, actDeskOption, readEquipPanel,
  waitEquipPanel, clickEquipColumn, clickEquipConfirm, confirmEquipChoice,
  expectedLoadout, equipMatchesGear, kitDiff, badgeOwned,
  giveGmItemsClaimed, clearSalaryChestViaDesk, cleanupPoliceDuty, cleanupGmItemsToBaseline,
  closePanel,
} from "../flows/b04-dev-b04-01.mjs";
import { selectPresetAndAwait } from "../flows/b04-dev-b04-02.mjs";
import { preparePoliceDeskMenu } from "../flows/b02-dev-b02-11.mjs";

const CASE_ID = "ROW-216";
const SCENE_ID = "roam";
const ROW_START = "RN-1127-0257";
const ROW_SWITCH = "RN-1127-0261";
const ROW_PAY = "RN-1127-0262";
const CASE_IDS = [ROW_START, ROW_SWITCH, ROW_PAY];
const SHOT_NAMES = [
  "00-desk-civilian.png", "01-equip-join.png", "02-duty-patrol.png", "03-equip-duty.png",
  "04-gear-ser1.png", "05-pay-selected.png", "06-pay-warning.png", "07-pay-swapped.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-01", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null, badges: null },
  gm: [], limitations: [],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0257/0261/0262｜开始执勤后换为免费巡警套装 / 选择装备整体替换不叠加 / 有警徽时付费档切换并扣警徽",
      module: "战斗与警务", wi: "DEV-B04-01",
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
const markSkipped = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(260);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const gearIds = (eq) => ({
  primary: eq?.primary?.id ?? null, secondary: eq?.secondary?.id ?? null, armor: eq?.armor?.id ?? null,
  bag: eq?.bag?.id ?? null, belt: eq?.belt?.id ?? null,
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-216｜警局入职与警阶装备切换", () => {
  test("RN-1127-0257/0261/0262｜开始执勤后换为免费巡警套装 / 选择装备整体替换不叠加 / 有警徽时付费档切换并扣警徽", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);

    let deskId = null;
    let deskPrep = null;
    let state0 = null;
    let badgeBaseline = { 1: 0, 2: 0 };
    let invBaseline = {};
    let badgeGrant = null;
    let row257 = null;
    let row261 = null;
    let row262 = null;

    try {
      // S0 场景/输入/前台前置（一次）
      const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        markSkipped(testInfo, ROW_START, "scene", why);
        markSkipped(testInfo, ROW_SWITCH, "scene", why);
        markSkipped(testInfo, ROW_PAY, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }
      await closeIntro(page);
      const ubin = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ubin.ok) {
        const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
        addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
        markSkipped(testInfo, ROW_START, "input", why);
        markSkipped(testInfo, ROW_SWITCH, "input", why);
        markSkipped(testInfo, ROW_PAY, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: CASE_ID });
      if (!deskPrep.ok) {
        const why = `警局前台世界菜单未就绪（${deskPrep.reason ?? "unknown"}；tried=${JSON.stringify(deskPrep.tried ?? []).slice(0, 200)}）`;
        addStep(testInfo, "S0 警局前台", "skipped", `data-precondition(input): ${why}`);
        markSkipped(testInfo, ROW_START, "input", why);
        markSkipped(testInfo, ROW_SWITCH, "input", why);
        markSkipped(testInfo, ROW_PAY, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskId = deskPrep.desk.id;
      state0 = await readPoliceState(page);
      invBaseline = { ...(state0.invCounts ?? {}) };
      badgeBaseline = { 1: badgeOwned(state0, 1), 2: badgeOwned(state0, 2) };
      summary.observed.initial = {
        deskId, deskLabel: deskPrep.desk.label ?? null,
        identity: state0.identity, salaryValue: state0.police?.salaryValue ?? null,
        chest: state0.police?.chest ?? null, badgesOwned: badgeBaseline,
        equip: gearIds(state0.equip), invCounts: state0.invCounts,
        cash: state0.cash, deposit: state0.deposit, skipEndDuty: state0.guide?.skipEndDuty === true,
      };
      addStep(testInfo, "S0 场景与前台就绪", "passed",
        `场景=${state0.locId}/${state0.locKind}；身份=${state0.identity}；前台=${deskPrep.desk.label ?? deskId}（${deskPrep.source ?? "无"}）；待遇执勤奖励=${state0.police?.salaryValue ?? 0}；tier1/tier2 警徽持有=${badgeBaseline[1]}/${badgeBaseline[2]}`);

      // 初始福利箱非空 → 先产品领薪清零（setup）
      if (Number(state0.police?.salaryValue ?? 0) > 0) {
        const cleared = await clearSalaryChestViaDesk(page, { deskId, testInfo });
        summary.observed.setup.chestClear = { ok: cleared.ok, already: cleared.already === true, loops: cleared.loops ?? [], before: state0.police?.salaryValue ?? null, after: cleared.after?.police?.salaryValue ?? null };
        addStep(testInfo, "S0 清理既有执勤奖励", cleared.ok ? "passed" : "failed", `清理前=${state0.police?.salaryValue ?? 0}；清理后=${cleared.after?.police?.salaryValue ?? "无"}；方式=产品前台领薪`);
        if (!cleared.ok) {
          const why = `初始罚没箱/执勤奖励非空且产品领薪清零失败（${JSON.stringify(cleared.loops ?? []).slice(0, 160)}）`;
          markSkipped(testInfo, ROW_START, "state", why);
          markSkipped(testInfo, ROW_SWITCH, "state", why);
          markSkipped(testInfo, ROW_PAY, "state", why);
          throw new Error(`data-precondition: ${why}`);
        }
        deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-clear` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
        if (!deskPrep.ok) {
          const why = `清理奖励后前台未恢复（${deskPrep.reason ?? "unknown"}）`;
          markSkipped(testInfo, ROW_START, "input", why);
          markSkipped(testInfo, ROW_SWITCH, "input", why);
          markSkipped(testInfo, ROW_PAY, "input", why);
          throw new Error(`data-precondition: ${why}`);
        }
        deskId = deskPrep.desk.id;
        state0 = await readPoliceState(page);
        invBaseline = { ...(state0.invCounts ?? {}) };
        badgeBaseline = { 1: badgeOwned(state0, 1), 2: badgeOwned(state0, 2) };
      }
      await shot(page, testInfo, "00-desk-civilian.png", "警局前台（普通游客，世界菜单）");

      // S1 GM 发警徽（仅对基线为 0 的档位发放；失败/基线已有 → 对应行 skip）
      const needTier1 = badgeBaseline[1] === 0;
      const needTier2 = badgeBaseline[2] === 0;
      const giveItems = [];
      if (needTier1) giveItems.push({ id: "badge_sergeant", count: 1 });
      if (needTier2) giveItems.push({ id: "badge_lieutenant", count: 1 });
      if (giveItems.length) {
        badgeGrant = await giveGmItemsClaimed(page, giveItems);
        const grantMap = {};
        for (const r of badgeGrant.results ?? []) grantMap[r.id] = r;
        summary.observed.badges = { needTier1, needTier2, grant: badgeGrant, map: grantMap };
        summary.gm.push({ action: "gmGiveItemWithClaim", items: giveItems, ok: badgeGrant.ok, reentered: badgeGrant.reentered, results: badgeGrant.results });
        addStep(testInfo, "S1 发放测试用警徽（setup）", badgeGrant.ok ? "passed" : "failed",
          `发放=${giveItems.map((i) => `${i.id}×${i.count}`).join("、")}；结果=${(badgeGrant.results ?? []).map((r) => `${r.id}:${r.ok ? `已入包(${r.after})` : `失败(${r.reason ?? r.phase ?? "未知"})`}`).join("；")}；发生重进=${badgeGrant.reentered ? "是" : "否"}`);
        if (badgeGrant.reentered) {
          // 离场重进签收后重新归一输入与前台站位
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 8_000 }).catch(() => ({ ok: false }));
          deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-claim` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
          if (!deskPrep.ok) {
            const why = `GM 签收重进后前台未恢复（${deskPrep.reason ?? "unknown"}）`;
            markSkipped(testInfo, ROW_START, "input", why);
            markSkipped(testInfo, ROW_SWITCH, "input", why);
            markSkipped(testInfo, ROW_PAY, "input", why);
            throw new Error(`data-precondition: ${why}`);
          }
          deskId = deskPrep.desk.id;
          state0 = await readPoliceState(page);
          // 不清空/覆盖 invBaseline：cleanup 以发放前基线（警徽 0 枚）按差值回收未消耗的 GM 警徽
        }
      } else {
        summary.observed.badges = { needTier1, needTier2, grant: null, note: "基线已持有 tier1/tier2 警徽，未额外发放" };
      }
      const tier1Granted = needTier1 && (summary.observed.badges?.map?.badge_sergeant?.ok === true);
      const tier2Granted = needTier2 && (summary.observed.badges?.map?.badge_lieutenant?.ok === true);

      // S2 RN-1127-0257 开始执勤 → 免费巡警套装
      {
        const stPre = await readPoliceState(page);
        if (!stPre.ok || stPre.identity !== "civilian" || stPre.police?.shift) {
          markSkipped(testInfo, ROW_START, "state", `开始时身份非普通游客（identity=${stPre?.identity ?? "未知"} shift=${Boolean(stPre?.police?.shift)}）`);
        } else {
          const menu257 = await readDeskMenu(page, deskId);
          const dutyOpt = (menu257.options ?? []).find((o) => o.id === "duty") ?? null;
          if (!dutyOpt || String(dutyOpt.blocked ?? "").trim() || !String(dutyOpt.text ?? "").includes("开始执勤")) {
            markSkipped(testInfo, ROW_START, "state", `开始执勤选项不可用（${JSON.stringify(dutyOpt)}；menu=${JSON.stringify(menu257.options ?? []).slice(0, 200)}）`);
          } else {
            const openAct = await actDeskOption(page, deskId, "duty");
            const panelWait = await waitPanel(page, "policeEquip", { visible: true, timeoutMs: 5_000 });
            let panel257 = await readEquipPanel(page);
            if (!panelWait.ok || !panel257.panelVisible) {
              markSkipped(testInfo, ROW_START, "input", `前台选择开始执勤后装备面板未打开（ok=${openAct.ok} ack=${String(openAct.ack ?? openAct.errorText ?? "无").slice(0, 80)}）`);
            } else {
              const patrolCol0 = panel257.columns.find((c) => c.preset === "patrol") ?? null;
              let pickAct = null;
              if (patrolCol0 && patrolCol0.state === "ready" && !patrolCol0.picked) {
                pickAct = await clickEquipColumn(page, "patrol");
                const pickedWait = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === "patrol")?.picked), { timeoutMs: 3_500 });
                if (pickedWait.ok) panel257 = pickedWait.panel;
              }
              await shot(page, testInfo, "01-equip-join.png", "选择装备（入职模式：免费巡警默认选中，五列可见）");
              const panelReady = await readEquipPanel(page);
              const patrolCol = panelReady.columns.find((c) => c.preset === "patrol") ?? null;
              if (!patrolCol || patrolCol.state === "blocked" || !panelReady.confirm?.visible || panelReady.confirm?.disabled === true) {
                markSkipped(testInfo, ROW_START, "state", `免费巡警档/确认不可用（col=${JSON.stringify(patrolCol)} confirm=${JSON.stringify(panelReady.confirm)}）`);
                await closePanel(page, "policeEquip", { testInfo });
              } else {
                const clickConfirm = await clickEquipConfirm(page);
                if (!clickConfirm.ok) {
                  markSkipped(testInfo, ROW_START, "input", `真实点击确认选择失败（${clickConfirm.reason}）`);
                } else {
                  const landed = await waitPoliceState(page, (s) => s.identity === "police" && s.police?.shift?.preset === "patrol", { timeoutMs: 15_000, pollMs: 200, label: "b04-0257-landed" });
                  const st = landed.ok ? (await waitPoliceState(page, (s) => Boolean(s.shiftCarDefId === "patrol" && (s.policeVehicles ?? []).some((v) => v.id === s.police?.shift?.car && v.defId === "patrol" && v.owner === "police")), { timeoutMs: 8_000, pollMs: 200, label: "b04-0257-patrol-car" })).state : landed.state;
                  const exp = expectedLoadout("patrol", st?.police?.shift?.stage ?? 0);
                  const eq = equipMatchesGear(st?.equip, exp?.gear);
                  const kit = kitDiff(st?.invCounts, exp?.kit);
                  const carId = st?.police?.shift?.car ?? null;
                  const carEnt = (st?.policeVehicles ?? []).find((v) => v.id === carId) ?? null;
                  const vehicleOk = Boolean(carId !== null && st?.shiftCarDefId === "patrol" && carEnt && carEnt.defId === "patrol" && carEnt.owner === "police");
                  row257 = { menu: menu257, dutyOpt, openAct, panelWait, panelReady, patrolCol, pickAct, clickConfirm, landed: landed.ok, state: st, expected: exp, equipCmp: eq, kitCmp: kit, carId, carEnt, vehicleOk };
                  await shot(page, testInfo, "02-duty-patrol.png", "执勤中（免费巡警套装：武器/补给/口袋/配车）");
                  if (landed.ok) {
                    summary.rows[ROW_START] = {
                      status: "executed",
                      identity: st.identity, preset: st.police?.shift?.preset, stage: st.police?.shift?.stage,
                      gear: gearIds(st.equip), kit: st.invCounts, car: carId, carDefId: st?.shiftCarDefId,
                      expectedKit: exp.kit, kitOk: kit.ok, equipOk: eq.ok, vehicleOk,
                    };
                    addStep(testInfo, `${ROW_START} 开始执勤换免费巡警套装`, eq.ok && kit.ok && vehicleOk ? "passed" : "failed",
                      `身份=${st.identity}；套装=${st.police?.shift?.preset}/${st.police?.shift?.stage}；装备=${JSON.stringify(gearIds(st.equip))}；背包补给=${JSON.stringify(st.invCounts)}；配车=${carId}(${st?.shiftCarDefId ?? "无"})；装备匹配=${eq.ok ? "是" : "否"}；补给匹配=${kit.ok ? "是" : "否"}`);
                  } else {
                    markSkipped(testInfo, ROW_START, "state", `点击确认后未落到执勤巡逻档（identity=${st?.identity} preset=${st?.police?.shift?.preset}）`);
                  }
                }
              }
            }
          }
        }
      }

      // S3 RN-1127-0261 切换 sergeant_1（整体替换不叠加）
      {
        const stNow = await readPoliceState(page);
        if (summary.rows[ROW_START]?.status !== "executed" || !stNow.ok || stNow.identity !== "police" || !stNow.police?.shift) {
          markSkipped(testInfo, ROW_SWITCH, "state", `依赖 0257 执勤态未满足（0257=${summary.rows[ROW_START]?.status ?? "无"} identity=${stNow?.identity ?? "未知"}）`);
        } else if (!tier1Granted) {
          markSkipped(testInfo, ROW_SWITCH, "state", `tier1 警徽未按 setup 发放或基线已持有（baseline=${badgeBaseline[1]} granted=${tier1Granted}）`);
        } else {
          const owned1Before = badgeOwned(stNow, 1);
          if (!(owned1Before >= 1)) {
            markSkipped(testInfo, ROW_SWITCH, "state", `当前 tier1 警徽持有不足（owned=${owned1Before}）`);
          } else {
            const openPanel = stNow.panels?.includes("policeEquip") ? { ok: true, via: "already-open", panel: await readEquipPanel(page) } : await import("../flows/b04-dev-b04-01.mjs").then((m) => m.openEquipPanelViaDesk(page, { deskId })).catch(() => ({ ok: false, reason: "open-failed" }));
            if (!openPanel.ok) {
              markSkipped(testInfo, ROW_SWITCH, "state", `前台选择装备面板未打开（${openPanel.reason ?? "unknown"}）`);
            } else {
              await shot(page, testInfo, "03-equip-duty.png", "执勤中打开选择装备（当前巡警档，五列）");
              const beforePreset = stNow.police.shift.preset;
              const choice = await selectPresetAndAwait(page, { preset: "sergeant_1", expectWarning: false, deskId, reuseOpenPanel: true });
              const stAfter = choice.after ?? (await readPoliceState(page));
              const exp = expectedLoadout("sergeant_1", stAfter?.police?.shift?.stage ?? 0);
              const eq = equipMatchesGear(stAfter?.equip, exp?.gear);
              const kit = kitDiff(stAfter?.invCounts, exp?.kit);
              const owned1After = badgeOwned(stAfter, 1);
              const owned2After = badgeOwned(stAfter, 2);
              const carId = stAfter?.police?.shift?.car ?? null;
              const carEnt = (stAfter?.policeVehicles ?? []).find((v) => v.id === carId) ?? null;
              const vehicleStillOk = Boolean(carId !== null && stAfter?.shiftCarDefId === "patrol" && carEnt && carEnt.defId === "patrol");
              row261 = {
                ok: Boolean(choice.ok), choice, beforePreset, before: stNow, after: stAfter, state: stAfter, expected: exp,
                equipCmp: eq, kitCmp: kit, owned1Before, owned1After, owned2Before: badgeOwned(stNow, 2), owned2After,
                carId, carEnt, vehicleStillOk,
              };
              if (!choice.ok) {
                markSkipped(testInfo, ROW_SWITCH, "state", `切换 sergeant_1 未生效（${choice.reason ?? choice.stage ?? "unknown"}；state preset=${stAfter?.police?.shift?.preset ?? "无"}）`);
              } else {
                await shot(page, testInfo, "04-gear-ser1.png", "切换到一级警长 sergeant_1（整套替换）");
                summary.rows[ROW_SWITCH] = {
                  status: "executed",
                  preset: stAfter.police?.shift?.preset, gear: gearIds(stAfter.equip), kit: stAfter.invCounts,
                  equipOk: eq.ok, kitOk: kit.ok, owned1Before, owned1After, owned2Before: row261.owned2Before, owned2After,
                  carDefId: stAfter.shiftCarDefId, vehicleStillOk,
                };
                addStep(testInfo, `${ROW_SWITCH} 切换 sergeant_1 整体替换`, eq.ok && kit.ok && owned1After === owned1Before - 1 && vehicleStillOk ? "passed" : "failed",
                  `切换前=${beforePreset} → 切换后=${stAfter.police?.shift?.preset}；装备=${JSON.stringify(gearIds(stAfter.equip))}；补给=${JSON.stringify(stAfter.invCounts)}；tier1 警徽 ${owned1Before}→${owned1After}；配车=${carId}(${stAfter.shiftCarDefId ?? "无"})；装备匹配=${eq.ok ? "是" : "否"}；补给不叠加=${kit.ok ? "是" : "否"}`);
              }
            }
          }
        }
      }

      // S4 RN-1127-0262 付费档切换并扣警徽（切到 lieutenant_2）
      {
        const stNow = await readPoliceState(page);
        if (summary.rows[ROW_START]?.status !== "executed" || !stNow.ok || stNow.identity !== "police" || !stNow.police?.shift) {
          markSkipped(testInfo, ROW_PAY, "state", `依赖 0257 执勤态未满足（0257=${summary.rows[ROW_START]?.status ?? "无"} identity=${stNow?.identity ?? "未知"}）`);
        } else if (!tier2Granted) {
          markSkipped(testInfo, ROW_PAY, "state", `tier2 警徽未按 setup 发放或基线已持有（baseline=${badgeBaseline[2]} granted=${tier2Granted}）`);
        } else {
          const owned2Before = badgeOwned(stNow, 2);
          const owned1Before = badgeOwned(stNow, 1);
          if (!(owned2Before >= 1)) {
            markSkipped(testInfo, ROW_PAY, "state", `当前 tier2 警徽持有不足（owned=${owned2Before}）`);
          } else {
            let panelOpen = stNow.panels?.includes("policeEquip") ? { ok: true, panel: await readEquipPanel(page) } : null;
            if (!panelOpen || !panelOpen.panel?.panelVisible) {
              const m = await import("../flows/b04-dev-b04-01.mjs");
              panelOpen = await m.openEquipPanelViaDesk(page, { deskId }).catch(() => ({ ok: false, reason: "open-failed" }));
            }
            const panel262 = panelOpen?.ok ? (await readEquipPanel(page)) : null;
            if (!panel262 || !panel262.panelVisible) {
              markSkipped(testInfo, ROW_PAY, "state", `前台选择装备面板未打开（${panelOpen?.reason ?? "unknown"}）`);
            } else {
              const curPreset = stNow.police.shift.preset;
              const paidBefore = curPreset !== "patrol";
              const expectWarning = paidBefore && curPreset !== "lieutenant_2";
              const colBefore = panel262.columns.find((c) => c.preset === "lieutenant_2") ?? null;
              const costOk = Boolean(colBefore && colBefore.state === "ready" && String(colBefore.costMain ?? "").trim() === String(owned2Before)
                && colBefore.costNeedVisible && String(colBefore.costNeed ?? "").trim() === "/1");
              const pickClick = await clickEquipColumn(page, "lieutenant_2");
              const pickedWait = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === "lieutenant_2")?.picked), { timeoutMs: 3_500 });
              const panelSelected = pickedWait.panel ?? (await readEquipPanel(page));
              await shot(page, testInfo, "05-pay-selected.png", "装备选择：选中一级警督 lieutenant_2（显示警徽持有/需要）");
              const confirmAct = await confirmEquipChoice(page, { expectWarning });
              let warningSeen = confirmAct.warningSeen === true;
              let warningText = confirmAct.warningText ?? "";
              if (expectWarning && warningSeen) {
                await shot(page, testInfo, "06-pay-warning.png", "付费档切换确认警告（当前装备和警徽将会丢失）");
              }
              let landed262 = { ok: false, state: await readPoliceState(page) };
              if (confirmAct.ok || (expectWarning && warningSeen)) {
                landed262 = await waitPoliceState(page, (s) => s.police?.shift?.preset === "lieutenant_2", { timeoutMs: 12_000, pollMs: 200, label: "b04-0262-landed" });
              }
              const stAfter = landed262.state ?? (await readPoliceState(page));
              const exp = expectedLoadout("lieutenant_2", stAfter?.police?.shift?.stage ?? 0);
              const eq = equipMatchesGear(stAfter?.equip, exp?.gear);
              const kit = kitDiff(stAfter?.invCounts, exp?.kit);
              const owned2After = badgeOwned(stAfter, 2);
              const owned1After = badgeOwned(stAfter, 1);
              row262 = {
                panelBefore: panel262, colBefore, costOk, pickClick, pickedOk: pickedWait.ok, panelSelected,
                curPreset, expectWarning, warningSeen, warningText, confirmAct,
                landed: landed262.ok, state: stAfter, expected: exp, equipCmp: eq, kitCmp: kit,
                owned2Before, owned2After, owned1Before, owned1After,
              };
              if (!landed262.ok) {
                // 真实点击/选择后未按源码落地：保留 executed 让断言判失败（不 skip 洗绿）
                summary.rows[ROW_PAY] = {
                  status: "executed", preset: stAfter?.police?.shift?.preset ?? null,
                  expectedPreset: "lieutenant_2", warningSeen, warningText, costOk,
                  equippedOk: eq.ok, kitOk: kit.ok, owned2Before, owned2After, owned1Before, owned1After,
                  failure: confirmAct.stage ?? "not-landed",
                };
                addStep(testInfo, `${ROW_PAY} 切换 lieutenant_2（付费档扣徽）`, "failed",
                  `切换前=${curPreset}；预期警告=${expectWarning ? "是" : "否"}；警告出现=${warningSeen ? "是" : "否"}（${warningText || "无"}）；落地套装=${stAfter?.police?.shift?.preset ?? "无"}；tier2 警徽 ${owned2Before}→${owned2After}；原因=${confirmAct.stage ?? "not-landed"}`);
                await shot(page, testInfo, "07-pay-swapped.png", "切换 lieutenant_2 后状态");
              } else {
                await shot(page, testInfo, "07-pay-swapped.png", "切换到一级警督 lieutenant_2（付费档应用并扣警徽）");
                summary.rows[ROW_PAY] = {
                  status: "executed", preset: stAfter.police?.shift?.preset, gear: gearIds(stAfter.equip), kit: stAfter.invCounts,
                  equipOk: eq.ok, kitOk: kit.ok, warningSeen, warningText, expectWarning, costOk,
                  owned2Before, owned2After, owned1Before, owned1After,
                };
                addStep(testInfo, `${ROW_PAY} 切换 lieutenant_2（付费档扣徽）`,
                  eq.ok && kit.ok && owned2After === owned2Before - 1 && owned1After === owned1Before && (!expectWarning || warningSeen) ? "passed" : "failed",
                  `切换前=${curPreset} → 切换后=${stAfter.police?.shift?.preset}；界面警徽 ${colBefore?.costMain ?? "无"}/${colBefore?.costNeed ?? "无"}；付费警告=${expectWarning ? (warningSeen ? `出现（${warningText}）` : "未出现") : "不适用"}；装备匹配=${eq.ok ? "是" : "否"}；补给匹配=${kit.ok ? "是" : "否"}；tier2 警徽 ${owned2Before}→${owned2After}；tier1 警徽 ${owned1Before}→${owned1After}`);
              }
            }
          }
        }
      }
    } finally {
      // Z 清理：关闭面板 → 若仍执勤则产品结束执勤 → 回收多余 GM 警徽
      try {
        const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: `${CASE_ID}-cleanup` });
        const badgeClean = await cleanupGmItemsToBaseline(page, invBaseline, ["badge_sergeant", "badge_lieutenant"]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { duty: cleanup, badgeClean };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" && badgeClean.ok ? "passed" : "failed",
          `下班=${cleanup.endShift?.via ?? "无需"}；身份=${cleanup.identity?.identity ?? "未知"}；执勤记录=${cleanup.identity?.shift ? "仍在" : "已清"}；警徽回收=${badgeClean.ok ? "完成" : "异常（见 result）"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（不被其它行 skip 掩盖）
    if (summary.rows[ROW_START]?.status === "executed") {
      expect(Boolean(row257?.dutyOpt && !String(row257.dutyOpt.blocked ?? "").trim() && String(row257.dutyOpt.text ?? "").includes("开始执勤")
        && row257.panelReady?.panelVisible && row257.panelReady?.viewVisible
        && row257.patrolCol?.state === "ready" && row257.patrolCol?.picked === true
        && row257.panelReady?.confirm?.visible && row257.panelReady?.confirm?.disabled !== true), `前台开始执勤应可用且装备面板显示免费巡警选中/确认可用（duty=${JSON.stringify(row257?.dutyOpt ?? null)} panel=${row257?.panelReady?.panelVisible} picked=${row257?.patrolCol?.picked} confirm=${JSON.stringify(row257?.panelReady?.confirm ?? null)}）`).toBe(true); // A1
      expect(Boolean(row257?.landed && row257.state?.identity === "police" && row257.state?.police?.shift?.preset === "patrol" && Number.isInteger(Number(row257.state?.police?.shift?.stage))), `确认免费巡警后应落到 identity=police/shift.preset=patrol（identity=${row257?.state?.identity} preset=${row257?.state?.police?.shift?.preset} stage=${row257?.state?.police?.shift?.stage}）`).toBe(true); // A2
      expect(Boolean(row257?.equipCmp?.ok && row257?.kitCmp?.ok && row257?.vehicleOk), `免费巡警套装物资应与 PATROL_STAGES[stage] 精确一致且配车 patrol（equip=${JSON.stringify(row257?.equipCmp?.diffs ?? null)} kit=${JSON.stringify(row257?.kitCmp?.diffs ?? null)} car=${row257?.carId}/${row257?.state?.shiftCarDefId}）`).toBe(true); // A3
    }
    if (summary.rows[ROW_SWITCH]?.status === "executed") {
      expect(Boolean(row261?.ok && row261.state?.police?.shift?.preset === "sergeant_1" && row261.equipCmp?.ok && row261.kitCmp?.ok), `切换 sergeant_1 后整套装备与补给应精确替换且无叠加/残留（preset=${row261?.state?.police?.shift?.preset} equip=${JSON.stringify(row261?.equipCmp?.diffs ?? null)} kit=${JSON.stringify(row261?.kitCmp?.diffs ?? null)}）`).toBe(true); // A4
      expect(Boolean(row261?.owned1After === row261.owned1Before - 1 && row261.owned2After === row261.owned2Before && row261.vehicleStillOk), `切换 sergeant_1 应扣 1 枚 tier1 警徽且 tier2 与配车 patrol 不变（tier1=${row261?.owned1Before}→${row261?.owned1After} tier2=${row261?.owned2Before}→${row261?.owned2After} car=${row261?.carId}/${row261?.carEnt?.defId ?? null}）`).toBe(true); // A5
    }
    if (summary.rows[ROW_PAY]?.status === "executed") {
      expect(Boolean(row262?.costOk), `lieutenant_2 列应显示持有 ${row262?.owned2Before} / 需要 1 且可选（col=${JSON.stringify(row262?.colBefore ?? null)} costOk=${row262?.costOk}）`).toBe(true); // A6
      expect(Boolean(!row262?.expectWarning || (row262?.warningSeen === true && String(row262?.warningText ?? "").trim().length > 0)), `付费→付费切换应出现装备/警徽丢失警告（expectWarning=${row262?.expectWarning} seen=${row262?.warningSeen} text=${row262?.warningText ?? ""}）`).toBe(true); // A7
      expect(Boolean(row262?.landed && row262.state?.police?.shift?.preset === "lieutenant_2" && row262.equipCmp?.ok && row262.kitCmp?.ok), `确认后应落到 lieutenant_2 且整套装备/补给精确应用（preset=${row262?.state?.police?.shift?.preset} equip=${JSON.stringify(row262?.equipCmp?.diffs ?? null)} kit=${JSON.stringify(row262?.kitCmp?.diffs ?? null)}）`).toBe(true); // A8
      expect(Boolean(row262?.owned2After === row262.owned2Before - 1 && row262.owned1After === row262.owned1Before), `切换 lieutenant_2 应扣 1 枚 tier2 警徽且 tier1 不变（tier2=${row262?.owned2Before}→${row262?.owned2After} tier1=${row262?.owned1Before}→${row262?.owned1After}）`).toBe(true); // A9
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A10
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A11
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
