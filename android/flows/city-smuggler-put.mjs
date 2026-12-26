/**
 * Android smuggler helpers for RN-028 cargo sale. Queue-put remains available
 * for diagnostics; RN-029 now owns cash-zone hold/interrupt, not this put path.
 *
 * Product evidence: city/index.ts smugglerHandler option id=put ("交入队列")
 * and putCargoToSmuggler; tools.ts gmGiveCargo placement=hand; HUD fire
 * data-mode=drop while carrying. QA does not expose ch.cargo / cargoId.
 */
import {selectLiveInteractables} from './live-interact-stage.mjs';
import {findControl} from './hud-semantics.mjs';
import {parseMoney, waitTradeView} from './city-fence-cash.mjs';
import {cargoDoorPoint, isAtCargoDoor} from './target-prefilter.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** True when the projected fire control is in product drop/carry mode. */
export function isCarryingCargo(dom) {
  if (!dom || dom.ok !== true) return false;
  const fire = (dom.controls ?? []).find(item => item?.id === 'fire') ?? findControl(dom, 'fire');
  return fire?.mode === 'drop';
}

/** Summarize a HUD menu for JSON evidence (mirrors live-interact-stage shape). */
function summarizeSmugglerMenu(menu) {
  if (!menu) return null;
  return {id: menu.id, optionCount: (menu.options ?? []).length,
    options: (menu.options ?? []).slice(0, 16).map(option => ({
      id: option?.id ?? null, text: option?.text ?? null,
      blocked: typeof option?.blocked === 'string' ? option.blocked.slice(0, 120) : null,
      missingTool: option?.missingTool === true, hold: option?.hold === true,
      seconds: Number.isFinite(option?.seconds) ? option.seconds : null,
    }))};
}

/**
 * Position at a smuggler van's rear cargo door and wait for its bound HUD menu.
 * Miami foot service is gated to the cargo-door zone (`miamiCashout atCargoDoor`),
 * so generic QA stands on the van flank never spawn a menu; computed rear points
 * (`target-prefilter cargoDoorPoint`) are used first, QA stand only as fallback.
 */
async function prepareSmugglerTarget(runtime, target, {menuPredicate = null, timeoutMs = 4500} = {}) {
  const evidence = {targetId: target?.id ?? null, stand: null, facing: null, menu: null};
  const fail = (status, reason) => ({ok: false, status, reason, evidence});
  let point = null;
  let standSource = null;
  const doorPoint = cargoDoorPoint(target);
  if (doorPoint) {
    point = {x: doorPoint.x, y: doorPoint.y, z: doorPoint.z};
    standSource = 'cargo-door';
  } else {
    const raw = await runtime.readStand(target.id).catch(() => null);
    if (raw?.stand && [raw.stand.x, raw.stand.y, raw.stand.z].every(Number.isFinite)) {
      point = {x: raw.stand.x, y: raw.stand.y, z: raw.stand.z};
      standSource = raw.stand.source ?? 'qa-stand';
    }
  }
  if (!point) return fail('oracle-invalid', 'stand-point-unexposed');
  // Position reuse: when the player already stands in this van's cargo-door
  // zone (e.g. opened the panel, sold, and reopened without leaving), skip
  // the teleport and go straight to facing + menu verification.
  let alreadyThere = false;
  if (standSource === 'cargo-door') {
    const s = await runtime.readStatus().catch(() => null);
    const p = s?.player;
    alreadyThere = s?.ok === true && s.scene?.locId === 'roam' && p?.grounded === true
      && p?.swimming === false && p?.inVehicle === false
      && Number.isFinite(p?.speed) && p.speed <= 0.22 && isAtCargoDoor(p, target);
  }
  if (alreadyThere) {
    standSource = 'already-at-cargo-door';
  } else {
    const tp = await runtime.teleport(point).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
    if (tp?.ok !== true) return fail('data-precondition', 'stand-teleport-not-acknowledged');
    const landed = await runtime.waitFor(async () => {
      const s = await runtime.readStatus().catch(() => null);
      const p = s?.player;
      const ok = s?.ok === true && s.scene?.locId === 'roam' && p?.grounded === true
        && p?.swimming === false && p?.inVehicle === false && Number.isFinite(p?.speed) && p.speed <= 0.22
        && Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z) <= 0.7;
      return {ok, status: s};
    }, {timeoutMs: 6000, pollMs: 150, label: 'smuggler-cargo-door-landing'});
    if (!landed.ok) return fail('data-precondition', 'stand-landing-unverified');
  }
  evidence.stand = {point, source: standSource};
  const facing = await runtime.alignFacing({
    targetId: target.id, target: {id: target.id, x: target.x, z: target.z},
    facePoint: {x: target.x, z: target.z}, expectedScene: 'roam',
  }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
  evidence.facing = {ok: facing?.ok === true, reason: facing?.reason ?? null};
  if (facing?.ok !== true) return fail('data-precondition', 'target-facing-unverified');
  let lastUi = null;
  let lastMenu = null;
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  do {
    lastUi = await runtime.readUi().catch(() => null);
    const menu = lastUi?.hudMenu;
    if (lastUi?.ok === true && menu?.id === `inter:${target.id}` && Array.isArray(menu.options)) {
      lastMenu = menu;
      if (!menuPredicate || menuPredicate(menu) === true) {
        evidence.menu = summarizeSmugglerMenu(menu);
        return {ok: true, status: 'verified', reason: null, target, stand: evidence.stand, ui: lastUi, facing, evidence};
      }
    }
    if (Date.now() >= deadline) break;
    await sleep(150);
  } while (true);
  evidence.menu = summarizeSmugglerMenu(lastMenu);
  return fail('data-precondition', lastMenu ? 'target-menu-does-not-match-case' : 'target-bound-menu-unavailable');
}

