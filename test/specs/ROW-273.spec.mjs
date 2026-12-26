/**
 * ROW-273 RN-1127-0403｜离开据点再回来并核对储物、现金
 * 一句话目的：在联机自有据点建筑里用产品路径构造可核对数据（储物页存入 1 件普通物品 watch；热钱页用 base.deposit 存入建筑热钱），记录权威快照（buildings/storage items/cash/场景建筑挂载），走产品 travel.go 离开到 motel 再返回自有据点 settlement:<st>，重新拉取 propertyView 权威账本比对离开前后建筑/储物/现金完全一致，并核对自有建筑场景仍呈现。WI DEV-G3-03 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → ensureOwnPlotAndHome（无自有地块时 GM rent1 setup+reenter）→ GM setup 补 1 件 watch 与足量随身现金（确保≥2000）并签收（仅 setup，记录 summary.gm；结束后按基线清理/回取）→ enterOwnSettlement（产品 travel.go）；
 *   - 全部真实交互：站自有建筑 basepanel（prepareCityLootStand 1.3m）→ ctl.interact 打开 building 面板 storage/cash 页；储物按部署版 sharedEstates 点主按钮「打开 建筑储物」→ loot 双栏容器窗 Ctrl+点击背包 watch（player.transfer/put verb；ui/panels/inventory.ts:631-635,869-871、部署 mapPinGuides-CPFE9pso.js:sn/Sn）；热钱点主按钮 base.deposit；
 *   - 断言只读权威：backend.economy.propertyView(plot).estate（buildings/parents/storage[slot].items/cash/mine）与场景运行态（zone/panel_<uid>/base:<uid> solid）；离开前/返回后快照差异数组必须为空；
 *   - 离开/返回：enterScene(motel)（共享 flow，motel locId 一致）→ 自研 enterOwnSettlement（产品 travel.go 真实 locId=settlement:<st>）；同一会话不换账号；
 *   - 环境/场景失败按 data-precondition skip；数据构造（入库/现金存入）失败属产品失败，保留为 executed 硬断言失败（不放宽、不跳过硬失败）；
 *   - 每步前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test 一次前置）：
 *   S0 前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM watch/现金 setup 落袋 → enterOwnSettlement → 站自有建筑 basepanel
 *   RN-1127-0403 离开据点再回来核对储物、现金
 *      动作：打开 storage 页选中建筑储物 → 主按钮打开 loot 容器窗 Ctrl+点击背包 watch 存入 1 件 → 截 00-storage-deposited.png
 *            → 打开 cash 页 → 若建筑热钱≤0 选存入方向点主按钮 base.deposit 等 propertyView 现金变化 → 截 01-cash-deposited.png
 *            → captureBasePersistSnapshot(before) → 关闭面板截 02-before-leave.png
 *            → leaveToMotelAndReturn（离开到 motel 截 03-at-motel.png → 返回 settlement:<st>）
 *            → 站回自有建筑 / TP 自有地块 → captureBasePersistSnapshot(after) → 截 04-after-return.png
 *            → 重开建筑面板 storage 页截 05-after-panel.png → compareBaseSnapshots 分类差异
 *            → 收尾：同容器窗 Ctrl+点击储物 watch 回取、撤回 seed 现金、GM 清理背包 watch 增量 → 截 99-restored.png
 *      断言：A1-A4 离开前快照含可核对数据（watch≥1、cash>0、buildings 非空）；A5-A6 储物/现金构造成功；A7-A9 离开到 motel 并返回自有据点；
 *            A10-A13 返回后 buildings/storage items/cash/场景挂载与离开前一致；A14-A16 返回后建筑 zone/panel/solid 仍呈现；A17-A18 截图齐全、skippedRows=[]
 *      证据：00-storage-deposited.png、01-cash-deposited.png、02-before-leave.png、03-at-motel.png、04-after-return.png、05-after-panel.png、99-restored.png
 *   Z 收尾：closeVisiblePanels → attach(steps)+result.json → skippedRows 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败；进入自有聚落失败；离开 motel / 返回 settlement 失败（scene：场景/travel）
 *   - input：ensureInput 失败；自有建筑 basepanel 站位/菜单未就绪；储物页打开失败（input：菜单/站位/option）
 *   - state：自有地块/住宅无法准备或无自有建筑；GM watch/现金未落袋；建筑储物单元不可用/已满（state：租地/建筑/前置）
 *   - inventory：GM 补 1 件 watch + 随身现金仅 setup，结束后尽量回取/清理（记录 summary.cleanup，不假称全部回滚）
 *
 * 资源预算：GM watch×1（可回取/GM 清理）+ GM 随身现金（现金 seed 到建筑热钱为持久化状态，尽量撤回并记录残余）；自有地块/住宅持久；不改产品、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-storage-deposited.png、01-cash-deposited.png、02-before-leave.png、03-at-motel.png、04-after-return.png、05-after-panel.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A18，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–5 分钟（initTestEnv 15-35s + rent1/reenter 20-40s + GM 签收 15-60s + 进据点 15-35s + 构造 10-30s + 两段 travel 30-70s + 截图；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, readBaseRuntime, readInvCounts, readPlayerCash,
  giveItemsAndClaim, ensureCashAtLeast, readPropertyView, storageOf, storageUsedSlots,
  standAtOwnBuilding, openOwnBuildingPanel, closeBuildingPanel, closeVisiblePanels,
  cleanupItemBaseline, tpInsidePlot, readBuildingPanel, refreshPropertyView,
} from "../flows/g3-dev-g3-01.mjs";
import {
  STORAGE_ITEM, STORAGE_STACK, selectStorageUnit,
  clickCashPrimaryAndObserve, storageCapFor,
} from "../flows/g3-dev-g3-02.mjs";
import {
  captureBasePersistSnapshot, compareBaseSnapshots, leaveToMotelAndReturn, persistBudgetSummary,
} from "../flows/g3-dev-g3-03.mjs";

const CASE_ID = "ROW-273";
const ROW_ID = "RN-1127-0403";
const EXPECTED_SHOTS = [
  "00-storage-deposited.png", "01-cash-deposited.png", "02-before-leave.png",
  "03-at-motel.png", "04-after-return.png", "05-after-panel.png", "99-restored.png",
];

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-03", rows: {}, gm: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    entry: "旧 CSV「进入建筑内部」→ sharedEstates 站在建筑 basepanel 选页签打开建筑面板（base/index.ts:409-421；placement.ts:333）；部署版 v9925（deployed>local）储物页由 put:/take: 动作组改为 primary「打开 建筑储物」→ loot 双栏容器窗（key=estateStorage:<plot>/<slot>/storage；ui/panels/inventory.ts:844-891,631-635,869-871；部署 pcPresentation-Baegv6I4.js:jL、mapPinGuides-CPFE9pso.js:sn/Sn），故用 Ctrl+点击背包/容器格触发产品 put/take verb。",
    cashDeposit: "热钱页主按钮 base.deposit → sceneAuthority.depositBaseCash → custody.putBaseCash → scene.security verb put_cash（base/index.ts:344-360、room.ts:816-880、custody.ts:212-247）；本地 redname-server HEAD ad3966a 的 estate/security.go 未见 put_cash 分支，若平台服务端同样缺失则保留失败证据并归因产品缺口。",
    cashUnit: "旧 CSV「现金」→ 当前页签文案「热钱」（buildingPages.ts:6；baseBuilding.ts:506-566）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0403｜离开据点再回来并核对储物、现金",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-273｜离开据点再回来核对储物与现金", () => {
  test("RN-1127-0403｜离开据点再回来并核对储物、现金", async ({ game }, testInfo) => {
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

    let watchBaseline = null;
    let skipInfo = null;
    try {
      // ── S0 前置 ──
      const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 场景前置", init.ok ? "passed" : "failed", `initTestEnv(motel) 就绪=${init.ok ? "是" : "否"} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
      if (!init.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "scene", reason: `initTestEnv(motel) 失败：${init.reason ?? "unknown"}` };
        skipInfo = { kind: "scene", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      }
      await closeIntro(page);
      const ub = await ensureInput(page, { timeoutMs: 5_000 });
      if (!ub.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "input", reason: `输入被阻塞：${ub.reason ?? ub.overlay?.state ?? "unknown"}` };
        skipInfo = { kind: "input", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
      }
      const own = await ensureOwnPlotAndHome(page, { summary, testInfo, why: CASE_ID });
      if (!own.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "state", reason: `自有地块/住宅无法准备：${own.reason ?? "unknown"}` };
        skipInfo = { kind: "state", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 自有地块/住宅无法准备（${own.reason ?? "unknown"}）`);
      }
      const settlementId = own.state.settlementId;
      const plot = own.state.plotId;

      watchBaseline = (await readInvCounts(page))[STORAGE_ITEM] ?? 0;
      const give = await giveItemsAndClaim(page, [{ id: STORAGE_ITEM, count: 1 }], { locId: "motel", summary, timeoutMs: 60_000 });
      const cashSetup = await ensureCashAtLeast(page, 2_000, { locId: "motel", summary, timeoutMs: 60_000 });
      const cashNow = await readPlayerCash(page);
      addStep(testInfo, "S0 准备可核对数据前置", give.ok && cashSetup.ok ? "passed" : "failed",
        `GM 手表落袋=${give.ok ? "是" : "否"} GM 现金准备=${cashSetup.ok ? "是" : "否"}（补发/基线差额=${cashSetup.granted ?? 0}） 当前随身现金=${cashNow} 手表基线=${watchBaseline}`);
      if (!give.ok || !cashSetup.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "state", reason: `GM 手表/现金未落袋（watch=${give.ok ? "是" : "否"}，cash=${cashSetup.ok ? "是" : "否"}）` };
        skipInfo = { kind: "state", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: GM 手表/现金未落袋`);
      }

      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "scene", reason: `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}` };
        skipInfo = { kind: "scene", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const rt = await readBaseRuntime(page);
      const building = (rt?.buildings ?? []).find((b) => b.item === "bld_trailer" && b.panel)
        ?? (rt?.buildings ?? []).find((b) => b.panel) ?? null;
      if (!building) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "state", reason: `自有建筑缺少 basepanel 交互点（建筑数=${(rt?.buildings ?? []).length}）` };
        skipInfo = { kind: "state", reason: summary.rows[ROW_ID].reason };
        throw new Error( "data-precondition: 自有建筑缺少 basepanel 交互点");
      }
      const ledgerSlot = building.ledgerSlot ?? building.slot ?? null;
      const cap = storageCapFor(building.item);
      summary.observed.building = { uid: building.uid, item: building.item, slot: building.slot ?? null, ledgerSlot, cap };
      const menuStand = await standAtOwnBuilding(page, { uid: building.uid, testInfo, reason: "ROW-273:menu" });
      if (!menuStand.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "input", reason: `自有建筑面板交互站位/菜单未就绪：${menuStand.reason ?? "unknown"}` };
        skipInfo = { kind: "input", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 自有建筑面板交互站位失败（${menuStand.reason ?? "unknown"}）`);
      }

      // ── 构造：储物存入 1 件 watch ──
      const openSt = await openOwnBuildingPanel(page, { option: "storage", uid: building.uid, testInfo, reason: "ROW-273:storage" });
      if (!openSt.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "input", reason: `建筑储物页打开失败：${openSt.reason ?? "unknown"}` };
        skipInfo = { kind: "input", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 建筑储物页打开失败（${openSt.reason ?? "unknown"}）`);
      }
      const unit = await selectStorageUnit(page, "storage");
      if (!unit.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "state", reason: `建筑储物单元不可用：${unit.reason ?? "unknown"}` };
        skipInfo = { kind: "state", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 建筑储物单元不可用（${unit.reason ?? "unknown"}）`);
      }
      const view0 = await readPropertyView(page, plot);
      const storage0 = storageOf(view0, ledgerSlot);
      const storageWatchBaseline = storage0.items[STORAGE_ITEM] ?? 0;
      const used0 = storageUsedSlots(storage0.items, STORAGE_STACK);
      const seedWatchNeed = (await readInvCounts(page))[STORAGE_ITEM] ?? 0;
      if (seedWatchNeed < 1 || (cap !== null && used0 >= cap)) {
        const why = seedWatchNeed < 1 ? "背包没有手表可用于存入" : `建筑储物已满（${used0}/${cap}）`;
        summary.rows[ROW_ID] = { status: "skipped", kind: "state", reason: why };
        skipInfo = { kind: "state", reason: why };
        throw new Error( `data-precondition: ${why}`);
      }
      const dep = await transferWatchViaStorageLoot(page, { plot, ledgerSlot, direction: "deposit", timeoutMs: 10_000 });
      await shot("00-storage-deposited.png", "储物页存入 1 件手表后（离开前）");
      const storageSeed = { ok: dep.ok === true, reason: dep.reason ?? null, baseline: storageWatchBaseline, deltaStorage: dep.deltaStorage ?? null, deltaBag: dep.deltaBag ?? null };
      addStep(testInfo, "RN-1127-0403 构造储物数据", storageSeed.ok ? "passed" : "failed", `储物手表基线=${storageWatchBaseline} 存入后增量=${dep.deltaStorage ?? "无"} 背包增量=${dep.deltaBag ?? "无"} 成功=${storageSeed.ok ? "是" : "否"}`);

      // ── 构造：热钱存入（若建筑热钱为 0）──
      let cashSeed = { needed: false, ok: false, before: 0, after: 0, reason: null, primaryText: "", deltaCash: 0, deltaPlayer: 0, toasts: [], alerts: [] };
      let cashOpen = await openOwnBuildingPanel(page, { option: "cash", uid: building.uid, testInfo, reason: "ROW-273:cash" });
      if (!cashOpen.ok) {
        cashOpen = await openOwnBuildingPanel(page, { option: "cash", uid: building.uid, testInfo, reason: "ROW-273:cash-retry" });
      }
      if (!cashOpen.ok) {
        cashSeed = { ...cashSeed, ok: false, reason: `cash-tab-open:${cashOpen.reason ?? "unknown"}` };
      } else {
        const viewC = await readPropertyView(page, plot);
        const boxCashBefore = storageOf(viewC, ledgerSlot).cash;
        cashSeed.before = boxCashBefore;
        if (boxCashBefore > 0) {
          cashSeed.ok = true; cashSeed.after = boxCashBefore;
          addStep(testInfo, "RN-1127-0403 构造现金数据", "passed", `建筑热钱已有可核对余额 ${boxCashBefore}，无需再存入`);
        } else {
          cashSeed.needed = true;
          const res = await clickCashPrimaryAndObserve(page, { plot, ledgerSlot, direction: "deposit", timeoutMs: 10_000 });
          cashSeed.ok = res.ok === true && (res.afterCash ?? 0) > boxCashBefore;
          cashSeed.after = res.afterCash ?? boxCashBefore;
          cashSeed.reason = res.reason ?? (res.stage ? `stage:${res.stage}` : null);
          cashSeed.primaryText = res.primaryText ?? "";
          cashSeed.deltaCash = res.deltaCash ?? 0;
          cashSeed.deltaPlayer = res.deltaPlayer ?? 0;
          cashSeed.toasts = res.toasts ?? [];
          cashSeed.alerts = res.alerts ?? [];
          addStep(testInfo, "RN-1127-0403 构造现金数据", cashSeed.ok ? "passed" : "failed",
            `建筑热钱 ${boxCashBefore}→${cashSeed.after} 主按钮=${cashSeed.primaryText || "无"} 随身变化=${cashSeed.deltaPlayer} 成功=${cashSeed.ok ? "是" : "否"} 原因=${cashSeed.reason ?? "无"}`);
        }
      }
      await shot("01-cash-deposited.png", cashSeed.ok ? "热钱页存入建筑热钱后（离开前）" : "热钱页存入失败现场（离开前）");

      // ── 离开前快照 ──
      const before = normalizeStockSnapshot(await captureBasePersistSnapshot(page, plot, ledgerSlot));
      await closeBuildingPanel(page, { timeoutMs: 2_500 });
      await shot("02-before-leave.png", "离开据点前场景（建筑已记录快照）");
      const beforeSummary = {
        ok: before.ok, storageWatch: before.storageItems[STORAGE_ITEM] ?? 0, storageCash: before.storageCash,
        buildingCount: Object.keys(before.buildings ?? {}).length, buildings: before.buildings,
        storageItems: before.storageItems, version: before.version, runtimeBuilding: before.runtimeBuilding,
      };
      summary.observed.before = beforeSummary;
      summary.observed.storageSeed = storageSeed;
      summary.observed.cashSeed = cashSeed;
      addStep(testInfo, "RN-1127-0403 记录离开前快照", before.ok ? "passed" : "failed",
        `建筑=${JSON.stringify(before.buildings)} 储物手表=${beforeSummary.storageWatch} 热钱=${before.storageCash} 账本版本=${before.version}`);

      // ── 离开到 motel 并返回 ──
      const trip = await leaveToMotelAndReturn(page, settlementId, {
        testInfo, why: CASE_ID, timeoutMs: 120_000,
        onAtMotel: async () => { await shot("03-at-motel.png", "离开据点到达 motel（中途场景确认）"); },
      });
      const targetLocId = `settlement:${settlementId}`;
      if (!trip.ok) {
        summary.rows[ROW_ID] = { status: "skipped", kind: "scene", reason: `离开/返回据点失败（阶段=${trip.stage ?? "无"}）：${trip.reason ?? "unknown"}` };
        skipInfo = { kind: "scene", reason: summary.rows[ROW_ID].reason };
        throw new Error( `data-precondition: 离开/返回据点失败（${trip.reason ?? "unknown"}）`);
      }

      // ── 返回后快照与场景呈现 ──
      await pollUntil(() => readBaseRuntime(page), (r) => Boolean((r?.buildings ?? []).some((b) => (b.uid === building.uid || (b.item === building.item && b.panel)) && b.zone && b.panel)), {
        timeoutMs: 8_000, pollMs: 250, label: "ROW-273:after-runtime", log: false,
      }).catch(() => undefined);
      const standAfter = await standAtOwnBuilding(page, { uid: building.uid, testInfo, reason: "ROW-273:after-stand" });
      let tpFallback = { ok: false, reason: null };
      if (!standAfter.ok) {
        tpFallback = await tpInsidePlot(page, plot, { testInfo, reason: "ROW-273:after-tp" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      }
      const after = normalizeStockSnapshot(await captureBasePersistSnapshot(page, plot, ledgerSlot));
      await shot("04-after-return.png", "返回自有据点后场景（重新拉取权威账本）");
      const afterSummary = {
        ok: after.ok, locId: after.locId, plotId: after.plotId, version: after.version,
        storageWatch: after.storageItems[STORAGE_ITEM] ?? 0, storageCash: after.storageCash,
        buildings: after.buildings, storageItems: after.storageItems, runtimeBuilding: after.runtimeBuilding,
        standOk: standAfter.ok, standReason: standAfter.reason ?? null, tpFallbackOk: tpFallback.ok,
      };

      const diffs = compareBaseSnapshots(before, after);
      const buildingDiffs = diffs.filter((d) => d.startsWith("buildings:"));
      const storageItemDiffs = diffs.filter((d) => d.startsWith("storageItems:") || d.startsWith("storageUsedSlots:"));
      const cashDiffs = diffs.filter((d) => d.startsWith("storageCash:"));
      const runtimeDiffs = diffs.filter((d) => !buildingDiffs.includes(d) && !storageItemDiffs.includes(d) && !cashDiffs.includes(d));

      const reOpen = await openOwnBuildingPanel(page, { option: "storage", uid: building.uid, testInfo, reason: "ROW-273:after-panel" });
      const panelAfter = await readBuildingPanel(page);
      await shot("05-after-panel.png", reOpen.ok ? "返回后重开建筑面板储物页" : "返回后重开建筑面板失败现场");

      const tripSummary = {
        ok: trip.ok, stage: trip.stage ?? null, reason: trip.reason ?? null,
        motelLocId: trip.motelState?.locId ?? null,
        returnLocId: after.locId ?? null,
        targetLocId,
        returnMatched: (after.locId ?? null) === targetLocId,
      };
      summary.observed.trip = tripSummary;
      summary.observed.after = afterSummary;
      summary.observed.afterPanel = { open: reOpen.ok, pageAttr: panelAfter.pageAttr ?? null, title: panelAfter.title ?? "", unitLabels: (panelAfter.units ?? []).map((u) => u.label) };
      summary.observed.diffs = { all: diffs, buildings: buildingDiffs, storageItems: storageItemDiffs, cash: cashDiffs, runtime: runtimeDiffs };
      summary.observed.budget = persistBudgetSummary(before, after);

      const rowOk = Boolean(before.ok && beforeSummary.storageWatch >= 1 && beforeSummary.storageCash > 0 && storageSeed.ok && cashSeed.ok
        && tripSummary.ok && tripSummary.returnMatched && diffs.length === 0 && after.runtimeBuilding);
      summary.rows[ROW_ID] = {
        status: "executed",
        expected: "离开据点前记录建筑/储物/现金并重新进入后核对一致，场景建筑仍呈现",
        actual: { before: beforeSummary, after: afterSummary, trip: tripSummary, diffs, cashSeed, storageSeed },
      };
      addStep(testInfo, "RN-1127-0403 核对离开前后账本", rowOk ? "passed" : "failed",
        `离开前建筑=${JSON.stringify(before.buildings)} 储物手表=${beforeSummary.storageWatch} 热钱=${before.storageCash}；返回后建筑=${JSON.stringify(after.buildings)} 储物手表=${afterSummary.storageWatch} 热钱=${after.storageCash}；差异数=${diffs.length} 返回场景=${after.locId ?? "无"}`);

      // ── 收尾清理（best-effort，不改动已记录快照）──
      const cleanup = { storageTake: null, storageRestored: null, cashWithdraw: null, cashResidual: null, itemCleanup: null };
      try {
        if (storageSeed.ok && reOpen.ok) {
          const takeBack = await transferWatchViaStorageLoot(page, { plot, ledgerSlot, direction: "take", timeoutMs: 8_000 });
          cleanup.storageTake = { ok: takeBack.ok === true, reason: takeBack.reason ?? null, deltaStorage: takeBack.deltaStorage ?? null };
          const vNow = await readPropertyView(page, plot);
          cleanup.storageRestored = ((storageOf(vNow, ledgerSlot).items[STORAGE_ITEM] ?? 0) === storageWatchBaseline);
        }
        if (cashSeed.needed && cashSeed.ok) {
          const openCash2 = await openOwnBuildingPanel(page, { option: "cash", uid: building.uid, testInfo, reason: "ROW-273:cleanup-cash" });
          if (openCash2.ok) {
            const vCash = await readPropertyView(page, plot);
            const boxNow = storageOf(vCash, ledgerSlot).cash;
            if (boxNow > 0) {
              const wd = await clickCashPrimaryAndObserve(page, { plot, ledgerSlot, direction: "withdraw", timeoutMs: 8_000 });
              const vAfter = await readPropertyView(page, plot);
              const residual = storageOf(vAfter, ledgerSlot).cash;
              cleanup.cashWithdraw = { ok: wd.ok === true, reason: wd.reason ?? null, before: boxNow, after: wd.afterCash ?? null, deltaPlayer: wd.deltaPlayer ?? 0 };
              cleanup.cashResidual = residual;
            } else {
              cleanup.cashWithdraw = { ok: true, reason: "already-zero", before: 0, after: 0 };
              cleanup.cashResidual = 0;
            }
          } else {
            cleanup.cashWithdraw = { ok: false, reason: `cash-panel-open:${openCash2.reason ?? "unknown"}` };
            cleanup.cashResidual = storageOf(await readPropertyView(page, plot), ledgerSlot).cash;
          }
        }
      } catch (err) {
        cleanup.cleanupError = String(err?.message ?? err).slice(0, 160);
      }
      await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      const left = await closeVisiblePanels(page).catch(() => []);
      if (watchBaseline !== null) {
        const itemCleanup = await cleanupItemBaseline(page, STORAGE_ITEM, watchBaseline, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        cleanup.itemCleanup = { ok: itemCleanup.ok === true, reason: itemCleanup.reason ?? null, current: itemCleanup.current ?? null, want: itemCleanup.want ?? watchBaseline };
      }
      cleanup.panelsAfterClose = left;
      cleanup.note = "储物手表已回取、seed 热钱已尝试领取回随身（残余见 cashResidual）；GM 手表按基线清理；自有地块/住宅为持久资产不回滚";
      summary.cleanup = cleanup;
      await shot("99-restored.png", "收尾清理后的据点场景");
    } finally {
      try {
        await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeVisiblePanels(page).catch(() => []);
        if (summary.cleanup === null && watchBaseline !== null) {
          const itemCleanup = await cleanupItemBaseline(page, STORAGE_ITEM, watchBaseline, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.cleanup = { skipPathCleanup: true, itemCleanup: { ok: itemCleanup.ok === true, reason: itemCleanup.reason ?? null, current: itemCleanup.current ?? null, want: watchBaseline }, note: "前置跳过路径：仅尽力回收 GM 手表增量；储物/热钱 seed 可能已部分落库，记录残余" };
        }
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const skipped = summary.rows[ROW_ID]?.status !== "executed";
    addStep(testInfo, "Z 汇总", skipped ? "skipped" : "passed", skipped ? `data-precondition(${skipInfo?.kind ?? summary.rows[ROW_ID]?.kind ?? "state"})：${skipInfo?.reason ?? summary.rows[ROW_ID]?.reason ?? "未执行"}` : "离开/返回前后账本核对完成");
    await attachSteps(testInfo);
    saveResult(testInfo);
    // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败

    const obs = summary.observed;
    const before = obs.before ?? {};
    const after = obs.after ?? {};
    const trip = obs.trip ?? {};
    const diffs = obs.diffs ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });
    const skippedRows = summary.rows[ROW_ID]?.status === "executed" ? [] : [ROW_ID];

    expect(before.ok ?? false, "离开前应能读取权威 propertyView.estate 快照").toBe(true); // A1
    expect(before.storageWatch ?? 0, "离开前储物手表数量应 ≥1（真实构造可核对数据）").toBeGreaterThanOrEqual(1); // A2
    expect(before.storageCash ?? 0, "离开前建筑热钱应 >0（真实构造可核对数据，非 0→0）").toBeGreaterThan(0); // A3
    expect(before.buildingCount ?? 0, "离开前建筑账本 estate.buildings 应非空").toBeGreaterThan(0); // A4
    expect(obs.storageSeed?.ok ?? false, `储物存入 1 件手表应成功（原因=${obs.storageSeed?.reason ?? "无"}）`).toBe(true); // A5
    expect(obs.cashSeed?.ok ?? false, `建筑热钱构造应成功（base.deposit；原因=${obs.cashSeed?.reason ?? "无"}；主按钮=${obs.cashSeed?.primaryText ?? "无"}）`).toBe(true); // A6
    expect(trip.ok ?? false, `离开据点并返回流程应完成（阶段=${trip.stage ?? "无"}；原因=${trip.reason ?? "无"}）`).toBe(true); // A7
    expect(trip.motelLocId ?? null, `离开后应到达 motel（实际=${trip.motelLocId ?? "无"}）`).toBe("motel"); // A8
    expect(trip.returnMatched ?? false, `返回后应重新进入自有据点 ${trip.targetLocId ?? ""}（实际=${trip.returnLocId ?? "无"}）`).toBe(true); // A9
    expect(diffs.buildings ?? ["missing"], "返回后 estate.buildings 与离开前应完全一致").toEqual([]); // A10
    expect(diffs.storageItems ?? ["missing"], "返回后 estate.storage[ledgerSlot].items 与离开前应完全一致").toEqual([]); // A11
    expect(diffs.cash ?? ["missing"], "返回后 estate.storage[ledgerSlot].cash 与离开前应完全一致").toEqual([]); // A12
    expect(diffs.runtime ?? ["missing"], "返回后场景建筑挂载（uid/zone/panel/solids）与背包等应与离开前一致").toEqual([]); // A13
    expect(Boolean(after.runtimeBuilding), "返回后自有建筑投影仍应存在于场景运行态").toBe(true); // A14
    expect(Boolean(after.runtimeBuilding?.zone), "返回后自有建筑应仍挂载 zone（id=uid）").toBe(true); // A15
    expect(after.runtimeBuilding?.solids ?? 0, "返回后自有建筑应仍有 base:<uid> 碰撞体").toBeGreaterThan(0); // A16
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A17
    expect(skippedRows, "本行业务应真实执行（不允许 data-precondition 跳过冒充通过）").toEqual([]); // A18
  });
});

/**
 * 读部署版 sharedEstates 储物 loot 双栏容器窗（产品 ui/panels/inventory.ts:844-914）：
 * 左窗 [data-rn-inv-slot="left"] .rn-pc-cw-cell、右窗 [data-rn-inv-slot="bag"] .rn-pc-bag-cell，
 * 物品格带 data-drag-stack=JSON.stringify(stack)，slot 即权威 inv.slots 下标（itemWindow.ts:142-185,268-285）。
 */
