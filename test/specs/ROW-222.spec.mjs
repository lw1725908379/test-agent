/**
 * ROW-222 RN-1127-0275~0277｜送监后回到监狱船 / 送监后出现监狱船入场流程 / 送监后现金与物品处置
 * 一句话目的：在迈阿密海滨特区（roam）用单账号产品真实流程覆盖送监与收监结算：① 玩家执勤巡警对已投降 AI 劫匪（camper）
 * 真实「逮捕」上铐（2.5s）→ 拒绝自动弹出的行贿面板 → 走到被铐目标前选「送监」（action「正在收监」7s）→ 目标从场景消失、
 * 拘捕奖励进本班收入（arrests+1/earnings 增加）；② 玩家红名携带 GM 标记物品（painkiller×2）→ 真实 Q 投降 → AI 巡警接近上铐
 * （arrest 面板）→ AI 巡警按 AI_JAIL_DELAY=20s 自动送监（jail 7s）→ 收监 finishArrest：主背包与现金没收进证物（装备保留）→
 * fail 屏「被捕！」（文案：背包物品已没收，已装备物品保留；重生按钮/8s 倒计时）→ 真实点击重生 → 加载完成落点=旅馆 motel
 * （联机 tavern/motel；不出现监狱船 intake 面板——旧 CSV「回到监狱船/监狱船入场说明」与源码冲突记 legacyCsvDiff）→
 * 旅馆显示「被捕结算回执」（没收热钱 $X / 没收背包物资 N）→ 资产对账（现金清零、主背包清空、标记被没收、装备 5 槽不变、无新增物品）。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 上铐/送监：police/human.ts:144-213 startCuffing/completeCuff；:424-446 startJail（JAIL_SEC=7s、label「正在收监」、
 *   method="jail"）→ :619-642 jailBot（logEvidence、rewardArrest、removeInter(cuffed_*)、removeChar(target)）；
 *   police/index.ts:2630-2680 registerInteraction("police_prisoner"/"police_cuffed")（逮捕 use / 处理行贿 bribe / 送监 jail）。
 * - AI 警自动送监玩家：police/index.ts:1960-1995 escortStep（held.kind==="player" 时 AI_JAIL_DELAY=20s 后 startJail）；
 *   police-identity-rules.json#police.arrest{waitSec:180,jailSec:7,aiJailDelaySec:20}、#motelRespawn.arrestSec=8。
 * - 收监结算：human.ts:544-565 finishArrest（confiscate→takeBackpack(g,"keep") 主背包+现金没收、腰包口袋/装备保留→
 *   queueMotelRespawn(cause="arrest", respawnIn=8, lostItems/lostCash/lostGear:false, text=DOWN_SCREEN.arrested)）；
 *   carriedItems.ts:6-17 takeBackpack（主格=slots 前 mainSlotCount(p)=len-pocketCount(belt)）；notices.ts:91
 *   DOWN_SCREEN.arrested「你被海湾巡警逮捕了。背包物品已没收，已装备物品保留。」。
 * - 失败屏/旅馆回执：ui/hudDowned.ts:84-100,163-320（playerDown 被捕！→ desc/按钮 respawn-default ctl.respawn；
 *   到 motel handleLocEnter→「被捕结算回执」desc「没收热钱 $X  没收背包物资 N」+ 按钮知道了）；
 *   ui-components/web/hud/downed-screen（.rn-pc-downed-screen[data-rn-component="downed-screen"]/
 *   .rn-pc-downed-title/.rn-pc-downed-desc/.rn-pc-downed-clock/button.rn-pc-downed-action[data-action-id]）。
 * - 联机落点/身份：net/host.ts:2513（reason=death→identity=free）、:2290-2300（enterHome motel externalCycle→free）；
 *   game/server/gamesvr/room.ts:167-176 tavernExitTarget(city+reason death+locId motel→scene tavern)、:6984 tavern=home motel；
 *   prisonIntake 面板仅 loc.def.id==="prison" 且 stats.prison_intake===1（core/locations/prison.ts 末尾 registerSystem，servers.ts:134）。
 * - GM：game/server/gamesvr/room.ts:6271-6280,6401-6430,6602-6640；tools.ts:999-1085；gm.mjs#gmGiveItemWithClaim。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam)→closeIntro→ensureInput→关闭迈阿密 bots 人口（GM setup，cleanup 恢复）→beginGodGuard
 *   （非 HP 校验：本 WI 不校验玩家 HP/护甲/受击/倒地/死亡，但进入红名+刷警+等待 AI 送监，须锁血）→finally 清刷敌/恢复身份后 restoreGodGuard；
 * - RN-0275（巡警送监 AI 劫匪）与 RN-0276/0277（红名被 AI 送监→旅馆→资产处置）在同一 test 内分两段真实执行；
 * - GM 仅 setup/清理：身份切换、刷/清 AI、冻结围观警员/目标、人口开关、物品标记 painkiller×2（按基线差回收）；不给钱/不发枪；
 * - 单账号限制：旧 CSV「巡警选择送监」由玩家巡警对 AI 劫匪真实执行；玩家劫匪侧由 AI 巡警执行送监（AI_JAIL_DELAY 20s）；
 *   现金以基线实际值为准（若基线为 0 记 limitation，不伪造）；
 * - 等待全部产品状态驱动；证据 >1KB、result.json 增量中文 steps/shots；行级 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv/closeIntro/ensureInput；基线（cash/equip/inv 作为 cleanup invBaseline）；关闭 bots 人口；beginGodGuard；
 *            初始非 civilian/被铐/拘留 → 三行 state skip
 *   S1 RN-1127-0275 巡警送监 AI 劫匪：gmIdentity(police) → sendCamperToJailAsCop（刷 2 冻结警+1 camper→真实 Q→目标投降→
 *      stand police_prisoner 选「逮捕」→上铐→拒绝 bribeOffer→stand police_cuffed 选「送监」→jail 动作 7s→目标消失/arrests+1/earnings↑）
 *      钩子截 00-cuffed-target.png、01-jailing-action.png、02-target-gone.png
 *   S2 RN-0276/0277 前置：清场 → gmIdentity(civilian)（结束执勤归还配发）→ 记录送监前快照 → GM painkiller×2 标记（失败 state skip）
 *      → gmIdentity(criminal) → 截 03-before-arrest.png
 *   S3 被铐→AI 送监→被捕：arrestPlayerByAiAndWaitJail（刷 2 警→真实 Q→AI 上铐（钩子截 04-cuffed-arrest-panel.png）→
 *      等 AI jail 动作（≤36s）→ fail 屏「被捕！」）→ 截 05-arrest-downed.png；记录收监后 cash/主背包/装备/标记
 *   S4 RN-1127-0276 加载→旅馆：真实点击 respawn-default → waitArriveMotel（loading 记录）→ 截 06-arrived-motel.png；
 *      等/读「被捕结算回执」（title/desc/知道了）→ 截 07-arrest-receipt.png
 *   S5 RN-1127-0277 资产对账：现金清零=送监前现金、标记 painkiller 被没收=0、主背包清空且保留项仍在原口袋位置无新增、
 *      装备 5 槽不变；回执「没收热钱/没收背包物资」数值与 lostCash/lostItems 对账 → 点击知道了关闭 → 截 08-receipt-dismissed.png
 *   Z 清理（finally）：cleanupCustody（关面板/downed 按钮/清刷敌/恢复身份）→ 恢复 bots 人口 → cleanupGmItemsToBaseline(invBaseline,
 *      ["painkiller"]) → restoreGodGuard（身份恢复后按基线）→ attach steps/result；证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；世界交互站位/菜单未就绪；面板按钮点击失败；补货等（不涉及）
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；GM 刷警/刷敌失败；
 *            AI/目标投降失败；上铐未落库；送监菜单缺失；GM 发标记失败；AI 送监/被捕屏未出现
 *
 * 资源预算：GM 刷 AI 每段 ≤3（cleanup gmClearBots）；GM 发 painkiller×2 标记（送监被没收后 cleanup 按基线差恢复）；
 *   god guard 按基线恢复；bots 人口开关 cleanup 恢复 true；玩家被送入旅馆（motel，记录 locId/identity）；base cash 可能因没收清零
 *   （若基线 >0，记录 limitation：送监规则没收现金，cleanup 不 GM 补钱）；预计耗时 90–160s（timeout 420s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-cuffed-target.png、01-jailing-action.png、02-target-gone.png、03-before-arrest.png、04-cuffed-arrest-panel.png、
 *   05-arrest-downed.png、06-arrived-motel.png、07-arrest-receipt.png、08-receipt-dismissed.png
 *
 * 断言顺序：已执行行硬断言（A1–A6）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A7）→ 截图清单（A8）→
 *   多行守卫 skippedRows=[]。
 * 预期耗时：90–160 秒（init 20–35s；0275 送监链 20–30s；上铐+AI 送监等待 25–40s；重生转场 10–20s；截图 8s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmSetMiamiPopulation, gmGiveItemWithClaim, gmClearBots } from "../flows/gm.mjs";
import {
  readCustodyState, setIdentityAndWait, waitCustody, clickDownedAction, waitDownedScreen,
  waitArriveMotel, cleanupCustody,
} from "../flows/b04-dev-b04-06.mjs";
import { sendCamperToJailAsCop, arrestPlayerByAiAndWaitJail } from "../flows/b04-dev-b04-07.mjs";
import { cleanupGmItemsToBaseline } from "../flows/b04-dev-b04-01.mjs";

const CASE_ID = "ROW-222";
const SCENE_ID = "roam";
const ROW_JAIL = "RN-1127-0275";
const ROW_ARRIVAL = "RN-1127-0276";
const ROW_ASSETS = "RN-1127-0277";
const CASE_IDS = [ROW_JAIL, ROW_ARRIVAL, ROW_ASSETS];
const SHOT_NAMES = [
  "00-cuffed-target.png", "01-jailing-action.png", "02-target-gone.png", "03-before-arrest.png",
  "04-cuffed-arrest-panel.png", "05-arrest-downed.png", "06-arrived-motel.png", "07-arrest-receipt.png",
  "08-receipt-dismissed.png",
];
const CLEANUP_IDS = ["painkiller"];
const LEGACY_CSV_DIFF = "旧 CSV「送监后回到监狱船 / 监狱船入场说明出现」与当前源码不一致：finishArrest→queueMotelRespawn（cause=arrest, respawnIn=8s）→respawnPlayer→g.go('motel','player','death')，联机 room tavernExitTarget(city+death+locId=motel)→scene tavern（旅馆 motel）；prisonIntake intake 面板仅 loc.def.id==='prison' && stats.prison_intake===1（新角色首次登船）出现，送监落点非监狱船；按源码断言并把差异记 legacyCsvDiff（D:/codes/redname police/human.ts:544-565、motelRespawn.ts:139-175、game/server/gamesvr/room.ts:167-176,6984、core/locations/prison.ts registerSystem prisonIntake）。";

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-07", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null, copJail: null, robberArrest: null, arrival: null, assets: null, receipt: null },
  gm: [], limitations: [], legacyCsvDiff: [LEGACY_CSV_DIFF],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0275~0277｜送监后回到监狱船 / 送监后出现监狱船入场流程 / 送监后现金与物品处置",
      module: "战斗与警务", wi: "DEV-B04-07",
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
    await page.waitForTimeout(220);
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
const countId = (slots, id) => (slots ?? []).reduce((n, s) => n + (s && s.id === id ? Number(s.n ?? 0) || 0 : 0), 0);
const nonNullCount = (slots) => (slots ?? []).filter(Boolean).length;
const parseAmount = (text, re) => {
  const m = String(text ?? "").match(re);
  return m ? Number(String(m[1]).replace(/,/g, "")) : null;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-222｜追捕投降拘捕行贿收监", () => {
  test("RN-1127-0275~0277｜送监后回到监狱船 / 送监后出现监狱船入场流程 / 送监后现金与物品处置", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let botsPopBefore = null;
    let botsPopChanged = false;
    let invBaseline = {};
    let copJail = null;
    let robberArrest = null;
    let beforeSend = null;
    let arrival = null;
    let assets = null;
    let receipt = null;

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
      const st0 = await readCustodyState(page);
      if (!st0.ok) {
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", st0.reason ?? "state-unavailable");
        throw new Error(`data-precondition(state): ${st0.reason ?? "state-unavailable"}`);
      }
      invBaseline = {};
      for (const [id, n] of Object.entries(st0.invCounts ?? {})) if (Number(n) > 0) invBaseline[id] = Number(n);
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered, detention: st0.detention,
        cash: st0.cash, deposit: st0.deposit, bankOpen: st0.bankOpen, equip: gearIds(st0.equip), invCounts: st0.invCounts,
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；cash=${st0.cash} deposit=${st0.deposit}；拘留 releaseIn=${st0.detention.releaseIn} points=${st0.detention.points}；背包=${JSON.stringify(st0.invCounts)}`);

      if (st0.locKind !== "city" || st0.identity !== "civilian" || st0.player.cuffed || st0.player.surrendered || st0.detention.releaseIn > 0) {
        const why = `初始状态不满足（locKind=${st0.locKind} identity=${st0.identity} cuffed=${st0.player.cuffed} surrendered=${st0.player.surrendered} releaseIn=${st0.detention.releaseIn}）`;
        for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
      } else {
        const pop = await page.evaluate(() => {
          const root = window.__game;
          const g = root?.link?.g ?? root;
          const explicit = g?.s?.sys?.miamiPopulation?.bots;
          return { explicit: explicit === undefined ? null : explicit === true };
        }).catch(() => ({ explicit: null }));
        botsPopBefore = pop.explicit;
        const off = await gmSetMiamiPopulation(page, "bots", false).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        botsPopChanged = off?.ok === true;
        summary.gm.push({ action: "gmSetMiamiPopulation(bots,false)", ok: botsPopChanged, before: botsPopBefore, error: off?.error ?? null });
        await page.waitForTimeout(350).catch(() => undefined);

        godGuard = await beginGodGuard(page, { why: CASE_ID });
        summary.observed.guard = { begin: godGuard };
        addStep(testInfo, "S0 锁血守卫（非 HP 校验 setup）", godGuard.ok ? "passed" : "failed",
          `基线=${godGuard.before}；动作=${godGuard.action ?? godGuard.reason ?? "无"}`);
        if (!godGuard.ok) {
          const why = `锁血守卫未就绪（${godGuard.reason ?? godGuard.action ?? "unknown"}）`;
          for (const id of CASE_IDS) markSkipped(testInfo, id, "state", why);
          throw new Error(`data-precondition(state): ${why}`);
        }

        // ===== S1 RN-1127-0275 巡警送监 AI 劫匪 =====
        const setPol = await setIdentityAndWait(page, "police");
        summary.gm.push({ action: "switchIdentity(police)", ok: setPol.ok, gm: setPol.gm ?? null });
        if (!setPol.ok) {
          markSkipped(testInfo, ROW_JAIL, "state", `GM 切巡警失败（${setPol.reason ?? "unknown"}）`);
        } else {
          copJail = await sendCamperToJailAsCop(page, {
            testInfo, reason: `${CASE_ID}-cop-jail`,
            hooks: {
              onCuffed: async () => { await shot(page, testInfo, "00-cuffed-target.png", "AI 劫匪被铐（已关闭行贿面板）"); },
              onJailAction: async ({ action }) => { await shot(page, testInfo, "01-jailing-action.png", "巡警选择送监：正在收监读条（7s）"); },
              onTargetGone: async () => { await shot(page, testInfo, "02-target-gone.png", "送监完成：目标从场景消失"); },
            },
          });
          summary.observed.copJail = copJail;
          const stage = copJail.stage;
          if (!copJail.ok) {
            if (["prepare", "shout"].includes(stage)) {
              markSkipped(testInfo, ROW_JAIL, "state", `送监前置未满足（${stage}:${copJail.reason ?? "unknown"}）`);
            } else if (stage === "cuff" || stage === "jail-menu") {
              const inputFail = /stand-failed|select-|menu-option|act-failed/.test(String(copJail.reason ?? ""));
              markSkipped(testInfo, ROW_JAIL, inputFail ? "input" : "state", `送监交互未完成（${stage}:${copJail.reason ?? "unknown"}）`);
            } else {
              // 送监动作已启动但链未闭环 → 按已执行失败保留现场
              summary.rows[ROW_JAIL] = { status: "executed", ok: false, targetId: copJail.targetId ?? null, jailAction: copJail.jailAction ?? null, after: copJail.after ?? null, reason: copJail.reason ?? null };
              addStep(testInfo, `${ROW_JAIL} 巡警送监 AI 劫匪`, "failed", `送监动作未闭环：${copJail.reason ?? "unknown"}（action=${JSON.stringify(copJail.jailAction ?? null)} after=${JSON.stringify(copJail.after ?? null).slice(0, 200)}）`);
            }
          } else {
            summary.rows[ROW_JAIL] = {
              status: "executed", ok: true, targetId: copJail.targetId,
              prep: copJail.prep, cuff: copJail.cuff, jailStandOptions: copJail.jailStand?.options ?? null,
              jailOption: copJail.jailSelect?.option ?? null, jailAction: copJail.jailAction,
              after: copJail.after,
            };
            addStep(testInfo, `${ROW_JAIL} 巡警送监 AI 劫匪`, "passed",
              `目标=${copJail.prep?.camper?.id}（投降 via=${copJail.prep?.via ?? "无"}）；上铐读条=${copJail.cuff?.cuffActionSeen ? "见" : "无"} cuffed=${copJail.cuff?.ok === true}；行贿面板=${copJail.cuff?.bribeOffer?.panelVisible ? `出现(${copJail.cuff?.bribeOffer?.amountText})→拒绝关闭` : "未出现"}；被铐菜单=${(copJail.jailStand?.options ?? []).map((o) => o.text).join("|")}；送监选项=${copJail.jailSelect?.option?.text ?? "无"}；收监读条=${copJail.jailAction?.seen ? `${copJail.jailAction?.action?.label ?? "无"} dur=${copJail.jailAction?.action?.dur ?? "无"}` : "未捕获"}；目标消失=${copJail.after?.targetGone ? "是" : "否"}；arrests+${copJail.after?.arrestsDelta}；earnings+${copJail.after?.earningsDelta}`);
          }
        }

        // ===== S2 RN-1127-0276/0277 前置：清场 → 结束执勤 → 红名携带标记 =====
        // S1 的 2 名冻结警仍留在场上并占用通缉派警名额，会让 S3 新刷的活动警 canHandle=false 无法上铐，先清掉 GM 刷的 AI。
        const clearedBeforeS2 = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "clearBots(before-S2)", ok: clearedBeforeS2.ok === true, error: clearedBeforeS2.error ?? null });
        await page.waitForTimeout(200).catch(() => undefined);
        let stAfterCop = await readCustodyState(page);
        if (stAfterCop.identity === "police") {
          await setIdentityAndWait(page, "civilian");
          const prepMark = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(civilian→criminal)", ok: prepMark.ok, gm: prepMark.gm ?? null });
          stAfterCop = await readCustodyState(page);
        } else if (stAfterCop.identity === "civilian") {
          const prepMark = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(criminal)", ok: prepMark.ok, gm: prepMark.gm ?? null });
          stAfterCop = await readCustodyState(page);
        }
        if (!stAfterCop.ok || stAfterCop.identity !== "criminal" || stAfterCop.player.cuffed) {
          const why = `红名前置未满足（identity=${stAfterCop?.identity ?? "无"} cuffed=${stAfterCop?.player?.cuffed}）`;
          markSkipped(testInfo, ROW_ARRIVAL, "state", why);
          markSkipped(testInfo, ROW_ASSETS, "state", why);
        } else {
          // GM 物品标记 painkiller×2（送监没收观察用；基线差回收）
          const preGive = await readCustodyState(page);
          const markerSlotsBefore = (preGive.invSlots ?? []).map((s, i) => (s && s.id === "painkiller" ? i : -1)).filter((i) => i >= 0);
          const give = await gmGiveItemWithClaim(page, "painkiller", 2).catch((e) => ({ ok: false, phase: "throw", reason: String(e?.message ?? e) }));
          summary.gm.push({ action: "gmGiveItemWithClaim(painkiller×2)", ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
          const afterGive = await readCustodyState(page);
          const markerBeforeSend = countId(afterGive.invSlots, "painkiller");
          const haveBefore = countId(preGive.invSlots, "painkiller");
          if (!give?.ok || markerBeforeSend < haveBefore + 2) {
            markSkipped(testInfo, ROW_ARRIVAL, "state", `GM 标记物品发放未落袋（ok=${give?.ok} ${haveBefore}→${markerBeforeSend} ${give?.reason ?? give?.phase ?? ""}）`);
            markSkipped(testInfo, ROW_ASSETS, "state", `GM 标记物品发放未落袋（ok=${give?.ok} ${haveBefore}→${markerBeforeSend}）`);
          } else {
            beforeSend = {
              state: afterGive,
              cashBefore: Number(afterGive.cash ?? 0) || 0,
              depositBefore: Number(afterGive.deposit ?? 0) || 0,
              invSlotsBefore: afterGive.invSlots ?? [],
              invCountsBefore: afterGive.invCounts ?? {},
              equipBefore: gearIds(afterGive.equip),
              markerCountBefore: markerBeforeSend,
              nonNullBefore: nonNullCount(afterGive.invSlots),
              markerSlotsBefore,
            };
            summary.observed.setup.robber = {
              cashBefore: beforeSend.cashBefore, depositBefore: beforeSend.depositBefore,
              invCountsBefore: beforeSend.invCountsBefore, equipBefore: beforeSend.equipBefore,
              markerCountBefore: markerBeforeSend, nonNullBefore: beforeSend.nonNullBefore,
            };
            await shot(page, testInfo, "03-before-arrest.png", "送监前红名劫匪（携带现金/物品/装备）");
            addStep(testInfo, "S2 送监前快照与标记物品", "passed",
              `身份=${afterGive.identity}；cash=${beforeSend.cashBefore} deposit=${beforeSend.depositBefore}；背包=${JSON.stringify(beforeSend.invCountsBefore)}（标记 painkiller=${markerBeforeSend}）；装备=${JSON.stringify(beforeSend.equipBefore)}`);

            // ===== S3 红名被 AI 上铐→AI 自动送监→被捕屏 =====
            robberArrest = await arrestPlayerByAiAndWaitJail(page, {
              testInfo, reason: `${CASE_ID}-robber-arrest`, jailTimeoutMs: 36_000,
              hooks: {
                onCuffed: async ({ state }) => {
                  await shot(page, testInfo, "04-cuffed-arrest-panel.png", "玩家红名被 AI 巡警上铐（逮捕令面板）");
                  summary.observed.cuffedPanel = { title: state?.arrest?.title ?? null, copy: state?.arrest?.copy ?? null, surrenderBtn: state?.arrest?.surrender ?? null, bribeBtn: state?.arrest?.bribe ?? null, countdown: state?.arrest?.countdown ?? null };
                },
                onJailAction: async ({ action }) => { summary.observed.aiJailAction = action; },
              },
            });
            summary.observed.robberArrest = {
              ok: robberArrest.ok, setup: robberArrest.setup ?? null, stage: robberArrest.stage, reason: robberArrest.reason ?? null,
              cops: (robberArrest.cops ?? []).map((c) => ({ id: c.id, dist: c.dist })),
              surrender: robberArrest.surrender ?? null, seq: robberArrest.seq ?? null, jail: robberArrest.jail ?? null,
              downed: robberArrest.downed ?? null, afterArrest: robberArrest.afterArrest ? { locId: robberArrest.afterArrest.locId, cash: robberArrest.afterArrest.cash, playerAlive: robberArrest.afterArrest.playerAlive, invCounts: robberArrest.afterArrest.invCounts, equip: gearIds(robberArrest.afterArrest.equip) } : null,
            };
            if (!robberArrest.ok) {
              const why = `被铐/AI 送监/被捕屏未完成（stage=${robberArrest.stage} ${robberArrest.reason ?? ""}）`;
              markSkipped(testInfo, ROW_ARRIVAL, "state", why);
              markSkipped(testInfo, ROW_ASSETS, "state", why);
            } else {
              await shot(page, testInfo, "05-arrest-downed.png", "被捕失败屏（被捕！背包物品已没收，已装备物品保留）");
              const stArrest = robberArrest.state ?? (await readCustodyState(page));
              const afterSlots = stArrest?.invSlots ?? [];
              const afterCounts = stArrest?.invCounts ?? {};
              const equipAfter = gearIds(stArrest?.equip);
              const markerAfterArrest = countId(afterSlots, "painkiller");
              const removedSlots = (beforeSend.invSlotsBefore ?? []).map((s, i) => (s && !afterSlots[i] ? i : -1)).filter((i) => i >= 0).length;
              const newItems = Object.entries(afterCounts).filter(([id, n]) => Number(n) > 0 && !(Number(beforeSend.invCountsBefore?.[id] ?? 0) >= Number(n)));
              const retainedMismatch = [];
              for (let i = 0; i < Math.max(afterSlots.length, beforeSend.invSlotsBefore.length); i += 1) {
                const a = afterSlots[i] ?? null;
                const b = beforeSend.invSlotsBefore[i] ?? null;
                if (a && (!b || a.id !== b.id)) retainedMismatch.push({ i, after: a, before: b });
              }
              assets = {
                cashBefore: beforeSend.cashBefore, cashAfter: Number(stArrest?.cash ?? 0) || 0,
                depositBefore: beforeSend.depositBefore, depositAfter: Number(stArrest?.deposit ?? 0) || 0,
                markerBefore: beforeSend.markerCountBefore, markerAfterArrest, markerAfterArrival: null,
                invCountsBefore: beforeSend.invCountsBefore, invCountsAfter: afterCounts,
                nonNullBefore: beforeSend.nonNullBefore, nonNullAfter: nonNullCount(afterSlots),
                removedSlots, newItems, retainedMismatch,
                equipBefore: beforeSend.equipBefore, equipAfter,
                playerAlive: stArrest?.player?.alive === false ? false : stArrest?.player?.alive,
                lostItemsExpected: beforeSend.nonNullBefore - nonNullCount(afterSlots),
                downed: robberArrest.downed ?? null,
              };
              summary.observed.assets = { ...assets };

              // ===== S4 重生→加载→旅馆 =====
              const clickRespawn = await clickDownedAction(page, "respawn-default", { timeoutMs: 3_500 });
              if (!clickRespawn.ok) {
                // 倒计时 8s 自动重生兜底（真实产品倒计时）
                summary.observed.respawnClick = { ok: false, reason: clickRespawn.reason ?? null, via: "wait-auto" };
              } else {
                summary.observed.respawnClick = { ok: true, via: "click" };
              }
              arrival = await waitArriveMotel(page, { timeoutMs: 55_000 });
              summary.observed.arrival = {
                ok: arrival.ok, loadingSeen: arrival.loadingSeen, transitions: arrival.transitions, ms: arrival.ms,
                locId: arrival.state?.locId ?? null, locKind: arrival.state?.locKind ?? null, locName: arrival.state?.locName ?? null,
                identity: arrival.state?.identity ?? null, alive: arrival.state?.player?.alive ?? null,
                cuffed: arrival.state?.player?.cuffed ?? null, surrendered: arrival.state?.player?.surrendered ?? null,
                panels: arrival.state?.panels ?? [], panic: null,
                intakeVisible: (arrival.state?.panels ?? []).includes("intake"),
                cashAfterArrival: arrival.state?.cash ?? null,
                markerAfterArrival: countId(arrival.state?.invSlots, "painkiller"),
                invCountsAfterArrival: arrival.state?.invCounts ?? {},
              };
              await shot(page, testInfo, "06-arrived-motel.png", "送监后加载完成落点旅馆（火烈鸟礁 motel）与被捕结算回执");

              // 等「被捕结算回执」
              let rcpt = await waitDownedScreen(page, (s) => /被捕结算回执/.test(s.downed?.title ?? ""), { timeoutMs: 5_000, pollMs: 150 });
              if (!rcpt.ok) {
                const stR = await readCustodyState(page);
                if (stR?.downed?.visible && /被捕结算回执/.test(stR.downed.title ?? "")) rcpt = { ok: true, state: stR, downed: stR.downed };
              }
              const stR2 = rcpt.state ?? (await readCustodyState(page));
              const rDesc = stR2?.downed?.desc ?? "";
              receipt = {
                ok: rcpt.ok, title: stR2?.downed?.title ?? "", desc: rDesc,
                actions: (stR2?.downed?.actions ?? []).map((a) => ({ id: a.id, label: a.label })),
                lostCash: parseAmount(rDesc, /没收热钱\s*\$?\s*([\d,]+)/),
                lostItems: parseAmount(rDesc, /没收背包物资\s*([\d,]+)/),
                killerLine: stR2?.downed?.killer ?? "",
              };
              summary.observed.receipt = receipt;
              await shot(page, testInfo, "07-arrest-receipt.png", "被捕结算回执（没收热钱 / 没收背包物资 / 知道了）");

              // 资产到账对账（到达后仍持有？标记/现金）
              assets.markerAfterArrival = countId(arrival.state?.invSlots, "painkiller");
              assets.cashAfterArrival = Number(arrival.state?.cash ?? 0) || 0;
              assets.equipAfterArrival = gearIds(arrival.state?.equip);
              assets.invCountsAfterArrival = arrival.state?.invCounts ?? {};

              // 0276 执行记录
              const arrivalOk = Boolean(arrival.ok && arrival.state?.locId === "motel" && arrival.state?.player?.alive && !arrival.state?.player?.cuffed && !arrival.state?.player?.surrendered && !arrival.state?.loadingVisible && !(arrival.state?.panels ?? []).includes("intake"));
              summary.rows[ROW_ARRIVAL] = {
                status: "executed", ok: arrivalOk,
                locId: arrival.state?.locId ?? null, locKind: arrival.state?.locKind ?? null, locName: arrival.state?.locName ?? null,
                loadingSeen: arrival.loadingSeen === true, loadingVisible: arrival.state?.loadingVisible === true,
                alive: arrival.state?.player?.alive === true, cuffed: arrival.state?.player?.cuffed === true, surrendered: arrival.state?.player?.surrendered === true,
                identity: arrival.state?.identity ?? null, intakeVisible: (arrival.state?.panels ?? []).includes("intake"),
                respawnClick: summary.observed.respawnClick, legacyCsvDiff: LEGACY_CSV_DIFF,
                reason: arrivalOk ? null : (arrival.reason ?? `arrival-not-motel(loc=${arrival.state?.locId ?? "无"} alive=${arrival.state?.player?.alive} cuffed=${arrival.state?.player?.cuffed} loading=${arrival.state?.loadingVisible})`),
              };
              addStep(testInfo, `${ROW_ARRIVAL} 送监后加载完成落点旅馆（旧口径监狱船/入场说明按源码记 legacyCsvDiff）`, arrivalOk ? "passed" : "failed",
                `落点=${arrival.state?.locId ?? "无"}/${arrival.state?.locKind ?? "无"}（${arrival.state?.locName ?? ""}）；加载出现=${arrival.loadingSeen ? "是" : "否"} loading 隐藏=${arrival.state?.loadingVisible ? "否" : "是"}；存活=${arrival.state?.player?.alive ? "是" : "否"} cuffed=${arrival.state?.player?.cuffed ? "是" : "否"} surrendered=${arrival.state?.player?.surrendered ? "是" : "否"}；identity=${arrival.state?.identity ?? "无"}；intake 面板=${(arrival.state?.panels ?? []).includes("intake") ? "出现(旧口径)" : "未出现(source)"}；旧 CSV 监狱船/入场说明=legacyCsvDiff`);

              // 0277 资产对账断言数据
              const equipEqualArrest = ["primary", "secondary", "armor", "bag", "belt"].every((k) => (beforeSend.equipBefore?.[k] ?? null) === (equipAfter?.[k] ?? null));
              const equipEqualArrival = ["primary", "secondary", "armor", "bag", "belt"].every((k) => (beforeSend.equipBefore?.[k] ?? null) === (assets.equipAfterArrival?.[k] ?? null));
              const cashZero = Number(assets.cashAfter) === 0 && Number(arrival.state?.cash ?? 0) === 0;
              const cashReceiptOk = assets.cashBefore === 0 ? true : (receipt.lostCash === assets.cashBefore);
              const markerSeized = assets.markerBefore > 0 && assets.markerAfterArrest === 0 && assets.markerAfterArrival === 0;
              const bagOk = assets.newItems.length === 0 && assets.retainedMismatch.length === 0;
              const receiptOk = Boolean(receipt.ok && /被捕结算回执/.test(receipt.title) && /没收热钱/.test(receipt.desc) && /没收背包物资/.test(receipt.desc) && receipt.lostItems === assets.lostItemsExpected && receipt.lostCash !== null);
              const assetsOk = Boolean(cashZero && cashReceiptOk && markerSeized && bagOk && equipEqualArrest && equipEqualArrival && receiptOk && assets.removedSlots >= assets.markerBefore);
              assets.equipEqualArrest = equipEqualArrest;
              assets.equipEqualArrival = equipEqualArrival;
              assets.cashZero = cashZero;
              assets.cashReceiptOk = cashReceiptOk;
              assets.markerSeized = markerSeized;
              assets.bagOk = bagOk;
              assets.receiptOk = receiptOk;
              assets.ok = assetsOk;
              summary.observed.assets = { ...assets };
              summary.rows[ROW_ASSETS] = {
                status: "executed", ok: assetsOk,
                cashBefore: assets.cashBefore, cashAfterArrest: assets.cashAfter, cashAfterArrival: assets.cashAfterArrival,
                depositBefore: assets.depositBefore, depositAfter: assets.depositAfter,
                markerBefore: assets.markerBefore, markerAfterArrest: assets.markerAfterArrest, markerAfterArrival: assets.markerAfterArrival,
                nonNullBefore: assets.nonNullBefore, nonNullAfter: assets.nonNullAfter, removedSlots: assets.removedSlots,
                lostItemsExpected: assets.lostItemsExpected, receiptLostItems: receipt.lostItems, receiptLostCash: receipt.lostCash,
                receiptTitle: receipt.title, receiptDesc: receipt.desc.slice(0, 200), receiptActions: receipt.actions,
                equipBefore: assets.equipBefore, equipAfter: assets.equipAfter, equipAfterArrival: assets.equipAfterArrival,
                newItems: assets.newItems, retainedMismatch: assets.retainedMismatch,
                cashZero, cashReceiptOk, markerSeized, bagOk, receiptOk, equipEqualArrest, equipEqualArrival,
                limitation: assets.cashBefore === 0 ? "送监前基线现金为 0：现金没收为 0→0 的记录不构成正金额强证据（已记录实际值，不伪造）" : null,
              };
              if (assets.cashBefore === 0) summary.limitations.push("RN-1127-0277：送监前基线现金 cashBefore=0（未用 GM 给钱），现金清零断言以 0→0 记录 limitation；背包标记/装备保留/回执文本已实测。");
              addStep(testInfo, `${ROW_ASSETS} 送监后现金与物品处置`, assetsOk ? "passed" : "failed",
                `现金 ${assets.cashBefore}→被捕 ${assets.cashAfter}→旅馆 ${assets.cashAfterArrival}；存款 ${assets.depositBefore}→${assets.depositAfter}；标记 painkiller ${assets.markerBefore}→${assets.markerAfterArrest}→${assets.markerAfterArrival}；背包非空格 ${assets.nonNullBefore}→${assets.nonNullAfter}（移除 ${assets.removedSlots} 格，新增=${JSON.stringify(assets.newItems)} 保留错位=${JSON.stringify(assets.retainedMismatch)}）；装备被捕=${equipEqualArrest ? "一致" : JSON.stringify({ before: assets.equipBefore, after: assets.equipAfter })} 到店=${equipEqualArrival ? "一致" : "不一致"}；回执 title=${receipt.title || "无"} desc=${receipt.desc || "无"} 对账 lostCash=${receipt.lostCash}/${assets.cashBefore} lostItems=${receipt.lostItems}/${assets.lostItemsExpected}；原因=${assetsOk ? "无" : `cashZero=${cashZero} cashReceipt=${cashReceiptOk} marker=${markerSeized} bag=${bagOk} equip=${equipEqualArrest}/${equipEqualArrival} receipt=${receiptOk}`}`);

              // 关闭回执
              if (receipt.ok) {
                const dis = await clickDownedAction(page, "dismiss-arrest-receipt", { timeoutMs: 2_500 });
                const hidden = await pollUntil(() => readCustodyState(page), (s) => Boolean(s?.ok && s.downed.visible === false), { timeoutMs: 3_000, pollMs: 150, label: "b04-receipt-dismissed", log: false });
                summary.observed.receiptDismiss = { clickOk: dis.ok === true, hidden: hidden.ok === true, reason: dis.reason ?? null };
                await shot(page, testInfo, "08-receipt-dismissed.png", "关闭被捕结算回执后的旅馆场景");
              } else {
                await shot(page, testInfo, "08-receipt-dismissed.png", "被捕结算回执未出现现场（失败取证）");
              }
            }
          }
        }
      }
    } finally {
      try {
        const cleanup = await cleanupCustody(page, { testInfo, reason: `${CASE_ID}-cleanup` });
        let popRestore = null;
        if (botsPopChanged) {
          const target = botsPopBefore === false ? false : true;
          const r = await gmSetMiamiPopulation(page, "bots", target).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          popRestore = { ok: r?.ok === true, target, error: r?.error ?? null };
          await page.waitForTimeout(250).catch(() => undefined);
        }
        const itemsClean = await cleanupGmItemsToBaseline(page, invBaseline, CLEANUP_IDS).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { ...cleanup, popRestore, itemsClean, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" || cleanup.identity?.locKind === "motel" ? "passed" : "failed",
          `身份=${cleanup.identity?.identity ?? "未知"}；位置=${cleanup.identity?.locId ?? "无"}；清刷敌=${cleanup.bots?.ok === true ? "完成" : "异常"}；人口恢复=${popRestore ? (popRestore.ok ? `bots=${popRestore.target}` : "异常") : "无需"}；物品回收=${itemsClean.ok ? "完成" : "异常"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言
    if (summary.rows[ROW_JAIL]?.status === "executed") {
      expect(Boolean(copJail?.ok && copJail?.jailAction?.seen === true && copJail?.jailAction?.action?.method === "jail" && copJail?.after?.targetGone === true && copJail?.after?.arrestsDelta >= 1 && copJail?.after?.earningsDelta > 0),
        `巡警送监 AI 劫匪应完成 jail 读条、目标消失且拘捕奖励入账（ok=${copJail?.ok} action=${JSON.stringify(copJail?.jailAction ?? null)} after=${JSON.stringify(copJail?.after ?? null)} reason=${copJail?.reason ?? ""}）`).toBe(true); // A1
    }
    if (summary.rows[ROW_ARRIVAL]?.status === "executed") {
      expect(Boolean(arrival?.ok && arrival.state?.locId === "motel" && arrival.state?.player?.alive && !arrival.state?.player?.cuffed && !arrival.state?.player?.surrendered && !arrival.state?.loadingVisible),
        `送监后应加载完成并回旅馆且存活/解除被铐（arrival=${JSON.stringify({ ok: arrival?.ok, locId: arrival.state?.locId, locKind: arrival.state?.locKind, alive: arrival.state?.player?.alive, cuffed: arrival.state?.player?.cuffed, surrendered: arrival.state?.player?.surrendered, loading: arrival.state?.loadingVisible, reason: arrival?.reason })}）`).toBe(true); // A2
      expect(Boolean(!(arrival?.state?.panels ?? []).includes("intake")),
        `送监落点旅馆不应出现监狱船入场（intake）面板（source：intake 仅 prison 首次登船；panels=${JSON.stringify(arrival?.state?.panels ?? [])} legacy=${LEGACY_CSV_DIFF.slice(0, 60)}…）`).toBe(true); // A3
    }
    if (summary.rows[ROW_ASSETS]?.status === "executed") {
      expect(Boolean(assets?.downed?.ok && /被捕/.test(assets?.downed?.title ?? "") && /背包物品已没收/.test(assets?.downed?.desc ?? "") && /已装备物品保留/.test(assets?.downed?.desc ?? "")),
        `收监时应出现被捕失败屏（标题被捕！/文案背包物品已没收、已装备物品保留）（downed=${JSON.stringify(assets?.downed ?? null)}）`).toBe(true); // A4
      expect(Boolean(assets?.cashZero && assets?.cashReceiptOk && assets?.markerSeized && assets?.bagOk),
        `送监应没收主背包与现金并清空标记、不新增物品（cash ${assets?.cashBefore}→${assets?.cashAfter}/${assets?.cashAfterArrival} marker ${assets?.markerBefore}→${assets?.markerAfterArrest}/${assets?.markerAfterArrival} newItems=${JSON.stringify(assets?.newItems)} retainedMismatch=${JSON.stringify(assets?.retainedMismatch)} receiptCash=${receipt?.lostCash} receiptItems=${receipt?.lostItems}/${assets?.lostItemsExpected}）`).toBe(true); // A5
      expect(Boolean(assets?.equipEqualArrest && assets?.equipEqualArrival && assets?.receiptOk),
        `收监应保留装备 5 槽且被捕回执（没收热钱/没收背包物资数值）与快照对账一致（equipArrest=${assets?.equipEqualArrest} equipArrival=${assets?.equipEqualArrival} receipt=${JSON.stringify(receipt ?? null)}）`).toBe(true); // A6
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A7
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A8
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
