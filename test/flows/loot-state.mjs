/**
 * loot-state：联机仓检状态读取与守恒（ROW-121、ROW-121-134）。
 *
 * 口径对齐探索实现 `case-packs/red_name_rows-121-134/impl/warehouse.mjs`
 * （readStock / conserved / emptyBag / freeMainCells / counts），但改为：
 *   - 导航安全（失败返回 null，不 throw）；
 *   - 单一来源 + 导出 `LOOT_STATE_KEYS` 供断言契约（check-assertions 的 ALL_STATE_KEYS）。
 *
 * 判据来源（产品源码，实读核对）：
 *   - `g.mirrorBox` = 当前容器服务端视图 {key, inv{slots,columns,gridEnd}, cash, put, pending, hidden, scan}
 *     （boxes.ts:100-127 boxView；client.ts on("box") 更新副本）
 *   - `pending` = 未揭示槽数；联机 `scan.progress` 恒 0（heldBox 置 0，客户端自走条 → 截图≠服务端回执）
 *   - 背包 `g.p.inv.slots` + `g.p.cash` + `g.p.cashLayout`；主背包边界用 `gridEnd`（≈ mainSlotCount）
 *   - `g.act` 返回 null = 已发送，**不代表服务端已结算**（game.ts:370-377）→ 拒绝证据用「mirrorBox/bag 不变」而非返回值
 *
 * 不写死柜子 id / 件数 / 时长：柜子由 spec 运行时枚举；件数读 mirrorBox；时长读产品常量。
 */
export const LOOT_STATE_KEYS = ["remote", "hasServer", "bag", "box", "ui"];

