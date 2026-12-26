/**
 * ROW-275 RN-1127-0443/0445/0446｜背包无建筑件时查看建造选项 / 完成反应器批次后取出 / 反应器装入试剂并观察批次
 * 一句话目的：在联机自有据点内验证三件事：① 背包无建筑件时按 B 打开的土地规划面板（plot-scheme-view）仍可打开、槽位完整、建筑件统计=0、无可用安装主按钮与候选、空提示记录实际文案；② 在芯片车间光刻机（旧「反应器」）以产品工作台面板投入 1 件硅片盒（旧「试剂」reagents_1）→ 批次生成 → 服务器时钟推进到完成后「领取」→ 货仓显影片（旧「浓缩液」soft_crystal_*）仅增加 1 件、原料只消耗 1 次；③ 再次投入第二件硅片盒并推进服务器时钟 60s，核对批次按服务器时间推进（remaining 减少一致）、仍进行中、无提前产物。WI DEV-G3-05 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM 补齐 1×bld_chemlab + 1×bench_reactor_1 并签收（仅 setup，记录基线，结束时清理多余回基线）→ enterOwnSettlement → ensureProductionSetup（无车间用 B 土地规划产品建造；缺模块用产品命令 base.install 安装，等 estate.parents/runtime bench 投影）→ 清理未用 setup 物品 → 0443；
 *   - 投料载体（sharedEstates 口径）：ensureOwnedVehicle（停车终端租车/召唤）→ beginGodGuard + gmIdentity(criminal)（装车需红名）→ GM 营地物资 camp1:only:reagents_1×2 到本据点走私船坞寄存架 → 销售面板选中 stock:reagents_1 点 inspector「搬出」→ 车尾菜单「装载货物」入车（车辆在 g.p.vehicles 且为 vehicleUid → saveStrong 后 economy p.Freight 可扣料）；rental.cargoSlots=1（core/data/vehicles.ts:314-319）且 trunk.ts:228-229 满位拒装，故按产品货位一次只装 1 件：0445 前装 1 件，0445 投料消耗后 0446 前再装 1 件；
 *   - 生产全程真实 UI：建筑面板「修改方案」页点工作台 tile → 主按钮「打开 光刻机」→ workbench 面板 input:reagents_1 → 主按钮「生产」；job:<lane> → 主按钮「领取」；
 *   - 批次完成时间用 admin world.clock.advance 推进 realm 时钟偏移（仅时间 setup，不替代结算；记录 summary.clock；不可用按 state skip），随后轮询 runtime bench.jobs remaining→0/UI「已完成」；硬断言只读权威：runtime bench.jobs（input/output/remaining/total）、propertyView estate.storage[chemlabSlot].freight、车辆货物栏、cash/inv、面板 DOM 状态；
 *   - 旧 CSV 术语差异记 summary.legacyCsvDiff info（反应器→光刻机、试剂→硅片盒、浓缩液→显影片、隐藏的批次秒数按源码 batch.sec=750）；
 *   - 每步前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；红名流程严格 beginGodGuard + finally 恢复身份后 restoreGodGuard。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(motel) → 物品基线 → GM bld_chemlab+bench_reactor_1 签收 → enterOwnSettlement → ensureProductionSetup([bench_reactor_1]) → cleanupSetupItems（清理多余）
 *   RN-1127-0443 背包无建筑件时查看建造选项
 *      动作：确认背包无 bld_* → openBuildPanelByB（真实 KeyB）→ 截 00-no-building-items-panel.png → 读 plot-scheme-view → 关闭
 *      断言：A1-A7 面板/view 打开、四槽位、建筑件统计 0、无可用主按钮、空提示非空、背包建筑件=0；行 executed
 *   （0445/0446 前置：beginGodGuard → ensureCriminalForCargo → ensureOwnedVehicle → realm 时钟可读 → GM supply reagents_1×2 → 1 次搬出+装车 → 打开光刻机 bench 面板；0446 前再搬 1 件并重开 bench）
 *   RN-1127-0445 完成反应器批次后取出
 *      动作：记基线（车辆 cargo reagents_1=1、货仓 soft_crystal_* 总数）→ 选 input:reagents_1→「生产」→ 截 01-reactor-batch-started.png → 推进时钟 ≥800s → 等 remaining→0/UI 已完成 → 截 02-reactor-batch-done.png → 选 job:<lane>→「领取」→ 截 03-reactor-collected.png
 *      断言：A8-A14 投料 job 生成/车辆试剂 1→0/推进后完成；A15-A18 领取后 job 清空、货仓显影片总数净增 1、无问题
 *   RN-1127-0446 反应器装入试剂并观察批次
 *      动作：搬出第二件试剂装车 → 重开光刻机 bench 面板 → 选 input:reagents_1→「生产」→ 截 04-reactor-second-batch.png → 推进时钟 60s → 轮询 remaining 减少且仍进行中 → 截 05-reactor-progress.png
 *      断言：A19-A22 job 生成/车辆试剂 1→0/remaining 按服务器时钟推进/无提前产物/无问题；行 executed
 *   Z 收尾（finally）：自愈清空残留 job（推进时钟+领取）→ 关面板 → 恢复身份到基线 → restoreGodGuard → GM 清理 setup 多余物品 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败，无法站到自有地块（场景/站位）
 *   - input：ensureInput 失败；按 B 未打开 build 面板；工作台面板/tile/主按钮/搬出/装车/菜单未命中（input：菜单/按钮/option）
 *   - state：无法准备芯片车间或光刻机（物品未落袋/无空附属槽/安装未投影）、背包仍有 bld_* 建筑件、无法获得自有车辆、红名切换失败、GM 营地物资未入库、realm 时钟不可用/推进未反映、缺第二件试剂（state：一次性前置/租地）
 *   - inventory：GM setup 物品按基线清理；camp1 试剂 2 件被消耗 2 件（产出显影片留货仓记残余）
 *
 * 资源预算：GM 物品 bld_chemlab×1 + bench_reactor_1×1（多余按基线回收）；GM camp1 reagents_1×2（消耗）；自有租车（产品路径，留记录）；持久芯片车间/光刻机不回滚；不改产品、不提交/push、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-no-building-items-panel.png、01-reactor-batch-started.png、02-reactor-batch-done.png、
 *   03-reactor-collected.png、04-reactor-second-batch.png、05-reactor-progress.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A24，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 2–4 分钟（setup/租车/搬运 ~60-90s + 两次时钟推进与投影刷新 ~30s + 截图；test.setTimeout 540s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import {
  ensureOwnPlotAndHome, giveItemsAndClaim, enterOwnSettlement, readInvCounts,
  readPlotSchemePanel, closeBuildPanel, readUiSnapshot,
} from "../flows/g3-dev-g3-01.mjs";
import { openBuildPanelByB } from "../flows/g3-dev-g3-04.mjs";
import {
  BENCH, SETUP_ITEM_IDS, ensureProductionSetup, ensureOwnedVehicle, ensureCriminalForCargo,
  restoreIdentityBaseline, supplyCargoToExchange, carryOneCargoToVehicle, openBenchPanel,
  produceOnBench, collectBenchJob, waitBenchJobs, clearBenchJobs, readBenchRuntime,
  readEstateStorage, readAccountAssets, advanceRealmClock, resolveRealmId, readRealmClock,
  cleanupSetupItems, closeAllG3Panels, closeBenchPanel,
} from "../flows/g3-dev-g3-05.mjs";

const CASE_ID = "ROW-275";
const CASE_IDS = ["RN-1127-0443", "RN-1127-0445", "RN-1127-0446"];
const EXPECTED_SHOTS = [
  "00-no-building-items-panel.png", "01-reactor-batch-started.png", "02-reactor-batch-done.png",
  "03-reactor-collected.png", "04-reactor-second-batch.png", "05-reactor-progress.png", "99-restored.png",
];
const REAGENT = "reagents_1";
const sumPrefix = (obj, re) => Object.entries(obj ?? {}).reduce((n, [k, v]) => (re.test(k) ? n + (Number(v) || 0) : n), 0);

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-05", rows: {}, gm: [], clock: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 反应器/试剂/浓缩液 → 当前产品 光刻机(bench_reactor_1)/硅片盒(reagents_1 硅片盒·reagents_2 高纯硅片盒)/显影片(soft_crystal_1..3 成熟·进阶·顶级)（shared/dictionaries/items-weapons.json）。",
    batchSeconds: "旧 CSV 未规定反应器批次秒数；当前源码 bench_reactor_1.batch.sec=750（realm-economy-rules.json 加速 + 据点 labSpeed）。",
    promptNoPreset: "RN-1127-0443 不预设提示文案，按当前源码空提示原文记录（plotScheme.ts emptyNotice）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0443/0445/0446｜背包无建筑件时查看建造选项 / 完成反应器批次后取出 / 反应器装入试剂并观察批次",
      module: "基地经营与黑市劫案",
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
const skipRow = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  addStep(testInfo, id, "skipped", `data-precondition(${kind})：${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-275｜无建筑件建造入口与光刻机批次", () => {
  test("RN-1127-0443/0445/0446｜背包无建筑件时查看建造选项 / 完成反应器批次后取出 / 反应器装入试剂并观察批次", async ({ game }, testInfo) => {
    test.setTimeout(540_000);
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
      const wants = [{ id: "bld_chemlab", count: 1 }, { id: BENCH.reactor.item, count: 1 }];
      const give = await giveItemsAndClaim(page, wants, { locId: "motel", summary, timeoutMs: 90_000 });
      const invGiven = await readInvCounts(page);
      addStep(testInfo, "S0 准备芯片车间与光刻机件", give.ok ? "passed" : "failed",
        `GM 补件成功=${give.ok ? "是" : "否"} 签收方式=${give.phase ?? "无"} 背包 bld_chemlab=${invGiven.bld_chemlab ?? 0} ${BENCH.reactor.item}=${invGiven[BENCH.reactor.item] ?? 0}`);
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      setup = await ensureProductionSetup(page, { benches: [BENCH.reactor.item], summary, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 确保芯片车间与光刻机", setup.ok ? "passed" : "failed",
        `芯片车间=${setup.chemlabUid ?? "无"} 账本槽=${setup.chemlabSlot ?? "无"} 安装=${(setup.installed ?? []).map((x) => `${x.item}(${x.via})`).join("、") || "无"} 原因=${setup.reason ?? "无"}`);
      if (!setup.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `芯片车间/光刻机无法准备：${setup.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 芯片车间/光刻机无法准备（${setup.reason ?? "unknown"}）`);
      }
      const earlyClean = await cleanupSetupItems(page, baselineCounts, { summary, testInfo });
      summary.observed.earlyCleanup = earlyClean;
      const clk0 = await resolveRealmId(page);
      realmId = clk0.realmId;
      const clkReady = realmId ? await readRealmClock(realmId) : { ok: false, reason: "no-realm-id" };
      summary.observed.clockProbe = { realmId, ok: clkReady.ok, adjustable: clkReady.adjustable ?? null, effectiveNowMs: clkReady.effectiveNowMs ?? null, error: clkReady.error ?? clkReady.reason ?? null };

      // ── RN-1127-0443 背包无建筑件时查看建造选项 ──
      await test.step("RN-1127-0443 背包无建筑件时查看建造选项", async () => {
        const bldBag = await page.evaluate(() => {
          const g = window.__game?.link?.g ?? window.__game;
          const slots = g?.p?.inv?.slots ?? [];
          return slots.filter((s) => s && /^bld_/.test(String(s.id))).map((s) => ({ id: String(s.id), n: Number(s.n ?? 1) }));
        }).catch(() => []);
        if (bldBag.length) {
          skipRow(testInfo, "RN-1127-0443", "state", `背包仍有建筑件（前置未满足）：${bldBag.map((x) => `${x.id}×${x.n}`).join("、")}`);
          return;
        }
        await closeAllG3Panels(page, { testInfo });
        const opened = await openBuildPanelByB(page, { testInfo, reason: "ROW-275:0443" });
        if (!opened.ok) {
          skipRow(testInfo, "RN-1127-0443", "input", `按 B 打开土地规划/建造面板失败：${opened.reason ?? "unknown"}`);
          return;
        }
        const panel = await readPlotSchemePanel(page);
        await shot("00-no-building-items-panel.png", "背包无建筑件时按 B 打开土地规划面板（空候选/空提示/无安装主按钮）");
        const ui = await readUiSnapshot(page);
        const tiles = panel.tiles ?? [];
        const stats = panel.stats ?? [];
        const partsStat = stats.find((s) => s.id === "parts") ?? stats.find((s) => /建筑件/.test(`${s.label ?? ""}${s.value ?? ""}`)) ?? null;
        const emptyNoticeText = String(panel.emptyText || "").trim();
        const bodyText = String(panel.text || "");
        const emptyNoticePresent = Boolean(emptyNoticeText) || /没有可以装进空槽|背包中没有建筑件|没有可以装进/.test(bodyText);
        const primary = panel.primary ?? { present: false, visible: false, text: "", disabled: null };
        const primaryUsable = Boolean(primary.present && primary.visible && primary.disabled === false);
        const installActions = (panel.inspectorActions ?? []).filter((a) => /安装|预览|instal|preview/i.test(`${a.actionId}${a.label}`));
        const candidateSegments = panel.segments ?? [];
        summary.observed.p0443 = {
          attempted: true, bldBagCount: bldBag.length, panelOpen: Boolean(panel.open), viewVisible: Boolean(panel.viewVisible),
          title: panel.title ?? "", tileKeys: tiles.map((t) => t.tile), tileStates: tiles.map((t) => `${t.tile}:${t.state}${t.badge ? `(${t.badge})` : ""}`),
          stats: stats.map((s) => ({ id: s.id, label: s.label, value: s.value })),
          partsValue: partsStat ? String(partsStat.value) : null,
          primary: { present: Boolean(primary.present), visible: Boolean(primary.visible), text: primary.text ?? "", disabled: primary.disabled },
          primaryUsable, emptyNoticeText, emptyNoticePresent,
          inspectorActionIds: (panel.inspectorActions ?? []).map((a) => a.actionId),
          installActions, candidateSegments: candidateSegments.map((s) => s.id),
          toasts: [...(ui.toasts ?? []), ...(ui.alerts ?? [])].slice(0, 6),
          bodySnippet: bodyText.slice(0, 220),
        };
        await closeBuildPanel(page, { timeoutMs: 2_500 }).catch(() => undefined);
        const o = summary.observed.p0443;
        const rowOk = o.panelOpen && o.viewVisible && o.bldBagCount === 0 && o.partsValue === "0" && !o.primaryUsable && o.installActions.length === 0 && o.emptyNoticePresent;
        summary.rows["RN-1127-0443"] = { status: "executed", expected: "无建筑件时建造入口可打开并记录列表/空提示/不可安装状态", actual: o };
        addStep(testInfo, "RN-1127-0443 无建筑件建造入口", rowOk ? "passed" : "failed",
          `背包建筑件=${o.bldBagCount} 面板=${o.panelOpen ? "已打开" : "未打开"} 视图=${o.viewVisible ? "可见" : "不可见"} 槽位=${o.tileKeys.join("/") || "无"} 建筑件统计=${o.partsValue ?? "无"} 主按钮可用=${o.primaryUsable ? "是" : "否"} 空提示=${o.emptyNoticePresent ? "有" : "无"}（${o.emptyNoticeText || o.bodySnippet.slice(0, 40) || "无"}）`);
      });

      // ── 0445/0446 前置：红名 + 自有车辆 + GM 货物 + 搬运装车 + 打开光刻机面板 ──
      let prepReason = null;
      await test.step("S1 生产前置（红名守卫/自有车辆/试剂搬运装车/打开光刻机）", async () => {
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
        const sup = await supplyCargoToExchange(page, settlementId, REAGENT, 2, { summary, testInfo, why: CASE_ID });
        summary.observed.supply = { ok: sup.ok, given: sup.given ?? 0, depot: sup.depot ?? null, depotId: sup.depotId ?? null, reason: sup.reason ?? null };
        if (!sup.ok) { prepReason = { kind: "state", reason: `GM 试剂未入库：${sup.reason ?? "unknown"}` }; return; }
        // rental.cargoSlots=1（core/data/vehicles.ts:314-319），trunk.ts:228-229 满位拒装：0445 前只装 1 件，0446 前再装 1 件。
        const c = await carryOneCargoToVehicle(page, { settlementId, cargoId: REAGENT, vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: "ROW-275:0445:carry" });
        const carried = [{ ok: c.ok, stage: c.stage ?? "done", reason: c.reason ?? null, via: c.load?.via ?? null }];
        summary.observed.carried = carried;
        if (!c.ok) { prepReason = { kind: c.stage === "trunk-load" ? "input" : "state", reason: `试剂搬出/装车失败（阶段=${c.stage}）：${c.reason ?? "unknown"}` }; return; }
        if (prepReason) return;
        const assets = await readAccountAssets(page);
        const vNow = (assets.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
        const cargoNow = (vNow?.cargo ?? []).filter((id) => id === REAGENT).length;
        summary.observed.vehicleAfterLoad = { cargo: vNow?.cargo ?? [], reagents: cargoNow, vehicleUid: assets.vehicleUid, cash: assets.cash };
        if (cargoNow < 1) { prepReason = { kind: "input", reason: `车辆货物栏试剂不足 1 件（实际 ${cargoNow}）` }; return; }
        const opened = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, testInfo, reason: "ROW-275:bench-open" });
        if (!opened.ok) {
          const kind = ["stand", "building-panel", "tile", "tile-click", "tile-not-picked", "building-primary", "building-primary-click", "bench-panel"].includes(opened.stage) ? "input" : "state";
          prepReason = { kind, reason: `打开光刻机工作台面板失败（阶段=${opened.stage}）：${opened.reason ?? "unknown"}` };
          return;
        }
        summary.observed.benchOpen = { tileKey: opened.tileKey, benchUid: opened.benchUid, title: opened.panel?.title ?? "", inputTiles: (opened.panel?.tiles ?? []).map((t) => t.tile) };
        addStep(testInfo, "S1 生产前置就绪", "passed", `红名=${crim.ok ? "是" : "否"} 自有车辆=${vehRef}（${veh.source}） 试剂入库=${sup.given} 装车=${carried.map((c) => (c.ok ? "成功" : `失败(${c.stage})`)).join("/")} 工作台面板=${opened.panel?.title ?? "无"}`);
      });
      if (prepReason) {
        skipRow(testInfo, "RN-1127-0445", prepReason.kind, prepReason.reason);
        skipRow(testInfo, "RN-1127-0446", prepReason.kind, prepReason.reason);
      }

      // ── RN-1127-0445 完成反应器（光刻机）批次后取出 ──
      if (!prepReason) {
        const vehRef = vehicle.id ?? vehicle.uid;
        await test.step("RN-1127-0445 完成反应器批次后取出", async () => {
          const problems = [];
          const stBefore = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softBefore = sumPrefix(stBefore.freight, /^soft_crystal_/);
          const assetsBefore = await readAccountAssets(page);
          const v0 = (assetsBefore.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
          const reagentBefore = (v0?.cargo ?? []).filter((id) => id === REAGENT).length;
          const st = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, inputId: REAGENT, testInfo, reason: "ROW-275:0445:produce" });
          const job = (st.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const initialRemainingSec = job ? Number((job.remainingH * 3600).toFixed(1)) : 0;
          const totalSec = job ? Number((job.totalH * 3600).toFixed(1)) : 0;
          await shot("01-reactor-batch-started.png", "光刻机投入硅片盒后批次生成（工作进行中）");
          if (!st.ok) problems.push(`start:${st.stage}:${st.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing-after-produce");
          else {
            if (job.input !== REAGENT) problems.push(`job-input:${job.input}`);
            if (!/^soft_crystal_[123]$/.test(String(job.output ?? ""))) problems.push(`job-output:${job.output}`);
            if (!(initialRemainingSec > 0)) problems.push(`job-remaining:${initialRemainingSec}`);
          }
          const reagentAfterStart = st.after?.vehCargo ?? null;
          const reagentDelta = reagentBefore - Number(reagentAfterStart ?? reagentBefore);
          if (reagentDelta !== 1) problems.push(`reagent-delta:${reagentBefore}->${reagentAfterStart}`);
          let adv = null;
          let done = { ok: false, jobs: [] };
          let col = null;
          if (job) {
            adv = await advanceRealmClock(page, 800_000, { summary, why: "ROW-275:0445", realmId });
            if (!adv.ok) { problems.push(`advance:${adv.reason ?? "failed"}`); }
            else {
              done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-275:0445:done" });
              if (!done.ok) problems.push("job-not-completed-after-clock");
              await shot("02-reactor-batch-done.png", "服务器时钟推进后光刻机批次完成（已完成/可领取）");
              col = await collectBenchJob(page, {
                plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, lane,
                prevJobs: done.jobs, testInfo, reason: "ROW-275:0445:collect",
                freightPredicate: (fr) => sumPrefix(fr, /^soft_crystal_/) >= softBefore + 1,
              });
              await shot("03-reactor-collected.png", "光刻机批次领取后（货仓显影片增加、job 清空）");
              if (!col.ok) problems.push(`collect:${col.stage}:${col.reason ?? "unknown"}`);
            }
          }
          const stAfter = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softAfter = sumPrefix(stAfter.freight, /^soft_crystal_/);
          const softDelta = softAfter - softBefore;
          if (softDelta !== 1) problems.push(`soft-delta:${softBefore}->${softAfter}`);
          const rtAfter = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item });
          const jobsAfter = rtAfter?.bench?.jobs ?? [];
          if (jobsAfter.length !== 0) problems.push(`jobs-left:${jobsAfter.length}`);
          summary.observed.p0445 = {
            attempted: true,
            baseline: { softTotal: softBefore, reagentInVehicle: reagentBefore, freight: stBefore.freight },
            start: { ok: st.ok, stage: st.stage ?? null, reason: st.reason ?? null, primaryText: st.primaryText ?? "", reagentBefore, reagentAfter: reagentAfterStart, reagentDelta },
            job: job ? { lane, seq: job.seq ?? null, kind: job.kind ?? null, input: job.input ?? null, output: job.output ?? null, initialRemainingSec, totalSec } : null,
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, reason: adv.reason ?? null } : null,
            done: { ok: done.ok, jobs: done.jobs ?? [] },
            collect: col ? { ok: col.ok, stage: col.stage ?? null, reason: col.reason ?? null, primaryText: col.primaryText ?? "", freightAfter: col.freightAfter ?? null } : null,
            after: { softTotal: softAfter, softDelta, jobs: jobsAfter.map((j) => ({ lane: j.ledgerLane, input: j.input, output: j.output, remainingH: j.remainingH })) },
            problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0445"] = { status: "executed", expected: "光刻机批次完成领取：仅消耗 1 试剂、货仓显影片净增 1 且 job 清空", actual: summary.observed.p0445 };
          addStep(testInfo, "RN-1127-0445 批次完成并取出", rowOk ? "passed" : "failed",
            `投料=${st.ok ? "成功" : `失败(${st.stage})`} job=${job ? `${job.input}→${job.output} 初始剩余=${initialRemainingSec}s 总时长=${totalSec}s` : "无"} 试剂变化=${reagentDelta === 1 ? "1→0" : `${reagentBefore}->${reagentAfterStart}`} 时钟推进=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 完成=${done.ok ? "是" : "否"} 领取=${col?.ok ? "成功" : `失败(${col?.stage ?? "未执行"})`} 显影片=${softBefore}→${softAfter} 残留job=${jobsAfter.length} 问题=${problems.length}`);
        });

        // ── RN-1127-0446 反应器装入试剂并观察批次 ──
        await test.step("RN-1127-0446 反应器装入试剂并观察批次", async () => {
          const problems = [];
          await closeBenchPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
          const c = await carryOneCargoToVehicle(page, { settlementId, cargoId: REAGENT, vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: "ROW-275:0446:carry" });
          (summary.observed.carried ??= []).push({ ok: c.ok, stage: c.stage ?? "done", reason: c.reason ?? null, via: c.load?.via ?? null });
          addStep(testInfo, "0446 前搬出第二件试剂并装车", c.ok ? "passed" : "failed",
            `搬出装车=${c.ok ? "成功" : `失败(${c.stage})`} 方式=${c.load?.via ?? "无"} 原因=${c.reason ?? "无"}`);
          if (!c.ok) problems.push(`carry:${c.stage}:${c.reason ?? "unknown"}`);
          const reopened = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, testInfo, reason: "ROW-275:0446:reopen" });
          if (!reopened.ok) problems.push(`reopen:${reopened.stage}:${reopened.reason ?? "unknown"}`);
          const assets0 = await readAccountAssets(page);
          const v0 = (assets0.sceneVehicles ?? []).find((v) => v.id === vehRef || v.uid === vehicle.uid) ?? null;
          const reagentBefore = (v0?.cargo ?? []).filter((id) => id === REAGENT).length;
          if (reagentBefore < 1) problems.push(`vehicle-reagent-missing:${reagentBefore}`);
          const stBefore = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softBefore = sumPrefix(stBefore.freight, /^soft_crystal_/);
          const st = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, inputId: REAGENT, testInfo, reason: "ROW-275:0446:produce" });
          const job = (st.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const initialRemainingH = job ? Number(job.remainingH) : 0;
          const initialRemainingSec = Number((initialRemainingH * 3600).toFixed(1));
          await shot("04-reactor-second-batch.png", "光刻机第二次投入硅片盒后批次生成（观察批次进度）");
          if (!st.ok) problems.push(`start:${st.stage}:${st.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing");
          const reagentAfter = st.after?.vehCargo ?? null;
          if (reagentBefore - Number(reagentAfter ?? reagentBefore) !== 1) problems.push(`reagent-delta:${reagentBefore}->${reagentAfter}`);
          let adv = null;
          let progressOk = false;
          let deltaSec = null;
          let afterJob = null;
          if (job) {
            adv = await advanceRealmClock(page, 60_000, { summary, why: "ROW-275:0446", realmId });
            if (!adv.ok) { problems.push(`advance:${adv.reason ?? "failed"}`); }
            else {
              const expectedSec = Number(((adv.deltaMs ?? 60_000) / 1000).toFixed(1));
              const moved = await waitBenchJobs(page, {
                buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item,
                predicate: (js) => {
                  const j = js.find((x) => x.ledgerLane === lane);
                  return Boolean(j && j.remainingH < initialRemainingH - 0.005);
                },
                timeoutMs: 18_000, pollMs: 300, label: "ROW-275:0446:progress",
              });
              afterJob = (moved.jobs ?? []).find((j) => j.ledgerLane === lane) ?? null;
              if (!moved.ok || !afterJob) problems.push("progress-not-observed");
              else {
                const afterSec = Number((afterJob.remainingH * 3600).toFixed(1));
                deltaSec = Number((initialRemainingSec - afterSec).toFixed(1));
                progressOk = deltaSec >= expectedSec - 10 && deltaSec <= expectedSec + 90 && afterJob.remainingH > 0;
                if (!progressOk) problems.push(`progress-delta:${deltaSec}s(expected≈${expectedSec}s,afterRemaining=${afterSec}s)`);
              }
              await shot("05-reactor-progress.png", "服务器时钟推进 60s 后批次进度推进且仍在进行中");
            }
          }
          const stAfter = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softAfter = sumPrefix(stAfter.freight, /^soft_crystal_/);
          const prematureDelta = softAfter - softBefore;
          if (prematureDelta !== 0) problems.push(`premature-output:${softBefore}->${softAfter}`);
          summary.observed.p0446 = {
            attempted: true,
            baseline: { softTotal: softBefore, reagentInVehicle: reagentBefore },
            start: { ok: st.ok, stage: st.stage ?? null, reason: st.reason ?? null, primaryText: st.primaryText ?? "", reagentBefore, reagentAfter, reagentDelta: reagentBefore - Number(reagentAfter ?? reagentBefore) },
            job: job ? { lane, seq: job.seq ?? null, input: job.input ?? null, output: job.output ?? null, initialRemainingSec, totalSec: Number((job.totalH * 3600).toFixed(1)) } : null,
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, reason: adv.reason ?? null } : null,
            progress: { ok: progressOk, deltaSec, initialRemainingSec, remainingAfterSec: afterJob ? Number((afterJob.remainingH * 3600).toFixed(1)) : null, stillInProgress: afterJob ? afterJob.remainingH > 0 : false },
            prematureDelta,
            problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0446"] = { status: "executed", expected: "第二次投料批次生成并按服务器时间推进（仍进行中、无提前产物）", actual: summary.observed.p0446 };
          addStep(testInfo, "RN-1127-0446 投料并观察批次推进", rowOk ? "passed" : "failed",
            `投料=${st.ok ? "成功" : `失败(${st.stage})`} job=${job ? `${job.input}→${job.output} 初始剩余=${initialRemainingSec}s` : "无"} 试剂=${reagentBefore}→${reagentAfter} 时钟推进=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 进度减少=${deltaSec ?? "无"}s 仍进行中=${afterJob ? (afterJob.remainingH > 0 ? "是" : "否") : "否"} 提前产物=${prematureDelta} 问题=${problems.length}`);
        });
      }
    } finally {
      try {
        if (setup?.ok) {
          const cleared = await clearBenchJobs(page, { plot: plotForCleanup, ledgerSlot: setup.chemlabSlot ?? null, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, summary, testInfo, why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.cleanup = { ...(summary.cleanup ?? {}), jobsCleared: cleared };
        }
        await closeBenchPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo });
        if (baselineIdentity !== null || guard) {
          const rest = await restoreIdentityBaseline(page, baselineIdentity, { summary, why: CASE_ID }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.observed.identityRestore = rest;
        }
        if (guard) {
          const gr = await restoreGodGuard(page, guard);
          summary.observed.godGuardRestore = { ok: gr?.ok, before: gr?.before, target: gr?.target, after: gr?.after, action: gr?.action, reason: gr?.reason ?? null };
        }
        const itemCleanup = await cleanupSetupItems(page, baselineCounts, { summary, testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        summary.cleanup = {
          ...(summary.cleanup ?? {}),
          itemCleanup,
          vehicle: vehicle ? { id: vehicle.id, uid: vehicle.uid } : null,
          persistent: "持久芯片车间/光刻机不回滚；GM camp1 试剂 2 件已消耗；货仓显影片由 clearBenchJobs 领取后留存，按 summary.observed 记录",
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
    const p0443 = obs.p0443 ?? {};
    const p0445 = obs.p0445 ?? {};
    const p0446 = obs.p0446 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0443.panelOpen ?? false, "0443 按 B 应打开 build 土地规划/建造面板").toBe(true); // A1
    expect(p0443.viewVisible ?? false, "0443 plot-scheme-view 应可见").toBe(true); // A2
    expect((p0443.tileKeys ?? []).slice().sort(), "0443 土地规划面板槽位应覆盖 main/wall/left/right").toEqual(["plot:left", "plot:main", "plot:right", "plot:wall"]); // A3
    expect(p0443.partsValue ?? null, "0443 背包无建筑件时面板建筑件统计应为 0").toBe("0"); // A4
    expect(p0443.primaryUsable ?? true, "0443 无可装建筑件时不应存在可用安装主按钮").toBe(false); // A5
    expect(p0443.emptyNoticePresent ?? false, "0443 应显示空提示（无候选可装，文案按当前源码记录）").toBe(true); // A6
    expect(p0443.bldBagCount ?? -1, "0443 前置：背包建筑件数应为 0").toBe(0); // A7
    expect(p0445.start?.ok ?? false, `0445 光刻机投料应成功（阶段=${p0445.start?.stage ?? "无"}；原因=${p0445.start?.reason ?? "无"}）`).toBe(true); // A8
    expect(p0445.job?.input ?? null, "0445 批次输入应为硅片盒 reagents_1").toBe(REAGENT); // A9
    expect(/^soft_crystal_[123]$/.test(String(p0445.job?.output ?? "")), `0445 批次输出应为显影片 soft_crystal_*（实际=${p0445.job?.output ?? "无"}）`).toBe(true); // A10
    expect(p0445.job?.initialRemainingSec ?? 0, "0445 投料后批次初始剩余时间应 >0（服务器时间推进前未完成）").toBeGreaterThan(0); // A11
    expect(p0445.start?.reagentDelta ?? 0, "0445 投料后车辆货物栏硅片盒应消耗 1 件").toBe(1); // A12
    expect(p0445.advance?.ok ?? false, `0445 服务器时钟推进应成功（原因=${p0445.advance?.reason ?? "无"}）`).toBe(true); // A13
    expect(p0445.done?.ok ?? false, "0445 时钟推进后光刻机批次应完成（remaining→0）").toBe(true); // A14
    expect(p0445.collect?.ok ?? false, `0445 领取批次应成功（阶段=${p0445.collect?.stage ?? "无"}；原因=${p0445.collect?.reason ?? "无"}）`).toBe(true); // A15
    expect(p0445.after?.softDelta ?? 0, "0445 领取后建筑货仓显影片总数应净增 1（仅产出一次）").toBe(1); // A16
    expect((p0445.after?.jobs ?? ["x"]).length, "0445 领取后光刻机台面应无残留 job").toBe(0); // A17
    expect(p0445.problems ?? ["missing"], "0445 全流程应无问题（投料/批次/时钟/领取/守恒）").toEqual([]); // A18
    expect(p0446.start?.ok ?? false, `0446 第二次投料应成功（阶段=${p0446.start?.stage ?? "无"}；原因=${p0446.start?.reason ?? "无"}）`).toBe(true); // A19
    expect(p0446.start?.reagentDelta ?? 0, "0446 第二次投料应再消耗 1 件硅片盒").toBe(1); // A20
    expect(p0446.progress?.ok ?? false, `0446 推进 60s 后 remaining 应按服务器时钟减少且仍进行中（减少=${p0446.progress?.deltaSec ?? "无"}s，初始=${p0446.progress?.initialRemainingSec ?? "无"}s，之后=${p0446.progress?.remainingAfterSec ?? "无"}s）`).toBe(true); // A21
    expect(p0446.problems ?? ["missing"], "0446 第二批观察应无问题（投料/进度推进/无提前产物）").toEqual([]); // A22
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A23
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A24
  });
});
