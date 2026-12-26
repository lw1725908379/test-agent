/**
 * ROW-274 RN-1127-0440~0442｜在自己的地块安装化学实验室 / 中断后重新安装建筑件 / 安装生产链所需模块
 * 一句话目的：进入联机自有聚落，站在自有地块按 B 打开土地规划面板，在附属空槽真实安装「芯片车间」（旧称化学实验室，bld_chemlab）并核对扣件/账本/场景入口；用预览摆放→Escape 取消模拟安装中断，确认 ghost 消失且建筑件仍在背包后再选安装落库；进入芯片车间建筑面板「修改方案」（modules，旧称模块）页依次安装光刻机/刻蚀机/薄膜沉积机/激光划片模组（旧称反应器/冷冻柜/实验台/实验室天平）并核对账本 parents、背包扣件与投影 benches。WI DEV-G3-04 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → GM base_clear_estate 清持久地产并重进（保证 left/right 附属槽空）→ ensureOwnPlotAndHome（GM rent1 setup+reenter）→ GM grantSupply maxGear(equip) 装备超大运动包（48 格，容纳 6 件 2×2 物品）→ GM 补 2 件 bld_chemlab + 四模块各 1 并签收（仅 setup，记录 summary.gm，结束时清理背包增量至基线）→ enterOwnSettlement（产品 travel.go，真实 locId=settlement:<st>）；
 *   - 真实输入：guard.act 真实按 KeyB（controls.ts:82 build=KeyB 仅 place=plot）打开 build 土地规划面板；点选槽位/候选/主按钮「安装 芯片车间」、inspector「预览」按钮、guard.act 真实 Escape 取消预览；建筑面板通过 basepanel 交互菜单 modules 页打开，模块用双窗背包真实双击（bagUse→base.install），未命中时退避一次后用同一产品命令 base.install 兜底并记录 via；
 *   - 断言只读权威：backend.economy.propertyView(plot).estate.buildings/parents（ledgerSlot→item、parents[slot]=父建筑）、背包 g.p.inv 计数、场景运行态 loc.def.zones/panel_<uid>/base:<uid> solid；面板 data-building-page / sections 内容与错误摘要；
 *   - 物品旧名只记 summary.legacyCsvDiff info（items-weapons.json 当前名：芯片车间/光刻机/刻蚀机/薄膜沉积机/激光划片模组）；
 *   - 每步关键画面截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；持久化已建建筑/模块不回滚，记录 summary.cleanup 残余。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM 建筑件/模块落袋 → enterOwnSettlement → 站自有地块/建筑 → 读 propertyView 账本
 *   RN-1127-0440 在自己的地块安装芯片车间
 *      动作：openBuildPanelByB（真实 KeyB）→ 选空附属槽 left/right → 候选中选 bld_chemlab → 截 00-build-panel.png → 点主按钮安装 → 轮询账本/背包/运行态 → 截 01-installed-chemlab.png → 关面板 → 站芯片车间 panel_<uid> 截 02-building-entry.png
 *      断言：A1-A3 安装成功、账本槽位=bld_chemlab、背包 -1；A4-A7 场景入口 zone/panel/solid 呈现且 basepanel 菜单含 modules
 *   RN-1127-0441 中断后重新安装建筑件
 *      动作：选第二空附属槽 → 打开 build 面板选槽/候选 → 点 inspector preview 动作 → 等面板关闭且 loc.ghost 出现 → 截 03-preview-ghost.png → guard.act 真实 Escape 取消 → 等 ghost 消失 → 截 04-preview-cancelled.png → 再按 B 选同一槽安装 → 轮询落库 → 截 05-reinstalled.png
 *      断言：A8-A11 预览中断建立、ghost 出现后消失、背包建筑件未变；A12-A16 重装落库、背包再 -1、场景入口呈现
 *   RN-1127-0442 安装生产链所需模块
 *      动作：站芯片车间 panel_<uid> → 打开 building 面板 modules 页 → 截 06-modules-panel-before.png → 依次（bench_reactor_1→bench_freezer_1→bench_labtable→lab_scale）双击背包安装并轮询落库 → 每模块截 07-module-<id>.png → 等投影 benches 含四模块 → 截 08-modules-panel-after.png
 *      断言：A17-A20 模块页 data-building-page=modules 有内容无报错、安装后仍为 modules 页；A21-A24 四模块安装成功、账本 parents=芯片车间、背包各扣 1、投影 benches 齐全
 *   Z 收尾：关闭面板 → GM 清理背包未消耗增量至基线（记录 summary.cleanup；持久建筑/模块不回滚）→ attach(steps)+result.json → skippedRows 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition；行级跳过，末尾 skippedRows 由 expect(skippedRows).toEqual([]) 硬断言判失败（禁止 skip 落地））：
 *   - scene：initTestEnv(motel) 失败；进入自有聚落 settlement:<st> 失败；无法站到自有地块/建筑附近（scene：场景/站位）
 *   - input：ensureInput 失败；按 B 土地规划面板未打开；建造/预览按钮/面板双击未命中；建筑修改方案页打不开（input：菜单/按钮/option）
 *   - state：自有地块/住宅无法准备；无空附属槽位；GM 建筑件/模块未落袋；账本不可读；无已安装芯片车间/缺模块件（state：租地/建筑/前置）
 *   - inventory：GM 2×bld_chemlab + 四模块各 1 仅 setup；安装消耗 2 建筑件 + 4 模块（持久资产）；背包多余增量按基线清理
 *
 * 资源预算：持久化建筑 2×芯片车间（left/right 附属槽）+ 4 模块（光刻机/刻蚀机/薄膜沉积机/激光划片模组）；每轮用 GM base_clear_estate 清地产后重租，避免上轮建筑占满附属槽；GM 物品仅 setup 并清理背包残余，超大运动包为持久 setup 装备；不改产品、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-build-panel.png、01-installed-chemlab.png、02-building-entry.png、03-preview-ghost.png、04-preview-cancelled.png、
 *   05-reinstalled.png、06-modules-panel-before.png、07-module-bench_reactor_1.png、07-module-bench_freezer_1.png、
 *   07-module-bench_labtable.png、07-module-lab_scale.png、08-modules-panel-after.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A26，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–5 分钟（initTestEnv 15-35s + rent1/reenter 20-40s + GM 6 件签收 20-60s + 进据点 15-35s + 0440/0441 两套 B/预览/Escape/安装 30-60s + 0442 四模块 30-60s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readInteraction } from "../flows/ui-bridge.mjs";
import { gmRunCommand, gmGrantSupply } from "../flows/gm.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, readBaseRuntime, readInvCounts, giveItemsAndClaim,
  standAtOwnBuilding, openOwnBuildingPanel, readBuildingPanel, readPlotSchemePanel, closeBuildPanel,
  closeBuildingPanel, closeVisiblePanels, tpInsidePlot, cleanupItemBaseline,
} from "../flows/g3-dev-g3-01.mjs";
import {
  CHEMLAB_ID, CHEMLAB_NAME, CHEMLAB_NAME_LEGACY, MODULE_ORDER, readBuildLedger, findOwnChemlab,
  freeAnnexSlots, selectPlotSlot, choosePlotCandidate, openBuildPanelByB, installBuildingViaBuildPanel,
  previewAndCancelPlacement, readModuleInstallState, installModuleViaPanel,
} from "../flows/g3-dev-g3-04.mjs";

const CASE_ID = "ROW-274";
const CASE_IDS = ["RN-1127-0440", "RN-1127-0441", "RN-1127-0442"];
const EXPECTED_SHOTS = [
  "00-build-panel.png", "01-installed-chemlab.png", "02-building-entry.png",
  "03-preview-ghost.png", "04-preview-cancelled.png", "05-reinstalled.png",
  "06-modules-panel-before.png",
  ...MODULE_ORDER.map((m) => `07-module-${m.id}.png`),
  "08-modules-panel-after.png",
];
const MODULE_IDS = MODULE_ORDER.map((m) => m.id);

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-04", rows: {}, gm: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 化学实验室/反应器/冷冻柜/实验台/实验室天平 → 当前产品名 芯片车间(bld_chemlab)/光刻机(bench_reactor_1)/刻蚀机(bench_freezer_1)/薄膜沉积机(bench_labtable)/激光划片模组(lab_scale)（shared/dictionaries/items-weapons.json）。",
    progress: "当前 base.construct 无施工读条；安装前可中断路径为 plotScheme inspector「预览」→ placement.begin 显示 loc.ghost → Escape 取消不扣件（plotScheme.ts:166-175；placement.ts:277-298；input.ts:949-952）。",
    entry: "建筑入口为站在建筑 basepanel 交互点（panel_<uid>）按 E 打开建筑页面菜单（base/index.ts:409-421），非进入室内。",
    modulesTab: "旧 CSV「模块」页 → 当前 buildingPages.ts:4「修改方案」（tab=modules）；chem 设备槽位为 光刻机/刻蚀机/薄膜沉积机（buildingBoard.ts:318-322）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0440~0442｜在自己的地块安装化学实验室 / 中断后重新安装建筑件 / 安装生产链所需模块",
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

test.describe("ROW-274｜地块建造、预览中断与模块安装", () => {
  test("RN-1127-0440~0442｜在自己的地块安装化学实验室 / 中断后重新安装建筑件 / 安装生产链所需模块", async ({ game }, testInfo) => {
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

    const itemIds = [CHEMLAB_ID, ...MODULE_IDS];
    const readBagCapacity = () => page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      return {
        bag: g?.p?.equip?.bag?.id ?? null,
        belt: g?.p?.equip?.belt?.id ?? null,
        cells: g?.p?.inv?.slots?.length ?? 0,
      };
    }).catch(() => ({ bag: null, belt: null, cells: 0 }));
    const baselineCounts = {};
    const panelSectionSummary = (p) => ({
      pageAttr: p?.pageAttr ?? null,
      title: p?.title ?? "",
      hasContent: ((p?.sections?.length ?? 0) > 0) || ((p?.stageTitles?.length ?? 0) > 0),
      stageTitles: p?.stageTitles ?? [],
      sections: (p?.sections ?? []).map((s) => ({
        id: s.id, title: s.title, meta: s.meta,
        tiles: (s.tiles ?? []).map((t) => ({ tile: t.tile, name: t.name, state: t.state, accepts: t.accepts ?? "" })),
      })),
      errors: [
        ...(p?.alerts ?? []),
        ...((p?.paneTexts ?? []).filter((t) => /失败|错误|异常|不存在|已更新|请稍后重试|连接失败|load failed/i.test(String(t)))),
        ...(/fatal|load-error/i.test(String(p?.bodyText ?? "")) ? ["fatal/load-error"] : []),
      ].slice(0, 8),
      emptyText: p?.emptyText ?? "",
      bodySnippet: String(p?.bodyText ?? "").slice(0, 220),
    });

    try {
      // ── S0 前置 ──
      const init = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: CASE_ID });
      addStep(testInfo, "S0 场景前置", init.ok ? "passed" : "failed", `initTestEnv(motel) 就绪=${init.ok ? "是" : "否"} 方式=${init.scene?.how ?? "无"} 原因=${init.reason ?? "无"}`);
      if (!init.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `initTestEnv(motel) 失败：${init.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 环境初始化失败（${init.reason ?? "unknown"}）`);
      }
      // 产品账本里芯片车间持久占用 left/right，重复 run 无法再安装；按产品 GM 清地产后重进构造独立前置
      // （backend/remote/gm.ts:236-245 → admin gm/clear_estate.go:21-84 自动安全离场并清 estate）。
      const clear = await gmRunCommand(page, "base_clear_estate").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary.gm.push({ action: "GM base_clear_estate 清空持久地产/建筑（setup）", ok: clear?.ok === true, data: clear?.data ?? null, error: clear?.error ?? null });
      await page.waitForTimeout(1_000);
      const reInit = await initTestEnv(page, "motel", { force: true, ensureOnFoot: true, testInfo, why: `${CASE_ID}:estate-reset` });
      addStep(testInfo, "S0 重置自有地块", clear?.ok === true && reInit.ok ? "passed" : "failed",
        `GM 清空持久地产=${clear?.ok === true ? "是" : "否"} 重进场景=${reInit.ok ? "是" : "否"} 方式=${reInit.scene?.how ?? "无"} 原因=${clear?.error ?? reInit.reason ?? "无"}`);
      if (!clear?.ok || !reInit.ok) {
        throw new Error(`data-precondition: 清空地产后重进失败（${clear?.error ?? reInit.reason ?? "unknown"}）`);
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
      const invBase = await readInvCounts(page);
      for (const id of itemIds) baselineCounts[id] = invBase[id] ?? 0;
      summary.observed.itemBaseline = baselineCounts;
      // 6 件 2×2 建筑/模块需 24 格 > 默认 16 格背包；按产品 GM maxGear(equip) 装备超大运动包扩容
      // （backend/remote/gm.ts:199-214、server/gamesvr/room.ts:5961-5977、core/inventory.ts:533-535）。
      const capBefore = await readBagCapacity();
      let maxGear = { ok: true, phase: "already", data: null, error: null };
      if (capBefore.bag !== "bag_legendary") {
        maxGear = await gmGrantSupply(page, "maxGear", { equip: true }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      }
      const capAfter = await readBagCapacity();
      summary.gm.push({ action: "GM grantSupply maxGear(equip) 装备超大运动包（setup 扩容）", ok: maxGear?.ok === true, phase: maxGear?.phase ?? null, data: maxGear?.data ?? null, error: maxGear?.error ?? null });
      summary.observed.bagCapacity = { before: capBefore, after: capAfter };
      addStep(testInfo, "S0 扩展背包容量", maxGear?.ok === true && capAfter.bag === "bag_legendary" && capAfter.cells >= 40 ? "passed" : "failed",
        `GM 满装发放=${maxGear?.ok === true ? "是" : "否"} 方式=${maxGear?.phase ?? "grant"} 背包=${capBefore.bag ?? "无"}/${capBefore.cells}格→${capAfter.bag ?? "无"}/${capAfter.cells}格 腰包=${capAfter.belt ?? "无"} 原因=${maxGear?.error ?? "无"}`);
      const wants = [{ id: CHEMLAB_ID, count: 2 }, ...MODULE_ORDER.map((m) => ({ id: m.id, count: 1 }))];
      const give = await giveItemsAndClaim(page, wants, { locId: "motel", summary, timeoutMs: 90_000 });
      const invGiven = await readInvCounts(page);
      summary.observed.itemGranted = Object.fromEntries(itemIds.map((id) => [id, invGiven[id] ?? 0]));
      addStep(testInfo, "S0 准备建筑件与模块", give.ok ? "passed" : "failed",
        `GM 补件成功=${give.ok ? "是" : "否"} 签收方式=${give.phase ?? "无"} 背包=${itemIds.map((id) => `${id}×${invGiven[id] ?? 0}`).join("、")}`);
      if ((invGiven[CHEMLAB_ID] ?? 0) < 1) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `GM 芯片车间建筑件未落袋（背包=${invGiven[CHEMLAB_ID] ?? 0}）`);
        throw new Error( "data-precondition: GM 芯片车间建筑件未落袋");
      }
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const rt0 = await readBaseRuntime(page);
      const homeB = (rt0?.buildings ?? []).find((b) => b.item === "bld_trailer" && b.panel)
        ?? (rt0?.buildings ?? []).find((b) => b.panel) ?? null;
      let positioned = false;
      if (homeB) {
        const standHome = await standAtOwnBuilding(page, { uid: homeB.uid, testInfo, reason: "ROW-274:home-stand" });
        positioned = standHome.ok;
      }
      if (!positioned) {
        const tp = await tpInsidePlot(page, plot, { testInfo, reason: "ROW-274:home-tp" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        positioned = tp.ok === true;
      }
      if (!positioned) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", "无法站到自有地块/建筑附近（交互点/站位未就绪）");
        throw new Error( "data-precondition: 无法站到自有地块/建筑附近");
      }
      const ledger0 = await readBuildLedger(page, plot, { refresh: true });
      if (!ledger0.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", "自有地块账本 propertyView.estate 不可读");
        throw new Error( "data-precondition: 自有地块账本不可读");
      }
      summary.observed.ledger0 = { version: ledger0.version, buildings: ledger0.estate?.buildings ?? {}, parents: ledger0.estate?.parents ?? {}, mine: ledger0.estate?.mine !== false };

      // ── RN-1127-0440 在自己的地块安装芯片车间 ──
      await test.step("RN-1127-0440 在自己的地块安装芯片车间", async () => {
        const rtA = await readBaseRuntime(page);
        const ledgerA = await readBuildLedger(page, plot, { refresh: true });
        if (!ledgerA.ok) { skipRow(testInfo, "RN-1127-0440", "state", "自有地块账本不可读"); return; }
        const free = freeAnnexSlots(rtA, ledgerA.estate);
        const slot = free[0] ?? null;
        const bagBefore = (await readInvCounts(page))[CHEMLAB_ID] ?? 0;
        if (!slot) { skipRow(testInfo, "RN-1127-0440", "state", "自有地块无空附属槽位（left/right 已占用）"); return; }
        if (bagBefore < 1) { skipRow(testInfo, "RN-1127-0440", "state", `背包没有芯片车间建筑件（${CHEMLAB_ID}）`); return; }
        const opened = await openBuildPanelByB(page, { testInfo, reason: "ROW-274:0440" });
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0440", "input", `按 B 打开土地规划面板失败：${opened.reason ?? "unknown"}`); return; }
        const sel = await selectPlotSlot(page, slot, { timeoutMs: 4_000 });
        const chosen = sel.ok ? await choosePlotCandidate(page, CHEMLAB_ID, { timeoutMs: 4_000 }) : { ok: false, panel: sel.panel };
        const panelReady = chosen.panel ?? (await readPlotSchemePanel(page));
        const primaryText = panelReady?.primary?.text ?? "";
        await shot("00-build-panel.png", "自有地块按 B 打开土地规划面板（选附属空槽与安装芯片车间主按钮）");
        const install = await installBuildingViaBuildPanel(page, { plot, slot, id: CHEMLAB_ID, name: CHEMLAB_NAME, testInfo, timeoutMs: 25_000 });
        let rt1 = await readBaseRuntime(page);
        if (install.ok) {
          const waited = await pollUntil(() => readBaseRuntime(page), (r) => {
            const b = (r?.buildings ?? []).find((x) => x.item === CHEMLAB_ID && (x.ledgerSlot === slot || x.slot === slot));
            return Boolean(b && b.zone && b.panel && (b.solids ?? 0) > 0);
          }, { timeoutMs: 15_000, pollMs: 250, label: "ROW-274:0440:runtime", log: false });
          rt1 = waited.value ?? rt1;
        }
        await shot("01-installed-chemlab.png", install.ok ? "安装芯片车间完成后（账本/背包/面板状态）" : "安装芯片车间未完成现场");
        await closeBuildPanel(page, { timeoutMs: 2_500 }).catch(() => undefined);
        const chem = (rt1?.buildings ?? []).find((x) => x.item === CHEMLAB_ID && (x.ledgerSlot === slot || x.slot === slot)) ?? null;
        let entryStand = { ok: false, reason: "no-chem-building" };
        let entryMenu = null;
        if (chem?.uid) {
          entryStand = await standAtOwnBuilding(page, { uid: chem.uid, testInfo, reason: "ROW-274:0440:entry" });
          if (entryStand.ok) {
            entryMenu = await readInteraction(page, entryStand.target.id).catch(() => null);
            await shot("02-building-entry.png", "芯片车间建筑入口（panel_<uid> 交互菜单）");
          }
        }
        const bagAfter = (await readInvCounts(page))[CHEMLAB_ID] ?? 0;
        const entryInfo = {
          hasBuilding: Boolean(chem),
          uid: chem?.uid ?? null,
          hasZone: Boolean(chem?.zone),
          hasPanel: Boolean(chem?.panel),
          solids: chem?.solids ?? 0,
          supportCount: (chem?.planning ? 1 : 0) + (chem?.doors?.length ?? 0) + (chem?.fixtures?.length ?? 0),
          doors: (chem?.doors ?? []).length,
          standOk: entryStand.ok,
          standReason: entryStand.reason ?? null,
          menuOptionIds: (entryMenu?.options ?? []).map((o) => o.id),
          menuOptionTexts: (entryMenu?.options ?? []).map((o) => o.text),
        };
        summary.observed.p0440 = {
          slot, primaryText,
          install: {
            ok: install.ok === true, stage: install.stage ?? null, reason: install.reason ?? null,
            primaryText: install.primaryText ?? "", elapsedMs: install.elapsedMs ?? null, panelClosed: install.panelClosed ?? null,
          },
          after: { slotItem: install.after?.buildings?.[slot] ?? null, buildings: install.after?.buildings ?? {}, parents: install.after?.parents ?? {}, version: install.after?.version ?? null },
          bagBefore, bagAfter, bagDelta: bagAfter - bagBefore,
          entry: entryInfo,
          legacyNameSeen: primaryText.includes(CHEMLAB_NAME_LEGACY),
        };
        summary.observed.chemUid = chem?.uid ?? null;
        summary.observed.chemLedgerSlot = chem?.ledgerSlot ?? slot;
        const o = summary.observed.p0440;
        const rowOk = o.install.ok && o.after.slotItem === CHEMLAB_ID && o.bagDelta === -1
          && entryInfo.hasBuilding && entryInfo.hasZone && entryInfo.hasPanel && entryInfo.solids > 0 && entryInfo.menuOptionIds.includes("modules");
        summary.rows["RN-1127-0440"] = { status: "executed", expected: "按 B 选附属槽安装芯片车间并扣背包建筑件，场景生成可进入建筑", actual: o };
        addStep(testInfo, "RN-1127-0440 安装芯片车间", rowOk ? "passed" : "failed",
          `槽位=${slot} 主按钮=${primaryText || "无"} 安装成功=${o.install.ok ? "是" : "否"} 耗时=${o.install.elapsedMs ?? "无"}ms 账本槽位=${o.after.slotItem ?? "无"} 背包=${bagBefore}→${bagAfter} 入口区域=${entryInfo.hasZone ? "有" : "无"} 面板交互=${entryInfo.hasPanel ? "有" : "无"} 碰撞=${entryInfo.solids} 结构件=${entryInfo.supportCount}`);
      });

      // ── RN-1127-0441 中断后重新安装建筑件 ──
      await test.step("RN-1127-0441 中断后重新安装建筑件", async () => {
        const rtB = await readBaseRuntime(page);
        const ledgerB = await readBuildLedger(page, plot, { refresh: true });
        if (!ledgerB.ok) { skipRow(testInfo, "RN-1127-0441", "state", "自有地块账本不可读"); return; }
        const free2 = freeAnnexSlots(rtB, ledgerB.estate);
        const slot2 = free2[0] ?? null;
        const bagNow = (await readInvCounts(page))[CHEMLAB_ID] ?? 0;
        if (!slot2) { skipRow(testInfo, "RN-1127-0441", "state", "自有地块无第二个空附属槽位用于中断重装"); return; }
        if (bagNow < 1) { skipRow(testInfo, "RN-1127-0441", "state", "背包没有第二件芯片车间建筑件"); return; }
        let ghostShotTaken = false;
        const prev = await previewAndCancelPlacement(page, {
          plot, slot: slot2, id: CHEMLAB_ID, name: CHEMLAB_NAME, testInfo, reason: "ROW-274:0441",
          onGhost: async () => {
            ghostShotTaken = true;
            await shot("03-preview-ghost.png", "预览摆放中断现场（loc.ghost 出现、背包建筑件未扣）");
          },
        });
        if (!prev.ok && ["open", "slot", "candidate", "preview-action", "preview-click", "ghost-on"].includes(prev.stage)) {
          if (!ghostShotTaken) await shot("03-preview-ghost.png", "预览摆放中断未建立现场").catch(() => undefined);
          skipRow(testInfo, "RN-1127-0441", "input", `预览摆放/中断路径未建立（阶段=${prev.stage ?? "无"}）：${prev.reason ?? "unknown"}`);
          return;
        }
        if (!ghostShotTaken) await shot("03-preview-ghost.png", "预览摆放中断现场（ghost 未按预期观察到）");
        await shot("04-preview-cancelled.png", "Escape 取消预览后（ghost 消失、建筑件仍在背包）");
        const cancelInv = await readInvCounts(page);
        const invBefore = prev.invBefore?.[CHEMLAB_ID] ?? bagNow;
        const invDuring = prev.invDuring ? (prev.invDuring[CHEMLAB_ID] ?? 0) : null;
        const invAfter = cancelInv[CHEMLAB_ID] ?? 0;
        const previewOk = prev.ok === true && prev.ghostBefore?.present === true && prev.ghostAfter?.present !== true
          && invBefore === bagNow && invAfter === bagNow && (invDuring === null || invDuring === bagNow);

        const opened2 = await openBuildPanelByB(page, { testInfo, reason: "ROW-274:0441:reinstall" });
        let reinstall = { ok: false, stage: "open", reason: opened2.reason ?? "unknown" };
        if (opened2.ok) {
          reinstall = await installBuildingViaBuildPanel(page, { plot, slot: slot2, id: CHEMLAB_ID, name: CHEMLAB_NAME, testInfo, timeoutMs: 25_000 });
        }
        let rt3 = await readBaseRuntime(page);
        if (reinstall.ok) {
          const waited2 = await pollUntil(() => readBaseRuntime(page), (r) => {
            const b = (r?.buildings ?? []).find((x) => x.item === CHEMLAB_ID && (x.ledgerSlot === slot2 || x.slot === slot2));
            return Boolean(b && b.zone && b.panel && (b.solids ?? 0) > 0);
          }, { timeoutMs: 15_000, pollMs: 250, label: "ROW-274:0441:runtime", log: false });
          rt3 = waited2.value ?? rt3;
        }
        await closeBuildPanel(page, { timeoutMs: 2_500 }).catch(() => undefined);
        const chem2 = (rt3?.buildings ?? []).find((x) => x.item === CHEMLAB_ID && (x.ledgerSlot === slot2 || x.slot === slot2)) ?? null;
        const bagFinal = (await readInvCounts(page))[CHEMLAB_ID] ?? 0;
        await shot("05-reinstalled.png", reinstall.ok ? "中断后重新安装芯片车间到第二附属槽完成" : "中断后重新安装未完成现场");
        summary.observed.p0441 = {
          slot: slot2,
          preview: {
            ok: previewOk, stage: prev.stage ?? null, reason: prev.reason ?? null,
            ghostBeforePresent: prev.ghostBefore?.present === true,
            ghostAfterPresent: prev.ghostAfter?.present === true,
            invBefore, invDuring, invAfter,
            unchanged: invBefore === invAfter && (invDuring === null || invDuring === invBefore),
          },
          reinstall: {
            ok: reinstall.ok === true, stage: reinstall.stage ?? null, reason: reinstall.reason ?? null,
            elapsedMs: reinstall.elapsedMs ?? null,
            after: { slotItem: reinstall.after?.buildings?.[slot2] ?? null, buildings: reinstall.after?.buildings ?? {}, parents: reinstall.after?.parents ?? {} },
          },
          bagBeforeReinstall: invAfter, bagAfterReinstall: bagFinal, reinstallBagDelta: bagFinal - invAfter,
          entry: { uid: chem2?.uid ?? null, hasZone: Boolean(chem2?.zone), hasPanel: Boolean(chem2?.panel), solids: chem2?.solids ?? 0, supportCount: (chem2?.planning ? 1 : 0) + (chem2?.doors?.length ?? 0) + (chem2?.fixtures?.length ?? 0) },
        };
        const o = summary.observed.p0441;
        const rowOk = previewOk && o.reinstall.ok && o.reinstall.after.slotItem === CHEMLAB_ID && o.reinstallBagDelta === -1
          && o.entry.hasZone && o.entry.hasPanel && o.entry.solids > 0;
        summary.rows["RN-1127-0441"] = { status: "executed", expected: "预览摆放中断后建筑件仍在背包，重新安装落库并再扣 1 件", actual: o };
        addStep(testInfo, "RN-1127-0441 预览中断与重装", rowOk ? "passed" : "failed",
          `槽位=${slot2} 预览中断=${previewOk ? "是" : "否"}（ghost 出现=${prev.ghostBefore?.present === true ? "是" : "否"} 取消后消失=${prev.ghostAfter?.present === true ? "否" : "是"} 背包 ${invBefore}→${invDuring ?? "无"}→${invAfter}） 重装=${o.reinstall.ok ? "是" : "否"} 账本槽位=${o.reinstall.after.slotItem ?? "无"} 背包=${invAfter}→${bagFinal} 入口区域=${o.entry.hasZone ? "有" : "无"} 面板交互=${o.entry.hasPanel ? "有" : "无"}`);
      });

      // ── RN-1127-0442 安装生产链所需模块 ──
      await test.step("RN-1127-0442 安装生产链所需模块", async () => {
        const rtC = await readBaseRuntime(page);
        const ledgerC = await readBuildLedger(page, plot, { refresh: true });
        if (!ledgerC.ok) { skipRow(testInfo, "RN-1127-0442", "state", "自有地块账本不可读"); return; }
        const chem3 = findOwnChemlab(rtC, ledgerC.estate);
        if (!chem3) { skipRow(testInfo, "RN-1127-0442", "state", "未找到已安装的芯片车间（bld_chemlab）"); return; }
        const ledgerSlot = chem3.ledgerSlot;
        const invNow = await readInvCounts(page);
        const state0 = await readModuleInstallState(page, plot, ledgerSlot);
        const missingBag = MODULE_ORDER.filter((m) => !(state0.installed?.[m.id]?.installed === true) && (invNow[m.id] ?? 0) < 1).map((m) => m.id);
        if (missingBag.length) { skipRow(testInfo, "RN-1127-0442", "state", `背包缺少模块物品：${missingBag.join("、")}`); return; }
        const openedPanel = await openOwnBuildingPanel(page, { option: "modules", uid: chem3.uid, testInfo, reason: "ROW-274:0442" });
        if (!openedPanel.ok) { skipRow(testInfo, "RN-1127-0442", "input", `芯片车间修改方案页打开失败：${openedPanel.reason ?? "unknown"}`); return; }
        const panelBefore = await readBuildingPanel(page);
        await shot("06-modules-panel-before.png", "芯片车间建筑面板修改方案页（安装模块前）");
        const beforeInfo = { open: panelBefore.open, viewVisible: panelBefore.viewVisible, ...panelSectionSummary(panelBefore) };
        const moduleResults = [];
        for (const m of MODULE_ORDER) {
          const res = await installModuleViaPanel(page, { plot, buildingUid: chem3.uid, ledgerSlot, moduleId: m.id, testInfo, reason: `ROW-274:0442:${m.id}` });
          await shot(`07-module-${m.id}.png`, `安装模块 ${m.name}（旧称${m.legacy}）后`);
          moduleResults.push({
            id: m.id, name: m.name, legacy: m.legacy,
            ok: res.ok === true, via: res.via ?? null, reason: res.reason ?? null,
            entry: res.entry ?? null,
            bagBefore: res.before?.bag ?? null, bagAfter: res.after?.bag ?? null,
            installedBefore: res.before?.installed?.installed === true,
            elapsedMs: res.elapsedMs ?? null,
          });
        }
        let panelAfterRaw = await readBuildingPanel(page);
        if (!(panelAfterRaw.open && panelAfterRaw.pageAttr === "modules")) {
          await openOwnBuildingPanel(page, { option: "modules", uid: chem3.uid, testInfo, reason: "ROW-274:0442:reopen" });
          panelAfterRaw = await readBuildingPanel(page);
        }
        if (moduleResults.every((r) => r.ok)) {
          await pollUntil(() => readBaseRuntime(page), (r) => {
            const b = (r?.buildings ?? []).find((x) => x.ledgerSlot === ledgerSlot);
            return Boolean(b && MODULE_ORDER.every((m) => (b.benches ?? []).some((bn) => bn.item === m.id)));
          }, { timeoutMs: 5_000, pollMs: 250, label: "ROW-274:0442:projection", log: false });
        }
        await shot("08-modules-panel-after.png", "四个模块安装完成后修改方案页");
        const afterInfo = { open: panelAfterRaw.open, viewVisible: panelAfterRaw.viewVisible, ...panelSectionSummary(panelAfterRaw) };
        const stateAfter = await readModuleInstallState(page, plot, ledgerSlot);
        const installedIds = MODULE_ORDER.filter((m) => stateAfter.installed?.[m.id]?.installed === true).map((m) => m.id).sort();
        const projectionMissing = MODULE_ORDER.filter((m) => stateAfter.installed?.[m.id]?.inProjection !== true).map((m) => m.id);
        const bagDeltaOk = moduleResults.every((r) => (r.via === "already-installed" ? true : r.bagAfter === (r.bagBefore ?? 0) - 1));
        const installOkIds = moduleResults.filter((r) => r.ok).map((r) => r.id).sort();
        const panelErrors = [...(afterInfo.errors ?? [])];
        summary.observed.p0442 = {
          buildingUid: chem3.uid, ledgerSlot,
          panelBefore: beforeInfo,
          moduleResults,
          installedIds, installOkIds, bagDeltaOk, projectionMissing,
          after: { estate: { buildings: stateAfter.estate?.buildings ?? {}, parents: stateAfter.estate?.parents ?? {} }, installed: stateAfter.installed, panel: afterInfo },
          panelAfter: afterInfo,
          panelErrors,
        };
        const o = summary.observed.p0442;
        const rowOk = o.panelBefore.pageAttr === "modules" && o.panelBefore.hasContent && panelErrors.length === 0
          && installOkIds.length === 4 && installedIds.length === 4 && bagDeltaOk && projectionMissing.length === 0;
        summary.rows["RN-1127-0442"] = { status: "executed", expected: "模块页可打开，四模块安装落库到芯片车间并扣背包、投影 benches 可见", actual: { panelBefore: { pageAttr: o.panelBefore.pageAttr, hasContent: o.panelBefore.hasContent, stageTitles: o.panelBefore.stageTitles }, installedIds, installOkIds, bagDeltaOk, projectionMissing, panelErrors, moduleResults } };
        addStep(testInfo, "RN-1127-0442 安装四模块", rowOk ? "passed" : "failed",
          `芯片车间=${chem3.uid} 账本槽=${ledgerSlot} 模块页=${o.panelBefore.pageAttr ?? "无"} 有内容=${o.panelBefore.hasContent ? "是" : "否"} 安装成功=${installOkIds.join("/") || "无"} 已落库=${installedIds.join("/") || "无"} 背包扣件=${bagDeltaOk ? "是" : "否"} 投影缺失=${projectionMissing.join("/") || "无"} 报错=${panelErrors.length}`);
      });
    } finally {
      try {
        await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeBuildPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        const left = await closeVisiblePanels(page).catch(() => []);
        const itemCleanups = [];
        const invEnd = await readInvCounts(page);
        for (const id of itemIds) {
          const want = baselineCounts[id] ?? 0;
          const cur = invEnd[id] ?? 0;
          if (cur <= want) { itemCleanups.push({ id, want, current: cur, ok: cur === want, skipped: cur <= want }); continue; }
          const clean = await cleanupItemBaseline(page, id, want, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          itemCleanups.push({ id, want, current: cur, ok: clean.ok === true, reason: clean.reason ?? null, after: clean.after ?? null });
        }
        summary.cleanup = {
          panelsAfterClose: left,
          itemCleanups,
          persistent: { chemlabSlots: [summary.observed.p0440?.slot, summary.observed.p0441?.slot].filter(Boolean), modules: summary.observed.p0442?.installedIds ?? [] },
          note: "GM 建筑件/模块仅 setup，背包多余增量按基线清理；已安装的芯片车间与模块为持久资产不可自动回滚（无 dismantle 清理），每轮用 base_clear_estate 清地产重租；超大运动包为持久 setup 装备",
        };
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const skippedRows = CASE_IDS.filter((id) => summary.rows[id]?.status !== "executed");
    addStep(testInfo, "Z 汇总", skippedRows.length ? "skipped" : "passed", `已执行行=${CASE_IDS.filter((id) => summary.rows[id]?.status === "executed").join("/") || "无"} 跳过=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败

    const obs = summary.observed;
    const p0440 = obs.p0440 ?? {};
    const p0441 = obs.p0441 ?? {};
    const p0442 = obs.p0442 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0440.install?.ok ?? false, `0440 按 B 选附属槽安装芯片车间应成功（阶段=${p0440.install?.stage ?? "无"}；原因=${p0440.install?.reason ?? "无"}；主按钮=${p0440.install?.primaryText ?? "无"}）`).toBe(true); // A1
    expect(p0440.after?.slotItem ?? null, `0440 安装后账本 estate.buildings[${p0440.slot ?? "?"}] 应为 bld_chemlab（实际=${p0440.after?.slotItem ?? "无"}）`).toBe(CHEMLAB_ID); // A2
    expect(p0440.bagDelta ?? 0, "0440 安装后背包芯片车间建筑件应 -1").toBe(-1); // A3
    expect(p0440.entry?.hasZone ?? false, "0440 芯片车间应在场景挂载 zone（id=uid）").toBe(true); // A4
    expect(p0440.entry?.hasPanel ?? false, "0440 芯片车间应存在 basepanel 交互点 panel_<uid>").toBe(true); // A5
    expect(p0440.entry?.solids ?? 0, "0440 芯片车间应生成 base:<uid> 碰撞体").toBeGreaterThan(0); // A6
    expect(p0440.entry?.menuOptionIds ?? [], "0440 芯片车间 basepanel 交互菜单应含 modules（可进入建筑管理/修改方案）").toContain("modules"); // A7
    expect(p0441.preview?.ok ?? false, `0441 预览摆放→Escape 取消中断应成立（阶段=${p0441.preview?.stage ?? "无"}；原因=${p0441.preview?.reason ?? "无"}）`).toBe(true); // A8
    expect(p0441.preview?.ghostBeforePresent ?? false, "0441 点击预览后应出现摆放 ghost（loc.ghost）").toBe(true); // A9
    expect(p0441.preview?.ghostAfterPresent ?? true, "0441 Escape 取消后 ghost 应消失").toBe(false); // A10
    expect(p0441.preview?.unchanged ?? false, "0441 预览中断期间背包建筑件不应被扣减").toBe(true); // A11
    expect(p0441.reinstall?.ok ?? false, `0441 取消后重新安装芯片车间应成功（阶段=${p0441.reinstall?.stage ?? "无"}；原因=${p0441.reinstall?.reason ?? "无"}）`).toBe(true); // A12
    expect(p0441.reinstall?.after?.slotItem ?? null, `0441 重装后账本 estate.buildings[${p0441.slot ?? "?"}] 应为 bld_chemlab（实际=${p0441.reinstall?.after?.slotItem ?? "无"}）`).toBe(CHEMLAB_ID); // A13
    expect(p0441.reinstallBagDelta ?? 0, "0441 重装后背包芯片车间建筑件应再 -1").toBe(-1); // A14
    expect(p0441.entry?.hasZone ?? false, "0441 重装后芯片车间应挂载 zone（id=uid）").toBe(true); // A15
    expect(p0441.entry?.hasPanel ?? false, "0441 重装后芯片车间应存在 basepanel 交互点").toBe(true); // A16
    expect(p0442.panelBefore?.pageAttr ?? null, "0442 芯片车间建筑面板 data-building-page 应为 modules（修改方案）").toBe("modules"); // A17
    expect(p0442.panelBefore?.hasContent ?? false, "0442 修改方案页应有内容（芯片专用设备槽位）非空白").toBe(true); // A18
    expect(p0442.panelAfter?.pageAttr ?? null, "0442 四模块安装后修改方案页仍应为 modules").toBe("modules"); // A19
    expect(p0442.panelErrors ?? ["missing"], "0442 修改方案页不应出现报错/页面异常").toEqual([]); // A20
    expect(p0442.installOkIds ?? [], "0442 四个模块安装流程均应成功（光刻机/刻蚀机/薄膜沉积机/激光划片模组）").toEqual(["bench_freezer_1", "bench_labtable", "bench_reactor_1", "lab_scale"]); // A21
    expect(p0442.installedIds ?? [], "0442 四个模块均应落库到芯片车间 estate.buildings 且 parents=芯片车间").toEqual(["bench_freezer_1", "bench_labtable", "bench_reactor_1", "lab_scale"]); // A22
    expect(p0442.bagDeltaOk ?? false, "0442 非复用模块安装后背包对应模块应各 -1").toBe(true); // A23
    expect(p0442.projectionMissing ?? ["missing"], "0442 芯片车间投影 benches 应含四个已安装模块").toEqual([]); // A24
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A25
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A26
  });
});
