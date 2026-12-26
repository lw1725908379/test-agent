/**
 * b08-dev-b08-01：ROW-411（RN-1127-0404~0406）黑市货源树面板 / 解锁 / 黑市购买能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 面板：ui/panels/econ.ts:542-611 registerPanel("tree") + registerMenu({id:"tree", panel:"tree"})；
 *     根 `#ui .panel[data-panel="tree"] [data-rn-component="supply-tree-view"]`；
 *     标题 `.rn-pc-screen-title-text`（当前源码「黑市货源」）；
 *     8 分支 `button.rn-pc-supply-tab[data-branch]`：weapons/equipment/tools/vehicles/documents/production/furniture/construction
 *     （econ.ts:149-156）；
 *     节点 `button.rn-pc-supply-node[data-node]`：is-st-{passed|available|years|locked}、is-selected、is-dim、is-match、
 *     is-ready-pay（按钮）；is-price-short 挂在费用子标签 .rn-pc-supply-card-sub（graph.ts:169,190）；
 *     搜索 `input.rn-pc-supply-search`、筛选 `button.rn-pc-supply-filter-btn[aria-pressed]`；
 *     展示舱 `.rn-pc-supply-side`：`.rn-pc-supply-hero-name/.rn-pc-supply-hero-st/.rn-pc-supply-hero-tier`，
 *     解锁 `.rn-pc-supply-unlock-cta`、禁用原因 `.rn-pc-supply-cta-reason`、已拥有 `.rn-pc-supply-owned-cta`
 *     （showcase.ts:113-180,225-290）。
 *   - 解锁确认：ui-shared/supplyUnlock.ts:75-125 打开 confirmDialog（ui/panels/confirmDialog.ts:90-99：
 *     只有 [data-role=confirm] 按钮，取消为 ESC 热键），确认后 g.act("economy.research",{id})；
 *     core/systems/economy/research.ts:85-115 扣款顺序：随身现金→莱尼寄存→建筑现金→洗钱台待洗→随身洗钱机待洗；
 *     :54-79 dirtyCashBreakdown 五源合计，deposit 不参与。
 *   - 黑市商店：ui/panels/market.ts registerPanel("shop")；`[data-rn-component="market-trade-view"]`，
 *     `button.rn-pc-mt-card[data-offer][data-state]`、搜索 `input.rn-pc-mt-search-input`、
 *     主按钮 `.rn-pc-mt-primary[data-offer-action]`、底部货源入口 `[data-foot-btn="tree"]`
 *     （market-trade-view/catalog.ts:180-190,377-400；chrome.ts:105-160；index.ts:262-300）；
 *     core/systems/economy/shops.ts:210-240 普通商品用 spendShopCash：随身现金→莱尼寄存。
 *   - 节点数据真源：core/data/tree.ts；items-weapons.json（price/category）。
 */
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";
import { installToastLog, readToastsSince, gmGrantCashAndClaim } from "./g2-dev-g2-15.mjs";

export const TREE_PANEL_SEL = '#ui .panel[data-panel="tree"]';
export const TREE_VIEW_SEL = '[data-rn-component="supply-tree-view"]';
export const SHOP_PANEL_SEL = '#ui .panel[data-panel="shop"]';

/** 分支顺序/标签（econ.ts:149-156）。 */
export const TREE_BRANCHES = Object.freeze([
  Object.freeze({ id: "weapons", label: "武器" }),
  Object.freeze({ id: "equipment", label: "装备" }),
  Object.freeze({ id: "tools", label: "工具" }),
  Object.freeze({ id: "vehicles", label: "载具" }),
  Object.freeze({ id: "documents", label: "产权证" }),
  Object.freeze({ id: "production", label: "产线" }),
  Object.freeze({ id: "furniture", label: "家具" }),
  Object.freeze({ id: "construction", label: "建筑" }),
]);

export const TREE_BRANCH_IDS = Object.freeze(TREE_BRANCHES.map((b) => b.id));

/**
 * 候选商品节点（tree.ts + items-weapons.json 2026-12-18 静态推导；全部 level 0 / 无前置 / 非武器，
 * 购买时不会自动装备，避免污染装备槽；price 为黑市买价）。按解锁费用与买价从低到高。
 */
