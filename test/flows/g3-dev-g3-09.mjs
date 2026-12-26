/**
 * g3-dev-g3-09：ROW-279~281 走私船坞寄存架/住宅产成品出售、容量边界与权限边界辅助（ROW-279/280/281 共用）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 销售面板（salescenter，remote/sharedEstates）：
 *   - 寄存架 tile `stock:<id>`：name/badge `×n`/state 单件售价（money(round(price×1.1))）；主按钮「出售 <name> <money>」单击直接
 *     `base.exchangeTake {settlement,index,id,revision,sell:true}`（baseSales.ts:155-178；exchange.ts:139-146 →
 *     removeExchangeCargo + collectGeneratedCash(saleCargoPrice)）；无 confirmDialog/多选/数量步进。
 *   - 寄存架容量 EXCHANGE_CAPACITY=100（settlementMarket.ts:8）；storeExchangeCargo 截断到 100 并返回实际入账数；
 *     面板 stats `cap` 显示 `n/100`；满仓时手持货 `hold` tile 主按钮「存入」带 reason「寄存已满」被禁用
 *     （baseSales.ts:130-140；station-panel-shell/index.ts:130-136；disabled-action-field 原因文本 `.rn-pc-disabled-action-reason`）。
 *   - 搬出：inspector 动作 `carry`（base.exchangeTake sell:false → liftBaseCargo 手持）；搬回：`hold` tile 主按钮「存入」
 *     （base.exchangePut → storeExchangeCargo）；每次增删都使 exchangeRevision+1（settlementMarket.ts:76-82）。
 *   - 背包产成品整叠出售（`baseSales.ts:43,190-201`）：PRODUCE=/^(weedbag|crystal|powder)_/ → tile `inv:<slot>`，
 *     badge `×n`，state/主按钮金额 = saleItemPrice(id,n)=round(item.sell×1.1×n) → `base.sellItem offer{settlement,slot,id,count:n,revision:produceSaleRevision}`
 *     → sellBaseItem（settlementMarket.ts:31-42）校验 resident/revision/stack.id+count/isSaleProduce(/^weedbag_/)/整叠扣除/入账/markProduceSold(revision+1)。
 *   - 权限：exchangeBlock（settlementMarket.ts:85-93）对出售/存入校验本据点居民（否则「只有本据点居民可出售」）与突袭封锁
 *     （ownBase.raidLockUntilH > clockH →「突袭封锁期间无法使用商人」）；销售面板 blockReason 显示在 `.rn-pc-base-sales-block`，
 *     block 时 selling 段不渲染且 shelf tile primary 为空（baseSales.ts:204-228）。
 * - 修改叠数：背包右键菜单「拆分堆叠」→ itemAmount 弹窗（`.rn-pc-amount-dialog-view` / `.rn-pc-amount-input` / 确认「拆出 N 件」）
 *   → `player.splitBagStack {from,count,expected}`（boxCommands.ts:239-254）；UI 未命中时以同源产品命令兜底并记录 via。
 * - GM 营地物资：camp1:only:<cargo> count 1–99，depot=当前据点（gmSupplies.ts:95-180；实际入账 line.given，满仓 message「走私船坞货仓已满」）。
 *
 * 约束：只读权威（寄存架 exchangeCargo/exchangeRevision、背包 g.p.inv.slots、热钱 g.p.cash、面板 DOM）；
 * 产品命令探针（base.sellItem/base.exchangeTake/base.exchangePut/player.splitBagStack）仅作旧报价/拒绝回执与 UI 兜底记录，
 * g.act 回执不代替结算；GM 只做 setup/清理（货物/物品/租地由 g3-01）；不写死坐标。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import {
  readSalesPanel, closeSalesPanel, openSalescenter, selectSalesTile, clickSalesPrimary,
  clickSalesInspectorAction, readConfirmDialog, readExchangeStock, supplyCargoToExchange,
  readAccountAssets, salePriceOf, PRODUCE_CARGO,
} from "./g3-dev-g3-05.mjs";
import {
  readInvCounts, readUiSnapshot, giveItemsAndClaim, enterOwnSettlement, readBaseRuntime,
} from "./g3-dev-g3-01.mjs";

const PRODUCT_ROOT = path.resolve(import.meta.dirname, "../../../redname");

export const PRODUCE_RE = /^(weedbag|crystal|powder)_/;
export const PRODUCE_NAME = Object.freeze({
  weedbag_common: "普通青果", weedbag_epic: "精选青果", weedbag_legendary: "顶级青果",
  crystal_sailboat: "水晶帆船",
});
const SELL_FALLBACK = { weedbag_common: 4000, weedbag_epic: 6000, weedbag_legendary: 8000, crystal_sailboat: 60000 };
let itemSellCache = null;
/** 产品物品字典单价（items-weapons.json items[].sell ?? price）。 */
export function produceSellPriceOf(id) {
  if (!itemSellCache) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT_ROOT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
      const rows = Array.isArray(doc.items) ? doc.items : Object.values(doc.items ?? {});
      itemSellCache = new Map(rows.filter((r) => r?.id).map((r) => [String(r.id), Number(r.sell ?? r.price ?? 0) || 0]));
    } catch { itemSellCache = new Map(); }
  }
  const v = itemSellCache.get(String(id));
  if (v && v > 0) return v;
  return SELL_FALLBACK[id] ?? 0;
}
export function moneyTextOf(n) { return "$" + Math.round(Math.abs(Number(n) || 0)).toLocaleString("en-US"); }
/** saleItemPrice(id,count) = round(sell × 1.1 × count)（settlementMarket.ts:20-25）。 */
export function saleItemAmountOf(id, count) { return Math.round(produceSellPriceOf(id) * 1.1 * Number(count)); }

