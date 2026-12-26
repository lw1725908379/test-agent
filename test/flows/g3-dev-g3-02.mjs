/**
 * g3-dev-g3-02：ROW-272（RN-1127-0397/0398/0401）建筑面板五页签与储物存取辅助（独占实现）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb + D:/codes/redname-server @ ad3966a，只读）：
 * - sharedEstates 建筑面板：`ui/panels/baseBuilding.ts:400-620 buildSharedBuildingModel`；五页签 `buildingPages.ts:3-9`；
 *   面板 DOM `ui-components/web/base/building-board-view/index.ts:253-268`（`data-building-page`）、
 *   storagePane.ts（`button.rn-pc-bld-unit[data-unit]`）、cashPane.ts（`.rn-pc-bld-stats`、`.rn-pc-segmented`、`.rn-pc-amount-*`）、
 *   cargoPane.ts（`.rn-pc-bld-cargo-grid`/`[data-cargo]`）。
 * - 储物动作组（sharedEstates）：baseBuilding.ts:490-505 `put:<id>`「存入 / 物品名」、`take:<id>`「取出 / 物品名 × n」→
 *   `commitProperty` → `scene.property`（backend/remote/economy.ts:83-93）→ 服务端 `estateTransfer`
 *   （redname-server/services/economy/internal/service/estate/workshop.go:448-478；容量 `StorageRows*6`，bld_trailer=4*6=24）。
 * - 现金页：baseBuilding.ts:506-566（shared 模型 primary = base.deposit / take_cash）；
 *   客户端 `base.deposit` → sceneAuthority.depositBaseCash → custody.putBaseCash → scene.security verb `put_cash`
 *   （base/index.ts:344-360、room.ts:816-880、custody.ts:212-247；服务端本地 checkout 未见 put_cash 分支，见 gap plan 风险）。
 *
 * 约束：只读产品 state + 真实 UI 点击/键盘；等待全部 pollUntil。
 */
import { pollUntil } from "./poll.mjs";
import {
  readPropertyView, storageOf, storageUsedSlots, readInvCounts, readBuildingPanel,
  readOwnBaseState, refreshPropertyView, closeBuildingPanel, readUiSnapshot,
} from "./g3-dev-g3-01.mjs";

export const STORAGE_ITEM = "watch";
/** bld_trailer storageRows=4（items-weapons.json:4539）× CFG.slotsPerRow=6（config.ts:12）= 24。 */
export const TRAILER_STORAGE_CAP = 24;
/** 产品 items-weapons.json 各建筑 storageRows（容量 = rows × CFG.slotsPerRow=6）。 */
export const STORAGE_ROWS_BY_ITEM = Object.freeze({
  bld_trailer: 4, bld_cabin: 10, bld_mansion: 14, bld_warehouse: 12, bld_workshop: 4,
  bld_garage: 2, bld_garage_large: 2, bld_chemlab: 3, bld_growroom: 0, bld_carlift: 0, bld_helipad: 0,
});
export const SLOTS_PER_ROW = 6;
/** 按建筑件 id 计算储物容量（N=storageRows*6）；未知建筑返回 null。 */
export function storageCapFor(itemId) {
  const rows = STORAGE_ROWS_BY_ITEM[String(itemId)];
  return Number.isFinite(rows) ? rows * SLOTS_PER_ROW : null;
}
export const STORAGE_STACK = Object.freeze({ watch: 1 });
export const TAB_PAGES = Object.freeze([
  { option: "use", tab: "security", labelCsv: "安保", labelNow: "安保" },
  { option: "modules", tab: "modules", labelCsv: "模块", labelNow: "修改方案" },
  { option: "storage", tab: "storage", labelCsv: "储物", labelNow: "储物" },
  { option: "cash", tab: "cash", labelCsv: "现金", labelNow: "热钱" },
  { option: "cargo", tab: "cargo", labelCsv: "货物", labelNow: "货物" },
]);

/** 依据当前 building 面板 DOM 摘要判断该页签是否“有内容、非空白、无报错”。 */
export function tabHasContent(panel) {
  if (!panel || !panel.open || !panel.viewVisible) return false;
  const page = panel.pageAttr;
  if (page === "security" || page === "modules") {
    return (panel.sections?.length ?? 0) > 0 || (panel.footActions?.length ?? 0) > 0 || (panel.inspectorActions?.length ?? 0) > 0;
  }
  if (page === "storage") {
    return (panel.units?.length ?? 0) > 0 || (panel.actionGroups?.length ?? 0) > 0;
  }
  if (page === "cash") {
    return Boolean(panel.cash?.present) && /热钱/.test(String(panel.cash?.text || ""));
  }
  if (page === "cargo") {
    return Boolean(panel.cargo?.present) || (panel.paneTexts ?? []).some((t) => /货仓|货物/.test(t));
  }
  return false;
}

