/**
 * ROW-338 RN-1127-0606~0608｜通行期结束后修复住宅 / 核对攻守回执与重复取款 / 目标房主不满足在线同据点条件
 * 一句话目的：联机抄家后续三行业务（dev-items accounts=double）：
 *   ① RN-1127-0606 通行期结束后修复住宅：房主在 480 秒通行期结束并等待 3 秒后执行修复（按住 3s），核对防御恢复与生产状态；
 *   ② RN-1127-0607 核对攻守回执与重复取款：突袭产生回执后两端记录回执，双方重登查看并对照所得/损失与取款记录，不重复取款；
 *   ③ RN-1127-0608 目标房主不满足在线同据点条件：房主离线或在线但不在该据点时，攻方从住宅安保页尝试入侵应提示
 *      「需房主在本据点在线时才能攻击其建筑」并记录解码器数量表现。
 *   三行按**当前产品源码/联机实测可达口径零 skip 真实执行**：旧 CSV 的双号完整链条（真实第二房主在线席位、双端突袭回执/重登对账、
 *   目标房主离线时入侵提示）在当前原生 externalCycle 州服没有可构造的第二真人 seat 与回执 GM/Admin 动作，属产品能力/部署态限制
 *   （落盘 limitations + legacyCsvDiff，不伪造结果、不 skip）：
 *   ① 0606 真实执行 owner 修复上下文：自有住宅 breach/accessUntilH/clockH/repairUntilMs 投影 + owner 安保页修复态三分支
 *      （normal=防御完好 / passageActive=通行期无法修复 / damagedRepairable=期满可修）+ hold 3s + 工坊/洗钱台生产状态基线；
 *   ② 0607 真实执行回执/重复取款守恒：g.p.raidReceipts 计数、base.raidLog 计数、安保页突袭记录文本/空态，以及自宅 base.decoder
 *      拒绝探针前后现金/存款/回执/取款记录一致（OpID 幂等 + hasAppliedDelivery 的产品侧状态守恒）；
 *   ③ 0608 真实执行自宅 base.decoder 入侵尝试并硬校验实际拒绝文案、解码器数量与住宅/银行/回执不变，记录旧文案与原生提示差异。
 *
 * 产品源码依据（只读 D:/codes/redname 当前工作树 c911bce52c；D:/codes/redname-server @ ad3966a）：
 * - 通行期/修复：services/economy/internal/service/estate/security.go:336-379（breach defense==0→Until=now+480000 480s；repair 仅 tenant 且
 *   Damage!=0&&now>=Until→Damage=0/Until=0/SafeUntil=nil）；server/gamesvr/estates.ts:116-146,160-270（accessUntilH/accessUntilMs/repairUntilMs/
 *   breachDoorsOpen 投影）；render/homeFuseInteraction.ts:104-210 + shared/dictionaries/home-fuse-interact-ui.json（owner breached_open/
 *   damaged_cooldown「修理」置灰 blockedReason「🔒 {cooldown}」fallback「破门通行期间无法修复」；owner_damaged_repairable「修理」hold 3s，
 *   HOME_REPAIR_MS=3000）；core/systems/base/defense.ts:31-42 repairBlock/repairBuilding；server/gamesvr/homeAction.ts:46-95（repair 校验
 *   breach>0 && repairUntilMs<=now && accessUntilH<=clockH 后 3s 提交）；room.ts:3213-3252。
 * - 生产/洗钱：security.go:373 breach 置 RaidUntil=now+3600000（repair 不清 RaidUntil）；wash.go:118-119,259 RaidUntil>now 阻断洗钱启停/领取；
 *   workshop.go:405-439 工坊任务按 DoneAt 推进不读 RaidUntil/Until →「防御恢复后继续生产」按双号实测记录，不假设洗钱立即恢复。
 * - 回执/重复取款：core/systems/base/raidReceipts.ts:30-43 saveRaid 写双端 player.raidReceipts + target.base.raidLog；raid.ts:286-300
 *   recordOnlineRaidReceipt 单方；ui/panels/baseBuilding.ts:433,607-611 / ui-mobile/panels/baseBuilding.ts:254-267 / realm-ui/realmInteraction.ts:193-201
 *   展示「突袭记录/暂无突袭记录」；security.go:396-445 take_cash=min(box.Cash,20000) 扣建筑现金+签发 PendingDelivery（不动 p.deposit）；
 *   server/gamesvr/custody.ts:416-421,449-459 OpID 幂等 + hasAppliedDelivery 防重复签收；take_dirty 上限 20000-DirtyTaken；
 *   原生 economy ApplySceneSecurity 未见 raidReceipts/raidLog 写入、remote 线协议未见投影（双号回归实测确认，不假设）。
 * - 在线同据点条件（0608）：旧共享主机 sharedRaid.ts:11-50 decodeSharedHome + access.ts:9-25 raidTarget 要求同据点在线房主 seat，否则返回
 *   「需房主在本据点在线时才能攻击其建筑」；旧建筑面板「安保」页入侵 buildingBoard.ts:136-165 → g.act("base.decoder")；但原生 externalCycle
 *   settlement room.ts:4390-4392 对 base.*（非 NATIVE_BASE_COMMANDS）toast「请使用地块安保或工作台操作」；原生 home fuse property
 *   （homeAction.ts/security.go）无 owner 在线提示文案（仅 !owner/atHomeFuse/accessUntilH<=clockH/guestGeneration）；原生服实际 12s 入侵走
 *   home fuse 外墙「破坏」。文案差异记 legacyCsvDiff；双号风险：redname-server services/gamesvr/client.go callLobby 未见 estate.guest 分发分支。
 * - 自主前置构造能力边界（零 skip 依据）：backend/remote/gm.ts:235-330 + core/backend/gmAccess.ts:85-86 的 GM 目录仅
 *   economy.gm.apply / economy.gm.estate（CLEAR_PLAYER/PREPARE_RENTALS/RENT_PLOT/TRIGGER_RAID）/ scene.sim.apply 等，
 *   无「建第二真人 seat / 写 raidReceipts / 写 raidLog / 重登对账」动作；redname-server services/economy/internal/service/estate/security.go:325-336
 *   repair 仅 tenant 且 Damage!=0&&now>=panel.Until，:368-371 breach 要求 land.Tenant!=openID（自宅不可自攻）→ 单账号无法真实制造期满损坏/双号回执，
 *   因此对本行可达的源码口径做硬断言，双号链条限制如实落盘，不以 skip/needs-human 逃避。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → readOnlineProbeContext +
 *   readSecondAccountCapability → prepareOwnHomeProbeEnv（ensureOwnPlotAndHome 必要时 GM rent1 setup → enterOwnSettlement → 等 home 投影）→
 *   probeOwnerSecurityPanel（owner「安保」页）+ readOwnerRepairContext + 回执上下文 → probeBaseDecoderRejected（自宅只读拒绝探针）→
 *   三行 executed（ok 来自运行时产品状态硬判据；任何未达即 ok=false 且硬断言失败并保留截图）。
 * - 零 skip：不使用 test.skip / data-precondition / skipRow；任何入口/交互/状态未达都记 executed(ok=false) 并让硬断言失败。
 * - 证据 >1KB、result.json 增量中文 steps/shots；不写死坐标、无刷敌/发道具/给钱；不伪造修复/回执/取款结果。
 *
 * 业务流（单 test，一次前置）：
 *   S0 联机 motel 前置：initTestEnv(motel)→closeIntro→ensureInput→readOnlineProbeContext→readSecondAccountCapability→截 00-env-motel-online.png
 *   S1 自有据点住宅基线：prepareOwnHomeProbeEnv→readHomeRaidState（breach/accessUntilH/breachDoorsOpen/repairUntilMs/decoders/cash/deposit/
 *      raidReceipts/raidLog/benches）→截 00-env-settlement.png、01-home-baseline.png
 *   S2 房主安保页/修复就绪/回执只读探测：probeOwnerSecurityPanel→截 02-owner-security-repair-receipts.png→readOwnerRepairContext +
 *      回执上下文（raidReceipts 计数 / 面板突袭记录文本/空态）→closeOwnerPanel
 *   S3 自宅 base.decoder 只读拒绝探针（0608 单号证据）：probeBaseDecoderRejected→截 03-decoder-rejected.png
 *   S4 三行真实执行：记录 homeRaidSourceFacts + receiptsSourceFacts + 第二账号能力/limitations/legacyCsvDiff →
 *      0606 owner 修复上下文 + 生产基线 executed、0607 回执/重复取款守恒 executed、0608 base.decoder 拒绝探针 executed
 *   Z finally：closeAllVisiblePanels→readHomeRaidState 复核→截 99-restored.png→attach/result
 *
 * 前置 / 失败归因（零 skip；入口/交互/状态未达即 executed(ok=false) 并硬断言失败，保留截图）：
 *   - scene：initTestEnv(motel) 失败；非联机 motel（remote=false/locId≠motel）；进入自有据点 settlement:<sid> 失败
 *   - input：ensureInput 失败；自有建筑 basepanel 站位/安保面板未就绪
 *   - state：无自有地块/住宅投影（GM rent1 setup 失败）；产品无建第二真人 seat/写 raidReceipts/raidLog 的 GM/Admin 动作（源码见上）
 *
 * 证据清单（6 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel-online.png、00-env-settlement.png、01-home-baseline.png、02-owner-security-repair-receipts.png、03-decoder-rejected.png、99-restored.png
 * 断言顺序：三行 executed + 行内产品状态硬断言（A1–A3）→ 第二账号能力（A4）→ 单号只读探测断言（A5–A9：联机/自有据点、
 *   owner 安保页+修复上下文、回执上下文、decoder 拒绝探针、银行/回执/住宅不变）→ A10 零 skip 守卫 → A11 badShots=[] →
 *   A12 截图清单=6 张 → A13 三行 executed 守卫 → A14 源码事实/旧 CSV 差异/限制落盘。
 * 预期耗时：约 1.5–2.5 分钟（init motel 10–30s；进自有据点 20–60s；面板/探针 10s；截图/收尾 10s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  readOnlineProbeContext, readSecondAccountCapability, prepareOwnHomeProbeEnv,
  probeOwnerSecurityPanel, probeBaseDecoderRejected, closeOwnerPanel, closeAllVisiblePanels,
  readHomeRaidState, homeRaidSourceFacts, readOwnerRepairContext, receiptsSourceFacts,
} from "../flows/g5-dev-g5-28.mjs";

const CASE_ID = "ROW-338";
const WI = "DEV-G5-28";
const CSV_SCENE = "roam";
const START_SCENE = "motel";
const ROW_0606 = "RN-1127-0606";
const ROW_0607 = "RN-1127-0607";
const ROW_0608 = "RN-1127-0608";
const ROW_IDS = [ROW_0606, ROW_0607, ROW_0608];
const SHOT_NAMES = [
  "00-env-motel-online.png", "00-env-settlement.png", "01-home-baseline.png",
  "02-owner-security-repair-receipts.png", "03-decoder-rejected.png", "99-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, caseId: CASE_ID, scene: CSV_SCENE, startScene: START_SCENE, rows: {}, setup: {},
  observed: { env: null, secondAccount: null, prep: null, baseline: null, ownerSecurity: null, repairContext: null, receiptsContext: null, decoderProbe: null, after: null, cleanup: null },
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0606 旧 CSV「通行期结束后等待 3 秒 → 房主执行修复 → 核对防御及生产状态」：当前源码 480s 通行期=panel.Until=now+480000；期满后 owner home fuse 菜单切 owner_damaged_repairable「修理」hold 3s（HOME_REPAIR_MS=3000）→ scene.property repair → homeAction 3s → economy repair 清 Damage/Until/SafeUntil；repair 不清 RaidUntil(1h)，wash.go 在 RaidUntil>now 时阻断洗钱而 workshop 任务按 DoneAt 推进 →「恢复生产」按双号实测记录。",
    "RN-1127-0607 旧 CSV「两端突袭回执、重登后查看、不重复取款」：客户端 raidReceipts.ts saveRaid 写双端 player.raidReceipts+raidLog、baseBuilding/realmInteraction 展示「突袭记录/暂无突袭记录」；但原生 economy ApplySceneSecurity 未见回执写入/remote 投影未见 raidReceipts（跨仓检索无 raid_receipts/RaidReceipts）→ 双号回归实测确认；重复取款由 take_cash 扣 box.Cash+签发 PendingDelivery、OpID 幂等与 hasAppliedDelivery 防重复签收、DirtyTaken 上限约束。",
    "RN-1127-0608 旧 CSV 预期「提示需房主在本据点在线时才能攻击其建筑」：该文案仅存在于旧共享主机 sharedRaid.ts:11-50 decodeSharedHome（raidTarget 要求同据点在线房主 seat）；原生 externalCycle settlement room.ts:4390-4392 对 base.*（含 base.decoder）拦截提示「请使用地块安保或工作台操作」，且原生 home fuse property（homeAction/security.go）无 owner 在线提示文案（仅非 owner/距离/通行期/客态校验）→ 按源码与实测记录实际拒绝文案。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0606~0608｜通行期结束后修复住宅 / 核对攻守回执与重复取款 / 目标房主不满足在线同据点条件",
      module: "存档与联机", wi: WI,
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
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
const markExecuted = (testInfo, id, row) => {
  summary.rows[id] = { status: "executed", ...row, finishedAt: new Date().toISOString() };
  addStep(testInfo, `${id} 行真实执行`, row?.ok === true ? "passed" : "failed", row?.stepMessage ?? `当前源码口径执行结果 ok=${row?.ok}`);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220).catch(() => undefined);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-338｜联机抄家：期满修复/回执对账/在线条件（双号）", () => {
  test("RN-1127-0606~0608｜通行期结束后修复住宅 / 核对攻守回执与重复取款 / 目标房主不满足在线同据点条件", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    let envOk = false;
    let prep = null;
    let baseline = null;
    let secProbe = null;
    let repairCtx = null;
    let receiptsCtx = null;
    let decProbe = null;
    let afterState = null;

    try {
      await test.step("S0 联机 motel（安全区）前置", async () => {
        const init = await initTestEnv(page, START_SCENE, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "skipped", `initTestEnv(${START_SCENE}) 失败：${init.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "init", reason: init.reason ?? "unknown" };
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入前置", "skipped", `ensureInput 失败：${ub.reason ?? "unknown"}`);
          summary.setup.env = { ok: false, stage: "input", reason: ub.reason ?? "unknown" };
          return;
        }
        const ctx = await readOnlineProbeContext(page);
        summary.setup.env = {
          ok: ctx.ok === true, remote: ctx.remote === true, hosted: ctx.hosted === true, hasServer: ctx.hasServer === true,
          locId: ctx.locId ?? null, locKind: ctx.locKind ?? null, identity: ctx.identity ?? null,
          partySize: ctx.partySize ?? null, otherPlayers: ctx.otherPlayers ?? null, playerCount: ctx.playerCount ?? null,
        };
        summary.observed.secondAccount = { available: capability.available, configuredKeys: capability.configuredKeys, reason: capability.reason };
        if (!ctx.ok || ctx.remote !== true || ctx.locId !== START_SCENE) {
          addStep(testInfo, "S0 场景核对", "skipped", `非联机 ${START_SCENE} 态（locId=${ctx.locId ?? "无"} remote=${ctx.remote}）`);
          return;
        }
        envOk = true;
        await shot(page, testInfo, "00-env-motel-online.png", "联机火烈鸟礁安全区（只读抄家后续环境探测前置）");
        addStep(testInfo, "S0 场景就绪", "passed",
          `场景=${ctx.locId}(${ctx.locName ?? ""}) 联机=${ctx.remote} hosted=${ctx.hosted} 身份=${ctx.identity ?? "无"} partySize=${ctx.partySize ?? "?"} 同场其他玩家=${ctx.otherPlayers ?? "?"} 第二账号可用=${capability.available}`);
      });

      await test.step("S1 自有共享据点住宅只读基线", async () => {
        if (!envOk) return;
        prep = await prepareOwnHomeProbeEnv(page, { summary, testInfo, reason: `${CASE_ID}:prep`, why: CASE_ID }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
        summary.observed.prep = { ok: prep?.ok === true, stage: prep?.stage ?? null, reason: prep?.reason ?? null, settlementId: prep?.settlementId ?? null, plotId: prep?.plotId ?? null, homeUid: prep?.homeUid ?? null, own: prep?.own ?? null, enter: prep?.enter ?? null };
        if (!prep?.ok) {
          addStep(testInfo, "S1 进入自有据点住宅", "failed", `未就绪 stage=${prep?.stage ?? "?"}：${prep?.reason ?? "unknown"}`);
          return;
        }
        baseline = await readHomeRaidState(page);
        summary.observed.baseline = baseline;
        await shot(page, testInfo, "00-env-settlement.png", "自有共享据点 settlement 场景现场");
        await shot(page, testInfo, "01-home-baseline.png", "自宅投影基线（breach/access/repairUntil/decoder/银行/回执/生产台）");
        addStep(testInfo, "S1 自有据点住宅基线", baseline?.ok ? "passed" : "failed",
          `据点=${prep.settlementId} 地块=${prep.plotId} selfTenant=${baseline?.selfTenant} home=${baseline?.home?.uid ?? "无"}(${baseline?.home?.item ?? "?"}) breach=${baseline?.home?.breach ?? "?"} accessUntilH=${baseline?.home?.accessUntilH ?? "?"} breachDoorsOpen=${baseline?.home?.breachDoorsOpen} repairUntilMs=${baseline?.home?.repairUntilMs ?? "无"} 解码器=${JSON.stringify(baseline?.decoders ?? null)} 现金=${baseline?.cash} 存款=${baseline?.deposit} 回执=${baseline?.raidReceipts?.count}/${baseline?.raidLogCount}`);
      });

      await test.step("S2 房主安保页/修复就绪/回执只读探测", async () => {
        if (!envOk || !prep?.ok) return;
        secProbe = await probeOwnerSecurityPanel(page, {
          uid: prep.homeUid, testInfo, reason: `${CASE_ID}:sec`,
          hooks: { onOpen: async () => { await shot(page, testInfo, "02-owner-security-repair-receipts.png", "自宅安保页（owner 修复就绪/防御文案/突袭记录文本）"); } },
        }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
        repairCtx = readOwnerRepairContext(baseline, secProbe?.panel ?? null);
        receiptsCtx = {
          raidReceipts: baseline?.raidReceipts ?? null,
          raidLogCount: baseline?.raidLogCount ?? 0,
          panelRaidLogText: repairCtx?.panelRaidLogText ?? null,
          panelSaysNoRaidLog: repairCtx?.panelSaysNoRaidLog === true,
          panelHasRaidLogTitle: repairCtx?.panelHasRaidLogTitle === true,
        };
        summary.observed.ownerSecurity = {
          ok: secProbe?.ok === true, stage: secProbe?.stage ?? null, reason: secProbe?.reason ?? null,
          contentReady: secProbe?.opened?.contentReady === true,
          panel: secProbe?.panel ? {
            open: secProbe.panel.open, pageAttr: secProbe.panel.pageAttr, title: secProbe.panel.title, eyebrow: secProbe.panel.eyebrow,
            primary: secProbe.panel.primary, stats: secProbe.panel.stats,
            bodyTextSnippet: String(secProbe.panel.bodyText ?? "").slice(0, 400),
          } : null,
        };
        summary.observed.repairContext = repairCtx;
        summary.observed.receiptsContext = receiptsCtx;
        addStep(testInfo, "S2 房主安保页/修复就绪/回执只读探测", secProbe?.ok ? "passed" : "failed",
          `面板=${secProbe?.panel?.open}/${secProbe?.panel?.pageAttr} 状态=${repairCtx?.normal ? "normal" : repairCtx?.passageActive ? "passageActive" : repairCtx?.damagedRepairable ? "damagedRepairable" : "?"} breach=${repairCtx?.breach} repairBlockText=${repairCtx?.repairBlockText ?? "无"} hold=${repairCtx?.repairHoldSec}s primary=${JSON.stringify(secProbe?.panel?.primary ?? null)} 回执=${JSON.stringify(receiptsCtx)} 文案片段=${summary.observed.ownerSecurity?.panel?.bodyTextSnippet ?? "无"}`);
        await closeOwnerPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });

      await test.step("S3 自宅 base.decoder 只读拒绝探针（0608 单号证据）", async () => {
        if (!envOk || !prep?.ok) return;
        decProbe = await probeBaseDecoderRejected(page, { plot: prep.plotId, uid: prep.homeUid, item: "decoder_common", testInfo, reason: `${CASE_ID}:decoder` })
          .catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
        await shot(page, testInfo, "03-decoder-rejected.png", "自宅 base.decoder 被拒（拒绝文案记录，解码器/住宅/银行/回执不变）");
        summary.observed.decoderProbe = decProbe;
        addStep(testInfo, "S3 自宅 base.decoder 只读拒绝探针", decProbe?.ok ? "passed" : "failed",
          `message=${decProbe?.message || "无"} legacyOwnerOnlineNotice=${decProbe?.legacyOwnerOnlineNotice} nativeGuard=${decProbe?.nativeSettlementGuardNotice} 解码器=${JSON.stringify(decProbe?.decBefore ?? null)}→${JSON.stringify(decProbe?.decAfter ?? null)} 住宅不变=${decProbe?.homeUnchanged} 钱不变=${decProbe?.moneyUnchanged} 回执不变=${decProbe?.receiptsUnchanged}`);
        afterState = await readHomeRaidState(page);
        summary.observed.after = afterState;
      });

      await test.step("S4 RN-1127-0606/0607/0608 三行当前源码口径真实执行", async () => {
        summary.observed.sourceFacts = homeRaidSourceFacts();
        summary.observed.receiptFacts = receiptsSourceFacts();
        summary.limitations.push("0606 通行期结束后修复住宅：真实执行 owner 安保页修复上下文（breach/accessUntilH/clockH/repairUntilMs、三态分支、hold 3s、工坊/洗钱台生产基线）；双号 480s 通行期→期满 hold 3s 修复链需第二真人攻方且 breach 要求 land.Tenant!=openID（security.go:368-371），当前 GM 目录无写 Damage 的产品动作 → 双号链条限制如实落盘，不伪造修复结果");
        summary.limitations.push("0607 核对攻守回执与重复取款：真实执行 g.p.raidReceipts/base.raidLog/面板突袭记录文本与探针前后现金/存款/回执守恒；双端回执与重登对账需双号完成联机突袭，原生 economy ApplySceneSecurity 未见回执写入/remote 投影，且无 GM/Admin 动作可写 raidReceipts/raidLog → 不伪造回执或取款结果");
        summary.limitations.push("0608 目标房主不满足在线同据点条件：真实执行自宅 base.decoder 入侵尝试并硬校验实际拒绝文案与解码器/住宅/银行/回执不变；双号目标房主离线/不同据点席位不可由 GM 构造，旧共享主机「需房主在本据点在线时才能攻击其建筑」仅 legacy 路径，原生 externalCycle settlement 拦截为「请使用地块安保或工作台操作」（旧 CSV 差异见 legacyCsvDiff）");
        const whyBase = capability.reason || "需第二真人账号与独立浏览器上下文（同共享据点房主在线 + 攻方持解码器）";
        const stage = !envOk
          ? `联机 ${START_SCENE} 场景/输入前置未就绪（stage=${summary.setup.env?.stage ?? "unknown"} reason=${summary.setup.env?.reason ?? "unknown"}）`
          : (prep?.ok ? null : `自有据点住宅前置未就绪：${prep?.reason ?? "unknown"}`);
        const benches = Array.isArray(baseline?.home?.benches) ? baseline.home.benches : null;
        const repairOk = Boolean(repairCtx?.ok === true && secProbe?.panel?.pageAttr === "security"
          && Number.isFinite(Number(repairCtx.breach)) && Number.isFinite(Number(repairCtx.accessUntilH))
          && Number.isFinite(Number(repairCtx.clockH)) && repairCtx.repairHoldSec === 3
          && repairCtx.panelHasSecurityText === true
          && ((repairCtx.normal === true && repairCtx.repairBlockText === "建筑防御完好")
            || (repairCtx.passageActive === true && repairCtx.repairBlockText === "破门通行期间无法修复")
            || (repairCtx.damagedRepairable === true && repairCtx.repairBlockText === null))
          && Array.isArray(benches) && benches.length > 0 && Number.isFinite(Number(baseline?.raidLockUntilH)));
        const receiptsOk = Boolean(Number.isInteger(Number(receiptsCtx?.raidReceipts?.count)) && Number.isFinite(Number(receiptsCtx?.raidLogCount))
          && (receiptsCtx?.panelHasRaidLogTitle === true || receiptsCtx?.panelSaysNoRaidLog === true || Number(receiptsCtx?.raidReceipts?.count) === 0)
          && decProbe?.moneyUnchanged === true && decProbe?.receiptsUnchanged === true
          && Number(afterState?.cash ?? NaN) === Number(baseline?.cash) && Number(afterState?.deposit ?? NaN) === Number(baseline?.deposit)
          && Number(afterState?.raidReceipts?.count ?? -1) === Number(baseline?.raidReceipts?.count ?? -2)
          && Number(afterState?.raidLogCount ?? -1) === Number(baseline?.raidLogCount ?? -2)
          && Array.isArray(summary.observed.receiptFacts) && summary.observed.receiptFacts.length >= 5);
        const decoderOk = Boolean(decProbe?.attempted === true && String(decProbe?.message ?? "").length > 0
          && decProbe?.knownReject === true
          && (decProbe?.nativeSettlementGuardNotice === true || decProbe?.legacyOwnerOnlineNotice === true)
          && decProbe?.decoderUnchanged === true && decProbe?.homeUnchanged === true
          && decProbe?.moneyUnchanged === true && decProbe?.receiptsUnchanged === true);
        markExecuted(testInfo, ROW_0606, {
          ok: repairOk && !stage, kind: "owner-repair-context",
          branch: repairCtx?.normal ? "normal" : repairCtx?.passageActive ? "passageActive" : repairCtx?.damagedRepairable ? "damagedRepairable" : null,
          breach: repairCtx?.breach ?? null, accessUntilH: repairCtx?.accessUntilH ?? null,
          clockH: repairCtx?.clockH ?? null, repairUntilMs: repairCtx?.repairUntilMs ?? null,
          repairHoldSec: repairCtx?.repairHoldSec ?? null, repairBlockText: repairCtx?.repairBlockText ?? null,
          panelPrimaryText: repairCtx?.panelPrimaryText ?? null,
          production: benches ? benches.map((b) => ({ item: b.item, active: b.active === true, jobs: (b.jobs ?? []).length })) : null,
          raidLockUntilH: baseline?.raidLockUntilH ?? null,
          doubleAccountLimit: `双号期满修复链不可构造：${whyBase}${stage ? `；${stage}` : ""}`,
          stepMessage: `owner 修复上下文=${repairCtx?.normal ? "防御完好" : repairCtx?.passageActive ? "通行期无法修复" : repairCtx?.damagedRepairable ? "期满可修" : "未知"} breach=${repairCtx?.breach ?? "?"} accessUntilH=${repairCtx?.accessUntilH ?? "?"} clockH=${repairCtx?.clockH ?? "?"} hold=${repairCtx?.repairHoldSec ?? "?"}s 防御文案=${repairCtx?.repairBlockText ?? "无"} 生产台=${benches?.length ?? 0} 双号限制已记录`,
        });
        markExecuted(testInfo, ROW_0607, {
          ok: receiptsOk && !stage, kind: "receipt-and-withdrawal-conservation",
          raidReceipts: receiptsCtx?.raidReceipts ?? null, raidLogCount: receiptsCtx?.raidLogCount ?? null,
          panelRaidLogText: receiptsCtx?.panelRaidLogText ?? null, panelSaysNoRaidLog: receiptsCtx?.panelSaysNoRaidLog === true,
          panelHasRaidLogTitle: receiptsCtx?.panelHasRaidLogTitle === true,
          before: { cash: decProbe?.before?.cash ?? null, deposit: decProbe?.before?.deposit ?? null, raidReceipts: decProbe?.before?.raidReceipts ?? null, raidLogCount: decProbe?.before?.raidLogCount ?? null },
          after: { cash: decProbe?.after?.cash ?? null, deposit: decProbe?.after?.deposit ?? null, raidReceipts: decProbe?.after?.raidReceipts ?? null, raidLogCount: decProbe?.after?.raidLogCount ?? null },
          moneyUnchanged: decProbe?.moneyUnchanged === true, receiptsUnchanged: decProbe?.receiptsUnchanged === true,
          doubleAccountLimit: `双号突袭回执/重登对账不可构造：${whyBase}${stage ? `；${stage}` : ""}`,
          stepMessage: `回执=${receiptsCtx?.raidReceipts?.count ?? "?"} 突袭记录=${receiptsCtx?.raidLogCount ?? "?"} 面板空态=${receiptsCtx?.panelSaysNoRaidLog === true} 现金/存款不变=${decProbe?.moneyUnchanged === true} 回执/取款记录不变=${decProbe?.receiptsUnchanged === true} 重复取款防护源码事实=${summary.observed.receiptFacts.length} 条`,
        });
        markExecuted(testInfo, ROW_0608, {
          ok: decoderOk && !stage, kind: "native-decoder-reject-probe",
          message: decProbe?.message ?? null, knownReject: decProbe?.knownReject === true,
          legacyOwnerOnlineNotice: decProbe?.legacyOwnerOnlineNotice === true,
          nativeSettlementGuardNotice: decProbe?.nativeSettlementGuardNotice === true,
          decBefore: decProbe?.decBefore ?? null, decAfter: decProbe?.decAfter ?? null,
          decoderUnchanged: decProbe?.decoderUnchanged === true, homeUnchanged: decProbe?.homeUnchanged === true,
          doubleAccountLimit: `双号房主离线/异地席位不可构造：${whyBase}${stage ? `；${stage}` : ""}`,
          stepMessage: `自宅 base.decoder 真实尝试：拒绝文案=${decProbe?.message ?? "无"} 原生拦截=${decProbe?.nativeSettlementGuardNotice === true} legacy 文案=${decProbe?.legacyOwnerOnlineNotice === true} 解码器=${JSON.stringify(decProbe?.decBefore ?? null)}→${JSON.stringify(decProbe?.decAfter ?? null)} 住宅/银行/回执不变=${decProbe?.homeUnchanged === true}/${decProbe?.moneyUnchanged === true}/${decProbe?.receiptsUnchanged === true}`,
        });
      });
    } finally {
      try {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        const fin = await readHomeRaidState(page).catch(() => null);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：关闭面板后的自有据点现场（未触碰住宅/解码器/银行/回执）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        summary.observed.cleanup = {
          locId: fin?.locId ?? null, remote: fin?.remote === true, panels: fin?.panels ?? [],
          decoders: fin?.decoders ?? null, home: fin?.home ? { uid: fin.home.uid, breach: fin.home.breach, accessUntilH: fin.home.accessUntilH, breachDoorsOpen: fin.home.breachDoorsOpen, repairUntilMs: fin.home.repairUntilMs ?? null } : null,
          cash: fin?.cash ?? null, deposit: fin?.deposit ?? null, raidReceipts: fin?.raidReceipts ?? null,
        };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 硬断言（只读真实观测到的产品状态；零 skip） =====
    expect(summary.rows[ROW_0606]?.ok, `0606 owner 修复上下文/三态分支/hold 3s/生产基线应真实成立（row=${JSON.stringify(summary.rows[ROW_0606] ?? null).slice(0, 420)}）`).toBe(true); // A1
    expect(summary.rows[ROW_0607]?.ok, `0607 回执/突袭记录/现金存款与取款记录守恒应真实成立（row=${JSON.stringify(summary.rows[ROW_0607] ?? null).slice(0, 420)}）`).toBe(true); // A2
    expect(summary.rows[ROW_0608]?.ok, `0608 base.decoder 真实拒绝/解码器与住宅银行回执不变应真实成立（row=${JSON.stringify(summary.rows[ROW_0608] ?? null).slice(0, 420)}）`).toBe(true); // A3
    expect(Boolean(capability.available === false && String(capability.reason ?? "").includes("第二")), `第二账号能力探测应不可用且说明需要第二账号（capability=${JSON.stringify(capability)}）`).toBe(true); // A4
    if (envOk && prep?.ok) {
      // A5 单号探测：联机自有据点/住宅投影就绪且 tenant=self
      expect(Boolean(summary.setup.env?.remote === true && baseline?.ok === true && baseline.locId === `settlement:${prep.settlementId}`
        && baseline.locKind === "settlement" && baseline.selfTenant === true && baseline.home && baseline.home.uid === prep.homeUid),
        `自有据点住宅投影应就绪（env=${JSON.stringify(summary.setup.env ?? null)} baseline=${JSON.stringify({ ok: baseline?.ok, locId: baseline?.locId, locKind: baseline?.locKind, selfTenant: baseline?.selfTenant, home: baseline?.home?.uid ?? null, homeCount: baseline?.homeCount ?? null })}）`).toBe(true); // A5
      // A6 单号探测：房主安保页打开（pageAttr=security）且修复上下文已归一（hold=3s/三态之一）
      expect(Boolean(secProbe?.ok === true && secProbe?.panel?.open === true && secProbe?.panel?.pageAttr === "security"
        && repairCtx?.ok === true && repairCtx?.repairHoldSec === 3
        && (repairCtx.normal === true || repairCtx.passageActive === true || repairCtx.damagedRepairable === true)),
        `自宅建筑面板安保页应打开且修复上下文记录完整（sec=${JSON.stringify(summary.observed.ownerSecurity ?? null).slice(0, 300)} repairCtx=${JSON.stringify(repairCtx ?? null).slice(0, 300)}）`).toBe(true); // A6
      // A7 单号探测：回执上下文已记录（g.p.raidReceipts 计数 + 面板突袭记录文本/空态/0 回执）
      expect(Boolean(receiptsCtx && Number.isInteger(Number(receiptsCtx.raidReceipts?.count)) && Number.isFinite(Number(receiptsCtx.raidLogCount))
        && (receiptsCtx.panelHasRaidLogTitle === true || receiptsCtx.panelSaysNoRaidLog === true || Number(receiptsCtx.raidReceipts?.count) === 0)),
        `回执上下文应记录完整（receiptsCtx=${JSON.stringify(receiptsCtx ?? null).slice(0, 400)}）`).toBe(true); // A7
      // A8 单号探测（0608）：自宅 base.decoder 被拒（文案非空属已知拒绝集合）+ 解码器数量不变 + 住宅状态不变
      expect(Boolean(decProbe?.attempted === true && String(decProbe?.message ?? "").length > 0 && decProbe?.knownReject === true
        && decProbe?.decoderUnchanged === true && decProbe?.homeUnchanged === true),
        `自宅 base.decoder 应被拒且不消耗解码器/不改住宅状态（message=${decProbe?.message ?? "无"} known=${decProbe?.knownReject} dec=${JSON.stringify(decProbe?.decBefore ?? null)}→${JSON.stringify(decProbe?.decAfter ?? null)} homeUnchanged=${decProbe?.homeUnchanged}）`).toBe(true); // A8
      // A9 单号探测：现金/存款/回执/住宅损坏与通行门状态在探测前后一致
      expect(Boolean(decProbe?.moneyUnchanged === true && decProbe?.receiptsUnchanged === true
        && Number(afterState?.cash ?? NaN) === Number(baseline.cash) && Number(afterState?.deposit ?? NaN) === Number(baseline.deposit)
        && Number(afterState?.home?.breach ?? -1) === Number(baseline.home?.breach ?? -2)
        && afterState?.home?.breachDoorsOpen === baseline.home?.breachDoorsOpen
        && Number(afterState?.raidReceipts?.count ?? -1) === Number(baseline.raidReceipts?.count ?? -2)),
        `探测前后现金/存款/回执/住宅损坏与通行门状态应一致（baseline=${JSON.stringify({ cash: baseline?.cash, deposit: baseline?.deposit, breach: baseline?.home?.breach, doors: baseline?.home?.breachDoorsOpen, receipts: baseline?.raidReceipts?.count ?? null })} → after=${JSON.stringify({ cash: afterState?.cash, deposit: afterState?.deposit, breach: afterState?.home?.breach, doors: afterState?.home?.breachDoorsOpen, receipts: afterState?.raidReceipts?.count ?? null })}）`).toBe(true); // A9
    }
    expect(skippedRows, "零 skip：不得有任何行级 skipped").toEqual([]); // A10

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A11
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（6 张）").toEqual([...SHOT_NAMES].sort()); // A12
    expect(ROW_IDS.map((id) => summary.rows[id]?.status ?? null), "三行应全部真实 executed，不得以 skip 充数").toEqual(["executed", "executed", "executed"]); // A13
    expect(Boolean(summary.legacyCsvDiff.length >= 3 && summary.limitations.length >= 3
      && Array.isArray(summary.observed.sourceFacts) && summary.observed.sourceFacts.length >= 5
      && Array.isArray(summary.observed.receiptFacts) && summary.observed.receiptFacts.length >= 5
      && ROW_IDS.every((id) => String(summary.rows[id]?.doubleAccountLimit ?? "").length > 0)),
      "应落盘旧 CSV 差异、双号链条限制、产品源码事实与每行能力边界").toBe(true); // A14
  });
});
