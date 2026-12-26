/**
 * Shared Android fence-sale and cash-zone helpers for RN-028/RN-029/RN-030.
 *
 * Product evidence (read-only): city/index.ts fenceQuote/completeFenceDeal,
 * cashSettlement.ts city_cash hold+settle, mobile currency-bar data-currency-kind.
 * Callers still own identity, GM grants, real touch, and cleanup.
 */
import {prepareLiveInteractTarget, selectLiveInteractables} from './live-interact-stage.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Parse a visible product currency string into a rounded integer, or null. */
export function parseMoney(value) {
  if (typeof value !== 'string') return null;
  const match = value.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([kKmMbB])?/);
  if (!match) return null;
  const scale = ({k: 1_000, m: 1_000_000, b: 1_000_000_000}[String(match[2] ?? '').toLowerCase()] ?? 1);
  const n = Number(match[1]) * scale;
  return Number.isSafeInteger(Math.round(n)) ? Math.round(n) : null;
}

/** Read one projected currency-bar amount. Missing kind/value is oracle-invalid, not a pass. */
export function readCurrencyAmount(dom, kind = 'cash') {
  if (!dom || dom.ok !== true || !Array.isArray(dom.currencyBalances)) {
    return {ok: false, reason: 'currency-bar-unexposed', amount: null, kind};
  }
  const row = dom.currencyBalances.find(item => item?.kind === kind);
  const amount = parseMoney(row?.value);
  if (!Number.isSafeInteger(amount)) return {ok: false, reason: `currency-${kind}-unparsed`, amount: null, kind};
  return {ok: true, reason: null, amount, kind};
}

/** Bind live interact IO to a city-case runtime. */
export function liveTargetIo(runtime) {
  return {
    readStatus: () => runtime.readStatus(),
    readStand: id => runtime.readStand(id),
    teleport: point => runtime.teleport(point),
    alignFacing: args => runtime.alignFacing(args),
    readUi: () => runtime.readUi(),
  };
}

/** Wait for a product fence/smuggler trade view matching kind + predicate. */
export async function waitTradeView(runtime, kind, predicate = () => true, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let dom = null, view = null;
  do {
    dom = await runtime.readSceneDom().catch(() => null);
    view = (dom?.tradeViews ?? []).find(item => item.kind === kind) ?? null;
    if (dom?.ok && view && predicate(view)) return {ok: true, dom, view};
    if (Date.now() >= deadline) break;
    await sleep(160);
  } while (true);
  return {ok: false, dom, view};
}

/** Close one business panel using the product close control, never a generic dismiss. */
export async function closeBusinessPanel(runtime, expectedId) {
  const dom = await runtime.readSceneDom();
  if (!dom.panelIds?.includes(expectedId) || !dom.panelCloseRect) {
    return {ok: false, reason: 'oracle-invalid: product-panel-close-control-unavailable'};
  }
  const point = runtime.physicalPointFromRect(dom.panelCloseRect, dom.viewport);
  if (!point.ok) return {ok: false, reason: `env-block: ${point.reason}`};
  await runtime.tapPhysical(point.x, point.y);
  const closed = await runtime.waitFor(async () => {
    const after = await runtime.readSceneDom();
    return {ok: !after.panelIds?.includes(expectedId), panelIds: after.panelIds ?? []};
  }, {timeoutMs: 4000, pollMs: 140, label: `close-${expectedId}-panel`});
  return closed.ok ? {ok: true, panelIds: closed.status?.panelIds ?? []}
    : {ok: false, reason: `data-precondition: ${expectedId}-panel-close-unverified`};
}

/** Double-tap a visible item-slot so the mobile bag bridge stages it for sale. */
export async function doubleTapSlot(runtime, dom, slot) {
  if (!slot?.visible || !slot.rect) return {ok: false, reason: 'data-precondition: item-slot-not-touchable'};
  const point = runtime.physicalPointFromRect(slot.rect, dom.viewport);
  if (!point.ok) return {ok: false, reason: `env-block: ${point.reason}`};
  if (typeof runtime.tapPhysicalDouble === 'function') {
    const tap = await runtime.tapPhysicalDouble(point.x, point.y);
    return {ok: tap.delivered === true, x: point.x, y: point.y, method: tap.method ?? 'adb-input-double-tap'};
  }
  await runtime.tapPhysical(point.x, point.y);
  await sleep(80);
  await runtime.tapPhysical(point.x, point.y);
  return {ok: true, x: point.x, y: point.y, method: 'adb-input-tap-pair'};
}

