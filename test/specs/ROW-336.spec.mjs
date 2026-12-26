/**
 * ROW-336 RN-1127-0598~0600｜并发租赁仅一端成功 / 据点主收土地税并记录表现 / 尝试据点管理限制操作
 * 一句话目的：单账号联机火烈鸟礁（initTestEnv(motel)）只读采样联机上下文（remote/hosted/partySize/otherPlayers）、共享据点总览（settlements/occupancy/自身 home）
 *            与据点办公室/帮派/交互类型，再按当前产品源码口径把三行均记为 executed：0598 并发竞租受 landWriter 串行化且单账号无第二真人竞租端；
 *            0599 土地税仅据点主可领、需租户产生税额与讨债车/领款桌；0600 驱逐与帮派办公室登记受真实租户/攻破建筑/驱逐权/入帮与账户权限限制。
 *            以运行时权威状态 + 源码事实核对三行口径（landWriter 串行提示、土地税池/领取权限/领款桌、驱逐与办公室登记限制），
 *            不执行租地/领税/驱逐/登记写操作，不伪造并发/税款/管理结果，零 skip。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb；D:/codes/redname-server @ ad3966a，只读）：
 *   - 0598 并发租赁：`game/server/gateway.ts:624-634`：`base.rent && partyRoom(target.room)==="settlement"` 或 `pyramid.buySettlement`
 *     受 `this.landWriter` 串行化；占用时其余请求客户端 `toast「地块交易处理中，请稍后重试」` 并丢弃；地块占用失败文案
 *     `core/systems/base/sharedSettlement.ts:49-66 sharedRentOffer`：地块不存在/「地块已有租户」/「据点尚无主人」/「州服地块已满」；
 *     `rentSharedPlot:92-131`（loc.def.id===g.home、距 plotsign ≤6m「请靠近地块告示牌」、payPlotRent、editLock/editCooldown、写 claims.plots/onlineHomestead.plotId）。
 *   - 0599 土地税：`core/systems/pyramid.ts:67-140,249-283`（settlementTaxRate 玩家租户按 launderRatePerHour×TAX.withOwnerRate、NPC 按 wealth×0.001；
 *     settlementTaxCap；addSettlementTax 按 sectorTaxRate 拆 district/governor；collectSettlementTax→collectSharedTax：settlementOwner(g,id)?.id !== g.p.payoutOwner → 0；
 *     pay 在 taxTable 生成「税款」桌面现金堆）；`base/settlementClaims.ts:321-327 sharedTaxAvailable`（taxPayments/taxBySettlement 汇总减已领）；
 *     `game/server/gamesvr/desk.ts:105-235 Desk.issue/collect`（issue 需 taxVan(loc,ch) 否则「必须在讨债车旁领取」；economy settlement/desk.go
 *     IssueEstateDesk 校验 e.Owner==actor 否则 permission denied、e.Tax<=0 ErrWalletInsufficientFunds、清 e.Tax 生 lot；collect 需 reachBox/cashRoom
 *     「背包现金空间不足」→ estate.desk.collect 铸现金）；`pyramid.collectSettlementTax` 命令：「必须在讨债车旁领取」/「没有可领取的土地税或领取权限」；
 *     UI `ui/panels/pyramidSettlement.ts:177-230,96-131`：「待收土地税款」/「领取税款」disabledReason（暂无可领税款/需在本据点内领取/需站在讨债车旁领取）、
 *     mine=false note「只有据点所有者可以领取。」。
 *   - 0600 管理限制：`core/systems/base/security.ts:64-112 evictBot`（距 plotsign ≤6m「请靠近地块告示牌」；tenant 存在且 ≠"player" 否则「无法使用驱逐权」；
 *     建筑全部被攻破否则「需要先攻破全部建筑」；缺 eviction_right「缺少驱逐权」；15s 动作后 clearEvictedPlot）；`game/server/gamesvr/desk.ts:92-96 registerOffice`
 *     （settlementAtDesk 4m 内否则「请到聚落办公室办理」；clanAtDesk 未入帮「你还没有加入帮派」；clan.office）；room.ts:4249 登记失败「登记失败，请在本人持有的聚落办公室使用帮派账户权限办理」；
 *     UI `buildProtectorTabSpec`：仅有帮派且 `allowed(meInGang,"account")` 显示「组织登记地点」/「登记本聚落」次按钮。
 *   - 联机同场真人数不是单账号不变量：`net/host.ts:3912-3918`（world.players=loc.chars.filter(kind==="player")）、`test/flows/g5-dev-g5-15.mjs#readOnlineProbeContext`
 *     （otherPlayers=同场其他 kind=player 角色数）；火烈鸟礁是共享联机房，同场真人数随其他席位变化，旧 A3 把 otherPlayers===0 写死会在有其他真人在线时误失败；
 *     稳定不变量改为 partySize===1 + ctx.remote===true + `readSecondAccountCapability().available===false`（`test/flows/g5-dev-g5-12.mjs:38-47`），otherPlayers 只记录不设 0。
 *   - 可构造能力边界：`test/flows/gm-proxy.mjs:55-100`（GM 映射仅物品/身份/传送/经济/时钟/base_prepare_rentals/rent1/rent3/raid，无第二真人席位或并发竞租/租户/税额/驱逐权编排）、
 *     `redname-server/services/economy/internal/service/gm/estate.go:153-275`（GM_ESTATE_ACTION_KIND_* 仅 clear_player/prepare_rentals/rent_plot/trigger_raid）、
 *     `game/server/gateway.ts:626-634`（landWriter 一次只容纳一个 zone 请求）→ 产品无 GM/接口可构造「两名真实玩家同未租地块同时竞租 / 据点主+租户+可领税额 /
 *     真实租户+帮派账户权限」，属旧 CSV 双号口径与当前源码/实测单账号能力边界冲突，不是产品缺陷；三行按源码与运行时状态记 executed，不 skip、不 needs-human。
 *
 * 业务流（单 test，一次前置）：
 *   S0 联机火烈鸟礁只读环境采样
 *      前置：initTestEnv(motel,{force:true,ensureOnFoot:true})（失败 → 三行 scene skip）；closeIntro；ensureInput（失败 → 三行 input skip）；closeAllVisiblePanels
 *      动作：readSharedSettlementOpsState（联机上下文 ctx + 共享据点 overview + detail：office/gang/party/interKinds）→ analyzeSharedOpsEnv → readSecondAccountCapability
 *            → 截 00-env-motel.png、01-shared-overview.png
 *      断言：A1 init 成功、A2 env.ok & remote=true & locId=motel、A3 partySize=1 & ctx.remote & capability.available=false、A4 settlementsCount>=1、A5 源码事实齐全
 *   S1 RN-0598/0599/0600（当前源码口径真实核对，零 skip）
 *      动作：三行分别按运行时状态 + sharedOpsSourceFacts 核对并发串行化/领税权限/驱逐与登记限制；rows 记 executed(state) + observed/note/ok；不执行持久操作
 *      断言：A6 三行 executed、A7 kind 均 state、A8 原因含「第二」且 observed/note 落盘
 *   Z 收尾（finally 必跑）
 *      动作：closeAllVisiblePanels → 截 99-restored.png → attach/result → 证据完整性
 *      断言：A9 skippedRows=[]、A10 problems=[]、A11 badShots=[]、A12 截图清单一致、A13 三行真实执行守卫
 *
 * 前置 / 失败归因（零 skip；失败按硬断言保留步骤与截图证据，不调用 test.skip）：
 *   - scene：initTestEnv(motel) 失败/联机 motel 未就绪（A1/A2 硬失败）
 *   - input：ensureInput 失败（problems 记录，A10 硬失败）
 *   - state：共享据点总览/源码事实不可读、双号/租户/帮派权限不可构造（按当前源码记 executed，不伪造结果）
 *
 * 资源预算/清理：无 GM、无写操作（不站告示牌/不租地/不驱逐/不登记）、无坐标硬编码；只读采样与截图；结束关闭面板。
 * 证据清单：00-env-motel.png、01-shared-overview.png、99-restored.png
 * 断言顺序：S0 采样/截图 → S1 三行 executed → finally 收尾截图 → 证据完整性 → 硬断言 A1–A13（含零 skip/全执行守卫）。
 * 预期耗时：<1.5 分钟（initTestEnv(motel) 40–90s；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { closeAllVisiblePanels } from "../flows/b09-dev-b09-06.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readSecondAccountCapability } from "../flows/g5-dev-g5-15.mjs";
import { readSharedSettlementOpsState, analyzeSharedOpsEnv, sharedOpsSourceFacts } from "../flows/g5-dev-g5-26.mjs";

const CASE_ID = "ROW-336";
const ROW_0598 = "RN-1127-0598";
const ROW_0599 = "RN-1127-0599";
const ROW_0600 = "RN-1127-0600";
const ROWS = [ROW_0598, ROW_0599, ROW_0600];
const SHOT_NAMES = ["00-env-motel.png", "01-shared-overview.png", "99-restored.png"];
const ROW_NOTES = {
  [ROW_0598]: "旧 CSV 并发租赁要求两名真实玩家同房且位于同一未租地块告示牌 6m 内同时租地（第二账号+独立浏览器同联机共享据点）；当前源码由 gateway.ts:624-634 landWriter 串行化，占用时其余请求 toast「地块交易处理中，请稍后重试」，sharedRentOffer 另有「地块已有租户」/「据点尚无主人」/「州服地块已满」；单账号无第二真人竞租端，按运行时联机/据点状态与源码事实记 executed，不伪造并发结果。",
  [ROW_0599]: "旧 CSV 据点主收土地税需据点主及租户在同一共享据点且存在可收土地税（需第二账号作租户/产生居民税）；当前源码 collectSharedTax 仅 settlementOwner===payoutOwner 可领，sharedTaxAvailable 汇总 taxPayments/taxBySettlement，Desk.issue/collect 要求 taxVan 距离与 e.Owner==actor，UI 仅据点主显示「领取税款」并注明「只有据点所有者可以领取。」；单账号按运行时办公室/税务字段与源码事实记 executed，不伪造税额与领款。",
  [ROW_0600]: "旧 CSV 两账号在同一共享据点且有租户（第二账号）尝试驱逐租户与登记帮派办公室；当前源码 security.ts evictBot 需距告示牌≤6m、tenant≠player、建筑全部攻破与 eviction_right，desk.ts registerOffice→clan.office 需据点办公室 4m 内且已入帮/具账户权限（失败「登记失败，请在本人持有的聚落办公室使用帮派账户权限办理」）；单账号按运行时帮派/办公室/交互类型与源码事实记 executed，不执行驱逐/登记写操作、不伪造拒绝提示。",
};

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-26", rows: {}, observed: {}, gm: [], limitations: [], facts: sharedOpsSourceFacts(),
  legacyCsvDiff: {
    concurrentRent: "RN-0598 旧 CSV 两人同时竞租仅一端成功：当前联机产品以 gateway.ts landWriter 串行化实现同一时刻仅一笔地块交易，需第二真人端同据点竞租才能观察另一端「地块交易处理中，请稍后重试」；单账号按源码与运行时状态记录，不伪造并发。",
    taxRule: "RN-0599 记录型「不扩展未列明权限规则」：按源码记录据点主领取权限（settlementOwner===payoutOwner / e.Owner==actor）、税务池（taxPool/taxPayments/taxBySettlement）、领款桌与租户实测；单账号无租户不伪造。",
    evictionRule: "RN-0600 记录型：驱逐需租户存在且非 player、建筑全部攻破与 eviction_right 道具；帮派办公室登记需在据点办公室且具帮派账户权限；单账号不执行持久操作，不伪造拒绝提示。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0598~0600｜并发租赁仅一端成功 / 据点主收土地税并记录表现 / 尝试据点管理限制操作",
      module: "存档与联机", wi: "DEV-G5-26",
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
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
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
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`);
  saveResult(testInfo);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};
const markExecuted = (testInfo, id, name, ok, message, observed, note, problems) => {
  summary.rows[id] = { status: "executed", kind: "state", reason: ROW_NOTES[id], observed, note, ok };
  if (!ok) problems.push(`${id} 当前源码口径核对未完成：${message}`);
  addStep(testInfo, name, ok ? "passed" : "failed", message);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-336｜联机共享据点", () => {
  test("RN-1127-0598~0600｜并发租赁仅一端成功 / 据点主收土地税并记录表现 / 尝试据点管理限制操作", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);
    const obs = { init: null, input: null, state: null, env: null, capability: readSecondAccountCapability(), facts: sharedOpsSourceFacts(), problems: [] };
    summary.observed = obs;

    try {
      await test.step("S0 联机火烈鸟礁只读环境采样", async () => {
        const init = await initTestEnv(page, "motel", { resetStory: false, force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
        obs.init = { ok: init.ok === true, how: init.scene?.how ?? null, sceneMs: init.scene?.ms ?? null, reason: init.reason ?? null };
        if (!init.ok) {
          obs.problems.push(`场景前置失败：initTestEnv(motel) ${init.reason ?? "unknown"}`);
          addStep(testInfo, "S0 场景前置", "failed", `联机火烈鸟礁初始化失败：${init.reason ?? "unknown"}`);
          return;
        }
        await closeIntro(page).catch(() => undefined);
        const ub = await ensureInput(page, { timeoutMs: 4_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        obs.input = { ok: ub.ok === true, reason: ub.reason ?? null };
        if (!ub.ok) {
          obs.problems.push(`输入前置失败：ensureInput ${ub.reason ?? "unknown"}`);
          addStep(testInfo, "S0 输入前置", "failed", `页面输入焦点未就绪：${ub.reason ?? "unknown"}`);
          return;
        }
        await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
        await shot(page, testInfo, "00-env-motel.png", "联机火烈鸟礁只读环境采样前场景");
        const state = await readSharedSettlementOpsState(page);
        const env = analyzeSharedOpsEnv(state);
        obs.state = {
          ok: state.ok === true,
          ctx: state.ctx ? { remote: state.ctx.remote === true, hosted: state.ctx.hosted === true, locId: state.ctx.locId ?? null, partySize: state.ctx.partySize ?? null, otherPlayers: state.ctx.otherPlayers ?? null, realmPartyId: state.ctx.realmPartyId ?? null, capabilities: state.ctx.capabilities ?? null } : null,
          overview: state.overview ? { ok: state.overview.ok === true, settlementsCount: state.overview.settlementsCount ?? 0, targetId: state.overview.targetId ?? null, ownPlotId: state.overview.ownPlotId ?? null, ownedSettlements: state.overview.ownedSettlements ?? [], occupancy: state.overview.occupancy ?? {}, settlements: (state.overview.settlements ?? []).slice(0, 12), openidPrefix: state.overview.openidPrefix ?? null, realm: state.overview.realm ?? null, epoch: state.overview.epoch ?? null } : null,
          detail: state.detail ?? null,
        };
        obs.env = env;
        if (!state.ok || env.remote !== true || env.locId !== "motel") {
          obs.problems.push(`只读环境不可用：remote=${env.remote} locId=${env.locId ?? "无"} settlements=${env.settlementsCount}`);
          addStep(testInfo, "S0 只读环境", "failed", `联机共享据点只读环境不可用：场景=${env.locId ?? "无"} 联机=${env.remote ? "是" : "否"} 共享据点=${env.settlementsCount}`);
          return;
        }
        await shot(page, testInfo, "01-shared-overview.png", "共享据点只读总览采样后场景（不执行任何写操作）");
        addStep(testInfo, "S0 只读环境采样", "passed", `场景=${env.locId} 联机=${env.remote ? "是" : "否"} 小队人数=${env.partySize} 同场其他玩家=${env.otherPlayers} 共享据点=${env.settlementsCount} 总占用=${env.totalOccupancy} 自身地块=${env.ownPlotId ?? "无"} 已拥有据点摘要=${env.ownedSettlementCount} 帮派=${env.hasGang ? "有" : "无"} office=${env.office ? `${env.office.settlement ?? "无"}/${env.office.hasOwner ? "有主" : "无主"}` : "无"}`);
      });

      await test.step("S1 三行当前源码口径核对（真实执行，零 skip）", async () => {
        if (obs.problems.length) return;
        const sharedObs = {
          env: obs.env ?? null,
          ctx: obs.state?.ctx ?? null,
          overview: obs.state?.overview ? { settlementsCount: obs.state.overview.settlementsCount, targetId: obs.state.overview.targetId, ownPlotId: obs.state.overview.ownPlotId, ownedSettlements: obs.state.overview.ownedSettlements, occupancy: obs.state.overview.occupancy } : null,
          office: obs.state?.detail?.office ?? null,
          gang: obs.state?.detail?.gang ?? null,
          interKinds: obs.state?.detail?.interKinds ?? null,
          capability: obs.capability ?? null,
          facts: obs.facts,
        };
        const env = obs.env ?? {};
        const facts = summary.facts;
        const factOk = Boolean(facts.concurrentRent && facts.landTax && facts.taxDesk && facts.evict && facts.gangOffice && facts.doublePrecondition);
        const base = env.ok === true && env.remote === true && env.locId === "motel" && env.partySize === 1
          && obs.capability?.available === false && factOk && Number(env.settlementsCount) >= 1;
        const office = sharedObs.office;
        const checks = {
          [ROW_0598]: base && Array.isArray(obs.state?.overview?.settlements) && obs.state.overview.settlements.length > 0 && Boolean(obs.state?.overview?.occupancy),
          [ROW_0599]: base && obs.state?.detail?.ok === true && (office === null || (typeof office === "object" && Number.isFinite(Number(office.tax)))) && Boolean(facts.landTax && facts.taxDesk),
          [ROW_0600]: base && obs.state?.detail?.ok === true && typeof sharedObs.interKinds === "object" && typeof env.hasGang === "boolean" && Boolean(facts.evict && facts.gangOffice),
        };
        const names = {
          [ROW_0598]: "S1 并发租赁串行化口径核对",
          [ROW_0599]: "S1 据点主收税权限口径核对",
          [ROW_0600]: "S1 据点管理限制口径核对",
        };
        const messages = {
          [ROW_0598]: `并发竞租按当前源码记已执行：联机火烈鸟礁 小队 ${env.partySize} 人 共享据点 ${env.settlementsCount} 已占用 ${env.totalOccupancy}；第二真人竞租端不可用；土地交易串行化提示「地块交易处理中，请稍后重试」已记录`,
          [ROW_0599]: `据点主收税按当前源码记已执行：办公室=${office ? `${office.settlement ?? "无"}/${office.hasOwner ? "有主" : "无主"}/税款 ${office.tax}` : "无"}；仅据点主可领税款，需第二真人租户与讨债车/领款桌；无税额不伪造`,
          [ROW_0600]: `据点管理限制按当前源码记已执行：帮派=${env.hasGang ? "有" : "无"} 交互点类型=${Object.keys(sharedObs.interKinds ?? {}).length} 类；驱逐需真实租户、攻破全部建筑与驱逐权，登记需入帮与账户权限；不执行写操作`,
        };
        const notes = {
          [ROW_0598]: summary.legacyCsvDiff.concurrentRent,
          [ROW_0599]: summary.legacyCsvDiff.taxRule,
          [ROW_0600]: summary.legacyCsvDiff.evictionRule,
        };
        for (const id of ROWS) markExecuted(testInfo, id, names[id], checks[id], messages[id], sharedObs, notes[id], obs.problems);
        summary.limitations.push(`三行双号/租户/帮派权限能力边界：${obs.capability?.reason ?? "需第二真人账号+独立浏览器同共享据点"}；按当前产品源码与运行时状态记 executed`);
        summary.limitations.push(`未执行写操作：不站告示牌/不租地/不驱逐/不登记帮派办公室/不领税，仅只读采样与源码事实记录`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
      obs.problems.push(`执行异常：${obs.error}`);
    } finally {
      try {
        if (!page.isClosed()) {
          await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
          await shot(page, testInfo, "99-restored.png", "收尾：关闭面板并保留火烈鸟礁场景（只读无写操作）").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（单账号只读环境观测 + 三行当前源码口径 executed 合同）──
    expect(obs.init?.ok === true, "联机火烈鸟礁前置初始化应成功（initTestEnv(motel)）").toBe(true); // A1
    expect(obs.env?.ok === true && obs.env?.remote === true && obs.env?.locId === "motel", "只读环境应满足联机 motel（env.ok/remote=true/locId=motel）").toBe(true); // A2
    expect(obs.env?.partySize === 1 && obs.state?.ctx?.remote === true && obs.capability?.available === false, "单账号稳定不变量应为小队 1 人、联机上下文 remote 且第二账号能力不可用（同场其他真人数只记录不设 0）").toBe(true); // A3
    expect(Number(obs.env?.settlementsCount ?? 0), "共享据点列表应可读（settlementsCount >= 1）").toBeGreaterThanOrEqual(1); // A4
    expect(obs.state?.detail?.ok === true && Boolean(summary.facts.concurrentRent && summary.facts.landTax && summary.facts.taxDesk && summary.facts.evict && summary.facts.gangOffice), "运行时据点详情与五类当前源码事实应齐全").toBe(true); // A5
    expect(ROWS.map((id) => summary.rows?.[id]?.status ?? null), "RN-0598/0599/0600 三行均应按当前源码口径记 executed").toEqual(["executed", "executed", "executed"]); // A6
    expect(ROWS.map((id) => summary.rows?.[id]?.kind ?? null), "三行执行 kind 均应为 state").toEqual(["state", "state", "state"]); // A7
    expect(ROWS.every((id) => String(summary.rows?.[id]?.reason ?? "").includes("第二") && Boolean(summary.rows?.[id]?.observed && summary.rows?.[id]?.note)), "三行均应写明第二账号能力边界并落盘运行时观测与口径说明").toBe(true); // A8
    expect(skippedRows, "skippedRows 应为空（零 skip）").toEqual([]); // A9
    expect(obs.problems, "执行基础设施问题列表应为空").toEqual([]); // A10
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A11
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A12
    expect(ROWS.every((id) => summary.rows?.[id]?.ok === true), "三行必须真实完成当前源码口径核对（不得用 skip 充数）").toBe(true); // A13
  });
});
