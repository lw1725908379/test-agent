/**
 * ROW-277 RN-1127-0451~0452｜重复点击取出 / 重进后核对进行中的生产批次
 * 一句话目的：在联机自有据点芯片车间内用产品工作台面板与服务器时钟口径验证：① 薄膜沉积机（labtable）批次完成后首次「领取」→ 实际产物（按 job.output 读经济服权威：建筑货架 freight+items + `assets.view` 投影 inventory）净增 1、job 清空、原料只扣 1；随后真实二次点击尝试（旧 job tile 已移除，捕获 detached/无 tile）并以过期 `base.collect` 产品命令（旧 index/seq/ledgerLane）负向探针模拟旧客户端重发 → 硬断言产物仍仅 +1、建筑货仓/产物总数不再变化、job 仍为空（无二次发放/无复制）；② 光刻机（reactor）启动 750s 长批次后推进服务器时钟 120s，经产品 travel.go 离开到 motel 再返回自有据点，硬断言仍仅同 1 个 job（lane/input/output 一致）、remaining 减少量与 `adminClockGet` 服务器间隔一致（±15s）、仍进行中、建筑货架/储物与离开前完全一致（无复制/丢失/提前产物）、返回 locId=`settlement:<st>`；收尾自动推进剩余并领取清空 job。WI DEV-G3-07 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM 补齐 bld_chemlab + bench_labtable + bench_reactor_1 各 1 并签收（仅 setup，记基线，结束时按基线清理多余）→ enterOwnSettlement → ensureProductionSetup（产品建造/安装，装齐 2 台）→ 清理未用物品 → 时钟探测；
 *   - 投料载体（sharedEstates）：停车终端产品路径租/召唤自有车辆 → beginGodGuard + ensureCriminalForCargo（装车需红名）→ 按车辆货位单件备货：S1 仅确保车辆有刻蚀片 hard_crystal_1×1，0451 消耗后、0452 投料前再确保硅片盒 reagents_1×1（租用掀背车 cargoSlots=1，见 vehicles.ts:314-319 / trunk.ts:227-229）→ GM 营地物资 camp1:only:<cargo> 到本据点走私船坞寄存架 → 销售面板 `stock:<id>`「搬出」→ 车尾菜单「装载货物」入车；场景内新装车的货物需经 travel.go 离场/返回让经济服从当前车辆 Cargo 重建 `p.Freight`（scene/verdict.go:121-135、scene.go:205-234），才能被 `work.start` 扣料（workshop.go:402）；
 *   - 全程真实 UI：建筑面板修改方案页点工作台 tile → 主按钮「打开 <机台>」→ workbench 面板 `input:<id>` → 主按钮「生产」；完成/移动后轮询 `job` 状态；`job:<lane>` → 主按钮「领取」；
 *   - 时间口径：admin `world.clock.advance` 推进 realm 时钟偏移（仅时间 setup，不替代结算；记 summary.clock；不可用按 state skip），随后轮询 runtime bench.jobs remaining→0 或减少；离场返回走 g3-03 `leaveToMotelAndReturn`（motel→enterOwnSettlement 产品路径，onAtMotel 截图）；
 *   - 硬断言只读权威：runtime bench.jobs（seq/input/output/remaining/total/ledgerLane）、propertyView `estate.storage[chemlabSlot].freight/items`、`assets.view` 投影 `g.realm.mapInventory`（economy p.Inventory）、车辆货物栏、realm clock `effective_now_ms`、面板 DOM（tile/主按钮文本/禁用状态）；`g.act` 回执只作辅助记录，不代替结算计数。产品 `work.collect` 把非货物产物从建筑 Items 自动转入 p.Inventory（estate/scene_estate.go:404-415、workshop.go:411-446），退役档案物品又被客户端背包过滤（custody.ts:35-37、items-weapons.json retiredArchiveItems），故产物计数必须读经济服投影而非 `g.p.inv`；
 *   - 旧名差异记 summary.legacyCsvDiff info（薄膜沉积机=旧实验台、刻蚀片 hard_crystal_1、光刻机=旧反应器、硅片盒 reagents_1、显影片 soft_crystal_*；0451 输出按实际 job.output 读取并以 `clientOutputExpected=drugs_bag_1` 记 info，避免与 ROW-276/278 的成品名称断言重复）；
 *   - 每步前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；红名流程 finally 先恢复身份再 restoreGodGuard。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/物品基线/GM bld_chemlab+bench_labtable+bench_reactor_1 签收 → enterOwnSettlement → ensureProductionSetup([labtable, reactor]) → cleanupSetupItems → 时钟探测
 *   S1 生产前置：beginGodGuard → ensureCriminalForCargo → ensureOwnedVehicle → 确保车辆 cargo 有 hard_crystal_1×1（已有则复用，否则 GM camp1 hard_crystal_1×1 → 搬出+装车）
 *   RN-1127-0451 重复点击取出
 *      动作：打开薄膜沉积机面板 → input:hard_crystal_1「生产」截 00-repeat-before-start.png → 推进时钟 240s → 等 remaining→0 截 01-repeat-batch-done.png → 领取(job:<lane>「领取」) 截 02-repeat-collected.png → 真实二次点击尝试（job tile 已无则点旧 tile 捕获 detached；若仍在则点 job tile+主按钮）截 03-repeat-second-attempt.png → 过期 base.collect 负向探针（旧 index/seq/ledgerLane）→ 等 1s 读权威
 *      断言：A1-A10 投料/批次 input=hard_crystal_1、车辆刻蚀片-1、时钟推进完成、首次领取 ok、实际 output 产物净增 1（货仓/储物 + assets.view inventory）、job 清空；A11-A14 重复尝试后产物仍仅 +1、权威总件数不再变化、job 仍为空、无问题
 *   RN-1127-0452 重进后核对进行中的生产批次
 *      动作：记基线 → 确保车辆 cargo 有 reagents_1×1（已有则复用，否则 GM camp1 reagents_1×1 → 搬出+装车；车辆单货位，0451 已消耗刻蚀片空出）→ travel.go 离场 motel 再返回同步 economy p.Freight → 打开光刻机面板 → input:reagents_1「生产」截 04-inprogress-start.png → 记离开前快照（job/货架/储物/时钟）→ 推进时钟 120s → leaveToMotelAndReturn（到 motel 截 05-inprogress-at-motel.png → 返回据点）→ 站回建筑/刷新 propertyView → 轮询 job remaining 减少 → 读返回后 job/货架/储物/时钟/locId 截 06-inprogress-returned.png
 *      断言：A15-A20 投料/批次 input=reagents_1、output=soft_crystal_*、初始 remaining>0、车辆硅片盒-1、时钟推进 ok；A21-A27 离场返回 ok、返回后同 1 个 job（lane/input/output 一致）、remaining 减少与服务器时钟间隔一致(±15s)、仍进行中、货架/储物与离开前完全一致、返回 locId=settlement:<st>、无问题
 *   Z 收尾（finally）：自愈清空两台残留 job（推进时钟+领取）→ 关面板 → 恢复身份到基线 → restoreGodGuard → GM 清理 setup 多余物品 → 记录货仓/交换库存余量 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败、离开到 motel 或返回自有聚落失败（scene：场景/站位）
 *   - input：ensureInput 失败；工作台面板/tile/主按钮/搬出/装车/车尾菜单未命中（input：菜单/按钮/option）
 *   - state：芯片车间/薄膜沉积机/光刻机无法准备、无法获得自有车辆、红名切换失败、GM camp1 货物未入库、realm 时钟不可用/推进未反映、缺首料、残留 job 无法清理（state：一次性前置/租地）
 *   - inventory：GM setup 物品按基线清理；camp1 刻蚀片 1 + 硅片盒 1 已消耗（0451 产物与 0452 清理领取的显影片留货仓记残余）；产物按 assets.view inventory 投影核对
 *
 * 资源预算：GM bld_chemlab×1 + bench_labtable×1 + bench_reactor_1×1（多余按基线回收）；GM camp1 hard_crystal_1×1 + reagents_1×1（消耗；单货位分批装车）；自有租车记录；持久芯片车间/薄膜沉积机/光刻机不回滚；不改产品、不提交/push、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-repeat-before-start.png、01-repeat-batch-done.png、02-repeat-collected.png、03-repeat-second-attempt.png、
 *   04-inprogress-start.png、05-inprogress-at-motel.png、06-inprogress-returned.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A29，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–5 分钟（setup/租车/搬运 ~60-90s + 0451 时钟推进/轮询 ~25s + 0452 离场往返 ~40-70s + 收尾清理 ~20s + 截图；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  ensureOwnPlotAndHome, giveItemsAndClaim, enterOwnSettlement, readInvCounts,
  readBaseRuntime, standAtOwnBuilding, tpInsidePlot, refreshPropertyView, readUiSnapshot,
} from "../flows/g3-dev-g3-01.mjs";
import { leaveToMotelAndReturn } from "../flows/g3-dev-g3-03.mjs";
import {
  BENCH, SETUP_ITEM_IDS, ensureProductionSetup, ensureOwnedVehicle, ensureCriminalForCargo,
  restoreIdentityBaseline, supplyCargoToExchange, carryOneCargoToVehicle, openBenchPanel,
  readWorkbenchPanel, selectWorkbenchTile, clickWorkbenchPrimary, produceOnBench, collectBenchJob,
  waitBenchJobs, clearBenchJobs, readBenchRuntime, readEstateStorage, waitEstateStorage,
  readAccountAssets, advanceRealmClock, resolveRealmId, readRealmClock, cleanupSetupItems,
  closeAllG3Panels, closeBenchPanel, readExchangeStock,
} from "../flows/g3-dev-g3-05.mjs";

const CASE_ID = "ROW-277";
const CASE_IDS = ["RN-1127-0451", "RN-1127-0452"];
const HARD = "hard_crystal_1";
const REAGENT = "reagents_1";
const EXPECTED_SHOTS = [
  "00-repeat-before-start.png", "01-repeat-batch-done.png", "02-repeat-collected.png", "03-repeat-second-attempt.png",
  "04-inprogress-start.png", "05-inprogress-at-motel.png", "06-inprogress-returned.png", "99-restored.png",
];
const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));
const sumObj = (obj) => Object.values(obj ?? {}).reduce((n, v) => n + (Number(v) || 0), 0);
const countOut = (fr, it, id) => (id ? Number(fr?.[id] ?? 0) + Number(it?.[id] ?? 0) : 0);
/** 读 `assets.view` 投影到 g.realm.mapInventory 的经济服权威背包（含客户端过滤的退役档案物品，realmClient.ts:789-796）。 */
const readEconomyInventory = (page) => page.evaluate(() => {
  const g = window.__game?.link?.g ?? window.__game;
  return { ...(g?.realm?.mapInventory ?? {}) };
}).catch(() => ({}));

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-07", rows: {}, gm: [], clock: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    outputRouting: `当前经济服把 labtable 的 hard_crystal_1 磨成退役档案物品 powder_common（workshop.go:298-321、items-weapons.json retiredArchiveItems）；work.collect 把非货物产物从建筑 Items 自动转入 p.Inventory（scene_estate.go:404-415），客户端背包按退役清单过滤（custody.ts:35-37），故产物 +1 的权威口径为 estate.storage freight+items 与 assets.view inventory 投影之和，而非仅建筑货仓或 g.p.inv。`,
    freightSync: `场景内 trunk.load 新装的 reagents_1 需经 travel.go 离场/返回，由经济服从当前车辆 Cargo 重建 p.Freight（scene/verdict.go:121-135、scene.go:205-234）后，work.start 的 removeStock 才能扣料（workshop.go:402、room.ts:4495-4499）。`,
    names: "旧 CSV 反应器/试剂/浓缩液/冷冻柜/实验台/硬晶体/粉末袋 → 当前 光刻机(bench_reactor_1)/硅片盒(reagents_1)/显影片(soft_crystal_1..3)/刻蚀机(bench_freezer_1)/薄膜沉积机(bench_labtable)/刻蚀片(hard_crystal_1..3)/新制芯片(drugs_bag_1..3)（shared/dictionaries/items-weapons.json）。",
    repeatTake: "RN-1127-0451「再次选择取出」：当前工作台 job 领取后立即从台面移除（baseBench.ts:382-393 jobs 由 desk.jobs 映射），UI 无 job tile/主按钮可再点；spec 记录真实二次点击尝试（旧 tile detached/无 tile）并以过期 base.collect 产品命令负向探针核对无二次发放（不把 skip/放宽当通过）。",
    inProgressReturn: "RN-1127-0452 实测走产品 travel.go 离场 motel 再返回 settlement（经济服 job done_at 持久，返回后投影 remaining 按服务器快照时间重算，estates.ts:157-240）。",
  },
};