/** 提取页面空白/报错摘要（供记录与断言）。 */
export function tabErrorSummary(panel) {
  const alerts = (panel?.alerts ?? []).filter((t) => Boolean(t));
  const errTexts = [...alerts, ...((panel?.paneTexts ?? []).filter((t) => /失败|错误|异常|不存在|已更新|请稍后重试|连接失败|load failed/i.test(t)))];
  return { alerts, errors: [...new Set(errTexts)].slice(0, 6), emptyText: panel?.emptyText ?? "" };
}

/** 读当前 panel 的 storage 动作按钮列表。 */
export function storageActionsOf(panel) {
  const out = [];
  for (const g of panel?.actionGroups ?? []) {
    if (g.id !== "storage" && !/储物/.test(String(g.title || ""))) continue;
    for (const b of g.buttons ?? []) out.push(b);
  }
  return out;
}

/**
 * 选中「建筑储物」单元（sharedEstates 储物页动作组只在 selection.container==="storage" 时渲染，
 * baseBuilding.ts:490-505）；点击 button.rn-pc-bld-unit[data-unit="storage"] 并等 aria-pressed。
 */
export async function selectStorageUnit(page, unitKey = "storage", { timeoutMs = 4_000 } = {}) {
  const panel0 = await readBuildingPanel(page);
  const unit0 = (panel0?.units ?? []).find((u) => u.unit === unitKey) ?? null;
  if (!unit0) return { ok: false, reason: `unit-missing:${unitKey}`, panel: panel0 };
  if (unit0.picked) return { ok: true, via: "already", panel: panel0 };
  const loc = page.locator(`#ui .panel[data-panel="building"] button.rn-pc-bld-unit[data-unit="${unitKey}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, reason: `unit-click:${String(err?.message ?? err).slice(0, 120)}`, panel: panel0 };
  }
  const res = await pollUntil(() => readBuildingPanel(page), (p) => Boolean((p?.units ?? []).some((u) => u.unit === unitKey && u.picked === true)), {
    timeoutMs, pollMs: 130, label: `g3-storage-unit:${unitKey}`, log: false,
  });
  const panel = res.last ?? (await readBuildingPanel(page));
  return { ok: res.ok, via: "ui:click", panel, reason: res.ok ? null : "unit-not-picked" };
}

/** 等某个 data-action-id 按钮出现且可用（可选要求 enabled）。 */
export async function waitPanelAction(page, actionId, { requireEnabled = true, timeoutMs = 6_000 } = {}) {
  const res = await pollUntil(() => readBuildingPanel(page), (p) => {
    const all = (p?.actionGroups ?? []).flatMap((g) => g.buttons ?? []);
    const b = all.find((x) => x.actionId === actionId);
    if (!b) return false;
    return requireEnabled ? b.disabled === false : true;
  }, { timeoutMs, pollMs: 150, label: `g3-action:${actionId}`, log: false });
  const panel = res.last ?? (await readBuildingPanel(page));
  const all = (panel?.actionGroups ?? []).flatMap((g) => g.buttons ?? []);
  const button = all.find((x) => x.actionId === actionId) ?? null;
  return { ok: res.ok, button, panel, reason: res.ok ? null : (button ? "disabled" : "missing") };
}

/** 点击 building 面板中的动作组按钮（真实 UI click）。 */
export async function clickPanelAction(page, actionId, { timeoutMs = 3_000 } = {}) {
  const ready = await waitPanelAction(page, actionId, { requireEnabled: true, timeoutMs });
  if (!ready.ok) return { ok: false, reason: `action-not-ready:${ready.reason}(${actionId})`, button: ready.button };
  const loc = page.locator(`#ui .panel[data-panel="building"] button[data-action-id="${actionId}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: timeoutMs });
    return { ok: true, via: "ui:click", actionId, label: ready.button?.label ?? "" };
  } catch (err) {
    return { ok: false, via: "ui:click", actionId, reason: String(err?.message ?? err).slice(0, 140) };
  }
}

