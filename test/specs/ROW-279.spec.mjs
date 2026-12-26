/**
 * ROW-279 RN-1127-0457~0459｜按界面可选数量出售成品 / 空货仓检查出售入口 / 搬出再搬回后点击旧确认框
 * 一句话目的：在联机自有据点默认场景（remote/sharedEstates）通过走私船坞（salescenter）销售面板真实 UI 验证：① 空寄存架 + 背包无可售产成品时面板可打开、寄存架/出售区空提示可见、无可用出售主按钮、等待后库存/热钱/背包不变；② 背包产成品整叠出售（当前界面唯一带数量选择的出售入口：tile `inv:<slot>` 显示 ×n 与整叠金额，主按钮「出售 <名称> ×n <金额>」，单击一次按所选叠数结算）：核对报价后单击 → 该叠扣除 n 件、热钱增加 round(4000×1.1×n)；③ 寄存架 soft_crystal_1×2：记录旧报价 offer（index/id/revision）→ 真实「搬出」（inspector carry → 手持）→ 真实「存入」（hold tile 主按钮 → 寄存架恢复 2 件且 exchangeRevision 递增）→ 用旧 offer 发 base.exchangeTake{sell:true} 探针（等价旧确认框确认）→ 硬断言寄存架/热钱不变、下一件未误售、无 confirmDialog。WI DEV-G3-09 batch=G3。
 *
 * 口径说明（2026-12-18 源码核对，D:/codes/redname @ e33eb722bb 只读）：
 *   - 旧 CSV QA-28「走私船坞货仓」= 销售面板寄存架（EXCHANGE_CAPACITY=100；0460/0461「寄存上限」与 0459「搬出再搬回」均指寄存架）；remote/sharedEstates 不展示建筑货仓出售（baseSales.ts:204 + sceneAccess.ts:51-58 canInspectLocalStock=!g.remote；estates.ts 不灌入 cargoBay；economy 无 sell freight RPC，同 ROW-278 方案 A）。
 *   - 寄存架 tile 单击直售 1 件（baseSales.ts:155-178 → base.exchangeTake{sell:true} → exchange.ts:139-146），无多选/数量步进/confirmDialog；
 *   - 0457「按界面可选数量出售成品」：当前界面唯一带数量选择的出售入口=背包产成品整叠出售（baseSales.ts:43,190-201 PRODUCE=/^(weedbag|crystal|powder)_/；settlementMarket.ts:31-42 sellBaseItem 整叠校验 revision/stack.n===count 后 takeItemAt+collectGeneratedCash(saleItemPrice=round(sell×1.1×n))+markProduceSold(revision+1)）；选 weedbag_common 叠 ×n，核对报价与金额，单击结算全部所选 n 件（无独立数量步进器差异记 legacyCsvDiff）。
 *   - 0458 空仓：寄存架空 + 背包无产成品 → 面板打开；shelf 段空文案（当前「寄存是空的。」）、selling 段空文案（「背包和基地货仓里都没有可出售的货物。」）、无可用出售主按钮；等待后无任何出售/热钱变化。
 *   - 0459：无 confirmDialog（记 legacyCsvDiff）；旧报价失效由 base.exchangeTake 的 revision/index/id 校验实现（exchange.ts:139-146：a.revision !== stockRevision → 「货物清单已更新」；index/id 精确匹配）；搬出/搬回每次 changed() 使 exchangeRevision+1（settlementMarket.ts:76-82）。旧确认以同产品命令探针模拟，回执仅辅助记录，硬断言看权威寄存架/热钱。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome（出售需本据点居民）→ enterOwnSettlement → 读寄存架/背包/现金基线；
 *   - 执行顺序 0458（需空寄存架+空产成品）→ 0457（整叠出售 weedbag_common）→ 0459（soft_crystal_1 搬出/搬回/旧报价失效），互不污染；
 *   - GM 仅 setup/清理：camp1:only:soft_crystal_1 落寄存架、giveItemsAndClaim 发 weedbag_common（pending 时回 motel 签收后 reenter 自有据点）、收尾按基线清理 GM 物品增量；
 *   - 硬断言只读权威：寄存架 counts/listLen/revision、背包 g.p.inv.slots/counts、热钱 g.p.cash、面板 DOM（tile/检查器/主按钮/stats/sections.empty/block/confirmDialog）；g.act 回执不代替结算；
 *   - 每步操作前后截图（>1KB），result.json 增量中文 steps/shots，日志 [chain] ISO 行首；无红名/刷敌/开柜/时钟，不需要 god-guard。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/自有地块住宅 → 进自有据点 → 基线（寄存架 counts/listLen/revision、背包 counts、现金）
 *   RN-1127-0458 空货仓检查出售入口
 *      动作：确认寄存架为空（非空且 ≤6 件先用同一销售 UI 逐件售出清零 preClean；>6 件或背包有产成品按 state skip）→ 截 00-empty-before-open.png → openSalescenter → 等 sections 渲染 → 截 01-empty-shelf-panel.png → 等 600ms 复核不变
 *      断言：A1-A8 面板/view 打开、shelf 空提示可见、selling 空提示可见、寄存架 0 件、等待后状态不变、无可用出售主按钮、无问题
 *   RN-1127-0457 按界面可选数量出售成品
 *      动作：ensureBagStacks(weedbag_common, 4) → 取实际叠 target(slot/n) → 选 inv:<slot> → 读报价截 02-stack-selected-quote.png（×n 与整叠金额）→ 单击主按钮 → 轮询背包 -n、热钱 +round(4000×1.1×n) → 截 03-stack-sold.png
 *      断言：A9-A18 报价可见、badge ×n、主按钮含 ×n/金额、点击成功、所选叠数≥2、背包扣减匹配、热钱增量匹配、结算与所选叠数一致、无问题
 *   RN-1127-0459 搬出再搬回后点击旧确认框
 *      动作：确保寄存架 soft_crystal_1 ≥2（不足 GM 补足）→ 记旧 offer(index/id/revision) 与报价 → 截 04-carry-quote-before.png → inspector「搬出」→ 手持 soft_crystal_1 且寄存架 -1 → 截 05-carried-out-hand.png → hold tile「存入」→ 寄存架恢复 2、手持空、revision 变化 → 截 06-put-back-restored.png → 旧 offer 发 base.exchangeTake{sell:true} 探针 → 等 900ms 读权威 → 截 07-stale-claim-after.png
 *      断言：A19-A28 报价可见、搬出 ok 且手持=soft_crystal_1、搬回 ok 且数量恢复、revision 变化、旧报价探针后寄存架/热钱不变（下一件未误售）、无 confirmDialog、无问题
 *   Z 收尾（finally）：关面板 → 记录寄存架残余（soft_crystal_1×2 留待 ROW-280 计入）/现金增量/背包残留 → weedbag_common GM 增量按基线清理 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败（scene：场景/站位）
 *   - input：ensureInput 失败；销售面板/tile/主按钮/搬出/存入 UI 未命中（input：菜单/按钮/option）
 *   - state：自有地块/住宅无法准备（GM rent1 租地未同步）、寄存架非空无法清空（>6 件或清理失败）、背包含产成品、GM 物品/货物未入库、寄存架不足 2 件（state：一次性前置/租地）
 *   - inventory：GM 物品 weedbag_common 按基线清理；camp1 soft_crystal_1×2 留存寄存架记残余
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-empty-before-open.png、01-empty-shelf-panel.png、02-stack-selected-quote.png、03-stack-sold.png、
 *   04-carry-quote-before.png、05-carried-out-hand.png、06-put-back-restored.png、07-stale-claim-after.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A30，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 2–4 分钟（env/进据点 ~40-60s + GM 签收可能一次 motel 往返 ~20-40s + 面板/报价/持握/截图 ~40s；test.setTimeout 540s）。
 * 资源预算：GM 仅 setup/清理（camp1:only:soft_crystal_1 落寄存架、giveItemsAndClaim 发 weedbag_common，pending 时回 motel 签收再 reenter 自有据点；收尾按基线清理 GM 物品增量）；无红名/刷敌/开柜/时钟（不需要 god-guard）；寄存架/背包成品经产品 UI 出售/搬出搬回（一次性/持久状态）；收尾关面板；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, cleanupItemBaseline,
} from "../flows/g3-dev-g3-01.mjs";
import {
  readSalesPanel, closeSalesPanel, openSalescenter, selectSalesTile,
  readConfirmDialog, readAccountAssets, closeAllG3Panels, salePriceOf, supplyCargoToExchange,
} from "../flows/g3-dev-g3-05.mjs";
import {
  PRODUCE_NAME, readBagStacks, findStackForGrade, readExchangeState, readSaleState,
  readShelfQuote, sellProduceStackViaUi, sellShelfOneViaUi, carryOutShelfViaUi,
  putHeldCargoViaUi, probeGameAct, readUiDiag, ensureBagStacks, moneyTextOf,
  saleItemAmountOf, produceSellPriceOf,
} from "../flows/g3-dev-g3-09.mjs";

const CASE_ID = "ROW-279";
const CASE_IDS = ["RN-1127-0457", "RN-1127-0458", "RN-1127-0459"];
const GRADE = "weedbag_common";
const SHELF_CARGO = "soft_crystal_1";
const GIVE_COUNT = 4;
const EXPECTED_SHOTS = [
  "00-empty-before-open.png", "01-empty-shelf-panel.png", "02-stack-selected-quote.png", "03-stack-sold.png",
  "04-carry-quote-before.png", "05-carried-out-hand.png", "06-put-back-restored.png", "07-stale-claim-after.png", "99-restored.png",
];
const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));
const sumCounts = (counts) => Object.values(counts ?? {}).reduce((n, v) => n + (Number(v) || 0), 0);

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-09", rows: {}, gm: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 成品/粉末袋 → 当前 新制芯片/青果等（weedbag_common 普通青果 sell=4000、weedbag_epic 6000、weedbag_legendary 8000；shared/dictionaries/items-weapons.json）。",
    quantityUi: "RN-1127-0457「按界面选择多个成品」：当前 remote 销售面板寄存架为单击售 1 件无数量选择；唯一带数量选择的出售入口为背包产成品整叠出售（inv:<slot> tile 显示 ×n/整叠金额，主按钮「出售 <名称> ×n <金额>」，单击一次按当前叠数整叠结算，base.sellItem offer{slot,id,count,revision}）；无独立数量步进器/多选（源码 baseSales.ts:190-201；settlementMarket.ts:31-42）。",
    confirmDialog: "RN-1127-0459「点击旧确认框」：当前 remote 寄存架单击直售无 confirmDialog/取消框（confirmDialog「出售建筑货仓货物」仅本地建筑货仓路径 baseSales.ts:219-228）；旧报价确认以同产品命令 base.exchangeTake{sell:true}（旧 index/id/revision offer）探针等价验证，回执仅辅助记录，硬断言看权威寄存架/热钱守恒与下一件未误售。",
    buildingCargoSale: "remote/sharedEstates 不展示建筑货仓出售区（baseSales.ts:204 受 estateAccess.canInspectLocalStock=!g.remote 门禁，sceneAccess.ts:51-58；estates.ts 不灌入 cargoBay；economy 无 sell freight RPC）；本 WI 按寄存架（EXCHANGE_CAPACITY=100）+ 背包整叠口径执行。",
  },
  notes: [
    "源码证据（redname @ e33eb722bb 只读）：寄存架 tile stock:<id> 主按钮单击直接 base.exchangeTake{sell:true}（baseSales.ts:155-178；exchange.ts:139-146），每次增删 exchangeRevision+1（settlementMarket.ts:76-82）；旧报价依赖 revision/index/id 校验（exchange.ts:139-146『货物清单已更新』）。",
    "背包产成品整叠出售：baseSales.ts:43,190-201（PRODUCE=/^(weedbag|crystal|powder)_/、inv:<slot>、badge ×n、state/主按钮 saleItemPrice=round(sell×1.1×n)）→ base.sellItem → settlementMarket.ts:31-42 sellBaseItem（revision/叠数/整叠扣除/入账/markProduceSold）。",
    "若实测旧 offer 探针被错误接受并出售/误卖下一件、或整叠 UI 出售因客户端 produceSaleRevision 镜像不同步被拒，保留失败截图与权威读回证据（product-bug/needs-human 候选），不改断言。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0457~0459｜按界面可选数量出售成品 / 空货仓检查出售入口 / 搬出再搬回后点击旧确认框",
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

test.describe("ROW-279｜寄存架空仓边界与背包整叠出售", () => {
  test("RN-1127-0457~0459｜按界面可选数量出售成品 / 空货仓检查出售入口 / 搬出再搬回后点击旧确认框", async ({ game }, testInfo) => {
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

    let settlementId = null;
    let baseline = null;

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
      settlementId = own.state.settlementId;
      summary.observed.entry = { settlementId, plotId: own.state.plotId };
      const enter = await enterOwnSettlement(page, settlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${settlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${settlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const exBase = await readExchangeState(page, settlementId, SHELF_CARGO);
      const bagBase = await readBagStacks(page);
      const assetsBase = await readAccountAssets(page);
      baseline = {
        settlementId,
        exchange: { counts: exBase.counts, total: exBase.total, revision: exBase.revision },
        bag: { counts: bagBase.counts, produceCounts: bagBase.produceCounts, weedbag: Number(bagBase.counts?.[GRADE] ?? 0) },
        cash: Number(assetsBase?.cash ?? 0),
      };
      summary.observed.baseline = baseline;

      // ── RN-1127-0458 空货仓检查出售入口（先做以保证空仓+空产成品） ──
      await test.step("RN-1127-0458 空货仓检查出售入口", async () => {
        const problems = [];
        const preClean = [];
        let ex0 = await readExchangeState(page, settlementId, SHELF_CARGO);
        let bag0 = await readBagStacks(page);
        if (ex0.total > 0) {
          if (ex0.total > 6) {
            skipRow(testInfo, "RN-1127-0458", "state", `寄存架非空（${ex0.total} 件 > 6，不进入长清理）：${JSON.stringify(ex0.counts)}`);
            return;
          }
          for (let i = 0; i < 8 && ex0.total > 0; i += 1) {
            const pickId = Object.entries(ex0.counts).find(([, n]) => Number(n) > 0)?.[0] ?? null;
            if (!pickId) break;
            const s = await sellShelfOneViaUi(page, { settlementId, cargoId: pickId, testInfo, reason: `ROW-279:0458:preClean:${i + 1}` });
            preClean.push({ id: pickId, ok: s.ok, stage: s.stage ?? null, reason: s.reason ?? null, totalBefore: s.totalBefore ?? null, totalAfter: s.after?.total ?? null });
            ex0 = await readExchangeState(page, settlementId, SHELF_CARGO);
            if (!s.ok) break;
          }
          if (ex0.total > 0) {
            skipRow(testInfo, "RN-1127-0458", "state", `寄存架预清理失败/非空（剩余 ${ex0.total} 件；preClean=${JSON.stringify(preClean)}）`);
            return;
          }
          await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
          bag0 = await readBagStacks(page);
        }
        const produceTotal = sumCounts(bag0.produceCounts);
        if (produceTotal > 0) {
          skipRow(testInfo, "RN-1127-0458", "state", `背包含可售产成品（${JSON.stringify(bag0.produceCounts)}），不满足空货仓/空入口场景`);
          return;
        }
        const beforeOpen = await readSaleState(page, settlementId);
        await shot("00-empty-before-open.png", "0458 打开销售面板前的据点场景（空寄存架/现金基线）");
        const opened = await openSalescenter(page, { testInfo, reason: "ROW-279:0458:open" });
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0458", "input", `打开走私船坞销售面板失败（阶段=${opened.stage ?? "无"}）：${opened.reason ?? "unknown"}`); return; }
        const secWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.sections ?? []).some((s) => s.id === "shelf")), { timeoutMs: 6_000, pollMs: 200, label: "ROW-279:0458:sections", log: false });
        const panel = secWait.value ?? (await readSalesPanel(page));
        await shot("01-empty-shelf-panel.png", "0458 空寄存架与空出售区提示（无可用出售主按钮）");
        const shelfSec = (panel.sections ?? []).find((s) => s.id === "shelf") ?? null;
        const sellingSec = (panel.sections ?? []).find((s) => s.id === "selling") ?? null;
        const statCap = (panel.stats ?? []).find((s) => s.id === "cap") ?? null;
        const shelfEmptyVisible = Boolean(shelfSec?.emptyVisible) && String(shelfSec?.emptyText ?? "").trim().length > 0;
        const sellingSectionPresent = Boolean(sellingSec);
        const sellingEmptyVisible = Boolean(sellingSec?.emptyVisible) && String(sellingSec?.emptyText ?? "").trim().length > 0;
        const primaryText = String(panel.primary?.text ?? "");
        const primarySellUsable = Boolean(panel.primary?.visible && panel.primary?.disabled === false && /出售/.test(primaryText));
        const stockTiles = (panel.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:"));
        await page.waitForTimeout(600).catch(() => undefined);
        const afterWait = await readSaleState(page, settlementId);
        const unchanged = afterWait.cash === beforeOpen.cash
          && JSON.stringify(sortedObj(afterWait.exchange.counts)) === JSON.stringify(sortedObj(beforeOpen.exchange.counts))
          && JSON.stringify(sortedObj(afterWait.bag.counts)) === JSON.stringify(sortedObj(beforeOpen.bag.counts))
          && afterWait.exchange.total === 0;
        if (!panel.open) problems.push("panel-not-open");
        if (!panel.viewVisible) problems.push("view-not-visible");
        if (!shelfEmptyVisible) problems.push(`shelf-empty-missing(text=${shelfSec?.emptyText ?? "无"})`);
        if (!sellingSectionPresent) problems.push("selling-section-missing");
        if (!sellingEmptyVisible) problems.push(`selling-empty-missing(text=${sellingSec?.emptyText ?? "无"})`);
        if (afterWait.exchange.total !== 0) problems.push(`stock-not-empty:${afterWait.exchange.total}`);
        if (primarySellUsable) problems.push(`sell-primary-usable(${primaryText})`);
        if (!unchanged) problems.push("state-changed-while-empty");
        summary.observed.p0458 = {
          attempted: true, preClean,
          baseline: { exchangeCounts: ex0.counts, exchangeTotal: ex0.total, bagProduce: bag0.produceCounts, cash: beforeOpen.cash },
          panel: {
            open: panel.open, viewVisible: panel.viewVisible, title: panel.title,
            sections: (panel.sections ?? []).map((s) => ({ id: s.id, title: s.title, tiles: s.tiles, emptyVisible: s.emptyVisible, emptyText: s.emptyText })),
            shelfEmptyVisible, shelfEmptyText: shelfSec?.emptyText ?? "", sellingSectionPresent, sellingEmptyVisible, sellingEmptyText: sellingSec?.emptyText ?? "",
            stats: panel.stats ?? [], statCap,
            primary: { visible: panel.primary?.visible ?? false, text: primaryText, disabled: panel.primary?.disabled ?? null, reason: panel.primary?.reason ?? "", sellUsable: primarySellUsable },
            stockTiles: stockTiles.map((t) => t.tile), bodySnippet: String(panel.bodyText ?? "").slice(0, 240),
          },
          afterWait: { cash: afterWait.cash, exchangeTotal: afterWait.exchange.total, exchangeCounts: afterWait.exchange.counts, bagCounts: afterWait.bag.counts, unchanged },
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0458"] = { status: "executed", expected: "空寄存架+空产成品时销售面板打开、空提示可见、无可用出售主按钮，等待后库存/热钱/背包不变", actual: summary.observed.p0458 };
        addStep(testInfo, "RN-1127-0458 空货仓检查出售入口", rowOk ? "passed" : "failed",
          `preClean=${preClean.length ? preClean.map((x) => `${x.id}:${x.ok ? "售出" : "失败"}`).join("/") : "无需"} 面板=${panel.open ? "打开" : "未打开"} 视图=${panel.viewVisible ? "可见" : "不可见"} 寄存架空提示=${shelfEmptyVisible ? "有" : "无"}（${shelfSec?.emptyText ?? "无"}） 出售区存在=${sellingSectionPresent ? "是" : "否"} 空提示=${sellingEmptyVisible ? "有" : "无"}（${sellingSec?.emptyText ?? "无"}） 主按钮=${primaryText || "无"}(可用=${primarySellUsable ? "是" : "否"}) 寄存架总数=${afterWait.exchange.total} 等待不变=${unchanged ? "是" : "否"} 问题=${problems.length}`);
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });

      // ── RN-1127-0457 按界面可选数量出售成品（背包产成品整叠出售） ──
      await test.step("RN-1127-0457 按界面可选数量出售成品", async () => {
        const problems = [];
        const gave = await ensureBagStacks(page, { settlementId, grade: GRADE, count: GIVE_COUNT, summary, testInfo, why: CASE_ID });
        summary.observed.p0457 = { attempted: true, grade: GRADE, unitSell: produceSellPriceOf(GRADE), give: gave };
        if (!gave.ok) { skipRow(testInfo, "RN-1127-0457", "state", `GM 物品 ${GRADE} 未落袋：${gave.reason ?? "unknown"}`); return; }
        const bagNow = await readBagStacks(page);
        const target = findStackForGrade(bagNow, GRADE);
        if (!target || target.n < 2) { skipRow(testInfo, "RN-1127-0457", "state", `未形成可整叠出售的 ${GRADE} 叠（最大叠=${target?.n ?? 0}，counts=${JSON.stringify(bagNow.counts)}）`); return; }
        const res = await sellProduceStackViaUi(page, {
          settlementId, grade: GRADE, slot: target.slot, testInfo, reason: "ROW-279:0457",
          onQuote: async ({ quote, target: t, expectedAmount }) => {
            await shot("02-stack-selected-quote.png", `0457 选中背包产成品整叠（${quote.tileName || PRODUCE_NAME[GRADE]} ×${t.n} 报价 ${moneyTextOf(expectedAmount)}）`);
          },
        });
        if (["panel", "tile", "select", "click"].includes(res.stage) && !res.ok) {
          skipRow(testInfo, "RN-1127-0457", "input", `整叠出售 UI 未命中（阶段=${res.stage}）：${res.reason ?? "unknown"}`);
          return;
        }
        await shot("03-stack-sold.png", "0457 整叠出售后（背包该叠扣除、热钱按所选数量入账）");
        const soldQty = Number(res.target?.n ?? 0);
        const expectedAmount = Number(res.expectedAmount ?? 0);
        const quote = res.quote ?? {};
        const expectedConsistent = expectedAmount === saleItemAmountOf(GRADE, soldQty)
          && Number(res.unitSell ?? 0) === produceSellPriceOf(GRADE)
          && Number(res.after?.cashDelta ?? 0) === expectedAmount;
        if (!res.ok) problems.push(`settle:${res.stage}:${res.reason ?? "unknown"}`);
        if (!quote.visible) problems.push("quote-not-visible");
        if (!quote.badgeOk) problems.push(`badge-not-×${soldQty}(${quote.tileBadge ?? "无"})`);
        if (!quote.primaryHasCount || !quote.primaryHasAmount) problems.push(`primary-quote:${quote.primaryText ?? "无"}`);
        if (!(soldQty >= 2)) problems.push(`sold-qty:${soldQty}`);
        if (!res.after?.countMatches) problems.push(`count-delta:${res.after?.countDelta ?? "无"}(expect -${soldQty})`);
        if (!res.after?.cashMatches) problems.push(`cash-delta:${res.after?.cashDelta ?? "无"}(expect ${expectedAmount})`);
        if (!expectedConsistent) problems.push(`expected-mismatch:unit=${res.unitSell},qty=${soldQty},expected=${expectedAmount},cashDelta=${res.after?.cashDelta}`);
        summary.observed.p0457 = {
          attempted: true, grade: GRADE, unitSell: res.unitSell ?? null, soldQty, expectedAmount, expectedConsistent,
          give: gave, target: { slot: target.slot, n: target.n },
          quote: { visible: Boolean(quote.visible), tileName: quote.tileName, tileBadge: quote.tileBadge, tileState: quote.tileState, primaryText: quote.primaryText, nameOk: quote.nameOk, badgeOk: quote.badgeOk, primaryHasCount: quote.primaryHasCount, primaryHasAmount: quote.primaryHasAmount, tileStateHasAmount: quote.tileStateHasAmount, inspectorState: quote.inspectorState },
          click: res.click ? { ok: res.click.ok ?? null, text: res.click.text ?? null, reason: res.click.reason ?? null } : null,
          before: res.before ?? null, after: res.after ?? null,
          panelAfterTiles: (res.panelAfter?.tiles ?? []).filter((t) => String(t.tile).startsWith("inv:") || String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })),
          toasts: res.toasts ?? [], problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0457"] = { status: "executed", expected: "整叠报价可见（×n 与整叠金额），单击后背包该叠扣除 n 件、热钱增加 round(4000×1.1×n)（实际结算与所选数量一致）", actual: summary.observed.p0457 };
        addStep(testInfo, "RN-1127-0457 按界面可选数量出售成品", rowOk ? "passed" : "failed",
          `叠=${GRADE} slot=${target.slot} n=${soldQty} 单价=${res.unitSell} 报价=${quote.visible ? "可见" : "不可见"}（tile=${quote.tileName} badge=${quote.tileBadge} state=${quote.tileState} primary=${quote.primaryText}） 点击=${res.click?.ok ? "成功" : `失败(${res.click?.reason ?? "无"})`} 背包总件数=${res.before?.total}→${res.after?.total} 金变化=${res.after?.cashDelta}(期望 ${expectedAmount}) 合计=${res.before?.cash}→${res.after?.cash} 问题=${problems.length}`);
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });

      // ── RN-1127-0459 搬出再搬回后点击旧确认框 ──
      await test.step("RN-1127-0459 搬出再搬回后点击旧确认框", async () => {
        const problems = [];
        let ex = await readExchangeState(page, settlementId, SHELF_CARGO);
        if (Number(ex.focusCount ?? 0) < 2) {
          const need = 2 - Number(ex.focusCount ?? 0);
          const sup = await supplyCargoToExchange(page, settlementId, SHELF_CARGO, need, { summary, testInfo, why: CASE_ID });
          summary.observed.p0459 = { attempted: true, supply: { ok: sup.ok, need, given: sup.given ?? 0, reason: sup.reason ?? null } };
          if (!sup.ok) { skipRow(testInfo, "RN-1127-0459", "state", `GM 货物 ${SHELF_CARGO} 未入寄存架（差 ${need} 件）：${sup.reason ?? "unknown"}`); return; }
          ex = await readExchangeState(page, settlementId, SHELF_CARGO);
        }
        const countBefore = Number(ex.focusCount ?? 0);
        const totalBefore = ex.total;
        const revisionBefore = ex.revision;
        const price = salePriceOf(SHELF_CARGO);
        if (countBefore < 2) { skipRow(testInfo, "RN-1127-0459", "state", `寄存架 ${SHELF_CARGO} 不足 2 件（${countBefore}）`); return; }
        const targetIndex = ex.list.indexOf(SHELF_CARGO);
        const oldOffer = { settlement: settlementId, index: targetIndex, id: SHELF_CARGO, revision: revisionBefore, sell: true };

        const opened = await openSalescenter(page, { testInfo, reason: "ROW-279:0459:open" });
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0459", "input", `打开销售面板失败：${opened.reason ?? "unknown"}`); return; }
        const tileKey = `stock:${SHELF_CARGO}`;
        const tileWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), { timeoutMs: 6_000, pollMs: 200, label: "ROW-279:0459:tile", log: false });
        if (!tileWait.ok) { skipRow(testInfo, "RN-1127-0459", "input", `寄存架 tile 未出现（${tileKey}）`); return; }
        const sel0 = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
        if (!sel0.ok) { skipRow(testInfo, "RN-1127-0459", "input", `选中寄存架 tile 失败：${sel0.reason ?? "unknown"}`); return; }
        const quote = await readShelfQuote(page, { cargoId: SHELF_CARGO, countBefore, price });
        const dialogBefore = await readConfirmDialog(page);
        await shot("04-carry-quote-before.png", "0459 搬出前选中寄存架货物（记录旧报价 index/revision 与报价信息）");

        const carry = await carryOutShelfViaUi(page, { settlementId, cargoId: SHELF_CARGO, testInfo, reason: "ROW-279:0459:carry" });
        if (!carry.ok) {
          const kind = ["panel", "tile", "select", "carry-click"].includes(carry.stage) ? "input" : "state";
          skipRow(testInfo, "RN-1127-0459", kind, `搬出失败（阶段=${carry.stage}）：${carry.reason ?? "unknown"}`);
          return;
        }
        await shot("05-carried-out-hand.png", "0459 已搬出到手持（寄存架 -1 件、手持 soft_crystal_1）");

        const put = await putHeldCargoViaUi(page, { settlementId, testInfo, reason: "ROW-279:0459:put", expectSuccess: true });
        if (!put.ok) {
          if (["panel", "hold-tile", "select-hold", "primary"].includes(put.stage)) {
            skipRow(testInfo, "RN-1127-0459", "input", `搬回存入 UI 未命中（阶段=${put.stage}）：${put.reason ?? "unknown"}`);
            return;
          }
          problems.push(`put:${put.stage}:${put.reason ?? "unknown"}`);
        }
        const restored = await readSaleState(page, settlementId);
        await shot("06-put-back-restored.png", "0459 搬回后（手持空、寄存架恢复 2 件、exchangeRevision 已递增）");
        const restoredTotal = restored.exchange.total;
        const restoredCount = Number(restored.exchange.counts?.[SHELF_CARGO] ?? 0);
        const countRestored = restoredTotal === totalBefore && restoredCount === countBefore && restored.handCargo === null;
        const revisionChanged = restored.exchange.revision !== revisionBefore;

        await page.waitForTimeout(300).catch(() => undefined);
        const beforeProbe = await readSaleState(page, settlementId);
        const probe = await probeGameAct(page, "base.exchangeTake", oldOffer, { timeoutMs: 5_000 });
        await page.waitForTimeout(900).catch(() => undefined);
        const afterProbe = await readSaleState(page, settlementId);
        const dialogAfter = await readConfirmDialog(page);
        const diag = await readUiDiag(page);
        await shot("07-stale-claim-after.png", "0459 旧报价确认探针后（寄存架与热钱不变、下一件未误售）");
        const sameCounts = JSON.stringify(sortedObj(afterProbe.exchange.counts)) === JSON.stringify(sortedObj(beforeProbe.exchange.counts));
        const sameTotal = afterProbe.exchange.total === beforeProbe.exchange.total;
        const sameCash = afterProbe.cash === beforeProbe.cash;
        const unchanged = sameCounts && sameTotal && sameCash;
        const nextItemNotMisSold = Number(afterProbe.exchange.counts?.[SHELF_CARGO] ?? 0) === countBefore
          && JSON.stringify(afterProbe.exchange.list) === JSON.stringify(beforeProbe.exchange.list)
          && afterProbe.exchange.total === totalBefore;
        const dialogOpen = Boolean(dialogAfter?.open === true);

        if (!quote.visible) problems.push("quote-not-visible");
        if (!quote.badgeOk) problems.push(`quote-badge:${quote.tileBadge ?? "无"}(expect ×${countBefore})`);
        if (!countRestored) problems.push(`restore-mismatch:total=${restoredTotal}(expect ${totalBefore}),count=${restoredCount}(expect ${countBefore}),hand=${restored.handCargo ?? "无"}`);
        if (!revisionChanged) problems.push(`revision-not-changed:${revisionBefore}->${restored.exchange.revision}`);
        if (!unchanged) problems.push(`stale-probe-changed:counts=${JSON.stringify(beforeProbe.exchange.counts)}->${JSON.stringify(afterProbe.exchange.counts)},cash=${beforeProbe.cash}->${afterProbe.cash}`);
        if (!nextItemNotMisSold) problems.push(`next-item-mis-sold:list=${JSON.stringify(beforeProbe.exchange.list)}->${JSON.stringify(afterProbe.exchange.list)}`);
        if (dialogOpen) problems.push("unexpected-confirm-dialog");

        summary.observed.p0459 = {
          attempted: true, cargoId: SHELF_CARGO, price, priceText: moneyTextOf(price), countBefore, totalBefore, revisionBefore, targetIndex,
          oldOffer, dialogBefore: dialogBefore?.open ?? null,
          quote: { visible: Boolean(quote.visible), tileName: quote.tileName, tileBadge: quote.tileBadge, tileState: quote.tileState, primaryText: quote.primaryText, inspectorState: quote.inspectorState, badgeOk: quote.badgeOk, primaryHasPrice: quote.primaryHasPrice, tileStateHasPrice: quote.tileStateHasPrice },
          carry: { ok: carry.ok, stage: carry.stage, reason: carry.reason ?? null, before: carry.before, after: carry.after, toasts: carry.toasts ?? [] },
          put: { ok: put.ok, stage: put.stage, reason: put.reason ?? null, primary: put.primary ?? null, before: put.before ?? null, after: put.after ?? null, toasts: put.toasts ?? [] },
          restored: { total: restoredTotal, counts: restored.exchange.counts, handCargo: restored.handCargo, revision: restored.exchange.revision, countRestored, revisionChanged },
          staleClaim: { probe, ack: probe, toasts: diag.toasts, alerts: diag.alerts, dialogOpen, before: { counts: beforeProbe.exchange.counts, list: beforeProbe.exchange.list, total: beforeProbe.exchange.total, cash: beforeProbe.cash, revision: beforeProbe.exchange.revision }, after: { counts: afterProbe.exchange.counts, list: afterProbe.exchange.list, total: afterProbe.exchange.total, cash: afterProbe.cash, revision: afterProbe.exchange.revision }, unchanged, nextItemNotMisSold },
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0459"] = { status: "executed", expected: "搬出再搬回后寄存架恢复且 revision 递增；旧报价确认被拒、寄存架/热钱不变、下一件未误售、无 confirmDialog", actual: summary.observed.p0459 };
        addStep(testInfo, "RN-1127-0459 搬出再搬回后点击旧确认框", rowOk ? "passed" : "failed",
          `寄存架 ${SHELF_CARGO}×${countBefore}(总${totalBefore},rev=${revisionBefore}) 报价=${quote.visible ? "可见" : "不可见"} 搬出=${carry.ok ? `成功(手持=${carry.after?.handCargo} 总${carry.after?.total})` : `失败(${carry.stage})`} 搬回=${put.ok ? `成功(总${put.after?.total} rev=${put.after?.revision})` : `失败(${put.stage}:${put.reason ?? "无"})`} 恢复=${countRestored ? "是" : "否"} rev变化=${revisionChanged ? "是" : "否"} 旧报价探针=${probe.ok ? "无错/已处理" : probe.error} 探针后不变=${unchanged ? "是" : "否"} 下一件未误售=${nextItemNotMisSold ? "是" : "否"} confirmDialog=${dialogOpen ? "出现" : "无"} 问题=${problems.length}`);
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });
    } finally {
      try {
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo }).catch(() => undefined);
        const ex = settlementId ? await readExchangeState(page, settlementId).catch(() => null) : null;
        const bag = await readBagStacks(page).catch(() => null);
        const assets = await readAccountAssets(page).catch(() => null);
        let itemCleanup = null;
        if (baseline) {
          const cur = Number(bag?.counts?.[GRADE] ?? 0);
          const want = Number(baseline.bag?.weedbag ?? 0);
          if (cur > want) {
            itemCleanup = await cleanupItemBaseline(page, GRADE, want, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          } else itemCleanup = { ok: cur === want, itemId: GRADE, current: cur, want, skipped: cur <= want };
        }
        summary.cleanup = {
          closed: true,
          exchangeResidual: ex ? { counts: ex.counts, total: ex.total, revision: ex.revision } : null,
          cash: assets?.cash ?? null,
          cashDeltaFromBaseline: baseline && assets ? Number(assets.cash ?? 0) - Number(baseline.cash ?? 0) : null,
          bagCounts: bag?.counts ?? null,
          itemCleanup,
          persistent: `GM camp1 ${SHELF_CARGO}×2（0459 搬出再搬回）留存寄存架（见 exchangeResidual）；0457 整叠出售所得热钱留存；GM 物品 ${GRADE} 增量按基线清理；无车辆/身份/时钟变更；不改产品、不提交/push。`,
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
    const p0458 = obs.p0458 ?? {};
    const p0457 = obs.p0457 ?? {};
    const p0459 = obs.p0459 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0458.panel?.open ?? false, "0458 打开走私船坞后销售面板应打开").toBe(true); // A1
    expect(p0458.panel?.viewVisible ?? false, "0458 base-sales-view 应可见").toBe(true); // A2
    expect(p0458.panel?.shelfEmptyVisible ?? false, `0458 空寄存架应显示空提示（实际=${p0458.panel?.shelfEmptyText ?? "无"}）`).toBe(true); // A3
    expect(p0458.panel?.sellingEmptyVisible ?? false, `0458 出售区应为空并显示空提示（实际=${p0458.panel?.sellingEmptyText ?? "无"}）`).toBe(true); // A4
    expect(p0458.afterWait?.exchangeTotal ?? -1, "0458 空仓核对时寄存架总数应为 0").toBe(0); // A5
    expect(p0458.afterWait?.unchanged ?? false, `0458 空仓面板等待后寄存架/热钱/背包应完全不变（cash=${p0458.afterWait?.cash ?? "无"}）`).toBe(true); // A6
    expect(p0458.panel?.primary?.sellUsable ?? true, `0458 空仓时不应存在可用出售主按钮（primary=${p0458.panel?.primary?.text ?? "无"}）`).toBe(false); // A7
    expect(p0458.problems ?? ["missing"], "0458 全流程应无问题（空提示/入口/无变化）").toEqual([]); // A8

    expect(p0457.quote?.visible ?? false, `0457 整叠报价应可见（×n 与整叠金额；quote=${JSON.stringify(p0457.quote ?? null).slice(0, 220)}）`).toBe(true); // A9
    expect(p0457.quote?.badgeOk ?? false, `0457 整叠 tile 数量徽标应为 ×${p0457.soldQty ?? "n"}（实际=${p0457.quote?.tileBadge ?? "无"}）`).toBe(true); // A10
    expect(p0457.quote?.primaryHasCount ?? false, `0457 主按钮应含所选数量 ×${p0457.soldQty ?? "n"}（实际=${p0457.quote?.primaryText ?? "无"}）`).toBe(true); // A11
    expect(p0457.quote?.primaryHasAmount ?? false, `0457 主按钮应含整叠金额（实际=${p0457.quote?.primaryText ?? "无"}）`).toBe(true); // A12
    expect(p0457.click?.ok ?? false, `0457 单击出售主按钮应成功（原因=${p0457.click?.reason ?? "无"}）`).toBe(true); // A13
    expect(p0457.soldQty ?? 0, "0457 所选叠数应 ≥2（整叠出售多件）").toBeGreaterThan(1); // A14
    expect(p0457.after?.countMatches ?? false, `0457 出售后背包该叠应扣除 ${p0457.soldQty ?? "n"} 件（实际变化=${p0457.after?.countDelta ?? "无"}）`).toBe(true); // A15
    expect(p0457.after?.cashMatches ?? false, `0457 出售后热钱增量应等于整叠金额 ${p0457.expectedAmount ?? "?"}（实际=${p0457.after?.cashDelta ?? "无"}）`).toBe(true); // A16
    expect(p0457.expectedConsistent ?? false, `0457 实际结算与所选叠数应一致：qty=${p0457.soldQty ?? "无"} × 单价 ${p0457.unitSell ?? "无"} → 期望 ${p0457.expectedAmount ?? "无"} / 实际 ${p0457.after?.cashDelta ?? "无"}`).toBe(true); // A17
    expect(p0457.problems ?? ["missing"], "0457 全流程应无问题（整叠报价/数量/金额/结算）").toEqual([]); // A18

    expect(p0459.quote?.visible ?? false, "0459 搬出前选中寄存架货物报价应可见").toBe(true); // A19
    expect(p0459.carry?.ok ?? false, `0459 搬出应成功（阶段=${p0459.carry?.stage ?? "无"}；原因=${p0459.carry?.reason ?? "无"}）`).toBe(true); // A20
    expect(p0459.carry?.after?.handCargo ?? null, "0459 搬出后手持货物应为 soft_crystal_1").toBe(SHELF_CARGO); // A21
    expect(p0459.put?.ok ?? false, `0459 搬回存入应成功（阶段=${p0459.put?.stage ?? "无"}；原因=${p0459.put?.reason ?? "无"}）`).toBe(true); // A22
    expect(p0459.restored?.countRestored ?? false, `0459 搬回后寄存架应恢复 ${p0459.countBefore ?? "n"} 件且手持空（实际=${JSON.stringify(p0459.restored ?? null)}）`).toBe(true); // A23
    expect(p0459.restored?.revisionChanged ?? false, `0459 搬出/搬回应使 exchangeRevision 变化（before=${p0459.revisionBefore ?? "无"}，after=${p0459.restored?.revision ?? "无"}）`).toBe(true); // A24
    expect(p0459.staleClaim?.unchanged ?? false, `0459 旧报价确认探针后寄存架与热钱应不变（before=${JSON.stringify(p0459.staleClaim?.before ?? null)}；after=${JSON.stringify(p0459.staleClaim?.after ?? null)}）`).toBe(true); // A25
    expect(p0459.staleClaim?.nextItemNotMisSold ?? false, "0459 旧报价确认不得误卖下一件（寄存架清单与计数应保持）").toBe(true); // A26
    expect(p0459.staleClaim?.dialogOpen ?? true, "0459 当前产品寄存架直售不应出现 confirmDialog").toBe(false); // A27
    expect(p0459.problems ?? ["missing"], "0459 全流程应无问题（搬出/搬回/旧报价失效/守恒）").toEqual([]); // A28
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A29
    expect(skippedRows, "三行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A30
  });
});