/** 读背包槽位/计数（权威 g.p.inv.slots），并附带每个已占用槽的 raw stack 快照（供 splitBagStack expected）。 */
export async function readBagStacks(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const p = g?.p ?? null;
    if (!p || !p.inv) return { ok: false, reason: "no-inv", stacks: [], counts: {}, slots: [], produceCounts: {} };
    const stacks = [];
    const counts = {};
    const slots = [];
    for (let i = 0; i < (p.inv.slots?.length ?? 0); i += 1) {
      const s = p.inv.slots[i];
      if (!s || !s.id) { slots.push(null); continue; }
      const raw = { ...s };
      if (raw.n === undefined) raw.n = 1;
      const entry = { slot: i, id: String(s.id), n: Number(s.n ?? 1), raw };
      stacks.push(entry);
      slots.push(entry);
      counts[entry.id] = (counts[entry.id] ?? 0) + entry.n;
    }
    const produceCounts = {};
    for (const [id, n] of Object.entries(counts)) if (/^(weedbag|crystal|powder)_/.test(id)) produceCounts[id] = n;
    return { ok: true, stacks, counts, slots, produceCounts };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), stacks: [], counts: {}, slots: [], produceCounts: {} }));
}

/** 在背包中挑某 grade 的一叠（默认取件数最多的一叠；minN 可要求至少 n 件）。 */
export function findStackForGrade(bag, grade, { minN = 1 } = {}) {
  const list = (bag?.stacks ?? []).filter((s) => s.id === grade && s.n >= minN).sort((a, b) => b.n - a.n);
  return list[0] ?? null;
}

/** 读客户端镜像的 produceSaleRevision（面板 offer 使用的字段：onlineHomestead.base/exchange.produceSaleRevision）。 */
export async function readProduceRevision(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const home = g?.p?.onlineHomestead ?? null;
    const ex = home?.base ?? home?.exchange ?? null;
    return {
      revision: Number(ex?.produceSaleRevision ?? 0),
      source: home?.base ? "home.base" : home?.exchange ? "home.exchange" : "none",
      hasBase: Boolean(home?.base), hasExchange: Boolean(home?.exchange),
    };
  }).catch(() => ({ revision: 0, source: "error", hasBase: false, hasExchange: false }));
}

/** 读寄存架权威状态（client exchangeCargo mirror，同 sales panel 数据源）。 */
export async function readExchangeState(page, settlementId, focusId = null) {
  const ex = await readExchangeStock(page, settlementId, focusId);
  const list = Array.isArray(ex.list) ? ex.list : [];
  const counts = ex.counts ?? {};
  return {
    ok: ex.ok === true, counts, list, listLen: list.length, total: list.length,
    revision: Number(ex.revision ?? 0), focusId, focusCount: focusId ? Number(counts[focusId] ?? 0) : null,
    target: ex.target ?? null,
  };
}

/** 一次性读出售相关完整快照（寄存架+热钱+背包+produceSaleRevision+手持货）。 */
export async function readSaleState(page, settlementId) {
  const [exchange, assets, bag, rev] = await Promise.all([
    readExchangeState(page, settlementId),
    readAccountAssets(page),
    readBagStacks(page),
    readProduceRevision(page),
  ]);
  return {
    ok: exchange.ok && Boolean(assets?.ok) && bag.ok,
    exchange,
    cash: Number(assets?.cash ?? 0),
    identity: assets?.identity ?? null,
    handCargo: assets?.handCargo ?? null,
    bag,
    produceRevision: rev.revision,
    produceRevisionSource: rev.source,
  };
}

/** 读背包产成品整叠报价（inv:<slot> tile + 检查器 + 主按钮）。 */
export async function readProduceQuote(page, { slot, grade, count, amount }) {
  const panel = await readSalesPanel(page);
  const tileKey = `inv:${slot}`;
  const tile = (panel.tiles ?? []).find((t) => t.tile === tileKey) ?? null;
  const expectedName = PRODUCE_NAME[grade] ?? null;
  const amountText = moneyTextOf(amount);
  const countTag = `×${count}`;
  const primaryText = String(panel.primary?.text ?? "");
  const tileState = String(tile?.state ?? "");
  const inspState = String(panel.inspector?.state ?? "");
  const badgeOk = String(tile?.badge ?? "") === countTag;
  const nameOk = Boolean(tile && (!expectedName || String(tile.name ?? "").includes(expectedName)));
  const primaryUsable = Boolean(panel.primary?.visible && panel.primary?.disabled === false);
  const quote = {
    tileKey, tileFound: Boolean(tile), tileName: tile?.name ?? "", tileBadge: tile?.badge ?? "", tileState,
    tilePicked: Boolean(tile?.picked), expectedName, countTag, amountText, nameOk, badgeOk,
    tileStateHasAmount: tileState.includes(amountText),
    inspectorTitle: panel.inspector?.title ?? "", inspectorState: inspState,
    inspectorHasAmount: inspState ? (inspState.includes(amountText) || inspState.includes(String(amount))) : null,
    primaryText, primaryVisible: Boolean(panel.primary?.visible), primaryDisabled: panel.primary?.disabled ?? null,
    primaryHasCount: primaryText.includes(countTag), primaryHasAmount: primaryText.includes(amountText), primaryUsable,
    blockText: panel.blockText ?? "", bodySnippet: String(panel.bodyText ?? "").slice(0, 220),
  };
  quote.visible = quote.tileFound && quote.nameOk && quote.badgeOk && quote.tilePicked && primaryUsable
    && /出售/.test(primaryText) && quote.primaryHasCount && quote.primaryHasAmount && quote.tileStateHasAmount;
  return quote;
}