export const SUPPLY_CANDIDATES = Object.freeze([
  Object.freeze({ id: "lockpick", branch: "tools", name: "开锁器", cost: 4000, price: 100 }),
  Object.freeze({ id: "belt_1", branch: "equipment", name: "一格腰包", cost: 4000, price: 200 }),
  Object.freeze({ id: "armor_light", branch: "equipment", name: "轻型防弹衣", cost: 4000, price: 3500 }),
  Object.freeze({ id: "bag_common", branch: "equipment", name: "运动包", cost: 4000, price: 4000 }),
  Object.freeze({ id: "painkiller", branch: "equipment", name: "止痛片", cost: 8000, price: 400 }),
  Object.freeze({ id: "cam_common", branch: "tools", name: "街拍运动相机", cost: 4000, price: 12000 }),
  Object.freeze({ id: "harris500_mk1", branch: "weapons", name: "莫斯伯格 500 Mk1", cost: 12000, price: 3000 }),
  Object.freeze({ id: "mc10_mk1", branch: "weapons", name: "MAC-10 Mk1", cost: 12000, price: 3000 }),
  Object.freeze({ id: "deed_plot_1", branch: "documents", name: "一阶地块契", cost: 40000, price: 100000, pooled: true }),
  Object.freeze({ id: "deed_settlement_1", branch: "documents", name: "一阶据点契", cost: 100000, price: 210000, pooled: true }),
]);

export const NO_CASH_NOTICE = "热钱不足";
export const PLACE_REFUSAL_NOTICE = "只能在海岸据点和火烈鸟礁解锁";

/** 五源脏钱与 deposit/树/背包快照（只读产品状态）。 */
export async function readGameEconomy(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const p = g?.p;
    if (!g || !p) return null;
    const baseCandidates = [];
    if (p.onlineHomestead?.base) baseCandidates.push(p.onlineHomestead.base);
    if (g.s?.sys?.base) baseCandidates.push(g.s.sys.base);
    const buildings = [];
    for (const base of baseCandidates) {
      if (Array.isArray(base?.buildings)) buildings.push(...base.buildings);
      if (base?.plots && typeof base.plots === "object") {
        for (const key of Object.keys(base.plots)) {
          const entry = base.plots[key];
          if (Array.isArray(entry?.buildings)) buildings.push(...entry.buildings);
        }
      }
    }
    let baseCash = 0;
    let deskDirty = 0;
    const buildingsOut = [];
    for (const b of buildings) {
      const cash = Math.max(0, Number(b?.cash) || 0);
      baseCash += cash;
      let dirty = 0;
      for (const bench of b?.benches ?? []) {
        if (bench?.item === "bench_launder") dirty += Math.max(0, Number(bench.dirty) || 0);
      }
      deskDirty += dirty;
      buildingsOut.push({ uid: b?.uid ?? null, item: b?.item ?? null, cash, launderDirty: dirty });
    }
    const launder = p.lenny?.launder ?? null;
    const sources = {
      cash: Math.max(0, Number(p.cash) || 0),
      stash: Math.max(0, Number(p.lenny?.cash) || 0),
      baseCash,
      deskDirty,
      portable: launder ? Math.max(0, Number(launder.remaining) || 0) : 0,
    };
    sources.total = sources.cash + sources.stash + sources.baseCash + sources.deskDirty + sources.portable;
    const slots = p.inv?.slots ?? [];
    const invCounts = {};
    for (const st of slots) {
      if (!st || !st.id) continue;
      invCounts[st.id] = (invCounts[st.id] ?? 0) + (Number(st.n) || 0);
    }
    const plotId = p.onlineHomestead?.plotId ?? g.s?.sys?.world?.playerPlotId ?? g.world?.playerPlotId ?? null;
    let settlementId = null;
    if (typeof plotId === "string") {
      const m = plotId.match(/^st[0-9]+/);
      settlementId = m ? m[0] : null;
    }
    const flags = g.profile?.sys?.guide?.flags ?? p.guide?.flags ?? {};
    return {
      locId: g.loc?.def?.id ?? null,
      locKind: g.loc?.def?.kind ?? null,
      tree: Array.isArray(p.tree) ? [...p.tree] : [],
      freeResearch: Boolean(p.freeResearch),
      bankOpen: Boolean(p.bankOpen),
      deposit: Math.max(0, Number(p.deposit) || 0),
      sources,
      buildings: buildingsOut,
      plotId,
      settlementId,
      lennyStart: Number(flags.lennyStart ?? 0),
      lennyDebt: Number(p.lennyDebt ?? 0),
      launder: launder ? { remaining: Number(launder.remaining) || 0, total: launder.total ?? null, startedAtMs: launder.startedAtMs ?? null } : null,
      invCounts,
      loc: g.loc?.def?.id ?? null,
    };
  }).catch(() => null);
}

export async function readInvCount(page, itemId) {
  return page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game;
    const slots = g?.p?.inv?.slots ?? [];
    let n = 0;
    for (const st of slots) if (st && st.id === id) n += Number(st.n) || 0;
    return n;
  }, itemId).catch(() => -1);
}

/** 按 spendDirtyCash 顺序计算期望剩余五源（不参与 deposit）。 */
export function expectedDirtyAfter(sources, cost) {
  const expected = {
    cash: sources.cash,
    stash: sources.stash,
    baseCash: sources.baseCash,
    deskDirty: sources.deskDirty,
    portable: sources.portable,
  };
  let left = Math.max(0, Math.round(cost));
  for (const key of ["cash", "stash", "baseCash", "deskDirty", "portable"]) {
    if (left <= 0) break;
    const take = Math.min(left, expected[key]);
    expected[key] -= take;
    left -= take;
  }
  expected.total = expected.cash + expected.stash + expected.baseCash + expected.deskDirty + expected.portable;
  return expected;
}