/** 读背包 + 当前容器（mirrorBox）+ 面板 UI；非联机 / 导航期返回 null。 */
export async function readLootState(page, { key = null } = {}) {
  return page.evaluate((wantKey) => {
    const g = window.__game;
    if (!g) return null;
    const p = g.p;
    if (!g.remote || !g.hasServer || !Array.isArray(p?.inv?.slots)) return null;
    const view = g.mirrorBox && (!wantKey || g.mirrorBox.key === wantKey) ? g.mirrorBox : null;
    const gridEnd = Number.isInteger(p.inv.gridEnd) ? p.inv.gridEnd : null;
    const isVisible = (el) => Boolean(el && el.getClientRects().length > 0);
    const pcRoot = document.querySelector('[data-rn-component="container-window-view"]');
    const inMain = (slot) => gridEnd === null || (slot >= 0 && slot < gridEnd);
    // 背包格子：PC 双栏是 .rn-pc-bag-cell[data-slot]；旧/Mobile 是 .loot-shell .bm-cell[data-slot]
    const pcBagEls = [...document.querySelectorAll('[data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot], [data-rn-component="bag-window-view"] .rn-pc-bag-cell[data-slot]')].filter(isVisible);
    const oldGrid = document.querySelector(".loot-shell")?.closest(".inv-ov")?.querySelector(".bag-receive-grid");
    let cells = null;
    if (pcBagEls.length) {
      cells = pcBagEls.map((el) => {
        const kind = String(el.dataset.kind || "");
        return {
          slot: Number(el.dataset.slot),
          empty: kind === "empty" || el.classList.contains("is-empty"),
          cash: kind === "cash" || el.classList.contains("is-cash"),
          cashAmount: Number(el.dataset.cashAmount || 0),
          stack: el.dataset.dragStack ? JSON.parse(el.dataset.dragStack) : null,
        };
      }).filter((c) => inMain(c.slot));
    } else if (oldGrid) {
      cells = [...oldGrid.querySelectorAll(".bm-cell[data-slot]")].map((el) => ({
        slot: Number(el.dataset.slot),
        empty: el.classList.contains("empty"),
        cash: el.classList.contains("money"),
        cashAmount: Number(el.dataset.cashAmount || 0),
        stack: el.dataset.dragStack ? JSON.parse(el.dataset.dragStack) : null,
      })).filter((c) => inMain(c.slot));
    }
    // 容器窗口格子（PC）：{slot, kind, spanW, spanH, stack, cashAmount, disabled}
    let boxCells = null;
    if (pcRoot) {
      boxCells = [...pcRoot.querySelectorAll(".rn-pc-cw-item-grid .rn-pc-cw-cell[data-slot]")].filter(isVisible).map((el) => {
        const area = String(el.style.gridArea || "");
        const parts = area.split("/").map((x) => x.trim());
        const spanOf = (s, fallback) => {
          const m = /span\s+(\d+)/.exec(s || "");
          return m ? Number(m[1]) : fallback;
        };
        return {
          slot: Number(el.dataset.slot),
          kind: String(el.dataset.kind || ""),
          spanH: spanOf(parts[2], 1),
          spanW: spanOf(parts[3], 1),
          stack: el.dataset.dragStack ? JSON.parse(el.dataset.dragStack) : null,
          cashAmount: Number(el.dataset.cashAmount || 0),
          disabled: Boolean(el.disabled),
        };
      });
    }
    const takeBtnEl = pcRoot ? pcRoot.querySelector(".rn-pc-cw-take-btn") : null;
    const takeBtn = takeBtnEl ? {
      disabled: Boolean(takeBtnEl.disabled),
      busy: takeBtnEl.getAttribute("aria-busy") === "true" || takeBtnEl.classList.contains("is-busy"),
      label: (pcRoot.querySelector(".rn-pc-cw-take-label")?.textContent || "").trim() || null,
      reason: (pcRoot.querySelector(".rn-pc-cw-reason-pill")?.textContent || "").trim() || null,
    } : null;
    return {
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      bag: {
        slots: p.inv.slots.map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
        columns: p.inv.columns ?? null,
        gridEnd: p.inv.gridEnd ?? null,
        cash: Number.isFinite(Number(p.cash)) ? Number(p.cash) : null,
        cashLayout: Array.isArray(p.cashLayout) ? p.cashLayout.map((r) => [r[0], r[1]]) : null,
      },
      box: view
        ? {
          key: view.key ?? null,
          slots: (view.inv?.slots ?? []).map((s) => (s ? { id: s.id, n: Number(s.n) || 0 } : null)),
          cash: Number(view.cash ?? 0),
          pending: Number(view.pending ?? 0),
          hidden: Array.isArray(view.hidden) ? view.hidden.slice() : [],
          scan: view.scan ? { progress: Number(view.scan.progress ?? 0) } : null,
          put: Boolean(view.put),
        }
        : null,
      ui: {
        // PC 容器窗口是 .rn-pc-container-window-view（v2），.loot-shell 是旧/Mobile 类名
        lootOpen: Boolean(document.querySelector(".loot-shell") || pcRoot),
        scanBar: Boolean(document.querySelector(".loot-shell .bm-scan-bar, .rn-pc-cw-scan-bar:not([hidden])")),
        cells,
        boxCells,
        takeBtn,
        boxStatus: pcRoot ? ((pcRoot.querySelector(".rn-pc-cw-status")?.textContent || "").trim() || null) : null,
        bagState: (document.querySelector(".rn-pc-bag-state")?.textContent || "").trim() || null,
        toast: document.querySelector(".hud-toast,.toast")?.textContent?.trim() ?? null,
      },
    };
  }, key).catch(() => null);
}

/** 形状自检：缺字段立即失败。 */
export function assertLootStateShape(state, expect, label = "loot") {
  for (const key of LOOT_STATE_KEYS) {
    expect(state, `[state-shape] ${label} 缺少字段 ${key}（readLootState 契约）`).toHaveProperty(key);
  }
}

/**
 * 读**联机权威背包**（`g.p.inv.slots`）里某物品的数量；非联机 / 无玩家返回 null。
 * 注意：`panel-state.readPanelState` 的 invCounts 优先读 `g.profile.inv.slots`（本地 profile），
 * 联机下可能读不到服务端下发的物品（实测踩过）→ 数量类判据一律用本函数。
 */
