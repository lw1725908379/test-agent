/**
 * ROW-281 RN-1127-0486~0487｜出售整叠后修改叠数再确认旧报价 / 非本据点居民或突袭封锁期尝试出售
 * 一句话目的：在联机自有据点默认场景（remote/sharedEstates）通过走私船坞（salescenter）销售面板真实 UI 验证：① 住宅产成品 weedbag_* 按叠出售（tile `inv:<slot>` 显示 ×n 与整叠金额，主按钮「出售 <名称> ×n <金额>」，单击一次整叠结算，base.sellItem offer{settlement,slot,id,count,revision}）→ 记录整叠报价并售出（背包 -n、热钱 +round(sell×1.1×n)）→ 新增一叠后用背包右键「拆分堆叠」/itemAmount 弹窗（「拆出 1 件」）真实修改叠数（UI 未命中时同源产品命令 player.splitBagStack 兜底并记 via）→ 用旧 offer（旧 slot/count/revision）发 base.sellItem 探针等价「旧报价确认」→ 硬断言旧报价被拒：热钱不变、背包各叠数量/槽位不变（新叠未被误售）、无 confirmDialog → 再对各新叠走真实 UI 出售，核对实际出售件数与累计结算；② 非本据点居民权限边界：用产品 travel.go 进入其它据点（非自有），GM 落架 1 件 soft_crystal_1，打开当地走私船坞销售面板 → 记录 block 提示（源码「只有本据点居民可出售」）、selling 段不渲染、无可用出售主按钮 → 发 base.exchangeTake{sell:true} 探针 → 硬断言外据点寄存架/热钱/背包不变；突袭封锁分支因 GM raid 会现场刷 raider/离线洗劫并持久锁 5min–1h（污染共享账号与持久基地）不触发，记 limitation 与源码锚点。WI DEV-G3-11 batch=G3。
 *
 * 口径说明（2026-12-18 源码核对，D:/codes/redname @ e33eb722bb 只读）：
 *   - 整叠出售：baseSales.ts:43,190-201（PRODUCE=/^(weedbag|crystal|powder)_/；inv:<slot>；badge ×n；state/主按钮金额=saleItemPrice(id,n)=round(item.sell×1.1×n)；offer{settlement,slot,id,count:st.n,revision:produceSaleRevision}）→ base.sellItem → settlementMarket.ts:31-42 sellBaseItem（saleResident、revision===produceSaleRevision、stack.id/stack.n===count、isSaleProduce(/^weedbag_/)、takeItemAt 整叠扣除、collectGeneratedCash(saleItemPrice)、markProduceSold(revision+1)、saveSettlementAssets）。
 *   - 修改叠数：背包右键物品格 → 上下文菜单「拆分堆叠」（ui/panels/inventory.ts:243-275）→ itemAmount 弹窗（inventory.ts:296-339；amount-dialog-view `.rn-pc-amount-dialog-view`/`.rn-pc-amount-input`，确认「拆出 N 件」）→ player.splitBagStack{from,count,expected}（boxCommands.ts:239-254，sameStack 校验原叠）。
 *   - 权限：exchangeBlock（settlementMarket.ts:85-93）对出售/存入校验本据点居民（world.settlements[...plots].some(p=>p.id===myPlotId(g))，否则「只有本据点居民可出售」）与突袭封锁（ownBase.raidLockUntilH > clockH →「突袭封锁期间无法使用商人」）；销售面板 block 显示于 `.rn-pc-base-sales-block`（baseSales.ts:204,333-334；base-sales-view:116,168），block 时 selling 段不渲染、shelf tile primary 为空，base.sellItem/base.exchangeTake 命令先经 exchangeBlock 拒绝。
 *   - 突袭封锁：GM raid（backend/remote/gm.ts:258 → admin economy.gm.estate TRIGGER_RAID → gm/economy.go:236-346 现场 SIM_COMMAND_KIND_TRIGGER_RAID 刷 raider 攻基地 或 离线结算；estate_actions.go:473-540 现场先锁 5 分钟、破防延长 1 小时并可能洗劫仓内物品）——共享账号队列下执行有持久副作用，不触发，记 limitation（CSV 条件为「非本据点居民或突袭封锁期」，同一 exchangeBlock 检查函数已由非本据点居民分支覆盖）。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → enterOwnSettlement（自有据点）→ 基线（背包/寄存架/现金/自有 settlementId）；
 *   - 0486 在自有据点执行（整叠出售 + 拆分改叠数 + 旧报价探针 + 新叠出售）；0487 进入其它据点执行非居民权限边界后返回自有据点收尾；
 *   - 硬断言只读权威：背包 g.p.inv.slots/counts（各叠 slot/id/n）、热钱 g.p.cash、寄存架 exchangeCargo/revision、场景 locId、面板 DOM（blockText/sections/tiles/primary/confirmDialog）；g.act 回执仅辅助记录；
 *   - GM 仅 setup/清理：giveItemsAndClaim 发 weedbag_*（pending 时回 motel 签收再返回自有据点）、camp1:only:soft_crystal_1 落外据点寄存架、收尾按基线清理 GM 物品增量；
 *   - 截图成对 >1KB；result.json 增量中文 steps/shots + notes；日志 [chain] ISO 行首；无红名/刷敌/开柜/时钟（不触发突袭），不需要 god-guard。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/自有地块住宅 → 进自有据点 → 基线（背包 counts 选零基线 grade、寄存架、现金、ownSettlementId）
 *   RN-1127-0486 出售整叠后修改叠数再确认旧报价
 *      动作：ensureBagStacks(weedbag_*, 3) → 取最大叠(slot/n0) → 选 inv:<slot> 读整叠报价截 00-stack-quote-before-sale.png → 单击主按钮售出整叠 → 轮询背包-n0、热钱+round(sell×1.1×n0) → 截 01-stack-sold.png → 再发 3 件 → 背包右键「拆分堆叠」拆出 1 件（真实 UI，失败则同源命令兜底记 via）→ 重开销售面板看修改后的叠分布截 02-after-stack-modified.png → 旧 offer(slot/count/revision) 发 base.sellItem 探针 → 等 900ms 读权威截 03-stale-quote-after.png → 逐叠真实 UI 出售新叠 → 截 04-fresh-stack-sold.png
 *      断言：A1-A17 整叠报价可见（×n/金额）且售出金额/件数匹配、修改叠数成功且总量守恒、旧报价探针后热钱/背包不变且无 confirmDialog、新叠全部售出且累计金额匹配、无问题
 *   RN-1127-0487 非本据点居民或突袭封锁期尝试出售
 *      动作：确保背包含可售产成品（不足补 1）→ 找非自有据点并 enterOwnSettlement 进入（失败换候选，仍失败 state skip）→ 确认 locId=settlement:<foreign> → GM 落架 soft_crystal_1×1 到外据点寄存架 → 打开当地销售面板 → 读 blockText/sections/主按钮/寄存架 tile 截 05-foreign-panel-blocked.png → 选 stock tile 读主按钮/block → 用当前 offer 发 base.exchangeTake{sell:true} 探针 → 等 900ms 读权威截 06-foreign-sell-attempt-after.png
 *      断言：A18-A24 成功进入外据点、面板打开、block 提示非空、selling 段不渲染、无可用出售主按钮、外据点寄存架/热钱/背包不变、无问题（突袭封锁分支记录 limitation，不伪造）
 *   Z 收尾（finally）：关面板 → 返回自有据点（若在外据点）→ 记录自有/外据点寄存架残余、现金增量、背包残留 → GM 物品增量按基线清理 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败、无法进入任一非自有据点（scene：场景/站位）
 *   - input：ensureInput 失败、销售面板/inv tile/主按钮/寄存架 tile 未命中（input：菜单/按钮/option）
 *   - state：自有地块/住宅无法准备（GM rent1 租地未同步）、GM 物品/货物未落袋、无可形成叠的产成品、修改叠数拆分失败且同源命令兜底仍失败（state：一次性前置/租地）
 *   - inventory：GM 物品 weedbag_* 按基线清理；外据点寄存架 soft_crystal_1×1 记残余
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-stack-quote-before-sale.png、01-stack-sold.png、02-after-stack-modified.png、03-stale-quote-after.png、
 *   04-fresh-stack-sold.png、05-foreign-panel-blocked.png、06-foreign-sell-attempt-after.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A26，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 3–5 分钟（GM 签收/可能 motel 往返 + 背包拆分 UI + 外据点往返 + 多叠出售；test.setTimeout 600s）。
 * 资源预算：GM 仅 setup/清理（giveItemsAndClaim 发 weedbag_*（pending 时回 motel 签收再返回自有据点）、camp1:only:soft_crystal_1 落外据点寄存架，收尾按基线清理 GM 物品增量）；无红名/刷敌/开柜/时钟（不触发突袭，不需要 god-guard）；0487 进入其它据点后返回自有据点收尾；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { pollUntil } from "../flows/poll.mjs";
import {
  ensureOwnPlotAndHome, enterOwnSettlement, readBaseRuntime, cleanupItemBaseline,
} from "../flows/g3-dev-g3-01.mjs";
import {
  readSalesPanel, closeSalesPanel, openSalescenter, selectSalesTile, readConfirmDialog,
  readAccountAssets, closeAllG3Panels, supplyCargoToExchange, PRODUCE_CARGO,
} from "../flows/g3-dev-g3-05.mjs";
import {
  PRODUCE_RE, PRODUCE_NAME, readBagStacks, findStackForGrade, readExchangeState, readSaleState,
  sellProduceStackViaUi, splitStackViaUi, probeGameAct, readUiDiag, ensureBagStacks,
  findForeignSettlement, moneyTextOf, saleItemAmountOf, produceSellPriceOf,
} from "../flows/g3-dev-g3-09.mjs";

const CASE_ID = "ROW-281";
const CASE_IDS = ["RN-1127-0486", "RN-1127-0487"];
const GRADE_PREF = ["weedbag_common", "weedbag_epic", "weedbag_legendary"];
const FOREIGN_CARGO = "soft_crystal_1";
const EXPECTED_SHOTS = [
  "00-stack-quote-before-sale.png", "01-stack-sold.png", "02-after-stack-modified.png", "03-stale-quote-after.png",
  "04-fresh-stack-sold.png", "05-foreign-panel-blocked.png", "06-foreign-sell-attempt-after.png", "99-restored.png",
];
const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));
const gradeStacks = (bag, grade) => (bag?.stacks ?? []).filter((s) => s.id === grade).map((s) => ({ slot: s.slot, id: s.id, n: s.n }));
const stacksEqual = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-11", rows: {}, gm: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV weedbag/crystal/powder 产物 → 当前背包物品 weedbag_common 普通青果（sell=4000）/weedbag_epic 精选青果（6000）/weedbag_legendary 顶级青果（8000），stack=10；PRODUCE=/^(weedbag|crystal|powder)_/ 中仅 weedbag_* 通过 isSaleProduce（settlementMarket.ts:24）。",
    stackSaleConfirm: "RN-1127-0486「尝试用旧报价确认」：当前 remote 背包产成品整叠出售单击直售无 confirmDialog（baseSales.ts:190-201）；旧报价确认以同源产品命令 base.sellItem（旧 slot/id/count/revision offer）探针等价验证，回执仅辅助记录，硬断言看权威热钱/背包守恒与未误售。",
    modifyStackUi: "RN-1127-0486「修改叠数」：产品 UI 路径=背包右键菜单「拆分堆叠」→ itemAmount 弹窗输入拆出数量→确认「拆出 N 件」（inventory.ts:243-339 → player.splitBagStack）；UI 未命中时以同源产品命令 player.splitBagStack 兜底并记 via。",
    permissionBoundary: "RN-1127-0487「非本据点居民或突袭封锁期」：以非本据点居民条件执行（真实 travel.go 进入其它据点 → 当地销售面板 block=只有本据点居民可出售 → base.exchangeTake 探针被拒）；突袭封锁分支因 GM raid 会现场刷 raider/离线洗劫并持久锁 5min–1h（gm/economy.go:236-346、estate_actions.go:473-540）在共享账号队列中不触发，记 limitation（同一 exchangeBlock 检查 settlementMarket.ts:85-93）。",
  },
  notes: [
    "源码证据（redname @ e33eb722bb 只读）：整叠出售 baseSales.ts:43,190-201 → base.sellItem → settlementMarket.ts:31-42 sellBaseItem（revision===produceSaleRevision、stack.id/stack.n===count、isSaleProduce/^weedbag_/、整叠扣除、collectGeneratedCash(saleItemPrice=round(sell×1.1×n))、markProduceSold(revision+1)）；旧报价失效依赖 revision 与叠数校验。",
    "修改叠数：ui/panels/inventory.ts:243-339（右键「拆分堆叠」/itemAmount 弹窗/[data-rn-component=amount-dialog-view] .rn-pc-amount-input/确认「拆出 N 件」）→ core/systems/boxCommands.ts:239-254 player.splitBagStack（sameStack 校验原叠）。",
    "权限边界：settlementMarket.ts:85-93 exchangeBlock（非本据点居民→只有本据点居民可出售；突袭封锁→突袭封锁期间无法使用商人）；baseSales.ts:204,333-334 + base-sales-view:116,168（blockText `.rn-pc-base-sales-block`、block 时 selling 段不渲染、shelf tile primary 为空）。GM raid 为现场 raider/离线洗劫+持久锁，未触发（limitation 记录，不伪造状态）。",
    "若实测旧 offer 被错误接受并出售新叠/误卖、或外据点非居民出售未被拒、或客户端 produceSaleRevision 镜像不同步导致新叠 UI 出售被拒，保留失败截图与权威读回证据（product-bug/needs-human 候选），不改断言。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0486~0487｜出售整叠后修改叠数再确认旧报价 / 非本据点居民或突袭封锁期尝试出售",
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

test.describe("ROW-281｜住宅产物整叠出售与权限边界", () => {
  test("RN-1127-0486~0487｜出售整叠后修改叠数再确认旧报价 / 非本据点居民或突袭封锁期尝试出售", async ({ game }, testInfo) => {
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

    let ownSettlementId = null;
    let foreignSettlementId = null;
    let grade = GRADE_PREF[0];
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
      ownSettlementId = own.state.settlementId;
      summary.observed.entry = { settlementId: ownSettlementId, plotId: own.state.plotId };
      const enter = await enterOwnSettlement(page, ownSettlementId, { testInfo, why: `${CASE_ID}:enter`, timeoutMs: 120_000 });
      addStep(testInfo, "S0 进入自有聚落", enter.ok ? "passed" : "failed", `目标据点=${ownSettlementId} 方式=${enter.how ?? "无"} 场景=${enter.locId ?? "无"} 原因=${enter.reason ?? "无"}`);
      if (!enter.ok) {
        for (const id of CASE_IDS) skipRow(testInfo, id, "scene", `进入自有聚落 ${ownSettlementId} 失败：${enter.reason ?? "unknown"}`);
        throw new Error( `data-precondition: 进入自有聚落失败（${enter.reason ?? "unknown"}）`);
      }
      const bagBase = await readBagStacks(page);
      grade = GRADE_PREF.find((g) => !(Number(bagBase.counts?.[g] ?? 0) > 0)) ?? GRADE_PREF[0];
      const exBase = await readExchangeState(page, ownSettlementId);
      const assetsBase = await readAccountAssets(page);
      baseline = {
        ownSettlementId, grade,
        bagCounts: bagBase.counts, gradeBaseline: Number(bagBase.counts?.[grade] ?? 0),
        exchange: { counts: exBase.counts, total: exBase.total, revision: exBase.revision },
        cash: Number(assetsBase?.cash ?? 0),
      };
      summary.observed.baseline = baseline;

      // ── RN-1127-0486 出售整叠后修改叠数再确认旧报价 ──
      await test.step("RN-1127-0486 出售整叠后修改叠数再确认旧报价", async () => {
        const problems = [];
        const unitSell = produceSellPriceOf(grade);
        const gave1 = await ensureBagStacks(page, { settlementId: ownSettlementId, grade, count: 3, summary, testInfo, why: CASE_ID });
        if (!gave1.ok) { skipRow(testInfo, "RN-1127-0486", "state", `GM 物品 ${grade} 未落袋：${gave1.reason ?? "unknown"}`); return; }
        const bag1 = await readBagStacks(page);
        const target = findStackForGrade(bag1, grade);
        if (!target || target.n < 2) { skipRow(testInfo, "RN-1127-0486", "state", `未形成可整叠出售的 ${grade} 叠（最大叠=${target?.n ?? 0}，counts=${JSON.stringify(bag1.counts)}）`); return; }
        const n0 = target.n;
        const amount0 = saleItemAmountOf(grade, n0);
        const sell1 = await sellProduceStackViaUi(page, {
          settlementId: ownSettlementId, grade, slot: target.slot, testInfo, reason: "ROW-281:0486:sell1",
          onQuote: async ({ quote }) => {
            await shot("00-stack-quote-before-sale.png", `0486 选中住宅产物整叠报价（${quote.tileName || PRODUCE_NAME[grade] || grade} ×${n0} ${moneyTextOf(amount0)}）`);
          },
        });
        if (["panel", "tile", "select", "click"].includes(sell1.stage) && !sell1.ok) {
          skipRow(testInfo, "RN-1127-0486", "input", `整叠出售 UI 未命中（阶段=${sell1.stage}）：${sell1.reason ?? "unknown"}`);
          return;
        }
        await shot("01-stack-sold.png", "0486 整叠出售后（背包该叠扣除、热钱按整叠金额入账）");
        const oldOffer = sell1.oldOffer ?? { settlement: ownSettlementId, slot: target.slot, id: grade, count: n0, revision: null };
        const q1 = sell1.quote ?? {};
        if (!sell1.ok) problems.push(`sell1:${sell1.stage}:${sell1.reason ?? "unknown"}`);
        if (!q1.visible) problems.push("sell1-quote-not-visible");
        if (!q1.badgeOk) problems.push(`sell1-badge:${q1.tileBadge ?? "无"}(expect ×${n0})`);
        if (!q1.primaryHasCount || !q1.primaryHasAmount) problems.push(`sell1-primary-quote:${q1.primaryText ?? "无"}`);
        if (!(n0 >= 2)) problems.push(`sell1-qty:${n0}`);
        if (!sell1.after?.countMatches) problems.push(`sell1-count:${sell1.after?.countDelta ?? "无"}(expect -${n0})`);
        if (!sell1.after?.cashMatches) problems.push(`sell1-cash:${sell1.after?.cashDelta ?? "无"}(expect ${amount0})`);

        // 阶段 B：新增一叠并修改叠数（真实背包右键「拆分堆叠」；失败用同源产品命令兜底记 via）
        const gave2 = await ensureBagStacks(page, { settlementId: ownSettlementId, grade, count: 3, summary, testInfo, why: `${CASE_ID}:modify` });
        if (!gave2.ok) { skipRow(testInfo, "RN-1127-0486", "state", `修改叠数阶段 GM 物品 ${grade} 未落袋：${gave2.reason ?? "unknown"}`); return; }
        const bag2 = await readBagStacks(page);
        const stack2 = findStackForGrade(bag2, grade);
        if (!stack2 || stack2.n < 2) { skipRow(testInfo, "RN-1127-0486", "state", `未形成可拆分叠（最大叠=${stack2?.n ?? 0}，counts=${JSON.stringify(bag2.counts)}）`); return; }
        const n2 = stack2.n;
        const split = await splitStackViaUi(page, { grade, count: 1, testInfo, reason: "ROW-281:0486:split" });
        const bagMod = await readBagStacks(page);
        const modifiedStacks = gradeStacks(bagMod, grade);
        const modifiedTotal = Number(bagMod.counts?.[grade] ?? 0);
        if (!split.ok) problems.push(`split:${split.stage}:${split.reason ?? "unknown"}`);
        if (modifiedTotal !== n2) problems.push(`split-conservation:${n2}->${modifiedTotal}`);

        const reopened = await openSalescenter(page, { testInfo, reason: "ROW-281:0486:reopen" });
        if (!reopened.ok) { skipRow(testInfo, "RN-1127-0486", "input", `修改叠数后重开销售面板失败：${reopened.reason ?? "unknown"}`); return; }
        const invTilesWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => String(t.tile).startsWith("inv:"))), { timeoutMs: 6_000, pollMs: 200, label: "ROW-281:0486:inv-tiles", log: false });
        await shot("02-after-stack-modified.png", `0486 修改叠数后（${grade} 叠分布 ${modifiedStacks.map((s) => `slot${s.slot}×${s.n}`).join(" / ") || "无"}，拆分 via=${split.via ?? "failed"}）`);
        if (!invTilesWait.ok) problems.push("inv-tiles-missing-after-modify");

        // 阶段 C：旧报价确认（无 confirmDialog；旧 slot/count/revision offer 重放）
        await page.waitForTimeout(300).catch(() => undefined);
        const beforeProbe = await readSaleState(page, ownSettlementId);
        const probe = await probeGameAct(page, "base.sellItem", oldOffer, { timeoutMs: 5_000 });
        await page.waitForTimeout(900).catch(() => undefined);
        const afterProbe = await readSaleState(page, ownSettlementId);
        const dialogAfter = await readConfirmDialog(page);
        const diag = await readUiDiag(page);
        await shot("03-stale-quote-after.png", "0486 旧报价确认探针后（热钱/背包新叠不变、未误售）");
        const sameCash = afterProbe.cash === beforeProbe.cash;
        const sameBagCounts = JSON.stringify(sortedObj(afterProbe.bag.counts)) === JSON.stringify(sortedObj(beforeProbe.bag.counts));
        const sameStacks = stacksEqual(gradeStacks(afterProbe.bag, grade), gradeStacks(beforeProbe.bag, grade));
        const staleUnchanged = sameCash && sameBagCounts && sameStacks;
        const dialogOpen = Boolean(dialogAfter?.open === true);
        if (!staleUnchanged) problems.push(`stale-changed:cash=${beforeProbe.cash}->${afterProbe.cash},stacks=${JSON.stringify(gradeStacks(beforeProbe.bag, grade))}->${JSON.stringify(gradeStacks(afterProbe.bag, grade))}`);
        if (dialogOpen) problems.push("unexpected-confirm-dialog");

        // 阶段 D：新叠逐个真实 UI 出售并核对实际出售量与结算
        const preFresh = await readSaleState(page, ownSettlementId);
        const freshStacksBefore = gradeStacks(preFresh.bag, grade);
        const expectedFreshTotal = freshStacksBefore.reduce((n, s) => n + saleItemAmountOf(grade, s.n), 0);
        const freshSales = [];
        for (let i = 0; i < 6; i += 1) {
          const b = await readBagStacks(page);
          const st = findStackForGrade(b, grade);
          if (!st) break;
          const r = await sellProduceStackViaUi(page, { settlementId: ownSettlementId, grade, slot: st.slot, testInfo, reason: `ROW-281:0486:fresh${i + 1}` });
          freshSales.push({ slot: st.slot, n: st.n, ok: r.ok, stage: r.stage ?? null, reason: r.reason ?? null, soldQty: r.target?.n ?? null, expectedAmount: r.expectedAmount ?? null, cashDelta: r.after?.cashDelta ?? null, quoteVisible: r.quote?.visible ?? false, quoteText: r.quote?.primaryText ?? "" });
          if (!r.ok) break;
        }
        const final = await readSaleState(page, ownSettlementId);
        await shot("04-fresh-stack-sold.png", "0486 新叠经真实 UI 出售后（核对实际出售件数与累计结算）");
        const freshQty = freshSales.reduce((n, x) => n + (Number(x.soldQty) || 0), 0);
        const freshCash = final.cash - preFresh.cash;
        const freshAllOk = freshSales.length > 0 && freshSales.every((x) => x.ok);
        const freshQtyMatches = freshAllOk && freshQty === modifiedTotal && Number(final.bag.counts?.[grade] ?? 0) === 0;
        const freshCashMatches = freshAllOk && freshSales.every((x) => x.ok && x.cashDelta === x.expectedAmount) && freshCash === expectedFreshTotal;
        if (!freshAllOk) problems.push(`fresh-sales:${freshSales.map((x) => `${x.slot}×${x.n}:${x.ok ? "ok" : x.stage}`).join("/") || "none"}`);
        if (!freshQtyMatches) problems.push(`fresh-qty:${freshQty}(expect ${modifiedTotal}),left=${Number(final.bag.counts?.[grade] ?? 0)}`);
        if (!freshCashMatches) problems.push(`fresh-cash:${freshCash}(expect ${expectedFreshTotal})`);

        summary.observed.p0486 = {
          attempted: true, grade, unitSell, give1: gave1, give2: gave2,
          sell1: {
            ok: sell1.ok, stage: sell1.stage, reason: sell1.reason ?? null, soldQty: n0, expectedAmount: amount0, oldOffer,
            quote: { visible: Boolean(q1.visible), tileName: q1.tileName, tileBadge: q1.tileBadge, tileState: q1.tileState, primaryText: q1.primaryText, badgeOk: q1.badgeOk, primaryHasCount: q1.primaryHasCount, primaryHasAmount: q1.primaryHasAmount, tileStateHasAmount: q1.tileStateHasAmount, inspectorState: q1.inspectorState },
            after: sell1.after ?? null,
          },
          split: { ok: split.ok, via: split.via ?? null, stage: split.stage ?? null, reason: split.reason ?? null, count: split.count ?? 1, ui: split.ui ?? null, probe: split.probe ?? null, before: split.before ?? null, after: split.after ?? null },
          modified: { stacks: modifiedStacks, total: modifiedTotal, n2, conserved: modifiedTotal === n2, quoteTiles: (await readSalesPanel(page)).tiles?.filter((t) => String(t.tile).startsWith("inv:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })) ?? [] },
          stale: {
            probe, ack: probe, toasts: diag.toasts ?? [], alerts: diag.alerts ?? [], dialogOpen, sameCash, sameBagCounts, sameStacks, unchanged: staleUnchanged,
            before: { cash: beforeProbe.cash, bagCounts: beforeProbe.bag.counts, stacks: gradeStacks(beforeProbe.bag, grade), produceRevision: beforeProbe.produceRevision },
            after: { cash: afterProbe.cash, bagCounts: afterProbe.bag.counts, stacks: gradeStacks(afterProbe.bag, grade), produceRevision: afterProbe.produceRevision },
          },
          fresh: {
            stacksBefore: freshStacksBefore, expectedFreshTotal, sales: freshSales, qty: freshQty, cashDelta: freshCash,
            allOk: freshAllOk, qtyMatches: freshQtyMatches, cashMatches: freshCashMatches,
            finalBagCounts: final.bag.counts, finalCash: final.cash, finalProduceRevision: final.produceRevision,
          },
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0486"] = { status: "executed", expected: "整叠报价可见并整叠结算（件数/金额匹配）；修改叠数后旧报价确认被拒（热钱/新叠不变、未误售）；新叠真实出售件数与累计金额匹配", actual: summary.observed.p0486 };
        addStep(testInfo, "RN-1127-0486 出售整叠后修改叠数再确认旧报价", rowOk ? "passed" : "failed",
          `整叠=${grade}×${n0} 单价=${unitSell} 报价=${q1.visible ? "可见" : "不可见"}(${q1.primaryText ?? "无"}) 首售=${sell1.ok ? `成功(-${sell1.after?.countDelta}件,+${sell1.after?.cashDelta})` : `失败(${sell1.stage}:${sell1.reason ?? "无"})`} 再发=${gave2.afterTotal - gave2.beforeTotal}件 拆分=${split.ok ? `成功(via=${split.via},${modifiedStacks.map((s) => `slot${s.slot}×${s.n}`).join("/")})` : `失败(${split.stage}:${split.reason ?? "无"})`} 旧报价探针=${probe.ok ? "无错/已处理" : probe.error} 旧报价后不变=${staleUnchanged ? "是" : "否"} 新叠出售=${freshSales.map((x) => `${x.slot}×${x.n}:${x.ok ? "ok" : "fail"}`).join("/") || "无"} 总件数=${freshQty}/${modifiedTotal} 新叠金变化=${freshCash}(期望 ${expectedFreshTotal}) 问题=${problems.length}`);
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });

      // ── RN-1127-0487 非本据点居民或突袭封锁期尝试出售 ──
      await test.step("RN-1127-0487 非本据点居民或突袭封锁期尝试出售", async () => {
        const problems = [];
        let bagNow = await readBagStacks(page);
        const produceTotal = Object.entries(bagNow.produceCounts ?? {}).reduce((n, [, v]) => n + (Number(v) || 0), 0);
        let gaveF = null;
        if (produceTotal === 0) {
          gaveF = await ensureBagStacks(page, { settlementId: ownSettlementId, grade, count: 1, summary, testInfo, why: `${CASE_ID}:foreign-pre` });
          if (!gaveF.ok) { skipRow(testInfo, "RN-1127-0487", "state", `GM 物品 ${grade} 未落袋（非居民出售前置）：${gaveF.reason ?? "unknown"}`); return; }
        }
        const find = await findForeignSettlement(page, ownSettlementId);
        if (!find.ok) { skipRow(testInfo, "RN-1127-0487", "state", `找不到可用的非自有据点候选：${find.source}`); return; }
        const attempts = [];
        for (const cand of (find.candidates ?? []).slice(0, 3)) {
          const ent = await enterOwnSettlement(page, cand, { testInfo, why: `${CASE_ID}:foreign-enter`, timeoutMs: 120_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          attempts.push({ id: cand, ok: ent?.ok === true, how: ent?.how ?? null, reason: ent?.reason ?? null });
          if (ent?.ok) { foreignSettlementId = cand; break; }
        }
        if (!foreignSettlementId) { skipRow(testInfo, "RN-1127-0487", "scene", `无法进入任一非自有据点（${JSON.stringify(attempts)}）`); return; }
        const rtForeign = await readBaseRuntime(page);
        const locForeign = rtForeign?.locId ?? null;
        const foreignEntered = locForeign === `settlement:${foreignSettlementId}`;
        if (!foreignEntered) { skipRow(testInfo, "RN-1127-0487", "scene", `进入外据点后 locId 不符（${locForeign ?? "无"}，期望 settlement:${foreignSettlementId}）`); return; }

        const sup = await supplyCargoToExchange(page, foreignSettlementId, FOREIGN_CARGO, 1, { summary, testInfo, why: `${CASE_ID}:foreign-supply` });
        const exForeign0 = await readExchangeState(page, foreignSettlementId, FOREIGN_CARGO);
        const opened = await openSalescenter(page, { testInfo, reason: "ROW-281:0487:open" });
        if (!opened.ok) { skipRow(testInfo, "RN-1127-0487", "input", `打开外据点销售面板失败（阶段=${opened.stage ?? "无"}）：${opened.reason ?? "unknown"}`); return; }
        const secWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && p.viewVisible), { timeoutMs: 5_000, pollMs: 200, label: "ROW-281:0487:panel", log: false }).catch(() => ({ ok: false }));
        await page.waitForTimeout(500).catch(() => undefined);
        const panel0 = await readSalesPanel(page);
        const tileKey = `stock:${FOREIGN_CARGO}`;
        const tilePresent = (panel0.tiles ?? []).some((t) => t.tile === tileKey);
        let sel = null;
        if (tilePresent) sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
        await page.waitForTimeout(250).catch(() => undefined);
        const panelSel = await readSalesPanel(page);
        await shot("05-foreign-panel-blocked.png", `0487 外据点（${foreignSettlementId}）销售面板权限阻断（block=${panelSel.blockText || "无"}；selling 段缺失/无可用出售主按钮）`);
        const blockText = String(panelSel.blockText || panel0.blockText || "");
        const blockPresent = blockText.trim().length > 0;
        const sections = panelSel.sections ?? [];
        const sectionIds = sections.map((s) => s.id);
        const sellingSectionPresent = sectionIds.includes("selling");
        const shelfSection = sections.find((s) => s.id === "shelf") ?? null;
        const primaryText = String(panelSel.primary?.text ?? "");
        const primarySellUsable = Boolean(panelSel.primary?.visible && panelSel.primary?.disabled === false && /出售/.test(primaryText));
        const beforeProbe = await readSaleState(page, foreignSettlementId);
        const listBefore = [...(beforeProbe.exchange.list ?? [])];
        const revBefore = beforeProbe.exchange.revision;
        const probeOffer = { settlement: foreignSettlementId, index: Math.max(0, listBefore.indexOf(FOREIGN_CARGO)), id: FOREIGN_CARGO, revision: revBefore, sell: true };
        const probe = await probeGameAct(page, "base.exchangeTake", probeOffer, { timeoutMs: 5_000 });
        await page.waitForTimeout(900).catch(() => undefined);
        const afterProbe = await readSaleState(page, foreignSettlementId);
        const dialogAfter = await readConfirmDialog(page);
        const diag = await readUiDiag(page);
        await shot("06-foreign-sell-attempt-after.png", "0487 外据点出售探针后（寄存架/热钱/背包均不变）");
        const foreignStockUnchanged = afterProbe.exchange.total === beforeProbe.exchange.total
          && JSON.stringify(afterProbe.exchange.list) === JSON.stringify(beforeProbe.exchange.list)
          && JSON.stringify(sortedObj(afterProbe.exchange.counts)) === JSON.stringify(sortedObj(beforeProbe.exchange.counts));
        const cashUnchanged = afterProbe.cash === beforeProbe.cash;
        const bagUnchanged = JSON.stringify(sortedObj(afterProbe.bag.counts)) === JSON.stringify(sortedObj(beforeProbe.bag.counts))
          && stacksEqual(gradeStacks(afterProbe.bag, grade), gradeStacks(beforeProbe.bag, grade));
        const stateUnchanged = foreignStockUnchanged && cashUnchanged && bagUnchanged;
        if (!panelSel.open) problems.push("foreign-panel-not-open");
        if (!blockPresent) problems.push("block-text-missing");
        if (sellingSectionPresent) problems.push("selling-section-rendered-for-nonresident");
        if (primarySellUsable) problems.push(`sell-primary-usable(${primaryText})`);
        if (!foreignStockUnchanged) problems.push(`foreign-stock-changed:${JSON.stringify(beforeProbe.exchange.counts)}->${JSON.stringify(afterProbe.exchange.counts)}`);
        if (!cashUnchanged) problems.push(`cash-changed:${beforeProbe.cash}->${afterProbe.cash}`);
        if (!bagUnchanged) problems.push(`bag-changed:${JSON.stringify(beforeProbe.bag.counts)}->${JSON.stringify(afterProbe.bag.counts)}`);
        summary.observed.p0487 = {
          attempted: true, ownSettlementId, foreignSettlementId, locForeign, foreignEntered, attempts, give: gaveF,
          supply: { ok: sup.ok, given: sup.given ?? 0, depotId: sup.depotId ?? null, depot: sup.depot ?? null, before: sup.before?.counts ?? null, after: sup.after?.counts ?? null, reason: sup.reason ?? null },
          foreignStockBefore: { counts: exForeign0.counts, total: exForeign0.total, revision: exForeign0.revision },
          panel: {
            open: panelSel.open, viewVisible: panelSel.viewVisible, title: panelSel.title, blockText, blockPresent,
            sectionIds, sellingSectionPresent, shelfSection: shelfSection ? { id: shelfSection.id, tiles: shelfSection.tiles, emptyText: shelfSection.emptyText } : null,
            tiles: (panelSel.tiles ?? []).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state, picked: t.picked })),
            tilePresent, select: sel ? { ok: sel.ok, reason: sel.reason ?? null } : null,
            primary: { visible: panelSel.primary?.visible ?? false, text: primaryText, disabled: panelSel.primary?.disabled ?? null, reason: panelSel.primary?.reason ?? "", sellUsable: primarySellUsable },
            stats: panelSel.stats ?? [], bodySnippet: String(panelSel.bodyText ?? "").slice(0, 260),
          },
          probeOffer, probe, ack: probe, toasts: diag.toasts ?? [], alerts: diag.alerts ?? [], dialogOpen: dialogAfter?.open ?? null,
          before: { counts: beforeProbe.exchange.counts, list: beforeProbe.exchange.list, cash: beforeProbe.cash, bagCounts: beforeProbe.bag.counts, stacks: gradeStacks(beforeProbe.bag, grade) },
          after: { counts: afterProbe.exchange.counts, list: afterProbe.exchange.list, cash: afterProbe.cash, bagCounts: afterProbe.bag.counts, stacks: gradeStacks(afterProbe.bag, grade) },
          foreignStockUnchanged, cashUnchanged, bagUnchanged, stateUnchanged,
          raidLock: { tested: false, reason: "GM raid (economy.gm.estate TRIGGER_RAID) 会现场刷 raider bot 攻基地或离线结算洗劫并写入 5min–1h 持久 raid_until（gm/economy.go:236-346；estate_actions.go:473-540），在共享账号队列中触发会污染后续用例与持久基地，未执行；CSV 条件为『非本据点居民或突袭封锁期』，同一 exchangeBlock 检查已由非本据点居民分支覆盖（settlementMarket.ts:90）", source: "settlementMarket.ts:85-93; backend/remote/gm.ts:258; redname-server/services/economy/internal/service/gm/estate_actions.go:473-540" },
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0487"] = { status: "executed", expected: "非本据点居民在其它据点销售面板被限制（block 提示非空、selling 段不渲染、无可用出售主按钮），出售探针被拒且寄存架/热钱/背包不变（突袭封锁分支 limitation 记录）", actual: summary.observed.p0487 };
        addStep(testInfo, "RN-1127-0487 非本据点居民尝试出售", rowOk ? "passed" : "failed",
          `外据点=${foreignSettlementId}（进入=${foreignEntered ? "成功" : "失败"}，loc=${locForeign}）GM落架=${sup.ok ? `+${sup.given}` : `失败(${sup.reason ?? "无"})`} 面板=${panelSel.open ? "打开" : "未打开"} block=${blockText || "无"} selling段=${sellingSectionPresent ? "渲染" : "不渲染"} 寄存架tile=${tilePresent ? "有" : "无"} 主按钮=${primaryText || "无"}(可用=${primarySellUsable ? "是" : "否"}) 探针=${probe.ok ? "无错/已处理" : probe.error} toasts=${JSON.stringify((diag.toasts ?? []).slice(0, 3))} 外据点库存不变=${foreignStockUnchanged ? "是" : "否"} 热钱不变=${cashUnchanged ? "是" : "否"} 背包不变=${bagUnchanged ? "是" : "否"} 突袭封锁分支=limitation(未触发) 问题=${problems.length}`);
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
      });
    } finally {
      try {
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo }).catch(() => undefined);
        let returnedOwn = null;
        if (ownSettlementId) {
          const cur = await readBaseRuntime(page).catch(() => null);
          if (cur?.locId !== `settlement:${ownSettlementId}`) {
            returnedOwn = await enterOwnSettlement(page, ownSettlementId, { testInfo, why: `${CASE_ID}:return-own`, timeoutMs: 120_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          } else returnedOwn = { ok: true, how: "already" };
        }
        const exOwn = ownSettlementId ? await readExchangeState(page, ownSettlementId).catch(() => null) : null;
        const exForeign = foreignSettlementId ? await readExchangeState(page, foreignSettlementId).catch(() => null) : null;
        const bag = await readBagStacks(page).catch(() => null);
        const assets = await readAccountAssets(page).catch(() => null);
        let itemCleanup = null;
        if (baseline) {
          const cur = Number(bag?.counts?.[grade] ?? 0);
          const want = Number(baseline.gradeBaseline ?? 0);
          if (cur > want) {
            itemCleanup = await cleanupItemBaseline(page, grade, want, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
          } else itemCleanup = { ok: cur === want, itemId: grade, current: cur, want, skipped: cur <= want };
        }
        summary.cleanup = {
          closed: true, returnedOwn,
          ownExchangeResidual: exOwn ? { counts: exOwn.counts, total: exOwn.total, revision: exOwn.revision } : null,
          foreignExchangeResidual: exForeign ? { settlementId: foreignSettlementId, counts: exForeign.counts, total: exForeign.total, revision: exForeign.revision } : null,
          cash: assets?.cash ?? null,
          cashDeltaFromBaseline: baseline && assets ? Number(assets.cash ?? 0) - Number(baseline.cash ?? 0) : null,
          bagCounts: bag?.counts ?? null, itemCleanup, grade,
          persistent: `0486 整叠出售所得热钱留存（记录 cashDeltaFromBaseline）；GM 物品 ${grade} 增量按基线清理；外据点 ${foreignSettlementId ?? "无"} 寄存架 ${FOREIGN_CARGO}×${exForeign?.total ?? 0} 记残余（未售出，权限拒绝）；无车辆/身份/时钟/突袭状态；不改产品、不提交/push。`,
        };
        await shot("99-restored.png", "收尾返回自有据点后的场景（记录自有/外据点寄存架残余与现金）").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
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
    const p0486 = obs.p0486 ?? {};
    const p0487 = obs.p0487 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0486.sell1?.ok ?? false, `0486 整叠出售应成功（阶段=${p0486.sell1?.stage ?? "无"}；原因=${p0486.sell1?.reason ?? "无"}）`).toBe(true); // A1
    expect(p0486.sell1?.quote?.visible ?? false, `0486 整叠报价应可见（×n/金额；实际=${p0486.sell1?.quote?.primaryText ?? "无"}）`).toBe(true); // A2
    expect(p0486.sell1?.quote?.badgeOk ?? false, `0486 整叠 tile 数量徽标应为 ×${p0486.sell1?.soldQty ?? "n"}（实际=${p0486.sell1?.quote?.tileBadge ?? "无"}）`).toBe(true); // A3
    expect(p0486.sell1?.quote?.primaryHasCount ?? false, "0486 主按钮应含整叠数量 ×n").toBe(true); // A4
    expect(p0486.sell1?.quote?.primaryHasAmount ?? false, "0486 主按钮应含整叠金额").toBe(true); // A5
    expect(p0486.sell1?.soldQty ?? 0, "0486 整叠出售所选数量应 ≥2").toBeGreaterThan(1); // A6
    expect(p0486.sell1?.after?.countMatches ?? false, `0486 整叠出售后背包应扣除 ${p0486.sell1?.soldQty ?? "n"} 件（实际变化=${p0486.sell1?.after?.countDelta ?? "无"}）`).toBe(true); // A7
    expect(p0486.sell1?.after?.cashMatches ?? false, `0486 整叠出售后热钱应增加 ${p0486.sell1?.expectedAmount ?? "?"}（实际=${p0486.sell1?.after?.cashDelta ?? "无"}）`).toBe(true); // A8
    expect(p0486.give2?.ok ?? false, `0486 修改叠数阶段 GM 物品应落袋（原因=${p0486.give2?.reason ?? "无"}）`).toBe(true); // A9
    expect(p0486.split?.ok ?? false, `0486 修改叠数（拆分堆叠）应成功（via=${p0486.split?.via ?? "无"}；阶段=${p0486.split?.stage ?? "无"}；原因=${p0486.split?.reason ?? "无"}）`).toBe(true); // A10
    expect(p0486.modified?.conserved ?? false, `0486 修改叠数后产成品总件数应守恒（${p0486.modified?.n2 ?? "无"}→${p0486.modified?.total ?? "无"}，stacks=${JSON.stringify(p0486.modified?.stacks ?? [])}）`).toBe(true); // A11
    expect(p0486.stale?.unchanged ?? false, `0486 旧报价确认后热钱/背包应不变（未成交/未误售；before=${JSON.stringify(p0486.stale?.before ?? null)}；after=${JSON.stringify(p0486.stale?.after ?? null)}）`).toBe(true); // A12
    expect(p0486.stale?.dialogOpen ?? true, "0486 当前产品整叠出售不应出现 confirmDialog").toBe(false); // A13
    expect(p0486.fresh?.allOk ?? false, `0486 新叠真实 UI 出售应全部成功（${JSON.stringify(p0486.fresh?.sales ?? [])}）`).toBe(true); // A14
    expect(p0486.fresh?.qtyMatches ?? false, `0486 新叠实际出售件数应等于修改后总件数 ${p0486.modified?.total ?? "?"}（实际=${p0486.fresh?.qty ?? "无"}，剩余=${JSON.stringify(p0486.fresh?.finalBagCounts ?? null)}）`).toBe(true); // A15
    expect(p0486.fresh?.cashMatches ?? false, `0486 新叠累计结算应匹配各叠金额之和 ${p0486.fresh?.expectedFreshTotal ?? "?"}（实际=${p0486.fresh?.cashDelta ?? "无"}）`).toBe(true); // A16
    expect(p0486.problems ?? ["missing"], "0486 全流程应无问题（整叠报价/售出/改叠数/旧报价失效/新叠结算）").toEqual([]); // A17

    expect(p0487.foreignEntered ?? false, `0487 应成功进入非自有据点（${p0487.foreignSettlementId ?? "无"}，loc=${p0487.locForeign ?? "无"}，attempts=${JSON.stringify(p0487.attempts ?? [])}）`).toBe(true); // A18
    expect(p0487.panel?.open ?? false, "0487 外据点销售面板应可打开").toBe(true); // A19
    expect(p0487.panel?.blockPresent ?? false, `0487 非本据点居民应显示权限阻断提示（实际 block=${p0487.panel?.blockText ?? "无"}）`).toBe(true); // A20
    expect(p0487.panel?.sellingSectionPresent ?? true, `0487 非本据点居民 panel 不应渲染 selling 段（sections=${JSON.stringify(p0487.panel?.sectionIds ?? [])}）`).toBe(false); // A21
    expect(p0487.panel?.primary?.sellUsable ?? true, `0487 非本据点居民不应存在可用出售主按钮（primary=${p0487.panel?.primary?.text ?? "无"}）`).toBe(false); // A22
    expect(p0487.stateUnchanged ?? false, `0487 非居民出售探针被拒且外据点寄存架/热钱/背包不变（stockUnchanged=${p0487.foreignStockUnchanged ?? "无"},cashUnchanged=${p0487.cashUnchanged ?? "无"},bagUnchanged=${p0487.bagUnchanged ?? "无"}）`).toBe(true); // A23
    expect(p0487.problems ?? ["missing"], "0487 全流程应无问题（权限阻断/无变化；突袭封锁 limitation 记录）").toEqual([]); // A24
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A25
    expect(skippedRows, "两行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A26
  });
});