/** 比较解锁扣款：逐源按 spendDirtyCash 顺序精确一致且 deposit 不变。 */
export function dirtyDeductionMismatches(before, after, cost) {
  const out = [];
  if (!before || !after) return ["sources-missing"];
  if (before.sources.total < cost) out.push(`insufficient-before:${before.sources.total}<${cost}`);
  const exp = expectedDirtyAfter(before.sources, cost);
  for (const key of ["cash", "stash", "baseCash", "deskDirty", "portable", "total"]) {
    const actual = after.sources[key];
    if (actual !== exp[key]) out.push(`${key}:${actual}!=${exp[key]}`);
  }
  if (after.deposit !== before.deposit) out.push(`deposit:${after.deposit}!=${before.deposit}`);
  return out;
}

/** 商店普通购买（黑市普通物品 spendShopCash：随身现金→莱尼寄存；其余源与 deposit 不变）。 */
/** 商店购买扣款校验：pooled=true（deed 或 >$1.2M）走 spendDirtyCash 五源顺序；普通商品走 spendShopCash 现金→寄存。 */
export function shopDeductionMismatches(before, after, price, { pooled = false } = {}) {
  const out = [];
  if (!before || !after) return ["sources-missing"];
  if (pooled) {
    const exp = expectedDirtyAfter(before.sources, price);
    for (const key of ["cash", "stash", "baseCash", "deskDirty", "portable", "total"]) {
      if (after.sources[key] !== exp[key]) out.push(`${key}:${after.sources[key]}!=${exp[key]}`);
    }
    if (after.deposit !== before.deposit) out.push(`deposit:${after.deposit}!=${before.deposit}`);
    return out;
  }
  const expCash = Math.max(0, before.sources.cash - price);
  const fromCash = Math.min(price, before.sources.cash);
  const expStash = Math.max(0, before.sources.stash - (price - fromCash));
  if (after.sources.cash !== expCash) out.push(`cash:${after.sources.cash}!=${expCash}`);
  if (after.sources.stash !== expStash) out.push(`stash:${after.sources.stash}!=${expStash}`);
  for (const key of ["baseCash", "deskDirty", "portable"]) {
    if (after.sources[key] !== before.sources[key]) out.push(`${key}:${after.sources[key]}!=${before.sources[key]}`);
  }
  if (after.deposit !== before.deposit) out.push(`deposit:${after.deposit}!=${before.deposit}`);
  return out;
}