/** Pick a live smuggler whose menu currently offers an unblocked put option. */
export async function findSmugglerPut(runtime, {max = 8} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_smuggler');
  if (entities?.ok !== true) return {ok: false, reason: 'smuggler-entities-unavailable'};
  const candidates = selectLiveInteractables(entities, {kinds: ['city_smuggler'], max});
  const tried = [];
  for (const target of candidates) {
    const prepared = await prepareSmugglerTarget(runtime, target, {
      menuPredicate: menu => menu.options.some(option => option?.id === 'put' && !option.blocked),
    });
    if (!prepared.ok) { tried.push({id: target.id, reason: prepared.reason, menu: prepared.evidence?.menu ?? null}); continue; }
    const option = prepared.ui.hudMenu.options.find(item => item?.id === 'put' && !item.blocked);
    return {ok: true, target, prepared, option, tried};
  }
  return {ok: false, reason: candidates.length ? 'no-smuggler-put-option' : 'live-smuggler-unavailable', tried};
}

/** Open the trade panel at a runtime-discovered smuggler (option id `sell`). */
export async function openSmugglerTrade(runtime, {targetId = null, max = 8, requireHandCargo = false} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_smuggler');
  if (entities?.ok !== true) return {ok: false, reason: 'smuggler-entities-unavailable'};
  const candidates = selectLiveInteractables(entities, {kinds: ['city_smuggler'], max})
    .filter(target => !targetId || target.id === targetId);
  const tried = [];
  for (const target of candidates) {
    const prepared = await prepareSmugglerTarget(runtime, target, {
      menuPredicate: menu => menu.options.some(option => option?.id === 'sell' && !option.blocked),
    });
    if (!prepared.ok) { tried.push({id: target.id, reason: prepared.reason}); continue; }
    const before = await runtime.readSceneDom().catch(() => null);
    await runtime.tapSceneInteract('sell', {menuId: `inter:${target.id}`, targetId: target.id});
    const panel = await waitTradeView(runtime, 'smuggler', view => !requireHandCargo
      || view.hand?.hasCargo === true, 8000);
    if (!panel.ok) { tried.push({id: target.id, reason: 'smuggler-trade-panel-or-hand-cargo-unavailable'}); continue; }
    return {ok: true, target, prepared, before, ...panel};
  }
  return {ok: false, reason: candidates.length ? 'no-smuggler-trade-panel' : 'live-smuggler-unavailable', tried};
}

