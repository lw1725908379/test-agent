/**
 * ROW-278 RN-1127-0453/0455/0456｜先取消后重新确认出售一件成品 / 货仓仅有一件成品时出售 / 多件货物中出售一件
 * 一句话目的：在联机自有据点默认场景（remote/sharedEstates）走产品真实 UI：走私船坞（salescenter）销售面板「寄存架」成品 `drugs_bag_1` 的报价与单件出售，验证：① 0456 寄存架有多件同类成品（初始 3 件）时选中 tile 报价可见（名称/×3 数量/单价 $38,500/主按钮「出售 成熟新制芯片 $38,500」），单击主按钮仅结算 1 件：寄存架 3→2、热钱 +38500（=round(35000×1.1)）、其余寄存货物不变、无确认弹窗；② 0453 再核对一次报价，点击前等待后库存/热钱完全不变（替代旧「取消」语义），单击后仅出售 1 件：2→1、热钱 +38500、其余不变；③ 0455 先确保寄存架成品总件数=1（必要时经同一销售 UI 逐个出售多余成品，记 preTrim），选中报价后单击出售：该成品 0 件、成品总件数 0、热钱 +38500；收尾记录总 cashDelta 与寄存架残余。WI DEV-G3-08 batch=G3。
 *
 * 口径变更（2026-12-18 源码核对 + team-lead 确认方案 A；详见 summary.notes / assert.json notes / gap-plan §8）：
 *   - 旧 gap-plan 的「走私船坞出售建筑货仓（bay:<uid>:<id>）+ confirmDialog 取消/确认」路径在 remote/sharedEstates 不可达：
 *     ui/panels/baseSales.ts:204 的 bay 出售区被 estateAccess(g).canInspectLocalStock 门禁，backend/sceneAccess.ts:51-58 该值为 !g.remote；
 *     ui-mobile/panels/baseSales.ts:230 同样 !sharedEstates 隐藏；game/server/gamesvr/estates.ts projectEstates/newBuilding 不把 economy
 *     storage.freight 灌入 runtime b.cargoBay（game/server 无 cargoBay 引用）；redname-server economy 无 sell freight RPC。
 *   - CSV QA-28 上下文（0459 搬出再搬回/0460 寄存上限 100/0461 寄存上限）指向销售面板「寄存架」（EXCHANGE_CAPACITY=100）；
 *     当前源码 ui/panels/baseSales.ts:155-178 寄存架 tile 主按钮「出售 <name> $price」单击直接 `base.exchangeTake {sell:true}`，无 confirmDialog/取消
 *     （confirmDialog「出售建筑货仓货物」仅本地建筑货仓路径，remote 不展示）。
 *   - 因此按当前产品源码口径适配：0453 旧「取消→确认」替换为「点击前报价可见且库存/现金不变」+ 一次出售对账；旧取消/确认差异记 legacyCsvDiff info，不伪造取消框、不放宽守恒与金额断言。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome（出售需本据点居民）→ enterOwnSettlement → GM 营地物资 camp1:only:drugs_bag_1×3 直接入本据点走私船坞寄存架（setup；记录基线）→ 站销售终端打开 salescenter 面板；
 *   - 全程真实 UI：选 `stock:drugs_bag_1` tile → 读面板 tile（name/badge/state）+ 检查器（寄存 n 件 · 每件售价）+ 主按钮报价 → 单击主按钮出售（base.exchangeTake sell:true）→ 轮询寄存架库存与随身热钱（g.p.cash）权威变化；
 *   - 执行顺序 0456（多件售 1，3→2）→ 0453（报价不变+售 1，2→1）→ 0455（先保证仅剩 1 件，必要时 preTrim，再售出 1→0），保证每行前置严格满足；
 *   - 硬断言只读权威：exchange 寄存架库存（settlementExchangeState/exchangeCargo）、g.p.cash、销售面板 DOM（tile/检查器/主按钮/无 confirmDialog）；金额按字典价 round(price×1.1)=38500 实算；g.act 回执不作为结算依据；
 *   - 旧 CSV 差异记 summary.legacyCsvDiff info（cancelAction/confirmAction/buildingCargoSale/names）；
 *   - 每步前后成对截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；无红名/无刷敌/无开柜，不需要 god-guard；finally 关面板 + 截 99-restored + 记录残余。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/自有地块住宅 → enterOwnSettlement → GM camp1 drugs_bag_1×3 入寄存架（校验库存 +3）→ 打开销售面板 → 截 00-stock-ready.png
 *   RN-1127-0456 多件货物中出售一件（3→2）
 *      动作：读基线 → 选 stock:drugs_bag_1 → 读报价(名称/×3/单价/主按钮) 截 01-sell-multi-selected.png → 复核点击前未变化 → 单击主按钮出售 → 轮询寄存架-1、热钱+38500 → 截 02-sell-multi-done.png
 *      断言：A1-A10 前置≥2 件、报价可见、badge ×3、主按钮含金额、点击成功、商品-1、热钱+38500、其余货物不变、无 confirmDialog、无问题
 *   RN-1127-0453 先取消后重新确认出售一件成品（按源码口径：点击前不变 + 一次出售，2→1）
 *      动作：读基线（应有 2 件）→ 选 stock:drugs_bag_1 → 读报价 + confirmDialog 不存在 截 03-sell-quote-before.png → 等 700ms 复核库存/热钱完全不变 → 单击主按钮出售 → 轮询寄存架-1、热钱+38500 → 截 04-sell-confirmed.png
 *      断言：A11-A19 前置成品≥1、目标 drugs_bag_1、报价可见、报价阶段状态不变、点击成功、商品-1、热钱+38500、其余不变、无问题
 *   RN-1127-0455 货仓仅有一件成品时出售（1→0）
 *      动作：读寄存架成品分布（>1 时经同一 UI 逐个出售多余成品，记 preTrim，条件截 04b-sell-trim-done.png）→ 校验成品总件数=1 → 选该 stock 成品 → 读报价 截 05-sell-single-quote.png → 单击主按钮出售 → 轮询该成品 0 件且成品总件数 0、热钱+38500 → 截 06-sell-single-done.png
 *      断言：A20-A25 出售前成品总件数=1、报价可见、目标 drugs_bag_1、出售后成品总件数=0、热钱+38500、无问题
 *   Z 收尾（finally）：关 sales/building 面板 → 记录寄存架残余/总 cashDelta/三行结果 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败或无法站到走私船坞销售终端（scene：场景/站位）
 *   - input：ensureInput 失败、销售面板/tile/主按钮未命中（input：菜单/按钮/option）
 *   - state：自有地块/住宅无法准备（GM rent1 租地未同步）、GM camp1 货物未入库、寄存架无成品/不足、出售权限未满足（state：一次性前置/租地）
 *   - inventory：GM setup 货物 drugs_bag_1×3 通过产品出售消耗（现金为持久收益，记 summary.cleanup.cashDelta）；不改产品、不提交/push、不发起平台跑测
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-stock-ready.png、01-sell-multi-selected.png、02-sell-multi-done.png、03-sell-quote-before.png、
 *   04-sell-confirmed.png、05-sell-single-quote.png、06-sell-single-done.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A27，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 2–4 分钟（env/自有地块/进据点 ~40-70s + GM 物资同步 ~5s + 三行选 tile/报价/出售/轮询 ~30-45s + 截图；test.setTimeout 480s）。
 * 资源预算：GM 仅 setup 自有地块/住宅（ensureOwnPlotAndHome/enterOwnSettlement）与营地物资 camp1:only:drugs_bag_1×3 入寄存架；三行出售经产品 UI 消耗寄存架成品（preTrim 冗余成品亦经同一 UI 出售），现金为持久收益记 summary.cleanup.cashDelta；无红名/无刷敌/无锁血需求（不需要 god-guard）；收尾关面板 + 截 99-restored + 记录残余；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { ensureOwnPlotAndHome, enterOwnSettlement } from "../flows/g3-dev-g3-01.mjs";
import {
  PRODUCE_CARGO, salePriceOf, cargoPriceOf, supplyCargoToExchange, readExchangeStock,
  openSalescenter, readSalesPanel, selectSalesTile, clickSalesPrimary, readConfirmDialog,
  readAccountAssets, closeSalesPanel, closeAllG3Panels,
} from "../flows/g3-dev-g3-05.mjs";

const CASE_ID = "ROW-278";
const CASE_IDS = ["RN-1127-0453", "RN-1127-0455", "RN-1127-0456"];
const ITEM = "drugs_bag_1";
const SUPPLY_COUNT = 3;
const FINISHED_RE = /^drugs_bag_[123]$/;
const EXPECTED_SHOTS = [
  "00-stock-ready.png", "01-sell-multi-selected.png", "02-sell-multi-done.png", "03-sell-quote-before.png",
  "04-sell-confirmed.png", "05-sell-single-quote.png", "06-sell-single-done.png", "99-restored.png",
];
const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));
const moneyText = (n) => "$" + Math.round(Math.abs(Number(n) || 0)).toLocaleString("en-US");
const finishedEntries = (counts) => Object.entries(counts ?? {})
  .filter(([id, n]) => FINISHED_RE.test(id) && (Number(n) || 0) > 0)
  .map(([id, n]) => ({ id, count: Number(n) || 0 }));
const finishedTotalOf = (counts) => finishedEntries(counts).reduce((n, x) => n + x.count, 0);
const otherCountsEqual = (beforeCounts, afterCounts, excludeId) => {
  const b = { ...(beforeCounts ?? {}) };
  const a = { ...(afterCounts ?? {}) };
  delete b[excludeId];
  delete a[excludeId];
  return JSON.stringify(sortedObj(b)) === JSON.stringify(sortedObj(a));
};

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-08", rows: {}, gm: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 成品/粉末袋 → 当前 新制芯片 drugs_bag_1（成熟）/drugs_bag_2（进阶）/drugs_bag_3（顶级）（shared/dictionaries/items-weapons.json；单价 35000，聚落居民售价 round(35000×1.1)=38500）。",
    cancelAction: "RN-1127-0453「核对名称、数量、金额后选择取消」：当前产品 remote/sharedEstates 销售面板寄存架 tile 出售为单击主按钮直接 base.exchangeTake{sell:true}（ui/panels/baseSales.ts:155-178），无 confirmDialog/取消按钮（i18n 仍留未用 key「确认出售」）；spec 以「点击前报价/检查器可见且等待后库存与热钱完全不变」替代取消，再单击出售对账，不伪造取消框。",
    buildingCargoSale: "旧 gap-plan 的建筑货仓出售（bay:<uid>:<id> + confirmDialog「出售建筑货仓货物」）在 remote/sharedEstates 不可达：ui/panels/baseSales.ts:204 受 estateAccess(g).canInspectLocalStock 门禁（backend/sceneAccess.ts:51-58 = !g.remote）；ui-mobile/panels/baseSales.ts:230 同样 !sharedEstates 隐藏；game/server/gamesvr/estates.ts projectEstates 不把 economy freight 写入 runtime cargoBay（game/server 无 cargoBay 引用）；redname-server economy 无 sell freight RPC。CSV QA-28 上下文（0459 搬出搬回/0460 寄存上限 100）指向寄存架，经 team-lead 确认改测寄存架。",
  },
  notes: [
    "源码证据（redname @ e33eb722bb 只读）：remote/sharedEstates 下销售面板只显示寄存架 stock:<id> 与背包产成品 inv:*，不显示建筑货仓 bay:<uid>:<id>（baseSales.ts:204 + sceneAccess.ts:51-58）。",
    "寄存架出售为单击直售：baseSales.ts:169-178 primary「出售 <name> <money>」→ base.exchangeTake{sell:true} → settlementMarket/exchange.ts:139-146 removeExchangeCargo + collectGeneratedCash(saleCargoPrice(id)) → 背包热钱；无 confirmDialog/取消（confirmDialog 仅本地建筑货仓路径 baseSales.ts:219-228）。",
    "game/server/gamesvr/estates.ts projectEstates/newBuilding 不灌入 b.cargoBay、redname-server economy 无 sell freight RPC：建筑货仓出售在联机环境不可达/会返「货物不存在」，故 0453/0455/0456 按 team-lead 确认方案 A 以寄存架（走私船坞货仓，容量 100）为准。",
    "若实测寄存架出售后热钱/库存未同步或金额不符，保留失败截图与权威读回证据，按产品缺陷/needs-human 记录，不改断言。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0453/0455/0456｜先取消后重新确认出售一件成品 / 货仓仅有一件成品时出售 / 多件货物中出售一件",
      module: "基地经营与黑市劫案",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
      notes: summary.notes,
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

test.describe("ROW-278｜走私船坞寄存架成品出售", () => {
  test("RN-1127-0453/0455/0456｜先取消后重新确认出售一件成品 / 货仓仅有一件成品时出售 / 多件货物中出售一件", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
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

    let settlementId = null;
    let supplied = null;

    try {
      // ── S0 前置：env → 自有地块/住宅 → 进自有聚落 → GM 落架 3 件成品 ──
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
      settlementId = own.state.settlementId;
      summary.observed.entry = { settlementId, plotId: own.state.plotId };
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const stockBeforeGM = await readExchangeStock(page, settlementId, ITEM);
      summary.observed.stockBeforeGM = { ok: stockBeforeGM.ok, counts: stockBeforeGM.counts, itemCount: Number(stockBeforeGM.target ?? 0) };
      supplied = await supplyCargoToExchange(page, settlementId, ITEM, SUPPLY_COUNT, { summary, testInfo, why: CASE_ID });
      summary.observed.supply = { ok: supplied.ok, given: supplied.given ?? 0, target: supplied.after?.target ?? null, counts: supplied.after?.counts ?? null, reason: supplied.reason ?? null, depot: supplied.depot ?? null, depotId: supplied.depotId ?? null };
      if (!supplied.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "state", `GM camp1 ${ITEM} 未入寄存架：${supplied.reason ?? "unknown"}`);
        throw new Error( `data-precondition: GM 货物未入库（${supplied.reason ?? "unknown"}）`);
      }
      const opened = await openSalescenter(page, { testInfo, reason: "ROW-278:sales-open" });
      if (!opened.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "input", `打开走私船坞销售面板失败（阶段=${opened.stage ?? "无"}）：${opened.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 销售面板未打开（${opened.reason ?? "unknown"}）`);
      }
      const tileWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === `stock:${ITEM}`)), {
        timeoutMs: 8_000, pollMs: 250, label: "ROW-278:stock-tile", log: false,
      });
      const panel0 = tileWait.value ?? (await readSalesPanel(page));
      summary.observed.panel0 = { open: panel0.open, viewVisible: panel0.viewVisible, title: panel0.title, stockTiles: (panel0.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })), allTiles: (panel0.tiles ?? []).map((t) => t.tile), sections: (panel0.sections ?? []).map((s) => ({ id: s.id, title: s.title, tiles: s.tiles })) };
      if (!tileWait.ok) {
        const why = `销售面板未出现寄存架成品 tile（stock:${ITEM}；tiles=${(panel0.tiles ?? []).map((t) => t.tile).join("/") || "无"}）`;
        for (const id of CASE_IDS) skipRow(testInfo, id, "input", why);
        throw new Error( `data-precondition: ${why}`);
      }
      await shot("00-stock-ready.png", "GM 落架后打开走私船坞销售面板（寄存架含 drugs_bag_1×3，出售区/寄存架布局）");

      // ── 通用读取/报价/出售 helper（仅本 spec 使用） ──
      const readSaleSnapshot = async (focusId = ITEM) => {
        const [ex, assets] = await Promise.all([readExchangeStock(page, settlementId, focusId), readAccountAssets(page)]);
        return {
          ok: ex.ok === true && assets?.ok === true,
          counts: ex.counts ?? {},
          listLen: (ex.list ?? []).length,
          itemCount: Number((ex.counts ?? {})[focusId] ?? 0),
          cash: Number(assets?.cash ?? 0),
          identity: assets?.identity ?? null,
          vehicleUid: assets?.vehicleUid ?? null,
        };
      };
      const readQuoteFor = async (tileKey, itemId, price, countBefore) => {
        const panel = await readSalesPanel(page);
        const tile = (panel.tiles ?? []).find((t) => t.tile === tileKey) ?? null;
        const expectedName = PRODUCE_CARGO[itemId] ?? null;
        const priceStr = moneyText(price);
        const hasPrice = (s) => String(s ?? "").includes(priceStr);
        const primaryText = String(panel.primary?.text ?? "");
        const tileState = String(tile?.state ?? "");
        const inspTitle = String(panel.inspector?.title ?? "");
        const inspState = String(panel.inspector?.state ?? "");
        const expectedBadge = countBefore > 1 ? `×${countBefore}` : null;
        const badgeOk = countBefore > 1 ? String(tile?.badge ?? "") === expectedBadge : (String(tile?.badge ?? "") === "" || String(tile?.badge ?? "") === "×1");
        const nameOk = Boolean(tile && (!expectedName || String(tile.name ?? "").includes(expectedName)));
        const primaryUsable = Boolean(panel.primary?.visible && panel.primary?.disabled === false);
        const quote = {
          tileFound: Boolean(tile), tileName: tile?.name ?? "", tileBadge: tile?.badge ?? "", tileState, tilePicked: Boolean(tile?.picked),
          expectedName, expectedBadge, nameOk, badgeOk,
          inspectorTitle: inspTitle, inspectorState: inspState,
          primaryText, primaryVisible: Boolean(panel.primary?.visible), primaryDisabled: panel.primary?.disabled ?? null,
          priceStr, primaryHasPrice: hasPrice(primaryText), tileStateHasPrice: hasPrice(tileState),
          inspectorHasPrice: inspState ? hasPrice(inspState) || inspState.includes(String(price)) : null,
          bodySnippet: String(panel.bodyText ?? "").slice(0, 220),
        };
        quote.visible = quote.tileFound && quote.nameOk && quote.badgeOk && quote.tilePicked && primaryUsable
          && /出售/.test(primaryText) && quote.primaryHasPrice && quote.tileStateHasPrice
          && (inspState ? Boolean(quote.inspectorHasPrice) : true);
        return quote;
      };

      // ── RN-1127-0456 多件货物中出售一件（先做以保证多件同类成品；3→2） ──
      await test.step("RN-1127-0456 多件货物中出售一件", async () => {
        const problems = [];
        const tileKey = `stock:${ITEM}`;
        const snap0 = await readSaleSnapshot(ITEM);
        const price = salePriceOf(ITEM);
        const dictPrice = cargoPriceOf(ITEM);
        if (!(snap0.itemCount >= 2)) {
          skipRow(testInfo, "RN-1127-0456", "state", `寄存架同类成品不足 2 件（${ITEM}=${snap0.itemCount}），无法验证多件中出售一件`);
          return;
        }
        const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
        if (!sel.ok) { skipRow(testInfo, "RN-1127-0456", "input", `选中寄存架成品 ${tileKey} 失败：${sel.reason ?? "unknown"}`); return; }
        const quote = await readQuoteFor(tileKey, ITEM, price, snap0.itemCount);
        const dialogBefore = await readConfirmDialog(page);
        await shot("01-sell-multi-selected.png", "0456 选中寄存架同类成品（tile 名称/×3 数量/单价 + 检查器 + 主按钮报价，尚未点击）");
        await page.waitForTimeout(300).catch(() => undefined);
        const beforeClick = await readSaleSnapshot(ITEM);
        const quoteOnlyUnchanged = beforeClick.itemCount === snap0.itemCount && beforeClick.cash === snap0.cash && JSON.stringify(sortedObj(beforeClick.counts)) === JSON.stringify(sortedObj(snap0.counts));
        const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
        let finalSnap = null;
        let dialogAfter = null;
        let panelAfter = null;
        if (click.ok) {
          const settled = await pollUntil(() => readSaleSnapshot(ITEM), (s) => s.ok && s.itemCount === snap0.itemCount - 1 && s.cash === snap0.cash + price, { timeoutMs: 10_000, pollMs: 220, label: "ROW-278:0456:sold", log: false });
          finalSnap = settled.value ?? (await readSaleSnapshot(ITEM));
          await page.waitForTimeout(500).catch(() => undefined);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("02-sell-multi-done.png", "0456 多件成品中出售一件完成（寄存架 -1 件、热钱 +$38,500）");
        } else {
          finalSnap = await readSaleSnapshot(ITEM);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("02-sell-multi-done.png", "0456 单击出售主按钮失败后的现场（保留证据）");
        }
        const itemDelta = finalSnap.itemCount - snap0.itemCount;
        const cashDelta = finalSnap.cash - snap0.cash;
        const otherUnchanged = otherCountsEqual(snap0.counts, finalSnap.counts, ITEM);
        const dialogAbsent = dialogBefore.open === false && dialogAfter.open === false;
        if (!quote.visible) problems.push(`quote-not-visible:${JSON.stringify({ nameOk: quote.nameOk, badgeOk: quote.badgeOk, picked: quote.tilePicked, primary: quote.primaryText, primaryHasPrice: quote.primaryHasPrice, tileStateHasPrice: quote.tileStateHasPrice })}`);
        if (!quoteOnlyUnchanged) problems.push(`quote-only-changed:${snap0.itemCount}/${snap0.cash}->${beforeClick.itemCount}/${beforeClick.cash}`);
        if (!click.ok) problems.push(`click:${click.reason ?? "failed"}`);
        if (itemDelta !== -1) problems.push(`item-delta:${itemDelta}`);
        if (cashDelta !== price) problems.push(`cash-delta:${cashDelta}(expect ${price})`);
        if (!otherUnchanged) problems.push(`other-stock-changed:${JSON.stringify(snap0.counts)}->${JSON.stringify(finalSnap.counts)}`);
        if (!dialogAbsent) problems.push("unexpected-confirm-dialog");
        summary.observed.p0456 = {
          attempted: true, targetId: ITEM, dictPrice, price, priceStr: moneyText(price),
          baseline: { counts: snap0.counts, itemCount: snap0.itemCount, listLen: snap0.listLen, cash: snap0.cash },
          quote, dialogBefore: dialogBefore.open, quoteOnlyUnchanged,
          sell: { clicked: click.ok, clickText: click.text ?? null, reason: click.reason ?? null },
          after: {
            counts: finalSnap.counts, itemCount: finalSnap.itemCount, listLen: finalSnap.listLen, cash: finalSnap.cash,
            itemDelta, cashDelta, otherUnchanged, dialogAfter: dialogAfter.open,
            panelStockTiles: (panelAfter?.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })),
          },
          problems,
          legacyCsvDiff: "多件中出售一件：当前寄存架单击主按钮直接结算 1 件（无确认弹窗），按 1 件售价 round(35000×1.1)=38500 入热钱。",
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0456"] = { status: "executed", expected: "多件同类成品中出售一件：报价可见（名称/数量/金额），出售后仅 -1 件、热钱 +38500、其余货物不变", actual: summary.observed.p0456 };
        addStep(testInfo, "RN-1127-0456 多件货物中出售一件", rowOk ? "passed" : "failed",
          `寄存架 ${ITEM} ${snap0.itemCount} 件 现金=${snap0.cash} 报价=${quote.visible ? "可见" : "不可见"}(tile=${quote.tileName} badge=${quote.tileBadge} state=${quote.tileState} primary=${quote.primaryText}) 点击前不变=${quoteOnlyUnchanged ? "是" : "否"} 出售=${click.ok ? "已点击" : `失败(${click.reason})`} 寄存架→${finalSnap.itemCount} 热钱变化=${cashDelta}(期望 ${price}) 其余不变=${otherUnchanged ? "是" : "否"} 确认弹窗=${dialogAbsent ? "无" : "出现"} 问题=${problems.length}`);
      });

      // ── RN-1127-0453 先取消后重新确认出售一件成品（按当前源码口径：点击前报价不变 + 一次出售；2→1） ──
      await test.step("RN-1127-0453 先取消后重新确认出售一件成品", async () => {
        const problems = [];
        const tileKey = `stock:${ITEM}`;
        const snap0 = await readSaleSnapshot(ITEM);
        const price = salePriceOf(ITEM);
        const finishedBefore = finishedTotalOf(snap0.counts);
        if (!(finishedBefore >= 1) || snap0.itemCount < 1) {
          skipRow(testInfo, "RN-1127-0453", "state", `寄存架无 ${ITEM} 成品可核对出售（成品总件数=${finishedBefore}，${ITEM}=${snap0.itemCount}）`);
          return;
        }
        const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
        if (!sel.ok) { skipRow(testInfo, "RN-1127-0453", "input", `选中寄存架成品 ${tileKey} 失败：${sel.reason ?? "unknown"}`); return; }
        const quote = await readQuoteFor(tileKey, ITEM, price, snap0.itemCount);
        const dialogBefore = await readConfirmDialog(page);
        await shot("03-sell-quote-before.png", "0453 核对报价（名称/数量/金额；当前产品无 cancel/confirm 弹窗）");
        // 替代旧「选择取消」：不点击，等待后复核库存/热钱/面板均未变化（无 confirmDialog 出现）
        await page.waitForTimeout(700).catch(() => undefined);
        const afterQuoteWait = await readSaleSnapshot(ITEM);
        const dialogStillClosed = await readConfirmDialog(page);
        const quoteOnlyUnchanged = afterQuoteWait.itemCount === snap0.itemCount && afterQuoteWait.cash === snap0.cash
          && JSON.stringify(sortedObj(afterQuoteWait.counts)) === JSON.stringify(sortedObj(snap0.counts))
          && dialogBefore.open === false && dialogStillClosed.open === false;
        const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
        let finalSnap = null;
        let dialogAfter = null;
        let panelAfter = null;
        if (click.ok) {
          const settled = await pollUntil(() => readSaleSnapshot(ITEM), (s) => s.ok && s.itemCount === snap0.itemCount - 1 && s.cash === snap0.cash + price, { timeoutMs: 10_000, pollMs: 220, label: "ROW-278:0453:sold", log: false });
          finalSnap = settled.value ?? (await readSaleSnapshot(ITEM));
          await page.waitForTimeout(500).catch(() => undefined);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("04-sell-confirmed.png", "0453 确认出售一件后（寄存架 -1 件、热钱 +$38,500）");
        } else {
          finalSnap = await readSaleSnapshot(ITEM);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("04-sell-confirmed.png", "0453 单击出售主按钮失败后的现场（保留证据）");
        }
        const itemDelta = finalSnap.itemCount - snap0.itemCount;
        const cashDelta = finalSnap.cash - snap0.cash;
        const otherUnchanged = otherCountsEqual(snap0.counts, finalSnap.counts, ITEM);
        if (!quote.visible) problems.push("quote-not-visible");
        if (!quoteOnlyUnchanged) problems.push(`quote-wait-changed:${snap0.itemCount}/${snap0.cash}->${afterQuoteWait.itemCount}/${afterQuoteWait.cash}(dialog=${dialogBefore.open}/${dialogStillClosed.open})`);
        if (!click.ok) problems.push(`click:${click.reason ?? "failed"}`);
        if (itemDelta !== -1) problems.push(`item-delta:${itemDelta}`);
        if (cashDelta !== price) problems.push(`cash-delta:${cashDelta}(expect ${price})`);
        if (!otherUnchanged) problems.push(`other-stock-changed:${JSON.stringify(snap0.counts)}->${JSON.stringify(finalSnap.counts)}`);
        summary.observed.p0453 = {
          attempted: true, targetId: ITEM, price, priceStr: moneyText(price),
          baseline: { counts: snap0.counts, itemCount: snap0.itemCount, finishedTotal: finishedBefore, cash: snap0.cash },
          quote,
          cancelSubstitute: {
            method: "quote-only-wait-no-click",
            dialogBefore: dialogBefore.open, dialogAfterWait: dialogStillClosed.open,
            waitedMs: 700, unchanged: quoteOnlyUnchanged,
            before: { itemCount: snap0.itemCount, cash: snap0.cash, counts: snap0.counts },
            afterWait: { itemCount: afterQuoteWait.itemCount, cash: afterQuoteWait.cash, counts: afterQuoteWait.counts },
            note: "当前产品寄存架出售单击直售，无 confirmDialog/取消；按 team-lead 确认方案 A 以点击前等待不变替代取消并记 legacyCsvDiff。",
          },
          sell: { clicked: click.ok, clickText: click.text ?? null, reason: click.reason ?? null },
          after: {
            counts: finalSnap.counts, itemCount: finalSnap.itemCount, cash: finalSnap.cash,
            itemDelta, cashDelta, otherUnchanged, dialogAfter: dialogAfter.open,
            panelStockTiles: (panelAfter?.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })),
          },
          problems,
          legacyCsvDiff: "旧 CSV「核对名称/数量/金额后选择取消 → 再确认出售」：当前寄存架单击直售无确认/取消框；以点击前报价可见 + 等待 700ms 库存/热钱/寄存清单完全不变替代取消，再单击出售对账一次。",
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0453"] = { status: "executed", expected: "核对报价后（点击前不变）确认出售一件：热钱 +38500、寄存架 -1 件且其余货物不变", actual: summary.observed.p0453 };
        addStep(testInfo, "RN-1127-0453 核对报价并出售一件", rowOk ? "passed" : "failed",
          `成品总件数=${finishedBefore} ${ITEM}=${snap0.itemCount} 现金=${snap0.cash} 报价=${quote.visible ? "可见" : "不可见"}(tile=${quote.tileName} badge=${quote.tileBadge} state=${quote.tileState} primary=${quote.primaryText}) 确认弹窗=${dialogBefore.open ? "有" : "无"} 点击前等待不变=${quoteOnlyUnchanged ? "是" : "否"} 出售=${click.ok ? "已点击" : `失败(${click.reason})`} 寄存架→${finalSnap.itemCount} 热钱变化=${cashDelta}(期望 ${price}) 其余不变=${otherUnchanged ? "是" : "否"} 问题=${problems.length}`);
      });

      // ── RN-1127-0455 货仓仅有一件成品时出售（先确保成品总件数=1，必要时 preTrim；1→0） ──
      await test.step("RN-1127-0455 货仓仅有一件成品时出售", async () => {
        const problems = [];
        let snap = await readSaleSnapshot(ITEM);
        let fin = finishedEntries(snap.counts);
        let finTotal = fin.reduce((n, x) => n + x.count, 0);
        const trims = [];
        let guard = 0;
        while (finTotal > 1 && guard < 8) {
          guard += 1;
          const pick = fin.find((x) => x.id === ITEM) ?? fin[0];
          if (!pick) break;
          const tKey = `stock:${pick.id}`;
          const tPrice = salePriceOf(pick.id);
          const beforeTrim = await readSaleSnapshot(pick.id);
          const tSel = await selectSalesTile(page, tKey, { timeoutMs: 4_000 });
          let record = { id: pick.id, ok: false, stage: "select", reason: tSel.reason ?? "select-failed", price: tPrice, beforeCount: beforeTrim.counts[pick.id] ?? 0, beforeCash: beforeTrim.cash };
          if (tSel.ok) {
            const tQuote = await readQuoteFor(tKey, pick.id, tPrice, beforeTrim.counts[pick.id] ?? 0);
            const tClick = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
            record.quoteVisible = tQuote.visible;
            record.clicked = tClick.ok;
            record.clickReason = tClick.reason ?? null;
            if (tClick.ok) {
              const tWait = await pollUntil(() => readSaleSnapshot(pick.id), (s) => s.ok && Number(s.counts[pick.id] ?? 0) === (Number(beforeTrim.counts[pick.id] ?? 0) - 1) && s.cash === beforeTrim.cash + tPrice, { timeoutMs: 10_000, pollMs: 220, label: "ROW-278:0455:trim", log: false });
              const tFinal = tWait.value ?? (await readSaleSnapshot(pick.id));
              record = { ...record, ok: tWait.ok, stage: tWait.ok ? "sold" : "settle-wait", afterCount: tFinal.counts[pick.id] ?? 0, afterCash: tFinal.cash, cashDelta: tFinal.cash - beforeTrim.cash };
              if (!tWait.ok) { trims.push(record); break; }
              snap = tFinal;
              fin = finishedEntries(snap.counts);
              finTotal = fin.reduce((n, x) => n + x.count, 0);
              trims.push(record);
              continue;
            }
          }
          trims.push(record);
          break;
        }
        if (trims.length) await shot("04b-sell-trim-done.png", "0455 预清理多余成品后（寄存架成品总件数收敛到 1）").catch((err) => log("trim 截图失败", String(err?.message ?? err)));
        const snapSingle = await readSaleSnapshot(ITEM);
        const finSingle = finishedEntries(snapSingle.counts);
        const preFinishedTotal = finSingle.reduce((n, x) => n + x.count, 0);
        summary.observed.p0455 = { attempted: true, preTrim: trims };
        if (preFinishedTotal === 0) {
          summary.rows["RN-1127-0455"] = { status: "skipped", kind: "state", reason: "寄存架无成品（preTrim 后成品总件数为 0）" };
          addStep(testInfo, "RN-1127-0455 货仓仅有一件成品时出售", "skipped", `data-precondition(state)：preTrim=${trims.map((t) => `${t.id}:${t.ok ? "ok" : `fail(${t.stage})`}`).join("/") || "无"} 后成品总件数=0`);
          return;
        }
        const single = finSingle[0];
        const targetId = single?.id ?? ITEM;
        const targetTileKey = `stock:${targetId}`;
        const price = salePriceOf(targetId);
        const targetBeforeCount = Number(snapSingle.counts[targetId] ?? 0);
        const sel = await selectSalesTile(page, targetTileKey, { timeoutMs: 4_000 });
        if (!sel.ok) {
          // 单件/成品 tile 缺失：记录未执行但保留证据
          const why = `选中唯一成品 ${targetTileKey} 失败：${sel.reason ?? "unknown"}`;
          summary.observed.p0455 = { ...summary.observed.p0455, preFinishedTotal, targetId, selectError: why, problems: ["select-failed"] };
          summary.rows["RN-1127-0455"] = { status: "executed", expected: "仅一件成品时选中报价并出售", actual: summary.observed.p0455 };
          addStep(testInfo, "RN-1127-0455 货仓仅有一件成品时出售", "failed", `${why}（成品总件数=${preFinishedTotal} 目标=${targetId}）`);
          return;
        }
        const quote = await readQuoteFor(targetTileKey, targetId, price, targetBeforeCount);
        const dialogBefore = await readConfirmDialog(page);
        await shot("05-sell-single-quote.png", "0455 寄存架仅剩 1 件成品时选中报价（名称/数量/单价/主按钮）");
        await page.waitForTimeout(300).catch(() => undefined);
        const beforeClick = await readSaleSnapshot(targetId);
        const quoteOnlyUnchanged = Number(beforeClick.counts[targetId] ?? 0) === targetBeforeCount && beforeClick.cash === snapSingle.cash;
        const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
        let finalSnap = null;
        let dialogAfter = null;
        let panelAfter = null;
        if (click.ok) {
          const settled = await pollUntil(() => readSaleSnapshot(targetId), (s) => {
            const c = Number(s.counts?.[targetId] ?? 0);
            return s.ok && c === targetBeforeCount - 1 && finishedTotalOf(s.counts) === 0 && s.cash === snapSingle.cash + price;
          }, { timeoutMs: 10_000, pollMs: 220, label: "ROW-278:0455:sold", log: false });
          finalSnap = settled.value ?? (await readSaleSnapshot(targetId));
          await page.waitForTimeout(500).catch(() => undefined);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("06-sell-single-done.png", "0455 最后一件成品出售完成（寄存架成品 0 件、热钱 +$38,500）");
        } else {
          finalSnap = await readSaleSnapshot(targetId);
          dialogAfter = await readConfirmDialog(page);
          panelAfter = await readSalesPanel(page);
          await shot("06-sell-single-done.png", "0455 单击出售主按钮失败后的现场（保留证据）");
        }
        const postFinishedTotal = finishedTotalOf(finalSnap.counts);
        const itemDelta = Number(finalSnap.counts[targetId] ?? 0) - targetBeforeCount;
        const cashDelta = finalSnap.cash - snapSingle.cash;
        const tileGoneAfter = !(panelAfter?.tiles ?? []).some((t) => t.tile === targetTileKey);
        if (preFinishedTotal !== 1) problems.push(`pre-finished-total:${preFinishedTotal}`);
        if (!quote.visible) problems.push("quote-not-visible");
        if (!quoteOnlyUnchanged) problems.push("quote-only-changed");
        if (!click.ok) problems.push(`click:${click.reason ?? "failed"}`);
        if (itemDelta !== -1) problems.push(`item-delta:${itemDelta}`);
        if (postFinishedTotal !== 0) problems.push(`post-finished-total:${postFinishedTotal}`);
        if (cashDelta !== price) problems.push(`cash-delta:${cashDelta}(expect ${price})`);
        if (!tileGoneAfter) problems.push("tile-not-gone-after");
        summary.observed.p0455 = {
          attempted: true, targetId, price, priceStr: moneyText(price),
          preTrim: trims,
          before: { counts: snapSingle.counts, targetCount: targetBeforeCount, finishedTotal: preFinishedTotal, cash: snapSingle.cash },
          quote, dialogBefore: dialogBefore.open, quoteOnlyUnchanged,
          sell: { clicked: click.ok, clickText: click.text ?? null, reason: click.reason ?? null },
          after: {
            counts: finalSnap.counts, targetCount: Number(finalSnap.counts[targetId] ?? 0), finishedTotal: postFinishedTotal,
            itemDelta, cashDelta, tileGoneAfter, dialogAfter: dialogAfter.open,
            panelStockTiles: (panelAfter?.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })),
          },
          problems,
          legacyCsvDiff: "货仓仅有一件成品时出售：以寄存架成品总件数=1 为准（必要时先经同一销售 UI 逐个出售多余成品并记 preTrim），单击主按钮直接结算 1 件。",
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0455"] = { status: "executed", expected: "仅剩 1 件成品时出售：成品总件数 1→0、寄存架无该成品 tile、热钱 +38500", actual: summary.observed.p0455 };
        addStep(testInfo, "RN-1127-0455 货仓仅有一件成品时出售", rowOk ? "passed" : "failed",
          `preTrim=${trims.length ? trims.map((t) => `${t.id}:${t.ok ? "售出" : `失败(${t.stage})`}`).join("/") : "无需"} 出售前成品总件数=${preFinishedTotal} 目标=${targetId}×${targetBeforeCount} 现金=${snapSingle.cash} 报价=${quote.visible ? "可见" : "不可见"}(tile=${quote.tileName} badge=${quote.tileBadge || "无"} state=${quote.tileState} primary=${quote.primaryText}) 出售=${click.ok ? "已点击" : `失败(${click.reason})`} 出售后成品总件数=${postFinishedTotal} 热钱变化=${cashDelta}(期望 ${price}) tile消失=${tileGoneAfter ? "是" : "否"} 问题=${problems.length}`);
      });
    } finally {
      try {
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo }).catch(() => undefined);
        const ex = settlementId ? await readExchangeStock(page, settlementId).catch(() => null) : null;
        const assets = await readAccountAssets(page).catch(() => null);
        const saleRows = ["p0456", "p0453", "p0455"].map((k) => summary.observed[k]).filter(Boolean);
        const totalCashDelta = saleRows.reduce((n, r) => n + (Number(r.after?.cashDelta) || 0), 0) + saleRows.reduce((n, r) => n + ((r.preTrim ?? []).reduce((m, t) => m + (Number(t.cashDelta) || 0), 0)), 0);
        const totalItemDelta = saleRows.reduce((n, r) => n + (Number(r.after?.itemDelta) || 0), 0) + saleRows.reduce((n, r) => n + ((r.preTrim ?? []).reduce((m, t) => m + ((Number(t.afterCount ?? 0) - Number(t.beforeCount ?? 0)) || 0), 0)), 0);
        summary.cleanup = {
          closed: true,
          exchangeResidual: ex?.counts ?? null,
          exchangeListLen: (ex?.list ?? []).length,
          cash: assets?.cash ?? null,
          totalCashDelta,
          totalItemDelta,
          sales: saleRows.map((r) => ({ targetId: r.targetId, cashDelta: r.after?.cashDelta ?? null, itemDelta: r.after?.itemDelta ?? null, preTrim: (r.preTrim ?? []).map((t) => ({ id: t.id, ok: t.ok, cashDelta: t.cashDelta ?? null })) })),
          persistent: `GM camp1 ${ITEM}×${SUPPLY_COUNT} 经产品销售全部/部分售出，所得热钱留存（cashDelta=${totalCashDelta}）；寄存架残余见 exchangeResidual；无 GM 物品/车辆/身份变更；不改产品、不提交/push。`,
        };
        await shot("99-restored.png", "收尾关闭面板后的据点场景（记录寄存架残余与现金）").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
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
    const p0456 = obs.p0456 ?? {};
    const p0453 = obs.p0453 ?? {};
    const p0455 = obs.p0455 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0456.baseline?.itemCount ?? 0, `0456 出售前寄存架应有 ≥2 件同类成品（实际 ${p0456.baseline?.itemCount ?? "无"}）`).toBeGreaterThan(1); // A1
    expect(p0456.quote?.visible ?? false, `0456 选中成品后报价应可见（名称/数量/单价/主按钮；实际 ${JSON.stringify(p0456.quote ?? null).slice(0, 240)}）`).toBe(true); // A2
    expect(p0456.quote?.badgeOk ?? false, `0456 多件成品 tile 数量徽标应为 ×${p0456.baseline?.itemCount ?? "n"}（实际=${p0456.quote?.tileBadge ?? "无"}）`).toBe(true); // A3
    expect(p0456.quote?.primaryHasPrice ?? false, `0456 主按钮报价应含单件售价 ${moneyText(p0456.price ?? 0)}（实际=${p0456.quote?.primaryText ?? "无"}）`).toBe(true); // A4
    expect(p0456.sell?.clicked ?? false, `0456 单击出售主按钮应成功（原因=${p0456.sell?.reason ?? "无"}）`).toBe(true); // A5
    expect(p0456.after?.itemDelta ?? 0, "0456 出售后寄存架该成品应仅减少 1 件").toBe(-1); // A6
    expect(p0456.after?.cashDelta ?? 0, `0456 出售 1 件后热钱应增加 ${salePriceOf(ITEM)}（=round(35000×1.1)）`).toBe(38500); // A7
    expect(p0456.after?.otherUnchanged ?? false, "0456 出售后寄存架其余货物计数应不变").toBe(true); // A8
    expect((p0456.dialogBefore === false) && (p0456.after?.dialogAfter === false), "0456 寄存架单击直售不应出现 confirmDialog（当前源码口径）").toBe(true); // A9
    expect(p0456.problems ?? ["missing"], "0456 全流程应无问题（报价/单击出售/数量/金额/其余货物）").toEqual([]); // A10

    expect(p0453.baseline?.finishedTotal ?? 0, "0453 出售前寄存架应有 ≥1 件成品").toBeGreaterThan(0); // A11
    expect(p0453.targetId ?? null, "0453 出售目标应为 drugs_bag_1").toBe(ITEM); // A12
    expect(p0453.quote?.visible ?? false, "0453 核对报价应可见（名称/数量/金额）").toBe(true); // A13
    expect(p0453.cancelSubstitute?.unchanged ?? false, `0453 点击前等待后库存/热钱/寄存清单应完全不变（替代取消：${JSON.stringify({ before: p0453.cancelSubstitute?.before ?? null, afterWait: p0453.cancelSubstitute?.afterWait ?? null })}）`).toBe(true); // A14
    expect(p0453.sell?.clicked ?? false, `0453 单击出售主按钮应成功（原因=${p0453.sell?.reason ?? "无"}）`).toBe(true); // A15
    expect(p0453.after?.itemDelta ?? 0, "0453 确认出售后寄存架该成品应仅减少 1 件").toBe(-1); // A16
    expect(p0453.after?.cashDelta ?? 0, "0453 出售 1 件后热钱应增加 38500").toBe(38500); // A17
    expect(p0453.after?.otherUnchanged ?? false, "0453 出售后寄存架其余货物计数应不变").toBe(true); // A18
    expect(p0453.problems ?? ["missing"], "0453 全流程应无问题（报价/点击前不变/一次出售/守恒）").toEqual([]); // A19

    expect(p0455.before?.finishedTotal ?? -1, `0455 出售前寄存架成品总件数应恰为 1（preTrim=${JSON.stringify(p0455.preTrim ?? [])}）`).toBe(1); // A20
    expect(p0455.quote?.visible ?? false, "0455 仅一件成品时报价应可见（名称/数量/单价）").toBe(true); // A21
    expect(p0455.targetId ?? null, "0455 最后出售的成品应为 drugs_bag_1").toBe(ITEM); // A22
    expect(p0455.after?.finishedTotal ?? -1, `0455 出售后寄存架成品总件数应为 0（实际=${p0455.after?.finishedTotal ?? "无"}）`).toBe(0); // A23
    expect(p0455.after?.cashDelta ?? 0, "0455 出售最后 1 件后热钱应增加 38500").toBe(38500); // A24
    expect(p0455.problems ?? ["missing"], "0455 全流程应无问题（仅一件/报价/出售后归零/金额）").toEqual([]); // A25
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A26
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A27
  });
});
