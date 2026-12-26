/**
 * ROW-276 RN-1127-0447~0449｜冷冻柜生产与取出 / 实验台生产后将粉末袋放入货仓 / 重复完整生产链完成第二轮
 * 一句话目的：在联机自有据点芯片车间内，用同一套产品工作台面板与服务器时钟口径验证：① 刻蚀机（旧「冷冻柜」）投入 1 件成熟显影片（soft_crystal_1）→ 服务器时间推进约 5 分钟（labFreezeSec=300s，旧 CSV 约 6 分钟记 info）完成 → 「领取」→ 货仓成熟刻蚀片（hard_crystal_1，旧「硬晶体」）仅 +1、原材只扣 1；② 薄膜沉积机（旧「实验台」）投入 1 件成熟刻蚀片 → 封装完成 → 「领取」→ 成品成熟新制芯片（drugs_bag_1，旧「粉末袋」）进入建筑货仓（旧「研磨约 10 秒/分装 X/领取粉末袋」步骤按当前源码合并记 legacyCsvDiff）；③ 第二轮完整生产链（光刻机试剂→显影片→刻蚀机刻蚀片→薄膜沉积机成品）：各环节批次开始、按服务器时间推进完成并领取，中间产物净 0、原料各扣 1、最终成品总数净增 1。WI DEV-G3-06 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM maxGear(equip) 装备超大运动包扩容（5 件 2×2 物品需 20 格 > 默认 16 格，产品 backend/remote/gm.ts:199-214、server/gamesvr/room.ts:5961-5977、core/inventory.ts:533-535）→ GM 补齐 bld_chemlab + bench_reactor_1 + bench_freezer_1 + bench_labtable + lab_scale 各 1 并签收（仅 setup，记录基线，结束时清理多余）→ enterOwnSettlement → ensureProductionSetup（产品建造/安装，装齐 4 件）→ 清理未用物品 → 清理残留 job（自愈）；
 *   - 投料载体：停车终端产品路径租/召唤自有车辆 → beginGodGuard + gmIdentity(criminal) → GM 营地物资 camp1:only:<cargo> 到本据点走私船坞 → 销售面板 stock:<id>「搬出」→ 车尾菜单装载入车（车辆在 g.p.vehicles 且为 vehicleUid → economy p.Freight 可扣料）；同建筑内后续环节由建筑货仓（estate.storage[chemlabSlot].freight）直接扣料；
 *   - 全程真实 UI：建筑面板修改方案页工作台 tile→主按钮「打开 <机台>」→ workbench 面板 input:<id>→「生产」；时钟推进后 job:<lane>→「领取」；批次时间用 admin world.clock.advance 推进 realm 时钟偏移（仅时间 setup，不替代结算；记录 summary.clock；不可用按 state skip）；
 *   - 硬断言只读权威：runtime bench.jobs（input/output/remaining/total/ledgerLane）、propertyView estate.storage[chemlabSlot].freight/items、车辆货物栏、面板 DOM 状态；全部净增量与基线对比（容忍历史残留）；
 *   - 关键风险（预计失败点）：本地 redname-server checkout 的 labtable 仍为旧两段（hard_crystal→powder_* 10s + powder_*→drugs_bag 需 lab_scale 且客户端无入口），与客户端 cargoBenches/产品测试「直接封装 180s 产出 drugs_bag」冲突；本 spec 按当前客户端/产品测试口径硬断言 drugs_bag_1 进入建筑货仓，若平台服务端不接受则保留失败证据（不改为放宽断言、不伪造）；
 *   - 旧名/步骤差异记 summary.legacyCsvDiff info；每步前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；红名流程 finally 先恢复身份再 restoreGodGuard。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/物品基线/GM 签收 → enterOwnSettlement → ensureProductionSetup([reactor, freezer, labtable, scale]) → 清理 setup 物品 → 时钟探测 → 红名/god-guard → 自有车辆 → GM 货物（soft_crystal_1×1、hard_crystal_1×1、reagents_1×1 → 走私船坞）→ 清理残留 job
 *   RN-1127-0447 冷冻柜（刻蚀机）生产与取出
 *      动作：搬出软片装车 → 打开刻蚀机面板截 00-freezer-panel.png → input:soft_crystal_1「生产」截 01-freezer-batch-started.png → 推进时钟 380s → 等完成截 02-freezer-batch-done.png → 领取截 03-freezer-collected.png
 *      断言：A1-A6 job=input soft_crystal_1/output hard_crystal_1/初始 remaining>0、车辆软片 1→0；推进后完成；领取后 job 消失、货仓 hard_crystal_1 净增 1、无问题
 *   RN-1127-0448 实验台（薄膜沉积机）封装成品入货仓
 *      动作：搬出刻蚀片装车 → 打开薄膜沉积机面板截 04-labtable-panel.png → input:hard_crystal_1「生产」截 05-labtable-batch-started.png → 推进时钟 240s → 等完成截 06-labtable-batch-done.png → 领取截 07-labtable-collected.png
 *      断言：A7-A12 job input=hard_crystal_1、output=drugs_bag_1（按客户端口径）、车辆硬片 1→0；完成后领取、货仓 drugs_bag_1 净增 1、行 executed
 *   RN-1127-0449 第二轮完整生产链
 *      动作：搬出硅片盒装车 → 记货仓基线（soft/hard/drugs_bag 总数）→ 光刻机 input:reagents_1「生产」截 08-round2-reactor-start.png → 推进 800s 完成领取得 soft_crystal_g → 刻蚀机 input:soft_crystal_g 生产→推进 380s→完成领取得 hard_crystal_g → 薄膜沉积机 input:hard_crystal_g 生产截 09-round2-labtable-start.png → 推进 240s 完成截 10-round2-labtable-done.png → 领取截 11-round2-collected.png
 *      断言：A13-A18 三环节各成功且仅扣 1；最终 drugs_bag_* 总数净增 1、soft/hard 中间产物净 0、三台 job 清空、无问题
 *   Z 收尾（finally）：自愈清空三台残留 job → 关面板 → 恢复身份到基线 → restoreGodGuard → GM 清理 setup 多余物品 → 记录货仓/交换库存余量 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败（场景）
 *   - input：ensureInput 失败；工作台面板/tile/主按钮/搬出/装车/菜单未命中（input：菜单/按钮/option）
 *   - state：芯片车间/刻蚀机/薄膜沉积机/升级件无法准备、无法获得自有车辆、红名切换失败、GM 货物未入库、realm 时钟不可用/推进未反映、缺首料（state：一次性前置/租地）
 *   - inventory：GM setup 物品按基线清理；camp1 首料 3 件消耗 3 件（产物留货仓记残余）
 *
 * 资源预算：GM 5 类 setup 物品（多余按基线回收）；camp1 soft_crystal_1×1 + hard_crystal_1×1 + reagents_1×1（消耗）；租用车辆记录；持久芯片车间/三台设备/激光划片模组不回滚；不改产品、不提交/push、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-freezer-panel.png、01-freezer-batch-started.png、02-freezer-batch-done.png、03-freezer-collected.png、
 *   04-labtable-panel.png、05-labtable-batch-started.png、06-labtable-batch-done.png、07-labtable-collected.png、
 *   08-round2-reactor-start.png、09-round2-labtable-start.png、10-round2-labtable-done.png、11-round2-collected.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A20，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–6 分钟（setup/租车/搬运 ~70-100s + 三次时钟推进与投影刷新 ~40s + 面板/截图；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { beginGodGuard, restoreGodGuard } from "../flows/god-guard.mjs";
import { gmGrantSupply, gmRemoveItem } from "../flows/gm.mjs";
import { ensureOwnPlotAndHome, giveItemsAndClaim, enterOwnSettlement, readInvCounts } from "../flows/g3-dev-g3-01.mjs";
import {
  BENCH, SETUP_ITEM_IDS, ensureProductionSetup, ensureOwnedVehicle, ensureCriminalForCargo,
  restoreIdentityBaseline, supplyCargoToExchange, carryOneCargoToVehicle, openBenchPanel,
  produceOnBench, collectBenchJob, waitBenchJobs, clearBenchJobs, readBenchRuntime,
  readEstateStorage, readAccountAssets, advanceRealmClock, resolveRealmId, readRealmClock,
  cleanupSetupItems, closeAllG3Panels, closeBenchPanel, readExchangeStock,
} from "../flows/g3-dev-g3-05.mjs";

const CASE_ID = "ROW-276";
const CASE_IDS = ["RN-1127-0447", "RN-1127-0448", "RN-1127-0449"];
const EXPECTED_SHOTS = [
  "00-freezer-panel.png", "01-freezer-batch-started.png", "02-freezer-batch-done.png", "03-freezer-collected.png",
  "04-labtable-panel.png", "05-labtable-batch-started.png", "06-labtable-batch-done.png", "07-labtable-collected.png",
  "08-round2-reactor-start.png", "09-round2-labtable-start.png", "10-round2-labtable-done.png", "11-round2-collected.png",
  "99-restored.png",
];
const sumPrefix = (obj, re) => Object.entries(obj ?? {}).reduce((n, [k, v]) => (re.test(k) ? n + (Number(v) || 0) : n), 0);
const cargoCount = (assets, vehRef, uid, id) => {
  const v = (assets?.sceneVehicles ?? []).find((x) => x.id === vehRef || x.uid === uid) ?? null;
  return (v?.cargo ?? []).filter((x) => x === id).length;
};

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-06", rows: {}, gm: [], clock: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 冷冻柜/实验台/硬晶体/粉末袋 → 当前 刻蚀机(bench_freezer_1)/薄膜沉积机(bench_labtable)/刻蚀片(hard_crystal_1..3)/新制芯片(drugs_bag_1..3)（shared/dictionaries/items-weapons.json）。",
    freezeSeconds: "旧 CSV 冷冻柜约六个服务器分钟 → 当前源码 labFreezeSec=300s（5 分钟，据点 labSpeed 可再缩短）。",
    labtableSteps: "旧 CSV 实验台「研磨约十秒→取出→分装 X→领取粉末袋」→ 当前客户端/产品测试（base-production.test.ts:111-127）「薄膜沉积机 180s 直接 1:1 封装产出新制芯片 drugs_bag_* 并进入建筑货仓」；本地 redname-server 旧两段 powder_* 作为风险记录。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0447~0449｜冷冻柜生产与取出 / 实验台生产后将粉末袋放入货仓 / 重复完整生产链完成第二轮",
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

test.describe("ROW-276｜刻蚀机、薄膜沉积机与第二轮生产链", () => {
  test("RN-1127-0447~0449｜冷冻柜生产与取出 / 实验台生产后将粉末袋放入货仓 / 重复完整生产链完成第二轮", async ({ game }, testInfo) => {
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
    let chemlabSlotForCleanup = null;
    let vehRef = null;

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
      // 5 件 2×2 建筑/工作台需 20 格 > 默认 16 格；按产品已有 GM 满装发放装备超大运动包扩容
      // （backend/remote/gm.ts:199-214、server/gamesvr/room.ts:5961-5977、core/inventory.ts:533-535）。
      // 满包时 maxGear 会被 room.ts:6136-6143 的 placeSceneGMItems 预览拒绝（20011），
      // 先用 gm.removeItem 回收最少的可再发物品腾出 2×2 位，再发放并在补件时把基线补回。
      const readBagState = () => page.evaluate(() => {
        const g = window.__game?.link?.g ?? window.__game;
        return {
          bag: g?.p?.equip?.bag?.id ?? null,
          cells: g?.p?.inv?.slots?.length ?? 0,
          ids: [...new Set((g?.p?.inv?.slots ?? []).filter((s) => s?.id).map((s) => s.id))],
        };
      }).catch(() => ({ bag: null, cells: 0, ids: [] }));
      const capBefore = await readBagState();
      const freed = [];
      let maxGear = { ok: true, data: null, error: null, attempts: 0 };
      let capAfter = capBefore;
      for (let attempt = 0; attempt <= 4 && capAfter.bag !== "bag_legendary"; attempt += 1) {
        maxGear = await gmGrantSupply(page, "maxGear", { equip: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        for (let i = 0; i < 8; i += 1) {
          capAfter = await readBagState();
          if (capAfter.bag === "bag_legendary") break;
          await page.waitForTimeout(500);
        }
        if (capAfter.bag === "bag_legendary") { maxGear.attempts = attempt + 1; break; }
        const candidates = capAfter.ids.filter((id) => !freed.includes(id) && !id.startsWith("cash"));
        const victim = [...candidates].sort((a, b) => Number(SETUP_ITEM_IDS.includes(b)) - Number(SETUP_ITEM_IDS.includes(a)))[0] ?? null;
        if (!victim) break;
        const rm = await gmRemoveItem(page, { itemId: victim, count: 1 }, { retries: 2, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        freed.push(victim);
        summary.gm.push({ action: `GM removeItem(${victim},1) 回收满包残留（setup 腾位）`, ok: rm?.ok === true, error: rm?.error ?? null });
        if (!rm?.ok) break;
        await page.waitForTimeout(500);
      }
      summary.gm.push({ action: "GM grantSupply maxGear(equip) 装备超大运动包（setup 扩容）", ok: capAfter.bag === "bag_legendary", data: maxGear?.data ?? null, error: maxGear?.error ?? null });
      summary.observed.bagCapacity = { before: { bag: capBefore.bag, cells: capBefore.cells }, after: { bag: capAfter.bag, cells: capAfter.cells }, freed };
      addStep(testInfo, "S0 扩展背包容量", capAfter.bag === "bag_legendary" && capAfter.cells >= 40 ? "passed" : "failed",
        `GM 满装发放=${maxGear?.ok === true ? "是" : "否"} 尝试=${maxGear?.attempts ?? 0} 腾位=${freed.join("/") || "无"} 背包=${capBefore.bag ?? "无"}/${capBefore.cells}格→${capAfter.bag ?? "无"}/${capAfter.cells}格 原因=${maxGear?.error ?? "无"}`);
      // 期望绝对背包：基线（含本轮腾位物品）+ 5 件 setup 各 1，按当前差值补发，不重复发已有物品。
      const curInv = await readInvCounts(page);
      const desired = { ...Object.fromEntries(freed.map((id) => [id, invBase[id] ?? 0])) };
      for (const id of SETUP_ITEM_IDS) desired[id] = (invBase[id] ?? 0) + 1;
      const wants = Object.entries(desired).filter(([id, n]) => (curInv[id] ?? 0) < n).map(([id, n]) => ({ id, count: n - (curInv[id] ?? 0) }));
      const give = await giveItemsAndClaim(page, wants, { locId: "motel", summary, timeoutMs: 100_000 });
      addStep(testInfo, "S0 准备芯片车间与三台设备", give.ok ? "passed" : "failed", `GM 补件=${SETUP_ITEM_IDS.join("/")} 成功=${give.ok ? "是" : "否"} 签收方式=${give.phase ?? "无"} 缺项=${(give.missing ?? []).join("/") || "无"}`);
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      setup = await ensureProductionSetup(page, {
        benches: [BENCH.reactor.item, BENCH.freezer.item, BENCH.labtable.item, BENCH.scale.item],
        summary, testInfo, why: CASE_ID,
      });
      addStep(testInfo, "S0 确保芯片车间与生产设备", setup.ok ? "passed" : "failed",
        `芯片车间=${setup.chemlabUid ?? "无"} 账本槽=${setup.chemlabSlot ?? "无"} 安装=${(setup.installed ?? []).map((x) => `${x.item}(${x.via})`).join("、") || "无"} 原因=${setup.reason ?? "无"}`);
      if (!setup.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `芯片车间/生产设备无法准备：${setup.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 芯片车间/生产设备无法准备（${setup.reason ?? "unknown"}）`);
      }
      chemlabSlotForCleanup = setup.chemlabSlot ?? null;
      summary.observed.earlyCleanup = await cleanupSetupItems(page, baselineCounts, { summary, testInfo });

      // 时钟探测 + 红名/车辆/货物前置
      let prepReason = null;
      await test.step("S1 生产前置", async () => {
        const clk0 = await resolveRealmId(page);
        realmId = clk0.realmId;
        const clkReady = realmId ? await readRealmClock(realmId) : { ok: false, reason: "no-realm-id" };
        summary.observed.clockProbe = { realmId, ok: clkReady.ok, adjustable: clkReady.adjustable ?? null, effectiveNowMs: clkReady.effectiveNowMs ?? null, error: clkReady.error ?? clkReady.reason ?? null };
        if (!clkReady.ok) { prepReason = { kind: "state", reason: `realm 时钟不可用：${clkReady.error ?? clkReady.reason ?? "unknown"}` }; return; }
        guard = await beginGodGuard(page, { why: CASE_ID });
        summary.observed.godGuard = { ok: guard?.ok, before: guard?.before, after: guard?.after, action: guard?.action, reason: guard?.reason ?? null };
        const crim = await ensureCriminalForCargo(page, { summary, testInfo, why: CASE_ID });
        baselineIdentity = crim.baselineIdentity ?? null;
        if (!crim.ok) { prepReason = { kind: "state", reason: `红名切换失败：${crim.reason ?? "unknown"}` }; return; }
        const veh = await ensureOwnedVehicle(page, { summary, testInfo, why: CASE_ID });
        if (!veh.ok) { prepReason = { kind: "state", reason: `无法获得自有车辆：${veh.reason ?? "unknown"}` }; return; }
        vehicle = veh.vehicle;
        vehRef = vehicle.id ?? vehicle.uid;
        summary.observed.vehicle = { id: vehicle.id, uid: vehicle.uid, defId: vehicle.defId, source: veh.source, cargoCap: vehicle.cargoCap };
        const supplies = [];
        for (const [cargoId, count] of [["soft_crystal_1", 1], ["hard_crystal_1", 1], ["reagents_1", 1]]) {
          const sup = await supplyCargoToExchange(page, settlementId, cargoId, count, { summary, testInfo, why: CASE_ID });
          supplies.push({ cargoId, count, ok: sup.ok, given: sup.given ?? 0, depot: sup.depot ?? null, reason: sup.reason ?? null });
          if (!sup.ok) { prepReason = { kind: "state", reason: `GM 货物 ${cargoId} 未入库：${sup.reason ?? "unknown"}` }; break; }
        }
        summary.observed.supplies = supplies;
        if (prepReason) return;
        // 清理历史残留 job（自愈）
        const initialCleared = {};
        for (const item of [BENCH.reactor.item, BENCH.freezer.item, BENCH.labtable.item]) {
          const cl = await clearBenchJobs(page, { plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: item, summary, testInfo, why: `${CASE_ID}:init-clear` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          initialCleared[item] = { ok: cl.ok, cleared: cl.cleared ?? [], reason: cl.reason ?? null };
        }
        summary.observed.initialCleared = initialCleared;
        const badClear = Object.entries(initialCleared).filter(([, v]) => !v.ok);
        if (badClear.length) { prepReason = { kind: "state", reason: `历史残留批次无法清理：${badClear.map(([k, v]) => `${k}:${v.reason}`).join("；")}` }; return; }
        addStep(testInfo, "S1 生产前置就绪", "passed", `红名=${crim.ok ? "是" : "否"} 自有车辆=${vehRef}（${veh.source}） GM 货物=${supplies.map((x) => `${x.cargoId}×${x.given}`).join("/")} 残留清理=${Object.values(initialCleared).every((v) => v.ok) ? "完成" : "失败"}`);
      });
      if (prepReason) {
        for (const id of CASE_IDS) skipRow(testInfo, id, prepReason.kind, prepReason.reason);
      }

      // ── RN-1127-0447 冷冻柜（刻蚀机）生产与取出 ──
      if (!prepReason) {
        await test.step("RN-1127-0447 冷冻柜生产与取出", async () => {
          const c1 = await carryOneCargoToVehicle(page, { settlementId, cargoId: "soft_crystal_1", vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: "ROW-276:0447:carry" });
          if (!c1.ok) { skipRow(testInfo, "RN-1127-0447", c1.stage === "trunk-load" ? "input" : "state", `显影片搬出/装车失败（阶段=${c1.stage}）：${c1.reason ?? "unknown"}`); return; }
          const opened = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, testInfo, reason: "ROW-276:0447:bench" });
          if (!opened.ok) { skipRow(testInfo, "RN-1127-0447", "input", `打开刻蚀机工作台面板失败（阶段=${opened.stage}）：${opened.reason ?? "unknown"}`); return; }
          await shot("00-freezer-panel.png", "刻蚀机（旧冷冻柜）工作台面板（投入前）");
          const problems = [];
          const stBefore = await readEstateStorage(page, plot, setup.chemlabSlot);
          const hard1Before = stBefore.freight?.hard_crystal_1 ?? 0;
          const assetsB = await readAccountAssets(page);
          const softBefore = cargoCount(assetsB, vehRef, vehicle.uid, "soft_crystal_1");
          if (!(opened.panel?.tiles ?? []).some((t) => t.tile === "input:soft_crystal_1")) problems.push("input-tile-missing:soft_crystal_1");
          const st = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, inputId: "soft_crystal_1", testInfo, reason: "ROW-276:0447:produce" });
          const job = (st.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const initialSec = job ? Number((job.remainingH * 3600).toFixed(1)) : 0;
          const totalSec = job ? Number((job.totalH * 3600).toFixed(1)) : 0;
          await shot("01-freezer-batch-started.png", "刻蚀机投入成熟显影片后批次生成");
          if (!st.ok) problems.push(`start:${st.stage}:${st.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing");
          else {
            if (job.input !== "soft_crystal_1") problems.push(`job-input:${job.input}`);
            if (job.output !== "hard_crystal_1") problems.push(`job-output:${job.output}`);
            if (!(initialSec > 0)) problems.push(`job-remaining:${initialSec}`);
            if (totalSec > 360 || totalSec <= 0) problems.push(`job-total:${totalSec}`);
          }
          const softAfter = st.after?.vehCargo ?? null;
          if (softBefore - Number(softAfter ?? softBefore) !== 1) problems.push(`cargo-delta:${softBefore}->${softAfter}`);
          let adv = null; let done = { ok: false, jobs: [] }; let col = null;
          if (job) {
            adv = await advanceRealmClock(page, 380_000, { summary, why: "ROW-276:0447", realmId });
            if (!adv.ok) problems.push(`advance:${adv.reason ?? "failed"}`);
            else {
              done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-276:0447:done" });
              if (!done.ok) problems.push("batch-not-completed");
              await shot("02-freezer-batch-done.png", "服务器时钟推进后刻蚀机批次完成");
              col = await collectBenchJob(page, {
                plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, lane,
                prevJobs: done.jobs, testInfo, reason: "ROW-276:0447:collect",
                freightPredicate: (fr) => (Number(fr?.hard_crystal_1 ?? 0) === hard1Before + 1),
              });
              await shot("03-freezer-collected.png", "刻蚀机批次领取后（货仓刻蚀片增加、job 清空）");
              if (!col.ok) problems.push(`collect:${col.stage}:${col.reason ?? "unknown"}`);
            }
          }
          const stAfter = await readEstateStorage(page, plot, setup.chemlabSlot);
          const hard1After = stAfter.freight?.hard_crystal_1 ?? 0;
          const hardDelta = hard1After - hard1Before;
          if (hardDelta !== 1) problems.push(`hard-delta:${hard1Before}->${hard1After}`);
          const rtAfter = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item });
          const jobsAfter = rtAfter?.bench?.jobs ?? [];
          if (jobsAfter.length !== 0) problems.push(`jobs-left:${jobsAfter.length}`);
          summary.observed.p0447 = {
            attempted: true, baseline: { hard1: hard1Before, softInVehicle: softBefore, freight: stBefore.freight },
            start: { ok: st.ok, stage: st.stage ?? null, reason: st.reason ?? null, primaryText: st.primaryText ?? "", vehBefore: softBefore, vehAfter: softAfter },
            job: job ? { lane, input: job.input ?? null, output: job.output ?? null, initialSec, totalSec } : null,
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, reason: adv.reason ?? null } : null,
            done: { ok: done.ok }, collect: col ? { ok: col.ok, stage: col.stage ?? null, reason: col.reason ?? null, primaryText: col.primaryText ?? "" } : null,
            after: { hard1: hard1After, hardDelta, jobs: jobsAfter.length }, problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0447"] = { status: "executed", expected: "刻蚀机批次完成领取：车辆软片 1→0、货仓 hard_crystal_1 净增 1、job 清空", actual: summary.observed.p0447 };
          addStep(testInfo, "RN-1127-0447 刻蚀机生产与取出", rowOk ? "passed" : "failed",
            `投料=${st.ok ? "成功" : `失败(${st.stage})`} job=${job ? `${job.input}→${job.output} 初始=${initialSec}s 总=${totalSec}s` : "无"} 软片=${softBefore}→${softAfter} 时钟=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 完成=${done.ok ? "是" : "否"} 领取=${col?.ok ? "成功" : `失败(${col?.stage ?? "未执行"})`} 刻蚀片=${hard1Before}→${hard1After} 问题=${problems.length}`);
        });

        // ── RN-1127-0448 实验台（薄膜沉积机）封装成品入货仓 ──
        await test.step("RN-1127-0448 实验台生产后成品入货仓", async () => {
          const c2 = await carryOneCargoToVehicle(page, { settlementId, cargoId: "hard_crystal_1", vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: "ROW-276:0448:carry" });
          if (!c2.ok) { skipRow(testInfo, "RN-1127-0448", c2.stage === "trunk-load" ? "input" : "state", `刻蚀片搬出/装车失败（阶段=${c2.stage}）：${c2.reason ?? "unknown"}`); return; }
          const opened = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, testInfo, reason: "ROW-276:0448:bench" });
          if (!opened.ok) { skipRow(testInfo, "RN-1127-0448", "input", `打开薄膜沉积机工作台面板失败（阶段=${opened.stage}）：${opened.reason ?? "unknown"}`); return; }
          await shot("04-labtable-panel.png", "薄膜沉积机（旧实验台）工作台面板（投入前）");
          const problems = [];
          const stBefore = await readEstateStorage(page, plot, setup.chemlabSlot);
          const drugs1Before = stBefore.freight?.drugs_bag_1 ?? 0;
          const powderBefore = sumPrefix(stBefore.items, /^powder_/);
          const assetsB = await readAccountAssets(page);
          const hardBefore = cargoCount(assetsB, vehRef, vehicle.uid, "hard_crystal_1");
          if (!(opened.panel?.tiles ?? []).some((t) => t.tile === "input:hard_crystal_1")) problems.push("input-tile-missing:hard_crystal_1");
          const st = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, inputId: "hard_crystal_1", testInfo, reason: "ROW-276:0448:produce" });
          const job = (st.after?.newJobs ?? [])[0] ?? null;
          const lane = job?.ledgerLane ?? 0;
          const initialSec = job ? Number((job.remainingH * 3600).toFixed(1)) : 0;
          const totalSec = job ? Number((job.totalH * 3600).toFixed(1)) : 0;
          await shot("05-labtable-batch-started.png", "薄膜沉积机投入成熟刻蚀片后封装批次生成");
          if (!st.ok) problems.push(`start:${st.stage}:${st.reason ?? "unknown"}`);
          if (!job) problems.push("job-missing");
          else {
            if (job.input !== "hard_crystal_1") problems.push(`job-input:${job.input}`);
            if (job.output !== "drugs_bag_1") problems.push(`job-output:${job.output}`);
            if (!(initialSec > 0)) problems.push(`job-remaining:${initialSec}`);
          }
          const hardAfter = st.after?.vehCargo ?? null;
          if (hardBefore - Number(hardAfter ?? hardBefore) !== 1) problems.push(`cargo-delta:${hardBefore}->${hardAfter}`);
          let adv = null; let done = { ok: false, jobs: [] }; let col = null;
          if (job) {
            adv = await advanceRealmClock(page, 240_000, { summary, why: "ROW-276:0448", realmId });
            if (!adv.ok) problems.push(`advance:${adv.reason ?? "failed"}`);
            else {
              done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-276:0448:done" });
              if (!done.ok) problems.push("batch-not-completed");
              await shot("06-labtable-batch-done.png", "服务器时钟推进后薄膜沉积机封装批次完成");
              col = await collectBenchJob(page, {
                plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, lane,
                prevJobs: done.jobs, testInfo, reason: "ROW-276:0448:collect",
                freightPredicate: (fr, it) => (Number(fr?.drugs_bag_1 ?? 0) >= drugs1Before + 1) || sumPrefix(it, /^powder_/) > powderBefore,
              });
              await shot("07-labtable-collected.png", "薄膜沉积机领取后（成品新制芯片进入货仓或实际产物现场）");
              if (!col.ok) problems.push(`collect:${col.stage}:${col.reason ?? "unknown"}`);
            }
          }
          const stAfter = await readEstateStorage(page, plot, setup.chemlabSlot);
          const drugs1After = stAfter.freight?.drugs_bag_1 ?? 0;
          const drugsDelta = drugs1After - drugs1Before;
          const powderAfter = sumPrefix(stAfter.items, /^powder_/);
          const powderDelta = powderAfter - powderBefore;
          if (drugsDelta !== 1) problems.push(`drugs-delta:${drugs1Before}->${drugs1After}${powderDelta ? `(powder+${powderDelta})` : ""}`);
          const rtAfter = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item });
          const jobsAfter = rtAfter?.bench?.jobs ?? [];
          if (jobsAfter.length !== 0) problems.push(`jobs-left:${jobsAfter.length}`);
          summary.observed.p0448 = {
            attempted: true, baseline: { drugs1: drugs1Before, powderItems: powderBefore, hardInVehicle: hardBefore, freight: stBefore.freight, items: stBefore.items },
            start: { ok: st.ok, stage: st.stage ?? null, reason: st.reason ?? null, primaryText: st.primaryText ?? "", vehBefore: hardBefore, vehAfter: hardAfter },
            job: job ? { lane, input: job.input ?? null, output: job.output ?? null, initialSec, totalSec } : null,
            advance: adv ? { ok: adv.ok, deltaMs: adv.deltaMs ?? null, reason: adv.reason ?? null } : null,
            done: { ok: done.ok }, collect: col ? { ok: col.ok, stage: col.stage ?? null, reason: col.reason ?? null, primaryText: col.primaryText ?? "", freightAfter: col.freightAfter ?? null, itemsAfter: col.itemsAfter ?? null } : null,
            after: { drugs1: drugs1After, drugsDelta, powderItems: powderAfter, powderDelta, jobs: jobsAfter.length }, problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0448"] = { status: "executed", expected: "薄膜沉积机封装完成领取：货仓 drugs_bag_1 净增 1、job 清空（按客户端当前口径）", actual: summary.observed.p0448 };
          addStep(testInfo, "RN-1127-0448 薄膜沉积机封装入货仓", rowOk ? "passed" : "failed",
            `投料=${st.ok ? "成功" : `失败(${st.stage})`} job=${job ? `${job.input}→${job.output} 初始=${initialSec}s 总=${totalSec}s` : "无"} 硬片=${hardBefore}→${hardAfter} 时钟=${adv?.ok ? `${adv.deltaMs}ms` : "失败"} 完成=${done.ok ? "是" : "否"} 领取=${col?.ok ? "成功" : `失败(${col?.stage ?? "未执行"})`} 成品=${drugs1Before}→${drugs1After} 粉末杂物=${powderBefore}→${powderAfter} 问题=${problems.length}`);
        });

        // ── RN-1127-0449 第二轮完整生产链 ──
        await test.step("RN-1127-0449 重复完整生产链完成第二轮", async () => {
          const c3 = await carryOneCargoToVehicle(page, { settlementId, cargoId: "reagents_1", vehicleId: vehRef, testInfo, summary, why: CASE_ID, reason: "ROW-276:0449:carry" });
          if (!c3.ok) { skipRow(testInfo, "RN-1127-0449", c3.stage === "trunk-load" ? "input" : "state", `硅片盒搬出/装车失败（阶段=${c3.stage}）：${c3.reason ?? "unknown"}`); return; }
          const problems = [];
          const base0 = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softTotal0 = sumPrefix(base0.freight, /^soft_crystal_/);
          const hardTotal0 = sumPrefix(base0.freight, /^hard_crystal_/);
          const drugsTotal0 = sumPrefix(base0.freight, /^drugs_bag_/);
          const assets0 = await readAccountAssets(page);
          const reagentInVeh0 = cargoCount(assets0, vehRef, vehicle.uid, "reagents_1");

          // ① 光刻机: reagents_1 → soft_crystal_g
          const op1 = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, testInfo, reason: "ROW-276:0449:reactor" });
          let reactor = { opened: op1.ok, reason: op1.reason ?? null, start: null, job: null, advance: null, done: null, collect: null, softId: null, delta: 0 };
          if (!op1.ok) { skipRow(testInfo, "RN-1127-0449", "input", `打开光刻机工作台面板失败（阶段=${op1.stage}）：${op1.reason ?? "unknown"}`); return; }
          const st1 = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, inputId: "reagents_1", testInfo, reason: "ROW-276:0449:reactor-produce" });
          const job1 = (st1.after?.newJobs ?? [])[0] ?? null;
          await shot("08-round2-reactor-start.png", "第二轮光刻机投入硅片盒后批次生成");
          reactor.start = { ok: st1.ok, stage: st1.stage ?? null, reason: st1.reason ?? null, vehBefore: reagentInVeh0, vehAfter: st1.after?.vehCargo ?? null };
          reactor.job = job1 ? { lane: job1.ledgerLane ?? 0, input: job1.input ?? null, output: job1.output ?? null, initialSec: Number((job1.remainingH * 3600).toFixed(1)) } : null;
          if (!st1.ok) problems.push(`reactor:start:${st1.stage}:${st1.reason ?? "unknown"}`);
          if (!job1 || job1.input !== "reagents_1" || !/^soft_crystal_[123]$/.test(String(job1.output ?? ""))) problems.push(`reactor:job:${job1 ? `${job1.input}→${job1.output}` : "missing"}`);
          if (reagentInVeh0 - Number(st1.after?.vehCargo ?? reagentInVeh0) !== 1) problems.push(`reactor:cargo:${reagentInVeh0}->${st1.after?.vehCargo}`);
          if (job1) {
            reactor.advance = await advanceRealmClock(page, 800_000, { summary, why: "ROW-276:0449:reactor", realmId });
            if (!reactor.advance.ok) problems.push(`reactor:advance:${reactor.advance.reason ?? "failed"}`);
            else {
              reactor.done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-276:0449:reactor-done" });
              if (!reactor.done.ok) problems.push("reactor:not-completed");
              const col1 = await collectBenchJob(page, {
                plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.reactor.item, lane: job1.ledgerLane ?? 0,
                prevJobs: reactor.done.jobs, testInfo, reason: "ROW-276:0449:reactor-collect",
                freightPredicate: (fr) => sumPrefix(fr, /^soft_crystal_/) >= softTotal0 + 1,
              });
              reactor.collect = { ok: col1.ok, stage: col1.stage ?? null, reason: col1.reason ?? null };
              if (!col1.ok) problems.push(`reactor:collect:${col1.stage}:${col1.reason ?? "unknown"}`);
            }
          }
          const st1After = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softTotal1 = sumPrefix(st1After.freight, /^soft_crystal_/);
          reactor.delta = softTotal1 - softTotal0;
          let softId = null;
          for (const g of ["1", "2", "3"]) {
            const id = `soft_crystal_${g}`;
            if ((st1After.freight?.[id] ?? 0) > (base0.freight?.[id] ?? 0)) { softId = id; break; }
          }
          reactor.softId = softId;
          if (!softId) problems.push("reactor:soft-output-missing");
          if (reactor.delta !== 1) problems.push(`reactor:soft-delta:${softTotal0}->${softTotal1}`);

          // ② 刻蚀机: soft_crystal_g → hard_crystal_g
          let freezer = { opened: false, reason: null, start: null, job: null, advance: null, done: null, collect: null, hardId: null, delta: 0 };
          let hardId = null;
          if (softId) {
            const shortG = softId.slice("soft_crystal_".length);
            const expectedHard = `hard_crystal_${shortG}`;
            const zero = await readEstateStorage(page, plot, setup.chemlabSlot);
            const hardG0 = zero.freight?.[expectedHard] ?? 0;
            const op2 = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, testInfo, reason: "ROW-276:0449:freezer" });
            freezer.opened = op2.ok; freezer.reason = op2.reason ?? null;
            if (!op2.ok) problems.push(`freezer:open:${op2.stage}:${op2.reason ?? "unknown"}`);
            else {
              const st2 = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, inputId: softId, testInfo, reason: "ROW-276:0449:freezer-produce" });
              const job2 = (st2.after?.newJobs ?? [])[0] ?? null;
              freezer.start = { ok: st2.ok, stage: st2.stage ?? null, reason: st2.reason ?? null };
              freezer.job = job2 ? { lane: job2.ledgerLane ?? 0, input: job2.input ?? null, output: job2.output ?? null, initialSec: Number((job2.remainingH * 3600).toFixed(1)) } : null;
              if (!st2.ok) problems.push(`freezer:start:${st2.stage}:${st2.reason ?? "unknown"}`);
              if (!job2 || job2.input !== softId || job2.output !== expectedHard) problems.push(`freezer:job:${job2 ? `${job2.input}→${job2.output}(expect ${softId}→${expectedHard})` : "missing"}`);
              if (job2) {
                freezer.advance = await advanceRealmClock(page, 380_000, { summary, why: "ROW-276:0449:freezer", realmId });
                if (!freezer.advance.ok) problems.push(`freezer:advance:${freezer.advance.reason ?? "failed"}`);
                else {
                  freezer.done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-276:0449:freezer-done" });
                  if (!freezer.done.ok) problems.push("freezer:not-completed");
                  const col2 = await collectBenchJob(page, {
                    plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.freezer.item, lane: job2.ledgerLane ?? 0,
                    prevJobs: freezer.done.jobs, testInfo, reason: "ROW-276:0449:freezer-collect",
                    freightPredicate: (fr) => (Number(fr?.[expectedHard] ?? 0) >= hardG0 + 1),
                  });
                  freezer.collect = { ok: col2.ok, stage: col2.stage ?? null, reason: col2.reason ?? null };
                  if (!col2.ok) problems.push(`freezer:collect:${col2.stage}:${col2.reason ?? "unknown"}`);
                }
              }
            }
            const st2After = await readEstateStorage(page, plot, setup.chemlabSlot);
            const hardG1 = st2After.freight?.[expectedHard] ?? 0;
            freezer.delta = hardG1 - hardG0;
            hardId = freezer.delta === 1 ? expectedHard : null;
            if (freezer.delta !== 1) problems.push(`freezer:hard-delta:${expectedHard} ${hardG0}->${hardG1}`);
          }

          // ③ 薄膜沉积机: hard_crystal_g → drugs_bag_g
          let labtable = { opened: false, reason: null, start: null, job: null, advance: null, done: null, collect: null, delta: 0 };
          if (hardId) {
            const shortG = hardId.slice("hard_crystal_".length);
            const expectedDrugs = `drugs_bag_${shortG}`;
            const op3 = await openBenchPanel(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, testInfo, reason: "ROW-276:0449:labtable" });
            labtable.opened = op3.ok; labtable.reason = op3.reason ?? null;
            if (!op3.ok) problems.push(`labtable:open:${op3.stage}:${op3.reason ?? "unknown"}`);
            else {
              const st3 = await produceOnBench(page, { vehicleId: vehRef, vehicleUid: vehicle.uid, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, inputId: hardId, testInfo, reason: "ROW-276:0449:labtable-produce" });
              const job3 = (st3.after?.newJobs ?? [])[0] ?? null;
              await shot("09-round2-labtable-start.png", "第二轮薄膜沉积机投入刻蚀片后封装批次生成");
              labtable.start = { ok: st3.ok, stage: st3.stage ?? null, reason: st3.reason ?? null };
              labtable.job = job3 ? { lane: job3.ledgerLane ?? 0, input: job3.input ?? null, output: job3.output ?? null, initialSec: Number((job3.remainingH * 3600).toFixed(1)) } : null;
              if (!st3.ok) problems.push(`labtable:start:${st3.stage}:${st3.reason ?? "unknown"}`);
              if (!job3 || job3.input !== hardId || job3.output !== expectedDrugs) problems.push(`labtable:job:${job3 ? `${job3.input}→${job3.output}(expect ${hardId}→${expectedDrugs})` : "missing"}`);
              if (job3) {
                labtable.advance = await advanceRealmClock(page, 240_000, { summary, why: "ROW-276:0449:labtable", realmId });
                if (!labtable.advance.ok) problems.push(`labtable:advance:${labtable.advance.reason ?? "failed"}`);
                else {
                  labtable.done = await waitBenchJobs(page, { buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, predicate: (js) => js.length > 0 && js.every((j) => j.remainingH <= 1e-9), timeoutMs: 18_000, pollMs: 300, label: "ROW-276:0449:labtable-done" });
                  if (!labtable.done.ok) problems.push("labtable:not-completed");
                  await shot("10-round2-labtable-done.png", "第二轮薄膜沉积机封装批次完成");
                  const col3 = await collectBenchJob(page, {
                    plot, ledgerSlot: setup.chemlabSlot, buildingUid: setup.chemlabUid, benchItem: BENCH.labtable.item, lane: job3.ledgerLane ?? 0,
                    prevJobs: labtable.done.jobs, testInfo, reason: "ROW-276:0449:labtable-collect",
                    freightPredicate: (fr, it) => sumPrefix(fr, /^drugs_bag_/) >= drugsTotal0 + 1 || sumPrefix(it, /^powder_/) > 0,
                  });
                  await shot("11-round2-collected.png", "第二轮成品领取后（货仓成品数量核对）");
                  labtable.collect = { ok: col3.ok, stage: col3.stage ?? null, reason: col3.reason ?? null };
                  if (!col3.ok) problems.push(`labtable:collect:${col3.stage}:${col3.reason ?? "unknown"}`);
                }
              }
            }
          }

          const finalSt = await readEstateStorage(page, plot, setup.chemlabSlot);
          const softTotalF = sumPrefix(finalSt.freight, /^soft_crystal_/);
          const hardTotalF = sumPrefix(finalSt.freight, /^hard_crystal_/);
          const drugsTotalF = sumPrefix(finalSt.freight, /^drugs_bag_/);
          const drugsDelta = drugsTotalF - drugsTotal0;
          const softDelta = softTotalF - softTotal0;
          const hardDelta = hardTotalF - hardTotal0;
          labtable.delta = drugsDelta;
          if (drugsDelta !== 1) problems.push(`final:drugs-delta:${drugsTotal0}->${drugsTotalF}`);
          if (softDelta !== 0) problems.push(`final:soft-net:${softTotal0}->${softTotalF}`);
          if (hardDelta !== 0) problems.push(`final:hard-net:${hardTotal0}->${hardTotalF}`);
          const rtJobs = {};
          for (const item of [BENCH.reactor.item, BENCH.freezer.item, BENCH.labtable.item]) {
            const rt = await readBenchRuntime(page, { buildingUid: setup.chemlabUid, benchItem: item });
            rtJobs[item] = (rt?.bench?.jobs ?? []).length;
            if (rtJobs[item] !== 0) problems.push(`jobs-left:${item}:${rtJobs[item]}`);
          }
          summary.observed.p0449 = {
            attempted: true,
            baseline: { softTotal: softTotal0, hardTotal: hardTotal0, drugsTotal: drugsTotal0, reagentInVehicle: reagentInVeh0, freight: base0.freight },
            reactor, freezer, labtable,
            final: { softTotal: softTotalF, hardTotal: hardTotalF, drugsTotal: drugsTotalF, drugsDelta, softDelta, hardDelta, jobs: rtJobs },
            problems,
          };
          const rowOk = problems.length === 0;
          summary.rows["RN-1127-0449"] = { status: "executed", expected: "第二轮完整生产链：光刻机→刻蚀机→薄膜沉积机依次完成，成品总数净增 1、中间产物净 0、原料各扣 1", actual: summary.observed.p0449 };
          addStep(testInfo, "RN-1127-0449 第二轮完整生产链", rowOk ? "passed" : "failed",
            `光刻机=${reactor.collect?.ok ? `成功(${reactor.job?.input}→${reactor.job?.output})` : "失败"} 刻蚀机=${freezer.collect?.ok ? `成功(${freezer.job?.input}→${freezer.job?.output})` : "失败"} 沉积机=${labtable.collect?.ok ? `成功(${labtable.job?.input}→${labtable.job?.output})` : "失败"} 成品=${drugsTotal0}→${drugsTotalF} 中间净变化 soft=${softDelta}/hard=${hardDelta} job残留=${Object.values(rtJobs).join("/")} 问题=${problems.length}`);
        });
      }
    } finally {
      try {
        if (setup?.ok) {
          const cleared = {};
          for (const item of [BENCH.reactor.item, BENCH.freezer.item, BENCH.labtable.item]) {
            const cl = await clearBenchJobs(page, { plot: plotForCleanup, ledgerSlot: chemlabSlotForCleanup, buildingUid: setup.chemlabUid, benchItem: item, summary, testInfo, why: `${CASE_ID}:cleanup` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            cleared[item] = { ok: cl.ok, cleared: cl.cleared ?? [], reason: cl.reason ?? null };
          }
          summary.cleanup = { ...(summary.cleanup ?? {}), jobsCleared: cleared };
        }
        if (plotForCleanup && chemlabSlotForCleanup) {
          const fr = await readEstateStorage(page, plotForCleanup, chemlabSlotForCleanup).catch(() => null);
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
          persistent: "持久芯片车间/光刻机/刻蚀机/薄膜沉积机/激光划片模组不回滚；GM camp1 首料 3 件已消耗；产出的显影片/刻蚀片/新制芯片留存建筑货仓（见 freightResidual）",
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
    const p0447 = obs.p0447 ?? {};
    const p0448 = obs.p0448 ?? {};
    const p0449 = obs.p0449 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0447.start?.ok ?? false, `0447 刻蚀机投料应成功（阶段=${p0447.start?.stage ?? "无"}；原因=${p0447.start?.reason ?? "无"}）`).toBe(true); // A1
    expect(p0447.job?.input ?? null, "0447 刻蚀机批次输入应为软片 soft_crystal_1").toBe("soft_crystal_1"); // A2
    expect(p0447.job?.output ?? null, "0447 刻蚀机批次输出应为刻蚀片 hard_crystal_1").toBe("hard_crystal_1"); // A3
    expect(p0447.job?.initialSec ?? 0, "0447 刻蚀机批次初始剩余时间应 >0（服务器推进前未完成）").toBeGreaterThan(0); // A4
    expect((p0447.start?.vehBefore ?? 0) - Number(p0447.start?.vehAfter ?? p0447.start?.vehBefore ?? 0), "0447 投料后车辆货物栏软片应消耗 1 件").toBe(1); // A5
    expect(p0447.done?.ok ?? false, "0447 服务器时钟推进后刻蚀机批次应完成").toBe(true); // A6
    expect(p0447.collect?.ok ?? false, `0447 刻蚀机领取应成功（阶段=${p0447.collect?.stage ?? "无"}；原因=${p0447.collect?.reason ?? "无"}）`).toBe(true); // A7
    expect(p0447.after?.hardDelta ?? 0, "0447 领取后建筑货仓 hard_crystal_1 应净增 1").toBe(1); // A8
    expect(p0447.problems ?? ["missing"], "0447 全流程应无问题（投料/时长/时钟/完成/领取/守恒）").toEqual([]); // A9
    expect(p0448.start?.ok ?? false, `0448 薄膜沉积机投料应成功（阶段=${p0448.start?.stage ?? "无"}；原因=${p0448.start?.reason ?? "无"}）`).toBe(true); // A10
    expect(p0448.job?.input ?? null, "0448 薄膜沉积机批次输入应为 hard_crystal_1").toBe("hard_crystal_1"); // A11
    expect(p0448.job?.output ?? null, `0448 薄膜沉积机批次输出应为成品 drugs_bag_1（当前客户端/产品测试口径；实际=${p0448.job?.output ?? "无"}）`).toBe("drugs_bag_1"); // A12
    expect((p0448.start?.vehBefore ?? 0) - Number(p0448.start?.vehAfter ?? p0448.start?.vehBefore ?? 0), "0448 投料后车辆货物栏刻蚀片应消耗 1 件").toBe(1); // A13
    expect(p0448.done?.ok ?? false, "0448 服务器时钟推进后薄膜沉积机批次应完成").toBe(true); // A14
    expect(p0448.collect?.ok ?? false, `0448 薄膜沉积机领取应成功（阶段=${p0448.collect?.stage ?? "无"}；原因=${p0448.collect?.reason ?? "无"}）`).toBe(true); // A15
    expect(p0448.after?.drugsDelta ?? 0, `0448 领取后建筑货仓 drugs_bag_1 应净增 1（实际 ${p0448.baseline?.drugs1 ?? "无"}→${p0448.after?.drugs1 ?? "无"}，powderDelta=${p0448.after?.powderDelta ?? 0}）`).toBe(1); // A16
    expect(p0448.problems ?? ["missing"], "0448 全流程应无问题（投料/封装入货仓/无重复）").toEqual([]); // A17
    expect(p0449.reactor?.collect?.ok ?? false, "0449 第二轮光刻机批次应完成并领取").toBe(true); // A18
    expect(p0449.freezer?.collect?.ok ?? false, "0449 第二轮刻蚀机批次应完成并领取").toBe(true); // A19
    expect(p0449.labtable?.collect?.ok ?? false, "0449 第二轮薄膜沉积机批次应完成并领取").toBe(true); // A20
    expect(p0449.final?.drugsDelta ?? 0, "0449 第二轮成品 drugs_bag_* 总数应净增 1（仅增加一次）").toBe(1); // A21
    expect(p0449.final?.softDelta ?? -1, "0449 第二轮显影片中间产物净变化应为 0（产生后即被刻蚀机消耗）").toBe(0); // A22
    expect(p0449.final?.hardDelta ?? -1, "0449 第二轮刻蚀片中间产物净变化应为 0（产生后即被沉积机消耗）").toBe(0); // A23
    expect(p0449.problems ?? ["missing"], "0449 第二轮完整生产链应无问题").toEqual([]); // A24
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A25
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A26
  });
});