/** 读取黑市货源树面板/工具栏/节点/展示舱状态（只读）。 */
export async function readTreeState(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panel = document.querySelector('#ui .panel[data-panel="tree"]');
    if (!panel) return { open: false, viewVisible: false, title: "", branches: [], nodes: [], showcase: null, toolbar: null };
    const open = visible(panel);
    const view = panel.querySelector('[data-rn-component="supply-tree-view"]');
    const title = tx(panel.querySelector(".rn-pc-screen-title-text")) || panel.getAttribute("aria-label") || "";
    const branches = [...panel.querySelectorAll("button.rn-pc-supply-tab")].map((b) => {
      const dot = b.querySelector(".rn-pc-supply-tab-dot");
      return {
        id: b.dataset.branch || "",
        label: tx(b.querySelector(".rn-pc-supply-tab-name")),
        count: tx(b.querySelector(".rn-pc-supply-tab-count")),
        active: b.classList.contains("is-active") || b.dataset.active === "true",
        hasReady: Boolean(dot && !dot.hidden && visible(dot)),
      };
    });
    const searchInput = panel.querySelector("input.rn-pc-supply-search");
    const readyBtn = panel.querySelector("button.rn-pc-supply-filter-btn");
    const filterEmpty = panel.querySelector(".rn-pc-supply-filter-empty");
    const dirtyVal = panel.querySelector(".rn-pc-supply-fund-pill.is-dirty .rn-pc-supply-fund-val");
    const bankVal = panel.querySelector(".rn-pc-supply-fund-pill .rn-pc-supply-fund-val");
    const bankPill = panel.querySelector(".rn-pc-supply-fund-pill.is-dirty")?.nextElementSibling ?? null;
    const toolbar = {
      baseLevel: tx(panel.querySelector(".rn-pc-supply-meta-pill")),
      progress: tx(panel.querySelectorAll(".rn-pc-supply-meta-pill")[1] ?? null),
      dirtyValue: tx(dirtyVal),
      bankValue: tx(bankVal),
      bankOpened: Boolean(bankPill && bankPill.classList.contains("is-clean")),
      searchValue: searchInput ? String(searchInput.value ?? "") : "",
      searchPlaceholder: searchInput ? searchInput.getAttribute("placeholder") || "" : "",
      onlyReady: readyBtn ? readyBtn.getAttribute("aria-pressed") === "true" : false,
      readyBtnText: tx(readyBtn),
      filterEmptyVisible: visible(filterEmpty),
      filterEmptyText: tx(filterEmpty),
      emptyNoteVisible: visible(panel.querySelector(".rn-pc-supply-empty-note")),
      emptyNoteText: tx(panel.querySelector(".rn-pc-supply-empty-note")),
    };
    const statuses = ["passed", "available", "years", "locked"];
    const nodes = [...panel.querySelectorAll("button.rn-pc-supply-node")].map((b) => {
      const badge = b.querySelector(".rn-pc-supply-node-badge");
      const sub = b.querySelector(".rn-pc-supply-card-sub");
      const tier = b.querySelector(".rn-pc-supply-tier-tag");
      return {
        id: b.dataset.node || "",
        name: tx(b.querySelector(".rn-pc-supply-card-name")),
        tierLabel: tx(tier),
        tierMissing: Boolean(tier && tier.classList.contains("is-miss")),
        badgeText: badge && visible(badge) ? tx(badge) : "",
        subText: tx(sub),
        subKind: sub ? (sub.classList.contains("is-owned") ? "owned" : sub.classList.contains("is-price-ok") ? "price-ok" : sub.classList.contains("is-price-short") ? "price-short" : "") : "",
        selected: b.getAttribute("aria-pressed") === "true" || b.classList.contains("is-selected"),
        dim: b.classList.contains("is-dim"),
        match: b.classList.contains("is-match"),
        ready: b.classList.contains("is-ready-pay"),
        priceShort: Boolean(sub && sub.classList.contains("is-price-short")),
        status: statuses.find((s) => b.classList.contains(`is-st-${s}`)) || "",
        statusCount: statuses.filter((s) => b.classList.contains(`is-st-${s}`)).length,
        title: b.getAttribute("title") || "",
        visible: visible(b),
      };
    });
    const side = panel.querySelector(".rn-pc-supply-side");
    const sideBody = panel.querySelector(".rn-pc-supply-side-body");
    const ownedCard = side?.querySelector(".rn-pc-supply-req-card.is-owned") ?? null;
    const allCards = side ? [...side.querySelectorAll(".rn-pc-supply-req-card")] : [];
    const lockedCard = allCards.find((c) => c !== ownedCard) ?? null;
    const unlockBtn = side?.querySelector(".rn-pc-supply-unlock-cta") ?? null;
    const reasonSlot = side?.querySelector(".rn-pc-supply-cta-reason") ?? null;
    const ownedCta = side?.querySelector(".rn-pc-supply-owned-cta") ?? null;
    const heroStatus = side?.querySelector(".rn-pc-supply-hero-st") ?? null;
    const reqRows = side ? [...side.querySelectorAll(".rn-pc-supply-req-row")].map((r) => ({
      text: tx(r),
      met: r.classList.contains("is-met"),
      miss: r.classList.contains("is-miss"),
      jump: r.classList.contains("is-jump"),
    })) : [];
    const showcase = side ? {
      visible: visible(sideBody),
      name: tx(side.querySelector(".rn-pc-supply-hero-name")),
      tier: tx(side.querySelector(".rn-pc-supply-hero-tier")),
      statusText: tx(heroStatus),
      statusClass: statuses.find((s) => heroStatus?.classList.contains(`is-${s}`)) || "",
      ownedVisible: visible(ownedCard),
      lockedVisible: visible(lockedCard),
      lockedHead: tx(lockedCard?.querySelector(".rn-pc-supply-req-head")),
      unlockBtnVisible: visible(unlockBtn),
      unlockBtnText: tx(unlockBtn),
      unlockDisabled: Boolean(unlockBtn?.disabled),
      unlockAriaDisabled: unlockBtn?.getAttribute("aria-disabled") ?? null,
      reasonVisible: visible(reasonSlot),
      reasonText: tx(reasonSlot),
      reqRows,
      chainText: tx(lockedCard?.querySelector(".rn-pc-supply-chain-cost")),
      ownedHead: tx(ownedCard?.querySelector(".rn-pc-supply-owned-head")),
      ownedPrice: tx(ownedCard?.querySelector(".rn-pc-supply-owned-price")),
      ownedNote: tx(ownedCard?.querySelector(".rn-pc-supply-owned-note")),
      ownedCtaVisible: visible(ownedCta),
      ownedCtaText: tx(ownedCta),
      wallet: tx(side.querySelector(".rn-pc-supply-wallet-val")),
      walletBank: tx(side.querySelector(".rn-pc-supply-wallet-bank")),
    } : null;
    return {
      open,
      viewVisible: visible(view),
      title,
      branches,
      activeBranch: (branches.find((b) => b.active) ?? {}).id ?? null,
      toolbar,
      nodes,
      selectedNodeId: (nodes.find((n) => n.selected) ?? {}).id ?? null,
      showcase,
    };
  }).catch(() => null);
}