async function readStorageLootStage(page) {
  return page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 2 && rect.height > 2 && style.display !== "none" && style.visibility !== "hidden";
    };
    const cells = (selector) => [...document.querySelectorAll(selector)].filter(visible).map((el) => {
      let stack = null;
      try { stack = JSON.parse(el.dataset.dragStack || "null"); } catch { stack = null; }
      return { slot: Number(el.dataset.slot), id: String(stack?.id ?? ""), n: Number(stack?.n ?? 0), disabled: Boolean(el.disabled) };
    });
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="loot"]')].find(visible) ?? null;
    return {
      open: Boolean(panel),
      bag: cells('[data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-drag-stack]'),
      box: cells('[data-rn-inv-slot="left"] .rn-pc-cw-item-grid .rn-pc-cw-cell[data-drag-stack]'),
    };
  }).catch(() => ({ open: false, bag: [], box: [] }));
}

/** 点建筑储物页主按钮「打开 建筑储物」（部署 pcPresentation-Baegv6I4.js:jL → K(e,"loot",{key:...})）。 */
async function openStorageLoot(page, { timeoutMs = 6_000 } = {}) {
  const panel = await readBuildingPanel(page);
  if (!panel.open || panel.pageAttr !== "storage" || !panel.primary.visible || panel.primary.disabled) {
    return { ok: false, reason: `storage-primary-unavailable(page=${panel.pageAttr || "无"},text=${panel.primary.text || "无"})`, panel };
  }
  try {
    await page.locator('#ui .panel[data-panel="building"] .rn-pc-station-panel-primary').first().click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, reason: `primary-click:${String(err?.message ?? err).slice(0, 120)}`, panel };
  }
  const opened = await pollUntil(() => readStorageLootStage(page), (s) => s.open && s.bag.length > 0, {
    timeoutMs, pollMs: 150, label: "ROW-273:storage-loot-open", log: false,
  });
  return { ok: opened.ok, primary: panel.primary.text, stage: opened.last ?? (await readStorageLootStage(page)), reason: opened.ok ? null : "loot-stage-timeout" };
}

