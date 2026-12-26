/**
 * ROW-272 RN-1127-0397/0398/0401｜检查安保、模块、储物、现金、货物页签 / 储物存入一件普通物品后取回 / 储物空时存入1件
 * 一句话目的：进入联机自有据点建筑 basepanel 交互菜单，依次真实打开建筑面板五页签（security 安保 / modules 修改方案 / storage 储物 / cash 热钱 / cargo 货物）确认有内容无空白无报错；在储物页对普通物品 watch 执行存入 1 件→取出 1 件并核对背包/储物权威计数守恒；核对储物存入 1 件后数量+1、已用格+1、剩余容量=N-已用（空基线时=1 件/剩余 N-1）。WI DEV-G3-02 batch=G3。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → ensureOwnPlotAndHome（无自有地块时 GM rent1 setup + reenter）→ GM 补 2 件普通物品 watch 并签收（仅 setup，记录 summary.gm，结束后清理到基线）→ enterOwnSettlement（产品 travel.go，真实 locId=settlement:<st>）；
 *   - 真实交互：站自有建筑 basepanel（运行时 loc.inter，prepareCityLootStand 1.3m）→ ctl.interact 选页签打开 building 面板；储物页先点选「建筑储物」单元（sharedEstates 动作组只在选中后渲染）→ 真实点击 put:watch / take:watch；
 *   - 断言只读权威：backend.economy.propertyView(plot).estate.storage[ledgerSlot].items 计数与 g.p.inv 背包计数守恒；面板 data-building-page / units / actionGroups / cash/cargo 内容与错误摘要；容量 N=storageRows*6（bld_trailer 4*6=24）；
 *   - 旧 CSV 差异只记 info：页签「模块/现金」→ 当前「修改方案/热钱」；「进入建筑内部按 E」→ 当前站建筑 basepanel 交互点按 E 选页签；旧拖拽容器 → 建筑面板「建筑储物」单元+存入/取出动作组；
 *   - 每页/存取前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → GM watch×2 落袋 → enterOwnSettlement → 站自有建筑 basepanel
 *   RN-1127-0397 检查五页签
 *      动作：截 00-building-menu → 依次 openOwnBuildingPanel（use/modules/storage/cash/cargo）→ 每页读面板摘要并截 01-security/02-modules/03-storage/04-cash/05-cargo → 关闭
 *      断言：A1 菜单 id 含 use/modules/storage/cash/cargo；A2 菜单文案=安保/修改方案/储物/热钱/货物；A3 打开页签顺序=security/modules/storage/cash/cargo；A4 各页有内容；A5 无报错页
 *   RN-1127-0398 存入一件普通物品后取回
 *      动作：打开储物页并选中建筑储物单元 → 截 06-storage-before → 点 put:watch 等 propertyView/背包变化 → 截 07-storage-after-put → 点 take:watch 等恢复 → 截 08-storage-after-take
 *      断言：A6-A8 put/take 按钮切换；A9-A12 存入 +1/-1 且守恒；A13-A17 取出 -1/+1、回基线、守恒；A18 无错误 toast
 *   RN-1127-0401 储物存入 1 件
 *      动作：打开储物页选中单元 → 截 09-storage-0401-before → 点 put:watch → 截 10-storage-one → 核对计数/已用格/剩余容量 → 点 take:watch 回取清理
 *      断言：A19-A24 存入成功、watch+1、已用格+1、空基线时 1 件/剩余 N-1、守恒；A25 清理回取成功
 *   Z 收尾：关闭面板 → GM 清理 watch 增量至基线（记录 summary.cleanup）→ attach(steps)+result.json → skippedRows 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition；行级跳过，末尾 skippedRows 由 expect(skippedRows).toEqual([]) 硬断言判失败（禁止 skip 落地））：
 *   - scene：initTestEnv(motel) 失败；进入自有据点 settlement:<st> 失败（scene：场景/travel）
 *   - input：ensureInput 失败；建筑 basepanel 交互站位/菜单未就绪；储物页打开失败（input：菜单/站位/option）
 *   - state：自有地块/住宅无法准备或无自有建筑；GM watch 未落袋；建筑储物单元不可用/储物已满/未知建筑容量（state：租地/建筑/前置）
 *   - inventory：GM 补 2 件 watch 仅 setup，结束后清理回基线（记录 summary.cleanup）
 *
 * 资源预算：GM watch×2（cleanup 回收至基线）；持久化自有地块/住宅仅首次 GM rent1；不消耗建筑/模块；不改产品、不发起平台跑测。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-building-menu.png、01-security.png、02-modules.png、03-storage.png、04-cash.png、05-cargo.png、
 *   06-storage-before.png、07-storage-after-put.png、08-storage-after-take.png、09-storage-0401-before.png、10-storage-one.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A27，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–4 分钟（initTestEnv 15-35s + rent1/reenter 20-40s + GM 签收 10-40s + 进据点 15-35s + 五页/存取/截图 60-90s；test.setTimeout 600s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { readInteraction } from "../flows/ui-bridge.mjs";
import { readMenuPrompt } from "../flows/multi-option.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, readBaseRuntime, readInvCounts, giveItemsAndClaim,
  readPropertyView, storageOf, storageUsedSlots, standAtOwnBuilding, readBuildingPanel,
  closeBuildingPanel, closeVisiblePanels, cleanupItemBaseline, readUiSnapshot, openOwnBuildingPanel,
} from "../flows/g3-dev-g3-01.mjs";
import {
  TAB_PAGES, STORAGE_ITEM, STORAGE_STACK, tabHasContent, tabErrorSummary,
  storageUiSummary, selectStorageUnit, depositItemViaStorageTab, takeItemViaStorageTab, storageCapFor,
} from "../flows/g3-dev-g3-02.mjs";

const CASE_ID = "ROW-272";
const CASE_IDS = ["RN-1127-0397", "RN-1127-0398", "RN-1127-0401"];
const EXPECTED_SHOTS = [
  "00-building-menu.png", "01-security.png", "02-modules.png", "03-storage.png", "04-cash.png", "05-cargo.png",
  "06-storage-before.png", "07-storage-after-put.png", "08-storage-after-take.png",
  "09-storage-0401-before.png", "10-storage-one.png",
];
const TAB_SHOT = { security: "01-security.png", modules: "02-modules.png", storage: "03-storage.png", cash: "04-cash.png", cargo: "05-cargo.png" };

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-02", rows: {}, gm: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    pages: "旧 CSV「模块/现金」→ 当前 buildingPages.ts:2-8 为「修改方案/热钱」；五页签 tab=security/modules/storage/cash/cargo。",
    entry: "旧 CSV「进入建筑内部按 E 打开建筑面板」→ 当前源码站在建筑 basepanel 交互点（panel_<uid>）按 E 打开世界菜单选择页签（base/index.ts:409-421；placement.ts:333）。",
    storageUi: "旧拖拽容器 → sharedEstates 建筑面板「建筑储物」单元 + 存入/取出动作组（baseBuilding.ts:490-505 put:<item>/take:<item>）。",
    capacity: "储物容量 N=storageRows*CFG.slotsPerRow=4*6=24（items-weapons.json bld_trailer storageRows=4；config.ts:12）。",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0397/0398/0401｜检查安保、模块、储物、现金、货物页签 / 储物存入一件普通物品后取回 / 储物空时存入1件",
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

test.describe("ROW-272｜建筑面板五页签与储物存取", () => {
  test("RN-1127-0397/0398/0401｜检查安保、模块、储物、现金、货物页签 / 储物存入一件普通物品后取回 / 储物空时存入1件", async ({ game }, testInfo) => {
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
        throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
      }
      const own = await ensureOwnPlotAndHome(page, { summary, testInfo, why: CASE_ID });
      if (!own.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `自有地块/住宅无法准备：${own.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 自有地块/住宅无法准备（${own.reason ?? "unknown"}）`);
      }
      const settlementId = own.state.settlementId;
      const plot = own.state.plotId;
      const invBeforeGrant = await readInvCounts(page);
      watchBaseline = invBeforeGrant[STORAGE_ITEM] ?? 0;
      summary.observed.watchBaseline = watchBaseline;
      const give = await giveItemsAndClaim(page, [{ id: STORAGE_ITEM, count: 2 }], { locId: "motel", summary, timeoutMs: 60_000 });
      const invAfterGrant = await readInvCounts(page);
      addStep(testInfo, "S0 准备普通物品手表", give.ok ? "passed" : "failed", `GM 补 2 件手表并签收成功=${give.ok ? "是" : "否"} 签收方式=${give.phase ?? "无"} 背包现有=${invAfterGrant[STORAGE_ITEM] ?? 0} 基线=${watchBaseline}`);
      if (!give.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `GM 普通物品手表未落袋：${give.reason ?? give.missing?.join(",") ?? "unknown"}`);
        throw new Error( "data-precondition: GM 普通物品手表未落袋");
      }
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const rt = await readBaseRuntime(page);
      const building = (rt?.buildings ?? []).find((b) => b.item === "bld_trailer" && b.panel)
        ?? (rt?.buildings ?? []).find((b) => b.panel) ?? null;
      if (!building) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `自有建筑缺少 basepanel 交互点（建筑数=${(rt?.buildings ?? []).length}）`);
        throw new Error( "data-precondition: 自有建筑缺少 basepanel 交互点");
      }
      const ledgerSlot = building.ledgerSlot ?? building.slot ?? null;
      summary.observed.building = { uid: building.uid, item: building.item, slot: building.slot ?? null, ledgerSlot };
      const menuStand = await standAtOwnBuilding(page, { uid: building.uid, testInfo, reason: "ROW-272:menu" });
      if (!menuStand.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "input", `自有建筑面板交互站位/菜单未就绪：${menuStand.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 自有建筑面板交互站位失败（${menuStand.reason ?? "unknown"}）`);
      }

      // ── RN-1127-0397 检查五页签 ──
      await test.step("RN-1127-0397 检查五页签", async () => {
        const menu = await readInteraction(page, menuStand.target.id);
        const menuPrompt = await pollUntil(() => readMenuPrompt(page), (m) => Boolean(m && (m.open || (m.options ?? []).length > 0)), {
          timeoutMs: 3_000, pollMs: 150, label: "ROW-272:menu-dom", log: false,
        });
        await shot("00-building-menu.png", "自有建筑交互菜单（安保/修改方案/储物/热钱/货物）");
        const optionIds = (menu?.options ?? []).map((o) => o.id);
        const optionTexts = (menu?.options ?? []).map((o) => o.text);
        const tabs = [];
        const problems = [];
        for (const spec of TAB_PAGES) {
          const open = await openOwnBuildingPanel(page, { option: spec.option, uid: building.uid, testInfo, reason: `ROW-272:0397:${spec.tab}` });
          const panel = open.panel ?? (await readBuildingPanel(page));
          const hasContent = tabHasContent(panel);
          const errs = tabErrorSummary(panel);
          const bodyText = panel.bodyText ?? "";
          const fatal = /fatal|load-error|加载失败|页面异常/i.test(bodyText);
          if (!open.ok) problems.push(`页签 ${spec.tab} 未打开：${open.reason ?? "unknown"}`);
          else if (panel.pageAttr !== spec.tab) problems.push(`页签 ${spec.tab} 实际页=${panel.pageAttr ?? "无"}`);
          if (!hasContent) problems.push(`页签 ${spec.tab} 无内容或空白`);
          if (errs.errors.length) problems.push(`页签 ${spec.tab} 报错：${errs.errors.join("；")}`);
          if (fatal) problems.push(`页签 ${spec.tab} 页面异常`);
          tabs.push({
            tab: spec.tab, option: spec.option, open: open.ok, pageAttr: panel.pageAttr ?? "",
            title: panel.title ?? "", eyebrow: panel.eyebrow ?? "", hasContent,
            errors: errs.errors, alerts: errs.alerts, emptyText: errs.emptyText,
            sectionTitles: panel.stageTitles ?? [],
            unitLabels: (panel.units ?? []).map((u) => u.label),
            actionGroupIds: (panel.actionGroups ?? []).map((g) => g.id),
            cashPresent: Boolean(panel.cash?.present), cashText: (panel.cash?.text ?? "").slice(0, 120),
            cargoPresent: Boolean(panel.cargo?.present), cargoText: (panel.cargo?.text ?? "").slice(0, 120),
            bodySnippet: bodyText.slice(0, 160),
          });
          await shot(TAB_SHOT[spec.tab], `建筑面板「${spec.labelNow}」页签`);
          await closeBuildingPanel(page, { timeoutMs: 2_500 });
        }
        const contentTabs = tabs.filter((t) => t.hasContent).map((t) => t.tab);
        const errorTabs = tabs.filter((t) => (t.errors ?? []).length > 0 || /fatal|load-error/i.test(t.bodySnippet ?? "")).map((t) => t.tab);
        summary.observed.p0397 = {
          menuOpenDom: Boolean(menuPrompt.value?.open || (menuPrompt.value?.options ?? []).length > 0),
          menuOptionIds: optionIds,
          menuOptionTexts: optionTexts,
          tabPages: tabs.map((t) => t.pageAttr),
          contentTabs,
          errorTabs,
          tabs,
          problems,
        };
        const rowOk = problems.length === 0 && contentTabs.length === 5 && errorTabs.length === 0;
        summary.rows["RN-1127-0397"] = { status: "executed", expected: "五页签均打开且有内容、无空白页或报错", actual: { optionIds, optionTexts, tabPages: summary.observed.p0397.tabPages, contentTabs, errorTabs, problems } };
        addStep(testInfo, "RN-1127-0397 五页签检查", rowOk ? "passed" : "failed",
          `菜单=${optionIds.join("/") || "无"}（${optionTexts.join("/") || "无"}） 页签=${summary.observed.p0397.tabPages.join("/") || "无"} 有内容=${contentTabs.join("/") || "无"} 报错页=${errorTabs.join("/") || "无"} 问题数=${problems.length}`);
      });

      // ── RN-1127-0398 储物存入一件普通物品后取回 ──
      await test.step("RN-1127-0398 储物存入一件普通物品后取回", async () => {
        const openSt = await openOwnBuildingPanel(page, { option: "storage", uid: building.uid, testInfo, reason: "ROW-272:0398" });
        if (!openSt.ok) { skipRow(testInfo, "RN-1127-0398", "input", `建筑储物页打开失败：${openSt.reason ?? "unknown"}`); return; }
        const unit = await selectStorageUnit(page, "storage");
        const panelU = unit.panel ?? (await readBuildingPanel(page));
        if (!unit.ok || !(panelU.units ?? []).some((u) => u.unit === "storage")) {
          skipRow(testInfo, "RN-1127-0398", "state", `建筑储物单元不可用：${unit.reason ?? "missing"}`);
          return;
        }
        const view0 = await readPropertyView(page, plot);
        const storage0 = storageOf(view0, ledgerSlot);
        const inv0 = await readInvCounts(page);
        const s0 = storage0.items[STORAGE_ITEM] ?? 0;
        const b0 = inv0[STORAGE_ITEM] ?? 0;
        const used0 = storageUsedSlots(storage0.items, STORAGE_STACK);
        const cap = storageCapFor(building.item);
        if (b0 < 1) { skipRow(testInfo, "RN-1127-0398", "state", "背包没有普通物品手表（GM 未落袋）"); return; }
        if (cap !== null && used0 >= cap) { skipRow(testInfo, "RN-1127-0398", "state", `建筑储物已满（${used0}/${cap}）`); return; }
        const uiBefore = storageUiSummary(await readBuildingPanel(page));
        await shot("06-storage-before.png", "储物页存入前（建筑储物单元与存入按钮）");

        const dep = await depositItemViaStorageTab(page, { plot, ledgerSlot, itemId: STORAGE_ITEM, timeoutMs: 10_000 });
        await shot("07-storage-after-put.png", "储物页存入 1 件手表后");
        const uiAfterPut = storageUiSummary(dep.panel ?? (await readBuildingPanel(page)));
        const take = dep.ok
          ? await takeItemViaStorageTab(page, { plot, ledgerSlot, itemId: STORAGE_ITEM, timeoutMs: 10_000 })
          : { ok: false, stage: "skipped-after-deposit-fail", reason: "deposit-failed", before: null, after: null, deltaStorage: 0, deltaBag: 0 };
        await shot("08-storage-after-take.png", "储物页取出 1 件手表后");
        const uiAfterTake = storageUiSummary((take.panel ?? (await readBuildingPanel(page))));
        const afterPut = dep.after ?? { storage: { items: {} }, inv: {} };
        const afterTake = take.after ?? { storage: { items: {} }, inv: {} };
        const storageAfterPut = afterPut.storage.items[STORAGE_ITEM] ?? 0;
        const bagAfterPut = afterPut.inv[STORAGE_ITEM] ?? 0;
        const storageAfterTake = afterTake.storage.items[STORAGE_ITEM] ?? 0;
        const bagAfterTake = afterTake.inv[STORAGE_ITEM] ?? 0;
        const conservedAfterPut = (s0 + b0) === (storageAfterPut + bagAfterPut);
        const conservedAfterTake = (s0 + b0) === (storageAfterTake + bagAfterTake);
        const restored = storageAfterTake === s0 && bagAfterTake === b0;
        const uiSnap = await readUiSnapshot(page);
        const errorToasts = [...(uiSnap.toasts ?? []), ...(uiSnap.alerts ?? [])].filter((t) => /失败|错误|异常|不存在|请稍后重试|操作未确认|不足|已满/.test(String(t)));
        summary.observed.p0398 = {
          baseline: { storageWatch: s0, bagWatch: b0, usedSlots: used0, cap },
          hasPutBefore: Boolean(uiBefore.putWatch),
          hasTakeAfterPut: Boolean(uiAfterPut.takeWatch),
          hasPutAfterTake: Boolean(uiAfterTake.putWatch),
          deposit: { ok: dep.ok === true, stage: dep.stage ?? null, reason: dep.reason ?? null, deltaStorage: dep.deltaStorage ?? null, deltaBag: dep.deltaBag ?? null, click: dep.click?.label ?? null },
          take: { ok: take.ok === true, stage: take.stage ?? null, reason: take.reason ?? null, deltaStorage: take.deltaStorage ?? null, deltaBag: take.deltaBag ?? null, click: take.click?.label ?? null },
          counts: { storageAfterPut, bagAfterPut, storageAfterTake, bagAfterTake },
          conservedAfterPut,
          conservedAfterTake,
          restored,
          errorToasts,
        };
        const o = summary.observed.p0398;
        const rowOk = o.hasPutBefore && o.hasTakeAfterPut && o.hasPutAfterTake && o.deposit.ok && o.take.ok
          && o.deposit.deltaStorage === 1 && o.deposit.deltaBag === -1 && o.take.deltaStorage === -1 && o.take.deltaBag === 1
          && conservedAfterPut && conservedAfterTake && restored && errorToasts.length === 0;
        summary.rows["RN-1127-0398"] = { status: "executed", expected: "存入一件普通物品再取出，背包与储物数量守恒且操作前面板按钮可用", actual: o };
        addStep(testInfo, "RN-1127-0398 存入取出守恒", rowOk ? "passed" : "failed",
          `基线储物=${s0} 背包=${b0} 存入后储物=${storageAfterPut} 背包=${bagAfterPut} 取出后储物=${storageAfterTake} 背包=${bagAfterTake} 守恒=${conservedAfterPut && conservedAfterTake ? "是" : "否"} 回基线=${restored ? "是" : "否"}`);
        await closeBuildingPanel(page, { timeoutMs: 2_500 });
      });

      // ── RN-1127-0401 储物存入 1 件 ──
      await test.step("RN-1127-0401 储物存入 1 件", async () => {
        const openSt = await openOwnBuildingPanel(page, { option: "storage", uid: building.uid, testInfo, reason: "ROW-272:0401" });
        if (!openSt.ok) { skipRow(testInfo, "RN-1127-0401", "input", `建筑储物页打开失败：${openSt.reason ?? "unknown"}`); return; }
        const unit = await selectStorageUnit(page, "storage");
        if (!unit.ok) { skipRow(testInfo, "RN-1127-0401", "state", `建筑储物单元不可用：${unit.reason ?? "missing"}`); return; }
        const view1 = await readPropertyView(page, plot);
        const storage1 = storageOf(view1, ledgerSlot);
        const inv1 = await readInvCounts(page);
        const s1 = storage1.items[STORAGE_ITEM] ?? 0;
        const bag1 = inv1[STORAGE_ITEM] ?? 0;
        const used1 = storageUsedSlots(storage1.items, STORAGE_STACK);
        const cap = storageCapFor(building.item);
        if (cap === null) { skipRow(testInfo, "RN-1127-0401", "state", `未知建筑 ${building.item} 的储物容量`); return; }
        if (used1 >= cap) { skipRow(testInfo, "RN-1127-0401", "state", `建筑储物已满（${used1}/${cap}）`); return; }
        if (bag1 < 1) { skipRow(testInfo, "RN-1127-0401", "state", "背包没有可用于存入的手表"); return; }
        const emptyAtStart = s1 === 0 && used1 === 0;
        await shot("09-storage-0401-before.png", "储物存入前（0401 空储物基线/存量核对）");
        const dep1 = await depositItemViaStorageTab(page, { plot, ledgerSlot, itemId: STORAGE_ITEM, timeoutMs: 10_000 });
        await shot("10-storage-one.png", "储物存入 1 件手表后（数量与剩余容量核对）");
        const after = dep1.after ?? { storage: { items: {} }, inv: {} };
        const watchAfter = after.storage.items[STORAGE_ITEM] ?? 0;
        const bagAfter = after.inv[STORAGE_ITEM] ?? 0;
        const usedAfter = storageUsedSlots(after.storage.items, STORAGE_STACK);
        const remaining = cap - usedAfter;
        const watchDeltaOk = watchAfter === s1 + 1;
        const usedSlotsDeltaOk = usedAfter === used1 + 1;
        const emptyCaseOk = emptyAtStart ? (watchAfter === 1 && usedAfter === 1 && remaining === cap - 1) : true;
        const nonEmptyCaseOk = !emptyAtStart ? (watchAfter === s1 + 1 && usedAfter === used1 + 1 && remaining === cap - usedAfter) : true;
        const conserved = (s1 + bag1) === (watchAfter + bagAfter);
        const takeBack = dep1.ok ? await takeItemViaStorageTab(page, { plot, ledgerSlot, itemId: STORAGE_ITEM, timeoutMs: 10_000 }) : { ok: false, reason: "deposit-failed" };
        const after2 = takeBack.after ?? { storage: { items: {} }, inv: {} };
        const restoredWatch = after2.storage.items[STORAGE_ITEM] ?? 0;
        const restoredBag = after2.inv[STORAGE_ITEM] ?? 0;
        summary.observed.p0401 = {
          buildingItem: building.item, cap, emptyAtStart,
          baseline: { storageWatch: s1, bagWatch: bag1, usedSlots: used1 },
          deposit: { ok: dep1.ok === true, stage: dep1.stage ?? null, reason: dep1.reason ?? null, deltaStorage: dep1.deltaStorage ?? null, deltaBag: dep1.deltaBag ?? null },
          watchAfter, bagAfter, usedAfter, remaining,
          watchDeltaOk, usedSlotsDeltaOk, emptyCaseOk, nonEmptyCaseOk, conserved,
          cleanupTakeOk: takeBack.ok === true,
          cleanupRestored: restoredWatch === s1 && restoredBag === bag1,
          cleanupTakeReason: takeBack.reason ?? null,
        };
        const o = summary.observed.p0401;
        const rowOk = o.deposit.ok && watchDeltaOk && usedSlotsDeltaOk && emptyCaseOk && nonEmptyCaseOk && conserved && o.cleanupTakeOk && o.cleanupRestored;
        summary.rows["RN-1127-0401"] = { status: "executed", expected: "储物存入 1 件后数量=1/基线+1、剩余容量=N-已用（空时 N-1）且守恒", actual: { ...o, usedAfter, remaining } };
        addStep(testInfo, "RN-1127-0401 存入 1 件核对", rowOk ? "passed" : "failed",
          `基线储物=${s1}（空=${emptyAtStart ? "是" : "否"}） 容量=${cap} 存入后储物=${watchAfter} 已用格=${usedAfter} 剩余=${remaining} 空基线核对=${emptyCaseOk ? "是" : "否"} 守恒=${conserved ? "是" : "否"} 清理回取=${o.cleanupTakeOk ? "是" : "否"}`);
        await closeBuildingPanel(page, { timeoutMs: 2_500 });
      });
    } finally {
      try {
        await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        const left = await closeVisiblePanels(page).catch(() => []);
        if (watchBaseline !== null) {
          const clean = await cleanupItemBaseline(page, STORAGE_ITEM, watchBaseline, { summary, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          summary.cleanup = { panelsAfterClose: left, watchBaseline, itemCleanup: clean, note: "GM watch×2 仅 setup，按基线回收；持久化自有地块/住宅不回滚" };
        } else {
          summary.cleanup = { panelsAfterClose: left, note: "未发 GM 物品，无需清理" };
        }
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
    const p0397 = obs.p0397 ?? {};
    const p0398 = obs.p0398 ?? {};
    const p0401 = obs.p0401 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect((p0397.menuOptionIds ?? []).slice().sort(), "建筑交互菜单应含五页签选项 use/modules/storage/cash/cargo").toEqual(["cargo", "cash", "modules", "storage", "use"]); // A1
    expect(p0397.menuOptionTexts ?? [], "建筑交互菜单文案应为 安保/修改方案/储物/热钱/货物").toEqual(["安保", "修改方案", "储物", "热钱", "货物"]); // A2
    expect(p0397.tabPages ?? [], "依次打开的页签 data-building-page 应为 security/modules/storage/cash/cargo").toEqual(["security", "modules", "storage", "cash", "cargo"]); // A3
    expect(p0397.contentTabs ?? [], "五个页签均应有内容非空白").toEqual(["security", "modules", "storage", "cash", "cargo"]); // A4
    expect(p0397.errorTabs ?? ["unknown"], "五页签不应有报错/页面异常").toEqual([]); // A5
    expect(p0398.hasPutBefore ?? false, "储物页选中建筑储物后应出现存入按钮 put:watch").toBe(true); // A6
    expect(p0398.hasTakeAfterPut ?? false, "存入 1 件后储物页应出现取出按钮 take:watch").toBe(true); // A7
    expect(p0398.hasPutAfterTake ?? false, "取出 1 件后背包恢复应重新出现存入按钮 put:watch").toBe(true); // A8
    expect(p0398.deposit?.ok ?? false, `存入 1 件应成功（阶段=${p0398.deposit?.stage ?? "无"}，原因=${p0398.deposit?.reason ?? "无"}）`).toBe(true); // A9
    expect(p0398.deposit?.deltaStorage ?? 0, "存入后建筑储物手表数应 +1").toBe(1); // A10
    expect(p0398.deposit?.deltaBag ?? 0, "存入后背包手表数应 -1").toBe(-1); // A11
    expect(p0398.conservedAfterPut ?? false, "存入后背包+储物手表总量应守恒").toBe(true); // A12
    expect(p0398.take?.ok ?? false, `取出 1 件应成功（阶段=${p0398.take?.stage ?? "无"}，原因=${p0398.take?.reason ?? "无"}）`).toBe(true); // A13
    expect(p0398.take?.deltaStorage ?? 0, "取出后建筑储物手表数应 -1").toBe(-1); // A14
    expect(p0398.take?.deltaBag ?? 0, "取出后背包手表数应 +1").toBe(1); // A15
    expect(p0398.conservedAfterTake ?? false, "取出后背包+储物手表总量应守恒").toBe(true); // A16
    expect(p0398.restored ?? false, "取出后储物与背包手表数应回到操作前基线").toBe(true); // A17
    expect(p0398.errorToasts ?? ["unknown"], "存入/取出过程不应出现错误提示").toEqual([]); // A18
    expect(p0401.deposit?.ok ?? false, `0401 存入 1 件应成功（阶段=${p0401.deposit?.stage ?? "无"}，原因=${p0401.deposit?.reason ?? "无"}）`).toBe(true); // A19
    expect(p0401.watchDeltaOk ?? false, "0401 存入 1 件后储物手表数应 = 基线+1").toBe(true); // A20
    expect(p0401.usedSlotsDeltaOk ?? false, "0401 存入 1 件后已用格数应 = 基线+1").toBe(true); // A21
    expect(p0401.emptyCaseOk ?? false, "0401 空储物基线（或非空基线增量）核对应通过：空时储物=1 件、已用格=1、剩余容量=N-1").toBe(true); // A22
    expect(p0401.nonEmptyCaseOk ?? false, "0401 非空基线时储物=基线+1、已用格=基线+1、剩余容量=N-已用").toBe(true); // A23
    expect(p0401.conserved ?? false, "0401 存入后背包+储物手表总量应守恒").toBe(true); // A24
    expect(p0401.cleanupTakeOk === true && p0401.cleanupRestored === true, `0401 清理回取手表应成功并恢复基线（回取=${p0401.cleanupTakeOk ?? false}，恢复=${p0401.cleanupRestored ?? false}）`).toBe(true); // A25
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A26
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A27
  });
});