/**
 * Open a live city_fence whose trade option is unblocked. Candidates come from
 * `/__qa/entities?kind=city_fence`; ids/coordinates are never hard-coded.
 */
export async function openFence(runtime, {max = 12, targetId = null} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_fence');
  if (entities?.ok !== true) return {ok: false, reason: 'fence-entities-unavailable'};
  const candidates = selectLiveInteractables(entities, {kinds: ['city_fence'], max})
    .filter(target => !targetId || target.id === targetId);
  const tried = [];
  for (const target of candidates) {
    const prepared = await prepareLiveInteractTarget({
      target, io: liveTargetIo(runtime), expectedScene: 'roam', timeoutMs: 4500,
      menuPredicate: menu => menu.options.some(option => option?.id === 'trade' && !option.blocked),
    });
    if (!prepared.ok) { tried.push({id: target.id, reason: prepared.reason}); continue; }
    await runtime.tapSceneInteract('trade', {menuId: `inter:${target.id}`, targetId: target.id});
    const view = await waitTradeView(runtime, 'fence', () => true, 8000);
    if (view.ok) return {ok: true, target, prepared, tried, ...view};
    tried.push({id: target.id, reason: 'fence-trade-view-missing'});
  }
  return {ok: false, reason: candidates.length ? 'no-fence-trade-panel' : 'live-fence-unavailable', tried};
}

/** Find a live cash zone whose current menu exposes an unblocked hold claim option. */
export async function findClaimableCashZone(runtime, {max = 10, near = null, targetId = null} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_cash');
  if (entities?.ok !== true) return {ok: false, reason: 'cash-zone-entities-unavailable'};
  const candidates = selectLiveInteractables(entities, {kinds: ['city_cash'], max})
    .filter(target => !targetId || target.id === targetId);
  if (near && Number.isFinite(near.x) && Number.isFinite(near.z)) {
    candidates.sort((a, b) => Math.hypot(a.x - near.x, a.z - near.z) - Math.hypot(b.x - near.x, b.z - near.z));
  }
  const tried = [];
  for (const target of candidates) {
    const prepared = await prepareLiveInteractTarget({
      target, io: liveTargetIo(runtime), expectedScene: 'roam', timeoutMs: 4000,
      menuPredicate: menu => menu.options.some(option => option?.hold === true && !option.blocked),
    });
    if (!prepared.ok) { tried.push({id: target.id, reason: prepared.reason}); continue; }
    const option = prepared.ui.hudMenu.options.find(item => item?.hold === true && !item.blocked);
    return {ok: true, target, prepared, option, tried};
  }
  return {ok: false, reason: candidates.length ? 'no-cash-zone-payout-menu' : 'cash-zone-unavailable', tried};
}

/**
 * Stage one bag slot into the fence sale set and tap the product primary button.
 * Item identity uses the visible slot label because Android DOM snapshots drop itemId.
 */
/** Strip optional trailing price suffix (e.g. "大马士革刀 $62,100" -> "大马士革刀"). */
export function stripSlotPriceSuffix(label) {
  return String(label ?? '').replace(/\s+\$[\d,]+$/, '').trim();
}

/** Match a fence bag slot label against a product item name (with or without price suffix). */
export function matchesFenceSlotLabel(label, itemName) {
  if (!label || !itemName) return false;
  return label === itemName || stripSlotPriceSuffix(label) === itemName;
}

