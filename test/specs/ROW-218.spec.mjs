/**
 * ROW-218 RN-1127-0267~0269｜下班后私人背包恢复与配发收回 / 本班有收入时以普通游客领薪 / 执勤中领薪被拒
 * 一句话目的：在迈阿密海滨特区（roam）警局前台用产品真实流程验证：① 执勤中在前台尝试领薪：salary 选项被 blocked（仅普通游客可用），
 * 产品命令被拒、奖励箱不打开、现金/存款/待领薪资不变；② 在执勤中真实击杀 1 个 GM 刷出的 camper（criminal）取得本班合法收入，
 * 结束执勤结算进罚没箱（salaryValue>0）；③ 下班后按 Tab 打开个人背包：界面打开且私人装备/背包恢复到加入前基线（GM 私人标记保留），
 * 配发武器/补给全部收回；④ 以普通游客在前台「领取薪酬」：选项可用，奖励箱标题/金额正确，全部拿走 → 待领归零、现金+存款增量=本班待领、
 * 出现「已领取执勤奖励」提示。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 领薪/薪资箱：core/systems/police/index.ts:420-520 collectChest/claimSalary（仅 civilian+atDesk+salaryValue>0；bankOpen 入存款否则现金；
 *   toast 已领取执勤奖励；registerBox("policeSalary") cash=chest / inv=待领警徽）；police/salary.ts:4-28 settlePoliceSalary（结束执勤把 earnings 折进 chest）；
 *   :2525-2584 deskOptions（onDuty salary blocked=CIVILIAN_ONLY_TEXT「仅普通游客可用」；civilian blocked 取决于 copSalaryWaiting）；done salary→openBox loot；
 * - 下班恢复：police/index.ts:312-350 restore（g.p.equip=ownEquip、mask=null、g.p.inv=ownInv、retireBasicMasks、setIdentity civilian）；
 * - 背包界面：render/input.ts:984-988 Tab→toggleInventory；core/systems/playerBagAccess.ts:36-56（仅警察 bagOpenBlock；civilian 可开）；
 *   ui/panels/inventory.ts:682-700（civilian 渲染 bag-window-view + 装备格）；
 * - 合法收入：police/index.ts:2988-3026 copKilled→recordPoliceKill→pay(g,"kill",killReward)（data/police.ts kill=1500+gear*5%）→ shift.earnings；
 *   结束执勤 restore 经 settlePoliceSalary 折入 chest；tools.botSpawn camper（criminal 阵营、AgentTree）；alignShotLane + ctl.draw/ctl.shoot 产品命令链真实开火；
 * - 联机：net/client.ts:1409-1455 you 私有包刷新 g.s.player/g.s.sys.police；g.mirrorBox 为打开容器权威视图；player.takeAll 走服务端命令链；
 *   core/game.ts:473-479 联机 act 返回 null（ack 为空），net/host.ts:3949-3960 把拒绝原因以 warn toast 下发，net/client.ts:1296-1301 渲染。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → preparePoliceDeskMenu；初始薪资箱非空先产品领薪清零（setup）；
 * - GM 仅 setup/清理：发私人标记 painkiller×2（用于验证私人背包恢复）、刷 camper + withGodGuard 锁血 + 冻结 + 清刷敌、按基线差回收物品；
 *   不直接写 shift.earnings/chest/cash；本用例不校验玩家 HP/护甲/受击/倒地/死亡，S0 起即 beginGodGuard（why=ROW-218）全程保护，
 *   finally 在清刷敌/结束执勤恢复身份后 restoreGodGuard 按基线恢复（S2 沿用该守卫，不另开/恢复）；
 * - 等待全部产品状态驱动：面板/世界菜单/列状态、shift.earnings>0、identity/shift、police.chest/salaryValue、cash+deposit、toast、mirrorBox；
 * - 硬断言只读产品权威状态与 DOM 语义锚点；toast/选项原因原文只记 summary；证据成对 >1KB，result.json 增量中文 steps/shots；
 * - 行级独立：RN-0269（执勤中）/RN-0267（下班恢复）/RN-0268（领薪）分别记录 executed/skipped；末尾 skippedRows 非空统一 skip。
 *
 * 业务流（单 test，一次前置）：
 *   S0 场景/前台/基线
 *      前置：initTestEnv(roam)→closeIntro→ensureInput→preparePoliceDeskMenu；salaryValue>0 先前台领薪清零（setup）
 *      动作：读初始状态；GM 发私人标记 painkiller×2（记录 phase/重进；重进则重新归一输入/前台）；记录 privateBaseline（加入执勤前）
 *            → 真实 Tab 打开私人背包核对基线并截 00-private-baseline.png → 关闭面板
 *   S1 RN-1127-0269 执勤中领薪被拒 + 加入巡警
 *      前置：civilian、salaryValue=0、前台就绪
 *      动作：前台 duty → policeEquip → 确认 patrol → 等 identity=police/shift.preset=patrol → 回前台准备世界菜单
 *            → 读前台菜单 salary 选项（blocked 非空，记录原文）→ 截 01-duty-salary-blocked.png → 尝试产品选择 salary → 等 0.65s
 *            → 回读现金/存款/薪资未变、无 policeSalary loot 面板、仍执勤；按 net/host.ts:3949-3960 以 warn toast「仅普通游客可用」作为联机拒绝凭据
 *      断言：A1 执勤中 salary blocked 且被拒、状态/金额不变
 *   S2 合法收入生成（setup 服务 0268）
 *      前置：执勤中；开阔点归一；S0 beginGodGuard 保护（非 HP 校验）
 *      动作：gmSpawnBots("camper",1) → 取新目标 id → gmAiControl freeze → alignShotLane → 未持主手时产品 ctl.draw{slot:0,to:0} →
 *            ctl.shoot 命令链按目标实时站位最多 16 次直到目标死亡/earnings>0 → 轮询 shift.earnings>0 → gmClearBots → 截 02-earnings.png
 *      结果：记录 earnings/kills/命中尝试；失败则 0268 记 state skip（仍继续结束执勤验证 0267）
 *   S3 回前台结束执勤（setup）
 *      前置：执勤中；preparePoliceDeskMenu 回到前台
 *      动作：前台 duty（结束执勤）→ 若 policeDuty 确认框出现点 confirm（skipEndDuty 直发则记录 via=direct）→ 等 identity=civilian/shift=null
 *            → 读 chest/salaryValue/cash/deposit → 截 03-off-duty.png
 *      结果：记录本班收入与结算；若 salaryValue<=0 则 0268 记 state skip
 *   S4 RN-1127-0267 下班后私人背包恢复与配发收回
 *      动作：下班态真实按 Tab → 等 inventory 面板与 bag-window-view 可见 → 截 04-offduty-bag.png → 读 DOM/运行时 equip/inv →
 *            与 privateBaseline 比较（5 装备槽 id、过滤已退役 mask_basic 的背包计数、mask=null；配发物品不残留）→ 关闭背包
 *      断言：A2 下班后背包界面可见、装备/背包恢复基线、配发收回
 *   S5 RN-1127-0268 本班有收入时以普通游客领薪
 *      前置：civilian、salaryValue>0、前台就绪；salary 选项未 blocked
 *      动作：读前台菜单（salary 可用）→ 截 05-salary-option.png → 选择 salary → 等 loot 面板 + mirrorBox.key 以 policeSalary: 开头 →
 *            读奖励箱（现金=chest、take-all 按钮「全部拿走」可用）→ 截 06-salary-box.png → 真实点击 take-all →
 *            轮询 salaryValue=0、cash+deposit 增量=领取前 chest、出现领取提示 → 截 07-salary-claimed.png → 关闭 loot 面板
 *      断言：A3 选项/奖励箱就绪；A4 领取成功（归零+金额增量+提示）
 *   Z 收尾（finally 必跑）：关闭面板；若仍执勤 → 产品结束执勤回退；清理 GM 物品回基线；若残留薪资箱且 civilian → 产品领薪清零；
 *          attach steps/result；证据完整性；skippedRows 非空 → skip；末尾 expect(skippedRows)=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败/不在 roam 城市
 *   - input：ensureInput 失败；preparePoliceDeskMenu 未就绪；Tab 打开背包失败；点击/选择/确认/取消/全部拿走按钮失败
 *   - state：初始薪资箱无法清零；GM 发私人标记失败；加入巡警未落库；合法收入未生成（击杀失败/earnings=0）；结束执勤后薪资箱为空；前置条件不满足（非执勤/非平民）
 *
 * 资源预算：GM 发 painkiller×2（cleanup 按基线差回收）；GM 刷 1 个 camper（cleanup gmClearBots；死亡临时掉落包 ephemeral 由场景 TTL 清理）；
 *   withGodGuard 按基线恢复；产生本班合法收入并由 0268 领取进现金/存款（持久资金增加，测试记录并保留，不伪造）；其余无消耗；
 *   结束执勤归还私人装备与背包；预计耗时 120–200s（timeout 420s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-private-baseline.png、01-duty-salary-blocked.png、02-earnings.png、03-off-duty.png、
 *   04-offduty-bag.png、05-salary-option.png、06-salary-box.png、07-salary-claimed.png
 *
 * 断言顺序：已执行行硬断言（A1–A4）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A5）→ 截图清单（A6）→ 多行守卫 skippedRows=[]。
 * 预期耗时：120–200 秒（init/前台 20–40s；发标记 5–20s；入职/击杀/结束执勤 30–80s；背包恢复/领薪 8–20s；截图 6s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readPoliceState, waitPoliceState, readDeskMenu, readEquipPanel, clickEquipColumn,
  clickEquipConfirm, waitEquipPanel, waitPanel, joinPoliceViaDesk, openEndDutyViaDesk, clickDutyButton,
  waitOffDuty, clearSalaryChestViaDesk, privateBaselineOf, giveGmItemsClaimed,
  cleanupPoliceDuty, cleanupGmItemsToBaseline, openBagByTab, closePanel, waitNewToast,
} from "../flows/b04-dev-b04-01.mjs";
import {
  prepareOpenCitySpot, verifyOffDutyBagRestored, claimSalaryAsCivilian, attemptSalaryWhileOnDuty,
} from "../flows/b04-dev-b04-03.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { preparePoliceDeskMenu } from "../flows/b02-dev-b02-11.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readCombatState } from "../flows/combat.mjs";
import { gmSpawnBots, gmClearBots } from "../flows/gm.mjs";
import { gmAiControl } from "../flows/gm-extra.mjs";
import { readG1Targets } from "../flows/g1-dev-g1-02.mjs";
import { alignShotLane } from "../flows/g1-dev-g1-03.mjs";

const CASE_ID = "ROW-218";
const SCENE_ID = "roam";
const ROW_RESTORE = "RN-1127-0267";
const ROW_SALARY = "RN-1127-0268";
const ROW_DUTY_BLOCK = "RN-1127-0269";
const CASE_IDS = [ROW_RESTORE, ROW_SALARY, ROW_DUTY_BLOCK];
const SHOT_NAMES = [
  "00-private-baseline.png", "01-duty-salary-blocked.png", "02-earnings.png", "03-off-duty.png",
  "04-offduty-bag.png", "05-salary-option.png", "06-salary-box.png", "07-salary-claimed.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-03", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null },
  gm: [], limitations: [],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0267~0269｜下班后私人背包恢复与配发收回 / 本班有收入时以普通游客领薪 / 执勤中领薪被拒",
      module: "战斗与警务", wi: "DEV-B04-03",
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

test.describe("ROW-218｜下班恢复、领薪与执勤领薪拒绝", () => {
  test("RN-1127-0267~0269｜下班后私人背包恢复与配发收回 / 本班有收入时以普通游客领薪 / 执勤中领薪被拒", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let deskId = null;
    let deskPrep = null;
    let state0 = null;
    let invBaseline = {};
    let privateBaseline = null;
    let markerGive = null;
    let row269 = null;
    let row267 = null;
    let row268 = null;
    let joined = false;
    let earn = null;
    let offState = null;
    let godGuard = null;
    const CLEANUP_IDS = [
      "painkiller", "police_radio", "pistol_ammo_1", "mp_ammo_1", "shotgun_ammo_1", "rifle_ammo_1",
      "medkit", "plate_common", "plate_epic", "syringe_common", "syringe_epic", "grenade_flash",
      "badge_sergeant", "badge_lieutenant", "badge_captain",
    ];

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
      summary.observed.initial = {
        deskId, identity: state0.identity, salaryValue: state0.police?.salaryValue ?? null, chest: state0.police?.chest ?? null,
        cash: state0.cash, deposit: state0.deposit, bankOpen: state0.bankOpen, equip: gearIds(state0.equip), invCounts: state0.invCounts,
        skipEndDuty: state0.guide?.skipEndDuty === true,
      };
      addStep(testInfo, "S0 场景与前台就绪", "passed",
        `场景=${state0.locId}/${state0.locKind}；身份=${state0.identity}；前台=${deskPrep.desk.label ?? deskId}；执勤奖励=${state0.police?.salaryValue ?? 0}；现金=${state0.cash} 存款=${state0.deposit}（bankOpen=${state0.bankOpen ? "是" : "否"}）`);

      // 非 HP 校验（本用例不校验受击/倒地/死亡）：在入职装备与刷敌（camper 真实击杀）前统一锁血守卫，finally 按基线恢复
      godGuard = await beginGodGuard(page, { why: CASE_ID });
      summary.observed.godGuard = { begin: godGuard };
      addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard.ok ? "passed" : "failed",
        `why=${CASE_ID}；基线=${godGuard.before}；动作=${godGuard.action ?? godGuard.reason ?? "无"}；结果=${godGuard.ok ? "已开启/保持" : `失败(${godGuard.reason ?? "unknown"})`}`);
      if (!godGuard.ok) {
        const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}），避免无保护刷敌/红名运行`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
        throw new Error(`data-precondition: ${why}`);
      }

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
      }
      invBaseline = { ...(state0.invCounts ?? {}) };

      // S0 私人标记（GM setup）：painkiller×2，用于验证下班私人背包恢复
      markerGive = await giveGmItemsClaimed(page, [{ id: "painkiller", count: 2 }]);
      const mg = markerGive.results?.[0] ?? null;
      summary.gm.push({ action: "gmGiveItemWithClaim(painkiller×2)", ok: markerGive.ok, reentered: markerGive.reentered, result: mg });
      addStep(testInfo, "S0 发放私人标记物品（setup）", markerGive.ok ? "passed" : "failed",
        `painkiller：${mg?.ok ? `已入包（${mg.before}→${mg.after}）` : `失败（${mg?.reason ?? mg?.phase ?? "未知"}）`}；重进=${markerGive.reentered ? "是" : "否"}`);
      if (markerGive.reentered) {
        await closeIntro(page).catch(() => undefined);
        await ensureInput(page, { timeoutMs: 8_000 }).catch(() => ({ ok: false }));
        deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-after-marker` }).catch(() => ({ ok: false, reason: "reprepare-failed" }));
        if (!deskPrep.ok) {
          const why = `GM 签收重进后前台未恢复（${deskPrep.reason ?? "unknown"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "input", why);
          throw new Error(`data-precondition: ${why}`);
        }
        deskId = deskPrep.desk.id;
      }
      const stBase = await readPoliceState(page);
      invBaseline = { ...(invBaseline ?? {}), ...(state0.invCounts ?? {}) };
      // 记录发放前基线（若重进后 state0 未包含旧背包，以当前减去本次 GM 差额更稳妥；此处 both 同账号私有包）
      const preGiveCounts = { ...(stBase.invCounts ?? {}) };
      if (mg?.ok) {
        const cur = Number(preGiveCounts.painkiller ?? 0) || 0;
        preGiveCounts.painkiller = Math.max(0, cur - 2);
      }
      invBaseline = preGiveCounts;
      privateBaseline = privateBaselineOf(stBase);
      summary.observed.baseline = { privateBaseline, markerGive: mg, reentered: markerGive.reentered === true };

      // 00-private-baseline：Tab 打开私人背包基线
      const bagBaseOpen = await openBagByTab(page, { testInfo, reason: `${CASE_ID}-baseline-bag` });
      if (bagBaseOpen.ok) {
        await shot(page, testInfo, "00-private-baseline.png", "加入执勤前私人背包基线（Tab）");
        await closePanel(page, "inventory", { testInfo });
        deskPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-rebefore` }).catch(() => deskPrep);
        if (deskPrep?.ok) deskId = deskPrep.desk?.id ?? deskId;
      } else {
        addStep(testInfo, "S0 私人背包基线截图", "passed", `Tab 背包未打开（${bagBaseOpen.reason ?? "未知"}），基线以运行时装备/背包快照记录`);
      }

      // S1 加入巡警 + RN-1127-0269 执勤中领薪被拒
      const stBeforeJoin = await readPoliceState(page);
      if (stBeforeJoin.identity !== "civilian" || stBeforeJoin.police?.shift) {
        const why = `加入巡警前身份非普通游客（identity=${stBeforeJoin.identity} shift=${Boolean(stBeforeJoin.police?.shift)}）`;
        markSkipped(testInfo, ROW_DUTY_BLOCK, "state", why);
        markSkipped(testInfo, ROW_RESTORE, "state", why);
        markSkipped(testInfo, ROW_SALARY, "state", why);
      } else {
        const join = await joinPoliceViaDesk(page, { deskId, preset: "patrol" });
        joined = join.ok === true;
        addStep(testInfo, "S1 前台加入免费巡警", join.ok ? "passed" : "skipped",
          join.ok ? `身份=${join.state?.identity}；套装=${join.state?.police?.shift?.preset}` : `data-precondition(state): ${join.reason ?? "join-failed"}`);
        if (!join.ok) {
          markSkipped(testInfo, ROW_DUTY_BLOCK, "state", `前台加入巡警未落库（${join.reason ?? "unknown"}）`);
          markSkipped(testInfo, ROW_RESTORE, "state", `前台加入巡警未落库（${join.reason ?? "unknown"}）`);
          markSkipped(testInfo, ROW_SALARY, "state", `前台加入巡警未落库（${join.reason ?? "unknown"}）`);
        } else {
          const prepDuty = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-duty-desk` }).catch(() => ({ ok: false, reason: "prep-failed" }));
          if (prepDuty.ok) deskId = prepDuty.desk?.id ?? deskId;
          await shot(page, testInfo, "01-duty-salary-blocked.png", "执勤中前台世界菜单（领取薪酬被禁用）");
          const dutyAttempt = await dutySalaryRejected(page, { deskId, testInfo });
          row269 = { prepDuty: { ok: prepDuty.ok === true, reason: prepDuty.reason ?? null }, ...dutyAttempt };
          if (!row269.option) {
            markSkipped(testInfo, ROW_DUTY_BLOCK, "state", `执勤中前台菜单缺少领取薪酬选项（${row269.reason ?? "unknown"}）`);
          } else {
            summary.rows[ROW_DUTY_BLOCK] = {
              status: "executed", blockedText: row269.blockedText, option: row269.option,
              rejected: row269.rejected === true, warnToast: row269.toast?.toast ?? null,
              boxOpened: row269.box?.panelVisible === true, moneyUnchanged: row269.moneyUnchanged, salaryUnchanged: row269.salaryUnchanged,
              ok: row269.ok, reason: row269.reason ?? null,
              cashBefore: row269.before?.cash ?? null, cashAfter: row269.after?.cash ?? null,
            };
            addStep(testInfo, `${ROW_DUTY_BLOCK} 执勤中领薪被拒`, row269.ok ? "passed" : "failed",
              `领取薪酬选项 blocked=${row269.blockedText ?? "无"}；命令回执=${String(row269.act?.ack ?? row269.act?.errorText ?? (row269.act?.ok ? "已受理" : "无")).slice(0, 80)}；拒绝提示=${row269.toast?.toast ?? "无"}；奖励箱打开=${row269.box?.panelVisible ? "是" : "否"}；现金 ${row269.before?.cash ?? "无"}→${row269.after?.cash ?? "无"}；薪资不变=${row269.salaryUnchanged ? "是" : "否"}`);
          }

          // S2 合法收入生成（真实击杀 camper）
          earn = await constructShiftIncomeByProductCommands(page, { testInfo, reason: `${CASE_ID}-earn`, guard: godGuard });
          summary.observed.earn = {
            ok: earn.ok, reason: earn.reason ?? null, stage: earn.stage ?? null,
            earnings: earn.earnings ?? null, kills: earn.kills ?? null, dead: earn.dead === true,
            shots: (earn.trace?.shots ?? []).length,
            targetId: earn.trace?.target?.id ?? null, guard: earn.trace?.godGuard ?? null,
            spawnOk: earn.trace?.spawn?.ok === true, freezeOk: earn.trace?.freeze?.ok === true,
            laneOk: earn.trace?.lane?.ok === true, weapon: earn.trace?.weapon ?? null,
            clearBots: earn.trace?.clearBots ?? null,
          };
          summary.observed.earnCommands = {
            via: "ctl.draw/ctl.shoot", weapon: earn.trace?.weapon ?? null,
            spawn: earn.trace?.spawn ?? null, freeze: earn.trace?.freeze ?? null,
            lane: earn.trace?.lane ?? null, shots: earn.trace?.shots ?? [],
            clearBots: earn.trace?.clearBots ?? null,
          };
          addStep(testInfo, "S2 合法收入生成（真实击杀）", earn.ok ? "passed" : "skipped",
            earn.ok ? `本班收入=${earn.earnings}；击杀=${earn.kills}；真实开火=${earn.trace?.shots?.length ?? 0} 次（产品命令链）；锁血守卫=${earn.trace?.godGuard?.ok ? "已开启并恢复" : "见 result"}` : `data-precondition(state): ${earn.reason ?? earn.stage ?? "unknown"}（earnings=${earn.earnings ?? 0} shots=${earn.trace?.shots?.length ?? 0} spawn=${earn.trace?.spawn?.ok === true} lane=${earn.trace?.lane?.ok === true}）`);
          await shot(page, testInfo, "02-earnings.png", "完成真实击杀后的执勤状态（本班收入已计入）");

          // S3 回前台结束执勤（setup）
          let endPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-end` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          if (!endPrep.ok) {
            endPrep = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-end-retry` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
          }
          if (endPrep.ok) deskId = endPrep.desk?.id ?? deskId;
          let endFlow = { ok: false, via: null, reason: "desk-not-ready" };
          if (endPrep.ok) {
            endFlow = await openEndDutyViaDesk(page, { deskId });
            if (endFlow.ok && endFlow.via === "dialog") {
              endFlow.confirmClick = await clickDutyButton(page, "confirm");
            }
          }
          const offWait = await waitOffDuty(page, { timeoutMs: 15_000 });
          offState = offWait.state ?? (await readPoliceState(page));
          summary.observed.endShift = {
            prepOk: endPrep.ok, prepReason: endPrep.reason ?? null, via: endFlow.via ?? null, openOk: endFlow.ok,
            confirmOk: endFlow.confirmClick?.ok === true, offOk: offWait.ok,
            identity: offState?.identity ?? null, presetBefore: null,
            earnings: earn.ok ? earn.earnings : null, chest: offState?.police?.chest ?? null,
            salaryValue: offState?.police?.salaryValue ?? null,
            chestBadges: offState?.police?.chestBadges ?? [],
            cash: offState?.cash ?? null, deposit: offState?.deposit ?? null, bankOpen: offState?.bankOpen === true,
          };
          addStep(testInfo, "S3 回前台结束执勤并结算", offWait.ok ? "passed" : "skipped",
            offWait.ok ? `下班方式=${endFlow.via ?? "无"}；身份=${offState.identity}；本班收入=${earn.ok ? earn.earnings : 0}；罚没箱待领=${offState.police?.salaryValue ?? 0}（chest=${offState.police?.chest ?? 0}）` : `data-precondition(state): 未能完成下班（via=${endFlow.via ?? endFlow.reason ?? "无"} identity=${offState?.identity}）`);
          await shot(page, testInfo, "03-off-duty.png", "结束执勤下班（普通游客，薪资箱已结算）");

          if (!offWait.ok || offState?.identity !== "civilian" || offState?.police?.shift) {
            markSkipped(testInfo, ROW_RESTORE, "state", `未完成下班（identity=${offState?.identity} shift=${Boolean(offState?.police?.shift)}）`);
            markSkipped(testInfo, ROW_SALARY, "state", `未完成下班（identity=${offState?.identity}）`);
          } else {
            // S4 RN-1127-0267 下班后私人背包恢复与配发收回
            const restore = await verifyOffDutyBagRestored(page, { baseline: privateBaseline, testInfo, keepOpen: true });
            if (!restore.opened?.ok) {
              markSkipped(testInfo, ROW_RESTORE, "input", `下班后按 Tab 未能打开背包（${restore.reason ?? restore.opened?.reason ?? "unknown"}）`);
            } else {
              await shot(page, testInfo, "04-offduty-bag.png", "下班后按 Tab 打开私人背包（私人装备恢复/配发收回）");
              await closePanel(page, "inventory", { testInfo });
              row267 = restore;
              summary.rows[ROW_RESTORE] = {
                status: "executed", bagPanelVisible: restore.bag?.panelVisible === true, bagWindowVisible: restore.bag?.bagWindowVisible === true,
                equipEqual: restore.cmp.equipEqual, invEqual: restore.cmp.invEqual, maskAfter: restore.cmp.maskAfter,
                equipDiffs: restore.cmp.equipDiffs, invDiffs: restore.cmp.invDiffs, issuedIssues: restore.cmp.issuedIssues,
                equip: gearIds(restore.state?.equip), invCounts: restore.state?.invCounts,
                ok: restore.ok, reason: restore.reason ?? null,
              };
              addStep(testInfo, `${ROW_RESTORE} 下班后私人背包恢复与配发收回`, restore.ok ? "passed" : "failed",
                `背包面板=${restore.bag?.panelVisible ? "可见" : "不可见"}；装备恢复基线=${restore.cmp.equipEqual ? "是" : "否"}（差异=${JSON.stringify(restore.cmp.equipDiffs)}）；背包恢复基线=${restore.cmp.invEqual ? "是" : "否"}（差异=${JSON.stringify(restore.cmp.invDiffs)}）；配发残留=${JSON.stringify(restore.cmp.issuedIssues)}；mask=${restore.cmp.maskAfter ?? "无"}`);
            }

            // S5 RN-1127-0268 普通游客领薪
            const stClaim = await readPoliceState(page);
            if (Number(stClaim.police?.salaryValue ?? 0) <= 0) {
              markSkipped(testInfo, ROW_SALARY, "state", `结束执勤后罚没箱/执勤奖励为空（${earn.ok ? `earnings=${earn.earnings}` : `合法收入未生成：${earn.reason ?? earn.stage ?? "unknown"}`}）`);
            } else {
              const prepClaim = await preparePoliceDeskMenu(page, { testInfo, reason: `${CASE_ID}-claim` }).catch(() => ({ ok: false, reason: "prep-failed" }));
              if (prepClaim.ok) deskId = prepClaim.desk?.id ?? deskId;
              const menuClaim = await readDeskMenu(page, deskId);
              const salaryOpt = (menuClaim.options ?? []).find((o) => o.id === "salary") ?? null;
              await shot(page, testInfo, "05-salary-option.png", "普通游客前台世界菜单（领取薪酬可用）");
              const claim = await claimSalaryAsCivilian(page, {
                deskId, testInfo,
                onBoxOpen: async (box) => { row268 = { ...(row268 ?? {}), box }; await shot(page, testInfo, "06-salary-box.png", "执勤奖励箱（全部拿走）"); },
                onClaimed: async () => { await shot(page, testInfo, "07-salary-claimed.png", "领取执勤奖励后（现金/存款已增加）"); },
              });
              row268 = { ...(row268 ?? {}), ...claim, menu: menuClaim, salaryOpt };
              const hardFailStage = claim.stage && !claim.after;
              if (hardFailStage && ["identity", "state", "empty"].includes(claim.stage)) {
                markSkipped(testInfo, ROW_SALARY, "state", `领薪前置不满足（${claim.reason ?? claim.stage ?? "unknown"}）`);
              } else if (hardFailStage && ["open-box", "take-all"].includes(claim.stage)) {
                markSkipped(testInfo, ROW_SALARY, "input", `领薪交互失败（${claim.reason ?? claim.stage ?? "unknown"}）`);
              } else {
                summary.rows[ROW_SALARY] = {
                  status: "executed",
                  salaryOptionBlocked: salaryOpt?.blocked ?? null,
                  expectedChest: claim.expectedChest, moneyDelta: claim.moneyDelta ?? null,
                  cashDelta: claim.cashDelta ?? null, depositDelta: claim.depositDelta ?? null,
                  bankOpen: claim.bankOpen === true, toast: claim.toast ?? null,
                  afterSalaryValue: claim.after?.police?.salaryValue ?? null,
                  afterChestBadges: claim.after?.police?.chestBadges ?? [],
                  boxKey: claim.box?.mirrorKey ?? null, boxCash: claim.box?.mirrorCash ?? null,
                  takeBtnText: claim.box?.takeBtn?.text ?? null,
                  menuOk: Boolean(salaryOpt && !String(salaryOpt.blocked ?? "").trim()),
                  claimOk: claim.ok === true, moneyOk: claim.moneyOk === true, toastOk: claim.toastOk === true,
                  ok: claim.ok === true, reason: claim.reason ?? null,
                };
                addStep(testInfo, `${ROW_SALARY} 普通游客领取执勤奖励`,
                  claim.ok && row268.menuOk ? "passed" : "failed",
                  `领取薪酬选项可用=${salaryOpt && !String(salaryOpt.blocked ?? "").trim() ? "是" : "否"}；奖励箱=${claim.box?.mirrorKey ?? "无"}（cash=${claim.box?.mirrorCash ?? "无"} 按钮=${claim.box?.takeBtn?.text ?? "无"}）；待领金额=${claim.expectedChest}；现金+存款增量=${claim.moneyDelta}（现金${claim.cashDelta} 存款${claim.depositDelta} bankOpen=${claim.bankOpen ? "是" : "否"}）；领取后待领=${claim.after?.police?.salaryValue ?? "无"}；提示=${claim.toast ?? "无"}；原因=${claim.reason ?? "无"}`);
              }
            }
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupPoliceDuty(page, { testInfo, deskId, reason: `${CASE_ID}-cleanup` });
        const itemsClean = await cleanupGmItemsToBaseline(page, invBaseline, CLEANUP_IDS).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        // 若仍有残留待领薪资（例如 0268 未执行完）且为平民在前台：尝试产品领薪清零，避免污染后续测试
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
        // 清刷敌/结束执勤恢复身份后再按基线恢复锁血守卫
        let godRestore = null;
        if (godGuard) {
          godRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
          summary.observed.godGuard = { ...(summary.observed.godGuard ?? {}), restore: godRestore };
        }
        summary.observed.cleanup = { duty: cleanup, itemsClean, residual, godGuard: godRestore ? { ok: godRestore.ok === true, before: godRestore.before ?? null, target: godRestore.target ?? null, after: godRestore.after ?? null, action: godRestore.action ?? null } : null };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" && itemsClean.ok && (!godRestore || godRestore.ok) ? "passed" : "failed",
          `下班=${cleanup.endShift?.via ?? "无需"}；身份=${cleanup.identity?.identity ?? "未知"}；物品回收=${itemsClean.ok ? "完成" : "异常"}；残留奖励清理=${residual?.ok === false ? `失败(${residual.reason ?? "unknown"})` : "完成/无需"}；锁血恢复=${godRestore ? (godRestore.ok ? `基线=${godRestore.before}→${godRestore.after}` : `异常(${godRestore.reason ?? godRestore.error ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（不被其它行 skip 掩盖）
    if (summary.rows[ROW_DUTY_BLOCK]?.status === "executed") {
      expect(Boolean(row269?.ok), `执勤中领薪应被拒绝且不改变金额/不打开奖励箱（blocked=${row269?.blockedText ?? "无"} rejected=${row269?.rejected} toast=${row269?.toast?.toast ?? "无"} box=${row269?.box?.panelVisible === true} moneyUnchanged=${row269?.moneyUnchanged} salaryUnchanged=${row269?.salaryUnchanged} reason=${row269?.reason ?? ""}）`).toBe(true); // A1
    }
    if (summary.rows[ROW_RESTORE]?.status === "executed") {
      expect(Boolean(row267?.opened?.ok && row267?.bag?.panelVisible && row267?.bag?.bagWindowVisible && row267?.state?.identity === "civilian" && row267?.state?.police?.shift === null && row267?.cmp?.equipEqual && row267?.cmp?.invEqual && row267?.cmp?.maskAfter === null), `下班后 Tab 背包应打开且私人装备/背包恢复基线、配发收回（opened=${row267?.opened?.ok} panel=${row267?.bag?.panelVisible} window=${row267?.bag?.bagWindowVisible} identity=${row267?.state?.identity} shift=${Boolean(row267?.state?.police?.shift)} equipDiffs=${JSON.stringify(row267?.cmp?.equipDiffs ?? null)} invDiffs=${JSON.stringify(row267?.cmp?.invDiffs ?? null)} issued=${JSON.stringify(row267?.cmp?.issuedIssues ?? null)} mask=${row267?.cmp?.maskAfter ?? null}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_SALARY]?.status === "executed") {
      expect(Boolean(row268?.menuOk && row268?.box?.panelVisible && String(row268?.box?.mirrorKey ?? "").startsWith("policeSalary:") && row268?.box?.takeBtn?.visible && row268?.box?.takeBtn?.disabled === false), `普通游客前台领薪选项应可用且奖励箱（全部拿走）就绪（menuOk=${row268?.menuOk} opt=${JSON.stringify(row268?.salaryOpt ?? null)} boxKey=${row268?.box?.mirrorKey ?? "无"} btn=${JSON.stringify(row268?.box?.takeBtn ?? null)}）`).toBe(true); // A3
      expect(Boolean(row268?.ok && Number(row268?.after?.police?.salaryValue ?? -1) === 0 && row268?.moneyOk === true && row268?.toastOk === true), `领取后待领应归零、现金/存款增量等于待领金额且出现领取提示（claimOk=${row268?.ok} afterValue=${row268?.after?.police?.salaryValue ?? "无"} expected=${row268?.expectedChest ?? null} moneyDelta=${row268?.moneyDelta ?? null} toast=${row268?.toast ?? "无"}）`).toBe(true); // A4
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A5
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A6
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

// [口径同步] 联机 act 返回 null 时拒绝原因以 warn toast 下发（core/game.ts:473-479、net/host.ts:3949-3960、
// net/client.ts:1296-1301、core/world/location.ts:3565-3570），不再把 ack 非空当唯一拒绝凭据；其余硬判据保持不变。
const dutySalaryRejected = async (page, { deskId, testInfo }) => {
  const base = await attemptSalaryWhileOnDuty(page, { deskId, testInfo });
  const inSnapshot = (base.freshToasts ?? []).find((t) => /仅普通游客可用/.test(t)) ?? null;
  const toast = inSnapshot
    ? { ok: true, toast: inSnapshot, toasts: base.after?.toasts ?? [] }
    : await waitNewToast(page, { exclude: base.before?.toasts ?? [], match: /仅普通游客可用/, timeoutMs: 1_800 })
      .catch(() => ({ ok: false, toast: null }));
  const rejected = Boolean(
    base.act?.ok === false || String(base.act?.ack ?? "").length > 0 || String(base.act?.errorText ?? "").length > 0 || toast.ok,
  );
  const ok = Boolean(
    base.option && String(base.option.blocked ?? "").trim().length > 0
    && rejected && !base.box?.panelVisible && !String(base.box?.mirrorKey ?? "").startsWith("policeSalary:")
    && base.after?.identity === "police" && base.moneyUnchanged && base.salaryUnchanged,
  );
  return {
    ...base, toast, rejected, ok,
    reason: !base.option ? "salary-option-missing"
      : !String(base.option.blocked ?? "").trim() ? "salary-option-not-blocked"
        : !rejected ? "command-not-rejected"
          : base.box?.panelVisible ? "salary-box-opened-on-duty"
            : !base.moneyUnchanged || !base.salaryUnchanged ? "money-or-salary-changed" : null,
  };
};

// [前置自主构造] 只用产品命令链 ctl.draw/ctl.shoot 完成真实击杀（controls.ts:107-129,312-324、net/client.ts:2089-2097,2146、
// net/host.ts:2886-2893,3266-3339），不写 shift.earnings/chest/cash；GM 仅刷敌/冻结/TP/清场，锁血沿用 S0 beginGodGuard。
const constructShiftIncomeByProductCommands = async (page, { testInfo = null, reason = `${CASE_ID}-earn`, guard = null } = {}) => {
  const trace = {
    shots: [], errors: [],
    godGuard: guard ? { ok: guard.ok === true, before: guard.before ?? null, action: guard.action ?? null } : null,
  };
  const failed = (stage, why, extra = {}) => ({ ok: false, stage, reason: why, earnings: 0, kills: 0, dead: false, trace, ...extra });
  const before = await readPoliceState(page);
  if (!before.ok) return failed("state", before.reason, { before });
  if (before.identity !== "police" || !before.police?.shift) return failed("identity", `not-on-duty:${before.identity}`, { before });
  const spot = await prepareOpenCitySpot(page, { reason });
  trace.spot = spot;
  if (!spot.ok) return failed("open-spot", spot.reason, { before });
  const pre = await readG1Targets(page).catch(() => null);
  const preIds = new Set((pre?.targets ?? []).map((t) => t.id));
  try {
    const spawn = await gmSpawnBots(page, "camper", 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    trace.spawn = spawn;
    if (!spawn?.ok) return failed("spawn", spawn?.error ?? "spawn-failed", { before });
    const waited = await pollUntil(() => readG1Targets(page), (s) => Boolean(s?.ok && (s.targets ?? []).some((t) => !preIds.has(t.id) && t.alive !== false)), {
      timeoutMs: 8_000, pollMs: 250, label: `${CASE_ID}-spawn-target`,
    });
    const all = waited.last ?? await readG1Targets(page);
    const fresh = (all?.targets ?? []).find((t) => !preIds.has(t.id)) ?? null;
    trace.target = fresh;
    if (!fresh?.id) return failed("target", "spawned-target-not-found", { before });
    const frozen = await gmAiControl(page, { action: "freeze", id: fresh.id, on: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    trace.freeze = frozen;
    let lane = await alignShotLane(page, fresh.id, { distance: 3.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!lane?.ok) lane = await alignShotLane(page, fresh.id, { distance: 2.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    trace.lane = lane;
    if (!lane?.ok) return failed("lane", lane?.reason ?? "no-clear-lane", { before });
    const ready = await pollUntil(() => readCombatState(page), (s) => Boolean(s?.ok && s.active === 0 && !s.action && !s.downed && !(s.weapons?.[0]?.reload > 0)), {
      timeoutMs: 5_000, pollMs: 150, label: `${CASE_ID}-fire-ready`,
    });
    const combat = ready.last ?? await readCombatState(page);
    trace.combat = { ready: ready.ok, action: combat.action ?? null, downed: combat.downed ?? null, weapons: combat.weapons ?? [], player: combat.player ?? null };
    if (!combat.ok) return failed("weapon", combat.reason ?? "combat-state-unreadable", { before });
    let weapon = { ok: true, via: "already", active: combat.active };
    if (combat.active !== 0) {
      const draw = await page.evaluate(() => {
        const g = window.__game;
        const err = g?.act?.("ctl.draw", { slot: 0, to: 0 });
        return { ok: err === null || err === undefined, err: err ?? null, active: g?.loc?.player?.active ?? null };
      }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      const activeWait = await pollUntil(() => readCombatState(page), (s) => Boolean(s?.ok && s.active === 0), {
        timeoutMs: 5_000, pollMs: 120, label: `${CASE_ID}-ctl-draw`,
      });
      weapon = { ok: activeWait.ok, via: "ctl.draw", draw, after: activeWait.last ?? null, reason: activeWait.reason ?? null };
    }
    trace.weapon = weapon;
    if (!weapon.ok) return failed("weapon", weapon.reason ?? weapon.draw?.reason ?? "ctl-draw-failed", { before });
    let earnings = 0;
    let kills = 0;
    let dead = false;
    for (let i = 0; i < 16; i += 1) {
      const targets = await readG1Targets(page).catch(() => null);
      const cur = (targets?.targets ?? []).find((t) => t.id === fresh.id) ?? null;
      if (!cur || cur.hp != null && cur.hp <= 0) { dead = true; break; }
      const shot = await page.evaluate((id) => {
        const g = window.__game;
        const l = g?.loc ?? null;
        const p = l?.player ?? null;
        const c = (l?.chars ?? []).find((x) => x && x.id === id && x.alive !== false) ?? null;
        if (!g || !p || !c) return { ok: false, reason: "no-player-or-target" };
        const yaw = Math.atan2(c.x - p.x, c.z - p.z);
        const aim = { x: c.x, y: c.y + 1.05, z: c.z };
        const err = g.act("ctl.shoot", { yaw, aim, aimed: true });
        const w = p.active >= 0 ? p.weapons[p.active] : null;
        return {
          ok: err === null || err === undefined, err: err ?? null, yaw, aim, active: p.active ?? null,
          target: { x: c.x, y: c.y, z: c.z }, player: { x: p.x, y: p.y, z: p.z },
          weapon: w ? { id: w.id, ammo: w.ammo, cd: w.cd, reload: w.reload, broken: w.broken } : null,
          faction: p.faction ?? null, identity: g?.p?.identity ?? null,
          action: p.action ? { kind: p.action.kind ?? null, canMove: p.action.canMove === true, item: p.action.item ?? null } : null,
          safe: typeof l.zoneAt === "function" ? Boolean(l.zoneAt(p.x, p.z, "safe")) : null,
        };
      }, fresh.id).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      trace.shots.push({ attempt: i + 1, ...shot });
      await page.waitForTimeout(180).catch(() => undefined);
      const combatAfter = await readCombatState(page).catch(() => null);
      trace.shots[trace.shots.length - 1].after = combatAfter ? {
        ammo: combatAfter.active >= 0 ? combatAfter.weapons[combatAfter.active]?.ammo ?? null : null,
        lastShotT: combatAfter.player?.lastShotT ?? null,
        action: combatAfter.action ?? null, downed: combatAfter.downed ?? null,
      } : null;
      const st = await readPoliceState(page);
      earnings = Number(st?.police?.shift?.earnings ?? 0) || 0;
      kills = Number(st?.police?.shift?.kills ?? 0) || 0;
      if (earnings > 0 || kills > 0) break;
      const t2 = (await readG1Targets(page).catch(() => null))?.targets?.find((t) => t.id === fresh.id) ?? null;
      if (!t2 || t2.hp != null && t2.hp <= 0) { dead = true; break; }
    }
    const earnWait = await pollUntil(() => readPoliceState(page), (s) => Boolean(s?.ok && (Number(s.police?.shift?.earnings ?? 0) > 0 || Number(s.police?.shift?.kills ?? 0) > 0)), {
      timeoutMs: 5_000, pollMs: 200, label: `${CASE_ID}-earnings-landed`,
    });
    const after = earnWait.last ?? await readPoliceState(page);
    earnings = Number(after?.police?.shift?.earnings ?? 0) || 0;
    kills = Number(after?.police?.shift?.kills ?? 0) || 0;
    return {
      ok: earnings > 0, earnings, kills, dead,
      stage: earnings > 0 ? null : "income", reason: earnings > 0 ? null : "legal-income-not-settled",
      trace, before, after,
    };
  } finally {
    trace.clearBots = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  }
};