/** 按 H（menu.tree 默认 KeyH）打开黑市货源面板并等视图/8 分支就绪；失败用 __panels API 兜底。 */
export async function openTreeByKey(page, { testInfo, reason = "ROW-411" } = {}) {
  const already = await readTreeState(page);
  if (already?.open && already.viewVisible && already.branches.length >= 8) return { ok: true, via: "already", state: already };
  await act(page, async () => { await page.keyboard.press("h"); }, {
    testInfo, reason: `${reason}:open-tree`, aliveProbe: false, allowPromptMenu: true,
  });
  const opened = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.viewVisible && s.branches.length >= 8),
    { timeoutMs: 7_000, pollMs: 200, label: `${reason}:tree-open` },
  );
  if (opened.ok) return { ok: true, via: "key:h", state: opened.value };
  await page.evaluate(() => {
    try { window.__panels?.open?.("tree"); } catch { /* ignore */ }
  }).catch(() => undefined);
  const fallback = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.viewVisible && s.branches.length >= 8),
    { timeoutMs: 4_000, pollMs: 200, label: `${reason}:tree-open-fallback` },
  );
  if (fallback.ok) return { ok: true, via: "panels-api", state: fallback.value };
  return { ok: false, via: "failed", state: fallback.last ?? opened.last ?? already ?? null };
}

/** 关闭树面板（ESC 最多 3 次；失败用面板 API 兜底）。 */
export async function closeTreePanel(page, { timeoutMs = 2_500 } = {}) {
  for (let i = 0; i < 3; i += 1) {
    const st = await readTreeState(page);
    if (!st?.open) return true;
    await page.keyboard.press("Escape").catch(() => undefined);
    const gone = await pollUntil(() => readTreeState(page), (s) => Boolean(s && s.open === false), {
      timeoutMs: 900, pollMs: 150, label: `tree:close:${i}`, log: false,
    });
    if (gone.ok) return true;
  }
  await page.evaluate(() => { try { window.__panels?.close?.("tree"); } catch { /* ignore */ } }).catch(() => undefined);
  const closed = await pollUntil(() => readTreeState(page), (s) => Boolean(s && s.open === false), {
    timeoutMs, pollMs: 150, label: "tree:close:api", log: false,
  });
  return closed.ok;
}

/** 切换分支页签并按 data-branch 回读激活态。 */
export async function selectTreeBranch(page, branchId) {
  const btn = page.locator(`${TREE_PANEL_SEL} button.rn-pc-supply-tab[data-branch="${branchId}"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "branch-not-found" };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.activeBranch === branchId && s.nodes.length > 0),
    { timeoutMs: 3_000, pollMs: 120, label: `tree:branch:${branchId}`, log: false },
  );
  return { ok: waited.ok, state: waited.value ?? await readTreeState(page) };
}

/** 点击节点卡并等选中态/展示舱名称同步。 */
export async function selectTreeNode(page, nodeId, { expectName = null } = {}) {
  const btn = page.locator(`${TREE_PANEL_SEL} button.rn-pc-supply-node[data-node="${nodeId}"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "node-not-found" };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.selectedNodeId === nodeId
      && s.showcase && s.showcase.name
      && (!expectName || s.showcase.name === expectName)
      && (s.showcase.unlockBtnVisible || s.showcase.ownedCtaVisible || s.showcase.lockedVisible)),
    { timeoutMs: 5_000, pollMs: 120, label: `tree:node:${nodeId}`, log: false },
  );
  return { ok: waited.ok, state: waited.value ?? await readTreeState(page) };
}

/** 在树搜索框输入查询并等 graph.applyFilter 的 is-match/is-dim 状态收敛。 */
export async function setTreeSearch(page, query) {
  const input = page.locator(`${TREE_PANEL_SEL} input.rn-pc-supply-search`).first();
  if (!(await input.count().catch(() => 0))) return { ok: false, reason: "search-input-missing" };
  await input.fill(query);
  const waited = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.toolbar && s.toolbar.searchValue === query),
    { timeoutMs: 2_000, pollMs: 100, label: `tree:search:${query}`, log: false },
  );
  return { ok: waited.ok, state: waited.value ?? await readTreeState(page) };
}