/** 轮询储物/背包权威变化（propertyView.estate.storage[slot].items 与 g.p.inv）。 */
export async function waitStorageItemState(page, plot, ledgerSlot, predicate, { timeoutMs = 8_000 } = {}) {
  const read = async () => {
    const [view, inv] = await Promise.all([readPropertyView(page, plot), readInvCounts(page)]);
    const storage = storageOf(view, ledgerSlot);
    return { view, storage, inv, usedSlots: storageUsedSlots(storage.items, STORAGE_STACK) };
  };
  const res = await pollUntil(read, (s) => Boolean(s && predicate(s)), { timeoutMs, pollMs: 150, label: "g3-storage-wait", log: false });
  const state = res.ok ? res.value : (res.last ?? (await read()));
  return { ok: res.ok, state, reason: res.ok ? null : "storage-state-timeout" };
}

/** 点击 `put:<item>` 存入 1 件并等权威计数 +1（背包 -1）；返回前后状态。 */
async function debugStorageProbe(page, plot, ledgerSlot, phase) {
  const info = await page.evaluate(({ plot, ledgerSlot, phase }) => {
    const g = window.__game?.link?.g ?? window.__game;
    const panel = document.querySelector(`#ui .panel[data-panel=building]`);
    const tx = (el) => String(el?.innerText || el?.textContent || ``).replace(/\s+/g, ` `).trim();
    const eco = g?.backend?.economy;
    const pv = typeof eco?.propertyView === `function` ? eco.propertyView(plot) : null;
    return {
      bagCells: [...document.querySelectorAll(`#ui .panel[data-panel=building] [data-slot]`)].slice(0, 6).map((x) => ({ slot: x.getAttribute(`data-slot`), item: x.getAttribute(`data-item`), kind: x.getAttribute(`data-slot-kind`), cls: x.className?.toString?.().slice(0, 80), aria: x.getAttribute(`aria-label`), text: tx(x).slice(0, 60) })),
      lootCells: [...document.querySelectorAll(`#ui .panel[data-panel=loot] [data-slot]`)].slice(0, 30).map((x) => ({ slot: x.getAttribute(`data-slot`), item: x.getAttribute(`data-item`), kind: x.getAttribute(`data-slot-kind`), cls: x.className?.toString?.().slice(0, 80), aria: x.getAttribute(`aria-label`), text: tx(x).slice(0, 60) })),
      dom: [...document.querySelectorAll(`[data-slot],[data-rn-key],[data-box],[data-item-id]`)].slice(0, 40).map((x) => ({ tag: x.tagName, slot: x.getAttribute(`data-slot`), key: x.getAttribute(`data-rn-key`) || x.getAttribute(`data-box`), item: x.getAttribute(`data-item-id`), cls: x.className?.toString?.().slice(0, 80), text: tx(x).slice(0, 60) })),
      phase, plot, ledgerSlot,
      urlKeys: [...new URL(location.href).searchParams.keys()],
      backend: { mode: g?.backend?.mode ?? null, sharedEstates: Boolean(g?.backend?.capabilities?.sharedEstates), remote: Boolean(g?.remote), loc: g?.loc?.def?.id ?? null, realm: g?.realm?.realm ?? null },
      inv: (g?.p?.inv?.slots ?? []).filter(Boolean).map((s) => ({ id: s.id, n: s.n })),
      estate: pv?.estate ? { mine: pv.estate.mine, version: pv.estate.version, buildings: pv.estate.buildings, storage: pv.estate.storage?.[ledgerSlot] ?? null } : null,
      panel: {
        component: panel?.querySelector(`[data-rn-component]`)?.getAttribute(`data-rn-component`) ?? null,
        page: panel?.querySelector(`[data-building-page]`)?.getAttribute(`data-building-page`) ?? null,
        primary: tx(panel?.querySelector(`.rn-pc-station-panel-primary`)),
        units: [...(panel?.querySelectorAll(`button[data-unit]`) ?? [])].map((b) => ({ unit: b.dataset.unit, picked: b.getAttribute(`aria-pressed`) === `true`, text: tx(b) })),
        actionIds: [...(panel?.querySelectorAll(`button[data-action-id]`) ?? [])].map((b) => b.dataset.actionId),
        groups: [...(panel?.querySelectorAll(`[data-action-group]`) ?? [])].map((x) => ({ id: x.dataset.actionGroup, text: tx(x).slice(0, 240) })),
      },
      panels: [...document.querySelectorAll(`#ui .panel[data-panel]`)].map((p) => ({ panel: p.dataset.panel, text: tx(p).slice(0, 180) })),
    };
  }, { plot, ledgerSlot, phase }).catch((e) => ({ phase, error: String(e?.message ?? e) }));
  console.log(new Date().toISOString(), `[g3-debug]`, JSON.stringify(info));
  return info;
}

