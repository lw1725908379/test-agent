/**
 * ROW-223 RN-1127-0278~0280｜射杀已投降者的处罚回归 / 收下贿赂金额与双方一致 / 受贿后放行身份恢复
 * 一句话目的：在迈阿密海滨特区（roam）用单账号产品真实流程验证：① 玩家执勤巡警（产品 joinPolice 配发 dp9_mk1）对 GM 刷出并
 * 已按 Q 投降（surrendered=true）的 camper 真实开火击杀：源码处罚=无击杀赏金（pay("illegal_kill",0)）、shift.warnings+1、
 * shift.kills 不变、earnings 增量=0、拘留点数 +16（surrenderingRobber=16，理由「攻击已投降嫌犯」）、出现处罚 toast
 * （「违规攻击投降嫌犯：无赏金，已记拘留点数」+「攻击已投降嫌犯 +16（…）」）；② 巡警上铐已投降 camper 后自动弹出 bribeOffer 面板
 * （AI 出价 X），真实点击「收下贿赂 $X」→ takeBotBribe：目标消失、本班收入 earnings 增加 X（巡警端收款）；③ 红名玩家被 AI 巡警
 * 上铐（arrest 逮捕令面板）→ 在面板按金额 X（bribe 按钮文案）真实点击「贿赂 $X」→ AI 巡警接受（银行扣款 X）→ bribe 结算屏
 * 「巡警 X 收下了 $X 买路钱…背包物品与装备均已保留」→ 真实点击 bribe-exit 确认放行 → 加载回旅馆 motel：存活、被铐/投降清除、
 * 身份恢复为城外身份（联机 hub identity=free）、装备 5 槽与背包保留、存款已扣 X 不返还。
 * 单账号限制：无第二真人端，RN-0279「双方一致」分两段真实执行（A 段巡警端 +X 与报价 X 一致；B 段劫匪端存款 -X 与回执 $X 一致），
 * 双真人同笔对账记 limitation；AI 劫匪的 bot.wealth 扣减不可从玩家侧读取。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 投降/喊话：police/index.ts:826-895；ai/index.ts:98-116 answerShout；data/police.ts POLICE_SHOUT。
 * - 射杀投降处罚：police/index.ts:2987-3031 copKilled/recordPoliceKill（surrendered/cuffed → warnings++、pay("illegal_kill",0)、
 *   toast「违规攻击投降嫌犯：无赏金，已记拘留点数」）；core/systems/detention.ts:152-195（+surrenderingRobber=16、reason
 *   「攻击已投降嫌犯」、addPoints toast）；core/data/detention.ts；police-identity-rules.json#detention。
 * - 行贿（AI 劫匪→玩家巡警）：human.ts:233-254 showOffers（bot offer）；police/index.ts:898-930 takeBotBribe（pay("bribe",X) 进
 *   shift.earnings；移除目标/inter）；custodySettlement.ts:199-210 botBribeOffer；ui/panels/policeCustody.ts:253-430 bribeOffer DOM
 *   （.rn-pc-bribe-offer[data-rn-component="bribe-offer-dialog"]、[data-stat="amount"|...]、button[data-role="accept"|"reject"]）。
 * - 行贿（玩家劫匪→AI 巡警）：custodyState.ts:164-207 arrestView/nextBribeMin/bribeBlock（仅 bankOpen+deposit）；police/index.ts:776-824
 *   offerBribe（aiRefusesBribe/amount<bribeDemand→refuseBribe；else bankTransact action bribe → finishBribe）；custodySettlement.ts:186-210
 *   bribeDemand；human.ts:593-612 finishBribe/confirmBribeExit；notices.ts:88-107 bribeEscaped；ui/hudDowned.ts:242-255 bribe-exit；
 *   ui/panels/policeCustody.ts:54-160 arrest 面板 DOM（section.rn-pc-arrest[data-rn-component="arrest-dialog"]、button[data-role="bribe"]、
 *   .rn-pc-amount-input[data-amount-input=1]、.rn-pc-arrest-ledger-row[data-row="deposit"]）。
 * - 放行/落点：net/host.ts:2332-2337（bribeDeparture→travel 不没收）、:2513,2290-2300（落点 motel→identity free）；
 *   net/host.ts:344-350 白名单（answerBribe/takeBotBribe/offerBribe/confirmBribeExit）。
 * - GM：game/server/gamesvr/room.ts:6271-6280,6401-6430,6602-6640；tools.ts:580-605,999-1085；god-guard.mjs。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam)→closeIntro→ensureInput→关闭迈阿密 bots 人口（GM setup，cleanup 恢复）→beginGodGuard
 *   （非 HP 校验：本 WI 不校验玩家 HP/护甲/受击/倒地/死亡；进入红名/刷警/真实开火，须锁血）→finally 清刷敌/恢复身份后 restoreGodGuard；
 * - GM 仅 setup/清理：身份切换、刷/清 AI、冻结围观警员/目标、人口开关；**不给钱/不发枪/不发道具**（巡逻手枪来自产品配发；
 *   B 段银行账户与存款以基线为准，未开户或存款 < 10000 时先用产品 GM 命令 deposit 开户存款（economy.gm.apply，不伪造）；
 * - 真实开火走 alignShotLane(5.5/4.8m，避开 police_prisoner 4m 交互菜单半径) + switchToWeaponSlot + fireG1StandingOnce
 *   （真实指针锁站定开火，≤16 次按产品伤害预算）；A 段前 gmClearBots 构造独立投降前置；交互走 resolveStand + 产品 actMenu；
 * - 等待全部产品状态驱动；证据 >1KB、result.json 增量中文 steps/shots；行级 executed/skipped；末尾 skippedRows 守卫。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv/closeIntro/ensureInput；基线（identity/cuffed/surrendered/detention/bankOpen/deposit/cash/equip/inv）；
 *            关闭 bots 人口；beginGodGuard；初始非 civilian/被铐/拘留 → 三行 state skip
 *   S1 RN-1127-0278：gmIdentity(police)（产品 joinPolice 配发）→ 检查 detention.points<4（避免 +16 触顶强制拘留）→
 *      shootSurrenderedCamperAndReadPenalty（刷 2 冻结警+1 camper→真实 Q 投降→截 00-surrendered-target.png→alignShotLane→
 *      切主武器→真实开火至死亡→读 warnings/kills/earnings/detention/toasts→截 01-shot-surrendered.png）
 *   S2 RN-1127-0279 A 段（巡警端）：gmIdentity(civilian)→gmIdentity(police)（干净班次）→ takeBotBribeFromOffer
 *      （刷 2 冻结警+1 camper→Q 投降→逮捕上铐→bribeOffer 面板 onOfferOpen 截 02-bribe-offer-cop.png→真实点击 accept→
 *      目标消失/面板关闭/earnings+X）→ 截 03-bribe-accepted-cop.png
 *   S3 RN-1127-0279 B 段 + RN-0280（劫匪端）：gmClearBots → gmIdentity(civilian) → 读 bankOpen/deposit（不足时 GM deposit 构造前置）
 *      → gmIdentity(criminal) → 截 04-before-bribe-robber.png → offerBribeAsRobberAndExit（刷 2 警→Q 投降→AI 上铐 arrest 面板→
 *      真实点「贿赂 $X」→ bribe 结算屏 onBribeDowned 截 05-bribe-accepted-robber.png→核对存款-X/背包装备保留→
 *      点击 bribe-exit→加载回 motel onArrived 截 06-after-bribe-motel.png→核对落点/身份/装备/背包/存款）
 *   Z 清理（finally）：cleanupCustody（关面板/downed 按钮/清刷敌/恢复身份）→ 恢复 bots 人口 → restoreGodGuard（身份恢复后）→
 *      attach steps/result；证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) 失败
 *   - input：ensureInput 失败；世界交互站位/菜单未就绪；面板/按钮点击失败；开火枪线/切武器失败
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；GM 刷警/刷敌失败；目标投降失败；
 *            基线拘留点数≥4（0278）；上铐未落库/逮捕令/行贿面板未出现；GM deposit 后仍无有效银行存款（0279-B/0280）；
 *            行贿未被 AI 接受（超出资金/门槛，记录 toasts）
 *
 * 资源预算：GM 刷 AI 每段 ≤3（cleanup gmClearBots + A 段前清场）；仅存款不足时 1 次 GM deposit（产品开户存款，无物品/发枪 GM）；god guard 按基线恢复；bots 人口开关恢复 true；
 *   RN-0278 记 1 次警告与 16 拘留点数（自然衰减）；RN-0279 A 本班收入 +X（随下游 cleanup 结束执勤进罚没箱，未主动领取）；
 *   B 段银行存款减少 X（玩家自付真实扣款，记录 limitation）；玩家最终位于旅馆 motel；预计耗时 100–180s（timeout 420s）。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-surrendered-target.png、01-shot-surrendered.png、02-bribe-offer-cop.png、03-bribe-accepted-cop.png、
 *   04-before-bribe-robber.png、05-bribe-accepted-robber.png、06-after-bribe-motel.png
 *
 * 断言顺序：已执行行硬断言（A1–A6）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A7）→ 截图清单（A8）→
 *   多行守卫 skippedRows=[]。
 * 预期耗时：100–180 秒（init 20–35s；0278 喊话+击杀 15–25s；0279A 20–30s；0279B+0280 30–45s；截图 8s；test.setTimeout 420s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmSetMiamiPopulation, gmClearBots, gmRunCommand } from "../flows/gm.mjs";
import { readCustodyState, waitCustody, setIdentityAndWait, cleanupCustody } from "../flows/b04-dev-b04-06.mjs";
import {
  shootSurrenderedCamperAndReadPenalty, takeBotBribeFromOffer, offerBribeAsRobberAndExit,
} from "../flows/b04-dev-b04-08.mjs";

const CASE_ID = "ROW-223";
const SCENE_ID = "roam";
const ROW_KILL = "RN-1127-0278";
const ROW_BRIBE = "RN-1127-0279";
const ROW_RELEASE = "RN-1127-0280";
const CASE_IDS = [ROW_KILL, ROW_BRIBE, ROW_RELEASE];
const SHOT_NAMES = [
  "00-surrendered-target.png", "01-shot-surrendered.png", "02-bribe-offer-cop.png", "03-bribe-accepted-cop.png",
  "04-before-bribe-robber.png", "05-bribe-accepted-robber.png", "06-after-bribe-motel.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-08", scene: SCENE_ID, rows: {}, observed: { setup: {}, cleanup: null, initial: null, killSurrendered: null, copBribe: null, robberBribe: null },
  gm: [], limitations: [
    "单账号无第二真人端：RN-0279 收下贿赂分两段真实执行——A 段玩家巡警收 AI 劫匪报价 X（earnings +X 与面板金额一致）；B 段玩家红名向 AI 巡警行贿 X（存款 -X 与回执 $X 一致）；双真人同一笔金额在两端同时对照需第二真人端（limitation），AI 劫匪 bot.wealth 扣减不可从玩家侧读取。",
    "RN-0279 旧 CSV「劫匪端现金减少 X」：源码 bribeBlock 仅接受银行存款（openBank/withdraw 后 deposit），实际为银行存款减少 X（现金 cash 不变）；按源码断言并记 limitation。",
    "RN-0278 旧口径「停职」已由 GDD-5A 统一为拘留点数单轨：记录 warnings+1、无赏金（earnings/kills 不变）、detention.points +16（surrenderingRobber）与处罚 toast。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0278~0280｜射杀已投降者的处罚回归 / 收下贿赂金额与双方一致 / 受贿后放行身份恢复",
      module: "战斗与警务", wi: "DEV-B04-08",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-223｜射杀投降处罚与行贿收监", () => {
  test("RN-1127-0278~0280｜射杀已投降者的处罚回归 / 收下贿赂金额与双方一致 / 受贿后放行身份恢复", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let botsPopBefore = null;
    let botsPopChanged = false;
    let killRes = null;
    let copBribe = null;
    let robberBribe = null;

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
      summary.observed.initial = {
        locId: st0.locId, locKind: st0.locKind, identity: st0.identity,
        cuffed: st0.player.cuffed, surrendered: st0.player.surrendered,
        detention: st0.detention, bankOpen: st0.bankOpen, deposit: st0.deposit, cash: st0.cash,
        equip: gearIds(st0.equip), invCounts: st0.invCounts,
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；拘留 points=${st0.detention.points} releaseIn=${st0.detention.releaseIn}；bankOpen=${st0.bankOpen} deposit=${st0.deposit} cash=${st0.cash}`);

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

        // ===== S1 RN-1127-0278 射杀已投降者处罚 =====
        const setPol = await setIdentityAndWait(page, "police");
        summary.gm.push({ action: "switchIdentity(police)", ok: setPol.ok, gm: setPol.gm ?? null });
        if (!setPol.ok) {
          markSkipped(testInfo, ROW_KILL, "state", `GM 切巡警失败（${setPol.reason ?? "unknown"}）`);
        } else if (Number(st0.detention.points ?? 0) >= 4) {
          markSkipped(testInfo, ROW_KILL, "state", `基线拘留点数过高（points=${st0.detention.points}，+16 将触顶 20 强制拘留）`);
        } else {
          killRes = await shootSurrenderedCamperAndReadPenalty(page, {
            testInfo, reason: `${CASE_ID}-kill-surrendered`, maxShots: 16,
            hooks: {
              onSurrendered: async () => { await shot(page, testInfo, "00-surrendered-target.png", "已按 Q 投降的 camper（surrendered=true）"); },
              onPenalty: async () => { await shot(page, testInfo, "01-shot-surrendered.png", "射杀投降目标后的处罚（警告/拘留点/无赏金）"); },
            },
          });
          summary.observed.killSurrendered = {
            ok: killRes.ok, stage: killRes.stage, reason: killRes.reason ?? null,
            targetId: killRes.targetId ?? null, dead: killRes.dead === true, lastHp: killRes.lastHp ?? null,
            shots: killRes.shots, lane: killRes.lane ?? null, weapon: killRes.weapon ?? null,
            prep: killRes.prep ?? null, shiftBefore: killRes.shiftBefore ?? null, shiftAfter: killRes.shiftAfter ?? null,
            earningsDelta: killRes.earningsDelta ?? null, killsDelta: killRes.killsDelta ?? null, warningsDelta: killRes.warningsDelta ?? null,
            detentionBefore: killRes.detentionBefore ?? null, detentionAfter: killRes.detentionAfter ?? null, detPointsDelta: killRes.detPointsDelta ?? null,
            penaltyToast: killRes.penaltyToast ?? null, detentionToast: killRes.detentionToast ?? null, freshToasts: killRes.freshToasts ?? [],
            targetAfter: killRes.targetAfter ?? null,
          };
          if (!killRes.ok) {
            if (["prepare", "shout"].includes(killRes.stage)) {
              markSkipped(testInfo, ROW_KILL, "state", `射杀前置未满足（${killRes.reason ?? killRes.stage}）`);
            } else if (killRes.stage === "lane") {
              markSkipped(testInfo, ROW_KILL, "input", `开火枪线/站位未就绪（${killRes.reason ?? "unknown"}）`);
            } else {
              summary.rows[ROW_KILL] = { status: "executed", ok: false, ...summary.observed.killSurrendered };
              addStep(testInfo, `${ROW_KILL} 射杀已投降者处罚`, "failed", `处罚未完整落库：${killRes.reason ?? "unknown"}`);
            }
          } else {
            summary.rows[ROW_KILL] = {
              status: "executed", ok: true,
              targetId: killRes.targetId, dead: true, shotCount: killRes.shots.filter((s) => s.ok).length,
              earningsDelta: killRes.earningsDelta, killsDelta: killRes.killsDelta, warningsDelta: killRes.warningsDelta,
              detPointsDelta: killRes.detPointsDelta, detentionBefore: killRes.detentionBefore, detentionAfter: killRes.detentionAfter,
              penaltyToast: killRes.penaltyToast, detentionToast: killRes.detentionToast, freshToasts: killRes.freshToasts,
            };
            addStep(testInfo, `${ROW_KILL} 射杀已投降者处罚`, "passed",
              `目标=${killRes.targetId} 死亡=${killRes.dead ? "是" : "否"} 开火成功=${killRes.shots.filter((s) => s.ok).length}/${killRes.shots.length}；warnings +${killRes.warningsDelta}，kills +${killRes.killsDelta}，earnings +${killRes.earningsDelta}；拘留点数 ${killRes.detentionBefore?.points}→${killRes.detentionAfter?.points}（+${killRes.detPointsDelta}）；处罚提示=${killRes.penaltyToast ?? "未捕获"}；拘留提示=${killRes.detentionToast ?? "未捕获"}`);
          }
        }

        // ===== S2 RN-1127-0279 A 段：玩家巡警收下 AI 劫匪贿赂 =====
        // S1 残留的 GM 冻结警员/投降 camper 会计入 answerShout 的 crims*3 门槛（ai/index.ts:98-116），
        // 先按产品 GM 清场再重新刷 2 警 + 1 camper 构造独立 A 段前置。
        const clearedBeforeA = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "clearBots(before-A)", ok: clearedBeforeA.ok === true });
        let aRes = null;
        let aSkip = null;
        let aHardFail = false;
        const stBeforeA = await readCustodyState(page);
        if (!stBeforeA.ok) {
          aSkip = { kind: "state", reason: "state-unavailable" };
        } else if (stBeforeA.identity === "police" && stBeforeA.police?.shift) {
          // 若拘留点数已接近/触顶（极端），先回平民再重新执勤（GM 结束执勤不消耗点数）
          if (Number(stBeforeA.detention.points ?? 0) >= 16) {
            await setIdentityAndWait(page, "civilian");
            const rejoin = await setIdentityAndWait(page, "police");
            if (!rejoin.ok) aSkip = { kind: "state", reason: `重新执勤失败（${rejoin.reason ?? "unknown"}）` };
          }
        } else {
          const clean = await setIdentityAndWait(page, "civilian");
          const rejoin = clean.ok ? await setIdentityAndWait(page, "police") : { ok: false, reason: clean.reason };
          if (!rejoin.ok) aSkip = { kind: "state", reason: `GM 切巡警失败（${rejoin.reason ?? "unknown"}）` };
        }
        if (aSkip) {
          markSkipped(testInfo, ROW_BRIBE, aSkip.kind, `巡警端前置不足：${aSkip.reason}`);
        } else {
          aRes = await takeBotBribeFromOffer(page, {
            testInfo, reason: `${CASE_ID}-cop-bribe`,
            hooks: {
              onOfferOpen: async () => { await shot(page, testInfo, "02-bribe-offer-cop.png", "巡警端劫匪行贿面板（AI 报价 X / 收下贿赂）"); },
            },
          });
          summary.observed.copBribe = {
            ok: aRes.ok, stage: aRes.stage, reason: aRes.reason ?? null, targetId: aRes.targetId ?? null,
            prep: aRes.prep ?? null, cuff: aRes.cuff ?? null, offer: aRes.offer ?? null,
            acceptClick: aRes.acceptClick ?? null, amount: aRes.amount ?? null, amountConsistent: aRes.amountConsistent === true,
            after: aRes.after ?? null, world: aRes.world ?? null,
          };
          if (aRes.ok) {
            await shot(page, testInfo, "03-bribe-accepted-cop.png", "巡警收下贿赂后（目标消失/本班收入增加）");
            addStep(testInfo, "S2 RN-1127-0279 A 段 巡警收下 AI 劫匪贿赂", "passed",
              `目标=${aRes.targetId}；面板报价=${aRes.offer?.amountText}（accept 文案=${aRes.offer?.acceptText}）；收下后目标消失=${aRes.after?.targetGone ? "是" : "否"} 面板关闭=${aRes.after?.offerClosed ? "是" : "否"}；本班收入 ${aRes.after?.shiftBefore?.earnings}→${aRes.after?.shiftAfter?.earnings}（+${aRes.after?.earningsDelta}，金额一致=${aRes.amountConsistent ? "是" : "否"}）`);
          } else {
            const stage = aRes.stage;
            if (stage === "accept") {
              aHardFail = true;
            } else if (["prepare", "shout"].includes(stage)) aSkip = { kind: "state", reason: `AI 劫匪未投降（${aRes.reason ?? stage}）` };
            else if (stage === "cuff") aSkip = { kind: /stand|select|menu|act-failed/.test(String(aRes.reason ?? "")) ? "input" : "state", reason: `上铐/交互失败（${aRes.reason ?? stage}）` };
            else if (stage === "offer") aSkip = { kind: "state", reason: `贿赂面板为空或金额为 0（${aRes.reason ?? stage}）` };
            else aSkip = { kind: "state", reason: `贿赂未完成（${aRes.reason ?? stage}）` };
            if (aSkip) markSkipped(testInfo, ROW_BRIBE, aSkip.kind, `巡警端：${aSkip.reason}`);
          }
        }

        // ===== S3 RN-1127-0279 B 段 + RN-0280：玩家红名向 AI 巡警行贿并放行回旅馆 =====
        await page.waitForTimeout(300).catch(() => undefined);
        let stNowB = await readCustodyState(page);
        if (stNowB.identity === "police") {
          await setIdentityAndWait(page, "civilian");
        }
        // 清场（可能残留 A 段冻结警员/目标）
        const cleared = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "clearBots(before-B)", ok: cleared.ok === true });
        let stBank = await readCustodyState(page);
        if (!stBank.bankOpen || Number(stBank.deposit ?? 0) < 10_000) {
          const bankBefore = { bankOpen: stBank.bankOpen === true, deposit: Number(stBank.deposit ?? 0) || 0 };
          const gmBank = await gmRunCommand(page, "deposit").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const waited = await waitCustody(page, (s) => s.bankOpen === true && Number(s.deposit ?? 0) >= 10_000,
            { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}-bank` });
          stBank = waited.state ?? (await readCustodyState(page));
          summary.gm.push({ action: "gmRunCommand(deposit)", ok: waited.ok, before: bankBefore,
            after: { bankOpen: stBank.bankOpen, deposit: stBank.deposit }, error: gmBank?.error ?? null });
        }
        const bankOpen = stBank.bankOpen === true;
        const deposit = Number(stBank.deposit ?? 0) || 0;
        summary.observed.setup.bank = { bankOpen, deposit, cash: stBank.cash ?? null };

        let bSkip = null;
        if (!bankOpen) bSkip = { kind: "state", reason: `银行未开户，源码行贿仅接受银行存款（bankOpen=false deposit=${deposit}）` };
        else if (deposit < 10_000) bSkip = { kind: "state", reason: `银行存款不足最低整档（deposit=${deposit} < 10000）` };

        if (!bSkip) {
          const setCrim = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(criminal)", ok: setCrim.ok, gm: setCrim.gm ?? null });
          if (!setCrim.ok) {
            bSkip = { kind: "state", reason: `GM 切红名失败（${setCrim.reason ?? "unknown"}）` };
          } else {
            await shot(page, testInfo, "04-before-bribe-robber.png", "行贿前红名劫匪（银行存款/背包装备基线）");
            robberBribe = await offerBribeAsRobberAndExit(page, {
              testInfo, reason: `${CASE_ID}-robber-bribe`,
              hooks: {
                onBribeDowned: async () => { await shot(page, testInfo, "05-bribe-accepted-robber.png", "行贿成交结算屏（巡警收下了 $X 买路钱，背包装备保留）"); },
                onArrived: async () => { await shot(page, testInfo, "06-after-bribe-motel.png", "放行后回旅馆（motel）：金额已扣/背包装备保留"); },
              },
            });
            summary.observed.robberBribe = {
              ok: robberBribe.ok, stage: robberBribe.stage, reason: robberBribe.reason ?? null,
              before: robberBribe.before ?? null, cops: robberBribe.cops ?? null, surrender: robberBribe.surrender ?? null,
              seq: robberBribe.seq ?? null, arrestPanel: robberBribe.arrestPanel ?? null, via: robberBribe.via ?? null,
              firstClick: robberBribe.firstClick ?? null, offerCommand: robberBribe.offerCommand ?? null, retry: robberBribe.retry ?? null,
              bribeResult: robberBribe.bribeResult ?? null, receipt: robberBribe.receipt ?? null,
              exitClick: robberBribe.exitClick ?? null, arrival: robberBribe.arrival ?? null, verify: robberBribe.verify ?? null,
            };
          }
        }
        // 结算 RN-1127-0279 / RN-1127-0280 行状态
        const bPanelReached = Boolean(robberBribe?.arrestPanel?.title);
        const bDownedVisible = Boolean(robberBribe?.bribeResult?.downedVisible);
        if (bSkip) {
          markSkipped(testInfo, ROW_RELEASE, bSkip.kind, `放行链路前置不足：${bSkip.reason}`);
          if (aHardFail) {
            summary.rows[ROW_BRIBE] = { status: "executed", ok: false, aEnd: summary.observed.copBribe ?? null, bEnd: null, reason: `巡警端成交后效果不完整（${aRes?.reason ?? "accept-incomplete"}）；劫匪端前置不足（${bSkip.reason}）` };
            addStep(testInfo, `${ROW_BRIBE} 收下贿赂金额一致`, "failed", `巡警端点击收下后效果不完整：${aRes?.reason ?? "unknown"}；劫匪端：${bSkip.reason}`);
          } else if (summary.rows[ROW_BRIBE]?.status !== "executed" && !skippedRows.includes(ROW_BRIBE)) {
            // 若 A 段成功但 B 跳过，行 0279 仍按 state skip（两端一致需 B 端）；记录 A 已执行观测
            markSkipped(testInfo, ROW_BRIBE, bSkip.kind, `劫匪端前置不足（${bSkip.reason}；A 段巡警端观测见 summary.observed.copBribe）`);
          }
        } else if (!bDownedVisible) {
          const stage = robberBribe?.stage ?? "prepare";
          const skipKind = ["prepare", "bank", "funds", "cops", "surrender", "cuff", "panel"].includes(stage) ? "state"
            : ["offer", "downed"].includes(stage) ? (String(robberBribe?.reason ?? "").includes("拒绝") || String(robberBribe?.reason ?? "").includes("资金") ? "state" : "input") : "state";
          const why = `劫匪行贿未进入成交结算（stage=${stage} ${robberBribe?.reason ?? ""}）`;
          markSkipped(testInfo, ROW_RELEASE, skipKind, why);
          if (aHardFail) {
            summary.rows[ROW_BRIBE] = { status: "executed", ok: false, aEnd: summary.observed.copBribe ?? null, bEnd: null, reason: `巡警端成交后效果不完整（${aRes?.reason ?? "accept-incomplete"}）；劫匪端：${why}` };
            addStep(testInfo, `${ROW_BRIBE} 收下贿赂金额一致`, "failed", `巡警端点击收下后效果不完整：${aRes?.reason ?? "unknown"}；劫匪端：${why}`);
          } else if (summary.rows[ROW_BRIBE]?.status !== "executed" && !skippedRows.includes(ROW_BRIBE)) {
            markSkipped(testInfo, ROW_BRIBE, skipKind, `劫匪端未成交（${why}；A 段=${aRes?.ok === true ? "ok" : aSkip?.reason ?? "未执行"}）`);
          }
        } else {
          // B 段已成交：0279 row 执行（若 A 段也 ok 则 ok=true；若 A 段 skip 则 0279 保留 skipped，0280 独立执行）
          const b279Ok = Boolean(
            bPanelReached && Number(robberBribe.arrestPanel?.uiAmount ?? 0) > 0
            && robberBribe.verify?.depositDeltaMatchesUi === true && robberBribe.verify?.receiptAmountMatches === true
            && robberBribe.verify?.receiptKeepsBagGear === true && robberBribe.verify?.cashUnchanged === true
            && robberBribe.verify?.equipSameAtDowned === true,
          );
          if (summary.rows[ROW_BRIBE]?.status !== "skipped") {
            const combinedOk = Boolean(aRes?.ok && b279Ok);
            summary.rows[ROW_BRIBE] = {
              status: "executed", ok: combinedOk,
              aEnd: aRes?.ok ? { amount: aRes.amount, amountText: aRes.offer?.amountText, acceptText: aRes.offer?.acceptText, amountConsistent: aRes.amountConsistent, earningsDelta: aRes.after?.earningsDelta, targetGone: aRes.after?.targetGone, offerClosed: aRes.after?.offerClosed } : null,
              bEnd: {
                panelTitle: robberBribe.arrestPanel?.title, bribeText: robberBribe.arrestPanel?.bribeText, uiAmount: robberBribe.arrestPanel?.uiAmount,
                depositBefore: robberBribe.before?.deposit, depositAfter: robberBribe.receipt?.depositAfter, depositDelta: robberBribe.receipt?.depositDelta,
                receiptTitle: robberBribe.receipt?.title, receiptDesc: (robberBribe.receipt?.desc ?? "").slice(0, 220), receiptAmount: robberBribe.receipt?.receiptAmount,
                via: robberBribe.via, verify: robberBribe.verify,
              },
              limitation: "单账号双端分段执行：A 段巡警端 +X 与 B 段劫匪端 -X 各自与界面/回执金额一致；双真人同笔对账需第二真人端",
            };
            addStep(testInfo, `${ROW_BRIBE} 收下贿赂金额一致（A 巡警端 + B 劫匪端）`, combinedOk ? "passed" : "failed",
              `A 段：报价 ${aRes?.offer?.amountText ?? "无"}（accept=${aRes?.offer?.acceptText ?? "无"}）→ 本班收入 +${aRes?.after?.earningsDelta ?? "无"}（一致=${aRes?.amountConsistent ? "是" : "否"}）；B 段：面板「${robberBribe.arrestPanel?.bribeText ?? "无"}」金额=${robberBribe.arrestPanel?.uiAmount ?? "无"} → 存款 ${robberBribe.before?.deposit ?? "无"}→${robberBribe.receipt?.depositAfter ?? "无"}（Δ=${robberBribe.receipt?.depositDelta ?? "无"}）；回执金额=${robberBribe.receipt?.receiptAmount ?? "无"}「${(robberBribe.receipt?.desc ?? "").slice(0, 80)}」；背包装备保留=${robberBribe.verify?.receiptKeepsBagGear ? "是" : "否"}；双端同笔=limitation`);
          } else {
            addStep(testInfo, "S3 RN-1127-0279 B 段 劫匪向 AI 巡警行贿", b279Ok ? "passed" : "failed",
              `B 段已成交（A 段此前 skip=${summary.rows[ROW_BRIBE]?.reason ?? "无"}）：面板金额=${robberBribe.arrestPanel?.uiAmount ?? "无"} 存款 ${robberBribe.before?.deposit ?? "无"}→${robberBribe.receipt?.depositAfter ?? "无"} 回执=${robberBribe.receipt?.receiptAmount ?? "无"} B段自洽=${b279Ok}`);
          }

          // RN-0280: 放行后身份恢复/旅馆落点
          const arr = robberBribe.arrival ?? {};
          const relOk = Boolean(
            robberBribe.exitClick?.ok && arr.ok && arr.locId === "motel" && arr.alive === true
            && arr.cuffed === false && arr.surrendered === false
            && arr.identity === "free"
            && robberBribe.verify?.equipSameAtArrival === true && robberBribe.verify?.invSameAtArrival === true
            && robberBribe.verify?.depositedAfterArrival === true,
          );
          summary.rows[ROW_RELEASE] = {
            status: "executed", ok: relOk,
            exitClick: robberBribe.exitClick, arrival: { ok: arr.ok, loadingSeen: arr.loadingSeen, locId: arr.locId, locKind: arr.locKind, identity: arr.identity, alive: arr.alive, cuffed: arr.cuffed, surrendered: arr.surrendered, deposit: arr.deposit, cash: arr.cash },
            equipSame: robberBribe.verify?.equipSameAtArrival === true, invSame: robberBribe.verify?.invSameAtArrival === true,
            depositedAfterArrival: robberBribe.verify?.depositedAfterArrival === true,
            legacyNote: "源码网：联机 hub 落点 motel enterHome externalCycle → identity='free'（host.ts:2290-2300）；bribeDeparture 放行保留背包与装备（host.ts:2332-2337 forfeitCriminalInCity→travel）",
          };
          addStep(testInfo, `${ROW_RELEASE} 受贿后放行身份恢复`, relOk ? "passed" : "failed",
            `放行确认点击=${robberBribe.exitClick?.ok ? "是" : "否"}；落点=${arr.locId ?? "无"}/${arr.locKind ?? "无"}（加载出现=${arr.loadingSeen ? "是" : "否"}）；存活=${arr.alive === true ? "是" : "否"}；cuffed=${arr.cuffed === false ? "已清" : "仍在"} surrendered=${arr.surrendered === false ? "已清" : "仍在"}；identity=${arr.identity ?? "无"}（source free）；装备保留=${robberBribe.verify?.equipSameAtArrival ? "是" : "否"}；背包保留=${robberBribe.verify?.invSameAtArrival ? "是" : "否"}；存款=${arr.deposit ?? "无"}（到店仍扣减=${robberBribe.verify?.depositedAfterArrival ? "是" : "否"}）`);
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
        let guardRestore = null;
        if (godGuard) guardRestore = await restoreGodGuard(page, godGuard, { why: CASE_ID }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.observed.cleanup = { ...cleanup, popRestore, guardRestore };
        addStep(testInfo, "Z 收尾清理", cleanup.identity?.identity === "civilian" || cleanup.identity?.locKind === "motel" ? "passed" : "failed",
          `身份=${cleanup.identity?.identity ?? "未知"}；位置=${cleanup.identity?.locId ?? "无"}；清刷敌=${cleanup.bots?.ok === true ? "完成" : "异常"}；人口恢复=${popRestore ? (popRestore.ok ? `bots=${popRestore.target}` : "异常") : "无需"}；锁血恢复=${guardRestore ? (guardRestore.ok ? `基线=${guardRestore.before}→${guardRestore.after}` : `异常(${guardRestore.reason ?? "unknown"})`) : "无需"}`);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言
    if (summary.rows[ROW_KILL]?.status === "executed") {
      expect(Boolean(killRes?.dead === true && killRes?.shots?.some((s) => s.ok) && killRes?.targetAfter && (killRes.targetAfter.alive === false || killRes.targetAfter.removed === true || (killRes.targetAfter.hp != null && killRes.targetAfter.hp <= 0))),
        `对被喊话投降的 camper 真实开火应生效并致其死亡（dead=${killRes?.dead} shots=${JSON.stringify(killRes?.shots ?? [])} targetAfter=${JSON.stringify(killRes?.targetAfter ?? null)}）`).toBe(true); // A1
      expect(Boolean(killRes?.ok && killRes.warningsDelta >= 1 && killRes.killsDelta === 0 && killRes.earningsDelta === 0 && killRes.detPointsDelta === 16 && killRes.penaltyToast && (killRes.detentionToast || (killRes.freshToasts ?? []).some((t) => /攻击已投降嫌犯/.test(t)))),
        `射杀已投降者应触发处罚：warnings+1、无赏金（kills/earnings 不变）、拘留点数+16、出现处罚提示（warningsΔ=${killRes?.warningsDelta} killsΔ=${killRes?.killsDelta} earningsΔ=${killRes?.earningsDelta} detΔ=${killRes?.detPointsDelta} det ${JSON.stringify(killRes?.detentionBefore ?? null)}→${JSON.stringify(killRes?.detentionAfter ?? null)} penaltyToast=${killRes?.penaltyToast ?? "无"} detToast=${killRes?.detentionToast ?? "无"} fresh=${JSON.stringify(killRes?.freshToasts ?? [])}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_BRIBE]?.status === "executed") {
      expect(Boolean(copBribe?.ok && Number(copBribe.amount ?? 0) > 0 && copBribe.amountConsistent === true && copBribe.after?.targetGone === true && copBribe.after?.offerClosed === true && copBribe.after?.earningsDelta === Number(copBribe.amount)),
        `巡警收下 AI 劫匪贿赂：面板金额 X>0、accept 文案金额一致、目标消失、本班收入增加 X（a=${JSON.stringify({ ok: copBribe?.ok, amount: copBribe?.amount, offer: copBribe?.offer ? { amountText: copBribe.offer.amountText, acceptText: copBribe.offer.acceptText } : null, consistent: copBribe?.amountConsistent, after: copBribe?.after ?? null })}）`).toBe(true); // A3
      expect(Boolean(robberBribe?.arrestPanel?.uiAmount > 0 && robberBribe.bribeResult?.downedVisible === true && /贿赂/.test(robberBribe.bribeResult?.title ?? "") && /收下了/.test(robberBribe.bribeResult?.desc ?? "") && robberBribe.verify?.depositDeltaMatchesUi === true && robberBribe.verify?.receiptAmountMatches === true && robberBribe.verify?.receiptKeepsBagGear === true && robberBribe.verify?.cashUnchanged === true && robberBribe.verify?.equipSameAtDowned === true),
        `劫匪向 AI 巡警行贿：逮捕令面板显示贿赂金额 X、成交后银行存款减少 X 且回执含「收下了 $X 买路钱…背包物品与装备均已保留」、背包/装备未被没收（uiAmount=${robberBribe?.arrestPanel?.uiAmount} bribeText=${robberBribe?.arrestPanel?.bribeText} result=${JSON.stringify(robberBribe?.bribeResult ?? null)} verify=${JSON.stringify(robberBribe?.verify ?? null)} deposit=${robberBribe?.before?.deposit}→${robberBribe?.receipt?.depositAfter}）`).toBe(true); // A4
    }
    if (summary.rows[ROW_RELEASE]?.status === "executed") {
      const arr = robberBribe?.arrival ?? {};
      expect(Boolean(robberBribe?.exitClick?.ok && arr.ok && arr.locId === "motel" && arr.alive === true && arr.cuffed === false && arr.surrendered === false && arr.identity === "free"),
        `受贿放行后应离开城市回旅馆：加载完成、存活、被铐/投降清除、身份恢复为城外身份 free（arrival=${JSON.stringify(arr ?? null)} click=${JSON.stringify(robberBribe?.exitClick ?? null)}）`).toBe(true); // A5
      expect(Boolean(robberBribe?.verify?.equipSameAtArrival === true && robberBribe?.verify?.invSameAtArrival === true && robberBribe?.verify?.depositedAfterArrival === true),
        `受贿放行应保留装备与背包、银行存款保持已扣 X（verify=${JSON.stringify(robberBribe?.verify ?? null)}）`).toBe(true); // A6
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