export async function readInvCount(page, itemId) {
  return page.evaluate((id) => {
    const slots = window.__game?.p?.inv?.slots;
    if (!Array.isArray(slots)) return null;
    return slots.filter((s) => s && s.id === id).reduce((n, s) => n + (Number(s.n) || 0), 0);
  }, itemId).catch(() => null);
}

/** 按物品 id 汇总数量（堆叠按 n 累加）。 */
export function counts(slots) {
  const result = {};
  for (const s of slots ?? []) if (s?.id && Number.isFinite(s.n)) result[s.id] = (result[s.id] ?? 0) + s.n;
  return result;
}

/** 物品总件数（按 n 累加，不按非空槽数）。 */
export function countItems(slots) {
  return Object.values(counts(slots)).reduce((a, n) => a + n, 0);
}

/** 已揭示（可见）槽数。 */
export function visibleCount(box) {
  return (box?.slots ?? []).filter(Boolean).length;
}

/** 容器是否已完全揭示（pending === 0 且有 slots）。 */
export function fullyRevealed(box) {
  return Boolean(box && box.pending === 0 && Array.isArray(box.slots));
}

/** 空包：背包所有槽为空且现金为 0（口径对齐 warehouse.emptyBag）。 */
export function emptyBag(state) {
  return Boolean(state?.bag && state.bag.cash === 0 && state.bag.slots.every((s) => !s));
}

/**
 * 守恒：before / after 的「背包 + 容器」按 id 数量一致，且现金守恒。
 * 要求两侧容器都 fullyRevealed（否则不可比）。口径对齐 warehouse.conserved。
 */
export function conserved(before, after) {
  if (!fullyRevealed(before?.box) || !fullyRevealed(after?.box)) return false;
  const combine = (x) => {
    const result = counts(x.bag.slots);
    for (const [id, n] of Object.entries(counts(x.box.slots))) result[id] = (result[id] ?? 0) + n;
    return result;
  };
  const a = combine(before);
  const b = combine(after);
  return Number.isFinite(before.bag.cash) && Number.isFinite(after.bag.cash)
    && [...new Set([...Object.keys(a), ...Object.keys(b)])].every((id) => (a[id] ?? 0) === (b[id] ?? 0))
    && before.bag.cash + before.box.cash === after.bag.cash + after.box.cash;
}

/**
 * 主背包网格空位（按产品渲染的空格算；需 loot 面板打开）。
 * 同时逐格校验背包锚点与当前服务端副本一致，任何不一致返回 null（判据失效，由调用方 fail-fast/skip）。
 * 口径对齐 warehouse.freeMainCells。
 */
export function freeMainCells(state) {
  const bag = state?.bag;
  const cells = state?.ui?.cells;
  if (!Number.isInteger(bag?.gridEnd) || !Array.isArray(cells)) return null;
  const seen = new Set();
  for (const cell of cells) {
    if (!Number.isInteger(cell.slot) || cell.slot < 0 || cell.slot >= bag.gridEnd || seen.has(cell.slot)) return null;
    seen.add(cell.slot);
    const item = bag.slots[cell.slot];
    if (cell.stack && !cell.cash && (!item || cell.stack.id !== item.id || cell.stack.n !== item.n)) return null;
    if (cell.empty && item) return null;
    if (!cell.empty && !cell.cash && !cell.stack) return null;
  }
  const cashInGrid = cells.filter((c) => c.cash).reduce((n, c) => n + c.cashAmount, 0);
  if (!Number.isFinite(bag.cash) || cashInGrid > bag.cash || (bag.cash === 0 && cashInGrid !== 0)) return null;
  if (Array.isArray(bag.cashLayout)) {
    for (const cell of cells.filter((c) => c.cash)) {
      if (!bag.cashLayout.some(([slot, n]) => slot === cell.slot && n === cell.cashAmount)) return null;
    }
  }
  for (let i = 0; i < bag.gridEnd; i++) {
    const item = bag.slots[i];
    if (!item) continue;
    const cell = cells.find((c) => c.slot === i);
    if (!cell?.stack || cell.stack.id !== item.id || cell.stack.n !== item.n) return null;
  }
  return cells.filter((c) => c.empty && Number.isInteger(c.slot) && c.slot >= 0 && c.slot < bag.gridEnd).length;
}