/** 读寄存架货物报价（stock:<id> tile + 检查器 + 主按钮；countBefore 给定时校验 badge ×n）。 */
export async function readShelfQuote(page, { cargoId, countBefore = null, price = salePriceOf(cargoId) }) {
  const panel = await readSalesPanel(page);
  const tileKey = `stock:${cargoId}`;
  const tile = (panel.tiles ?? []).find((t) => t.tile === tileKey) ?? null;
  const priceText = moneyTextOf(price);
  const expectedName = PRODUCE_CARGO[cargoId] ?? null;
  const primaryText = String(panel.primary?.text ?? "");
  const tileState = String(tile?.state ?? "");
  const inspState = String(panel.inspector?.state ?? "");
  const badgeText = String(tile?.badge ?? "");
  const badgeOk = countBefore === null ? true : (countBefore > 1 ? badgeText === `×${countBefore}` : (badgeText === "" || badgeText === "×1"));
  const nameOk = Boolean(tile && (!expectedName || String(tile.name ?? "").includes(expectedName)));
  const primaryUsable = Boolean(panel.primary?.visible && panel.primary?.disabled === false);
  const quote = {
    tileKey, tileFound: Boolean(tile), tileName: tile?.name ?? "", tileBadge: badgeText, tileState,
    tilePicked: Boolean(tile?.picked), expectedName, nameOk, badgeOk,
    tileStateHasPrice: tileState.includes(priceText),
    inspectorTitle: panel.inspector?.title ?? "", inspectorState: inspState,
    inspectorHasPrice: inspState ? inspState.includes(priceText) : null,
    primaryText, primaryVisible: Boolean(panel.primary?.visible), primaryDisabled: panel.primary?.disabled ?? null,
    primaryReason: panel.primary?.reason ?? "", primaryHasPrice: primaryText.includes(priceText), primaryUsable,
    blockText: panel.blockText ?? "", stats: panel.stats ?? [], bodySnippet: String(panel.bodyText ?? "").slice(0, 220),
  };
  quote.visible = quote.tileFound && quote.nameOk && quote.badgeOk && quote.tilePicked && primaryUsable
    && /出售/.test(primaryText) && quote.primaryHasPrice && quote.tileStateHasPrice;
  return quote;
}

