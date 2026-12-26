/**
 * ROW-280 RN-1127-0460~0461｜单测寄存上限为100时出售一件 / 达到寄存上限后观察后续存入
 * 一句话目的：在联机自有据点默认场景（remote/sharedEstates）验证走私船坞销售面板寄存架容量上限 100（EXCHANGE_CAPACITY=100，settlementMarket.ts:8）的真实表现：① 用 GM 营地物资 camp1:only:soft_crystal_1 分块按剩余容量补足寄存架到 100 件（实测容量=100，面板 stats cap=「100/100」）→ 选中 stock:soft_crystal_1 核对报价（×n / 单价 $11,000 / 主按钮含金额）→ 单击出售 1 件 → 轮询寄存架 100→99、该 id -1、热钱 +11000（round(10000×1.1)）、其余货物不变、无 confirmDialog；② 在 99 件时真实搬运出 1 件（inspector carry → 手持 soft_crystal_1，寄存架 98）→ GM 补 2 件回到 100/100（手持仍 1）→ 面板记录满仓「存入」主按钮状态/禁用原因（源码 full → reason「寄存已满」；不预设固定文案，记录实际）→ 另发产品命令 base.exchangePut 探针记录服务端拒绝回执/toast → 硬断言寄存架仍 100（未超容/未复制/未减少）、手持仍 soft_crystal_1、背包/热钱不变、寄存+手持守恒 101；收尾若手持仍在则先售 1 件腾位再真实存入复原（记录 postCleanup）。WI DEV-G3-10 batch=G3。
 *
 * 口径说明（2026-12-18 源码核对，D:/codes/redname @ e33eb722bb 只读）：
 *   - 旧 CSV QA-28「货仓」= 销售面板寄存架（EXCHANGE_CAPACITY=100；0460「单测寄存上限为100」/0461「寄存上限」对应 `storeExchangeCargo` 按 stock.length 截断到 100、面板 stats cap=`${n}/100`）；remote/sharedEstates 不展示建筑货仓出售（同 ROW-278 方案 A）。
 *   - 寄存架出售：stock:<id> 主按钮单击直接 base.exchangeTake{sell:true} 售 1 件（baseSales.ts:155-178；exchange.ts:139-146；saleCargoPrice=round(price×1.1)，settlementMarket.ts:20-25；soft_crystal_1 price=10000 → 11000）。
 *   - 存入：base.exchangePut{settlement}（exchange.ts:105-113：exchangeBlock → ch.cargo 存在 → storeExchangeCargo 返回 0 时返回「货仓已满」，否则 ch.cargo=null+saveSettlementAssets）；面板 inbound hold tile 主按钮「存入 <name>」在 `full = stock.length >= EXCHANGE_CAPACITY` 时 reason=tr("寄存已满")，station-panel-shell 有 reason 即禁用（baseSales.ts:106,130-140；station-panel-shell/index.ts:130-136；disabled-action-field `.rn-pc-disabled-action-reason`）。
 *   - GM camp1 count 必须 1–99 整数（gmSupplies.ts:147-152），depot=当前据点（selectSupplyDepot:95-105），line.given=storeExchangeCargo 实际入账（:126-136）；故填仓按实时剩余容量分块（≤99）请求，避免满仓截断产生 pending missing。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel) → closeIntro → ensureInput → ensureOwnPlotAndHome → enterOwnSettlement → 基线（寄存架/背包/现金）；
 *   - 0460 填满→报价→售 1；0461 搬出持货→补满→观察满仓存入被拒（界面+命令探针）→守恒断言；
 *   - 硬断言只读权威：寄存架 exchangeCargo list/counts/revision、背包 g.p.inv.slots、热钱 g.p.cash、手 cargo g.loc.player.cargo、面板 DOM（tile/检查器/主按钮/disabled reason/stats/sections/confirmDialog）；g.act 回执仅辅助记录；
 *   - GM 仅 setup：camp1:only:soft_crystal_1 填仓/补仓；不刷车/不切身份/不开柜/不改时钟；无 god-guard 需求；
 *   - 截图成对 >1KB；result.json 增量中文 steps/shots + notes；日志 [chain] ISO 行首。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置：env/自有地块住宅 → 进自有据点 → 基线（寄存架 counts/total、背包、现金）
 *   RN-1127-0460 单测寄存上限为100时出售一件
 *      动作：fillExchangeToTarget(soft_crystal_1, 100)（按当前剩余容量分块 GM，记录实测容量与每次回执）→ 确认 total=100 → 选 stock:soft_crystal_1 读报价/面板 stats cap 截 00-cap100-selected.png → 单击主按钮 → 轮询 99、id-1、热钱+11000 → 截 01-cap-sold-one.png
 *      断言：A1-A13 填仓达 100、实测面板 100/100、报价可见/含金额、出售成功、总数 99、该 id -1、热钱 +11000、其余不变、无 confirmDialog、无问题
 *   RN-1127-0461 达到寄存上限后观察后续存入
 *      动作：真实搬出 soft_crystal_1 1 件（手持，寄存架 98）→ fillExchangeToTarget 补 2 件回 100 → 等面板 cap=100/100 且 hold tile 可见 → 读主按钮「存入」状态/禁用原因（不预设文案）截 02-cap-full-deposit-attempt.png → 若主按钮可用则真实点击 → 发 base.exchangePut 探针记录回执/toast → 等 900ms 读权威 → 截 03-after-deposit-attempt.png →（收尾）若手持仍在：售 1 件腾位 → 真实存入首手持货复原（记 postCleanup）
 *      断言：A14-A25 搬出 ok、补仓达 100、尝试前 total=100 且手持=soft_crystal_1、面板 cap 显示 100/100、反馈已记录、尝试后 total 仍 100、手持仍在、背包/热钱不变、寄存+手持守恒、无问题
 *   Z 收尾（finally）：关面板 → 记录寄存架残余/现金增量/手持残留 → 截 99-restored.png → attach/result → skip 检查 → 统一硬断言
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel)/进入自有聚落失败（scene：场景/站位）
 *   - input：ensureInput 失败、销售面板/tile/主按钮/搬出/存入 UI 未命中（input：菜单/按钮/option）
 *   - state：自有地块/住宅无法准备（GM rent1 租地未同步）、GM 填仓未达 100、搬出失败、补仓未回到 100、未形成满仓+手持前置（state：一次性前置/租地）
 *   - inventory：GM camp1 soft_crystal_1 按容量上限填满寄存架（最终留 100 件，记残余）；不改产品、不提交/push、不发起平台跑测
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-cap100-selected.png、01-cap-sold-one.png、02-cap-full-deposit-attempt.png、03-after-deposit-attempt.png、99-restored.png
 *
 * 断言顺序：所有行动作/截图/落盘 → skippedRows 非空则 data-precondition skip → 统一硬断言（A1-A27，按 // A* 行号同步 assert.json）。
 * 预期耗时：约 2–3 分钟（env/进据点 ~40-60s + GM 填仓 1–2 次调用 + 面板/出售/搬出/补仓/探针 ~40s；test.setTimeout 480s）。
 * 资源预算：GM 仅 setup（camp1:only:soft_crystal_1 按剩余容量分块填仓/补仓；不刷车/不切身份/不开柜/不改时钟；无 god-guard 需求）；寄存架上限 100 与搬出/存入为产品状态（失败即停不重放消耗）；现金为持久收益记 summary.cleanup.cashDelta；收尾关面板并记录残余；不改 lane/账号/共享房。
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
  readSalesPanel, closeSalesPanel, openSalescenter, clickSalesPrimary,
  readAccountAssets, closeAllG3Panels, salePriceOf,
} from "../flows/g3-dev-g3-05.mjs";
import {
  readBagStacks, readExchangeState, readSaleState, readShelfQuote, fillExchangeToTarget,
  sellShelfOneViaUi, carryOutShelfViaUi, putHeldCargoViaUi, probeGameAct, readUiDiag,
  moneyTextOf,
} from "../flows/g3-dev-g3-09.mjs";

const CASE_ID = "ROW-280";
const CASE_IDS = ["RN-1127-0460", "RN-1127-0461"];
const FILL_CARGO = "soft_crystal_1";
const CAP = 100;
const EXPECTED_SHOTS = ["00-cap100-selected.png", "01-cap-sold-one.png", "02-cap-full-deposit-attempt.png", "03-after-deposit-attempt.png", "99-restored.png"];
const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));

const steps = [];
const shots = [];
const summary = {
  wi: "DEV-G3-10", rows: {}, gm: [], setup: [], cleanup: null, observed: {},
  legacyCsvDiff: {
    names: "旧 CSV 成品/成品货物 → 当前 soft_crystal_1 成熟显影片（price=10000，居民售价 round(10000×1.1)=11000；shared/dictionaries/items-weapons.json）。",
    capacity: "RN-1127-0460/0461「单测寄存上限为100」：对应销售面板寄存架 EXCHANGE_CAPACITY=100（settlementMarket.ts:8 storeExchangeCargo 截断到 100；面板 stats cap=`${n}/100`）；建筑货仓/寄存在 remote 不可见（同 ROW-278 方案 A），本 WI 以寄存架实测容量为准。",
    depositFeedback: "RN-1127-0461「记录提示与货仓数量，不预设固定拒绝文案」：满仓时 hold tile 主按钮「存入」带 reason「寄存已满」并被禁用（baseSales.ts:130-140；station-panel-shell/index.ts:130-136），服务端 base.exchangePut 在 storeExchangeCargo 返回 0 时返回「货仓已满」（exchange.ts:105-113）；spec 记录实际 DOM 原因/回执/toast，不硬断言固定文案，硬断言容量与守恒。",
  },
  notes: [
    "源码证据（redname @ e33eb722bb 只读）：EXCHANGE_CAPACITY=100（settlementMarket.ts:8）；storeExchangeCargo 按 stock.length 截断并返回实际入账数（:103-112）；销售面板 stats cap=`${stock.length}/${EXCHANGE_CAPACITY}`（baseSales.ts:288-292）；满仓 hold 主按钮 reason=「寄存已满」禁用（baseSales.ts:130-140 + station-panel-shell:130-136 + disabled-action-field `.rn-pc-disabled-action-reason`）。",
    "GM camp1:only:soft_crystal_1 单次 count 1–99（gmSupplies.ts:147-152），depot=当前据点（:95-105），line.given=实际入账；fillExchangeToTarget 每次请求=当前剩余容量（≤99），避免 truncated pending missing。",
    "若实测寄存架能超过 100、满仓存入被放行导致手持入架/复制/丢失、或热钱/库存不守恒，保留失败截图与权威读回证据（product-bug/needs-human 候选），不改断言。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0460~0461｜单测寄存上限为100时出售一件 / 达到寄存上限后观察后续存入",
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

test.describe("ROW-280｜寄存架 100 上限出售与满仓存入边界", () => {
  test("RN-1127-0460~0461｜单测寄存上限为100时出售一件 / 达到寄存上限后观察后续存入", async ({ game }, testInfo) => {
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
      const exBase = await readExchangeState(page, settlementId, FILL_CARGO);
      const bagBase = await readBagStacks(page);
      const assetsBase = await readAccountAssets(page);
      baseline = {
        settlementId,
        exchange: { counts: exBase.counts, total: exBase.total, revision: exBase.revision },
        bagCounts: bagBase.counts,
        cash: Number(assetsBase?.cash ?? 0),
      };
      summary.observed.baseline = baseline;

      // ── RN-1127-0460 单测寄存上限为100时出售一件 ──
      await test.step("RN-1127-0460 单测寄存上限为100时出售一件", async () => {
        const problems = [];
        const price = salePriceOf(FILL_CARGO);
        const priceText = moneyTextOf(price);
        const fill = await fillExchangeToTarget(page, { settlementId, cargoId: FILL_CARGO, target: CAP, summary, testInfo, why: CASE_ID });
        summary.observed.p0460 = { attempted: true, cargoId: FILL_CARGO, price, priceText, capacity: CAP, fill: { ok: fill.ok, total: fill.total ?? null, counts: fill.counts ?? null, steps: fill.steps ?? [], reason: fill.reason ?? null } };
        if (!fill.ok) { skipRow(testInfo, "RN-1127-0460", "state", `GM 填仓未达 ${CAP}：${fill.reason ?? "unknown"}`); return; }
        const countBefore = Number(fill.counts?.[FILL_CARGO] ?? 0);
        if (countBefore < 1) { skipRow(testInfo, "RN-1127-0460", "state", `填仓后寄存架无 ${FILL_CARGO}（counts=${JSON.stringify(fill.counts)}）`); return; }
        let prePanel = null;
        const sell = await sellShelfOneViaUi(page, {
          settlementId, cargoId: FILL_CARGO, testInfo, reason: "ROW-280:0460:sell",
          onQuote: async ({ quote }) => {
            prePanel = await readSalesPanel(page);
            await shot("00-cap100-selected.png", `0460 满仓 ${FILL_CARGO}×${countBefore} 选中报价（${quote.primaryText || priceText}）与面板容量`);
          },
        });
        if (["panel", "tile", "select", "click"].includes(sell.stage) && !sell.ok) {
          skipRow(testInfo, "RN-1127-0460", "input", `满仓出售 UI 未命中（阶段=${sell.stage}）：${sell.reason ?? "unknown"}`);
          return;
        }
        await shot("01-cap-sold-one.png", "0460 满仓出售 1 件后（寄存架 100→99、热钱 +$11,000）");
        const statCap = (prePanel?.stats ?? []).find((s) => s.id === "cap") ?? null;
        const capText = String(statCap?.value ?? "");
        const capShowsFull = capText.includes(`${CAP}/${CAP}`);
        const quote = sell.quote ?? {};
        const after = sell.after ?? {};
        if (!fill.ok) problems.push(`fill:${fill.reason ?? "unknown"}`);
        if ((fill.total ?? -1) !== CAP) problems.push(`fill-total:${fill.total ?? "无"}(expect ${CAP})`);
        if (!capShowsFull) problems.push(`panel-cap:${capText || "无"}(expect ${CAP}/${CAP})`);
        if (!quote.visible) problems.push("quote-not-visible");
        if (!quote.primaryHasPrice) problems.push(`primary-price-missing(${quote.primaryText ?? "无"})`);
        if (!sell.ok) problems.push(`sell:${sell.stage}:${sell.reason ?? "unknown"}`);
        if (after.total !== CAP - 1) problems.push(`after-total:${after.total ?? "无"}(expect ${CAP - 1})`);
        if (after.itemDelta !== -1) problems.push(`item-delta:${after.itemDelta ?? "无"}`);
        if (after.cashDelta !== price) problems.push(`cash-delta:${after.cashDelta ?? "无"}(expect ${price})`);
        if (!after.otherUnchanged) problems.push("other-stock-changed");
        if (sell.dialogAfter === true) problems.push("unexpected-confirm-dialog");
        summary.observed.p0460 = {
          attempted: true, cargoId: FILL_CARGO, price, priceText, capacity: CAP,
          fill: { ok: fill.ok, total: fill.total ?? null, counts: fill.counts ?? null, steps: fill.steps ?? [], reason: fill.reason ?? null },
          beforeTotal: fill.total ?? null, countBefore, capText, capShowsFull, statCap,
          quote: { visible: Boolean(quote.visible), tileName: quote.tileName, tileBadge: quote.tileBadge, tileState: quote.tileState, primaryText: quote.primaryText, primaryHasPrice: quote.primaryHasPrice, nameOk: quote.nameOk, badgeOk: quote.badgeOk, inspectorState: quote.inspectorState },
          sell: { ok: sell.ok, stage: sell.stage, reason: sell.reason ?? null, click: sell.click ? { ok: sell.click.ok, text: sell.click.text ?? null, reason: sell.click.reason ?? null } : null },
          before: sell.before ?? null, after, dialogAfter: sell.dialogAfter ?? null, toasts: sell.toasts ?? [],
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0460"] = { status: "executed", expected: `寄存架满 ${CAP} 件（面板实测 ${CAP}/${CAP}）时出售 1 件：总数→${CAP - 1}、该 id -1、热钱 +${price}、其余货物不变、无确认弹窗`, actual: summary.observed.p0460 };
        addStep(testInfo, "RN-1127-0460 满仓出售一件", rowOk ? "passed" : "failed",
          `填仓=${fill.steps?.map((s) => `${s.chunk}${s.ok ? "✓" : "✗"}`).join("+") || "无"} 总数=${fill.total} 面板 cap=${capText || "无"} 选中=${quote.tileName}×${quote.tileBadge || countBefore} 报价=${quote.primaryText} 点击=${sell.click?.ok ? "成功" : `失败(${sell.click?.reason ?? "无"})`} 出售后总数=${after.total} id变化=${after.itemDelta} 热钱变化=${after.cashDelta}(期望 ${price}) 其余不变=${after.otherUnchanged ? "是" : "否"} 确认弹窗=${sell.dialogAfter ? "有" : "无"} 问题=${problems.length}`);
      });

      // ── RN-1127-0461 达到寄存上限后观察后续存入 ──
      await test.step("RN-1127-0461 达到寄存上限后观察后续存入", async () => {
        const problems = [];
        const carry = await carryOutShelfViaUi(page, { settlementId, cargoId: FILL_CARGO, testInfo, reason: "ROW-280:0461:carry" });
        if (!carry.ok) {
          const kind = ["panel", "tile", "select", "carry-click"].includes(carry.stage) ? "input" : "state";
          skipRow(testInfo, "RN-1127-0461", kind, `搬出制造手持货失败（阶段=${carry.stage}）：${carry.reason ?? "unknown"}`);
          return;
        }
        const fillTop = await fillExchangeToTarget(page, { settlementId, cargoId: FILL_CARGO, target: CAP, summary, testInfo, why: `${CASE_ID}:topup` });
        if (!fillTop.ok) { skipRow(testInfo, "RN-1127-0461", "state", `搬出后 GM 补仓未回到 ${CAP}：${fillTop.reason ?? "unknown"}`); return; }
        // 等面板刷新到 100/100 且 hold tile / 主按钮状态可见
        const panelWait = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.stats ?? []).some((s) => s.id === "cap" && String(s.value ?? "").includes(`${CAP}/${CAP}`)) && (p.tiles ?? []).some((t) => t.tile === "hold")), { timeoutMs: 8_000, pollMs: 250, label: "ROW-280:0461:panel-full", log: false });
        if (!panelWait.ok) {
          const op = await openSalescenter(page, { testInfo, reason: "ROW-280:0461:reopen" });
          if (op.ok) await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.stats ?? []).some((s) => s.id === "cap" && String(s.value ?? "").includes(`${CAP}/${CAP}`)) && (p.tiles ?? []).some((t) => t.tile === "hold")), { timeoutMs: 5_000, pollMs: 250, label: "ROW-280:0461:panel-full2", log: false }).catch(() => undefined);
        }
        const preState = await readSaleState(page, settlementId);
        const beforeTotal = preState.exchange.total;
        const beforeHand = preState.handCargo ?? null;
        if (beforeTotal !== CAP || beforeHand !== FILL_CARGO) {
          skipRow(testInfo, "RN-1127-0461", "state", `未形成满仓+手持前置（total=${beforeTotal}，hand=${beforeHand ?? "无"}）`);
          return;
        }
        const observed = await putHeldCargoViaUi(page, { settlementId, testInfo, reason: "ROW-280:0461:observe", expectSuccess: false });
        const obsPanel = await readSalesPanel(page);
        const capStat = (obsPanel.stats ?? []).find((s) => s.id === "cap") ?? null;
        const capText = String(capStat?.value ?? "");
        const capShowsFull = capText.includes(`${CAP}/${CAP}`);
        const holdTilePresent = (obsPanel.tiles ?? []).some((t) => t.tile === "hold");
        const primary = observed.primary ?? { visible: false, text: "", disabled: null, reason: "" };
        await shot("02-cap-full-deposit-attempt.png", `0461 满仓 ${CAP}/${CAP} 且手持 ${FILL_CARGO} 时「存入」主按钮状态（${primary.text || "无"}，禁用=${primary.disabled}，原因=${primary.reason || "无"}）`);
        // 若主按钮可用则真实点击（记录界面反馈；不预设文案）
        const uiClick = { attempted: false, ok: false, text: primary.text ?? "", reason: null };
        if (primary.visible && primary.disabled === false) {
          uiClick.attempted = true;
          const c = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /存入/ });
          uiClick.ok = c.ok;
          uiClick.reason = c.ok ? null : (c.reason ?? "click-failed");
          await page.waitForTimeout(600).catch(() => undefined);
        }
        const probe = await probeGameAct(page, "base.exchangePut", { settlement: settlementId }, { timeoutMs: 5_000 });
        await page.waitForTimeout(900).catch(() => undefined);
        const diag = await readUiDiag(page);
        const afterState = await readSaleState(page, settlementId);
        await shot("03-after-deposit-attempt.png", "0461 满仓存入尝试后（寄存架仍 100、手持仍在、无复制/丢失）");
        const afterTotal = afterState.exchange.total;
        const afterHand = afterState.handCargo ?? null;
        const invUnchanged = JSON.stringify(sortedObj(afterState.bag.counts)) === JSON.stringify(sortedObj(preState.bag.counts));
        const cashUnchanged = afterState.cash === preState.cash;
        const totalStill = afterTotal === CAP;
        const handStill = afterHand === FILL_CARGO;
        const conservation = (afterTotal + (afterHand ? 1 : 0)) === (CAP + 1) && afterTotal <= CAP;
        const feedbackRecorded = Boolean(
          (primary.visible && (primary.text || primary.reason)) || uiClick.attempted
          || (probe && (probe.ok === false || probe.error)) || (diag.toasts ?? []).length > 0 || (diag.alerts ?? []).length > 0
          || capShowsFull || primary.disabled === true || String(primary.reason ?? "").length > 0,
        );
        if (beforeTotal !== CAP) problems.push(`pre-total:${beforeTotal}`);
        if (beforeHand !== FILL_CARGO) problems.push(`pre-hand:${beforeHand ?? "无"}`);
        if (!capShowsFull) problems.push(`panel-cap:${capText || "无"}(expect ${CAP}/${CAP})`);
        if (!feedbackRecorded) problems.push("feedback-not-recorded");
        if (!totalStill) problems.push(`after-total:${afterTotal}(expect ${CAP})`);
        if (afterTotal > CAP) problems.push(`over-capacity:${afterTotal}`);
        if (!handStill) problems.push(`hand-changed:${afterHand ?? "无"}(expect ${FILL_CARGO})`);
        if (!invUnchanged) problems.push(`inv-changed:${JSON.stringify(preState.bag.counts)}->${JSON.stringify(afterState.bag.counts)}`);
        if (!cashUnchanged) problems.push(`cash-changed:${preState.cash}->${afterState.cash}`);
        if (!conservation) problems.push(`conservation:total=${afterTotal},hand=${afterHand ? 1 : 0}`);
        // 收尾复原：若手持仍在，先售 1 件腾位再真实存入手持货（记录 postCleanup）
        const postCleanup = { attempted: false, ok: false, steps: [] };
        if (afterHand) {
          postCleanup.attempted = true;
          const freeSlot = await sellShelfOneViaUi(page, { settlementId, cargoId: FILL_CARGO, testInfo, reason: "ROW-280:0461:freeSlot" });
          postCleanup.steps.push({ action: "sell1", ok: freeSlot.ok, stage: freeSlot.stage ?? null, reason: freeSlot.reason ?? null, totalAfter: freeSlot.after?.total ?? null, cashDelta: freeSlot.after?.cashDelta ?? null });
          if (freeSlot.ok) {
            const put = await putHeldCargoViaUi(page, { settlementId, testInfo, reason: "ROW-280:0461:restorePut", expectSuccess: true });
            postCleanup.steps.push({ action: "putBack", ok: put.ok, stage: put.stage ?? null, reason: put.reason ?? null, handAfter: put.after?.handCargo ?? null, totalAfter: put.after?.total ?? null });
            postCleanup.ok = Boolean(put.ok);
          }
          await shot("04-restored-after-cleanup.png", "0461 收尾复原（售 1 件腾位后把手持货真实存入，寄存架回到 100 且手持清空）").catch((err) => log("复原截图失败", String(err?.message ?? err)));
        }
        const cleanState = await readSaleState(page, settlementId);
        summary.observed.p0461 = {
          attempted: true, cargoId: FILL_CARGO,
          carry: { ok: carry.ok, stage: carry.stage, reason: carry.reason ?? null, before: carry.before, after: carry.after, toasts: carry.toasts ?? [] },
          fillTop: { ok: fillTop.ok, total: fillTop.total ?? null, counts: fillTop.counts ?? null, steps: fillTop.steps ?? [], reason: fillTop.reason ?? null },
          before: { counts: preState.exchange.counts, total: beforeTotal, handCargo: beforeHand, cash: preState.cash, revision: preState.exchange.revision },
          panel: { capText, capShowsFull, holdTilePresent, primary, bodySnippet: String(obsPanel.bodyText ?? "").slice(0, 240), tiles: (obsPanel.tiles ?? []).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })) },
          uiClick, probe, ack: probe, toasts: diag.toasts ?? [], alerts: diag.alerts ?? [], dialogOpen: null,
          after: { counts: afterState.exchange.counts, total: afterTotal, handCargo: afterHand, cash: afterState.cash, revision: afterState.exchange.revision },
          totalStill, handStill, invUnchanged, cashUnchanged, conservation, feedbackRecorded,
          postCleanup,
          final: { counts: cleanState.exchange.counts, total: cleanState.exchange.total, handCargo: cleanState.handCargo ?? null, cash: cleanState.cash },
          problems,
        };
        const rowOk = problems.length === 0;
        summary.rows["RN-1127-0461"] = { status: "executed", expected: `满仓 ${CAP}/${CAP} 且手持 1 件时尝试存入被拒/无效果：寄存架仍 ${CAP}（不超容）、手持仍在、背包/热钱不变、寄存+手持守恒=${CAP + 1}（记录实际提示/原因，不预设文案）`, actual: summary.observed.p0461 };
        addStep(testInfo, "RN-1127-0461 达到寄存上限后观察后续存入", rowOk ? "passed" : "failed",
          `搬出=${carry.ok ? `成功(总${carry.after?.total},手持=${carry.after?.handCargo})` : `失败(${carry.stage})`} 补仓=${fillTop.ok ? `成功(总${fillTop.total})` : `失败(${fillTop.reason ?? "无"})`} 尝试前=总${beforeTotal}/手持${beforeHand} 面板 cap=${capText || "无"} hold=${holdTilePresent ? "有" : "无"} 主按钮=${primary.text || "无"}(可见=${primary.visible},禁用=${primary.disabled},原因=${primary.reason || "无"}) 界面点击=${uiClick.attempted ? (uiClick.ok ? "已点" : `失败(${uiClick.reason})`) : "未点(禁用)"} 探针=${probe.ok ? "无错/已处理" : probe.error} toasts=${JSON.stringify((diag.toasts ?? []).slice(0, 3))} 尝试后=总${afterTotal}/手持${afterHand} 不超容=${afterTotal <= CAP ? "是" : "否"} 手持仍在=${handStill ? "是" : "否"} 背包不变=${invUnchanged ? "是" : "否"} 热钱不变=${cashUnchanged ? "是" : "否"} 守恒=${conservation ? "是" : "否"} 收尾复原=${postCleanup.attempted ? (postCleanup.ok ? "成功" : `失败(${postCleanup.steps.map((s) => `${s.action}:${s.ok}`).join("/")})`) : "无需"} 问题=${problems.length}`);
      });
    } finally {
      try {
        await closeSalesPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
        await closeAllG3Panels(page, { testInfo }).catch(() => undefined);
        const ex = settlementId ? await readExchangeState(page, settlementId).catch(() => null) : null;
        const bag = await readBagStacks(page).catch(() => null);
        const assets = await readAccountAssets(page).catch(() => null);
        summary.cleanup = {
          closed: true,
          exchangeResidual: ex ? { counts: ex.counts, total: ex.total, revision: ex.revision } : null,
          cash: assets?.cash ?? null,
          cashDeltaFromBaseline: baseline && assets ? Number(assets.cash ?? 0) - Number(baseline.cash ?? 0) : null,
          bagCounts: bag?.counts ?? null,
          handCargoResidual: summary.observed.p0461?.final?.handCargo ?? null,
          persistent: `GM camp1 ${FILL_CARGO} 填满寄存架至 ${CAP} 件（0460 售 1 后 99；0461 搬出 1→补 2 回 100→收尾售 1 腾位并存回手持→回到 100 件，handCargo 清空）；寄存在架 100 件为持久残余（exchangeResidual）；售出所得现金增量见 cashDeltaFromBaseline；无车辆/身份/时钟变更；不改产品、不提交/push。`,
        };
        await shot("99-restored.png", "收尾关闭面板后的据点场景（寄存架 100 件、手持清空记录）").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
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
    const p0460 = obs.p0460 ?? {};
    const p0461 = obs.p0461 ?? {};
    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });

    expect(p0460.fill?.ok ?? false, `0460 GM 填仓应成功（原因=${p0460.fill?.reason ?? "无"}）`).toBe(true); // A1
    expect(p0460.fill?.total ?? 0, `0460 填仓后寄存架总数应达 ${CAP}（实测容量）`).toBe(CAP); // A2
    expect(p0460.beforeTotal ?? 0, "0460 出售前寄存架总数应为 100").toBe(CAP); // A3
    expect(p0460.capShowsFull ?? false, `0460 面板容量 stats 应实测显示 ${CAP}/${CAP}（实际=${p0460.capText ?? "无"}）`).toBe(true); // A4
    expect(p0460.quote?.visible ?? false, `0460 满仓选中货物报价应可见（${p0460.quote?.primaryText ?? "无"}）`).toBe(true); // A5
    expect(p0460.quote?.primaryHasPrice ?? false, `0460 主按钮报价应含单件售价 ${p0460.priceText ?? "?"}（实际=${p0460.quote?.primaryText ?? "无"}）`).toBe(true); // A6
    expect(p0460.sell?.ok ?? false, `0460 满仓单击出售应成功（阶段=${p0460.sell?.stage ?? "无"}；原因=${p0460.sell?.reason ?? "无"}）`).toBe(true); // A7
    expect(p0460.after?.total ?? -1, `0460 出售 1 件后寄存架总数应为 ${CAP - 1}`).toBe(CAP - 1); // A8
    expect(p0460.after?.itemDelta ?? 0, "0460 出售后该货物计数应仅减少 1 件").toBe(-1); // A9
    expect(p0460.after?.cashDelta ?? 0, "0460 出售 1 件后热钱应增加 11000（round(10000×1.1)）").toBe(11000); // A10
    expect(p0460.after?.otherUnchanged ?? false, "0460 出售后寄存架其余货物计数应不变").toBe(true); // A11
    expect(p0460.dialogAfter === false, "0460 寄存架单击直售不应出现 confirmDialog").toBe(true); // A12
    expect(p0460.problems ?? ["missing"], "0460 全流程应无问题（填仓/容量/报价/出售/金额/守恒）").toEqual([]); // A13

    expect(p0461.carry?.ok ?? false, `0461 真实搬出 1 件制造手持货应成功（阶段=${p0461.carry?.stage ?? "无"}；原因=${p0461.carry?.reason ?? "无"}）`).toBe(true); // A14
    expect(p0461.fillTop?.ok ?? false, `0461 搬出后 GM 补仓应回到 ${CAP}（原因=${p0461.fillTop?.reason ?? "无"}）`).toBe(true); // A15
    expect(p0461.before?.total ?? -1, "0461 存入尝试前寄存架应为满仓 100").toBe(CAP); // A16
    expect(p0461.before?.handCargo ?? null, "0461 存入尝试前应手持 1 件 soft_crystal_1").toBe(FILL_CARGO); // A17
    expect(p0461.panel?.capShowsFull ?? false, `0461 满仓面板 stats 应实测显示 ${CAP}/${CAP}（实际=${p0461.panel?.capText ?? "无"}）`).toBe(true); // A18
    expect(p0461.feedbackRecorded ?? false, "0461 应记录到满仓存入反馈（主按钮状态/禁用原因/点击/探针回执/toast）").toBe(true); // A19
    expect(p0461.after?.total ?? -1, `0461 满仓存入尝试后寄存架总数应仍为 ${CAP}（未超容/未减少）`).toBe(CAP); // A20
    expect(p0461.after?.handCargo ?? null, "0461 满仓存入尝试后手持货应仍在（未存入）").toBe(FILL_CARGO); // A21
    expect(p0461.invUnchanged ?? false, "0461 满仓存入尝试后背包物品计数应不变").toBe(true); // A22
    expect(p0461.conservation ?? false, `0461 寄存+手持应守恒（total=${p0461.after?.total ?? "无"} + hand=${p0461.after?.handCargo ?? "无"} = ${CAP + 1} 且不超容）`).toBe(true); // A23
    expect(p0461.cashUnchanged ?? false, "0461 满仓存入尝试后热钱应不变").toBe(true); // A24
    expect(p0461.problems ?? ["missing"], "0461 全流程应无问题（搬出/补仓/满仓反馈/不超容/守恒）").toEqual([]); // A25
    expect(badShots.map((s) => s), "证据截图缺失或过小（>1KB）").toEqual([]); // A26
    expect(skippedRows, "两行业务均应真实执行（不允许行跳过冒充通过）").toEqual([]); // A27
  });
});