export async function depositItemViaStorageTab(page, { plot, ledgerSlot, itemId = STORAGE_ITEM, timeoutMs = 8_000 } = {}) {
  await debugStorageProbe(page, plot, ledgerSlot, `deposit-before`);
  const unit = await selectStorageUnit(page, "storage");
  if (!unit.ok) return { ok: false, stage: "unit", reason: unit.reason, unit, before: null };
  const beforeView = await readPropertyView(page, plot);
  await debugStorageProbe(page, plot, ledgerSlot, `deposit-after-unit`);
  const primary = page.locator(`#ui .panel[data-panel=building] .rn-pc-station-panel-primary`).first();
  if (await primary.count()) {
    await primary.click({ timeout: 2_000 }).catch(() => undefined);
    await page.waitForTimeout(600);
    await debugStorageProbe(page, plot, ledgerSlot, `deposit-after-primary`);
    const bagWatch = page.locator(`#ui .panel[data-panel=building] button[data-slot][aria-label=手表]`).first();
    if (await bagWatch.count()) {
      await bagWatch.dblclick({ timeout: 2_000 }).catch(() => undefined);
      await page.waitForTimeout(900);
      await debugStorageProbe(page, plot, ledgerSlot, `deposit-after-dblclick`);
      const lootEmpty = page.locator(`#ui .panel[data-panel=loot] [data-slot].rn-pc-cw-cell.is-empty`).first();
      if (await lootEmpty.count()) {
        await bagWatch.dragTo(lootEmpty, { timeout: 2_000 }).catch(() => undefined);
        await page.waitForTimeout(900);
        await debugStorageProbe(page, plot, ledgerSlot, `deposit-after-drag`);
      }
    }
  }
  const before = { storage: storageOf(beforeView, ledgerSlot), inv: await readInvCounts(page) };
  const beforeCount = before.storage.items[itemId] ?? 0;
  const beforeBag = before.inv[itemId] ?? 0;
  const click = await clickPanelAction(page, `put:${itemId}`, { timeoutMs: 4_000 });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason, click, before };
  const waited = await waitStorageItemState(page, plot, ledgerSlot, (s) => (s.storage.items[itemId] ?? 0) >= beforeCount + 1 && (s.inv[itemId] ?? 0) <= beforeBag - 1, { timeoutMs });
  const after = waited.state;
  return {
    ok: waited.ok,
    stage: waited.ok ? "done" : "wait",
    reason: waited.reason,
    click,
    before,
    after: { view: after.view, storage: after.storage, inv: after.inv, usedSlots: after.usedSlots },
    deltaStorage: (after.storage.items[itemId] ?? 0) - beforeCount,
    deltaBag: (after.inv[itemId] ?? 0) - beforeBag,
    panel: await readBuildingPanel(page),
  };
}

/** 点击 `take:<item>` 取出 1 件并等权威计数 -1（背包 +1）。 */
export async function takeItemViaStorageTab(page, { plot, ledgerSlot, itemId = STORAGE_ITEM, timeoutMs = 8_000 } = {}) {
  const unit = await selectStorageUnit(page, "storage");
  if (!unit.ok) return { ok: false, stage: "unit", reason: unit.reason, unit, before: null };
  const beforeView = await readPropertyView(page, plot);
  const before = { storage: storageOf(beforeView, ledgerSlot), inv: await readInvCounts(page) };
  const beforeCount = before.storage.items[itemId] ?? 0;
  const beforeBag = before.inv[itemId] ?? 0;
  const click = await clickPanelAction(page, `take:${itemId}`, { timeoutMs: 4_000 });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason, click, before };
  const waited = await waitStorageItemState(page, plot, ledgerSlot, (s) => (s.storage.items[itemId] ?? 0) <= Math.max(0, beforeCount - 1) && (s.inv[itemId] ?? 0) >= beforeBag + 1, { timeoutMs });
  const after = waited.state;
  return {
    ok: waited.ok,
    stage: waited.ok ? "done" : "wait",
    reason: waited.reason,
    click,
    before,
    after: { view: after.view, storage: after.storage, inv: after.inv, usedSlots: after.usedSlots },
    deltaStorage: (after.storage.items[itemId] ?? 0) - beforeCount,
    deltaBag: (after.inv[itemId] ?? 0) - beforeBag,
    panel: await readBuildingPanel(page),
  };
}