/** 切换「仅看可解锁」筛选并等 aria-pressed 与 dim 状态收敛。 */
export async function toggleOnlyReady(page, { timeoutMs = 5_000 } = {}) {
  const btn = page.locator(`${TREE_PANEL_SEL} button.rn-pc-supply-filter-btn`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "filter-btn-missing" };
  const before = await readTreeState(page);
  const want = !(before?.toolbar?.onlyReady === true);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const now = await readTreeState(page);
    if (now?.toolbar?.onlyReady === want) return { ok: true, state: now, onlyReady: want, attempts: attempt };
    await btn.click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(150);
    const waited = await pollUntil(
      () => readTreeState(page),
      (s) => Boolean(s && s.open && s.toolbar && s.toolbar.onlyReady === want),
      { timeoutMs: Math.min(timeoutMs, 1_500), pollMs: 120, label: "tree:only-ready", log: false },
    );
    if (waited.ok) return { ok: true, state: waited.value, onlyReady: want, attempts: attempt + 1 };
  }
  return { ok: false, state: await readTreeState(page), onlyReady: want, attempts: 3 };
}/** 读黑市/商店面板状态（只读 DOM 语义属性）。 */
export async function readShopState(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panel = document.querySelector('#ui .panel[data-panel="shop"]');
    if (!panel) return { open: false, viewVisible: false, shop: null, cards: [] };
    const root = panel.querySelector('[data-rn-component="market-trade-view"]');
    const open = visible(panel);
    const cards = root ? [...root.querySelectorAll("button.rn-pc-mt-card[data-offer]")].map((c) => ({
      offer: c.dataset.offer || "",
      state: c.dataset.state || "",
      short: c.dataset.short === "true",
      name: tx(c.querySelector(".rn-pc-mt-card-name")) || c.getAttribute("aria-label") || "",
      foot: tx(c.querySelector(".rn-pc-mt-card-foot")),
      badge: tx(c.querySelector(".rn-pc-mt-card-badge")),
      selected: c.getAttribute("aria-pressed") === "true",
      visible: visible(c),
    })) : [];
    const primary = root?.querySelector("button.rn-pc-mt-primary") ?? null;
    const treeBtn = root?.querySelector('button[data-foot-btn="tree"]') ?? null;
    const searchInput = root?.querySelector("input.rn-pc-mt-search-input") ?? null;
    const title = tx(root?.querySelector(".rn-pc-mt-title"));
    return {
      open,
      viewVisible: visible(root),
      shop: root?.dataset?.shop ?? null,
      hub: root?.dataset?.hub === "true",
      title,
      selectedOfferId: root?.dataset?.selectedOffer ?? (cards.find((c) => c.selected) ?? {}).offer ?? null,
      cards,
      primary: primary ? {
        visible: visible(primary),
        text: tx(primary),
        disabled: Boolean(primary.disabled),
        offer: primary.dataset.offerAction || "",
      } : null,
      treeBtnVisible: visible(treeBtn),
      treeBtnText: tx(treeBtn),
      searchValue: searchInput ? String(searchInput.value ?? "") : "",
      cash: tx(root?.querySelector('.rn-pc-mt-wallet-item[data-wallet="cash"] .rn-pc-mt-cash-val')),
      stash: tx(root?.querySelector('.rn-pc-mt-wallet-item[data-wallet="stash"] .rn-pc-mt-stash-val')),
    };
  }).catch(() => null);
}

export async function closeShopPanel(page, { timeoutMs = 2_500 } = {}) {
  for (let i = 0; i < 3; i += 1) {
    const st = await readShopState(page);
    if (!st?.open) return true;
    await page.keyboard.press("Escape").catch(() => undefined);
    const gone = await pollUntil(() => readShopState(page), (s) => Boolean(s && s.open === false), {
      timeoutMs: 900, pollMs: 150, label: `shop:close:${i}`, log: false,
    });
    if (gone.ok) return true;
  }
  await page.evaluate(() => { try { window.__panels?.close?.("shop"); } catch { /* ignore */ } }).catch(() => undefined);
  const closed = await pollUntil(() => readShopState(page), (s) => Boolean(s && s.open === false), {
    timeoutMs, pollMs: 150, label: "shop:close:api", log: false,
  });
  return closed.ok;
}

/** 在树展示舱点击「已解锁 → 前往黑市购买」CTA，等商店面板打开并聚焦该商品。 */
export async function openShopFromOwnedCta(page, itemId, { timeoutMs = 6_000 } = {}) {
  const cta = page.locator(`${TREE_PANEL_SEL} .rn-pc-supply-owned-cta`).first();
  if (!(await cta.count().catch(() => 0)) || !(await cta.isVisible().catch(() => false))) {
    return { ok: false, reason: "owned-cta-missing" };
  }
  await cta.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    () => readShopState(page),
    (s) => Boolean(s && s.open && s.viewVisible && (s.selectedOfferId === itemId || s.cards.some((c) => c.offer === itemId && c.visible))),
    { timeoutMs, pollMs: 150, label: `shop:open-for:${itemId}` },
  );
  return { ok: waited.ok, state: waited.value ?? await readShopState(page) };
}