/**
 * 发服务端命令（player.transfer / player.takeAll / player.closeBox 等）。
 * 返回 { sent, result, note }：`result === null` 只代表已发送，**不代表服务端已结算**。
 */
export async function dispatch(page, name, args) {
  return page.evaluate(({ cmd, cmdArgs }) => {
    const g = window.__game;
    if (!g?.remote || !g.hasServer) return { sent: false, result: "no-remote", note: "联机状态不可用" };
    const result = g.act(cmd, cmdArgs);
    return { sent: true, result: result ?? null, note: result == null ? "null=已发送，不代表服务端已结算" : null };
  }, { cmd: name, cmdArgs: args }).catch(() => ({ sent: false, result: "eval-err", note: null }));
}

/** 状态驱动轮询直到 predicate(state) 成立（不固定 sleep）。 */
export async function waitLootChange(page, { key = null, predicate, timeoutMs = 12_000, intervalMs = 200 } = {}) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readLootState(page, { key });
    if (last && predicate(last)) return { observed: true, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(intervalMs);
  }
  return { observed: false, state: last, ms: Date.now() - t0 };
}

/**
 * 记录 `g.mirrorBox` 的**每一次变化**（用于「逐件揭示」判据）。
 * 主路径：hook `g.mirrorBox` 的 setter（每次服务端 box 下发都记一条）；
 * 兜底：50ms 轮询（hook 失败时仍能采到变化）。只在 pending/visible/key 变化时追加样本。
 * 同时记录读条（`.bm-scan-bar`）是否出现过（客户端推进，仅作表现层证据）。
 */
export async function installLootObserver(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game;
      if (!g) return { installed: false, reason: "no-game" };
      const store = (window.__rnLoot = window.__rnLoot ?? { samples: [], scanBar: false });
      if (store.__subscribed) return { installed: true, hooked: Boolean(store.__hooked), reason: "already" };
      let cur = g.mirrorBox;
      const rec = (v) => {
        const box = v;
        const pending = Number(box?.pending ?? 0);
        const visible = (box?.inv?.slots ?? []).filter(Boolean).length;
        const key = box?.key ?? null;
        const last = store.samples.at(-1);
        if (!last || last.pending !== pending || last.visible !== visible || last.key !== key) {
          store.samples.push({ at: Date.now(), key, pending, visible });
        }
        // PC 逐格读条是 .rn-pc-cw-scan-bar（hidden 控制），Mobile 是 .bm-scan-bar
        if (document.querySelector(".loot-shell .bm-scan-bar, .rn-pc-cw-scan-bar:not([hidden])")) store.scanBar = true;
      };
      try {
        Object.defineProperty(g, "mirrorBox", {
          configurable: true,
          get() { return cur; },
          set(v) { cur = v; rec(v); },
        });
        store.__hooked = true;
      } catch {
        store.__hooked = false;
      }
      store.__timer = setInterval(() => rec(g.mirrorBox), 50);
      rec(cur);
      store.__subscribed = true;
      return { installed: true, hooked: Boolean(store.__hooked), reason: null };
    });
  } catch {
    return { installed: false, hooked: false, reason: "eval-err" };
  }
}

/** 读 mirrorBox 变化样本（未安装返回 null）。 */
export async function readLootSamples(page) {
  return page.evaluate(() => {
    const s = window.__rnLoot;
    if (!s) return null;
    return { samples: s.samples.slice(), scanBar: Boolean(s.scanBar), hooked: Boolean(s.__hooked) };
  }).catch(() => null);
}