/** 关掉 loot 覆盖窗（真实 Escape，产品 __panels.close 兜底），不改变下方 building 面板。 */
async function closeStorageLoot(page) {
  if (!(await readStorageLootStage(page)).open) return { ok: true, via: "already" };
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(() => readStorageLootStage(page), (s) => !s.open, { timeoutMs: 3_000, pollMs: 120, label: "ROW-273:storage-loot-close", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("loot"); } catch { } }).catch(() => undefined);
  closed = await pollUntil(() => readStorageLootStage(page), (s) => !s.open, { timeoutMs: 2_000, pollMs: 120, label: "ROW-273:storage-loot-close-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/**
 * 通过 loot 容器窗做一次真实存取：deposit = Ctrl+点击背包 watch（inventory.ts:614,631-635 → player.transfer/put verb）；
 * take = Ctrl+点击储物 watch（inventory.ts:807-812 → player.transfer/take verb）。
 * 判据仍是权威 propertyView.estate.storage[ledgerSlot].items 与 g.p.inv 的前后差值（不放宽 A5/A10-A13）。
 */
async function transferWatchViaStorageLoot(page, { plot, ledgerSlot, direction = "deposit", timeoutMs = 10_000 } = {}) {
  const beforeView = await readPropertyView(page, plot);
  const before = { storage: storageOf(beforeView, ledgerSlot), inv: await readInvCounts(page) };
  const beforeCount = Number(before.storage.items[STORAGE_ITEM] ?? 0) || 0;
  const beforeBag = before.inv[STORAGE_ITEM] ?? 0;
  const open = await openStorageLoot(page);
  if (!open.ok) return { ok: false, stage: "loot", reason: open.reason, before, primaryText: open.primary ?? "" };
  const side = direction === "deposit" ? "bag" : "box";
  const ready = await pollUntil(() => readStorageLootStage(page), (s) => s[side].some((c) => c.id === STORAGE_ITEM && !c.disabled), {
    timeoutMs: 4_000, pollMs: 150, label: `ROW-273:storage-${direction}-cell`, log: false,
  });
  const stage = ready.value ?? ready.last ?? (await readStorageLootStage(page));
  const cell = (stage[side] ?? []).find((c) => c.id === STORAGE_ITEM && !c.disabled) ?? null;
  if (!cell) {
    const closed = await closeStorageLoot(page);
    return { ok: false, stage: "cell", reason: `${side}-watch-missing`, before, primaryText: open.primary, loot: stage, closed };
  }
  const selector = side === "bag"
    ? `[data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot="${cell.slot}"]`
    : `[data-rn-inv-slot="left"] .rn-pc-cw-item-grid .rn-pc-cw-cell[data-slot="${cell.slot}"]`;
  try {
    await page.locator(selector).first().click({ modifiers: ["Control"], timeout: 3_000 });
  } catch (err) {
    const closed = await closeStorageLoot(page);
    return { ok: false, stage: "click", reason: String(err?.message ?? err).slice(0, 140), before, primaryText: open.primary, closed };
  }
  const read = async () => {
    const [view, inv] = await Promise.all([readPropertyView(page, plot), readInvCounts(page)]);
    return { view, storage: storageOf(view, ledgerSlot), inv };
  };
  const want = (s) => direction === "deposit"
    ? (Number(s.storage.items[STORAGE_ITEM] ?? 0) || 0) >= beforeCount + 1 && (s.inv[STORAGE_ITEM] ?? 0) <= beforeBag - 1
    : (Number(s.storage.items[STORAGE_ITEM] ?? 0) || 0) <= Math.max(0, beforeCount - 1) && (s.inv[STORAGE_ITEM] ?? 0) >= beforeBag + 1;
  let waited = await pollUntil(read, want, { timeoutMs, pollMs: 200, label: `ROW-273:storage-${direction}`, log: false });
  if (!waited.ok) {
    await refreshPropertyView(page, plot, {
      predicate: (v) => {
        const count = Number(storageOf(v, ledgerSlot).items[STORAGE_ITEM] ?? 0) || 0;
        return direction === "deposit" ? count >= beforeCount + 1 : count <= Math.max(0, beforeCount - 1);
      },
      timeoutMs: 4_000, remind: false,
    }).catch(() => undefined);
    waited = await pollUntil(read, want, { timeoutMs: 3_000, pollMs: 200, label: `ROW-273:storage-${direction}-refresh`, log: false });
  }
  const after = waited.ok ? waited.value : (waited.last ?? (await read()));
  const out = {
    ok: waited.ok, stage: waited.ok ? "done" : "wait", reason: waited.ok ? null : (waited.reason ?? "storage-state-timeout"),
    via: `loot:ctrl-click-${side}`, direction, before,
    after: { view: after.view, storage: after.storage, inv: after.inv },
    deltaStorage: (Number(after.storage.items[STORAGE_ITEM] ?? 0) || 0) - beforeCount,
    deltaBag: (after.inv[STORAGE_ITEM] ?? 0) - beforeBag,
    primaryText: open.primary, loot: stage, panel: await readBuildingPanel(page),
  };
  out.closed = await closeStorageLoot(page);
  return out;
}

/**
 * 部署版 propertyView.estate.storage[slot].items 的物品计数会以十进制字符串落库（实测 v9925 put verb 后 {"watch":"1"}，
 * 本地 core/realm.ts:329-331 的 Stock.items 声明为 Record<string, number>，deployed>local）。
 * 只把计数归一为数字再交给 ≥1 硬断言与前后精确比对，不改变任何判据口径。
 */
function normalizeStockSnapshot(snapshot) {
  const items = Object.fromEntries(Object.entries(snapshot?.storageItems ?? {}).map(([id, qty]) => [id, Number(qty) || 0]));
  return { ...snapshot, storageItems: items };
}