/** Real-touch the mobile trade primary button, then re-open the same buyer view to read its cash card. */
export async function commitSmugglerSale(runtime, {targetId, expectedHandCargo = true} = {}) {
  const opened = await openSmugglerTrade(runtime, {targetId, requireHandCargo: expectedHandCargo});
  if (!opened.ok) return {ok: false, reason: `oracle-invalid: ${opened.reason}`, opened};
  const viewBefore = opened.view;
  const hand = viewBefore.hand ?? null;
  if (expectedHandCargo && !(hand?.hasCargo === true && hand.included === true))
    return {ok: false, reason: 'oracle-invalid: hand-cargo-not-included-in-smuggler-quote', opened};
  const queuedBefore = viewBefore.queue?.visible === true && Boolean(viewBefore.queue.value?.trim());
  const vehicleBatchBefore = (viewBefore.slots ?? []).some(slot => slot?.side === 'vehicle' && slot.inBatch === true);
  if (queuedBefore || vehicleBatchBefore)
    return {ok: false, reason: 'data-precondition: smuggler-quote-includes-preexisting-queued-or-vehicle-cargo',
      opened, queuedBefore: viewBefore.queue ?? null, vehicleBatchBefore};
  const primary = viewBefore.primaryButton;
  if (!primary?.rect || primary.disabled) return {ok: false, reason: 'data-precondition: smuggler-sale-primary-unavailable', opened};
  const payoutBefore = parseMoney(viewBefore.cashZone?.amount ?? '') ?? 0;
  const point = runtime.physicalPointFromRect(primary.rect, opened.dom.viewport);
  if (!point.ok) return {ok: false, reason: `env-block: ${point.reason}`, opened};
  const touch = await runtime.tapPhysical(point.x, point.y);
  if (touch?.delivered !== true) return {ok: false, reason: 'input-invalid: smuggler-sale-primary-not-delivered', opened};
  const closed = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    return {ok: !dom.tradeViews?.some(view => view.kind === 'smuggler'), dom};
  }, {timeoutMs: 12_000, pollMs: 180, label: 'smuggler-sale-panel-close'});
  if (!closed.ok) return {ok: false, reason: 'biz-fail: smuggler-sale-did-not-settle', opened, touch};
  const heldAfter = isCarryingCargo(closed.status?.dom);
  if (heldAfter) return {ok: false, reason: 'biz-fail: smuggler-cargo-remains-in-hand-after-sale', opened, touch};
  const reopened = await openSmugglerTrade(runtime, {targetId, requireHandCargo: false});
  if (!reopened.ok) return {ok: false, reason: `oracle-invalid: ${reopened.reason}`, opened, touch};
  const cash = reopened.view.cashZone ?? null;
  const payoutAfter = parseMoney(cash?.amount ?? '') ?? 0;
  if (!cash?.visible || payoutAfter <= payoutBefore)
    return {ok: false, reason: 'biz-fail: smuggler-payout-did-not-increase', opened, touch, reopened,
      payoutBefore, payoutAfter};
  return {ok: true, target: opened.target, touch, closed: closed.status.dom, reopened,
    handBefore: hand, queuedBefore: viewBefore.queue ?? null, vehicleBatchBefore,
    heldAfter, cash, payoutBefore, payoutAfter, payoutDelta: payoutAfter - payoutBefore};
}

/** Reconcile one observed cash claim without treating text or dispatched input as settlement. */
export function evaluateSmugglerCashClaim({beforeCash, afterCash, actionIdle, holdAvailable}) {
  if (!Number.isSafeInteger(beforeCash) || !Number.isSafeInteger(afterCash))
    return {ok: false, status: 'oracle-invalid', reason: 'wallet-cash-unexposed'};
  if (actionIdle !== true) return {ok: false, status: 'biz-fail', reason: 'cash-claim-action-not-idle'};
  if (afterCash <= beforeCash) return {ok: false, status: 'biz-fail', reason: 'wallet-cash-did-not-increase'};
  return {ok: true, status: 'verified', reason: null, delta: afterCash - beforeCash, holdAvailable: holdAvailable === true};
}

/**
 * After a real put tap: carry HUD must leave drop mode, put option should
 * disappear or become blocked, and a new toast may appear (presence only).
 */
export function evaluateSmugglerPut({carriedBefore, carriedAfter, putAfter, toastBefore, toastAfter}) {
  if (carriedBefore !== true) return {ok: false, status: 'oracle-invalid', reason: 'carry-state-unexposed-before'};
  if (carriedAfter === true) return {ok: false, status: 'biz-fail', reason: 'still-carrying-after-put'};
  if (putAfter && putAfter.blocked == null && putAfter.id === 'put') {
    return {ok: false, status: 'biz-fail', reason: 'put-option-still-unblocked'};
  }
  const toastGrew = Number.isSafeInteger(toastAfter) && Number.isSafeInteger(toastBefore) && toastAfter > toastBefore;
  return {ok: true, status: 'verified', reason: null, toastGrew: toastGrew === true};
}