/** 产品命令探针（g.act 回调捕获错误/超时）；回执只作辅助记录，硬断言看权威状态。 */
export async function probeGameAct(page, cmd, args, { timeoutMs = 5_000 } = {}) {
  return page.evaluate((cfg) => {
    return new Promise((resolve) => {
      const g = window.__game?.link?.g ?? window.__game;
      if (!g || typeof g.act !== "function") { resolve({ ok: false, error: "no-game" }); return; }
      let done = false;
      const finish = (err) => { if (done) return; done = true; resolve({ ok: !err, error: err ? String(err) : null }); };
      const timer = setTimeout(() => finish("command-timeout"), cfg.timeoutMs);
      try {
        g.act(cfg.cmd, cfg.args, (err) => { clearTimeout(timer); finish(err); });
      } catch (e) { clearTimeout(timer); finish(String(e?.message ?? e)); }
    });
  }, { cmd, args, timeoutMs }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
}

/** 读 UI 诊断（toasts/alerts/panels）。 */
export async function readUiDiag(page) {
  const ui = await readUiSnapshot(page).catch(() => ({ panels: [], toasts: [], alerts: [] }));
  return { panels: ui?.panels ?? [], toasts: ui?.toasts ?? [], alerts: ui?.alerts ?? [] };
}

/**
 * GM 补齐某物品并签收（setup；用于背包产成品叠）。若 pending 触发回 motel 签收，会重新进入自有据点。
 * 返回 { ok, phase, beforeTotal, afterTotal, reentered, stacks, ... }。
 */
export async function ensureBagStacks(page, { settlementId, grade, count, summary = null, testInfo = null, why = "G3" }) {
  const before = await readBagStacks(page);
  const beforeTotal = Number(before.counts?.[grade] ?? 0);
  const want = Math.max(1, Number(count) || 1);
  const locBefore = await readBaseRuntime(page).then((r) => r?.locId ?? null).catch(() => null);
  const give = await giveItemsAndClaim(page, [{ id: grade, count: want }], { locId: "motel", summary, timeoutMs: 90_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let locAfter = await readBaseRuntime(page).then((r) => r?.locId ?? null).catch(() => null);
  let reentered = false;
  if (settlementId && locAfter !== `settlement:${settlementId}`) {
    const re = await enterOwnSettlement(page, settlementId, { testInfo, why: `${why}:reenter-after-give`, timeoutMs: 120_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    reentered = Boolean(re?.ok);
    locAfter = await readBaseRuntime(page).then((r) => r?.locId ?? null).catch(() => null);
    summary?.gm?.push({ action: `GM 签收后返回自有据点 ${settlementId}`, ok: re?.ok === true, reason: re?.reason ?? null, locId: locAfter });
  }
  const after = await readBagStacks(page);
  const afterTotal = Number(after.counts?.[grade] ?? 0);
  const ok = give?.ok === true && afterTotal >= beforeTotal + want && (!settlementId || locAfter === `settlement:${settlementId}`);
  summary?.gm?.push({ action: `GM 发放物品 ${grade}×${want}（setup）`, ok, phase: give?.phase ?? null, beforeTotal, afterTotal, reentered, locBefore, locAfter });
  return { ok, phase: give?.phase ?? null, reason: ok ? null : (give?.reason ?? `bag-not-claimed(${beforeTotal}->${afterTotal})`), beforeTotal, afterTotal, reentered, locBefore, locAfter, stacks: after.stacks, counts: after.counts };
}

/**
 * 通过真实销售面板出售背包产成品整叠（inv:<slot> → 报价 → 单击主按钮 → 轮询背包- n 与热钱+amount）。
 * onQuote 回调在点击前执行（用于截图）。返回旧 offer（slot/id/count/revision）供旧报价失效测试。
 */
export async function sellProduceStackViaUi(page, { settlementId, grade, slot = null, testInfo = null, reason = "g3-09", onQuote = null, timeoutMs = 15_000 } = {}) {
  const before = await readSaleState(page, settlementId);
  if (!before.ok) return { ok: false, stage: "prestate", reason: "sale-state-unreadable", before };
  let target = slot !== null ? (before.bag.stacks.find((s) => s.slot === slot && s.id === grade) ?? null) : null;
  if (!target) target = findStackForGrade(before.bag, grade);
  if (!target) return { ok: false, stage: "stack", reason: `no-stack(${grade})`, before };
  const count = target.n;
  const unitSell = produceSellPriceOf(grade);
  const expectedAmount = saleItemAmountOf(grade, count);
  const oldOffer = { settlement: settlementId, slot: target.slot, id: grade, count, revision: before.produceRevision };
  const panel = await readSalesPanel(page);
  if (!panel?.open) {
    const op = await openSalescenter(page, { testInfo, reason: `${reason}:open` });
    if (!op.ok) return { ok: false, stage: "panel", reason: op.reason ?? "sales-panel-not-open", op, before, oldOffer, target, expectedAmount };
  }
  const tileKey = `inv:${target.slot}`;
  const tileReady = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), { timeoutMs: 6_000, pollMs: 200, label: `${reason}:inv-tile`, log: false });
  if (!tileReady.ok) return { ok: false, stage: "tile", reason: `inv-tile-missing(${tileKey})`, panel: tileReady.last ?? null, before, oldOffer, target, expectedAmount };
  const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select", reason: sel.reason ?? "select-failed", panel: sel.panel, before, oldOffer, target, expectedAmount };
  const quote = await readProduceQuote(page, { slot: target.slot, grade, count, amount: expectedAmount });
  if (typeof onQuote === "function") await Promise.resolve(onQuote({ quote, target, expectedAmount, oldOffer })).catch(() => undefined);
  const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason ?? "click-failed", quote, panel: click.panel, before, oldOffer, target, expectedAmount };
  const totalBefore = Number(before.bag.counts?.[grade] ?? 0);
  const settled = await pollUntil(() => readSaleState(page, settlementId), (s) => {
    if (!s.ok) return false;
    const c = Number(s.bag.counts?.[grade] ?? 0);
    return c === totalBefore - count && s.cash === before.cash + expectedAmount;
  }, { timeoutMs, pollMs: 220, label: `${reason}:sold`, log: false });
  const after = settled.value ?? (await readSaleState(page, settlementId));
  const afterCount = Number(after.bag.counts?.[grade] ?? 0);
  await page.waitForTimeout(300).catch(() => undefined);
  const panelAfter = await readSalesPanel(page);
  const diag = await readUiDiag(page);
  return {
    ok: settled.ok, stage: settled.ok ? "sold" : "settle-wait", reason: settled.ok ? null : "settle-timeout",
    grade, unitSell, expectedAmount, oldOffer, target,
    before: { total: totalBefore, cash: before.cash, slot: target.slot, count, produceRevision: before.produceRevision, produceRevisionSource: before.produceRevisionSource },
    after: {
      total: afterCount, cash: after.cash, cashDelta: after.cash - before.cash, countDelta: afterCount - totalBefore,
      stacks: after.bag.stacks.filter((s) => s.id === grade), produceRevision: after.produceRevision,
      cashMatches: after.cash - before.cash === expectedAmount, countMatches: afterCount === totalBefore - count,
    },
    quote, click, panelAfter, toasts: diag.toasts, alerts: diag.alerts,
  };
}

/** 通过真实销售面板出售寄存架某货物 1 件（stock:<id> → 报价 → 单击 → 轮询寄存架-1 与热钱+price）。 */
export async function sellShelfOneViaUi(page, { settlementId, cargoId, testInfo = null, reason = "g3-09", onQuote = null, timeoutMs = 12_000 } = {}) {
  const before = await readSaleState(page, settlementId);
  const ex0 = before.exchange;
  const countBefore = Number(ex0.counts?.[cargoId] ?? 0);
  const totalBefore = ex0.total;
  const price = salePriceOf(cargoId);
  if (!before.ok || countBefore < 1) return { ok: false, stage: "prestate", reason: `no-shelf-stock(${cargoId}=${countBefore})`, before, price };
  const panel = await readSalesPanel(page);
  if (!panel?.open) {
    const op = await openSalescenter(page, { testInfo, reason: `${reason}:open` });
    if (!op.ok) return { ok: false, stage: "panel", reason: op.reason ?? "sales-panel-not-open", op, before, price };
  }
  const tileKey = `stock:${cargoId}`;
  const tileReady = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), { timeoutMs: 6_000, pollMs: 200, label: `${reason}:stock-tile`, log: false });
  if (!tileReady.ok) return { ok: false, stage: "tile", reason: `stock-tile-missing(${tileKey})`, panel: tileReady.last ?? null, before, price };
  const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select", reason: sel.reason ?? "select-failed", panel: sel.panel, before, price };
  const quote = await readShelfQuote(page, { cargoId, countBefore, price });
  if (typeof onQuote === "function") await Promise.resolve(onQuote({ quote, countBefore, price, before })).catch(() => undefined);
  const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /出售/ });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason ?? "click-failed", quote, panel: click.panel, before, price };
  const settled = await pollUntil(() => readSaleState(page, settlementId), (s) => {
    if (!s.ok) return false;
    return Number(s.exchange.counts?.[cargoId] ?? 0) === countBefore - 1
      && s.exchange.total === totalBefore - 1 && s.cash === before.cash + price;
  }, { timeoutMs, pollMs: 220, label: `${reason}:sold`, log: false });
  const after = settled.value ?? (await readSaleState(page, settlementId));
  const itemDelta = Number(after.exchange.counts?.[cargoId] ?? 0) - countBefore;
  await page.waitForTimeout(300).catch(() => undefined);
  const panelAfter = await readSalesPanel(page);
  const dialogAfter = await readConfirmDialog(page);
  const diag = await readUiDiag(page);
  return {
    ok: settled.ok, stage: settled.ok ? "sold" : "settle-wait", reason: settled.ok ? null : "settle-timeout",
    cargoId, price, priceText: moneyTextOf(price), countBefore, totalBefore,
    before: { counts: ex0.counts, total: totalBefore, cash: before.cash, revision: ex0.revision },
    after: {
      counts: after.exchange.counts, total: after.exchange.total, cash: after.cash, revision: after.exchange.revision,
      itemDelta, totalDelta: after.exchange.total - totalBefore, cashDelta: after.cash - before.cash,
      otherUnchanged: JSON.stringify(Object.fromEntries(Object.entries(after.exchange.counts ?? {}).filter(([id]) => id !== cargoId).sort())) === JSON.stringify(Object.fromEntries(Object.entries(ex0.counts ?? {}).filter(([id]) => id !== cargoId).sort())),
      panelTiles: (panelAfter?.tiles ?? []).filter((t) => String(t.tile).startsWith("stock:")).map((t) => ({ tile: t.tile, name: t.name, badge: t.badge, state: t.state })),
    },
    quote, click, dialogAfter: dialogAfter?.open ?? null, panelAfter, toasts: diag.toasts, alerts: diag.alerts,
  };
}

