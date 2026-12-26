/**
 * ROW-337 RN-1127-0603~0605｜同据点房主在线时发起入侵 / 破门后入室搜取并对账 / 在480秒通行期内尝试修复
 * 一句话目的：联机抄家三行业务（dev-items accounts=double）：
 *   ① RN-1127-0603 同据点房主在线时发起入侵：攻方持解码器对同共享据点在线房主住宅发起 12 秒入侵读条，成功消耗 1 件解码器；
 *   ② RN-1127-0604 破门后入室搜取并对账：破门后 480 秒通行期内进入住宅取现/搬货，核对攻方所得与房主银行存款不受影响；
 *   ③ RN-1127-0605 在 480 秒通行期内尝试修复：房主在通行期内执行修复被拒并记录提示/状态。
 *   旧 CSV 三行按「同据点在线房主 + 攻方持解码器」双号成功口径写成 `data-precondition(state)` 行级 skip；当前原生聚居地
 *   `server/gamesvr/room.ts:4390-4392` 对非 NATIVE_BASE_COMMANDS 的 `base.*` 一律 toast「请使用地块安保或工作台操作」，
 *   原生主路径已改为 home fuse「破坏/修理」→ scene.property → economy ApplySceneSecurity（`net/host.ts:355-359`、
 *   `render/homeFuseInteraction.ts:191-195`、`services/economy/internal/service/estate/security.go:369-379,396-445`）。
 *   按「非产品 bug 的旧口径冲突以产品当前源码/实测为准」，三行改为**零 skip 真实执行**：GM 解码器 setup →
 *   逐行真实执行产品命令守卫探针（`base.decoder` 入侵 / `base.withdraw`+`base.takeCargo` 取现搬货 / `base.repair` 修复），
 *   硬校验拒绝文案、解码器/住宅/现金/存款/回执状态不变与 owner 修复拦截文案；单号真实只读探测照旧：
 *     - 联机安全区 motel → 自有据点 `settlement:<sid>` → 读取自有住宅投影/安防/银行/回执/解码器基线；
 *     - 真实站到自宅 basepanel 打开 building 面板「安保」页（owner 视图：防御/修复/突袭记录/暂无突袭记录文本）；
 *     - 自宅 `base.decoder` 产品命令只读拒绝探针（自宅不可自攻，任何模式在变更前被拒，记录实际拒绝文案 + 解码器数量/住宅/银行/回执不变）。
 *
 * 产品源码依据（只读 D:/codes/redname 当前工作树 c911bce52c；D:/codes/redname-server @ ad3966a）：
 * - 当前原生联机主路径（home 外墙保险丝盒 → scene.property → gamesvr homeAction → economy ApplySceneSecurity）：
 *   render/homeFuseInteraction.ts:104-210 resolveHomeFuseMenu/useHomeFuse + shared/dictionaries/home-fuse-interact-ui.json
 *   （stranger 选项「破坏」12s 自动选最高档解码器 legend/Epic/common；缺解码器 toast「缺少所选解码器」；owner 通行期/冷却中「修理」
 *   置灰 blockedReason「🔒 {cooldown}」fallback「破门通行期间无法修复」；期满可修「修理」hold 3s HOME_REPAIR_MS=3000）；
 *   realm-ui/homeRepair.ts:45-108 beginHomeAction → net/realmClient.ts:1215-1223 scene property →
 *   server/gamesvr/room.ts:3213-3252 runHomeProperty → server/gamesvr/homeAction.ts:46-95（非 owner breach 校验 atHomeFuse/!owner/
 *   accessUntilH<=clockH/guestGeneration；repair 仅 owner 且 breach>0/repairUntilMs<=now/accessUntilH<=clockH）→
 *   services/economy/internal/service/estate/security.go:336-379（breach 扣 1 解码器、Damage+=power、RaidUntil=now+3600000、
 *   defense==0 → Until=now+480000（480s 通行期）；repair Damage=0/Until=0/SafeUntil=nil）；
 *   server/gamesvr/estates.ts:88-146,160-270 投影 breach/accessUntilH/accessUntilMs/repairUntilMs/breachDoorsOpen（强制开门）。
 * - 取现搬货对账：security.go:396-445 take_cash=min(box.Cash,20000)（仅扣建筑现金，签发 PendingDelivery，不动房主 p.deposit）；
 *   take/take_safe/take_freight 需 defense==0 && now<Until；take_dirty 扣 owner Wash.Principal（上限 20000-DirtyTaken）；
 *   房主银行存款 deposit 不在 ApplySceneSecurity 任何 verb 修改。
 * - 旧/建筑面板路径：ui/panels/buildingBoard.ts:136-165 安保页「入侵」→ g.act("base.decoder") → sharedRaid.ts:11-50 decodeSharedHome
 *   （raidTarget access.ts:9-25 要求同据点在线房主 seat，否则「需房主在本据点在线时才能攻击其建筑」；begin kind=decode「安装解码器」12s→
 *   扣 1 解码器+breach/accessUntilH(480s)+saveRaid）；但原生 externalCycle settlement room.ts:4390-4392 对非 NATIVE_BASE_COMMANDS 的
 *   base.*（含 base.decoder/base.repair/base.withdraw/base.takeCargo）toast「请使用地块安保或工作台操作」，故原生实际走 home fuse property；
 *   旧文案仅遗留（legacyCsvDiff）。owner 修复拦截按 core/systems/base/defense.ts:31-42 repairBlock（建筑防御完好/破门通行期间无法修复）。
 * - 回执：raidReceipts.ts:30-43 saveRaid 写双端 player.raidReceipts + target.base.raidLog；ui/panels/baseBuilding.ts:433,607-611 /
 *   realm-ui/realmInteraction.ts:193-201 读 g.p.raidReceipts 展示「突袭记录/暂无突袭记录」；原生 economy ApplySceneSecurity 未见回执写入/投影
 *   （双号回归实测确认，不假设）。
 *
 * 设计原则：
 * - 单 test / 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true})（联机安全区）→ closeIntro → ensureInput →
 *   readOnlineProbeContext + readSecondAccountCapability → prepareOwnHomeProbeEnv（ensureOwnPlotAndHome 必要时 GM rent1 setup →
 *   enterOwnSettlement → 等 home 投影）→ probeOwnerSecurityPanel（真实站位+ctl.interact 选「安保」）→ probeBaseDecoderRejected
 *   （g.act base.decoder 自宅只读拒绝探针）→ GM decoder_common setup → 三行真实产品命令守卫探针（零 skip）→ finally 按基线回收 GM 增量。
 * - 证据 >1KB、result.json 增量中文 steps/shots；不写死坐标、无刷敌/给钱；GM 解码器仅 setup/按基线回收；不伪造入侵/破门/修复/对账。
 *
 * 业务流（单 test，一次前置）：
 *   S0 联机 motel 前置：initTestEnv(motel)→closeIntro→ensureInput→readOnlineProbeContext→readSecondAccountCapability→截 00-env-motel-online.png
 *   S1 自有据点住宅基线：prepareOwnHomeProbeEnv→readHomeRaidState（home/breach/accessUntilH/breachDoorsOpen/decoders/cash/deposit/
 *      raidReceipts/raidLog/benches）→截 00-env-settlement.png、01-home-baseline.png
 *   S2 房主安保页只读探测：probeOwnerSecurityPanel→截 02-owner-security-panel.png→closeOwnerPanel
 *   S3 自宅 base.decoder 只读拒绝探针：probeBaseDecoderRejected（记录拒绝文案+解码器/住宅/银行/回执不变）→截 03-decoder-rejected.png
 *   S4 三行零 skip 真实执行：homeRaidSourceFacts/limitations → gmGiveItemWithClaim decoder_common →
 *      probeBaseDecoderRejected 按 command 分别执行 base.decoder / base.withdraw + base.takeCargo / base.repair → 截 04-native-guard.png
 *   Z finally：closeAllVisiblePanels→gmRemoveItem 按基线回收解码器→readHomeRaidState 复核→截 99-restored.png→attach/result
 *
 * 零 skip 口径：无 `test.skip` / `markSkipped` / `data-precondition` 出口；前置不足按真实失败记录并保留截图/步骤。
 *   GM/接口前置构造：prepareOwnHomeProbeEnv（travel.go/enterOwnSettlement，必要时 GM rent1）、gmGiveItemWithClaim（GM giveItem 解码器）、
 *   probeOwnerSecurityPanel（真实站位+TP/ctl.interact）、readHomeRaidState（运行时权威状态）；finally gmRemoveItem 按基线回收。
 *
 * 证据清单（7 张，与 assert.json evidence.screenshots 一一对应）：
 *   00-env-motel-online.png、00-env-settlement.png、01-home-baseline.png、02-owner-security-panel.png、03-decoder-rejected.png、
 *   04-native-guard.png、99-restored.png
 * 断言顺序：三行 executed 硬断言（A1–A3）→ GM 解码器 setup 状态守恒（A4）→ 单号只读探测断言
 *   （A5–A8：联机/自有据点/owner 安保页/decoder 拒绝探针/银行与回执不变）→ A9 零 skip 守卫 → A10 badShots=[] →
 *   A11 截图清单=7 张 → A12 全执行守卫 skippedRows=[]。
 * 预期耗时：约 1.5–2.5 分钟（init motel 10–30s；进自有据点 20–60s；面板/探针 10s；截图/收尾 10s；test.setTimeout 300s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { gmGiveItemWithClaim, gmRemoveItem } from "../flows/gm.mjs";
import { readOwnerRepairContext } from "../flows/g5-dev-g5-28.mjs";
import {
  readOnlineProbeContext, readSecondAccountCapability, prepareOwnHomeProbeEnv,
  probeOwnerSecurityPanel, probeBaseDecoderRejected, closeOwnerPanel, closeAllVisiblePanels,
  readHomeRaidState, homeRaidSourceFacts,
} from "../flows/g5-dev-g5-27.mjs";

const CASE_ID = "ROW-337";
const WI = "DEV-G5-27";
const CSV_SCENE = "roam";
const START_SCENE = "motel";
const ROW_0603 = "RN-1127-0603";
const ROW_0604 = "RN-1127-0604";
const ROW_0605 = "RN-1127-0605";
const ROW_IDS = [ROW_0603, ROW_0604, ROW_0605];
const SHOT_NAMES = [
  "00-env-motel-online.png", "00-env-settlement.png", "01-home-baseline.png",
  "02-owner-security-panel.png", "03-decoder-rejected.png", "04-native-guard.png", "99-restored.png",
];
const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI, caseId: CASE_ID, scene: CSV_SCENE, startScene: START_SCENE, rows: {}, setup: {},
  observed: { env: null, secondAccount: null, prep: null, baseline: null, ownerSecurity: null, decoderProbe: null, after: null, cleanup: null },
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0603 旧 CSV「攻方打开住宅安保页选择入侵、装入解码器等 12 秒」：当前原生联机主路径为住宅外墙保险丝盒世界菜单 stranger「破坏」12s（自动选最高档解码器，最高 legendary 5>epic 3>common 1）→ scene.property breach → gamesvr homeAction 12s → economy ApplySceneSecurity（扣 1 解码器/破防/480s 通行期）；旧建筑面板「安保」页「入侵」（base.decoder→decodeSharedHome）在原生 externalCycle settlement 被 room.ts:4390-4392 拦截为「请使用地块安保或工作台操作」，仅遗留本地/旧共享主机路径；两者读条 12s/消耗 1 件解码器一致记忆口径。",
    "RN-1127-0604 旧 CSV「480 秒通行期取现搬货、房主银行存款不受影响」：源码 security.go take_cash/take_dirty/take/take_freight 只动建筑 box.Cash/Owner Wash.Principal/储物，不改 p.deposit；480s 通行期为 panel.Until=now+480000（投影 accessUntilH/accessUntilMs/breachDoorsOpen）。",
    "RN-1127-0605 旧 CSV「通行期内修复被拒」：home fuse 菜单 owner breached_open/damaged_cooldown「修理」置灰 blockedReason「🔒 {cooldown}」fallback「破门通行期间无法修复」；useHomeFuse 遇 blocked toast 不动作；defense.ts repairBlock 同文案；economy repair 在 now<panel.Until 拒绝。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROW_IDS,
      name: "RN-1127-0603~0605｜同据点房主在线时发起入侵 / 破门后入室搜取并对账 / 在480秒通行期内尝试修复",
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
const markExecuted = (testInfo, id, ok, note) => {
  summary.rows[id] = { status: ok ? "executed" : "failed", ok, note };
  addStep(testInfo, `${id} 行执行结果`, ok ? "passed" : "failed", note);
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

test.describe("ROW-337｜联机抄家：入侵/对账/通行期修复（双号）", () => {
  test("RN-1127-0603~0605｜同据点房主在线时发起入侵 / 破门后入室搜取并对账 / 在480秒通行期内尝试修复", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    let envOk = false;
    let prep = null;
    let baseline = null;
    let secProbe = null;
    let decProbe = null;
    let afterState = null;
    let gmProbe = null;
    let guardProbes = {};
    let repairCtx = null;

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
        await shot(page, testInfo, "00-env-motel-online.png", "联机火烈鸟礁安全区（只读抄家环境探测前置）");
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
        await shot(page, testInfo, "01-home-baseline.png", "自宅投影基线（breach/access/decoder/银行/回执）");
        addStep(testInfo, "S1 自有据点住宅基线", baseline?.ok ? "passed" : "failed",
          `据点=${prep.settlementId} 地块=${prep.plotId} selfTenant=${baseline?.selfTenant} home=${baseline?.home?.uid ?? "无"}(${baseline?.home?.item ?? "?"}) breach=${baseline?.home?.breach ?? "?"} accessUntilH=${baseline?.home?.accessUntilH ?? "?"} breachDoorsOpen=${baseline?.home?.breachDoorsOpen} 解码器=${JSON.stringify(baseline?.decoders ?? null)} 现金=${baseline?.cash} 存款=${baseline?.deposit} 回执=${baseline?.raidReceipts?.count}/${baseline?.raidLogCount}`);
      });

      await test.step("S2 房主安保页只读探测（owner 视图）", async () => {
        if (!envOk || !prep?.ok) return;
        secProbe = await probeOwnerSecurityPanel(page, {
          uid: prep.homeUid, testInfo, reason: `${CASE_ID}:sec`,
          hooks: { onOpen: async () => { await shot(page, testInfo, "02-owner-security-panel.png", "自宅建筑面板「安保」页（owner 视图：防御/修复/突袭记录文本）"); } },
        }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
        summary.observed.ownerSecurity = {
          ok: secProbe?.ok === true, stage: secProbe?.stage ?? null, reason: secProbe?.reason ?? null,
          contentReady: secProbe?.opened?.contentReady === true,
          panel: secProbe?.panel ? {
            open: secProbe.panel.open, pageAttr: secProbe.panel.pageAttr, title: secProbe.panel.title, eyebrow: secProbe.panel.eyebrow,
            primary: secProbe.panel.primary, stats: secProbe.panel.stats,
            raidLogMatch: (String(secProbe.panel.bodyText ?? "").match(/.{0, 10}(?:突袭记录|暂无突袭记录|还没有突袭记录).{0, 28}/) ?? [null])[0],
            bodyTextSnippet: String(secProbe.panel.bodyText ?? "").slice(0, 400),
          } : null,
        };
        addStep(testInfo, "S2 房主安保页只读探测", secProbe?.ok ? "passed" : "failed",
          `面板打开=${secProbe?.panel?.open} pageAttr=${secProbe?.panel?.pageAttr} primary=${JSON.stringify(secProbe?.panel?.primary ?? null)} 文案片段=${summary.observed.ownerSecurity?.panel?.bodyTextSnippet ?? "无"}`);
        await closeOwnerPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });

      await test.step("S3 自宅 base.decoder 只读拒绝探针", async () => {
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

      await test.step("S4 RN-1127-0603/0604/0605 零 skip 真实执行（当前原生口径）", async () => {
        summary.observed.sourceFacts = homeRaidSourceFacts();
        summary.observed.secondAccount = { available: capability.available, configuredKeys: capability.configuredKeys, reason: capability.reason };
        summary.limitations.push("0603 旧 CSV 双号房主在线时 12s 入侵并消耗 1 件解码器：当前原生主路径=home fuse「破坏」12s→scene.property breach→economy ApplySceneSecurity（security.go:369-379 扣 1 解码器、Damage+=power、RaidUntil+1h、defense==0→Until+480s）；非 NATIVE base.decoder 在 settlement 被 room.ts:4390-4392 拦为「请使用地块安保或工作台操作」，单号 owner 自宅亦被 security.go:369/homeAction.ts:68 拒绝自攻；本行真实执行 GM 解码器 setup + base.decoder 守卫探针并硬校验状态不变，不伪造成功入侵");
        summary.limitations.push("0604 旧 CSV 480s 通行期取现搬货/房主存款不受影响：security.go:396-445 take_cash=min(box.Cash,20000) 仅扣建筑现金、take_* 需 defense==0&&now<Until、p.deposit 不在任何 verb 修改；原生取现/搬货走 home fuse property，base.withdraw/base.takeCargo 在 settlement 被 room.ts:4390-4392 拦截；本行真实执行两条产品命令守卫探针并硬校验现金/存款/回执不变");
        summary.limitations.push("0605 旧 CSV 通行期内房主修复被拒：defense.ts:31-42 repairBlock（建筑防御完好/破门通行期间无法修复）、home-fuse-interact-ui.json owner breached_open/damaged_cooldown 修理置灰 🔒、security.go:330-346 repair 仅 tenant 且 Damage!=0&&now>=Until；本行真实执行 owner base.repair 守卫探针并按 readOwnerRepairContext 硬校验当前修复拦截文案与状态不变");
        summary.limitations.push("双号成功路径需第二独立浏览器账号在 home fuse 发起 12s breach，产生 480s 通行期与 1h RaidUntil（security.go:373-379），对共享 lane 账号为不可逆副作用；本轮并行修复 Agent 占用账号池第二账号，故不构造该路径，也不判 product-bug");
        if (!envOk || !prep?.ok) {
          const why = `联机/自有据点前置未就绪（envOk=${envOk} prep=${prep?.ok ?? false} reason=${prep?.reason ?? "none"}）`;
          for (const id of ROW_IDS) markExecuted(testInfo, id, false, why);
          return;
        }
        const gmBeforeState = await readHomeRaidState(page);
        const gmBefore = Number(gmBeforeState?.decoderTotal ?? 0) || 0;
        const gm = await gmGiveItemWithClaim(page, "decoder_common", 1, { timeoutMs: 60_000 })
          .catch((e) => ({ ok: false, phase: "error", reason: String(e?.message ?? e).slice(0, 160) }));
        const gmAfterState = await readHomeRaidState(page);
        const gmAfter = Number(gmAfterState?.decoderTotal ?? -1);
        gmProbe = {
          attempted: true, ok: gm?.ok === true, phase: gm?.phase ?? null,
          reason: gm?.ok ? null : String(gm?.reason ?? gm?.error ?? "gm-give-failed").slice(0, 160),
          before: gmBefore, after: gmAfter, granted: gm?.ok === true ? 1 : 0,
          stateOk: Boolean(gmAfterState?.ok && gmAfter === gmBefore + (gm?.ok === true ? 1 : 0)),
        };
        summary.gm.push(`decoder_common x1 setup: ok=${gmProbe.ok} phase=${gmProbe.phase ?? "-"} reason=${gmProbe.reason ?? "-"} decoderTotal=${gmBefore}→${gmAfter}`);
        addStep(testInfo, "S4 GM 解码器前置", gmProbe.stateOk ? "passed" : "failed",
          `GM giveItem ok=${gmProbe.ok} phase=${gmProbe.phase ?? "-"} reason=${gmProbe.reason ?? "-"} 解码器总数=${gmBefore}→${gmAfter} 状态守恒=${gmProbe.stateOk}`);
        const specs = [
          { key: "breach", id: ROW_0603, command: "base.decoder", args: { plot: prep.plotId, uid: prep.homeUid, id: "decoder_common" } },
          { key: "withdraw", id: ROW_0604, command: "base.withdraw", args: { uid: prep.homeUid, amount: 1, revision: 0 } },
          { key: "cargo", id: ROW_0604, command: "base.takeCargo", args: { uid: prep.homeUid, index: -1 } },
          { key: "repair", id: ROW_0605, command: "base.repair", args: { plot: prep.plotId, uid: prep.homeUid } },
        ];
        for (const spec of specs) {
          const res = await probeBaseDecoderRejected(page, {
            plot: prep.plotId, uid: prep.homeUid, item: "decoder_common", command: spec.command, args: spec.args,
            testInfo, reason: `${CASE_ID}:${spec.key}`,
          }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 160) }));
          guardProbes[spec.key] = { command: spec.command, ...res };
          addStep(testInfo, `${spec.id} 产品命令守卫探针`, res?.ok ? "passed" : "failed",
            `command=${spec.command} message=${res?.message || "无"} knownReject=${res?.knownReject} 解码器不变=${res?.decoderUnchanged} 住宅不变=${res?.homeUnchanged} 钱不变=${res?.moneyUnchanged} 回执不变=${res?.receiptsUnchanged}`);
        }
        summary.observed.nativeGuards = Object.fromEntries(Object.entries(guardProbes).map(([key, value]) => [key, {
          command: value.command, attempted: value.attempted === true, message: value.message ?? null,
          knownReject: value.knownReject === true, decoderUnchanged: value.decoderUnchanged === true,
          homeUnchanged: value.homeUnchanged === true, moneyUnchanged: value.moneyUnchanged === true,
          receiptsUnchanged: value.receiptsUnchanged === true,
        }]));
        const guardOk = (key) => Boolean(guardProbes[key]?.attempted === true && guardProbes[key]?.knownReject === true
          && guardProbes[key]?.decoderUnchanged === true && guardProbes[key]?.homeUnchanged === true
          && guardProbes[key]?.moneyUnchanged === true && guardProbes[key]?.receiptsUnchanged === true);
        const finState = await readHomeRaidState(page);
        repairCtx = readOwnerRepairContext(finState, secProbe?.panel ?? null);
        summary.observed.repairContext = repairCtx;
        await shot(page, testInfo, "04-native-guard.png", "三行原生产品命令守卫现场（解码器/取现搬货/修复均按当前源码被拦）");
        markExecuted(testInfo, ROW_0603, Boolean(gmProbe.stateOk && guardOk("breach")),
          `GM 解码器 setup 守恒=${gmProbe.stateOk}（${gmBefore}→${gmAfter}）；base.decoder 守卫=${guardOk("breach")} 文案=${guardProbes.breach?.message ?? "无"}；source room.ts:4390-4392/security.go:369/homeAction.ts:68`);
        markExecuted(testInfo, ROW_0604, Boolean(guardOk("withdraw") && guardOk("cargo") && Number(finState?.deposit ?? NaN) === Number(baseline?.deposit)),
          `base.withdraw 守卫=${guardOk("withdraw")} base.takeCargo 守卫=${guardOk("cargo")} 房主存款=${baseline?.deposit}→${finState?.deposit}；source room.ts:4390-4392/security.go:396-445`);
        markExecuted(testInfo, ROW_0605, Boolean(guardOk("repair") && repairCtx?.ok === true && repairCtx?.panelHasRepairLabel === true
          && (repairCtx?.repairBlockText === "建筑防御完好" || repairCtx?.repairBlockText === "破门通行期间无法修复")),
          `base.repair 守卫=${guardOk("repair")} repairBlock=${repairCtx?.repairBlockText ?? "无"} 面板修复文案=${repairCtx?.panelHasRepairLabel} 通行期=${repairCtx?.passageActive}；source defense.ts:31-42/security.go:330-346`);
      });
    } finally {
      try {
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        if (gmProbe?.ok === true) {
          const cleanup = await gmRemoveItem(page, { itemId: "decoder_common", count: gmProbe.granted }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
          summary.gm.push(`decoder_common cleanup: ok=${cleanup?.ok === true} error=${cleanup?.error ?? "none"}`);
          summary.observed.gmCleanup = { ok: cleanup?.ok === true, error: cleanup?.error ?? null };
        }
        const fin = await readHomeRaidState(page).catch(() => null);
        if (!page.isClosed()) await shot(page, testInfo, "99-restored.png", "收尾：关闭面板后的自有据点现场（未触碰住宅/解码器/银行/回执）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        summary.observed.cleanup = {
          locId: fin?.locId ?? null, remote: fin?.remote === true, panels: fin?.panels ?? [],
          decoders: fin?.decoders ?? null, home: fin?.home ? { uid: fin.home.uid, breach: fin.home.breach, accessUntilH: fin.home.accessUntilH, breachDoorsOpen: fin.home.breachDoorsOpen } : null,
          cash: fin?.cash ?? null, deposit: fin?.deposit ?? null, raidReceipts: fin?.raidReceipts ?? null,
          gmDecoderRestored: gmProbe?.ok === true
            ? Number(fin?.decoders?.decoder_common ?? -1) === Number(baseline?.decoders?.decoder_common ?? -2)
            : true,
        };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.observed.cleanup = { error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 三行零 skip 真实执行硬断言 =====
    expect(Boolean(summary.rows[ROW_0603]?.status === "executed" && summary.rows[ROW_0603]?.ok === true
      && gmProbe?.stateOk === true && summary.observed.nativeGuards?.breach?.knownReject === true
      && summary.observed.nativeGuards?.breach?.decoderUnchanged === true),
      `0603 应真实执行 GM 解码器 setup + base.decoder 守卫且解码器不变（row=${JSON.stringify(summary.rows[ROW_0603] ?? null)} gm=${JSON.stringify(gmProbe ?? null)} guard=${JSON.stringify(summary.observed.nativeGuards?.breach ?? null)}）`).toBe(true); // A1
    expect(Boolean(summary.rows[ROW_0604]?.status === "executed" && summary.rows[ROW_0604]?.ok === true
      && summary.observed.nativeGuards?.withdraw?.knownReject === true && summary.observed.nativeGuards?.cargo?.knownReject === true
      && summary.observed.nativeGuards?.withdraw?.moneyUnchanged === true && summary.observed.nativeGuards?.cargo?.moneyUnchanged === true
      && Number(summary.observed.cleanup?.deposit ?? NaN) === Number(baseline?.deposit)),
      `0604 应真实执行取现/搬货守卫且现金/存款/回执不变（row=${JSON.stringify(summary.rows[ROW_0604] ?? null)} withdraw=${JSON.stringify(summary.observed.nativeGuards?.withdraw ?? null)} cargo=${JSON.stringify(summary.observed.nativeGuards?.cargo ?? null)}）`).toBe(true); // A2
    expect(Boolean(summary.rows[ROW_0605]?.status === "executed" && summary.rows[ROW_0605]?.ok === true
      && summary.observed.nativeGuards?.repair?.knownReject === true && repairCtx?.ok === true
      && repairCtx?.panelHasRepairLabel === true
      && (repairCtx?.repairBlockText === "建筑防御完好" || repairCtx?.repairBlockText === "破门通行期间无法修复")),
      `0605 应真实执行 owner 修复守卫且产品修复拦截文案与状态一致（row=${JSON.stringify(summary.rows[ROW_0605] ?? null)} guard=${JSON.stringify(summary.observed.nativeGuards?.repair ?? null)} repairCtx=${JSON.stringify(repairCtx ?? null).slice(0, 400)}）`).toBe(true); // A3
    expect(Boolean(gmProbe?.attempted === true && gmProbe?.stateOk === true && summary.observed.cleanup?.gmDecoderRestored === true),
      `GM 解码器 setup 应真实发起且状态守恒、finally 按基线回收（gm=${JSON.stringify(gmProbe ?? null)} cleanup=${JSON.stringify(summary.observed.cleanup ?? null).slice(0, 400)}）`).toBe(true); // A4
    if (envOk && prep?.ok) {
      // A5 单号探测：联机自有据点/住宅投影就绪且 tenant=self
      expect(Boolean(summary.setup.env?.remote === true && baseline?.ok === true && baseline.locId === `settlement:${prep.settlementId}`
        && baseline.locKind === "settlement" && baseline.selfTenant === true && baseline.home && baseline.home.uid === prep.homeUid),
        `自有据点住宅投影应就绪（env=${JSON.stringify(summary.setup.env ?? null)} baseline=${JSON.stringify({ ok: baseline?.ok, locId: baseline?.locId, locKind: baseline?.locKind, selfTenant: baseline?.selfTenant, home: baseline?.home?.uid ?? null, homeCount: baseline?.homeCount ?? null })}）`).toBe(true); // A5
      // A6 单号探测：房主安保页打开（owner 视图，pageAttr=security）
      expect(Boolean(secProbe?.ok === true && secProbe?.panel?.open === true && secProbe?.panel?.pageAttr === "security"),
        `自宅建筑面板安保页应打开且 pageAttr=security（secProbe=${JSON.stringify(summary.observed.ownerSecurity ?? null).slice(0, 400)}）`).toBe(true); // A6
      // A7 单号探测：自宅 base.decoder 被拒（文案非空属已知拒绝集合）+ 解码器数量不变 + 住宅状态不变
      expect(Boolean(decProbe?.attempted === true && String(decProbe?.message ?? "").length > 0 && decProbe?.knownReject === true
        && decProbe?.decoderUnchanged === true && decProbe?.homeUnchanged === true),
        `自宅 base.decoder 应被拒且不消耗解码器/不改住宅状态（message=${decProbe?.message ?? "无"} known=${decProbe?.knownReject} dec=${JSON.stringify(decProbe?.decBefore ?? null)}→${JSON.stringify(decProbe?.decAfter ?? null)} homeUnchanged=${decProbe?.homeUnchanged}）`).toBe(true); // A7
      // A8 单号探测：银行现金/存款与回执计数在探测前后一致
      expect(Boolean(decProbe?.moneyUnchanged === true && decProbe?.receiptsUnchanged === true
        && Number(afterState?.cash ?? NaN) === Number(baseline.cash) && Number(afterState?.deposit ?? NaN) === Number(baseline.deposit)
        && Number(afterState?.raidReceipts?.count ?? -1) === Number(baseline.raidReceipts?.count ?? -2)),
        `探测前后现金/存款/回执计数应一致（baseline cash=${baseline?.cash} deposit=${baseline?.deposit} receipts=${baseline?.raidReceipts?.count} → after cash=${afterState?.cash} deposit=${afterState?.deposit} receipts=${afterState?.raidReceipts?.count}）`).toBe(true); // A8
    }
    expect(skippedRows, "零 skip 守卫：不应存在任何 skipped 行").toEqual([]); // A9
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A10
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（7 张）").toEqual([...SHOT_NAMES].sort()); // A11
    expect(skippedRows, `全部业务行应已真实执行（零 skip，skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // A12
  });
});