/** 在商店内搜索并选中指定商品（byName 为产品原名，offerSearchKey 含 rawName）。 */
export async function shopFindAndSelect(page, itemId, { searchName = null, timeoutMs = 5_000 } = {}) {
  const input = page.locator(`${SHOP_PANEL_SEL} input.rn-pc-mt-search-input`).first();
  if (searchName && await input.count().catch(() => 0)) {
    await input.fill(searchName);
    await pollUntil(
      () => readShopState(page),
      (s) => Boolean(s && s.open && s.searchValue === searchName),
      { timeoutMs: 2_000, pollMs: 100, label: `shop:search:${itemId}`, log: false },
    );
  }
  const card = page.locator(`${SHOP_PANEL_SEL} button.rn-pc-mt-card[data-offer="${itemId}"]`).first();
  const visible = await pollUntil(
    () => card.isVisible().catch(() => false),
    (v) => v === true,
    { timeoutMs, pollMs: 120, label: `shop:card:${itemId}`, log: false },
  );
  if (!visible.ok) return { ok: false, reason: "card-not-visible", state: await readShopState(page) };
  await card.click({ timeout: 3_000 }).catch(() => undefined);
  const selected = await pollUntil(
    () => readShopState(page),
    (s) => Boolean(s && s.open && s.selectedOfferId === itemId && s.primary && s.primary.offer === itemId && s.primary.visible),
    { timeoutMs: 3_000, pollMs: 120, label: `shop:select:${itemId}`, log: false },
  );
  return { ok: selected.ok, state: selected.value ?? await readShopState(page) };
}

/** 点击商店主按钮购买并轮询背包计数增加/余额变化；返回购买前后权威状态。 */
export async function buyShopSelected(page, itemId, { price, pooled = false, timeoutMs = 6_000 } = {}) {
  const before = await readGameEconomy(page);
  const invBefore = await readInvCount(page, itemId);
  const btn = page.locator(`${SHOP_PANEL_SEL} button.rn-pc-mt-primary`).first();
  if (!(await btn.count().catch(() => 0)) || await btn.isDisabled().catch(() => true)) {
    const st = await readShopState(page);
    return { ok: false, reason: "primary-disabled", state: st, before, invBefore };
  }
  const from = await installToastLog(page);
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    async () => ({
      inv: await readInvCount(page, itemId),
      econ: await readGameEconomy(page),
      toasts: await readToastsSince(page, from),
      shop: await readShopState(page),
    }),
    (x) => Boolean(x && x.inv > invBefore && x.econ && x.econ.sources.total !== before.sources.total),
    { timeoutMs, pollMs: 180, label: `shop:buy:${itemId}` },
  );
  const afterInv = waited.value?.inv ?? await readInvCount(page, itemId);
  const after = waited.value?.econ ?? await readGameEconomy(page);
  const toasts = waited.value?.toasts ?? await readToastsSince(page, from);
  const mismatches = price > 0 ? shopDeductionMismatches(before, after, price, { pooled }) : [];
  return {
    ok: waited.ok && afterInv === invBefore + 1 && mismatches.length === 0,
    before, after, invBefore, invAfter: afterInv, toasts,
    primaryText: (waited.value?.shop?.primary ?? await readShopState(page))?.primary?.text ?? "", mismatches,
    waitOk: waited.ok,
  };
}