/** 搬出寄存架某货物 1 件到手持（stock:<id> → inspector carry → 轮询 handCargo=id 且寄存架 -1）。 */
export async function carryOutShelfViaUi(page, { settlementId, cargoId, testInfo = null, reason = "g3-09", timeoutMs = 10_000 } = {}) {
  const before = await readSaleState(page, settlementId);
  const countBefore = Number(before.exchange.counts?.[cargoId] ?? 0);
  if (!before.ok || countBefore < 1) return { ok: false, stage: "prestate", reason: `no-shelf-stock(${cargoId}=${countBefore})`, before };
  const panel = await readSalesPanel(page);
  if (!panel?.open) { const op = await openSalescenter(page, { testInfo, reason: `${reason}:open` }); if (!op.ok) return { ok: false, stage: "panel", reason: op.reason ?? "sales-panel-not-open", op, before }; }
  const tileKey = `stock:${cargoId}`;
  const tileReady = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), { timeoutMs: 6_000, pollMs: 200, label: `${reason}:stock-tile`, log: false });
  if (!tileReady.ok) return { ok: false, stage: "tile", reason: `stock-tile-missing(${tileKey})`, panel: tileReady.last ?? null, before };
  const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select", reason: sel.reason ?? "select-failed", panel: sel.panel, before };
  const carry = await clickSalesInspectorAction(page, "carry", { timeoutMs: 3_000 });
  if (!carry.ok) return { ok: false, stage: "carry-click", reason: carry.reason ?? "carry-failed", panel: carry.panel, before };
  const held = await pollUntil(() => readSaleState(page, settlementId), (s) => Boolean(s.ok && s.handCargo === cargoId && Number(s.exchange.counts?.[cargoId] ?? 0) === countBefore - 1), { timeoutMs, pollMs: 220, label: `${reason}:hand-carry`, log: false });
  const after = held.value ?? (await readSaleState(page, settlementId));
  await page.waitForTimeout(200).catch(() => undefined);
  const panelAfter = await readSalesPanel(page);
  return {
    ok: held.ok, stage: held.ok ? "carried" : "hand-carry-wait",
    reason: held.ok ? null : `hand-cargo-not-${cargoId}(actual=${after.handCargo ?? "无"})`,
    cargoId, countBefore,
    before: { counts: before.exchange.counts, total: before.exchange.total, cash: before.cash, revision: before.exchange.revision },
    after: { counts: after.exchange.counts, total: after.exchange.total, handCargo: after.handCargo, revision: after.exchange.revision },
    carry, panelAfter, toasts: (await readUiDiag(page)).toasts,
  };
}

