/**
 * ROW-217 RN-1127-0263/0264/0266｜无警徽时付费档不可选 / 付费套装再选需警徽 / 结束执勤先取消再确认流程
 * 一句话目的：在迈阿密海滨特区（roam）警局前台验证：① 持有 2 枚 tier1 警徽加入免费巡警后，在装备面板先选 sergeant_1（扣 1 枚）
 * 再选 sergeant_2（付费→付费出现「当前装备和警徽将会丢失」两步确认，再确认生效，再扣 1 枚），每次整套装备/补给精确替换（未免费应用）；
 * ② 对无持有警徽的付费档显示 blocked/按钮禁用/禁用原因可见且费用 0/1，真实点击不触发命令、状态与套牌不变；
 * ③ 执勤中回前台选择结束执勤弹出 policeDuty 确认框，点「取消」后仍执勤且装备不变，再次选择并确认后下班（civilian/shift=null）且私人装备/背包恢复、配发收回。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 装备规则：core/systems/police/index.ts:618-742 presetBlock/presetOffer/selectPreset（badgesOwned=stash+ownInv；payBadge 先 stash 后 ownInv；outfit 整套替换；不自动换车）；
 *   :646-661 presetSwitchWarning（付费→另一付费才返回 PAID_SWITCH_WARNING「你当前的装备和警徽将会丢失。要继续吗？」）；ui/confirmStep.ts 两步确认；
 * - 数据：data/police.ts:376-420 PRESETS（sergeant_1/sergeant_2 均需 tier1 警徽 1 枚，各自 gear/kit）；shared/dictionaries/police-identity-rules.json:85-87 badge_sergeant；
 * - UI：ui/panels/policeEquip.ts:178-310 computeEquipModel/confirmPreset/executeChoose；ui-components/web/police/police-equip-view/{index,column,controls}.ts
 *   （article.rn-pc-pe-col[data-preset][data-state][data-picked]、.rn-pc-pe-select-btn[data-state]、.rn-pc-pe-reason、.rn-pc-pe-cost-main/.cost-need、button[data-role="confirm"]、
 *   .rn-pc-pe-warn、[data-role="cancel-confirm"]）；controls.ts:20-49 禁用原因写入同时 disabled=true；
 * - 结束执勤：core/systems/police/index.ts:294-350 endShiftBlock/endShift/finishShift/restore；ui/panels/policeDesk.ts:55-125 policeDuty 面板
 *   （stats earnings/counts、END_DUTY_WARNING、cancel=close、confirm=g.act("police.endShift")）；ui-components/web/police/police-duty-dialog/index.ts:84-88,187-220
 *   （actionsRow 只挂 confirmField；取消入口是 .rn-pc-pduty-hotkeys 的 ESC 取消 key-hint 按钮，onCancel=close）；ui-components/web/input/key-hint/index.ts:62-90（button.rn-pc-key-hint 点击派发 onClick）；core/systems/guide.ts:347-350 endDutyNeedsConfirm=!hints.skipEndDuty；
 *   police/index.ts:2569-2571 前台 duty onDuty：需要确认→openPanel("policeDuty",{mode:"end"})，否则直接 police.endShift；
 * - 联机：net/host.ts:1537-1550 openPanel 转发；net/client.ts:1409-1455 you 私有包刷新 g.s.player/g.s.sys.police。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → preparePoliceDeskMenu；若初始薪资箱非空先产品领薪清零（setup）；
 * - 行级独立：RN-0264/0263/0266 分别记录 status/skip 原因；前置不足只 skip 对应行；末尾 skippedRows 非空统一 data-precondition skip；
 * - GM 仅 setup/清理：RN-0264 需 tier1 警徽 2 枚；仅当基线 tier1 警徽总持有为 0 时 GM 发放 badge_sergeant×2（若基线已有则 0264 state skip，避免消耗基线），
 *   finally 按基线差回收未消耗警徽；不发身份/不改装备/不写现金；
 * - 等待全部状态驱动：面板可见、列 picked/state/cost 刷新、警告可见、you 快照 shift.preset/equip/inv/badges、policeDuty 面板出现/关闭、identity/shift；
 *   装备面板关闭后前台世界菜单可能短暂未就绪，S3 用 preparePoliceDeskMenu 重定位再重开（最多 2 次），硬断言/截图合同不变；
 * - 硬断言只读产品权威状态与 DOM 语义锚点；警告/禁用原因原文只记 summary；证据成对 >1KB，result.json 增量中文 steps/shots。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景/前台前置
 *      前置：initTestEnv(roam)→closeIntro→ensureInput→preparePoliceDeskMenu；salaryValue>0 先前台领薪清零（setup）
 *      动作：读初始状态/基线（identity/equip/inv/警徽/薪资/现金/skipEndDuty）；准备 RN-0264 用 tier1 警徽（基线为 0 才发 2 枚）
 *      结果：记录 privateBaseline（加入执勤前）与 badgeBaseline
 *   S1 加入免费巡警（前置）
 *      动作：前台 duty → policeEquip（patrol 默认选中）→ 确认 → 等 identity=police/shift.preset=patrol；截 00-duty-patrol.png
 *      断言：作为 0264/0263/0266 共同前置；失败则三行按 state/input skip
 *   S2 RN-1127-0264 付费套装再选需警徽
 *      动作：前台 equip 打开装备面板 → 读 sergeant_1/sergeant_2 列 cost 2/1 且 ready → 选 sergeant_1 确认（无警告）→ 等 preset=sergeant_1、kit/equip=sergeant_1、
 *            tier1 警徽 2→1 → 截 01-paid-ser1.png → 关面板重新经前台 equip 打开（刷新持有数）→ 读 sergeant_2 cost 1/1 ready → 选 sergeant_2 → 点确认：
 *            付费→付费出现 PAID_SWITCH_WARNING（.rn-pc-pe-warn 可见）→ 截 02-paid-warning.png → 再次确认 → 等 preset=sergeant_2、
 *            equip/kit=sergeant_2 精确、tier1 警徽 1→0
 *      断言：A1 界面显示所需警徽数量；A2 sergeant_1 切换+扣徽；A3 sergeant_2 警告后切换+扣徽（未免费应用）
 *   S3 RN-1127-0263 无警徽时付费档不可选
 *      前置：动态选一个当前 badgeOwned(tier)===0 的付费 preset（优先 sergeant_1）；若全部付费档均有警徽 → state skip
 *      动作：确保装备面板打开（前台 equip）→ 读列 state=blocked、按钮 disabled、.rn-pc-pe-reason 可见非空、cost 0/1 → 截 03-paid-blocked.png →
 *            真实鼠标点击禁用列（不触发命令）→ 等待后回读面板/身份/shift/装备/背包/警徽均未变
 *      断言：A4 付费档不可选+原因可见+点击无效+状态不变
 *   S4 RN-1127-0266 结束执勤先取消再确认
 *      前置：当前仍执勤；若 profile.sys.guide.hints.skipEndDuty===true（账号曾勾选不再提示）→ state skip；关闭装备面板
 *      动作：前台菜单 duty（文本结束执勤、未 blocked）→ 等 policeDuty 面板/确认框可见 → 读 stats/copy/按钮 → 截 04-end-dialog.png →
 *            真实点击取消（.rn-pc-pduty-hotkeys 的 ESC 取消 key-hint 按钮，onCancel=close；旧构建回退 [data-role="cancel"]）→ 等面板关闭 → 回读 identity/preset/equip/inv 未变 → 截 05-after-cancel.png →
 *            再次前台 duty → 等确认框 → 真实点击确认 [data-role="confirm"] → 等面板关闭/identity=civilian/shift=null →
 *            校验 equip/inv 恢复 privateBaseline（扣除已消耗的 GM 警徽）、mask=null、配发物品不残留 → 截 06-after-confirm.png
 *      断言：A5 确认框可见含统计/警告/按钮；A6 取消后仍执勤装备不变；A7 确认后下班且私人装备/背包恢复/配发收回
 *   Z 收尾（finally 必跑）：关闭面板；若仍执勤 → 产品结束执勤（UI/命令回退）→ 按基线差回收 GM 警徽 → attach steps/result；
 *          证据完整性（>1KB）；skippedRows 非空 → test.skip；末尾 expect(skippedRows).toEqual([])。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/不在 roam 城市
 *   - input：ensureInput 失败；preparePoliceDeskMenu 前台未就绪；点击/选择/确认/取消/确认按钮失败
 *   - state：初始薪资箱无法清零；GM 发 2 枚 tier1 警徽失败或基线已持有 tier1 警徽；加入巡警未落库；面板/列不可用；
 *           无任何“无警徽”的付费档（0263）；skipEndDuty=true 时确认框不出现（0266）
 *
 * 资源预算：GM 仅发 badge_sergeant×2（0264 中由 selectPreset 消耗 2 枚；失败/未消耗由 cleanup 按差值回收，基线为 0 才发放）；
 *   无容器/门/车辆/存档槽/现金副作用；结束执勤归还私人装备与背包；不刷敌、不产生收入。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-duty-patrol.png、01-paid-ser1.png、02-paid-warning.png、03-paid-blocked.png、04-end-dialog.png、05-after-cancel.png、06-after-confirm.png
 *
 * 断言顺序：已执行行硬断言（A1–A7）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A8）→ 截图清单（A9）→ 多行守卫 skippedRows=[]。
 * 预期耗时：70–140 秒（init/前台 20–40s；发徽章 5–20s；入职/两次付费切换/克制验证/取消确认 25–60s；截图 6s；test.setTimeout 360s）。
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
  expectedLoadout, equipMatchesGear, kitDiff, badgeOwned, giveGmItemsClaimed, clearSalaryChestViaDesk,
  cleanupPoliceDuty, cleanupGmItemsToBaseline, closePanel, readDutyDialog, clickDutyButton, waitOffDuty,
  openEndDutyViaDesk, openEquipPanelViaDesk, privateBaselineOf, comparePrivateBaseline, BADGE_ITEMS,
} from "../flows/b04-dev-b04-01.mjs";
import { selectPresetAndAwait } from "../flows/b04-dev-b04-02.mjs";
import { pickUnaffordablePaidPreset, verifyBlockedPaidPreset, presetTierOf } from "../flows/b04-dev-b04-02.mjs";
import { preparePoliceDeskMenu } from "../flows/b02-dev-b02-11.mjs";

const CASE_ID = "ROW-217";
const SCENE_ID = "roam";
const ROW_SWITCH = "RN-1127-0264";
const ROW_BLOCK = "RN-1127-0263";
const ROW_END = "RN-1127-0266";
const CASE_IDS = [ROW_SWITCH, ROW_BLOCK, ROW_END];
const SHOT_NAMES = [
  "00-duty-patrol.png", "01-paid-ser1.png", "02-paid-warning.png", "03-paid-blocked.png",
  "04-end-dialog.png", "05-after-cancel.png", "06-after-confirm.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-02", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null },
  gm: [], limitations: [],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0263/0264/0266｜无警徽时付费档不可选 / 付费套装再选需警徽 / 结束执勤先取消再确认流程",
      module: "战斗与警务", wi: "DEV-B04-02",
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

test.describe("ROW-217｜警徽门槛与结束执勤确认", () => {
  test("RN-1127-0263/0264/0266｜无警徽时付费档不可选 / 付费套装再选需警徽 / 结束执勤先取消再确认流程", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);

    let deskId = null;
    let deskPrep = null;
    let state0 = null;
    let badgeBaseline = { 1: 0, 2: 0, 3: 0 };
    let invBaseline = {};
    let privateBaseline = null;
    let badgeGrant = null;
    let tier1Granted = false;
    let joined = null;
    let spentTier1 = 0;
    let row264 = null;
    let row263 = null;
    let row266 = null;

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
      badgeBaseline = { 1: badgeOwned(state0, 1), 2: badgeOwned(state0, 2), 3: badgeOwned(state0, 3) };
      summary.observed.initial = {
        deskId, identity: state0.identity, salaryValue: state0.police?.salaryValue ?? null,
        badgesOwned: badgeBaseline, equip: gearIds(state0.equip), invCounts: state0.invCounts,
        skipEndDuty: state0.guide?.skipEndDuty === true, cash: state0.cash, deposit: state0.deposit,
      };
      addStep(testInfo, "S0 场景与前台就绪", "passed",
        `场景=${state0.locId}/${state0.locKind}；身份=${state0.identity}；前台=${deskPrep.desk.label ?? deskId}；执勤奖励=${state0.police?.salaryValue ?? 0}；tier1/2/3 警徽=${badgeBaseline[1]}/${badgeBaseline[2]}/${badgeBaseline[3]}`);

      if (Number(state0.police?.salaryValue ?? 0) > 0) {
        const cleared = await clearSalaryChestViaDesk(page, { deskId, testInfo });
        summary.observed.setup.chestClear = { ok: cleared.ok, loops: cleared.loops ?? [], before: state0.police?.salaryValue ?? null, after: cleared.after?.police?.salaryValue ?? null };
        addStep(testInfo, "S0 清理既有执勤奖励", cleared.ok ? "passed" : "failed", `清理后执勤奖励=${cleared.after?.police?.salaryValue ?? "无"}`);
        if (!cleared.ok) {
          const why = `初始罚没箱/执勤奖励非空且产品领薪清零失败（${JSON.stringify(cleared.loops ?? []).slice(0, 160)}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
          throw new Error(`data-precondition: ${why}`);
        }
        deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-clear` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
        if (!deskPrep.ok) {
          const why = `清理奖励后前台未恢复（${deskPrep.reason ?? "unknown"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
          throw new Error(`data-precondition: ${why}`);
        }
        deskId = deskPrep.desk.id;
        state0 = await readPoliceState(page);
        invBaseline = { ...(state0.invCounts ?? {}) };
        badgeBaseline = { 1: badgeOwned(state0, 1), 2: badgeOwned(state0, 2), 3: badgeOwned(state0, 3) };
      }

      // RN-0264 用 tier1 警徽：仅当基线总持有为 0 时发放 2 枚；否则该行 state skip（不消耗基线）
      if (badgeBaseline[1] === 0) {
        badgeGrant = await giveGmItemsClaimed(page, [{ id: "badge_sergeant", count: 2 }]);
        const r = (badgeGrant.results ?? [])[0] ?? null;
        tier1Granted = r?.ok === true;
        summary.gm.push({ action: "gmGiveItemWithClaim(badge_sergeant×2)", ok: tier1Granted, reentered: badgeGrant.reentered, result: r });
        addStep(testInfo, "S1 发放测试用 tier1 警徽×2（setup）", tier1Granted ? "passed" : "failed",
          `发放结果=${r?.ok ? `已入包（${r.before}→${r.after}）` : `失败（${r?.reason ?? r?.phase ?? "未知"}）`}；重进=${badgeGrant.reentered ? "是" : "否"}`);
        if (badgeGrant.reentered) {
          await closeIntro(page).catch(() => undefined);
          await ensureInput(page, { timeoutMs: 8_000 }).catch(() => ({ ok: false }));
          deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-claim` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
          if (!deskPrep.ok) {
            const why = `GM 签收重进后前台未恢复（${deskPrep.reason ?? "unknown"}）`;
            for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
            throw new Error(`data-precondition: ${why}`);
          }
          deskId = deskPrep.desk.id;
        } else {
          deskId = deskPrep.desk.id;
        }
      } else {
        summary.observed.setup.badges = { skippedGrant: true, baselineOwnedTier1: badgeBaseline[1] };
        addStep(testInfo, "S1 跳过发放警徽", "passed", `基线已持有 tier1 警徽 ${badgeBaseline[1]} 枚，RN-0264 将按 state skip（不消耗基线）`);
      }
      state0 = await readPoliceState(page);
      // 不覆盖 invBaseline：cleanup 以发放前基线（警徽 0 枚）按差值回收未消耗的 GM 警徽
      privateBaseline = privateBaselineOf(state0);

      // S1 加入免费巡警（共同前置）
      const stPreJoin = state0;
      if (stPreJoin.identity !== "civilian" || stPreJoin.police?.shift) {
        const why = `加入巡警前身份非普通游客（identity=${stPreJoin.identity} shift=${Boolean(stPreJoin.police?.shift)}）`;
        addStep(testInfo, "S1 加入免费巡警前置", "skipped", `data-precondition(state): ${why}`);
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        const openJoin = await actDeskOption(page, deskId, "duty");
        const pWait = await waitPanel(page, "policeEquip", { visible: true, timeoutMs: 5_000 });
        let panelJoin = await readEquipPanel(page);
        if (!pWait.ok || !panelJoin.panelVisible) {
          const why = `前台开始执勤未打开装备面板（ok=${openJoin.ok} ack=${String(openJoin.ack ?? openJoin.errorText ?? "无").slice(0, 80)}）`;
          addStep(testInfo, "S1 加入免费巡警前置", "skipped", `data-precondition(state): ${why}`);
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
        } else {
          const patrolCol = panelJoin.columns.find((c) => c.preset === "patrol") ?? null;
          if (patrolCol && patrolCol.state === "ready" && !patrolCol.picked) {
            await clickEquipColumn(page, "patrol");
            const pw = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === "patrol")?.picked), { timeoutMs: 3_500 });
            if (pw.ok) panelJoin = pw.panel;
          }
          const clickJoin = await clickEquipConfirm(page);
          if (!clickJoin.ok) {
            const why = `真实点击确认加入巡警失败（${clickJoin.reason}）`;
            addStep(testInfo, "S1 加入免费巡警前置", "skipped", `data-precondition(input): ${why}`);
            for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
          } else {
            const landed = await waitPoliceState(page, (s) => s.identity === "police" && s.police?.shift?.preset === "patrol", { timeoutMs: 15_000 });
            joined = { ok: landed.ok, state: landed.state };
            await shot(page, testInfo, "00-duty-patrol.png", "已加入免费巡警（patrol）");
            if (!landed.ok) {
              const why = `确认加入巡警后未落库（identity=${landed.state?.identity} preset=${landed.state?.police?.shift?.preset}）`;
              addStep(testInfo, "S1 加入免费巡警前置", "skipped", `data-precondition(state): ${why}`);
              for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
            } else {
              addStep(testInfo, "S1 加入免费巡警前置", "passed", `身份=${landed.state.identity}；套装=${landed.state.police?.shift?.preset}`);
            }
          }
        }
      }

      // S2 RN-1127-0264 付费套装再选需警徽（sergeant_1 → sergeant_2，各扣 1 枚 tier1）
      {
        const stNow = await readPoliceState(page);
        if (!joined?.ok || stNow.identity !== "police" || !stNow.police?.shift) {
          markSkipped(testInfo, ROW_SWITCH, "state", `依赖加入巡警未完成（joined=${joined?.ok === true} identity=${stNow?.identity ?? "未知"}）`);
        } else if (!tier1Granted) {
          markSkipped(testInfo, ROW_SWITCH, "state", `tier1 警徽未发放或基线已持有（baseline=${badgeBaseline[1]} granted=${tier1Granted}）`);
        } else if (badgeOwned(stNow, 1) < 2) {
          markSkipped(testInfo, ROW_SWITCH, "state", `tier1 警徽持有不足 2 枚（owned=${badgeOwned(stNow, 1)}）`);
        } else {
          const open1 = await openEquipPanelViaDesk(page, { deskId });
          const panel1 = open1.ok ? await readEquipPanel(page) : null;
          if (!panel1?.panelVisible) {
            markSkipped(testInfo, ROW_SWITCH, "state", `前台选择装备面板未打开（${open1.reason ?? "unknown"}）`);
          } else {
            const colS1 = panel1.columns.find((c) => c.preset === "sergeant_1") ?? null;
            const colS2 = panel1.columns.find((c) => c.preset === "sergeant_2") ?? null;
            const costInitialOk = Boolean(
              colS1 && colS1.state === "ready" && colS1.costKind === "badge" && String(colS1.costMain ?? "").trim() === "2" && String(colS1.costNeed ?? "").trim() === "/1"
              && colS2 && colS2.state === "ready" && colS2.costKind === "badge" && String(colS2.costMain ?? "").trim() === "2" && String(colS2.costNeed ?? "").trim() === "/1",
            );
            const owned1Before = badgeOwned(stNow, 1);
            const first = await selectPresetAndAwait(page, { preset: "sergeant_1", expectWarning: false, deskId, reuseOpenPanel: true });
            const st1 = first.after ?? (await readPoliceState(page));
            const exp1 = expectedLoadout("sergeant_1", st1?.police?.shift?.stage ?? 0);
            const eq1 = equipMatchesGear(st1?.equip, exp1?.gear);
            const kit1 = kitDiff(st1?.invCounts, exp1?.kit);
            const owned1Mid = badgeOwned(st1, 1);
            if (first.ok) {
              spentTier1 += Math.max(0, owned1Before - owned1Mid);
              await shot(page, testInfo, "01-paid-ser1.png", "已选 sergeant_1（扣 1 枚 tier1 警徽）");
            }
            let second = null;
            let st2 = st1;
            let exp2 = null;
            let eq2 = null;
            let kit2 = null;
            let owned1After = owned1Mid;
            let colS2Refresh = null;
            let costSecondOk = false;
            let warningSeen = false;
            let warningText = "";
            let settled = false;
            if (!first.ok) {
              markSkipped(testInfo, ROW_SWITCH, "state", `首次选择 sergeant_1 未生效（${first.reason ?? first.stage ?? "unknown"}；preset=${st1?.police?.shift?.preset ?? "无"}）`);
            } else {
              // 关闭并重新打开装备面板，确保持有数刷新为 1/1
              await closePanel(page, "policeEquip", { testInfo });
              const open2 = await openEquipPanelViaDesk(page, { deskId });
              const panel2 = open2.ok ? await readEquipPanel(page) : null;
              if (!panel2?.panelVisible) {
                markSkipped(testInfo, ROW_SWITCH, "state", `二次打开装备面板失败（${open2.reason ?? "unknown"}）`);
              } else {
                colS2Refresh = panel2.columns.find((c) => c.preset === "sergeant_2") ?? null;
                costSecondOk = Boolean(colS2Refresh && colS2Refresh.state === "ready" && colS2Refresh.costKind === "badge"
                  && String(colS2Refresh.costMain ?? "").trim() === String(owned1Mid) && String(colS2Refresh.costNeed ?? "").trim() === "/1");
                const pickClick2 = await clickEquipColumn(page, "sergeant_2");
                const picked2 = await waitEquipPanel(page, (p) => Boolean(p.columns.find((c) => c.preset === "sergeant_2")?.picked), { timeoutMs: 3_500 });
                const confirm2 = await confirmEquipChoice(page, { expectWarning: true });
                warningSeen = confirm2.warningSeen === true;
                warningText = confirm2.warningText ?? "";
                if (warningSeen) await shot(page, testInfo, "02-paid-warning.png", "付费→付费切换警告（当前装备和警徽将会丢失）");
                let landed2 = { ok: false, state: st1 };
                if (confirm2.ok || warningSeen) {
                  landed2 = await waitPoliceState(page, (s) => s.police?.shift?.preset === "sergeant_2", { timeoutMs: 12_000, pollMs: 200, label: "b04-0264-ser2" });
                }
                st2 = landed2.state ?? (await readPoliceState(page));
                exp2 = expectedLoadout("sergeant_2", st2?.police?.shift?.stage ?? 0);
                eq2 = equipMatchesGear(st2?.equip, exp2?.gear);
                kit2 = kitDiff(st2?.invCounts, exp2?.kit);
                owned1After = badgeOwned(st2, 1);
                settled = landed2.ok;
                if (settled) spentTier1 += Math.max(0, owned1Mid - owned1After);
                second = { pickClick2, picked: picked2.ok, confirm2, landed: landed2.ok, state: st2, exp: exp2, eq: eq2, kit: kit2, col: colS2Refresh, costSecondOk };
                row264 = {
                  initial: { panel: panel1, colS1, colS2, costInitialOk, owned1Before },
                  first, st1, exp1, eq1, kit1, owned1Mid, second, st2, exp2, eq2, kit2, owned1After, warningSeen, warningText,
                };
                if (!settled) {
                  summary.rows[ROW_SWITCH] = {
                    status: "executed", preset: st2?.police?.shift?.preset ?? null, expectedPreset: "sergeant_2",
                    costInitialOk, costSecondOk, warningSeen, warningText,
                    equipOk: eq2?.ok === true, kitOk: kit2?.ok === true,
                    owned1: { before: owned1Before, mid: owned1Mid, after: owned1After },
                    failure: confirm2.stage ?? "not-landed",
                  };
                  addStep(testInfo, `${ROW_SWITCH} 付费套装再选扣徽`, "failed",
                    `初始费用 sergeant_1=${colS1?.costMain}/${colS1?.costNeed} sergeant_2=${colS2?.costMain}/${colS2?.costNeed}；首次 sergeant_1 成功=${first.ok}（tier1 ${owned1Before}→${owned1Mid}）；二次 sergeant_2 警告=${warningSeen}（${warningText || "无"}）落地=${settled}（preset=${st2?.police?.shift?.preset ?? "无"}）原因=${confirm2.stage ?? "not-landed"}`);
                } else {
                  summary.rows[ROW_SWITCH] = {
                    status: "executed",
                    costInitialOk, costSecondOk, warningSeen, warningText,
                    first: { preset: st1.police?.shift?.preset, equipOk: eq1.ok, kitOk: kit1.ok, owned1Before, owned1Mid },
                    second: { preset: st2.police?.shift?.preset, equipOk: eq2.ok, kitOk: kit2.ok, owned1Mid, owned1After },
                    gear: gearIds(st2.equip), kit: st2.invCounts,
                  };
                  addStep(testInfo, `${ROW_SWITCH} 付费套装再选扣徽`,
                    costInitialOk && costSecondOk && first.ok && eq1.ok && kit1.ok && warningSeen && eq2.ok && kit2.ok && owned1After === owned1Before - 2 ? "passed" : "failed",
                    `初始两付费列费用=${colS1?.costMain}/${colS1?.costNeed}、${colS2?.costMain}/${colS2?.costNeed}；sergeant_1 落地=${first.ok}（装备=${eq1.ok} 补给=${kit1.ok} tier1 ${owned1Before}→${owned1Mid}）； sergeant_2 刷新费用=${colS2Refresh?.costMain}/${colS2Refresh?.costNeed}；付费警告=${warningSeen ? `出现（${warningText}）` : "未出现"}；sergeant_2 落地=${settled}（装备=${eq2.ok} 补给=${kit2.ok} tier1 ${owned1Mid}→${owned1After}）`);
                }
              }
            }
          }
        }
      }

      // S3 RN-1127-0263 无警徽时付费档不可选
      {
        const stNow = await readPoliceState(page);
        if (!joined?.ok || stNow.identity !== "police" || !stNow.police?.shift) {
          markSkipped(testInfo, ROW_BLOCK, "state", `依赖加入巡警未完成（identity=${stNow?.identity ?? "未知"}）`);
        } else {
          // 确保面板打开（关闭重开以反映最新持有数）
          await closePanel(page, "policeEquip", { testInfo });
          let open3 = await openEquipPanelViaDesk(page, { deskId });
          let panel3 = await readEquipPanel(page);
          for (let attempt = 0; attempt < 2 && !panel3.panelVisible; attempt += 1) {
            const prep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-block-retry` }).catch(() => ({ ok: false, reason: "prep-failed" }));
            if (prep.ok) deskId = prep.desk?.id ?? deskId;
            await page.waitForTimeout(300);
            open3 = await openEquipPanelViaDesk(page, { deskId });
            panel3 = await readEquipPanel(page);
          }
          if (!panel3.panelVisible) {
            markSkipped(testInfo, ROW_BLOCK, "state", `前台选择装备面板未打开（${open3.reason ?? "unknown"}）`);
          } else {
            const stForPick = await readPoliceState(page);
            const targetPreset = pickUnaffordablePaidPreset(panel3, stForPick);
            if (!targetPreset) {
              markSkipped(testInfo, ROW_BLOCK, "state", `当前所有付费档均持有警徽，无法构造“无警徽”付费档（tier=${JSON.stringify({ 1: badgeOwned(stForPick, 1), 2: badgeOwned(stForPick, 2), 3: badgeOwned(stForPick, 3) })}）`);
            } else {
              const colPick = panel3.columns.find((c) => c.preset === targetPreset) ?? null;
              await shot(page, testInfo, "03-paid-blocked.png", `无警徽付费档不可选（${targetPreset}：blocked + 原因可见 + 费用 0/1）`);
              const verify = await verifyBlockedPaidPreset(page, { preset: targetPreset, deskId });
              row263 = { targetPreset, presetTier: presetTierOf(targetPreset), colBefore: colPick, verify };
              summary.rows[ROW_BLOCK] = {
                status: "executed", preset: targetPreset, tier: presetTierOf(targetPreset),
                blockedOk: verify.blockedOk, costOk: verify.costOk, clickOk: verify.click?.ok === true,
                stateUnchanged: verify.stateUnchanged, panelUnchanged: verify.panelUnchanged,
                reasonText: verify.column?.reason ?? "", costMain: verify.column?.costMain ?? null, costNeed: verify.column?.costNeed ?? null,
              };
              addStep(testInfo, `${ROW_BLOCK} 无警徽付费档不可选`, verify.ok ? "passed" : "failed",
                `目标付费档=${targetPreset}（tier${presetTierOf(targetPreset)} 持有 0）；列状态=${verify.column?.state ?? "无"}；按钮禁用=${verify.column?.selectDisabled ? "是" : "否"}；原因可见=${verify.column?.reasonVisible ? "是" : "否"}（${verify.column?.reason || "无"}）；费用=${verify.column?.costMain}/${verify.column?.costNeed}；点击无效=${verify.stateUnchanged ? "是" : "否"}；原因=${verify.reason ?? "无"}`);
              await closePanel(page, "policeEquip", { testInfo });
            }
          }
        }
      }

      // S4 RN-1127-0266 结束执勤先取消再确认流程
      {
        const stNow = await readPoliceState(page);
        if (!joined?.ok || stNow.identity !== "police" || !stNow.police?.shift) {
          markSkipped(testInfo, ROW_END, "state", `依赖执勤态未满足（identity=${stNow?.identity ?? "未知"}）`);
        } else if (stNow.guide?.skipEndDuty === true) {
          markSkipped(testInfo, ROW_END, "state", "账号已勾选「不再显示」结束执勤确认（hints.skipEndDuty=true），确认框不会弹出且无授权重置接口");
        } else {
          await closePanel(page, "policeEquip", { testInfo });
          // 确保回前台（若 0264 曾以 TP 改变位置? 本 WI 未 TP；仍调用一次前台准备以防面板/站位偏移）
          const prepEnd = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-end` }).catch(() => ({ ok: false, reason: "prep-failed" }));
          if (prepEnd.ok) deskId = prepEnd.desk?.id ?? deskId;
          const beforeEnd = await readPoliceState(page);
          const open1 = await openEndDutyViaDesk(page, { deskId });
          const dialog1 = await readDutyDialogFor217(page);
          if (!open1.ok || open1.via !== "dialog" || !dialog1.panelVisible) {
            markSkipped(testInfo, ROW_END, "state", `选择结束执勤后确认框未出现（via=${open1.via ?? open1.reason ?? "无"} panel=${dialog1.panelVisible}）`);
          } else {
            await shot(page, testInfo, "04-end-dialog.png", "结束执勤确认框（统计/装备丢失警告/取消与确认）");
            const cancelClick = await clickDutyCancelFor217(page);
            const closed1 = await waitPanel(page, "policeDuty", { visible: false, timeoutMs: 4_000 });
            const afterCancel = await readPoliceState(page);
            const stillOnDuty = Boolean(afterCancel.ok && afterCancel.identity === "police" && afterCancel.police?.shift?.preset === beforeEnd.police?.shift?.preset);
            const equipUnchanged = JSON.stringify(afterCancel.equip) === JSON.stringify(beforeEnd.equip)
              && JSON.stringify(afterCancel.invCounts) === JSON.stringify(beforeEnd.invCounts);
            await shot(page, testInfo, "05-after-cancel.png", "结束执勤确认框点取消后（仍执勤，装备/背包未变）");
            const open2 = await openEndDutyViaDesk(page, { deskId });
            const dialog2 = await readDutyDialogFor217(page);
            let confirmClick = null;
            let off = { ok: false, state: afterCancel };
            if (open2.ok && open2.via === "dialog" && dialog2.panelVisible) {
              const confirmDisabled = dialog2.confirm?.disabled === true;
              if (!confirmDisabled) confirmClick = await clickDutyButton(page, "confirm");
              off = await waitOffDuty(page, { timeoutMs: 15_000 });
            }
            const finalState = off.state ?? (await readPoliceState(page));
            const panelClosed = await waitPanel(page, "policeDuty", { visible: false, timeoutMs: 3_000 }).then((r) => r.ok).catch(() => false);
            // 私人恢复比对：扣除本次产品扣掉的 GM tier1 警徽后与加入前基线一致
            const adjusted = JSON.parse(JSON.stringify(privateBaseline ?? {}));
            if (adjusted.invCounts) {
              const baseBadge1 = Number(adjusted.invCounts[BADGE_ITEMS[1]] ?? 0) || 0;
              const remain = baseBadge1 - spentTier1;
              if (remain > 0) adjusted.invCounts[BADGE_ITEMS[1]] = remain;
              else delete adjusted.invCounts[BADGE_ITEMS[1]];
            }
            const restoreCmp = comparePrivateBaseline(adjusted, finalState);
            row266 = {
              beforeEnd, dialog1, cancelClick, closed1, afterCancel, stillOnDuty, equipUnchanged,
              open2, dialog2: open2.via === "dialog" ? dialog2 : null, confirmClick, off, finalState, panelClosed,
              adjustedBaseline: adjusted, restoreCmp, spentTier1,
            };
            const landedOff = Boolean(off.ok && finalState?.identity === "civilian" && finalState?.police?.shift === null);
            if (!open2.ok || open2.via !== "dialog" || !dialog2.panelVisible) {
              markSkipped(testInfo, ROW_END, "state", `取消后再次选择结束执勤未弹出确认框（via=${open2.via ?? open2.reason ?? "无"}）`);
            } else {
              await shot(page, testInfo, "06-after-confirm.png", "确认结束执勤后（下班，私人装备恢复、配发收回）");
              summary.rows[ROW_END] = {
                status: "executed",
                dialogVisible: dialog1.panelVisible, dialogStats: dialog1.stats, dialogCopy: dialog1.copy,
                cancelOk: cancelClick.ok, closedAfterCancel: closed1.ok, stillOnDuty, equipUnchanged,
                confirmOk: confirmClick?.ok === true, landedOff,
                identity: finalState?.identity ?? null, shift: finalState?.police?.shift ?? null,
                restoreOk: restoreCmp.equipEqual && restoreCmp.invEqual && restoreCmp.maskAfter === null,
                restoreIssues: restoreCmp.equipDiffs, invDiffs: restoreCmp.invDiffs, maskAfter: restoreCmp.maskAfter,
                spentTier1,
              };
              addStep(testInfo, `${ROW_END} 结束执勤取消再确认`, dialog1.panelVisible && stillOnDuty && equipUnchanged && landedOff && restoreCmp.equipEqual && restoreCmp.invEqual && restoreCmp.maskAfter === null ? "passed" : "failed",
                `确认框可见=${dialog1.panelVisible} 统计=${JSON.stringify(dialog1.stats)} 警告文本=${dialog1.copy || dialog1.panelText.slice(0, 80)}；取消后仍执勤=${stillOnDuty ? "是" : "否"} 装备未变=${equipUnchanged ? "是" : "否"}；再次确认后身份=${finalState?.identity ?? "无"} 执勤=${finalState?.police?.shift ? "仍在" : "已结束"}；装备恢复=${restoreCmp.equipEqual ? "是" : "否"} 背包恢复=${restoreCmp.invEqual ? "是" : "否"} 配发残留=${JSON.stringify(restoreCmp.issuedIssues)}`);
            }
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: `${CASE_ID}-cleanup` });
        const badgeClean = await cleanupGmItemsToBaseline(page, invBaseline, ["badge_sergeant", "badge_lieutenant"]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { duty: cleanup, badgeClean, spentTier1 };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" && badgeClean.ok ? "passed" : "failed",
          `下班=${cleanup.endShift?.via ?? "无需"}；身份=${cleanup.identity?.identity ?? "未知"}；警徽回收=${badgeClean.ok ? "完成" : "异常（见 result）"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（不被其它行 skip 掩盖）
    if (summary.rows[ROW_SWITCH]?.status === "executed") {
      expect(Boolean(row264?.initial?.costInitialOk), `初始两档付费列应显示所需警徽数量 2/1 且 ready（sergeant_1=${JSON.stringify(row264?.initial?.colS1 ?? null)} sergeant_2=${JSON.stringify(row264?.initial?.colS2 ?? null)}）`).toBe(true); // A1
      expect(Boolean(row264?.first?.ok && row264.st1?.police?.shift?.preset === "sergeant_1" && row264.eq1?.ok && row264.kit1?.ok && row264.owned1Mid === row264.initial?.owned1Before - 1), `san_1 切换后应落地 sergeant_1、装备/补给精确且扣 1 枚 tier1 警徽（preset=${row264?.st1?.police?.shift?.preset} equip=${JSON.stringify(row264?.eq1?.diffs ?? null)} kit=${JSON.stringify(row264?.kit1?.diffs ?? null)} tier1=${row264?.initial?.owned1Before}→${row264?.owned1Mid}）`).toBe(true); // A2
      expect(Boolean(row264?.second?.costSecondOk && row264?.warningSeen === true && String(row264?.warningText ?? "").trim().length > 0 && row264?.second?.landed === true && row264.st2?.police?.shift?.preset === "sergeant_2" && row264.eq2?.ok && row264.kit2?.ok && row264.owned1After === row264.owned1Mid - 1), `sergeant_2 付费切换应刷新为 1/1、出现警告并二次确认生效、扣 1 枚 tier1 且装备/补给精确（cost=${row264?.second?.col?.costMain ?? "无"}/${row264?.second?.col?.costNeed ?? "无"} warn=${row264?.warningSeen}/${row264?.warningText ?? ""} preset=${row264?.st2?.police?.shift?.preset} equip=${JSON.stringify(row264?.eq2?.diffs ?? null)} kit=${JSON.stringify(row264?.kit2?.diffs ?? null)} tier1=${row264?.owned1Mid}→${row264?.owned1After}）`).toBe(true); // A3
    }
    if (summary.rows[ROW_BLOCK]?.status === "executed") {
      expect(Boolean(row263?.verify?.ok), `无警徽付费档应不可选并拒绝点击且状态不变（preset=${row263?.targetPreset} blocked=${row263?.verify?.blockedOk} cost=${row263?.verify?.costOk} click=${row263?.verify?.click?.ok} unchanged=${row263?.verify?.stateUnchanged}/${row263?.verify?.panelUnchanged} reason=${row263?.verify?.reason ?? ""}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_END]?.status === "executed") {
      expect(Boolean(row266?.dialog1?.panelVisible && row266?.dialog1?.cancel?.visible && row266?.dialog1?.confirm?.visible && row266?.dialog1?.hasWarningCopy !== false), `结束执勤确认框应可见含取消/确认按钮与装备丢失警告（dialog=${JSON.stringify(row266?.dialog1 ?? null)}）`).toBe(true); // A5
      expect(Boolean(row266?.cancelClick?.ok && row266?.closed1?.ok && row266?.stillOnDuty && row266?.equipUnchanged), `点击取消后确认框应关闭且仍执勤、装备/背包不变（cancel=${row266?.cancelClick?.ok} closed=${row266?.closed1?.ok} stillOnDuty=${row266?.stillOnDuty} equipUnchanged=${row266?.equipUnchanged}）`).toBe(true); // A6
      expect(Boolean(row266?.confirmClick?.ok && row266?.off?.ok && row266?.finalState?.identity === "civilian" && row266?.finalState?.police?.shift === null && row266?.restoreCmp?.equipEqual && row266?.restoreCmp?.invEqual && row266?.restoreCmp?.maskAfter === null), `再次确认后应结束执勤并恢复私人装备/背包、配发收回（confirm=${row266?.confirmClick?.ok} off=${row266?.off?.ok} identity=${row266?.finalState?.identity} shift=${Boolean(row266?.finalState?.police?.shift)} equipDiffs=${JSON.stringify(row266?.restoreCmp?.equipDiffs ?? null)} invDiffs=${JSON.stringify(row266?.restoreCmp?.invDiffs ?? null)} mask=${row266?.restoreCmp?.maskAfter ?? null}）`).toBe(true); // A7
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

// 当前产品 policeDuty 弹窗的取消入口是 hotkeys 内的 ESC 取消 key-hint 按钮（cancelBtn 未挂进 actionsRow）。
// 保留 [data-role="cancel"] 旧构建兜底，硬断言仍校验取消/确认可见 + 真实点击后面板关闭且仍执勤。
const CANCEL_HINT_SELECTOR = '#ui .panel[data-panel="policeDuty"] .rn-pc-pduty-hotkeys button.rn-pc-key-hint';
const readDutyDialogFor217 = async (page) => {
  const dialog = await readDutyDialog(page);
  if (dialog.cancel?.visible) return dialog;
  const cancel = await page.evaluate((selector) => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden" && el.hidden !== true;
    };
    const hint = [...document.querySelectorAll(selector)].find((el) => String(el.querySelector("kbd.rn-pc-key-cap")?.textContent ?? "").trim() === "ESC");
    return hint
      ? { present: true, visible: vis(hint), disabled: hint.disabled === true, text: String(hint.innerText || hint.textContent || "").replace(/\s+/g, " ").trim() }
      : { present: false, visible: false, disabled: null, text: "" };
  }, CANCEL_HINT_SELECTOR).catch(() => null);
  return cancel?.visible ? { ...dialog, cancel, cancelVia: "esc-key-hint" } : dialog;
};
const clickDutyCancelFor217 = async (page, { timeoutMs = 3_000 } = {}) => {
  const hint = page.locator(CANCEL_HINT_SELECTOR).filter({ hasText: /ESC\s*取消/ }).first();
  try {
    await hint.waitFor({ state: "visible", timeout: timeoutMs });
    await hint.click({ timeout: timeoutMs });
    return { ok: true, role: "cancel", via: "esc-key-hint-click" };
  } catch (err) {
    const legacy = await clickDutyButton(page, "cancel", { timeoutMs });
    return legacy.ok ? { ...legacy, via: "legacy-cancel-button" } : { ok: false, role: "cancel", reason: String(err?.message ?? err).slice(0, 160) };
  }
};