/** 点击解锁 CTA → 等确认弹窗 → 点 [data-role=confirm] → 轮询 g.p.tree 写入；返回前后权威状态。 */
export async function unlockNodeViaUi(page, nodeId, { timeoutMs = 7_000 } = {}) {
  const before = await readGameEconomy(page);
  const from = await installToastLog(page);
  const btn = page.locator(`${TREE_PANEL_SEL} .rn-pc-supply-unlock-cta`).first();
  if (!(await btn.count().catch(() => 0)) || !(await btn.isVisible().catch(() => false))) {
    return { ok: false, reason: "unlock-cta-missing", before, after: before, confirm: false };
  }
  if (await btn.isDisabled().catch(() => false)) {
    const st = await readTreeState(page);
    return { ok: false, reason: `unlock-disabled:${st?.showcase?.reasonText ?? ""}`, before, after: before, confirm: false, state: st };
  }
  const confirmSel = '#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]';
  const dialog = page.locator(confirmSel).first();
  let clickProbe = null;
  let confirmSeen = { ok: false };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const cta = page.locator(`${TREE_PANEL_SEL} .rn-pc-supply-unlock-cta`).first();
    if (!(await cta.isVisible().catch(() => false))) break;
    let clickError = null;
    try { await cta.click({ timeout: 3_000 }); } catch (err) { clickError = String(err?.message ?? err).slice(0, 300); }
    clickProbe = await page.evaluate(() => ({
      panels: [...document.querySelectorAll('#ui .panel')].map((p) => p.getAttribute('data-panel') ?? ''),
      dialogAny: Boolean(document.querySelector('[data-rn-component="duty-confirm-dialog"]')),
      dialogInPanel: Boolean(document.querySelector('#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]')),
      confirmBtns: document.querySelectorAll('[data-role="confirm"]').length,
    })).catch(() => null);
    if (clickProbe) clickProbe.clickError = clickError;
    confirmSeen = await pollUntil(
      () => dialog.isVisible().catch(() => false),
      (v) => v === true,
      { timeoutMs: 1_200, pollMs: 100, label: `unlock:dialog:${nodeId}`, log: false },
    );
    if (confirmSeen.ok) break;
  }
  if (!confirmSeen.ok) {
    const domClicked = await page.evaluate(() => {
      const unlockCta = document.querySelector('#ui .panel[data-panel="tree"] .rn-pc-supply-unlock-cta');
      if (!unlockCta || unlockCta.disabled) return false;
      unlockCta.click();
      return true;
    }).catch(() => false);
    clickProbe = { ...(clickProbe ?? {}), via: "dom-click", domClicked };
    if (domClicked) {
      confirmSeen = await pollUntil(
        () => dialog.isVisible().catch(() => false),
        (v) => v === true,
        { timeoutMs: 1_500, pollMs: 100, label: `unlock:dialog-dom:${nodeId}`, log: false },
      );
    }
  }  let confirmText = "";
  if (confirmSeen.ok) {
    confirmText = await dialog.innerText().then((t) => String(t || "").replace(/\s+/g, " ").trim()).catch(() => "");
    const confirmBtn = page.locator(`${confirmSel} [data-role="confirm"]`).first();
    if (!(await confirmBtn.count().catch(() => 0))) {
      return { ok: false, reason: "confirm-button-missing", before, after: before, confirm: true, confirmText };
    }
    await confirmBtn.click({ timeout: 3_000 }).catch(() => undefined);
  }
  const unlocked = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && Array.isArray(e.tree) && e.tree.includes(nodeId)),
    { timeoutMs, pollMs: 160, label: `unlock:tree:${nodeId}` },
  );
  const dialogGone = await pollUntil(
    () => dialog.isVisible().catch(() => false),
    (v) => v === false,
    { timeoutMs: 2_500, pollMs: 120, label: `unlock:dialog-gone:${nodeId}`, log: false },
  );
  const after = unlocked.value ?? await readGameEconomy(page);
  const toasts = await readToastsSince(page, from);
  return {
    ok: unlocked.ok && dialogGone.ok,
    before, after, confirm: confirmSeen.ok, confirmText, clickProbe,
    dialogGone: dialogGone.ok, unlocked: Boolean(after?.tree?.includes(nodeId)), toasts,
  };
}

/** 找未解锁候选（可传成本上限/排除集合），返回静态候选对象。 */
export function pickUnlockedCandidate(economy, { maxCost = Infinity, requireAffordable = false, excludeIds = [] } = {}) {
  const tree = economy?.tree ?? [];
  const total = economy?.sources?.total ?? 0;
  for (const c of SUPPLY_CANDIDATES) {
    if (tree.includes(c.id) || excludeIds.includes(c.id)) continue;
    if (c.cost > maxCost) continue;
    if (requireAffordable && c.cost > total) continue;
    return c;
  }
  return null;
}

/** 若莱尼首谈未完成，用产品命令 guide.skip 补齐并回读 lennyStart（setup，非 GM）。 */
export async function ensureLennyStart(page) {
  const before = await readGameEconomy(page);
  if (!before) return { ok: false, changed: false, reason: "economy-unreadable" };
  if (before.lennyStart >= 1) return { ok: true, changed: false, before, after: before };
  const ret = await page.evaluate(() => {
    try { return window.__game?.act("guide.skip", {}) ?? null; } catch (e) { return String(e?.message ?? e); }
  }).catch((e) => String(e?.message ?? e));
  const waited = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && e.lennyStart >= 1),
    { timeoutMs: 4_000, pollMs: 160, label: "guide:skip:lennyStart" },
  );
  return { ok: waited.ok, changed: true, ret, before, after: waited.value ?? await readGameEconomy(page) };
}

/** 现金不足时 GM 签收补脏钱（仅 setup；记录到 summary.gm，由调用方传入）。 */
export async function ensureDirtyCashAtLeast(page, needCash, { summary = null, locId = "motel", reason = "setup" } = {}) {
  const before = await readGameEconomy(page);
  if (!before) return { ok: false, reason: "economy-unreadable", before: null };
  if (before.sources.cash >= needCash) return { ok: true, granted: 0, before, after: before };
  const amount = Math.max(0, Math.ceil(needCash - before.sources.cash));
  const grant = await gmGrantCashAndClaim(page, amount, { locId }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const after = await readGameEconomy(page);
  if (summary) summary.gm.push({ action: `GM cash ${amount} 签收`, reason, ok: grant.ok === true, stage: grant.stage ?? null, cashBefore: before.sources.cash, cashAfter: after?.sources?.cash ?? null, error: grant.error ?? grant.reason ?? null });
  return { ok: Boolean(after && after.sources.cash >= needCash), granted: amount, grant, before, after };
}