export async function commitFenceSale(runtime, itemName) {
  const domBefore = await runtime.readSceneDom();
  const grids = (domBefore.itemGrids ?? []).filter(row => row.kind === 'bag' || row.kind === 'pocket');
  const slot = grids.flatMap(g => g.slots ?? []).find(row => row.state === 'filled'
    && matchesFenceSlotLabel(row.label, itemName) && row.disabled !== true);
  if (!slot) return {ok: false, reason: 'oracle-invalid: sellable-item-slot-lost'};
  const pt = runtime.physicalPointFromRect(slot.rect, domBefore.viewport);
  if (!pt.ok) return {ok: false, reason: `env-block: ${pt.reason}`};
  const tapped = await runtime.tapPhysical(pt.x, pt.y);
  if (tapped?.delivered !== true) return {ok: false, reason: 'env-block: fence-slot-tap-not-delivered'};
  const selectedWait = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    const view = dom.tradeViews?.find(row => row.kind === 'fence');
    const staged = view?.slots?.find(row => matchesFenceSlotLabel(row.label, itemName) && row.selected && parseMoney(row.price) > 0);
    return {ok: Boolean(view && staged && view.primaryButton && !view.primaryButton.disabled), dom, view, staged};
  }, {timeoutMs: 5000, pollMs: 150, label: 'fence-item-selected'});
  if (!selectedWait.ok) return {ok: false, reason: 'data-precondition: product-fence-selection-not-confirmed'};
  const beforePayout = selectedWait.status.view.payoutVisible ? parseMoney(selectedWait.status.view.payoutAmount) : 0;
  const primary = selectedWait.status.view.primaryButton;
  const clickPoint = runtime.physicalPointFromRect(primary.rect, selectedWait.status.dom.viewport);
  if (!clickPoint.ok) return {ok: false, reason: `env-block: ${clickPoint.reason}`};
  const click = await runtime.tapPhysical(clickPoint.x, clickPoint.y);
  const closed = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    return {ok: !dom.tradeViews?.some(row => row.kind === 'fence'), dom};
  }, {timeoutMs: 12_000, pollMs: 180, label: 'fence-sale-panel-close'});
  if (!closed.ok || click.delivered !== true) return {ok: false, reason: 'biz-fail: fence-sale-not-committed'};
  return {
    ok: true,
    beforePayout: Number.isSafeInteger(beforePayout) ? beforePayout : 0,
    stagedPrice: parseMoney(selectedWait.status.staged.price),
    touchDelivered: true,
  };
}

/** Product criminal cash-zone step from cashSettlement.ts CASH.step / svc_cash_zone.stepAmount. */
export const CASH_STEP = 15_000;
/** Product cash-zone reach in metres from cashSettlement.ts CASH.reach. */
export const CASH_REACH_M = 3;

/** Evaluate one cash-zone hold: wallet cash must rise; claim option may remain if the lot exceeds CASH.step. */
export function evaluateCashClaim({beforeCash, afterCash, actionIdle, holdStillAvailable}) {
  if (!Number.isSafeInteger(beforeCash) || !Number.isSafeInteger(afterCash)) {
    return {ok: false, status: 'oracle-invalid', reason: 'wallet-cash-unexposed'};
  }
  if (actionIdle !== true) return {ok: false, status: 'biz-fail', reason: 'cash-claim-action-not-idle'};
  if (!(afterCash > beforeCash)) return {ok: false, status: 'biz-fail', reason: 'wallet-cash-did-not-increase'};
  return {ok: true, status: 'verified', reason: null, delta: afterCash - beforeCash, holdStillAvailable: holdStillAvailable === true};
}

/**
 * One completed criminal cash step must add exactly CASH.step when pending and
 * bag room both cover that amount. A smaller remaining lot is not this case.
 */
export function evaluateCashStepClaim({beforeCash, afterCash, pendingBefore, pendingAfter, actionIdle, step = CASH_STEP}) {
  const base = evaluateCashClaim({beforeCash, afterCash, actionIdle, holdStillAvailable: true});
  if (!base.ok) return base;
  if (!Number.isSafeInteger(pendingBefore) || !Number.isSafeInteger(pendingAfter))
    return {ok: false, status: 'oracle-invalid', reason: 'pending-payout-unexposed'};
  if (pendingBefore < step) return {ok: false, status: 'data-precondition', reason: 'pending-below-one-cash-step'};
  if (base.delta !== step) return {ok: false, status: 'biz-fail', reason: 'wallet-delta-not-cash-step'};
  if (pendingAfter !== pendingBefore - step)
    return {ok: false, status: 'biz-fail', reason: 'pending-did-not-decrease-by-cash-step'};
  return {ok: true, status: 'verified', reason: null, delta: step, pendingAfter};
}

/**
 * Release or leave must stop the cast without paying again. Claimed wallet cash
 * and remaining pending payout both stay at the post-step baseline.
 */