/**
 * 手持货物经销售面板存入寄存架（hold tile → 主按钮「存入」）。
 * expectSuccess=true：等主按钮可用后点击并轮询 handCargo 清空 + 寄存架 +1；
 * expectSuccess=false：仅观察主按钮状态（visible/text/disabled/reason）并返回，不点击（供满仓边界记录）。
 */
export async function putHeldCargoViaUi(page, { settlementId, testInfo = null, reason = "g3-09", expectSuccess = true, timeoutMs = 8_000 } = {}) {
  const before = await readSaleState(page, settlementId);
  const held = before.handCargo ?? null;
  if (!before.ok || !held) return { ok: false, stage: "prestate", reason: `no-held-cargo(hand=${before.handCargo ?? "无"})`, before };
  const panel = await readSalesPanel(page);
  if (!panel?.open) { const op = await openSalescenter(page, { testInfo, reason: `${reason}:open` }); if (!op.ok) return { ok: false, stage: "panel", reason: op.reason ?? "sales-panel-not-open", op, before }; }
  const tileKey = "hold";
  const tileReady = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), { timeoutMs: 6_000, pollMs: 200, label: `${reason}:hold-tile`, log: false });
  if (!tileReady.ok) return { ok: false, stage: "hold-tile", reason: "hold-tile-missing", panel: tileReady.last ?? null, before, held };
  const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select-hold", reason: sel.reason ?? "select-failed", panel: sel.panel, before, held };
  const panelSel = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && /存入/.test(String(p.primary?.text ?? "")) && (p.primary?.visible ?? false)), { timeoutMs: 4_000, pollMs: 150, label: `${reason}:put-primary`, log: false });
  const panelReady = panelSel.value ?? (await readSalesPanel(page));
  const primary = { visible: Boolean(panelReady.primary?.visible), text: panelReady.primary?.text ?? "", disabled: panelReady.primary?.disabled ?? null, reason: panelReady.primary?.reason ?? "" };
  if (!expectSuccess) {
    return { ok: Boolean(primary.visible && /存入/.test(primary.text)), stage: "observed", reason: null, held, primary, panel: panelReady, before };
  }
  if (!panelSel.ok) return { ok: false, stage: "primary", reason: `put-primary-not-ready(primary=${primary.text || "无"},disabled=${primary.disabled},reason=${primary.reason || "无"})`, panel: panelReady, before, held, primary };
  if (primary.disabled) return { ok: false, stage: "primary-disabled", reason: `put-primary-disabled(${primary.reason || primary.text || "无"})`, panel: panelReady, before, held, primary };
  const click = await clickSalesPrimary(page, { timeoutMs: 3_000, textPattern: /存入/ });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason ?? "click-failed", panel: click.panel, before, held, primary };
  const expectedTotal = before.exchange.total + 1;
  const settled = await pollUntil(() => readSaleState(page, settlementId), (s) => Boolean(s.ok && s.handCargo === null && s.exchange.total === expectedTotal), { timeoutMs, pollMs: 220, label: `${reason}:put-settled`, log: false });
  const after = settled.value ?? (await readSaleState(page, settlementId));
  await page.waitForTimeout(250).catch(() => undefined);
  const panelAfter = await readSalesPanel(page);
  return {
    ok: settled.ok, stage: settled.ok ? "put" : "settle-wait", reason: settled.ok ? null : "put-settle-timeout",
    held, primary, click,
    before: { handCargo: before.handCargo, total: before.exchange.total, counts: before.exchange.counts, cash: before.cash, revision: before.exchange.revision },
    after: { handCargo: after.handCargo, total: after.exchange.total, counts: after.exchange.counts, cash: after.cash, revision: after.exchange.revision },
    panelAfter, toasts: (await readUiDiag(page)).toasts,
  };
}

/**
 * 填寄存架到指定总数（target ≤100）：按当前实时剩余容量分块（≤99）调 GM camp1:only:<cargoId>，
 * 每块请求恰好等于剩余容量（避免 GM 满仓截断产生 pending missing），轮询 list.length 增加。
 */
