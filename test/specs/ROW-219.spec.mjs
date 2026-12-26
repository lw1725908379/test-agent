/**
 * ROW-219 RN-1127-0270~0271｜罚没箱非空时入职被拒 / Tab限制、警站补给和下班恢复私人装备
 * 一句话目的：在迈阿密海滨特区（roam）警局前台用产品真实流程验证：① 罚没箱（salaryValue）非空时普通游客尝试「开始执勤」：
 * duty 选项被 blocked（请先领完执勤奖励），产品命令被拒、不打开 policeEquip/policeDuty 面板、身份/装备/背包/薪资不变；
 * ② 产品领薪清空罚没箱后，前台开始执勤→policeEquip 选择免费巡警 patrol→身份=police、装备/补给与 PATROL_STAGES[0] 一致；
 * ③ 执勤中真实按 Tab：出现「个人物品取用受限」提示、inventory 面板不驻留、仍执勤；
 * ④ 站到警局补给点（police_refill）真实触发「补充补给」：7s 动作启动并完成，备弹回到缺口前、出现补满提示；
 * ⑤ 回前台「结束执勤」确认框：先取消→仍执勤且装备/补给未变；再打开→确认→下班（civilian/shift=null）；
 * ⑥ 下班后按 Tab 打开个人背包：界面可见、私人装备/背包恢复加入前基线（GM 私人标记 painkiller 保留）、配发武器/补给全部收回。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 罚没箱拦截：core/data/police.ts:218-239（CHEST_NOT_EMPTY_TEXT=「请先领完执勤奖励」）；core/systems/police/index.ts:248-258
 *   roleChangeBlock（policeSalaryValue>0→CHEST_NOT_EMPTY_TEXT）→ joinPoliceBlock → deskOptions duty.blocked；
 *   core/world/location.ts:3565-3570（blocked 选项直接返回原因不执行 done，不打开 policeEquip）。
 * - 入职换装：police/index.ts:2773-2830 joinPolice→startDuty；police/loadout.ts:12-96；data/police.ts:291-340 PATROL_STAGES
 *   （stage0 dp9_mk1/bag_legendary/belt_1，kit radio+pistol_ammo_1 60+medkit 1）。
 * - Tab 限制：core/systems/playerBagAccess.ts:33-56（police→NOTICE.bagRestricted「个人物品取用受限」）；
 *   ui/panels/inventory.ts:682-693（render 见 bagOpenBlock：toast(warn)+close，面板不驻留）；render/input.ts:984-988 Tab→toggleInventory。
 * - 警站补给：police/index.ts:2585-2635 registerInteraction("police_refill")（prompt 补充补给、POLICE_REFILL.sec=7s、
 *   begin {dur,label:"补充中...",kind:"equip",keep}、done refillSupplies→refillAmmo 补回 kit 配发量 + toast「弹药与补给已补满」）；
 *   police/loadout.ts:139-168；police/patrolCars.ts:10-20（配车默认 locked=true 不拦）。
 * - 结束执勤取消再确认：police/index.ts:294-350 endShiftBlock/endShift/finishShift/restore（ownEquip/ownInv 恢复、mask=null、
 *   retireBasicMasks、setIdentity civilian）；ui/panels/policeDesk.ts:55-125（policeDuty 取消=关闭/确认=g.act("police.endShift")）；
 *   guide.ts:347-350 endDutyNeedsConfirm（hints.skipEndDuty）。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true})→closeIntro→ensureInput→preparePoliceDeskMenu；
 * - RN-0270 罚没箱构造优先基线已有；为空时复用 DEV-B04-03 createSalaryChestWithShift（前台入职→开阔点真实击杀 camper 得合法收入→
 *   前台结束执勤结算→chest>0；camper 按当期档配甲且 dp9_mk1 单发 14 伤害，故 maxShots=20/earnAttempts=2 后才按 state skip，不伪造；
 * - GM 仅 setup/清理：私人标记 painkiller×2（按基线差回收）、GM 移除 1 发 pistol_ammo_1 制造补给缺口（产品 refill 补回，移除失败按
 *   state skip 记录）、刷敌/锁血仅收入构造分支（withGodGuard 内置成对恢复）、gmClearBots；不直接写 salary/chest/cash/inv；
 * - 等待全部产品状态驱动：面板/世界菜单/身份/shift/备弹计数/动作起止/toast/mirrorBox；入职前按 police/index.ts:239-245,3040-3044 轮询权威端换身份冷却（roleChangeUntil-loc.time），冷却/菜单瞬态失败则关面板、重备前台再重试一次；
 * - 硬断言只读产品权威状态与 DOM 语义锚点；提示原文只记 summary；证据成对 >1KB，result.json 增量中文 steps/shots；
 * - 行级独立：RN-0270（拦截）/RN-0271（入职/Tab/补给/取消→确认下班恢复）分别记录 executed/skipped；
 *   末尾 skippedRows 非空统一 skip（先硬断言已执行行，不被其它行 skip 掩盖）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景/前台/基线
 *      前置：initTestEnv(roam)→closeIntro→ensureInput→preparePoliceDeskMenu；初始身份须 civilian
 *      动作：读初始状态（identity/salaryValue/equip/inv/cash/deposit/skipEndDuty）作为 cleanup 物品基线
 *   S1 RN-1127-0270 罚没箱非空时入职被拒
 *      前置：salaryValue>0（基线已有或 createSalaryChestWithShift 合法收入构造）；前台就绪
 *      动作：截 00-chest-blocked-menu.png → verifyBlockedJoinWithChest（读 duty 选项 blocked 原文→产品选择 duty→
 *            观察 1.4s 无 policeEquip/policeDuty→回读身份/装备/背包/薪资）→ 截 01-chest-blocked-after.png
 *      断言：A1 duty 文案「开始执勤」且 blocked 含「执勤奖励」；A2 命令被拒；A3 未开换装/确认框；A4 状态未变
 *   S2 RN-1127-0271 前置：清空罚没箱 + 私人标记 + 基线
 *      动作：若 salaryValue>0 产品前台领薪清零（setup）→ 重备前台 → GM 发 painkiller×2（重进则重归一输入/前台）
 *            → 记录 privateBaseline（5 装备槽+mask、过滤 mask_basic 的背包计数）→ 截 02-ready.png
 *   S3 RN-1127-0271 入职换装
 *      动作：前台 duty→policeEquip（onPanelOpen 截 03-equip-join.png；冷却/ack 拒绝则重备前台重试）→确认免费巡警 patrol→等 identity=police/preset=patrol
 *            →按 shift.stage 计算 expectedLoadout("patrol", stage) 对比装备 5 槽与配发 kit
 *      断言：A5 入职落库；A6 装备/补给与 PATROL_STAGES 一致
 *   S4 RN-1127-0271 执勤 Tab 受限
 *      动作：真实按 Tab（pressTabOnDutyObserve 采样 1.2s）→ 记录受限 toast 与 panel 最终可见性 → 截 04-tab-restricted.png
 *      断言：A7 出现「个人物品取用受限」；A8 面板不驻留且仍执勤
 *   S5 RN-1127-0271 警站补给
 *      动作：GM 移除 1 发 pistol_ammo_1 制造缺口→扫描/站位 police_refill→截 05-refill-before.png→
 *            产品菜单 use「补充补给」→轮询动作进入/结束→回读备弹与 toast→截 06-refill-after.png
 *      断言：A9 动作完成；A10 缺口移除且备弹恢复；A11 出现补满提示
 *   S6 RN-1127-0271 回前台取消→确认下班+恢复
 *      动作：preparePoliceDeskMenu 回前台 → skipEndDuty=true 则 state skip → onDialog1 截 07-end-confirm.png →
 *            取消→等面板关/仍执勤/装备未变→截 08-after-cancel.png→再打开→确认→等下班→截 09-after-confirm.png →
 *            Tab 打开背包校验恢复与配发收回→截 10-restored-bag.png→关闭面板
 *      断言：A12 确认框按钮/文案；A13 取消仍执勤装备未变；A14 确认下班；A15 装备/面具恢复；A16 背包恢复+标记保留+配发收回；
 *            A17 下班后 Tab 背包可见
 *   Z 收尾（finally 必跑）：cleanupPoliceDuty（关面板/结束执勤产品回退）、cleanupGmItemsToBaseline（按基线差回收 GM 物品）、
 *          残留薪资产品领薪清零、closeRowPanels；attach steps/result；证据完整性
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；preparePoliceDeskMenu 未就绪；GM 标记重进后前台未恢复；入职面板/点击失败；补给点站位/菜单未就绪；
 *            回前台准备结束执勤失败
 *   - state：初始非普通游客；初始罚没箱为空且合法收入构造失败；罚没箱清空失败；GM 标记发放失败；私人基线不满足；
 *            加入巡警未落库；GM 移除备弹制造缺口失败；Tab 受限前置失效；skipEndDuty=true 无确认框
 *
 * 资源预算：GM 发 painkiller×2（cleanup 按基线差回收）；GM 移除 1 发 pistol_ammo_1（产品补给补回，净零）；
 *   0270 构造的合法收入由 S2 产品领薪清零（现金/存款增加，基线变化记录 limitation）；withGodGuard 按基线恢复；
 *   结束执勤归还私人装备/背包；预计耗时 120–220s（timeout 480s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-chest-blocked-menu.png、01-chest-blocked-after.png、02-ready.png、03-equip-join.png、04-tab-restricted.png、
 *   05-refill-before.png、06-refill-after.png、07-end-confirm.png、08-after-cancel.png、09-after-confirm.png、
 *   10-restored-bag.png
 *
 * 断言顺序：已执行行硬断言（A1–A17）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A18）→ 截图清单（A19）→
 *   多行守卫 skippedRows=[]。
 * 预期耗时：120–220 秒（init/前台 20–40s；构造收入 30–80s；入职/Tab/补给/下班恢复 40–90s；截图 8s；test.setTimeout 480s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPoliceState, joinPoliceViaDesk, expectedLoadout, equipMatchesGear, kitDiff,
  privateBaselineOf, giveGmItemsClaimed, clearSalaryChestViaDesk, cleanupPoliceDuty,
  cleanupGmItemsToBaseline, closePanel,
} from "../flows/b04-dev-b04-01.mjs";
import { createSalaryChestWithShift } from "../flows/b04-dev-b04-03.mjs";
import {
  verifyBlockedJoinWithChest, tabRestrictedOnDuty, refillAtStationAndReadback,
  endDutyCancelConfirmAndVerifyRestore, closeRowPanels,
} from "../flows/b04-dev-b04-04.mjs";
import { preparePoliceDeskMenu } from "../flows/b02-dev-b02-11.mjs";

const CASE_ID = "ROW-219";
const SCENE_ID = "roam";
const ROW_BLOCK = "RN-1127-0270";
const ROW_FLOW = "RN-1127-0271";
const CASE_IDS = [ROW_BLOCK, ROW_FLOW];
const SHOT_NAMES = [
  "00-chest-blocked-menu.png", "01-chest-blocked-after.png", "02-ready.png", "03-equip-join.png",
  "04-tab-restricted.png", "05-refill-before.png", "06-refill-after.png", "07-end-confirm.png",
  "08-after-cancel.png", "09-after-confirm.png", "10-restored-bag.png",
];
const CLEANUP_IDS = [
  "painkiller", "police_radio", "pistol_ammo_1", "mp_ammo_1", "shotgun_ammo_1", "rifle_ammo_1",
  "medkit", "plate_common", "plate_epic", "syringe_common", "syringe_epic", "grenade_flash",
  "badge_sergeant", "badge_lieutenant", "badge_captain",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-04", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null }, gm: [], limitations: [],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0270~0271｜罚没箱非空时入职被拒 / Tab限制、警站补给和下班恢复私人装备",
      module: "战斗与警务", wi: "DEV-B04-04",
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

test.describe("ROW-219｜警局罚没箱拦截、执勤补给与下班恢复", () => {
  test("RN-1127-0270~0271｜罚没箱非空时入职被拒 / Tab限制、警站补给和下班恢复私人装备", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const { page } = game;
    saveResult(testInfo);

    let deskId = null;
    let deskPrep = null;
    let state0 = null;
    let invBaseline = {};
    let privateBaseline = null;
    let row270 = null;
    let row271 = null;

    try {
      const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
      if (!init.ok) {
        const why = `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 场景初始化", "skipped", `data-precondition(scene): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "scene", why);
        throw new Error(`data-precondition: ${why}`);
      }
      await closeIntro(page);
      const ubin = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ubin.ok) {
        const why = `ensureInput 失败（${ubin.reason ?? ubin.overlay?.state ?? "unknown"}）`;
        addStep(testInfo, "S0 输入可用", "skipped", `data-precondition(input): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: CASE_ID });
      if (!deskPrep.ok) {
        const why = `警局前台世界菜单未就绪（${deskPrep.reason ?? "unknown"}）`;
        addStep(testInfo, "S0 警局前台", "skipped", `data-precondition(input): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
        throw new Error(`data-precondition: ${why}`);
      }
      deskId = deskPrep.desk.id;
      state0 = await readPoliceState(page);
      invBaseline = { ...(state0.invCounts ?? {}) };
      summary.observed.initial = {
        deskId, identity: state0.identity, atDesk: state0.atDesk === true,
        salaryValue: state0.police?.salaryValue ?? null, chest: state0.police?.chest ?? null,
        cash: state0.cash, deposit: state0.deposit, bankOpen: state0.bankOpen,
        equip: gearIds(state0.equip), invCounts: state0.invCounts, skipEndDuty: state0.guide?.skipEndDuty === true,
      };
      addStep(testInfo, "S0 场景与前台就绪", "passed",
        `场景=${state0.locId}/${state0.locKind}；身份=${state0.identity}；前台=${deskPrep.desk.label ?? deskId}；执勤奖励=${state0.police?.salaryValue ?? 0}；现金=${state0.cash} 存款=${state0.deposit}；skipEndDuty=${state0.guide?.skipEndDuty ? "是" : "否"}`);

      if (!state0.ok || state0.identity !== "civilian" || state0.police?.shift) {
        const why = `初始身份非普通游客（identity=${state0?.identity} shift=${Boolean(state0?.police?.shift)}）`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        // ===== S1 RN-1127-0270 罚没箱非空时入职被拒 =====
        let chestSetup = { ok: true, already: Number(state0.police?.salaryValue ?? 0) > 0, salaryValue: state0.police?.salaryValue ?? 0 };
        if (!(Number(state0.police?.salaryValue ?? 0) > 0)) {
          const created = await createSalaryChestWithShift(page, { deskId, testInfo, reason: `${CASE_ID}-chest-setup`, maxShots: 20, earnAttempts: 2 });
          chestSetup = {
            ok: created.ok === true, already: false, salaryValue: created.salaryValue ?? null, chest: created.chest ?? null,
            reason: created.reason ?? null, stage: created.stage ?? null,
            trace: created.trace ? {
              join: created.trace.join ?? null, earn: created.trace.earn ?? null,
              endOpen: created.trace.endOpen ?? null, off: created.trace.off ?? null,
              deskPrep: created.trace.deskPrep ?? null, cleanup: created.cleanup ?? null,
            } : null,
          };
          addStep(testInfo, "S1 构造非空罚没箱（合法收入 setup）", created.ok ? "passed" : "skipped",
            created.ok ? `通过真实击杀取得本班收入并结束执勤结算：salaryValue=${created.salaryValue}（earnings=${created.earnings ?? "无"}）` : `data-precondition(state): ${created.reason ?? created.stage ?? "unknown"}`);
        } else {
          addStep(testInfo, "S1 基线罚没箱非空", "passed", `初始执勤奖励=${chestSetup.salaryValue}（无需构造）`);
        }
        summary.observed.setup.chest = chestSetup;

        if (!chestSetup.ok) {
          markSkipped(testInfo, ROW_BLOCK, "state", `罚没箱为空且合法收入构造失败（${chestSetup.reason ?? chestSetup.stage ?? "unknown"}）`);
        } else {
          const prepBlock = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-block-desk` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          if (prepBlock.ok) deskId = prepBlock.desk?.id ?? deskId;
          const stBlock = await readPoliceState(page);
          if (!prepBlock.ok || !stBlock.ok || stBlock.identity !== "civilian" || !(Number(stBlock.police?.salaryValue ?? 0) > 0)) {
            markSkipped(testInfo, ROW_BLOCK, "state", `罚没箱拦截前置不满足（desk=${prepBlock.ok} identity=${stBlock?.identity} salaryValue=${stBlock?.police?.salaryValue ?? "无"}）`);
          } else {
            await shot(page, testInfo, "00-chest-blocked-menu.png", "罚没箱非空：前台世界菜单（开始执勤被拦截）");
            const blocked = await verifyBlockedJoinWithChest(page, { deskId, testInfo });
            await shot(page, testInfo, "01-chest-blocked-after.png", "尝试开始执勤被拒后的现场（未进入换装/身份未变）");
            row270 = blocked;
            if (["state", "identity", "empty"].includes(blocked.stage)) {
              markSkipped(testInfo, ROW_BLOCK, "state", `罚没箱拦截前置失效（${blocked.stage}:${blocked.reason ?? "unknown"}）`);
            } else {
              summary.rows[ROW_BLOCK] = {
                status: "executed",
                blockedText: blocked.blockedText, dutyText: blocked.duty?.text ?? null,
                act: { ok: blocked.act?.ok ?? null, ack: blocked.act?.ack ?? null, errorText: blocked.act?.errorText ?? null, reason: blocked.act?.reason ?? null },
                rejected: blocked.rejected === true,
                equipVisible: blocked.equip?.panelVisible === true, dutyVisible: blocked.dutyDialog?.panelVisible === true,
                unchanged: blocked.unchanged === true,
                before: { identity: blocked.before?.identity, shift: blocked.before?.police?.shift ?? null, salaryValue: blocked.before?.police?.salaryValue ?? null, equip: gearIds(blocked.before?.equip), invCounts: blocked.before?.invCounts },
                after: { identity: blocked.after?.identity, shift: blocked.after?.police?.shift ?? null, salaryValue: blocked.after?.police?.salaryValue ?? null, equip: gearIds(blocked.after?.equip), invCounts: blocked.after?.invCounts },
                ok: blocked.ok === true, reason: blocked.reason ?? null,
              };
              addStep(testInfo, `${ROW_BLOCK} 罚没箱非空时入职被拒`, blocked.ok ? "passed" : "failed",
                `开始执勤选项 blocked=${blocked.blockedText ?? "无"}；命令回执=${String(blocked.act?.ack ?? blocked.act?.errorText ?? (blocked.act?.ok ? "已受理" : "无")).slice(0, 80)}；换装面板=${blocked.equip?.panelVisible ? "已打开(异常)" : "未打开"}；执勤确认框=${blocked.dutyDialog?.panelVisible ? "已打开(异常)" : "未打开"}；状态不变=${blocked.unchanged ? "是" : "否"}；原因=${blocked.reason ?? "无"}`);
            }
          }
        }

        // ===== S2 RN-1127-0271 前置：产品领薪清空罚没箱 + 私人标记 + 基线 =====
        const stPreClear = await readPoliceState(page);
        let clearRes = { ok: stPreClear.ok === true, already: true, before: stPreClear, after: stPreClear };
        if (!stPreClear.ok) {
          clearRes = { ok: false, reason: stPreClear.reason ?? "state-unavailable" };
        } else if (Number(stPreClear.police?.salaryValue ?? 0) > 0) {
          if (stPreClear.identity !== "civilian") {
            clearRes = { ok: false, reason: `identity-not-civilian:${stPreClear.identity}` };
          } else {
            const prepClear = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-clear-desk` }).catch(() => ({ ok: false }));
            if (prepClear.ok) deskId = prepClear.desk?.id ?? deskId;
            clearRes = prepClear.ok
              ? await clearSalaryChestViaDesk(page, { deskId, testInfo })
              : { ok: false, reason: `desk-not-ready:${prepClear.reason ?? "unknown"}` };
            clearRes.already = false;
            addStep(testInfo, "S2 产品领薪清空罚没箱（setup）", clearRes.ok ? "passed" : "failed",
              `清理后执勤奖励=${clearRes.after?.police?.salaryValue ?? "无"}；现金=${clearRes.after?.cash ?? "无"} 存款=${clearRes.after?.deposit ?? "无"}`);
          }
        }
        summary.observed.setup.chestClear = {
          ok: clearRes.ok === true, already: clearRes.already === true, loops: clearRes.loops ?? [],
          after: clearRes.after?.police?.salaryValue ?? null, reason: clearRes.reason ?? null,
        };

        if (!clearRes.ok) {
          markSkipped(testInfo, ROW_FLOW, "state", `罚没箱无法清空（${clearRes.reason ?? JSON.stringify(clearRes.loops ?? []).slice(0, 120)}）`);
        } else {
          let prepReady = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-ready` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          if (prepReady.ok) deskId = prepReady.desk?.id ?? deskId;
          if (!prepReady.ok) {
            markSkipped(testInfo, ROW_FLOW, "input", `清空罚没箱后前台未就绪（${prepReady.reason ?? "unknown"}）`);
          } else {
            const markerGive = await giveGmItemsClaimed(page, [{ id: "painkiller", count: 2 }]);
            const mg = markerGive.results?.[0] ?? null;
            summary.gm.push({ action: "gmGiveItemWithClaim(painkiller×2)", ok: markerGive.ok, reentered: markerGive.reentered, result: mg });
            addStep(testInfo, "S2 发放私人标记物品 painkiller×2（setup）", markerGive.ok ? "passed" : "failed",
              `painkiller：${mg?.ok ? `已入包（${mg.before}→${mg.after}）` : `失败（${mg?.reason ?? mg?.phase ?? "未知"}）`}；重进=${markerGive.reentered ? "是" : "否"}`);
            if (!markerGive.ok) {
              markSkipped(testInfo, ROW_FLOW, "state", `GM 私人标记发放失败（${mg?.reason ?? mg?.phase ?? "unknown"}）`);
            } else {
              if (markerGive.reentered) {
                await closeIntro(page).catch(() => undefined);
                await ensureInput(page, { timeoutMs: 8_000 }).catch(() => ({ ok: false }));
                prepReady = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-ready-after-marker` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
                if (prepReady.ok) deskId = prepReady.desk?.id ?? deskId;
              }
              if (!prepReady.ok) {
                markSkipped(testInfo, ROW_FLOW, "input", `GM 标记重进后前台未就绪（${prepReady.reason ?? "unknown"}）`);
              } else {
                const stBase = await readPoliceState(page);
                if (!stBase.ok || stBase.identity !== "civilian" || stBase.police?.shift || Number(stBase.police?.salaryValue ?? 0) > 0) {
                  markSkipped(testInfo, ROW_FLOW, "state", `私人基线状态不满足（identity=${stBase?.identity} shift=${Boolean(stBase?.police?.shift)} salaryValue=${stBase?.police?.salaryValue ?? "无"}）`);
                } else {
                  privateBaseline = privateBaselineOf(stBase);
                  summary.observed.baseline = { privateBaseline, markerGive: mg, reentered: markerGive.reentered === true };
                  await shot(page, testInfo, "02-ready.png", "普通游客前台就绪（罚没箱已清空、私人标记已备）");

                  // ===== S3 RN-1127-0271 入职换装 =====
                  const join = await joinPatrolWithRetry(page, {
                    deskId, testInfo,
                    onPanelOpen: async () => { await shot(page, testInfo, "03-equip-join.png", "前台开始执勤→policeEquip 装备面板（免费巡警）"); },
                  });
                  const joinState = join.state ?? (await readPoliceState(page));
                  const stage = Number.isFinite(Number(joinState?.police?.shift?.stage)) ? Number(joinState.police.shift.stage) : 0;
                  const expected = expectedLoadout("patrol", stage);
                  const gearCheck = equipMatchesGear(joinState?.equip, expected?.gear ?? {});
                  const kitCheck = kitDiff(joinState?.invCounts, expected?.kit ?? {});
                  row271 = { ...(row271 ?? {}), join, joinState, stage, expected, gearCheck, kitCheck };
                  addStep(testInfo, "S3 前台加入免费巡警（patrol）", join.ok ? "passed" : "skipped",
                    join.ok
                      ? `身份=${joinState.identity}；套装=${joinState.police?.shift?.preset}；阶段=${stage}；装备匹配=${gearCheck.ok ? "是" : JSON.stringify(gearCheck.diffs)}；补给匹配=${kitCheck.ok ? "是" : JSON.stringify(kitCheck.diffs)}`
                      : `data-precondition: ${join.reason ?? "join-failed"}；ack=${String(join?.retryTrace?.map((t) => t?.ack ?? t?.reason ?? "无").join("/") ?? "无")}`);
                  if (!join.ok) {
                    const kind = /panel|pick|confirm|duty-option/i.test(String(join.reason ?? "")) ? "input" : "state";
                    markSkipped(testInfo, ROW_FLOW, kind, `前台加入巡警失败（${join.reason ?? "unknown"}）`);
                  } else {
                    // ===== S4 RN-1127-0271 执勤中真实按 Tab 受限 =====
                    const tab = await tabRestrictedOnDuty(page, { testInfo });
                    await shot(page, testInfo, "04-tab-restricted.png", "执勤中按 Tab 受限（个人物品取用受限提示，背包不驻留）");
                    row271.tab = tab;
                    addStep(testInfo, "S4 执勤中按 Tab 受限观察", tab.ok ? "passed" : "failed",
                      `受限提示=${tab.restrictedToast ?? "未捕获"}；面板最终可见=${tab.bagAfter?.panelVisible ? "是(异常)" : "否"}；采样数=${(tab.samples ?? []).length}；原因=${tab.ok ? "无" : tab.reason ?? "unknown"}`);
                    if (tab.bagAfter?.panelVisible) await closePanel(page, "inventory", { testInfo }).catch(() => undefined);

                    // ===== S5 RN-1127-0271 警站补给 =====
                    const refill = await refillAtStationAndReadback(page, {
                      testInfo, makeGap: true, reason: `${CASE_ID}-refill`,
                      onBeforeTrigger: async () => { await shot(page, testInfo, "05-refill-before.png", "警站补给点就绪（已制造 1 发备弹缺口）"); },
                      onAfter: async () => { await shot(page, testInfo, "06-refill-after.png", "补充补给动作完成后的备弹回读"); },
                    });
                    row271.refill = refill;
                    summary.observed.refill = {
                      ok: refill.ok, reason: refill.reason ?? null, stage: refill.stage ?? null,
                      ammoBefore: refill.ammoBefore ?? null, ammoAfter: refill.ammoAfter ?? null,
                      gap: refill.gap ? { ok: refill.gap.ok, before: refill.gap.before, after: refill.gap.after } : null,
                      gapOk: refill.gapOk, restored: refill.restored, toastOk: refill.toastOk,
                      actionSeen: refill.actionSeen === true, actionGone: refill.actionGone === true,
                      actionInfo: refill.actionInfo ?? null, toast: refill.toast ?? null,
                      spot: refill.spot ? { ok: refill.spot.ok, reason: refill.spot.reason ?? null, targetId: refill.spot.target?.id ?? null, menu: refill.spot.menu ?? null } : null,
                    };
                    const gapFailed = Boolean(refill.gap && refill.gap.ok !== true);
                    const standFailed = refill.stage === "stand" || refill.spot?.ok === false;
                    if (gapFailed) {
                      markSkipped(testInfo, ROW_FLOW, "state", `GM 移除 1 发备弹制造缺口失败（${refill.gap?.res?.error ?? refill.gap?.res?.reason ?? "unknown"}）`);
                    } else if (standFailed) {
                      markSkipped(testInfo, ROW_FLOW, "input", `警站补给点站位/菜单未就绪（${refill.spot?.reason ?? refill.reason ?? "unknown"}）`);
                    } else {
                      addStep(testInfo, "S5 警站补充补给（真实动作+回读）", refill.ok ? "passed" : "failed",
                        `备弹 ${refill.ammoBefore ?? "无"}→${refill.ammoAfter ?? "无"}（缺口移除=${refill.gap ? `${refill.gap.before}→${refill.gap.after}` : "无"} 恢复=${refill.restored ? "是" : "否"}）；动作=${refill.actionGone ? "已完成" : "未完成"}（进入=${refill.actionSeen ? "是" : "否"} label=${refill.actionInfo?.label ?? "无"} dur=${refill.actionInfo?.dur ?? "无"}）；提示=${refill.toast ?? "无"}；原因=${refill.ok ? "无" : refill.reason ?? "unknown"}`);

                      // ===== S6 RN-1127-0271 回前台结束执勤（取消→确认）+ 恢复核对 =====
                      let prepEnd = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-end-desk` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
                      if (!prepEnd.ok) prepEnd = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-end-desk-retry` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
                      if (prepEnd.ok) deskId = prepEnd.desk?.id ?? deskId;
                      const stEnd = await readPoliceState(page);
                      if (!prepEnd.ok) {
                        markSkipped(testInfo, ROW_FLOW, "input", `回前台准备结束执勤失败（${prepEnd.reason ?? "unknown"}）`);
                      } else if (stEnd?.guide?.skipEndDuty === true) {
                        markSkipped(testInfo, ROW_FLOW, "state", "profile.sys.guide.hints.skipEndDuty=true，结束执勤无确认框，无法覆盖取消→确认流程");
                      } else {
                        const d4 = await endDutyCancelConfirmAndVerifyRestore(page, {
                          deskId, baseline: privateBaseline, testInfo, keepBagOpen: true,
                          hooks: {
                            onDialog1: async ({ dialog1 }) => {
                              row271 = { ...(row271 ?? {}), dialog1 };
                              await shot(page, testInfo, "07-end-confirm.png", "回前台结束执勤确认框（取消/确认）");
                            },
                            onAfterCancel: async () => { await shot(page, testInfo, "08-after-cancel.png", "取消结束执勤后仍在执勤（装备/补给未变）"); },
                            onOffDuty: async () => { await shot(page, testInfo, "09-after-confirm.png", "确认结束执勤后下班（普通游客）"); },
                          },
                        });
                        row271.d4 = d4;
                        const flow = d4.flow ?? null;
                        const restore = d4.restore ?? null;
                        if (!d4.ok && d4.stage === "cancel-confirm-flow" && flow?.stage === "open-dialog-1" && flow?.open1?.via === "direct") {
                          markSkipped(testInfo, ROW_FLOW, "state", "产品结束执勤直发（无确认框），无法覆盖取消→确认流程");
                        } else {
                          if (restore?.opened?.ok) {
                            await shot(page, testInfo, "10-restored-bag.png", "下班后按 Tab 打开私人背包（私人装备恢复/配发收回）");
                            await closePanel(page, "inventory", { testInfo }).catch(() => undefined);
                          } else {
                            await shot(page, testInfo, "10-restored-bag.png", "下班后按 Tab 打开私人背包（面板未开，失败取证）");
                          }
                          const cmp = restore?.cmp ?? null;
                          const flowOk = flow?.ok === true;
                          const dialog1Ok = Boolean(flow?.dialog1?.panelVisible && flow?.dialog1?.cancel?.present && flow?.dialog1?.confirm?.present && (String(flow?.dialog1?.copy ?? "").length > 0 || flow?.dialog1?.hasWarningCopy === true));
                          const cancelOk = Boolean(flow?.cancelClick?.ok && flow?.closed1?.ok && flow?.stillOnDuty && flow?.equipUnchanged);
                          const confirmOk = Boolean(flow?.confirmClick?.ok && flow?.off?.ok && flow?.finalState?.identity === "civilian" && flow?.finalState?.police?.shift === null);
                          const restoreEquipOk = Boolean(cmp?.equipEqual && cmp?.maskAfter === null);
                          const markerAfter = restore?.state?.invCounts?.painkiller ?? null;
                          const markerBase = privateBaseline?.invCounts?.painkiller ?? null;
                          const restoreInvOk = Boolean(cmp?.invEqual && Object.keys(cmp?.issuedIssues ?? {}).length === 0 && Number(markerAfter ?? -1) === Number(markerBase ?? -2));
                          const restoreBagOk = Boolean(restore?.opened?.ok && restore?.bag?.panelVisible && restore?.bag?.bagWindowVisible);
                          const joinOk = Boolean(row271.join?.ok && row271.joinState?.identity === "police" && row271.joinState?.police?.shift?.preset === "patrol");
                          const equipOk = row271.gearCheck?.ok === true;
                          const kitOk = row271.kitCheck?.ok === true;
                          const tabOk = Boolean(row271.tab?.ok && row271.tab?.restrictedToast && row271.tab?.bagAfter?.panelVisible === false && row271.tab?.after?.identity === "police");
                          const refillOk = Boolean(row271.refill?.ok && row271.refill?.gapOk && row271.refill?.restored && row271.refill?.toastOk);
                          const row271Ok = Boolean(joinOk && equipOk && kitOk && tabOk && refillOk && dialog1Ok && cancelOk && confirmOk && restoreEquipOk && restoreInvOk && restoreBagOk);
                          summary.rows[ROW_FLOW] = {
                            status: "executed",
                            joined: row271.join?.ok === true, preset: row271.joinState?.police?.shift?.preset ?? null, stage: row271.stage,
                            equipOk, equipDiffs: row271.gearCheck?.diffs ?? null,
                            kitOk, kitDiffs: row271.kitCheck?.diffs ?? null,
                            tabRestricted: Boolean(row271.tab?.restrictedToast), tabToast: row271.tab?.restrictedToast ?? null,
                            tabPanelAfter: row271.tab?.bagAfter?.panelVisible === true, tabOk,
                            refill: summary.observed.refill,
                            dialog1Visible: dialog1Ok, dialog1Copy: flow?.dialog1?.copy ?? null, dialog1Stats: flow?.dialog1?.stats ?? null,
                            dialog1HasWarningCopy: flow?.dialog1?.hasWarningCopy === true,
                            dialog1Buttons: { cancel: flow?.dialog1?.cancel ?? null, confirm: flow?.dialog1?.confirm ?? null },
                            cancelOk, cancelStillOnDuty: flow?.stillOnDuty === true, cancelEquipUnchanged: flow?.equipUnchanged === true,
                            confirmOk, finalIdentity: flow?.finalState?.identity ?? null, finalShift: flow?.finalState?.police?.shift ?? null,
                            dialog2Visible: flow?.dialog2?.panelVisible === true,
                            restore: restore ? {
                              ok: restore.ok, openedOk: restore.opened?.ok === true,
                              bagPanel: restore.bag?.panelVisible === true, bagWindow: restore.bag?.bagWindowVisible === true,
                              equipEqual: cmp?.equipEqual, invEqual: cmp?.invEqual, maskAfter: cmp?.maskAfter,
                              equipDiffs: cmp?.equipDiffs, invDiffs: cmp?.invDiffs, issuedIssues: cmp?.issuedIssues,
                              reason: restore.reason ?? null,
                            } : null,
                            markerBaseline: markerBase, markerAfter,
                            ok: row271Ok,
                            reason: !joinOk ? `join:${row271.join?.reason ?? "failed"}`
                              : !equipOk ? `equip:${JSON.stringify(row271.gearCheck?.diffs)}`
                                : !kitOk ? `kit:${JSON.stringify(row271.kitCheck?.diffs)}`
                                  : !tabOk ? `tab:${row271.tab?.reason ?? "failed"}`
                                    : !refillOk ? `refill:${row271.refill?.reason ?? "failed"}`
                                      : !flowOk ? `cancel-confirm:${flow?.reason ?? "failed"}`
                                        : !restoreBagOk ? `restore-bag:${restore?.reason ?? "not-opened"}`
                                          : !restoreEquipOk || !restoreInvOk ? `restore:${restore?.reason ?? "mismatch"}` : null,
                          };
                          addStep(testInfo, `${ROW_FLOW} 入职/Tab受限/补给/取消→确认下班恢复`, row271Ok ? "passed" : "failed",
                            `入职=${joinOk ? "是" : "否"}（preset=${row271.joinState?.police?.shift?.preset ?? "无"} stage=${row271.stage} 装备=${equipOk ? "匹配" : JSON.stringify(row271.gearCheck?.diffs)} 补给=${kitOk ? "匹配" : JSON.stringify(row271.kitCheck?.diffs)}）；Tab受限=${tabOk ? "是" : "否"}（提示=${row271.tab?.restrictedToast ?? "无"} 面板驻留=${row271.tab?.bagAfter?.panelVisible ? "是" : "否"}）；补给=${refillOk ? "完成" : "失败"}（${row271.refill?.ammoBefore ?? "无"}→${row271.refill?.ammoAfter ?? "无"} 动作完成=${row271.refill?.actionGone ? "是" : "否"} 提示=${row271.refill?.toast ?? "无"}）；确认框=${dialog1Ok ? "可见" : "缺失"}（文案=${flow?.dialog1?.copy ?? "无"} stats=${JSON.stringify(flow?.dialog1?.stats ?? {})}）；取消后仍执勤=${cancelOk ? "是" : "否"}（装备未变=${flow?.equipUnchanged ? "是" : "否"}）；确认下班=${confirmOk ? "是" : "否"}（身份=${flow?.finalState?.identity ?? "无"} shift=${flow?.finalState?.police?.shift ? "仍在" : "已清"}）；装备恢复=${restoreEquipOk ? "是" : JSON.stringify(cmp?.equipDiffs ?? {})} mask=${cmp?.maskAfter ?? "无"}；背包恢复=${restoreInvOk ? "是" : JSON.stringify(cmp?.invDiffs ?? {})} 配发残留=${JSON.stringify(cmp?.issuedIssues ?? {})} 标记=${markerBeforeMsg(markerBase, markerAfter)}；下班背包=${restoreBagOk ? "可见" : "未开"}；原因=${row271Ok ? "无" : summary.rows[ROW_FLOW].reason ?? "见断言"}`);
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: `${CASE_ID}-cleanup` });
        const itemsClean = await cleanupGmItemsToBaseline(page, invBaseline, CLEANUP_IDS).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        let residual = null;
        try {
          const st = await readPoliceState(page);
          if (st?.ok && st.identity === "civilian" && Number(st.police?.salaryValue ?? 0) > 0) {
            const prep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-residual` }).catch(() => ({ ok: false }));
            if (prep.ok) {
              const cleared = await clearSalaryChestViaDesk(page, { deskId: prep.desk?.id ?? deskId, testInfo });
              residual = { ok: cleared.ok, loops: cleared.loops ?? [], after: cleared.after?.police?.salaryValue ?? null };
            } else residual = { ok: false, reason: "desk-not-ready" };
          }
        } catch (e) { residual = { ok: false, error: String(e?.message ?? e).slice(0, 120) }; }
        const panelClose = await closeRowPanels(page, { testInfo }).catch((e) => ({ error: String(e?.message ?? e).slice(0, 120) }));
        summary.observed.cleanup = { duty: cleanup, itemsClean, residual, panels: panelClose?.closed ?? null };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" && itemsClean.ok ? "passed" : "failed",
          `下班=${cleanup.endShift?.via ?? "无需"}；身份=${cleanup.identity?.identity ?? "未知"}；物品回收=${itemsClean.ok ? "完成" : "异常"}；残留奖励清理=${residual?.ok === false ? `失败(${residual.reason ?? "unknown"})` : "完成/无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（不被其它行 skip 掩盖）
    if (summary.rows[ROW_BLOCK]?.status === "executed") {
      expect(Boolean(row270?.duty && String(row270?.duty?.text ?? "").includes("开始执勤") && String(row270?.blockedText ?? "").includes("执勤奖励")), `罚没箱非空时前台开始执勤选项应被 blocked 且原因含「执勤奖励」（dutyText=${row270?.duty?.text ?? "无"} blocked=${row270?.blockedText ?? "无"}）`).toBe(true); // A1
      expect(Boolean(row270?.rejected), `选择被 blocked 的开始执勤应被产品命令拒绝（act=${JSON.stringify(row270?.act ?? null)}）`).toBe(true); // A2
      expect(Boolean(row270?.equip?.panelVisible === false && row270?.dutyDialog?.panelVisible === false), `被拒后不应打开换装/结束执勤确认面板（equip=${row270?.equip?.panelVisible === true} duty=${row270?.dutyDialog?.panelVisible === true}）`).toBe(true); // A3
      expect(Boolean(row270?.unchanged && row270?.after?.identity === "civilian" && row270?.after?.police?.shift == null), `被拒后身份/装备/背包/薪资应保持普通游客基线不变（unchanged=${row270?.unchanged} identity=${row270?.after?.identity ?? "无"} shift=${Boolean(row270?.after?.police?.shift)}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_FLOW]?.status === "executed") {
      const r = row271;
      const flow = r?.d4?.flow ?? null;
      const restore = r?.d4?.restore ?? null;
      const cmp = restore?.cmp ?? null;
      const markerAfter = restore?.state?.invCounts?.painkiller ?? null;
      const markerBase = privateBaseline?.invCounts?.painkiller ?? null;
      expect(Boolean(r?.join?.ok && r?.joinState?.identity === "police" && r?.joinState?.police?.shift?.preset === "patrol"), `前台加入免费巡警应落库为 police/patrol（joinOk=${r?.join?.ok} reason=${r?.join?.reason ?? "无"} identity=${r?.joinState?.identity ?? "无"} preset=${r?.joinState?.police?.shift?.preset ?? "无"}）`).toBe(true); // A5
      expect(Boolean(r?.gearCheck?.ok && r?.kitCheck?.ok), `巡警装备/补给应与 PATROL_STAGES 一致（stage=${r?.stage} equipDiffs=${JSON.stringify(r?.gearCheck?.diffs ?? null)} kitDiffs=${JSON.stringify(r?.kitCheck?.diffs ?? null)}）`).toBe(true); // A6
      expect(Boolean(r?.tab?.restrictedToast), `执勤中按 Tab 应出现「个人物品取用受限」提示（toast=${r?.tab?.restrictedToast ?? "未捕获"} fresh=${JSON.stringify(r?.tab?.freshToasts ?? [])}）`).toBe(true); // A7
      expect(Boolean(r?.tab?.ok && r?.tab?.bagAfter?.panelVisible === false && r?.tab?.after?.identity === "police" && r?.tab?.after?.police?.shift), `执勤中按 Tab 背包面板不应驻留且仍执勤（ok=${r?.tab?.ok} panel=${r?.tab?.bagAfter?.panelVisible === true} identity=${r?.tab?.after?.identity ?? "无"}）`).toBe(true); // A8
      expect(Boolean(r?.refill?.ok && r?.refill?.actionGone === true), `警站补充补给动作应启动并完成（ok=${r?.refill?.ok} actionSeen=${r?.refill?.actionSeen} actionGone=${r?.refill?.actionGone} action=${JSON.stringify(r?.refill?.actionInfo ?? null)} reason=${r?.refill?.reason ?? "无"}）`).toBe(true); // A9
      expect(Boolean(r?.refill?.gapOk === true && r?.refill?.restored === true), `备弹缺口移除后应补回缺口前数量（gap=${JSON.stringify(r?.refill?.gap ? { ok: r.refill.gap.ok, before: r.refill.gap.before, after: r.refill.gap.after } : null)} ammoBefore=${r?.refill?.ammoBefore ?? "无"} ammoAfter=${r?.refill?.ammoAfter ?? "无"}）`).toBe(true); // A10
      expect(Boolean(r?.refill?.toastOk === true), `补充补给完成应出现补满提示（toast=${r?.refill?.toast ?? "无"} fresh=${JSON.stringify(r?.refill?.freshToasts ?? [])}）`).toBe(true); // A11
      expect(Boolean(flow?.dialog1?.panelVisible && flow?.dialog1?.cancel?.present && flow?.dialog1?.confirm?.present && (String(flow?.dialog1?.copy ?? "").length > 0 || flow?.dialog1?.hasWarningCopy === true)), `结束执勤确认框应可见且含取消/确认按钮与提醒文案（panel=${flow?.dialog1?.panelVisible} cancel=${JSON.stringify(flow?.dialog1?.cancel ?? null)} confirm=${JSON.stringify(flow?.dialog1?.confirm ?? null)} copy=${flow?.dialog1?.copy ?? "无"}）`).toBe(true); // A12
      expect(Boolean(flow?.cancelClick?.ok && flow?.closed1?.ok && flow?.stillOnDuty && flow?.equipUnchanged), `取消结束执勤后面板应关闭、仍执勤且装备/补给未变（cancel=${flow?.cancelClick?.ok} closed=${flow?.closed1?.ok} stillOnDuty=${flow?.stillOnDuty} equipUnchanged=${flow?.equipUnchanged}）`).toBe(true); // A13
      expect(Boolean(flow?.confirmClick?.ok && flow?.off?.ok && flow?.finalState?.identity === "civilian" && flow?.finalState?.police?.shift === null), `确认结束执勤后应下班为普通游客且 shift 清空（confirm=${flow?.confirmClick?.ok} off=${flow?.off?.ok} identity=${flow?.finalState?.identity ?? "无"} shift=${Boolean(flow?.finalState?.police?.shift)}）`).toBe(true); // A14
      expect(Boolean(cmp?.equipEqual && cmp?.maskAfter === null), `下班后私人装备应恢复基线且面具清空（equipDiffs=${JSON.stringify(cmp?.equipDiffs ?? null)} mask=${cmp?.maskAfter ?? "无"}）`).toBe(true); // A15
      expect(Boolean(cmp?.invEqual && Object.keys(cmp?.issuedIssues ?? {}).length === 0 && Number(markerAfter ?? -1) === Number(markerBase ?? -2)), `下班后私人背包应恢复基线、配发品全部收回且私人标记保留（invDiffs=${JSON.stringify(cmp?.invDiffs ?? null)} issued=${JSON.stringify(cmp?.issuedIssues ?? null)} marker=${markerBase}→${markerAfter}）`).toBe(true); // A16
      expect(Boolean(restore?.opened?.ok && restore?.bag?.panelVisible && restore?.bag?.bagWindowVisible), `下班后按 Tab 应能打开背包界面（opened=${restore?.opened?.ok} panel=${restore?.bag?.panelVisible} window=${restore?.bag?.bagWindowVisible} reason=${restore?.reason ?? "无"}）`).toBe(true); // A17
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A18
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A19
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});

function markerBeforeMsg(base, after) {
  return `${base ?? "无"}→${after ?? "无"}`;
}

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

// 换身份冷却由权威端记在 police.roleChangeUntil（police/index.ts:239-245,3040-3044）：客户端 remote 副本不判冷却，
// 但 ctl.interact duty 由权威端 deskOptions 拦截（ack=换身份冷却中）而不打开 policeEquip。
// 入职前按产品状态等冷却归零；ack 拒绝则关面板/重备前台再试一次，只改「怎么到达检查点」，断言不变。
const joinPatrolWithRetry = async (page, { deskId, testInfo, onPanelOpen = null }) => {
  const retryTrace = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.waitForFunction(() => {
      const root = window.__game;
      const g = root?.link?.g ?? root;
      const left = Number(g?.s?.sys?.police?.roleChangeUntil ?? 0) - Number(g?.loc?.time ?? 0);
      return !Number.isFinite(left) || left <= 0;
    }, null, { timeout: 12_000 }).catch(() => undefined);
    const res = await joinPoliceViaDesk(page, { deskId, preset: "patrol", onPanelOpen });
    retryTrace.push({ ok: res.ok === true, reason: res.reason ?? null, ack: res?.trace?.openAct?.ack ?? null });
    if (res.ok) return { ...res, retryTrace };
    await closeRowPanels(page, { testInfo }).catch(() => undefined);
    await closePanel(page, "policeBackup", { testInfo }).catch(() => undefined);
    const prep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-join-retry` }).catch(() => ({ ok: false }));
    if (prep.ok) deskId = prep.desk?.id ?? deskId;
  }
  return { ok: false, reason: `join-retry-exhausted:${retryTrace.map((t) => t.reason ?? t.ack ?? "unknown").join("/")}`, retryTrace };
};