export function evaluateCashInterrupt({
  walletBefore, walletAfter, pendingBefore, pendingAfter, actionIdle, interruptObserved,
}) {
  if (![walletBefore, walletAfter, pendingBefore, pendingAfter].every(Number.isSafeInteger))
    return {ok: false, status: 'oracle-invalid', reason: 'cash-interrupt-oracle-unexposed'};
  if (interruptObserved !== true) return {ok: false, status: 'biz-fail', reason: 'cash-cast-interrupt-not-observed'};
  if (actionIdle !== true) return {ok: false, status: 'biz-fail', reason: 'cash-claim-action-not-idle'};
  if (walletAfter !== walletBefore) return {ok: false, status: 'biz-fail', reason: 'interrupted-claim-changed-wallet'};
  if (pendingAfter !== pendingBefore) return {ok: false, status: 'biz-fail', reason: 'interrupted-claim-changed-pending'};
  if (pendingAfter <= 0) return {ok: false, status: 'biz-fail', reason: 'remaining-pending-not-preserved'};
  return {ok: true, status: 'verified', reason: null, walletAfter, pendingAfter};
}

/** Re-open the same fence panel and read the visible pending cash-zone amount. */
export async function readFencePendingPayout(runtime, {targetId = null} = {}) {
  const opened = await openFence(runtime, {targetId});
  if (!opened.ok) return {ok: false, reason: opened.reason, amount: null};
  const amount = opened.view?.payoutVisible ? parseMoney(opened.view.payoutAmount) : 0;
  const closed = await closeBusinessPanel(runtime, 'fence');
  if (!closed.ok) return {ok: false, reason: closed.reason, amount: Number.isSafeInteger(amount) ? amount : null};
  if (!Number.isSafeInteger(amount)) return {ok: false, reason: 'fence-payout-unparsed', amount: null};
  return {ok: true, amount, fenceId: opened.target.id};
}

/**
 * Shared test-account bag & cash cleanup helper for economy/fencing specs:
 * 1. Calls `REMOVE_ITEM {clear_all: true, include_equip: false}` to clear regular items
 *    (retries once after switching to civilian if blocked by criminal economy lock).
 * 2. Calls product `player.dropCash` via `overlayAct` (`player.ts:1184`) to clear
 *    `cash_1` stacks in-place (works around `tools.ts:730` where `clear_all` leaves
 *    `g.p.cash` non-zero and `syncCashLayout` re-hydrates cash back into the bag).
 */
export async function clearBagAndCash(runtime, {knownCash = null} = {}) {
  let cleared = await runtime.adminSim('REMOVE_ITEM', {clear_all: true, include_equip: false});
  if (cleared?.ok !== true) {
    await runtime.setIdentity('civilian').catch(() => null);
    await runtime.waitIdentity('civilian').catch(() => null);
    cleared = await runtime.adminSim('REMOVE_ITEM', {clear_all: true, include_equip: false});
  }
  let cashToDrop = Number.isSafeInteger(knownCash) && knownCash > 0 ? knownCash : null;
  if (cashToDrop === null && typeof runtime.readProductState === 'function') {
    const ps = await runtime.readProductState().catch(() => null);
    const liveCash = ps?.state?.cash;
    if (Number.isSafeInteger(liveCash) && liveCash > 0) cashToDrop = liveCash;
  }
  let cashDropped = {skipped: true, amount: 0, sent: false};
  if (cashToDrop && cashToDrop > 0 && typeof runtime.overlayAct === 'function') {
    let act = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      act = await runtime.overlayAct('player.dropCash', {amount: cashToDrop, expected: cashToDrop})
        .catch(error => ({sent: false, reason: String(error?.message ?? error).slice(0, 100)}));
      if (act?.sent === true) break;
    }
    cashDropped = {skipped: false, amount: cashToDrop, sent: act?.sent === true, reason: act?.reason ?? null};
  }
  const itemsCleared = cleared?.ok === true;
  const cashCleared = cashDropped.skipped === true || cashDropped.sent === true;
  return {
    ok: itemsCleared && cashCleared,
    itemsCleared,
    itemMessage: cleared?.message ?? null,
    itemReason: cleared?.reason ?? null,
    cashDropped,
  };
}