/** 在 cash 页签切换存/取方向（.rn-pc-segmented button[data-option-id]）。 */
export async function selectCashDirection(page, dir, { timeoutMs = 4_000 } = {}) {
  const loc = page.locator(`#ui .panel[data-panel="building"] button[data-option-id="${dir}"]`).first();
  try {
    if (!(await loc.count().catch(() => 0))) return { ok: false, reason: `direction-missing:${dir}` };
    if (await loc.isDisabled().catch(() => true)) return { ok: false, reason: `direction-disabled:${dir}` };
    await loc.click({ timeout: 2_000 });
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 120) };
  }
  const res = await pollUntil(() => readBuildingPanel(page), (p) => {
    const d = (p?.cash?.directions ?? []).find((x) => x.id === dir);
    return Boolean(d && d.selected === true);
  }, { timeoutMs, pollMs: 120, label: `g3-cash-dir:${dir}`, log: false });
  return { ok: res.ok, reason: res.ok ? null : "direction-not-selected", panel: res.last ?? (await readBuildingPanel(page)) };
}

/** 点击 cash 页签主按钮（存入/取出）并等 propertyView 现金变化。 */
export async function clickCashPrimaryAndObserve(page, { plot, ledgerSlot, direction = null, timeoutMs = 8_000 } = {}) {
  if (direction) {
    const sel = await selectCashDirection(page, direction);
    if (!sel.ok) return { ok: false, stage: "direction", reason: sel.reason, panel: sel.panel };
  }
  const beforeView = await readPropertyView(page, plot);
  const beforeCash = storageOf(beforeView, ledgerSlot).cash;
  const beforePlayer = await page.evaluate(() => Number(window.__game?.p?.cash ?? window.__game?.link?.g?.p?.cash ?? 0) || 0).catch(() => 0);
  const panelBefore = await readBuildingPanel(page);
  if (!panelBefore?.primary?.visible) return { ok: false, stage: "primary", reason: "primary-missing", panel: panelBefore };
  if (panelBefore.primary.disabled) return { ok: false, stage: "primary", reason: `primary-disabled(${panelBefore.primary.text})`, panel: panelBefore };
  const loc = page.locator("#ui .panel[data-panel=\"building\"] .rn-pc-station-panel-primary").first();
  try {
    await loc.click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, stage: "click", reason: String(err?.message ?? err).slice(0, 140), panel: panelBefore };
  }
  const t0 = Date.now();
  let afterView = beforeView;
  let afterCash = beforeCash;
  let afterPlayer = beforePlayer;
  let changed = false;
  while (Date.now() - t0 < timeoutMs) {
    await page.waitForTimeout(200).catch(() => undefined);
    afterView = await readPropertyView(page, plot);
    afterCash = storageOf(afterView, ledgerSlot).cash;
    afterPlayer = await page.evaluate(() => Number(window.__game?.p?.cash ?? window.__game?.link?.g?.p?.cash ?? 0) || 0).catch(() => beforePlayer);
    if (afterCash !== beforeCash || afterPlayer !== beforePlayer) { changed = true; break; }
  }
  const panelAfter = await readBuildingPanel(page);
  const ui = await readUiSnapshot(page);
  return {
    ok: changed, stage: changed ? "done" : "wait", reason: changed ? null : "cash-unchanged",
    beforeCash, afterCash, beforePlayer, afterPlayer, deltaCash: afterCash - beforeCash, deltaPlayer: afterPlayer - beforePlayer,
    primaryText: panelBefore.primary.text, panelBefore, panelAfter, toasts: ui.toasts, alerts: ui.alerts,
  };
}

/** 从当前面板读取建筑储物/现金的 UI 摘要（用于断言与记录）。 */
export function storageUiSummary(panel) {
  const unit = (panel?.units ?? []).find((u) => u.unit === "storage" || /建筑储物/.test(u.label)) ?? null;
  const actions = storageActionsOf(panel);
  return {
    unit,
    actions,
    putWatch: actions.find((a) => a.actionId === `put:${STORAGE_ITEM}`) ?? null,
    takeWatch: actions.find((a) => a.actionId === `take:${STORAGE_ITEM}`) ?? null,
  };
}

export { readOwnBaseState, refreshPropertyView, closeBuildingPanel, readPropertyView, storageOf, storageUsedSlots, readInvCounts };
