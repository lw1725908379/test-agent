/**
 * ROW-224 RN-1127-0281/0282/0284｜贿赂金额正好等于随身现金 / 余额不足时贿赂失败 / 送监资产核对及受贿双方余额
 * 一句话目的：在迈阿密海滨特区（roam）单账号产品真实流程验证：① RN-1127-0284 第一部分：玩家执勤巡警（GM 切巡警）
 * 对已按 Q 投降的 camper 真实上铐→自动弹出 bribeOffer 面板→真实点「拒绝」→把已铐劫匪「送监」→等 jail 读条（7s）完成、
 * 目标从场内移除、拘捕奖励入账（shift.arrests+1、shift.earnings 增加；资产处置=证物收监+拘捕奖励，无场景加载）；
 * ② RN-1127-0282：红名被 AI 巡警上铐（arrest 逮捕令面板）后「余额不足/未开户」无法完成行贿——面板贿赂按钮禁用并给出
 * 原因（「未开通银行账户：贿赂只接受银行存款」/「没有可用于贿赂的银行存款」），或（存款>0 但不足一档）先产品命令
 * offerBribe 出价 > 存款被拒（ack/ret「资金不足」），再真实点击默认金额（=全部存款 all-in）被 AI 拒收（toast「巡警拒绝了
 * 你的贿赂」，面板转为「上次出价…被拒，银行存款不够再加价」禁用）——全程未成交、仍被铐、面板仍在、deposit/cash 不变、
 * 无 bribe 结算屏；③ RN-1127-0284 第二部分：另开一轮红名行贿——真实点击逮捕令面板「贿赂 $X」（默认一档 10000，若被拒
 * 按面板价加价一档，等 retrySec 3s 重试 ≤3 档）→ AI 巡警接受（bankTransact action=bribe 扣存款）→ bribe 结算屏
 * 「巡警 X 收下了 $X 买路钱，你成功撤离了城市。背包物品与装备均已保留。」→ 真实点击 bribe-exit → 加载回旅馆 motel：
 * 存活、非被铐/投降、装备/背包保留、deposit 减少 X、cash 不变；④ RN-1127-0281：再次进城后行贿金额正好等于全部存款
 * （all-in remainder：真实在 .rn-pc-amount-input 填入 min(deposit,1.5M) → 按钮金额同步 → 真实点击成交）→ 存款清零
 * （deposit≤1.5M 时）/上限 1.5M 差额（deposit>1.5M 记 limitation）→ 放行回 motel 存活。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a 只读）：
 * - 行贿规则：core/systems/police/custodyState.ts:164-207（arrestView/nextBribeMin/bribeBlock：仅 bankOpen+deposit；
 *   金额须 BRIBE.step=10000 整数倍或 allIn=BRIBE.remainder && amount===deposit 押上全部存款；!bankOpen||deposit<amount
 *   → NOTICE.bribeFunds「资金不足」；被拒后 rec.rejected/nextOfferAt/加价、retrySec=3s）。
 * - AI 巡警回应：core/systems/police/index.ts:776-824 offerBribe（aiRefusesBribe；amount<bribeDemand→refuseBribe
 *   toast「巡警拒绝了你的贿赂」+openArrest；else bankTransact action="bribe"→finishBribe）；custodySettlement.ts:186-210
 *   bribeDemand=min(1.5M, ceil(max(arrestReward, stake*35%)/10000)*10000)；human.ts:365-380 refuseBribe、:593-612
 *   finishBribe/confirmBribeExit；core/data/notices.ts:44,93,103-107（DOWN_SCREEN.bribeTitle「贿赂」、bribeEscaped
 *   「巡警 X 收下了 $X 买路钱，你成功撤离了城市。背包物品与装备均已保留。」）；ui/hudDowned.ts:242-255（bribe-exit）。
 * - 面板 DOM/禁用口径：ui/panels/policeCustody.ts:54-169,202-206（arrestNow floor/limit、arrestBribeBlock 余额口径原因、
 *   onBribe→g.act("police.offerBribe",{amount:bid})，sync error→g.toast）；ui-components/web/police/arrest-dialog/index.ts:199,288
 *   （bribeBtn disabled = Boolean(reason)）；cards.ts:150（.rn-pc-arrest-card-reason）。
 * - 送监：police/human.ts:424-446 startJail（JAIL_SEC=7s「正在收监」）→human.ts:619-642 jailBot（logEvidence/rewardArrest/
 *   removeChar）；police/index.ts:2630-2680 registerInteraction("police_cuffed" 送监/jail)。
 * - 放行/落点：net/host.ts:344-350 白名单（offerBribe/confirmBribeExit）、:2332-2337（bribeDeparture→travel 不没收）、
 *   :2513,2290-2300（落点 motel→identity free）。
 * - 银行前置与 AI 门槛：backend/remote/gm.ts:21-33,183-197（GM_COMMAND_KIND_DEPOSIT→economy.gm.apply，
 *   「银行已入账…（已自动开户）」）、game/server/gamesvr/room.ts:3752-3783,5952（冷轨 bank/bank_open 落库）；
 *   custodySettlement.ts:186-197（bribeDemand=min(1.5M, ceil(max(arrestReward, stake*35%)/10000)*10000)，
 *   需按面板合法档位逐档加价到门槛，不是固定 3 档）。
 * - GM 存款签收：redname-server/services/economy/internal/service/gm/grant.go:31-85（GMGrantDelivery 写不可变待领快递柜，
 *   持席直推 best-effort、下次 OpenScene 兜底）、services/admin/internal/service/gm/economy.go:422-453
 *   （delivery_id 非空即 pending_inbox）；gm.mjs#reenterSceneForClaim 经 leaveScene→map→travel.go 重进签收。
 *
 * 设计原则：
 * - 单 test 一次前置：initTestEnv(roam)→closeIntro→ensureInput→关闭迈阿密 bots 人口（GM setup，cleanup 恢复）→
 *   beginGodGuard（非 HP 校验：本 WI 不校验玩家 HP/护甲/受击/倒地/死亡；进入红名/刷警/真实上铐，须锁血）→
 *   finally 先 cleanupCustody（清刷敌/恢复身份/产品确认收监或重生）后 restoreGodGuard；
 * - GM 仅 setup/清理：身份切换、刷/清 AI、人口开关，及银行前置不足时一次产品 GM `deposit` 开户存款（前后记录
 *   bankOpen/deposit/cash 基线，存款由两轮真实行贿自然扣减）；**不发物品/不发枪/不直接改断言**；按源码口径分支
 *   （LOW：GM deposit 后仍不足才是失败证据并记 state skip；OK：存款≥10000 → 0282 借同一逮捕回合的余额不足出价
 *   + 0284 两部分 + 0281 全部存款边界）；旧 CSV「随身现金」口径按源码改「银行存款」并记 limitation；
 * - 等待全部产品状态驱动（arrest 面板/bribe 结算屏/加载落点/toast/存款余额均回读）；证据 >1KB、result.json 增量中文
 *   steps/shots；行级 executed/skipped；末尾 skippedRows 守卫（多行 spec 必须 []）。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(roam)/closeIntro/ensureInput；基线（identity/cuffed/surrendered/detention/bankOpen/deposit/cash/
 *            equip/inv）；关闭 bots 人口；beginGodGuard；初始非 civilian/被铐/拘留 → 三行 state skip
 *   S1 RN-1127-0284 第一部分：setIdentityAndWait(police) → sendCamperToJailAsCop（刷 2 冻结警+1 camper→Q 投降→逮捕上铐→
 *      bribeOffer 面板→真实点 reject→送监→jail 7s→目标消失+arrests+1+earnings 增加）：
 *      截 00-cop-reject-offer.png（onCuffed）/01-cop-jailing.png（onJailAction）/02-cop-target-gone.png（onTargetGone）
 *   S2 切平民读银行基线：gmClearBots → 若非平民 setIdentityAndWait(civilian) → 读 bankOpen/deposit/cash →
 *      不足时 gmRunCommand(deposit) + waitCustody 轮询冷轨落库；未落库再 reenterSceneForClaim 重进签收
 *      （S2 银行前置构造步骤记录前后基线/GM 回执/签收结果）
 *   S3 分支 LOW（GM deposit 后仍 !bankOpen || deposit < 10000，仅失败证据路径）：
 *      setIdentityAndWait(criminal) → executeRobberBribe：
 *        L0（!bankOpen||deposit===0）：mode=command amount=10000，截 03-insufficient-panel.png（onArrestOpen：面板禁用+
 *           原因）→ 读 ack/ret 含「资金不足」→ 截 04-insufficient-after.png；
 *        L1（0<deposit<10000）：mode=ui-default preCommand={amount: deposit+10000}（acck 资金不足）→ 真实点默认金额
 *           （=全部存款 all-in）→ 期望 toast「巡警拒绝了你的贿赂」→ 截 04-insufficient-after.png（面板转禁用原因）；
 *      RN-0281/RN-0284 记 state skip（余额不足）；三行守卫走 skippedRows。
 *   S4 分支 OK（bankOpen && deposit >= 10000）：
 *      S4a 同一逮捕回合：setIdentityAndWait(criminal) → executeRobberBribe(mode="ui-default", preCommand: deposit<1.5M ?
 *          {amount: min(1.5M, deposit+10000)} : null, retryOnReject:10（逐档加价到 bribeDemand）, hooks:
 *          onAmountReady→04-arrest-before-bribe.png,
 *          onDowned→05-robber-bribe-receipt.png, onArrived→06-robber-bribe-motel.png)：
 *            0282 = preCommand（>存款出价 ack/ret「资金不足」，状态未变）；
 *            0284B = 真实点击默认「贿赂 $10000」/被拒加价重试→成交回执→bribe-exit→motel；
 *      S4b RN-0281：确保在 motel/城内自由态（必要时 cleanup+waitArriveMotel）→ reenterRoam → setIdentityAndWait(criminal)
 *          → deposit2<10000 则 state skip / deposit2>=10000 → executeRobberBribe(mode="all-in", hooks:
 *          onAmountReady→07-allin-before-bribe.png, onDowned→08-allin-receipt.png, onArrived→09-allin-motel.png)
 *          （真实填输入框=min(deposit2,1.5M)→按钮金额同步→点击→成交→deposit=0/差上限）。
 *   Z 清理（finally）：cleanupCustody（关面板/downed 按钮/清刷敌/恢复身份）→ 恢复 bots 人口 → restoreGodGuard（身份
 *      恢复后）→ attach steps/result；证据完整性/截图清单/多行守卫 skippedRows=[]。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(roam) / reenterRoam 失败
 *   - input：ensureInput 失败；上铐/送监/世界交互站位或菜单未就绪；面板按钮点击失败；金额输入框未同步
 *   - state：初始非普通游客/被铐/已投降/拘留中；锁血守卫未就绪；GM 身份切换失败；GM 刷警/刷敌失败；目标未投降；
 *            上铐未落库/逮捕令面板未出现；产品 GM deposit 后仍未开户或存款不足（附源码/实测证据）；行贿被 AI 拒收
 *            （逐档加价 ≤10 档仍被拒）；offerBribe「资金不足」回执未捕获（ack=null 且状态未变，记录实际）
 *
 * 资源预算：GM 刷 AI 每段 ≤3（cleanup gmClearBots）；仅存款不足时一次产品 GM deposit 开户存款（无物品/发枪 GM，
 *   开户状态为账号级持久前置，存款由真实行贿扣减）；god guard 按基线恢复；bots 人口开关恢复 true；
 *   巡警送监使 shift.earnings 增加 X（补差见 A1，最终随 cleanup 结束执勤）；行贿扣款为玩家银行存款（真实扣款，记录
 *   depositBefore→depositAfter，RN-0284B -X、RN-0281 清零/上限）；玩家最终位于旅馆 motel；预计耗时 150–260s。
 *
 * 证据清单（全部行执行路径，与 assert.json evidence.screenshots 一一对应）：
 *   00-cop-reject-offer.png、01-cop-jailing.png、02-cop-target-gone.png、04-arrest-before-bribe.png、
 *   05-robber-bribe-receipt.png、06-robber-bribe-motel.png、07-allin-before-bribe.png、08-allin-receipt.png、
 *   09-allin-motel.png（LOW 分支仅 GM deposit 失败时另截 03-insufficient-panel.png / 04-insufficient-after.png，
 *   该分支有 state skip 行，按 skip 路径提交，不进入全部执行行断言）
 *
 * 断言顺序：已执行行硬断言（A1–A4）→ 若有 skippedRows 统一 data-precondition skip → 证据完整性（A5）→ 截图清单（A6）→
 *   多行守卫 skippedRows=[]（A7）。
 * 预期耗时：200–420 秒（init 20–35s；S1 巡警送监 25–35s；S4a 0282+0284B 逐档加价 40–90s；motel→roam 30–90s；0281 20–35s；
 *   截图 10s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmSetMiamiPopulation, gmClearBots, gmRunCommand, reenterSceneForClaim } from "../flows/gm.mjs";
import { readCustodyState, waitCustody, setIdentityAndWait, cleanupCustody, waitArriveMotel } from "../flows/b04-dev-b04-06.mjs";
import { sendCamperToJailAsCop } from "../flows/b04-dev-b04-07.mjs";
import { executeRobberBribe, readArrestBribeView, reenterRoam, BRIBE_MAX } from "../flows/b04-dev-b04-09.mjs";

const CASE_ID = "ROW-224";
const SCENE_ID = "roam";
const ROW_ALLIN = "RN-1127-0281";
const ROW_INSUFFICIENT = "RN-1127-0282";
const ROW_JAIL_BRIBE = "RN-1127-0284";
const CASE_IDS = [ROW_ALLIN, ROW_INSUFFICIENT, ROW_JAIL_BRIBE];
const SHOT_NAMES = [
  "00-cop-reject-offer.png", "01-cop-jailing.png", "02-cop-target-gone.png",
  "04-arrest-before-bribe.png", "05-robber-bribe-receipt.png", "06-robber-bribe-motel.png",
  "07-allin-before-bribe.png", "08-allin-receipt.png", "09-allin-motel.png",
];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B04-09", scene: SCENE_ID, branch: null, rows: {},
  observed: { setup: {}, cleanup: null, initial: null, jail: null, bank: null, insufficient: null, robberBribe: null, allIn: null },
  gm: [],
  limitations: [
    "旧 CSV「随身现金 500/100」（RN-0281/0282）与「受贿双方余额/现金」：源码 bribeBlock 仅接受银行存款（bankOpen+deposit；BRIBE.step=10000 整档或 allIn=BRIBE.remainder && amount===deposit 押上全部存款），实际为银行存款扣减（cash 不变）；按源码口径断言并记 limitation。",
    "单账号无第二真人端：RN-1127-0284 分两段真实执行——A 段玩家巡警拒贿并把 AI 劫匪送监（jailBot 证物收监+rewardArrest 入账、目标移除无场景加载）；B 段玩家红名向 AI 巡警行贿（bankTransact action=bribe 扣存款、回执与放行）；「双方余额」以两段各自入场/回执数值记录，双真人同笔对账记 limitation；旧 CSV「送监回监狱船」与源码 removeChar（无场景加载）差异记 legacyCsvDiff。",
    "RN-1127-0281 全部存款 upper 边界：源码 BRIBE.max=1,500,000；deposit>1.5M 时无法以单个报价等于全部存款，按合法上限 1.5M 成交并记录 depositBefore-depositAfter=1.5M。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0281/0282/0284｜贿赂金额正好等于随身现金 / 余额不足时贿赂失败 / 送监资产核对及受贿双方余额",
      module: "战斗与警务", wi: "DEV-B04-09",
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
const sumInv = (counts) => Object.values(counts ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-224｜追捕投降拘捕行贿收监", () => {
  test("RN-1127-0281/0282/0284｜贿赂金额正好等于随身现金 / 余额不足时贿赂失败 / 送监资产核对及受贿双方余额", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    let godGuard = null;
    let botsPopBefore = null;
    let botsPopChanged = false;
    let jailRes = null;
    let jailHardFail = false;
    let insFail = null; // 0282 失败归因（未执行原因/观测）
    let bribeB = null;
    let allIn = null;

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
        equip: gearIds(st0.equip), invCount: sumInv(st0.invCounts),
      };
      addStep(testInfo, "S0 场景就绪", "passed",
        `场景=${st0.locId}/${st0.locKind}；身份=${st0.identity}；被铐=${st0.player.cuffed}；拘留 points=${st0.detention.points} releaseIn=${st0.detention.releaseIn}；bankOpen=${st0.bankOpen} deposit=${st0.deposit} cash=${st0.cash}；装备=${JSON.stringify(gearIds(st0.equip))}`);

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

        // ===== S1 RN-1127-0284 第一部分：巡警拒贿并送监 AI 劫匪 =====
        let jailSkip = null;
        const setPol = await setIdentityAndWait(page, "police");
        summary.gm.push({ action: "switchIdentity(police)", ok: setPol.ok, gm: setPol.gm ?? null });
        if (!setPol.ok) {
          jailSkip = { kind: "state", reason: `GM 切巡警失败（${setPol.reason ?? "unknown"}）` };
        } else {
          jailRes = await sendCamperToJailAsCop(page, {
            testInfo, reason: `${CASE_ID}-cop-jail`,
            hooks: {
              onCuffed: async () => { await shot(page, testInfo, "00-cop-reject-offer.png", "巡警上铐劫匪后拒绝其贿赂报价（bribeOffer 面板已关闭）"); },
              onJailAction: async () => { await shot(page, testInfo, "01-cop-jailing.png", "巡警选「送监」后的收监读条（正在收监 7s）"); },
              onTargetGone: async () => { await shot(page, testInfo, "02-cop-target-gone.png", "送监完成：目标移除、拘捕奖励入账"); },
            },
          });
          summary.observed.jail = {
            ok: jailRes.ok, stage: jailRes.stage, reason: jailRes.reason ?? null, targetId: jailRes.targetId ?? null,
            prep: jailRes.prep ?? null,
            cuff: jailRes.cuff ? {
              ok: jailRes.cuff.ok, cuffActionSeen: jailRes.cuff.cuffActionSeen, cuffMs: jailRes.cuff.cuffMs,
              bribeOffer: jailRes.cuff.bribeOffer ?? null, offerClosed: jailRes.cuff.offerClosed === true,
              reject: jailRes.cuff.reject ?? null, stage: jailRes.cuff.stage ?? null, reason: jailRes.cuff.reason ?? null,
              stand: jailRes.cuff.stand ?? null, select: jailRes.cuff.select ?? null,
            } : null,
            jailStand: jailRes.jailStand ?? null, jailSelect: jailRes.jailSelect ?? null,
            jailAction: jailRes.jailAction ?? null, after: jailRes.after ?? null,
          };
          if (!jailRes.ok) {
            const stg = jailRes.stage;
            if (stg === "jail" && jailRes.jailAction?.seen === true) {
              // 收监动作已开始但目标未移除/奖励未入账 → 视为执行异常（OK 分支 0284 行硬断言失败）
              jailHardFail = true;
              addStep(testInfo, "S1 巡警拒贿并送监", "failed", `送监链未完整：${jailRes.reason ?? "unknown"}`);
            } else if (["prepare", "shout", "cops", "target", "identity"].includes(stg)) {
              jailSkip = { kind: "state", reason: `巡警送监前置不足（stage=${stg} ${jailRes.reason ?? ""}）` };
            } else if (stg === "cuff" || stg === "jail-menu") {
              jailSkip = { kind: /stand|select|menu|act-failed|disabled/.test(String(jailRes.reason ?? "")) ? "input" : "state", reason: `上铐/送监交互未就绪（stage=${stg} ${jailRes.reason ?? ""}）` };
            } else {
              jailSkip = { kind: "state", reason: `送监链未完整（stage=${stg} ${jailRes.reason ?? ""}）` };
            }
          } else {
            addStep(testInfo, "S1 RN-1127-0284 巡警拒贿并送监", "passed",
              `目标=${jailRes.targetId}；投降后上铐=${jailRes.cuff?.cuffActionSeen ? "是" : "否"}；报价面板出现过=${jailRes.cuff?.bribeOffer?.panelVisible ? `是（${jailRes.cuff?.bribeOffer?.amountText ?? ""}）` : "否"}；拒绝点击=${jailRes.cuff?.reject?.ok ? "是" : "否"} 面板关闭=${jailRes.cuff?.offerClosed ? "是" : "否"}；送监动作=${jailRes.jailAction?.seen ? `${jailRes.jailAction?.action?.label ?? "jail"}` : "否"}；目标移除=${jailRes.after?.targetGone ? "是" : "否"}；arrests +${jailRes.after?.arrestsDelta}；earnings +${jailRes.after?.earningsDelta}`);
          }
        }

        // ===== S2 清场并读银行基线 =====
        await page.waitForTimeout(250).catch(() => undefined);
        const cleared1 = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary.gm.push({ action: "clearBots(after-S1)", ok: cleared1.ok === true });
        let stNow = await readCustodyState(page);
        if (stNow.identity === "police") {
          const back = await setIdentityAndWait(page, "civilian");
          summary.gm.push({ action: "switchIdentity(civilian)", ok: back.ok, gm: back.gm ?? null });
          stNow = await readCustodyState(page);
        }
        const bank = { bankOpen: stNow.bankOpen === true, deposit: Number(stNow.deposit ?? 0) || 0, cash: Number(stNow.cash ?? 0) || 0 };
        summary.observed.bank = { ...bank };
        addStep(testInfo, "S2 银行账户与存款基线", "passed",
          `bankOpen=${bank.bankOpen}；deposit=${bank.deposit}；cash=${bank.cash}；分支=${bank.bankOpen && bank.deposit >= 10_000 ? "OK(>=10000)" : "LOW(<10000/未开户)"}`);

        if (!bank.bankOpen || bank.deposit < 10_000) {
          const bankBefore = { bankOpen: bank.bankOpen, deposit: bank.deposit, cash: bank.cash };
          const gmBank = await gmRunCommand(page, "deposit").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          const waited = await waitCustody(page, (s) => s.bankOpen === true && Number(s.deposit ?? 0) >= 10_000,
            { timeoutMs: 15_000, pollMs: 250, label: `${CASE_ID}-bank` });
          let claim = null;
          let settled = waited;
          if (!waited.ok && gmBank?.ok === true) {
            claim = await reenterSceneForClaim(page, { locId: SCENE_ID, timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            await closeIntro(page).catch(() => undefined);
            await ensureInput(page, { timeoutMs: 6_500 }).catch(() => ({ ok: false }));
            settled = await waitCustody(page, (s) => s.bankOpen === true && Number(s.deposit ?? 0) >= 10_000,
              { timeoutMs: 20_000, pollMs: 250, label: `${CASE_ID}-bank-claim` });
          }
          const stBank = settled.state ?? (await readCustodyState(page));
          bank.bankOpen = stBank.bankOpen === true;
          bank.deposit = Number(stBank.deposit ?? 0) || 0;
          bank.cash = Number(stBank.cash ?? 0) || 0;
          const bankAfter = { bankOpen: bank.bankOpen, deposit: bank.deposit, cash: bank.cash };
          summary.gm.push({ action: "gmRunCommand(deposit)", ok: settled.ok, before: bankBefore, after: bankAfter,
            data: gmBank?.data ?? null, claim, error: gmBank?.error ?? null });
          summary.observed.setup.bankSetup = { ok: settled.ok, gm: gmBank?.ok === true, data: gmBank?.data ?? null,
            claim, before: bankBefore, after: bankAfter, error: gmBank?.error ?? null };
          addStep(testInfo, "S2 银行前置构造（产品 GM deposit）", settled.ok ? "passed" : "failed",
            `基线 bankOpen=${bankBefore.bankOpen} deposit=${bankBefore.deposit} cash=${bankBefore.cash}；GM开户存款=${gmBank?.ok === true ? "是" : "否"}（${gmBank?.data ?? gmBank?.error ?? "无回执"}）；签收=${claim ? (claim.ok ? "重进成功" : `异常(${claim.reason ?? "unknown"})`) : "直落无需"}；落库 bankOpen=${bankAfter.bankOpen} deposit=${bankAfter.deposit} cash=${bankAfter.cash}`);
        }

        if (!bank.bankOpen || bank.deposit < 10_000) {
          // ===== S3 LOW 分支：RN-0282（余额不足/未开户无法完成行贿） =====
          summary.branch = "LOW";
          const setCrim = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(criminal)", ok: setCrim.ok, gm: setCrim.gm ?? null });
          if (!setCrim.ok) {
            markSkipped(testInfo, ROW_INSUFFICIENT, "state", `GM 切红名失败（${setCrim.reason ?? "unknown"}）`);
          } else {
            const zeroFunds = !bank.bankOpen || bank.deposit === 0;
            const res = zeroFunds
              ? await executeRobberBribe(page, {
                testInfo, reason: `${CASE_ID}-insufficient-cmd`, mode: "command", amount: 10_000,
                hooks: { onArrestOpen: async () => { await shot(page, testInfo, "03-insufficient-panel.png", "未开户/零存款：逮捕令面板贿赂按钮禁用与原因"); } },
              })
              : await executeRobberBribe(page, {
                testInfo, reason: `${CASE_ID}-insufficient-ui`, mode: "ui-default",
                preCommand: { amount: Math.min(BRIBE_MAX, bank.deposit + 10_000) },
                hooks: { onArrestOpen: async () => { await shot(page, testInfo, "03-insufficient-panel.png", "余额不足一档：逮捕令面板（默认金额=全部存款 all-in）"); } },
              });
            await shot(page, testInfo, "04-insufficient-after.png", "余额不足/未开户出价被拒后：仍未成交、仍被铐、面板禁用原因、存款现金不变");
            const stEnd = await readCustodyState(page);
            const a0 = res.attempts?.[0] ?? {};
            const pc = res.preCommand ?? null;
            const ackText = `${pc?.cmd?.ack ?? ""} ${pc?.cmd?.ret ?? ""} ${a0.cmd?.ack ?? ""} ${a0.cmd?.ret ?? ""}`.trim();
            const ackFunds = /资金不足/.test(ackText);
            const viewBefore = res.view ?? readArrestBribeView(stEnd);
            const acceptedAny = Boolean(res.accepted) || (res.attempts ?? []).some((a) => a.outcome?.accepted === true);
            const stateUnchanged = {
              cuffed: stEnd?.player?.cuffed === true, panel: stEnd?.arrest?.panelVisible === true,
              downed: stEnd?.downed?.visible === true,
              deposit: Number(stEnd?.deposit ?? 0) || 0, cash: Number(stEnd?.cash ?? 0) || 0,
            };
            let panelBlocked = false;
            let toastRefused = false;
            let afterBlocked = false;
            if (zeroFunds) {
              panelBlocked = viewBefore.bribeDisabled === true
                && (viewBefore.reasonTexts ?? []).some((t) => /未开通银行账户|没有可用于贿赂的银行存款/.test(t));
            } else {
              toastRefused = (res.afterReject?.freshToasts ?? []).some((t) => /拒绝/.test(t));
              const afterDisabled = (res.afterReject?.state?.bribeDisabled ?? stEnd?.arrest?.bribe?.disabled) === true;
              const afterReasons = res.afterReject?.state?.reasonTexts ?? stEnd?.arrest?.reasonTexts ?? [];
              afterBlocked = afterDisabled && afterReasons.some((t) => /被拒|不够再加价/.test(t));
            }
            const ok0282 = Boolean(
              ackFunds && !acceptedAny && stateUnchanged.cuffed && stateUnchanged.panel && !stateUnchanged.downed
              && stateUnchanged.deposit === bank.deposit && stateUnchanged.cash === bank.cash
              && (zeroFunds ? panelBlocked : (toastRefused && afterBlocked)),
            );
            summary.observed.insufficient = {
              mode: zeroFunds ? "L0(未开户/零存款-命令)" : "L1(0<deposit<10000-命令余额不足+真实点击默认all-in被拒)",
              zeroFunds, resStage: res.stage, resOk: res.ok, reason: res.reason ?? null,
              viewBefore, attempts: res.attempts ?? [], preCommand: pc, afterReject: res.afterReject ?? null,
              ackText, ackFunds, panelBlocked, toastRefused, afterBlocked, acceptedAny, stateUnchanged,
              depositBefore: bank.deposit, cashBefore: bank.cash,
            };
            if (!res.round?.ok) {
              markSkipped(testInfo, ROW_INSUFFICIENT, ["prepare", "cops", "surrender", "state", "identity"].includes(res.stage) ? "state" : "input",
                `红名被 AI 巡警上铐前置不足（stage=${res.stage} ${res.reason ?? ""}）`);
            } else if (ok0282) {
              summary.rows[ROW_INSUFFICIENT] = {
                status: "executed", ok: true,
                mode: summary.observed.insufficient.mode, ackText,
                panelReason: viewBefore.reasonTexts?.[0] ?? null,
                afterReason: res.afterReject?.state?.reasonTexts?.[0] ?? null,
                toastRefused, depositBefore: bank.deposit, depositAfter: stateUnchanged.deposit, cash: stateUnchanged.cash,
              };
              addStep(testInfo, `${ROW_INSUFFICIENT} 余额不足/未开户行贿失败`, "passed",
                `模式=${summary.observed.insufficient.mode}；面板原因=${viewBefore.reasonTexts?.[0] ?? "无"} 按钮禁用=${viewBefore.bribeDisabled ? "是" : "否"}；offerBribe 回执=${ackText || "无"}；点击被拒toast=${toastRefused ? "是" : "否"}；面板后续原因=${res.afterReject?.state?.reasonTexts?.[0] ?? "无"}；未成交=${!acceptedAny}；仍被铐=${stateUnchanged.cuffed} 面板仍在=${stateUnchanged.panel}；deposit=${bank.deposit}→${stateUnchanged.deposit} cash=${bank.cash}→${stateUnchanged.cash}`);
            } else {
              summary.rows[ROW_INSUFFICIENT] = { status: "executed", ok: false, ...summary.observed.insufficient };
              addStep(testInfo, `${ROW_INSUFFICIENT} 余额不足/未开户行贿失败`, "failed",
                `期望面板禁用/拒绝或 offerBribe 返回「资金不足」且状态不变；实际 ackFunds=${ackFunds} panelBlocked=${panelBlocked} toastRefused=${toastRefused} afterBlocked=${afterBlocked} acceptedAny=${acceptedAny} state=${JSON.stringify(stateUnchanged)} ack=${ackText || "无"}`);
            }
          }
          const lowWhy = `银行未开户或存款不足（bankOpen=${bank.bankOpen} deposit=${bank.deposit}），按源码仅银行存款可受贿，无法构造可被接受的行贿/全部存款边界`;
          markSkipped(testInfo, ROW_ALLIN, "state", `全部存款边界前置不足：${lowWhy}`);
          if (jailHardFail) {
            summary.rows[ROW_JAIL_BRIBE] = { status: "executed", ok: false, jail: summary.observed.jail, part2: null, reason: `巡警送监链异常（${jailRes?.reason ?? "unknown"}）；劫匪行贿段前置不足（${lowWhy}）` };
            addStep(testInfo, `${ROW_JAIL_BRIBE} 巡警拒贿送监+劫匪行贿放行`, "failed", `送监链异常：${jailRes?.reason ?? "unknown"}；行贿段：${lowWhy}`);
          } else {
            markSkipped(testInfo, ROW_JAIL_BRIBE, jailSkip?.kind ?? "state",
              `劫匪行贿段前置不足（${lowWhy}）；巡警拒贿送监段=${jailSkip ? `未执行(${jailSkip.reason})` : (jailRes?.ok ? "已执行观测见 summary.observed.jail" : "未完成")}`);
          }
        } else {
          // ===== S4 OK 分支（bankOpen && deposit >= 10000） =====
          summary.branch = "OK";
          const pre = bank.deposit < BRIBE_MAX ? { amount: Math.min(BRIBE_MAX, bank.deposit + 10_000) } : null;
          const setCrim = await setIdentityAndWait(page, "criminal");
          summary.gm.push({ action: "switchIdentity(criminal)", ok: setCrim.ok, gm: setCrim.gm ?? null });
          if (!setCrim.ok) {
            for (const id of [ROW_INSUFFICIENT, ROW_JAIL_BRIBE, ROW_ALLIN]) markSkipped(testInfo, id, "state", `GM 切红名失败（${setCrim.reason ?? "unknown"}）`);
          } else {
            // --- S4a：同一逮捕回合 —— 0282（>存款出价回执）+ 0284 第二部分（真实点击行贿成交放行） ---
            bribeB = await executeRobberBribe(page, {
              testInfo, reason: `${CASE_ID}-robber-bribe`, mode: "ui-default",
              preCommand: pre, retryOnReject: 10,
              hooks: {
                onAmountReady: async ({ attempt, amount, via }) => {
                  await shot(page, testInfo, "04-arrest-before-bribe.png", `逮捕令面板：红名被铐，行贿金额 $${amount}（第 ${attempt} 次，via=${via}）`);
                },
                onDowned: async () => { await shot(page, testInfo, "05-robber-bribe-receipt.png", "行贿成交结算屏（巡警 X 收下了 $X 买路钱，背包物品与装备均已保留）"); },
                onArrived: async () => { await shot(page, testInfo, "06-robber-bribe-motel.png", "受贿放行后回旅馆 motel（deposit 已扣 X/背包装备保留）"); },
              },
            });
            summary.observed.robberBribe = {
              ok: bribeB.ok, stage: bribeB.stage, reason: bribeB.reason ?? null, mode: bribeB.mode,
              round: bribeB.round ?? null, view: bribeB.view ?? null, before: bribeB.before ?? null,
              preCommand: bribeB.preCommand ?? null, attempts: bribeB.attempts ?? [], accepted: bribeB.accepted ?? null,
              afterReject: bribeB.afterReject ?? null, exit: bribeB.exit ?? null, verify: bribeB.verify ?? null,
            };

            // RN-0282（OK 分支）：deposit<1.5M 时 preCommand 发 > 存款且 ≤ 上限的出价，期望「资金不足」且状态未变
            const b0 = bribeB.before ?? { deposit: bank.deposit, cash: bank.cash };
            if (!pre) {
              markSkipped(testInfo, ROW_INSUFFICIENT, "state", `存款≥上限（deposit=${bank.deposit}），无法在不消费存款的前提下构造余额不足出价`);
            } else if (!bribeB.preCommand) {
              markSkipped(testInfo, ROW_INSUFFICIENT, ["prepare", "cops", "surrender", "state", "identity"].includes(bribeB.stage) ? "state" : "input",
                `未能进入逮捕令面板执行余额不足出价（stage=${bribeB.stage} ${bribeB.reason ?? ""}）`);
            } else {
              const pc = bribeB.preCommand;
              const ackText = `${pc.cmd?.ack ?? ""} ${pc.cmd?.ret ?? ""}`.trim();
              const ackFunds = /资金不足/.test(ackText) || (pc.fresh ?? []).some((t) => /资金不足/.test(t));
              const unchanged = pc.state.cuffed === true && pc.state.deposit === b0.deposit && pc.state.cash === b0.cash
                && pc.state.downed === false && pc.state.arrestPanel === true;
              if (!ackText && !(pc.fresh ?? []).length && unchanged) {
                insFail = `offerBribe「资金不足」回执未捕获（amount=${pc.amount} ack=${JSON.stringify(pc.cmd)} state=${JSON.stringify(pc.state)}）`;
                markSkipped(testInfo, ROW_INSUFFICIENT, "state", insFail);
              } else {
                const ok0282 = Boolean(ackFunds && unchanged);
                summary.observed.insufficient = {
                  mode: "OK-preCommand(>存款≤上限出价)", amount: pc.amount, ackText, ackFunds, unchanged: unchanged === true,
                  preState: pc.state, depositBefore: b0.deposit, cashBefore: b0.cash,
                  acceptedAny: false,
                  stateUnchanged: {
                    cuffed: pc.state.cuffed, panel: pc.state.arrestPanel, downed: pc.state.downed,
                    deposit: pc.state.deposit, cash: pc.state.cash,
                  },
                  panelBlocked: false, toastRefused: false, afterBlocked: false,
                };
                summary.rows[ROW_INSUFFICIENT] = ok0282
                  ? { status: "executed", ok: true, mode: summary.observed.insufficient.mode, amount: pc.amount, ackText, deposit: b0.deposit, cash: b0.cash }
                  : { status: "executed", ok: false, ...summary.observed.insufficient };
                addStep(testInfo, `${ROW_INSUFFICIENT} 余额不足出价被拒（逮捕令回合）`, ok0282 ? "passed" : "failed",
                  `出价=${pc.amount}（>deposit ${b0.deposit} 且 ≤上限 ${BRIBE_MAX}）→ offerBribe 回执=${ackText || "无"}；状态未变：仍被铐=${pc.state.cuffed} 面板仍在=${pc.state.arrestPanel} 无结算屏=${!pc.state.downed} deposit=${b0.deposit}→${pc.state.deposit} cash=${b0.cash}→${pc.state.cash}`);
              }
            }

            // RN-0284（OK 分支）：第一部分（S1 送监）+ 第二部分（行贿成交放行）
            if (jailHardFail) {
              summary.rows[ROW_JAIL_BRIBE] = {
                status: "executed", ok: false,
                jail: summary.observed.jail,
                part2: bribeB ? { ok: bribeB.ok, stage: bribeB.stage, reason: bribeB.reason ?? null } : null,
                reason: `巡警拒贿送监链未完整（${jailRes?.reason ?? "unknown"}）`,
              };
              addStep(testInfo, `${ROW_JAIL_BRIBE} 巡警拒贿送监+劫匪行贿放行`, "failed", `送监链未完整：${jailRes?.reason ?? "unknown"}；行贿段：ok=${bribeB?.ok} stage=${bribeB?.stage}`);
            } else if (jailSkip) {
              markSkipped(testInfo, ROW_JAIL_BRIBE, jailSkip.kind, `巡警送监段前置不足（${jailSkip.reason}）；劫匪行贿段观测见 summary.observed.robberBribe（ok=${bribeB?.ok} stage=${bribeB?.stage}）`);
            } else if (!bribeB.ok) {
              const stg = bribeB.stage;
              const kind = ["prepare", "cops", "surrender", "state", "identity", "amount"].includes(stg) ? "state"
                : stg === "rejected" ? "state"
                : ["cuff", "identity"].includes(stg) || /stand|select|menu|click|disabled|amount-input/.test(String(bribeB.reason ?? "")) ? "input"
                : stg === "verify" ? "state" : "state";
              if (stg === "verify") {
                summary.rows[ROW_JAIL_BRIBE] = {
                  status: "executed", ok: false, jail: summary.observed.jail,
                  part2: { ok: false, stage: stg, reason: bribeB.reason ?? null, verify: bribeB.verify ?? null, receipt: bribeB.exit?.receipt ?? null, arrival: bribeB.exit?.arrival ?? null },
                  reason: `行贿成交后对账/放行不完整（${bribeB.reason ?? "unknown"}）`,
                };
                addStep(testInfo, `${ROW_JAIL_BRIBE} 巡警拒贿送监+劫匪行贿放行`, "failed", `行贿成交后对账/放行不完整：${bribeB.reason ?? "unknown"} verify=${JSON.stringify(bribeB.verify ?? null)}`);
              } else {
                markSkipped(testInfo, ROW_JAIL_BRIBE, kind,
                  `劫匪行贿段未成交（stage=${stg} ${bribeB.reason ?? ""}；attempts=${JSON.stringify((bribeB.attempts ?? []).map((a) => ({ amount: a.amount, via: a.via, fresh: a.outcome?.freshToasts ?? [], ack: a.cmd?.ack ?? null, setAmount: a.setAmount?.reason ?? null }))).slice(0, 300)}；第一部分送监观测见 summary.observed.jail）`);
              }
            } else {
              const arr = bribeB.exit?.arrival ?? {};
              const ok284 = Boolean(jailRes?.ok === true && bribeB.ok === true);
              summary.rows[ROW_JAIL_BRIBE] = {
                status: "executed", ok: ok284,
                jail: {
                  ok: jailRes?.ok === true, targetId: jailRes?.targetId ?? null,
                  bribeOffer: jailRes?.cuff?.bribeOffer ?? null, reject: jailRes?.cuff?.reject ?? null,
                  offerClosed: jailRes?.cuff?.offerClosed === true, jailActionSeen: jailRes?.jailAction?.seen === true,
                  after: jailRes?.after ?? null,
                },
                part2: {
                  amountUsed: bribeB.accepted?.amount ?? null, via: bribeB.accepted?.via ?? null, attempts: (bribeB.attempts ?? []).length,
                  receipt: bribeB.exit?.receipt ?? null, depositBefore: bribeB.before?.deposit ?? null,
                  depositAfter: arr.deposit ?? null, depositDelta: bribeB.verify?.depositDelta ?? null,
                  cashBefore: bribeB.before?.cash ?? null, cashAfter: arr.cash ?? null,
                  arrival: arr, verify: bribeB.verify ?? null,
                },
                legacyNote: "源码网：送监=jailBot 证物收监+rewardArrest，无场景加载；受贿放行=bribeDeparture→travel 落点 motel→identity free（host.ts:2290-2300,2332-2337）",
              };
              addStep(testInfo, `${ROW_JAIL_BRIBE} 巡警拒贿送监+劫匪行贿放行`, ok284 ? "passed" : "failed",
                `巡警段：拒贿=${jailRes?.cuff?.reject?.ok ? "是" : "否"} 送监=${jailRes?.jailAction?.seen ? "是" : "否"} 目标移除=${jailRes?.after?.targetGone ? "是" : "否"} arrests+${jailRes?.after?.arrestsDelta} earnings+${jailRes?.after?.earningsDelta}；劫匪段：出价 $${bribeB.accepted?.amount}（via=${bribeB.accepted?.via} 尝试${bribeB.attempts?.length}次）→ 回执「${(bribeB.exit?.receipt?.desc ?? "").slice(0, 70)}」回执金额=${bribeB.exit?.receipt?.receiptAmount}；deposit ${bribeB.before?.deposit}→${arr.deposit} cash=${arr.cash}；放行落点=${arr.locId}/${arr.locKind} 存活=${arr.alive ? "是" : "否"} 被铐=${arr.cuffed} 身份=${arr.identity ?? "无"}`);
            }

            // --- S4b RN-0281：全部存款（all-in remainder）边界 ---
            const stPre = await readCustodyState(page);
            let baseOk = false;
            let baseWhy = null;
            if (stPre.ok && stPre.locKind === "city" && !stPre.player.cuffed && !stPre.player.surrendered && !stPre.downed.visible) {
              baseOk = true;
            } else if (bribeB.ok && bribeB.exit?.arrival?.locId === "motel") {
              baseOk = true;
            } else {
              const cl = await cleanupCustody(page, { testInfo, reason: `${CASE_ID}-pre-reenter` });
              summary.observed.cleanupMid = cl;
              const arrW = await waitArriveMotel(page, { timeoutMs: 45_000 }).catch(() => ({ ok: false, state: null, reason: "wait-error" }));
              baseOk = arrW.ok === true;
              baseWhy = arrW.reason ?? null;
            }
            if (!baseOk) {
              markSkipped(testInfo, ROW_ALLIN, "state", `前置放行未落回旅馆/自由态（${baseWhy ?? "unknown"}），无法再次进城执行全部存款边界`);
            } else {
              const cleared2 = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
              summary.gm.push({ action: "clearBots(before-reenter)", ok: cleared2.ok === true });
              const re = await reenterRoam(page, { testInfo, why: `${CASE_ID}-reenter` });
              summary.observed.reenter = { ok: re.ok, init: re.init ?? null, locId: re.state?.locId ?? null, locKind: re.state?.locKind ?? null };
              if (!re.ok) {
                markSkipped(testInfo, ROW_ALLIN, "state", `重新进入城市失败（${re.init?.reason ?? "unknown"} loc=${re.state?.locId ?? "无"}）`);
              } else {
                const setCrim2 = await setIdentityAndWait(page, "criminal");
                summary.gm.push({ action: "switchIdentity(criminal,all-in)", ok: setCrim2.ok, gm: setCrim2.gm ?? null });
                if (!setCrim2.ok) {
                  markSkipped(testInfo, ROW_ALLIN, "state", `GM 切红名失败（${setCrim2.reason ?? "unknown"}）`);
                } else {
                  const st2 = setCrim2.state?.ok ? setCrim2.state : await readCustodyState(page);
                  const deposit2 = Number(st2?.deposit ?? 0) || 0;
                  summary.observed.setup.allInDeposit = { deposit: deposit2, cash: st2?.cash ?? null, bankOpen: st2?.bankOpen === true };
                  if (!(st2?.bankOpen && deposit2 >= 10_000)) {
                    markSkipped(testInfo, ROW_ALLIN, "state", `全部存款边界前置不足（bankOpen=${st2?.bankOpen} deposit=${deposit2} < 10000）`);
                  } else {
                    allIn = await executeRobberBribe(page, {
                      testInfo, reason: `${CASE_ID}-all-in`, mode: "all-in",
                      hooks: {
                        onAmountReady: async ({ amount, via }) => { await shot(page, testInfo, "07-allin-before-bribe.png", `全部存款边界：逮捕令面板金额=$${amount}（via=${via}）`); },
                        onDowned: async () => { await shot(page, testInfo, "08-allin-receipt.png", "全部存款行贿成交结算屏（回执金额=全部存款/上限）"); },
                        onArrived: async () => { await shot(page, testInfo, "09-allin-motel.png", "全部存款行贿放行回旅馆 motel（deposit 已清零/扣上限）"); },
                      },
                    });
                    summary.observed.allIn = {
                      ok: allIn.ok, stage: allIn.stage, reason: allIn.reason ?? null, mode: allIn.mode,
                      round: allIn.round ?? null, view: allIn.view ?? null, before: allIn.before ?? null,
                      attempts: allIn.attempts ?? [], accepted: allIn.accepted ?? null, afterReject: allIn.afterReject ?? null,
                      exit: allIn.exit ?? null, verify: allIn.verify ?? null, overCap: deposit2 > BRIBE_MAX,
                    };
                    if (allIn.ok) {
                      const overCap = deposit2 > BRIBE_MAX;
                      const arr = allIn.exit?.arrival ?? {};
                      summary.rows[ROW_ALLIN] = {
                        status: "executed", ok: true,
                        depositBefore: deposit2, depositAfter: arr.deposit ?? null, amountUsed: allIn.accepted?.amount ?? null,
                        receiptAmount: allIn.exit?.receipt?.receiptAmount ?? null, overCap,
                        limitation: overCap ? `deposit=${deposit2} > 上限 ${BRIBE_MAX}，按合法上限成交，差额 ${deposit2 - BRIBE_MAX} 保留` : null,
                        arrival: arr, verify: allIn.verify ?? null,
                      };
                      addStep(testInfo, `${ROW_ALLIN} 全部存款边界行贿`, "passed",
                        `存款=${deposit2}；按钮金额=${allIn.view?.bribeText ?? "无"}；成交金额=$${allIn.accepted?.amount}（via=${allIn.accepted?.via}）；回执金额=$${allIn.exit?.receipt?.receiptAmount}；deposit ${deposit2}→${arr.deposit}（${overCap ? `上限 1.5M 限制，余 ${deposit2 - BRIBE_MAX}` : "清零"}）；cash=${allIn.before?.cash}→${arr.cash}；放行落点=${arr.locId}/${arr.locKind} 存活=${arr.alive ? "是" : "否"}`);
                    } else if (allIn.stage === "verify") {
                      summary.rows[ROW_ALLIN] = { status: "executed", ok: false, ...summary.observed.allIn };
                      addStep(testInfo, `${ROW_ALLIN} 全部存款边界行贿`, "failed", `成交后对账/放行不完整：${allIn.reason ?? "unknown"} verify=${JSON.stringify(allIn.verify ?? null)}`);
                    } else {
                      markSkipped(testInfo, ROW_ALLIN, allIn.stage === "rejected" ? "state" : (["cuff", "amount"].includes(allIn.stage) ? "input" : "state"),
                        `全部存款出价未成交（stage=${allIn.stage} ${allIn.reason ?? ""}；deposit=${deposit2} attempts=${JSON.stringify((allIn.attempts ?? []).map((a) => ({ amount: a.amount, via: a.via, fresh: a.outcome?.freshToasts ?? [], setAmount: a.setAmount ?? null }))).slice(0, 260)}）`);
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

    // ===== 已执行行硬断言 =====
    if (summary.rows[ROW_JAIL_BRIBE]?.status === "executed") {
      // A1 0284 第一部分：巡警拒贿并经送监完成拘捕（目标消失/arrests+1/earnings 增加）
      expect(Boolean(jailRes?.ok === true && jailRes.prep?.ok === true && jailRes.prep?.camper?.surrendered === true
        && jailRes.cuff?.ok === true && jailRes.cuff?.bribeOffer?.panelVisible === true && jailRes.cuff?.reject?.ok === true && jailRes.cuff?.offerClosed === true
        && jailRes.jailAction?.seen === true && jailRes.after?.targetGone === true && jailRes.after?.arrestsDelta >= 1 && jailRes.after?.earningsDelta > 0),
        `巡警拒贿并送监 AI 劫匪应完整落库：camper 投降→上铐→bribeOffer 面板→真实拒绝（面板关闭）→送监 jail 读条→目标移除+arrests+1+earnings 增加（jail=${JSON.stringify(summary.observed.jail ?? null).slice(0, 700)}）`).toBe(true); // A1
      // A2 0284 第二部分：玩家红名行贿被 AI 巡警接受（回执/扣款/放行落点/身份记录实际值）
      const v = bribeB?.verify ?? {};
      const arr = bribeB?.exit?.arrival ?? {};
      const rc = bribeB?.exit?.receipt ?? {};
      expect(Boolean(bribeB?.ok === true && Number(bribeB?.accepted?.amount ?? 0) > 0
        && Number(rc.receiptAmount) === Number(bribeB.accepted.amount)
        && /贿赂/.test(rc.title ?? "") && /收下了/.test(rc.desc ?? "") && /背包物品与装备均已保留/.test(rc.desc ?? "")
        && v.depositDeltaMatches === true && v.cashUnchanged === true && v.receiptMatches === true && v.receiptTextOk === true
        && v.arrivalOk === true && arr.locId === "motel" && arr.alive === true && arr.cuffed === false && arr.surrendered === false
        && typeof arr.identity === "string" && arr.identity.length > 0),
        `玩家红名向 AI 巡警行贿成交：回执「贿赂」+「巡警 X 收下了 $X 买路钱…背包物品与装备均已保留」金额=出价、deposit 减少 X、cash 不变、bribe-exit 放行落点 motel 存活且非被铐（accepted=${JSON.stringify(bribeB?.accepted ?? null)} receipt=${JSON.stringify(rc).slice(0, 260)} verify=${JSON.stringify(v)} arrival=${JSON.stringify(arr).slice(0, 300)}）`).toBe(true); // A2
    }
    if (summary.rows[ROW_INSUFFICIENT]?.status === "executed") {
      // A3 0282：余额不足/未开户行贿失败（回执含「资金不足」/面板禁用或拒绝 toast；未成交仍被铐；存款现金不变）
      const ins = summary.observed.insufficient ?? {};
      expect(Boolean(summary.rows[ROW_INSUFFICIENT].ok === true && ins.ackFunds === true && ins.acceptedAny !== true
        && ins.stateUnchanged?.cuffed === true && ins.stateUnchanged?.panel === true && ins.stateUnchanged?.downed === false
        && Number(ins.stateUnchanged?.deposit) === Number(ins.depositBefore) && Number(ins.stateUnchanged?.cash) === Number(ins.cashBefore)
        && (ins.mode.startsWith("L0") ? ins.panelBlocked === true : (ins.mode.startsWith("L1") ? (ins.toastRefused === true && ins.afterBlocked === true) : ins.unchanged === true))),
        `余额不足/未开户行贿不得成交且状态不变：面板禁用/原因或拒绝 toast、offerBribe 回执含「资金不足」、仍被铐、面板仍在、deposit/cash 不变（ins=${JSON.stringify(ins).slice(0, 700)}）`).toBe(true); // A3
    }
    if (summary.rows[ROW_ALLIN]?.status === "executed") {
      // A4 0281：金额正好等于全部存款（all-in remainder）成交、存款清零（或差上限 1.5M）、放行回 motel 存活
      const v = allIn?.verify ?? {};
      const depB = Number(allIn?.before?.deposit ?? 0) || 0;
      const depA = Number(allIn?.exit?.arrival?.deposit ?? 0) || 0;
      const overCap = depB > BRIBE_MAX;
      const expectAmount = Math.min(BRIBE_MAX, depB);
      const depAfterOk = overCap ? depA === depB - BRIBE_MAX : depA === 0;
      expect(Boolean(allIn?.ok === true && Number(allIn?.accepted?.amount) === expectAmount && Number(v.amountUsed) === expectAmount
        && Number(allIn?.exit?.receipt?.receiptAmount) === expectAmount && v.receiptMatches === true && v.receiptTextOk === true
        && v.depositDeltaMatches === true && v.cashUnchanged === true && v.arrivalOk === true && depAfterOk),
        `行贿金额正好等于全部存款（all-in）：按钮/成交/回执金额=min(deposit,1.5M)=${expectAmount}；deposit ${depB}→${depA}（${overCap ? `>1.5M 上限差 ${depB - BRIBE_MAX}` : "清零"}）；cash 不变；放行 motel 存活（allIn=${JSON.stringify({ ok: allIn?.ok, stage: allIn?.stage, accepted: allIn?.accepted ?? null, before: allIn?.before ?? null, verify: v, arrival: allIn?.exit?.arrival ?? null }).slice(0, 700)}）`).toBe(true); // A4
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A5
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致").toEqual([...SHOT_NAMES].sort()); // A6
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A7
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