export async function fillExchangeToTarget(page, { settlementId, cargoId, target = 100, summary = null, testInfo = null, why = "G3", maxCalls = 6 } = {}) {
  const fillLog = [];
  let ex = await readExchangeState(page, settlementId, cargoId);
  if (!ex.ok) return { ok: false, reason: "exchange-unreadable", steps: fillLog, ex };
  for (let i = 0; i < maxCalls && ex.total < target; i += 1) {
    const remaining = target - ex.total;
    const chunk = Math.min(99, remaining);
    const beforeTarget = Number(ex.counts?.[cargoId] ?? 0);
    const sup = await supplyCargoToExchange(page, settlementId, cargoId, chunk, { summary, testInfo, why: `${why}:fill-${i + 1}` });
    const entry = { attempt: i + 1, chunk, ok: sup.ok, given: sup.given ?? 0, beforeTotal: ex.total, beforeTarget, reason: sup.reason ?? null, message: sup.status?.message ?? null };
    fillLog.push(entry);
    if (!sup.ok) return { ok: false, reason: `supply-failed:${sup.reason ?? "unknown"}`, steps: fillLog, ex: sup.after ?? ex };
    await pollUntil(() => readExchangeState(page, settlementId, cargoId), (s) => s.ok && s.total >= entry.beforeTotal + entry.given, { timeoutMs: 8_000, pollMs: 250, label: `${why}:fill-total-${i + 1}`, log: false }).catch(() => undefined);
    ex = await readExchangeState(page, settlementId, cargoId);
    if (ex.total < entry.beforeTotal + chunk) {
      // 容量/截断不符：记录并停止（不隐藏差异）
      return { ok: false, reason: `fill-not-observed(want +${chunk} total ${entry.beforeTotal}->${ex.total}, counts=${JSON.stringify(ex.counts)})`, steps: fillLog, ex };
    }
  }
  return { ok: ex.total === target, total: ex.total, counts: ex.counts, listLen: ex.listLen, revision: ex.revision, steps: fillLog, reason: ex.total === target ? null : `target-not-reached(${ex.total}/${target})`, ex };
}

/**
 * 背包右键菜单拆分堆叠（修改叠数）：Tab 开背包 → 右键该 grade 叠格 → 菜单「拆分堆叠」→ itemAmount 弹窗输入 count →
 * 点确认「拆出 N 件」→ 关闭背包；轮询产品背包分布。UI 未命中时用同源产品命令 player.splitBagStack 兜底并记 via。
 */