const saveResult = (testInfo) => {
  try {
    const out = {
      caseId: CASE_ID,
      name: "RN-1127-0451~0452｜重复点击取出 / 重进后核对进行中的生产批次",
      module: "基地经营与黑市劫案",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    };
    if (summary.notes?.length) out.notes = summary.notes;
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(out, null, 2));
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  addStep(testInfo, id, "skipped", `data-precondition(${kind})：${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-277｜重复取出与离场重进进行中批次", () => {
  test("RN-1127-0451~0452｜重复点击取出 / 重进后核对进行中的生产批次", async ({ game }, testInfo) => {
    test.setTimeout(600_000);
    const { page } = game;
    saveResult(testInfo);

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
      shots.push({ name, label, path: file, size });
      log("shot", name, `${size}B`, label);
      await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return file;
    };

    let guard = null;
    let baselineIdentity = null;
    const baselineCounts = {};
    let setup = null;
    let vehicle = null;
    let realmId = null;
    let plotForCleanup = null;

    try {
      // ── S0 前置 ──
      const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 场景前置", init.ok ? "passed" : "failed", `initTestEnv(motel) 就绪=${init.ok ? "是" : "否"} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
      if (!init.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      }
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "input", `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
      }
      const own = await ensureOwnPlotAndHome(page, { summary, testInfo, why: CASE_ID });
      if (!own.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `自有地块/住宅无法准备：${own.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 自有地块/住宅无法准备（${own.reason ?? "unknown"}）`);
      }
      const settlementId = own.state.settlementId;
      const plot = own.state.plotId;
      plotForCleanup = plot;
      summary.observed.entry = { settlementId, plotId: plot };
      const invBase = await readInvCounts(page);
      for (const id of SETUP_ITEM_IDS) baselineCounts[id] = invBase[id] ?? 0;
      summary.observed.itemBaseline = baselineCounts;
      const wants = [
        { id: "bld_chemlab", count: 1 },
        { id: BENCH.labtable.item, count: 1 },
        { id: BENCH.reactor.item, count: 1 },
      ];
      const give = await giveItemsAndClaim(page, wants, { locId: "motel", summary, timeoutMs: 90_000 });
      const invGiven = await readInvCounts(page);
      addStep(testInfo, "S0 准备芯片车间与工作台件", give.ok ? "passed" : "failed",
        `GM 补件成功=${give.ok ? "是" : "否"} 签收方式=${give.phase ?? "无"} 背包 bld_chemlab=${invGiven.bld_chemlab ?? 0} ${BENCH.labtable.item}=${invGiven[BENCH.labtable.item] ?? 0} ${BENCH.reactor.item}=${invGiven[BENCH.reactor.item] ?? 0}`);
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      setup = await ensureProductionSetup(page, { benches: [BENCH.labtable.item, BENCH.reactor.item], summary, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 确保芯片车间与工作台", setup.ok ? "passed" : "failed",
        `芯片车间=${setup.chemlabUid ?? "无"} 账本槽=${setup.chemlabSlot ?? "无"} 安装=${(setup.installed ?? []).map((x) => `${x.item}(${x.via})`).join("、") || "无"} 原因=${setup.reason ?? "无"}`);
      if (!setup.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `芯片车间/工作台无法准备：${setup.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 芯片车间/工作台无法准备（${setup.reason ?? "unknown"}）`);
      }
      const earlyClean = await cleanupSetupItems(page, baselineCounts, { summary, testInfo });
      summary.observed.earlyCleanup = earlyClean;
      const clk0 = await resolveRealmId(page);
      realmId = clk0.realmId;
      const clkReady = realmId ? await readRealmClock(realmId) : { ok: false, reason: "no-realm-id" };
      summary.observed.clockProbe = { realmId, ok: clkReady.ok, adjustable: clkReady.adjustable ?? null, effectiveNowMs: clkReady.effectiveNowMs ?? null, error: clkReady.error ?? clkReady.reason ?? null };

      // ── S1 生产前置：红名守卫/车辆/GM 货物/搬运装车 ──
      let prepReason = null;
      await test.step("S1 生产前置（红名守卫/自有车辆/货物搬运装车）", async () => {
        if (!clkReady.ok) { prepReason = { kind: "state", reason: `realm 时钟不可用：${clkReady.error ?? clkReady.reason ?? "unknown"}` }; return; }
        guard = await beginGodGuard(page, { why: CASE_ID });
        summary.observed.godGuard = { ok: guard?.ok, before: guard?.before, after: guard?.after, action: guard?.action, reason: guard?.reason ?? null };
        const crim = await ensureCriminalForCargo(page, { summary, testInfo, why: CASE_ID });
        baselineIdentity = crim.baselineIdentity ?? null;
        if (!crim.ok) { prepReason = { kind: "state", reason: `红名切换失败：${crim.reason ?? "unknown"}` }; return; }
        const veh = await ensureOwnedVehicle(page, { summary, testInfo, why: CASE_ID });
        if (!veh.ok) { prepReason = { kind: "state", reason: `无法获得自有车辆：${veh.reason ?? "unknown"}` }; return; }
        vehicle = veh.vehicle;
        summary.observed.vehicle = { id: vehicle.id, uid: vehicle.uid, defId: vehicle.defId, source: veh.source, cargoCap: vehicle.cargoCap };
        const vehRef = vehicle.id ?? vehicle.uid;
        const assetsPre = await readAccountAssets(page);
        const vPre = (assetsPre.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
        const hardPre = (vPre?.cargo ?? []).filter((id) => id === HARD).length;
        if (hardPre >= 1) {
          summary.observed[`carry_${HARD}`] = { ok: true, stage: "existing", reason: null, via: "vehicle-existing" };
        } else {
          const sup = await supplyCargoToExchange(page, settlementId, HARD, 1, { summary, testInfo, why: `${CASE_ID}:${HARD}` });
          summary.observed[`supply_${HARD}`] = { ok: sup.ok, given: sup.given ?? 0, depot: sup.depot ?? null, depotId: sup.depotId ?? null, reason: sup.reason ?? null };
          if (!sup.ok) { prepReason = { kind: "state", reason: `GM 刻蚀片(${HARD}) 未入库：${sup.reason ?? "unknown"}` }; return; }
          const c = await carryOneCargoToVehicle(page, { settlementId, cargoId: HARD, vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: `ROW-277:carry:${HARD}` });
          summary.observed[`carry_${HARD}`] = { ok: c.ok, stage: c.stage ?? "done", reason: c.reason ?? null, via: c.load?.via ?? null };
          if (!c.ok) { prepReason = { kind: c.stage === "trunk-load" ? "input" : "state", reason: `刻蚀片搬出/装车失败（阶段=${c.stage}）：${c.reason ?? "unknown"}` }; return; }
        }
        const assets = await readAccountAssets(page);
        const vNow = (assets.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
        const hardNow = (vNow?.cargo ?? []).filter((id) => id === HARD).length;
        const reqNow = (vNow?.cargo ?? []).filter((id) => id === REAGENT).length;
        summary.observed.vehicleAfterLoad = { cargo: vNow?.cargo ?? [], hardCount: hardNow, reagentCount: reqNow, vehicleUid: assets.vehicleUid, cash: assets.cash };
        if (hardNow < 1) { prepReason = { kind: "state", reason: `车辆货物栏刻蚀片不足（${HARD}=${hardNow}）` }; return; }
        addStep(testInfo, "S1 生产前置就绪", "passed", `红名=${crim.ok ? "是" : "否"} 自有车辆=${vehRef}（${veh.source}） 车辆货物=${(vNow?.cargo ?? []).join("、")} 原因=就绪`);
      });
      if (prepReason) {
        for (const id of CASE_IDS) skipRow(testInfo, id, prepReason.kind, prepReason.reason);
      }

      const vehRef = vehicle ? (vehicle.id ?? vehicle.uid) : null;

      // ── RN-1127-0451 重复点击取出 ──
      if (!prepReason) {
        await test.step("RN-1127-0451 重复点击取出", async () => {
          const problems = [];
          const open = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, testInfo, reason: "ROW-277:0451:open" });
          if (!open.ok) {
            const kind = ["stand", "building-panel", "tile", "tile-click", "tile-not-picked", "building-primary", "building-primary-click", "bench-panel"].includes(open.stage) ? "input" : "state";
            skipRow(testInfo, "RN-1127-0451", kind, `打开薄膜沉积机工作台面板失败（阶段=${open.stage}）：${open.reason ?? "unknown"}`);
            return;
          }
          const benchUid = open.benchUid ?? null;
          const st0 = await readEstateStorage(page, plot, setup.chemlabSlot);
          const freight0 = st0.freight ?? {};
          const items0 = st0.items ?? {};
          const eco0 = await readEconomyInventory(page);
          const assets0 = await readAccountAssets(page);
          const v0 = (assets0.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
          const hardBefore = (v0?.cargo ?? []).filter((id) => id === HARD).length;
          if (hardBefore < 1) { skipRow(testInfo, "RN-1127-0451", "state", `车辆货物栏无刻蚀片（${hardBefore}）`); return; }

          const start = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, inputId: HARD, testInfo, reason: "ROW-277:0451:produce" });
          const job = (start.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const jobIndex = job?.index ?? 0;
          const jobSeq = job?.seq ?? null;
          const outId = job?.output ?? null;
          const initialRemainingSec = job ? Number((job.remainingH * 3600).toFixed(1)) : 0;
          const totalSec = job ? Number((job.totalH * 3600).toFixed(1)) : 0;
          const outBefore = countOut(freight0, items0, outId) + Number(eco0?.[outId] ?? 0);
          const readAuthoritative = async () => {
            const st = await readEstateStorage(page, plot, setup.chemlabSlot);
            const eco = await readEconomyInventory(page);
            return {
              freight: st.freight ?? {}, items: st.items ?? {}, eco,
              total: sumObj(st.freight) + sumObj(st.items) + sumObj(eco),
            };
          };
          const outOf = (snap) => (outId ? countOut(snap.freight, snap.items, outId) + Number(snap.eco?.[outId] ?? 0) : 0);
          const waitOut = async (want, label, timeoutMs = 8_000) => {
            const res = await pollUntil(readAuthoritative, (s) => outOf(s) >= want, { timeoutMs, pollMs: 250, label, log: false });
            if (!res.ok) await refreshPropertyView(page, plot, { timeoutMs: 3_500 }).catch(() => null);
            return res.value ?? res.last ?? (await readAuthoritative());
          };
          const clientOutputExpected = outId === "drugs_bag_1";
          await shot("00-repeat-before-start.png", "0451 薄膜沉积机投入刻蚀片后封装批次生成（进行中，等待完成）");

          if (!start.ok) problems.push(`start:${start.stage}:${start.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing-after-produce");
          else {
            if (job.input !== HARD) problems.push(`job-input:${job.input}`);
            if (!outId) problems.push("job-output-missing");
            if (!(initialRemainingSec > 0)) problems.push(`job-remaining:${initialRemainingSec}`);
          }
          const hardAfterStart = start.after?.vehCargo ?? null;
          const hardDelta = hardBefore - Number(hardAfterStart ?? hardBefore);
          if (hardDelta !== 1) problems.push(`input-delta:${hardBefore}->${hardAfterStart}`);

          let adv = null;
          let done = { ok: false, jobs: [] };
          let col1 = null;
          if (job) {
            adv = await advanceRealmClock(page, 240_000, { summary, why: "ROW-277:0451", realmId });
            if (!adv.ok) problems.push(`advance:${adv.reason ?? "failed"}`);
            else {
              done = await waitBenchJobs(page, {
                buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item,
                predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9),
                timeoutMs: 18_000, pollMs: 300, label: "ROW-277:0451:done",
              });
              if (!done.ok) problems.push("job-not-completed-after-clock");
              await shot("01-repeat-batch-done.png", "0451 服务器时钟推进后薄膜沉积机批次完成（已完成/可领取）");
              const doneJobs = done.jobs ?? [];
              col1 = await collectBenchJob(page, {
                plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, lane,
                prevJobs: doneJobs, testInfo, reason: "ROW-277:0451:collect",
              });
              await shot("02-repeat-collected.png", "0451 首次领取后（job 清空、实际产物进入建筑货仓）");
              if (!col1.ok) problems.push(`collect1:${col1.stage}:${col1.reason ?? "unknown"}`);
            }
          }

          // 首次领取后经济服权威快照（建筑货仓 + 储物 + assets.view inventory 投影）
          const st1 = await waitOut(outBefore + 1, `ROW-277:0451:out-after`);
          const outAfterFirst = outOf(st1);
          const deltaFirst = outAfterFirst - outBefore;
          const rt1 = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item });
          const jobsAfterFirst = rt1?.bench?.jobs ?? [];
          if (deltaFirst !== 1) problems.push(`out-delta-first:${outBefore}->${outAfterFirst}`);
          if (jobsAfterFirst.length !== 0) problems.push(`jobs-left-after-first:${jobsAfterFirst.length}`);

          // 真实二次点击尝试（job 已移除时旧 job tile 不存在 → 捕获 detached / 无 tile，记录主按钮现状）
          const panel1 = await readWorkbenchPanel(page);
          const jobTilePresent = (panel1.tiles ?? []).some((t) => t.tile === `job:${lane}`);
          const uiSecond = {
            jobTilePresent,
            primaryVisible: Boolean(panel1.primary?.visible),
            primaryText: panel1.primary?.text ?? "",
            primaryDisabled: panel1.primary?.disabled ?? null,
            primaryReason: panel1.primary?.reason ?? null,
            clicked: false, clickedText: null, clickError: null,
            tilesAfterFirst: (panel1.tiles ?? []).map((t) => `${t.tile}:${t.state}`),
          };
          if (jobTilePresent) {
            const sel2 = await selectWorkbenchTile(page, `job:${lane}`, { timeoutMs: 2_000 });
            if (sel2.ok) {
              const c2 = await clickWorkbenchPrimary(page, { timeoutMs: 2_000 });
              uiSecond.clicked = c2.ok;
              uiSecond.clickedText = c2.text ?? sel2.panel?.primary?.text ?? "";
              if (!c2.ok) uiSecond.clickError = c2.reason ?? "click-failed";
            } else uiSecond.clickError = sel2.reason ?? "select-failed";
          } else {
            const staleTile = page.locator(`#ui .panel[data-panel="bench"] button.rn-pc-station-tile[data-tile="job:${lane}"]`).first();
            try {
              await staleTile.click({ timeout: 700 });
              uiSecond.clicked = true;
              uiSecond.clickedText = "stale-job-tile";
            } catch (err) {
              uiSecond.clickError = `detached:${String(err?.message ?? err).slice(0, 120)}`;
            }
          }
          await shot("03-repeat-second-attempt.png", "0451 首次领取后再次尝试点击旧 job/主按钮（无 job tile 或已 detach）");

          // 过期产品命令负向探针（模拟旧客户端重发同一 collect；回执仅辅助记录，硬断言看权威计数）
          await page.waitForTimeout(400);
          const probeArgs = { uid: setup.chemlabUid, bench: benchUid, index: jobIndex, seq: jobSeq, ledgerLane: lane };
          const probe = await page.evaluate((cfg) => {
            return new Promise((resolve) => {
              const g = window.__game?.link?.g ?? window.__game;
              if (!g || typeof g.act !== "function") { resolve({ ok: false, error: "no-game" }); return; }
              let doneResolve = false;
              const finish = (err) => { if (doneResolve) return; doneResolve = true; resolve({ ok: !err, error: err ? String(err) : null }); };
              const timer = setTimeout(() => finish("command-timeout"), cfg.timeoutMs);
              try {
                g.act("base.collect", cfg.args, (err) => { clearTimeout(timer); finish(err); });
              } catch (e) { clearTimeout(timer); finish(String(e?.message ?? e)); }
            });
          }, { timeoutMs: 5_000, args: probeArgs }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          await page.waitForTimeout(1_200);
          const uiAfterProbe = await readUiSnapshot(page);
          const st2 = await waitOut(outAfterFirst, `ROW-277:0451:out-after-repeat`, 4_000);
          const rt2 = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item });
          const jobsAfterRepeat = rt2?.bench?.jobs ?? [];
          const outAfterRepeat = outOf(st2);
          const deltaRepeat = outAfterRepeat - outBefore;
          const total1 = st1.total;
          const total2 = st2.total;
          const extraAfterRepeat = total2 - total1;
          if (extraAfterRepeat !== 0) problems.push(`repeat-extra:${total1}->${total2}`);
          if (deltaRepeat !== 1) problems.push(`out-delta-repeat:${deltaRepeat}`);
          if (jobsAfterRepeat.length !== 0) problems.push(`jobs-after-repeat:${jobsAfterRepeat.length}`);

          summary.observed.p0451 = {
            attempted: true, benchUid,
            baseline: { freight: freight0, items: items0, eco: eco0, hardInVehicle: hardBefore, cash: assets0.cash },
            start: { ok: start.ok, stage: start.stage ?? null, reason: start.reason ?? null, primaryText: start.primaryText ?? "", hardBefore, hardAfter: hardAfterStart, inputDelta: hardDelta },
            job: job ? { lane, index: jobIndex, seq: jobSeq, kind: job.kind ?? null, input: job.input ?? null, output: outId, clientOutputExpected, initialRemainingSec, totalSec } : null,
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, reason: adv.reason ?? null } : null,
            done: { ok: done.ok, jobs: (done.jobs ?? []).map((j) => ({ lane: j.ledgerLane, input: j.input, output: j.output, remainingH: j.remainingH })) },
            collect1: col1 ? { ok: col1.ok, stage: col1.stage ?? null, reason: col1.reason ?? null, primaryText: col1.primaryText ?? "" } : null,
            afterFirst: { outId, outBefore, outAfter: outAfterFirst, outDelta: deltaFirst, total: total1, freight: st1.freight, items: st1.items, eco: st1.eco, jobs: jobsAfterFirst.map((j) => ({ lane: j.ledgerLane, input: j.input, output: j.output, remainingH: j.remainingH })) },
            uiSecond,
            staleProbe: { args: probeArgs, ack: probe, toasts: uiAfterProbe?.toasts ?? [], alerts: uiAfterProbe?.alerts ?? [] },
            afterRepeat: { outAfter: outAfterRepeat, outDelta: deltaRepeat, total: total2, totalDelta: extraAfterRepeat, freight: st2.freight, items: st2.items, eco: st2.eco, jobs: jobsAfterRepeat.map((j) => ({ lane: j.ledgerLane, input: j.input, output: j.output, remainingH: j.remainingH })) },
            problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0451"] = { status: "executed", expected: "首次领取实际产物 +1（建筑货仓/储物 + assets.view inventory）且 job 清空；重复点击尝试/过期 base.collect 探针不产生二次产物，权威总件数不变", actual: summary.observed.p0451 };
          addStep(testInfo, "RN-1127-0451 重复点击取出", rowOk ? "passed" : "failed",
            `投料=${start.ok ? "成功" : `失败(${start.stage})`} job=${job ? `${job.input}→${outId} 初始剩余=${initialRemainingSec}s 总时长=${totalSec}s` : "无"} 刻蚀片变化=${hardDelta === 1 ? "1→0" : `${hardBefore}->${hardAfterStart}`} 时钟推进=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 完成=${done.ok ? "是" : "否"} 首次领取=${col1?.ok ? "成功" : `失败(${col1?.stage ?? "未执行"})`} 权威产物=${outBefore}→${outAfterFirst}(${outId ?? "无"}) 二次尝试=${uiSecond.jobTilePresent ? `job tile 仍在(点击=${uiSecond.clicked ? "已点" : "未点"})` : `无 job tile(${uiSecond.clickError ?? "detached"})`} 探针回执=${probe.ok ? "无错/已被处理" : probe.error} 重复后权威产物=${outAfterRepeat} 权威总件数=${total1}→${total2} 残留job=${jobsAfterRepeat.length} 问题=${problems.length}`);
        });
      }

      // ── RN-1127-0452 重进后核对进行中的生产批次 ──
      if (!prepReason) {
        await test.step("RN-1127-0452 重进后核对进行中的生产批次", async () => {
          const problems = [];
          const assetsPre = await readAccountAssets(page);
          const vPre = (assetsPre.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
          const reagentPre = (vPre?.cargo ?? []).filter((id) => id === REAGENT).length;
          const reagentPrep = { existing: reagentPre, supply: null, carry: null };
          if (reagentPre < 1) {
            const supR = await supplyCargoToExchange(page, settlementId, REAGENT, 1, { summary, testInfo, why: `${CASE_ID}:0452:${REAGENT}` });
            reagentPrep.supply = { ok: supR.ok, given: supR.given ?? 0, depot: supR.depot ?? null, depotId: supR.depotId ?? null, reason: supR.reason ?? null };
            summary.observed[`supply_${REAGENT}_0452`] = reagentPrep.supply;
            if (!supR.ok) { reagentPrep.carry = { ok: false, stage: "state", reason: "GM 硅片盒未入库" }; summary.observed[`carry_${REAGENT}_0452`] = reagentPrep.carry; summary.observed.reagentPrep0452 = reagentPrep; }
            else {
            const cR = await carryOneCargoToVehicle(page, { settlementId, cargoId: REAGENT, vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: `ROW-277:0452:carry:${REAGENT}` });
            reagentPrep.carry = { ok: cR.ok, stage: cR.stage ?? "done", reason: cR.reason ?? null, via: cR.load?.via ?? null };
            summary.observed[`carry_${REAGENT}_0452`] = reagentPrep.carry;
            }
          } else {
            reagentPrep.carry = { ok: true, stage: "existing", reason: null, via: "vehicle-existing" };
          }
          summary.observed.reagentPrep0452 = reagentPrep;
          const freightSync = await leaveToMotelAndReturn(page, settlementId, {
            testInfo, why: `ROW-277:0452:freight-sync`, timeoutMs: 120_000,
          });
          summary.observed.freightSync0452 = {
            ok: freightSync.ok, stage: freightSync.stage ?? null, reason: freightSync.reason ?? null,
            motelLoc: freightSync.motelState?.locId ?? null, backLoc: freightSync.back?.locId ?? null,
          };
          if (!freightSync.ok) problems.push(`freight-sync:${freightSync.stage ?? "failed"}:${freightSync.reason ?? "unknown"}`);
          const open = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, testInfo, reason: "ROW-277:0452:open" });
          if (!open.ok) {
            const kind = ["stand", "building-panel", "tile", "tile-click", "tile-not-picked", "building-primary", "building-primary-click", "bench-panel"].includes(open.stage) ? "input" : "state";
            skipRow(testInfo, "RN-1127-0452", kind, `打开光刻机工作台面板失败（阶段=${open.stage}）：${open.reason ?? "unknown"}`);
            return;
          }
          const benchUid = open.benchUid ?? null;
          const st0 = await readEstateStorage(page, plot, setup.chemlabSlot);
          const assets0 = await readAccountAssets(page);
          const v0 = (assets0.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
          const reagentBefore = (v0?.cargo ?? []).filter((id) => id === REAGENT).length;
          if (reagentBefore < 1) problems.push(`reagent-before:${reagentBefore}(prep=${JSON.stringify(reagentPrep)})`);

          const start = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, inputId: REAGENT, testInfo, reason: "ROW-277:0452:produce" });
          const job = (start.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const inputId = job?.input ?? null;
          const outputId = job?.output ?? null;
          const initialRemainingH = job ? Number(job.remainingH) : 0;
          const initialRemainingSec = Number((initialRemainingH * 3600).toFixed(1));
          const clkStart = await readRealmClock(realmId);
          await shot("04-inprogress-start.png", "0452 光刻机投入硅片盒后批次生成（进行中，准备离场）");

          if (!start.ok) problems.push(`start:${start.stage}:${start.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing-after-produce");
          else {
            if (job.input !== REAGENT) problems.push(`job-input:${job.input}`);
            if (!/^soft_crystal_[123]$/.test(String(job.output ?? ""))) problems.push(`job-output:${job.output}`);
            if (!(initialRemainingSec > 0)) problems.push(`job-remaining:${initialRemainingSec}`);
          }
          const reagentAfterStart = start.after?.vehCargo ?? null;
          const reagentDelta = reagentBefore - Number(reagentAfterStart ?? reagentBefore);
          if (reagentDelta !== 1) problems.push(`input-delta:${reagentBefore}->${reagentAfterStart}`);

          // 离开前权威快照（货仓/储物不变；job 进行中；服务器时钟）
          const stBefore = await readEstateStorage(page, plot, setup.chemlabSlot);
          const freightBefore = JSON.stringify(sortedObj(stBefore.freight));
          const itemsBefore = JSON.stringify(sortedObj(stBefore.items));

          let adv = null;
          let trip = null;
          if (job) {
            adv = await advanceRealmClock(page, 120_000, { summary, why: "ROW-277:0452", realmId });
            if (!adv.ok) problems.push(`advance:${adv.reason ?? "failed"}`);
            trip = await leaveToMotelAndReturn(page, settlementId, {
              testInfo, why: "ROW-277:0452", timeoutMs: 120_000,
              onAtMotel: async () => { await shot("05-inprogress-at-motel.png", "0452 已离场到 motel（批次仍在服务器进行中）"); },
            });
            if (!trip?.ok) problems.push(`trip:${trip?.stage ?? "failed"}:${trip?.reason ?? "unknown"}`);
          }

          let afterJobs = [];
          let afterJob = null;
          let clkEnd = null;
          let storageEqual = false;
          let sameJob = false;
          let progressConsistent = false;
          let stillInProgress = false;
          let deltaSec = null;
          let elapsedSec = null;
          let progressDiffSec = null;
          let freightAfter = null;
          let itemsAfter = null;
          let locAfter = null;
          if (trip?.ok) {
            const rtWait = await pollUntil(() => readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item }), (rt) => Boolean(rt?.bench), { timeoutMs: 15_000, pollMs: 300, label: "ROW-277:0452:runtime-after-return", log: false });
            const rtAfterEnter = rtWait.value ?? (await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item }));
            const stood = await standAtOwnBuilding(page, { uid: setup.chemlabUid, testInfo, reason: "ROW-277:0452:return-stand" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            if (!stood?.ok) await tpInsidePlot(page, plot, { testInfo, reason: "ROW-277:0452:return-tp" }).catch(() => null);
            const stWait = await waitEstateStorage(page, plot, setup.chemlabSlot, () => true, { timeoutMs: 10_000, label: "ROW-277:0452:storage-after" });
            const moved = await waitBenchJobs(page, {
              buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item,
              predicate: (js) => { const j = js.find((x) => x.ledgerLane === lane && x.input === inputId); return Boolean(j && j.remainingH < initialRemainingH - 0.005); },
              timeoutMs: 20_000, pollMs: 350, label: "ROW-277:0452:progress-after-return",
            });
            afterJobs = moved.jobs ?? [];
            afterJob = afterJobs.find((j) => j.ledgerLane === lane) ?? null;
            clkEnd = await readRealmClock(realmId);
            const stAfter = await readEstateStorage(page, plot, setup.chemlabSlot);
            freightAfter = sortedObj(stAfter.freight);
            itemsAfter = sortedObj(stAfter.items);
            storageEqual = JSON.stringify(freightAfter) === freightBefore && JSON.stringify(itemsAfter) === itemsBefore;
            if (!storageEqual) problems.push(`storage-changed:${freightBefore}=>${JSON.stringify(freightAfter)};${itemsBefore}=>${JSON.stringify(itemsAfter)}`);
            sameJob = afterJobs.length === 1 && Boolean(afterJob) && afterJob.input === inputId && afterJob.output === outputId && afterJob.ledgerLane === lane;
            if (!sameJob) problems.push(`job-mismatch(count=${afterJobs.length},job=${afterJob ? `${afterJob.input}->${afterJob.output}@${afterJob.ledgerLane}` : "无"})`);
            if (afterJob && clkStart?.ok && clkEnd?.ok) {
              const afterRemainingSec = Number((afterJob.remainingH * 3600).toFixed(1));
              deltaSec = Number((initialRemainingSec - afterRemainingSec).toFixed(1));
              elapsedSec = Number(((clkEnd.effectiveNowMs - clkStart.effectiveNowMs) / 1000).toFixed(1));
              progressDiffSec = Number(Math.abs(deltaSec - elapsedSec).toFixed(1));
              stillInProgress = afterJob.remainingH > 0;
              progressConsistent = progressDiffSec <= 15;
              if (!progressConsistent) problems.push(`progress-diff:delta=${deltaSec}s,elapsed=${elapsedSec}s,diff=${progressDiffSec}s`);
            } else {
              problems.push(`clock-or-job-unreadable:job=${afterJob ? "ok" : "none"},startClk=${clkStart?.ok ?? false},endClk=${clkEnd?.ok ?? false}`);
            }
            const brt = await readBaseRuntime(page);
            locAfter = brt?.locId ?? null;
            if (locAfter !== `settlement:${settlementId}`) problems.push(`loc-after:${locAfter}`);
            await shot("06-inprogress-returned.png", "0452 返回据点后批次仍存在且 remaining 按服务器时钟减少");
          }

          summary.observed.p0452 = {
            attempted: true, benchUid,
            baseline: { freight: st0.freight, items: st0.items, reagentInVehicle: reagentBefore, reagentPrep, cash: assets0.cash },
            start: { ok: start.ok, stage: start.stage ?? null, reason: start.reason ?? null, primaryText: start.primaryText ?? "", reagentBefore, reagentAfter: reagentAfterStart, inputDelta: reagentDelta },
            job: job ? { lane, seq: job.seq ?? null, kind: job.kind ?? null, input: inputId, output: outputId, initialRemainingSec, totalSec: Number((job.totalH * 3600).toFixed(1)) } : null,
            clock: { startOk: clkStart?.ok ?? false, startMs: clkStart?.effectiveNowMs ?? null, endOk: clkEnd?.ok ?? false, endMs: clkEnd?.effectiveNowMs ?? null, elapsedSec },
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, beforeMs: adv.beforeMs ?? null, afterMs: adv.afterMs ?? null, reason: adv.reason ?? null } : null,
            freightSync: summary.observed.freightSync0452,
            trip: trip ? { ok: trip.ok, stage: trip.stage ?? null, reason: trip.reason ?? null, motelLoc: trip.motelState?.locId ?? null, backLoc: trip.back?.locId ?? null } : null,
            beforeLeave: { freight: stBefore.freight, items: stBefore.items, job: job ? { lane, input: inputId, output: outputId, remainingSec: initialRemainingSec } : null },
            afterReturn: {
              locId: locAfter,
              jobs: afterJobs.map((j) => ({ lane: j.ledgerLane, seq: j.seq ?? null, input: j.input, output: j.output, remainingSec: Number((j.remainingH * 3600).toFixed(1)), totalSec: Number((j.totalH * 3600).toFixed(1)) })),
              sameJob, storageEqual,
              deltaSec, elapsedSec, progressDiffSec, progressConsistent, stillInProgress,
              freight: freightAfter, items: itemsAfter,
            },
            problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0452"] = { status: "executed", expected: "离场返回后同 1 个批次保留（lane/input/output 一致），remaining 按服务器时钟间隔减少（±15s）且仍进行中，货仓/储物无复制无丢失，返回 settlement:<st>", actual: summary.observed.p0452 };
          addStep(testInfo, "RN-1127-0452 离场返回核对进行中批次", rowOk ? "passed" : "failed",
            `货运同步=${freightSync.ok ? "成功" : `失败(${freightSync.stage ?? "无"})`} 投料=${start.ok ? "成功" : `失败(${start.stage})`} job=${job ? `${inputId}→${outputId} 初始剩余=${initialRemainingSec}s 总时长=${Number((job.totalH * 3600).toFixed(1))}s` : "无"} 硅片盒变化=${reagentDelta === 1 ? "1→0" : `${reagentBefore}->${reagentAfterStart}`} 时钟推进=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 离场返回=${trip?.ok ? `成功(${trip.motelState?.locId ?? "motel"}→${locAfter})` : `失败(${trip?.stage ?? "未执行"}:${trip?.reason ?? "无"})`} 返回后job=${afterJob ? `${afterJob.input}→${afterJob.output}@${afterJob.ledgerLane} 剩余=${Number((afterJob.remainingH * 3600).toFixed(1))}s` : "无"} 进度减少=${deltaSec ?? "无"}s 服务器间隔=${elapsedSec ?? "无"}s 差=${progressDiffSec ?? "无"}s 仍进行中=${stillInProgress ? "是" : "否"} 货仓一致=${storageEqual ? "是" : "否"} 问题=${problems.length}`);
        });
      }
    } finally {
      try {
        if (setup?.ok) {
          const cleared = {};
          for (const item of [BENCH.labtable.item, BENCH.reactor.item]) {
            const cl = await clearBenchJobs(page, { plot: plotForCleanup, ledgerSlot: setup.chemlabSlot ?? null, buildingUid: setup.chemlabUid, benchItem: item, summary, testInfo, why: `${CASE_ID}:cleanup` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            cleared[item] = { ok: cl.ok, cleared: cl.cleared ?? [], reason: cl.reason ?? null };
          }
          summary.cleanup = { ...(summary.cleanup ?? {}), jobsCleared: cleared };
        }
        if (plotForCleanup && setup?.chemlabSlot) {
          const fr = await readEstateStorage(page, plotForCleanup, setup.chemlabSlot).catch(() => null);
          summary.cleanup = { ...(summary.cleanup ?? {}), freightResidual: fr?.freight ?? null, itemsResidual: fr?.items ?? null };
        }
        const ex = await readExchangeStock(page, summary.observed.entry?.settlementId ?? "").catch(() => null);
        summary.cleanup = { ...(summary.cleanup ?? {}), exchangeResidual: ex?.counts ?? null };
        await closeBenchPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo });
        if (baselineIdentity !== null || guard) {
          summary.observed.identityRestore = await restoreIdentityBaseline(page, baselineIdentity, { summary, why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        }
        if (guard) {
          const gr = await restoreGodGuard(page, guard);
          summary.observed.godGuardRestore = { ok: gr?.ok, before: gr?.before, target: gr?.target, after: gr?.after, action: gr?.action, reason: gr?.reason ?? null };
        }
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          itemCleanup: await cleanupSetupItems(page, baselineCounts, { summary, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) })),
          vehicle: vehicle ? { id: vehicle.id, uid: vehicle.uid } : null,
          persistent: "持久芯片车间/薄膜沉积机/光刻机不回滚；GM camp1 刻蚀片 1 + 硅片盒 1 已消耗；0451 产物（按实际 job.output）与 0452 收尾清理领取的显影片留存建筑货仓（见 freightResidual）",
        };
        await shot("99-restored.png", "收尾清理后的据点场景").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 200));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const skippedRows = CASE_IDS.filter((id) => summary.rows[id]?.status !== "executed");
    addStep(testInfo, "Z 汇总", skippedRows.length ? "skipped" : "passed", `已执行行=${CASE_IDS.filter((id) => summary.rows[id]?.status === "executed").join("/") || "无"} 跳过=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败

    const obs = summary.observed;
    const p0451 = obs.p0451 ?? {};
    const p0452 = obs.p0452 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0451.start?.ok ?? false, `0451 薄膜沉积机投料应成功（阶段=${p0451.start?.stage ?? "无"}；原因=${p0451.start?.reason ?? "无"}）`).toBe(true); // A1
    expect(p0451.job?.input ?? null, "0451 批次输入应为刻蚀片 hard_crystal_1").toBe(HARD); // A2
    expect(typeof (p0451.job?.output ?? null) === "string" && String(p0451.job?.output ?? "").length > 0, `0451 批次应记录实际产物 output（客户端期望 drugs_bag_1；实际=${p0451.job?.output ?? "无"}）`).toBe(true); // A3
    expect(p0451.job?.initialRemainingSec ?? 0, "0451 投料后批次初始剩余时间应 >0（服务器推进前未完成）").toBeGreaterThan(0); // A4
    expect(p0451.start?.inputDelta ?? 0, "0451 投料后车辆货物栏刻蚀片应消耗 1 件").toBe(1); // A5
    expect(p0451.advance?.ok ?? false, `0451 服务器时钟推进应成功（原因=${p0451.advance?.reason ?? "无"}）`).toBe(true); // A6
    expect(p0451.done?.ok ?? false, "0451 时钟推进后薄膜沉积机批次应完成（remaining→0）").toBe(true); // A7
    expect(p0451.collect1?.ok ?? false, `0451 首次领取应成功（阶段=${p0451.collect1?.stage ?? "无"}；原因=${p0451.collect1?.reason ?? "无"}）`).toBe(true); // A8
    expect(p0451.afterFirst?.outDelta ?? 0, `0451 首次领取后实际产物 ${p0451.afterFirst?.outId ?? "无"} 应净增 1（货仓/储物 + assets.view inventory 合计）`).toBe(1); // A9
    expect((p0451.afterFirst?.jobs ?? ["x"]).length, "0451 首次领取后工作台台面应无残留 job").toBe(0); // A10
    expect(p0451.afterRepeat?.outDelta ?? 0, `0451 重复点击/过期 base.collect 探针后产物应仍仅 +1（实际 outDelta=${p0451.afterRepeat?.outDelta ?? "无"}；二次点击=${JSON.stringify(p0451.uiSecond ?? {})}；探针回执=${JSON.stringify(p0451.staleProbe?.ack ?? null)}）`).toBe(1); // A11
    expect(p0451.afterRepeat?.totalDelta ?? -99, `0451 重复尝试后权威总件数应不再变化（实际 ${p0451.afterFirst?.total ?? "无"}→${p0451.afterRepeat?.total ?? "无"}）`).toBe(0); // A12
    expect((p0451.afterRepeat?.jobs ?? ["x"]).length, "0451 重复尝试后工作台台面应仍无 job").toBe(0); // A13
    expect(p0451.problems ?? ["missing"], "0451 全流程应无问题（投料/批次/时钟/领取/重复无二次发放/守恒）").toEqual([]); // A14

    expect(p0452.start?.ok ?? false, `0452 光刻机投料应成功（阶段=${p0452.start?.stage ?? "无"}；原因=${p0452.start?.reason ?? "无"}）`).toBe(true); // A15
    expect(p0452.job?.input ?? null, "0452 光刻机批次输入应为硅片盒 reagents_1").toBe(REAGENT); // A16
    expect(/^soft_crystal_[123]$/.test(String(p0452.job?.output ?? "")), `0452 光刻机批次输出应为显影片 soft_crystal_*（实际=${p0452.job?.output ?? "无"}）`).toBe(true); // A17
    expect(p0452.job?.initialRemainingSec ?? 0, "0452 投料后批次初始剩余时间应 >0（离场前进行中）").toBeGreaterThan(0); // A18
    expect(p0452.start?.inputDelta ?? 0, "0452 投料后车辆货物栏硅片盒应消耗 1 件").toBe(1); // A19
    expect(p0452.advance?.ok ?? false, `0452 服务器时钟推进 120s 应成功（原因=${p0452.advance?.reason ?? "无"}）`).toBe(true); // A20
    expect(p0452.trip?.ok ?? false, `0452 离场到 motel 并返回据点应成功（阶段=${p0452.trip?.stage ?? "无"}；原因=${p0452.trip?.reason ?? "无"}）`).toBe(true); // A21
    expect(p0452.afterReturn?.sameJob ?? false, `0452 返回后应仍仅有同 1 个 job（count/lane=${p0452.job?.lane ?? "无"}/input=${p0452.job?.input ?? "无"}/output=${p0452.job?.output ?? "无"}；实际=${JSON.stringify(p0452.afterReturn?.jobs ?? [])}）`).toBe(true); // A22
    expect(p0452.afterReturn?.progressConsistent ?? false, `0452 返回后 remaining 减少量应与服务器时钟间隔一致（±15s）：减少=${p0452.afterReturn?.deltaSec ?? "无"}s 服务器间隔=${p0452.afterReturn?.elapsedSec ?? "无"}s 差=${p0452.afterReturn?.progressDiffSec ?? "无"}s`).toBe(true); // A23
    expect(p0452.afterReturn?.stillInProgress ?? false, `0452 返回后批次应仍在进行中（remaining=${JSON.stringify((p0452.afterReturn?.jobs ?? []).map((j) => j.remainingSec))}s）`).toBe(true); // A24
    expect(p0452.afterReturn?.storageEqual ?? false, "0452 返回后建筑货仓/储物应与离开前完全一致（无复制/无丢失/无提前产物）").toBe(true); // A25
    expect(p0452.afterReturn?.locId === `settlement:${obs.entry?.settlementId ?? ""}`, `0452 返回后场景应为自有聚落 settlement:${obs.entry?.settlementId ?? "无"}（实际=${p0452.afterReturn?.locId ?? "无"}）`).toBe(true); // A26
    expect(p0452.problems ?? ["missing"], "0452 全流程应无问题（投料/批次/推进/离场返回/进度/守恒）").toEqual([]); // A27
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A28
    expect(skippedRows, "两行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A29
  });
});