export async function splitStackViaUi(page, { grade, count = 1, testInfo = null, reason = "g3-09" } = {}) {
  const before = await readBagStacks(page);
  const src = findStackForGrade(before, grade);
  if (!src || src.n < 2 || count < 1 || count >= src.n) {
    return { ok: false, stage: "precondition", via: null, reason: `cannot-split(grade=${grade},n=${src?.n ?? "无"},count=${count})`, before };
  }
  const beforeTotal = Number(before.counts?.[grade] ?? 0);
  const stacksOf = (bag) => (bag?.stacks ?? []).filter((s) => s.id === grade);
  const splitObserved = (bag) => {
    const totalOk = Number(bag?.counts?.[grade] ?? 0) === beforeTotal;
    const srcAfter = (bag?.stacks ?? []).find((s) => s.slot === src.slot) ?? null;
    const srcDecreased = !srcAfter || srcAfter.id !== grade ? true : (srcAfter.n === src.n - count || srcAfter.n === 0);
    const countAfter = stacksOf(bag).length;
    return totalOk && srcDecreased && countAfter >= stacksOf(before).length;
  };
  const ui = { attempted: true, bagOpened: false, cellFound: false, menuLabelFound: false, dialogOpened: false, inputTyped: false, confirmLabel: "", confirmClicked: false, error: null };
  try {
    await page.bringToFront().catch(() => undefined);
    const invVisible = () => page.evaluate(() => {
      const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
      return Boolean([...document.querySelectorAll('#ui .panel[data-panel="inventory"]')].filter(vis).at(-1) ?? null);
    }).catch(() => false);
    if (!(await invVisible())) {
      await page.keyboard.press("Tab").catch(() => undefined);
      const opened = await pollUntil(invVisible, (v) => v === true, { timeoutMs: 5_000, pollMs: 150, label: `${reason}:bag-open`, log: false });
      ui.bagOpened = opened.ok;
    } else ui.bagOpened = true;
    if (!ui.bagOpened) ui.error = "bag-panel-not-open";
    else {
      const cell = page.locator(`#ui .panel[data-panel="inventory"] [data-rn-inv-cell][data-slot="${src.slot}"]`).first();
      const fallbackCell = page.locator(`[data-rn-inv-cell][data-slot="${src.slot}"]:visible`).first();
      const useCell = (await cell.count().catch(() => 0)) > 0 ? cell : fallbackCell;
      ui.cellFound = (await useCell.count().catch(() => 0)) > 0;
      if (!ui.cellFound) ui.error = `bag-cell-missing(slot=${src.slot})`;
      else {
        await useCell.scrollIntoViewIfNeeded().catch(() => undefined);
        await useCell.click({ button: "right", timeout: 2_500 }).catch((e) => { ui.error = `right-click:${String(e?.message ?? e).slice(0, 80)}`; });
        const menuItem = page.locator('[data-rn-component="context-menu"] [role="menuitem"], [data-rn-component="context-menu"] [data-action-id]').filter({ hasText: "拆分堆叠" }).first();
        const menuWait = await pollUntil(() => menuItem.count().catch(() => 0), (n) => n > 0, { timeoutMs: 2_500, pollMs: 120, label: `${reason}:slot-menu`, log: false });
        ui.menuLabelFound = menuWait.ok;
        if (!ui.menuLabelFound) ui.error = ui.error ?? "menu-split-not-found";
        else {
          await menuItem.click({ timeout: 2_500 }).catch((e) => { ui.error = `menu-click:${String(e?.message ?? e).slice(0, 80)}`; });
          const dlg = page.locator('[data-rn-component="amount-dialog-view"]').first();
          const dlgWait = await pollUntil(() => dlg.count().catch(() => 0), (n) => n > 0, { timeoutMs: 3_000, pollMs: 120, label: `${reason}:amount-dialog`, log: false });
          ui.dialogOpened = dlgWait.ok;
          if (!ui.dialogOpened) ui.error = ui.error ?? "amount-dialog-not-open";
          else {
            const input = dlg.locator("input.rn-pc-amount-input").first();
            if ((await input.count().catch(() => 0)) > 0) {
              await input.click({ timeout: 1_500 }).catch(() => undefined);
              await input.fill(String(count)).catch(() => undefined);
              await input.press("Enter").catch(() => undefined);
              ui.inputTyped = true;
            }
            const confirmBtn = dlg.locator(".rn-pc-ad-actions button").first();
            const labelWait = await pollUntil(async () => {
              return { text: String((await confirmBtn.innerText().catch(() => "")) || "").trim(), disabled: await confirmBtn.isDisabled().catch(() => true) };
            }, (x) => new RegExp(`拆出\\s*${count}\\s*件`).test(x.text) && x.disabled === false, { timeoutMs: 3_000, pollMs: 120, label: `${reason}:split-confirm`, log: false });
            ui.confirmLabel = labelWait.last?.text ?? "";
            if (!labelWait.ok) ui.error = ui.error ?? `confirm-not-ready(${JSON.stringify(labelWait.last ?? null)})`;
            else {
              await confirmBtn.click({ timeout: 2_500 }).catch((e) => { ui.error = `confirm-click:${String(e?.message ?? e).slice(0, 80)}`; });
              ui.confirmClicked = true;
            }
            await pollUntil(() => dlg.count().catch(() => 0), (n) => n === 0, { timeoutMs: 4_000, pollMs: 150, label: `${reason}:dialog-close`, log: false }).catch(() => undefined);
          }
        }
      }
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.keyboard.press("Tab").catch(() => undefined);
      const closed = await pollUntil(invVisible, (v) => v === false, { timeoutMs: 3_000, pollMs: 150, label: `${reason}:bag-close`, log: false });
      if (!closed.ok) await page.keyboard.press("Escape").catch(() => undefined);
    }
  } catch (err) { ui.error = ui.error ?? String(err?.message ?? err).slice(0, 120); }
  const afterUi = await readBagStacks(page);
  if (ui.confirmClicked && splitObserved(afterUi)) {
    return { ok: true, via: "bag-ui", stage: "split", reason: null, ui, count, before: { slot: src.slot, n: src.n, total: beforeTotal, stacks: stacksOf(before) }, after: { total: Number(afterUi.counts?.[grade] ?? 0), stacks: stacksOf(afterUi) } };
  }
  // 同源产品命令兜底（记录 via；expected 传原叠完整快照）
  const probe = await probeGameAct(page, "player.splitBagStack", { from: src.slot, count, expected: src.raw }, { timeoutMs: 5_000 });
  await page.waitForTimeout(500).catch(() => undefined);
  const afterCmd = await readBagStacks(page);
  const okCmd = splitObserved(afterCmd);
  return {
    ok: okCmd, via: okCmd ? "product-command-fallback" : "failed", stage: okCmd ? "split" : "failed",
    reason: okCmd ? null : (probe.error ?? ui.error ?? "split-not-observed"),
    ui, probe, count,
    before: { slot: src.slot, n: src.n, total: beforeTotal, stacks: stacksOf(before) },
    after: { total: Number(afterCmd.counts?.[grade] ?? 0), stacks: stacksOf(afterCmd) },
  };
}

/** 找非自有据点 id（优先读客户端 world.settlements；fallback 枚举 st0..st28 跳过自有）。 */
export async function findForeignSettlement(page, ownSettlementId) {
  const ev = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const ws = g?.s?.sys?.world?.settlements ?? g?.world?.settlements ?? null;
    return Array.isArray(ws) ? ws.map((s) => ({ id: String(s.id ?? ""), name: s.name ?? null, districtId: s.districtId ?? null })) : null;
  }).catch(() => null);
  const list = Array.isArray(ev) ? ev.filter((s) => s.id && s.id !== ownSettlementId) : [];
  if (list.length) return { ok: true, candidates: list.map((s) => s.id), source: "world.settlements", chosen: list[0].id };
  const ownNum = /^st(\d+)$/.exec(String(ownSettlementId ?? "")) ? Number(/^st(\d+)$/.exec(String(ownSettlementId))[1]) : null;
  const fallback = [];
  for (let i = 0; i < 29; i += 1) {
    const id = `st${i}`;
    if (id !== ownSettlementId) fallback.push(id);
  }
  if (ownNum !== null && ownNum + 1 < 29) fallback.sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  return { ok: fallback.length > 0, candidates: fallback.slice(0, 6), source: "st-enum-fallback", chosen: fallback[0] ?? null };
}

export { readInvCounts, readSalesPanel, closeSalesPanel, openSalescenter, selectSalesTile, clickSalesPrimary, clickSalesInspectorAction, readConfirmDialog, readExchangeStock, supplyCargoToExchange, readAccountAssets, salePriceOf };
