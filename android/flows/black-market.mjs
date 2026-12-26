/**
 * ROW-021 mobile black-market / free starter pistol flow (flows layer,
 * dependency-injected, QA-state-first, DOM fallback only).
 *
 * Business alignment with PC `test/specs/ROW-019-032.spec.mjs` S4 (add 6-7):
 * the PC opens the shop via `ctl.interact(option:"market")` and asserts
 * `pistol===1` (or no duplicate when already owned). PC practice is
 * "product runtime state first, DOM only as fallback" (see
 * `docs/redname-workflow/经验与迭代.md:109,716,856`). The mobile equivalent of
 * that runtime state is the product's own read-only QA projection
 * `platform/qaReadonlyDiag.ts` (`/__qa/ui`, `/__qa/status`), NOT a CDP DOM
 * expression: semantic `hudMenu.options[].id` + `touchControls.interactRects`,
 * `topPanel`/`market.cards` (`data-offer`/`data-offer-state` + device-pixel
 * rect), `panelCloseRect`, `panelButtons` and `guide.done`. A CDP DOM
 * observation is only consulted when QA cannot supply a semantic rect, and
 * each such fallback is recorded as evidence. Display text/price is info only,
 * never asserted.
 *
 * Product oracles: `platform/qaReadonlyDiag.ts:424,539-552` (`market.cards`),
 * `ui-mobile/panels/market.ts:537-553,709-718,820-840` (free starter offer,
 * checkout `free: freeStarter`), `core/systems/economy/shops.ts:52-55,266-267,
 * 296-297` (price-0 starter only when free, give ammo + `markStarterPistol`),
 * `core/systems/guide.ts:175-178,218,713-719` (`unlock_pistol` chain step done
 * when `starterPistolUnlocked` && `guideFlag pistol>0`). `guide.done` gaining
 * `unlock_pistol` is the QA-exposed equivalent of PC `pistol===1`; the QA build
 * does not expose `guide.flags`/inventory, so nothing is guessed from those.
 *
 * No game state, DOM, yaw or panel is written directly: reads, taps, sleeps and
 * evidence records are injected by the caller. Fail-closed on missing QA
 * states/rects, unverified taps, guide regressions, panel/vehicle side effects
 * and timeout/step limits.
 */
import {sanitizeError} from '../framework/error-evidence.mjs';

/** Semantic menu/option ids emitted by the product for the Lenny black market. */
export const MARKET_MENU_ID = 'inter:lenny';
export const MARKET_OPTION_IDS = Object.freeze(['market']);
/** Semantic `data-offer` id of the starter pistol card (product `market.ts:546` offerId). */
export const STARTER_OFFER = 'dp9_mk1';
/** Product two-step starter: free unlock of supply, then the one-time free claim. */
export const STARTER_STATES = Object.freeze(['unlock', 'buy']);
/** Guide chain step completed by the first free pistol claim. */
export const PISTOL_STEP = 'unlock_pistol';
/** Product panel id for the shop. */
export const MARKET_PANEL_ID = 'shop';

const DEFAULT_OPTIONS = Object.freeze({
  maxPolls: 40, pollMs: 150, settleMs: 300, maxClaimTaps: 4, resumeFromOpenMarket: false,
});

/** Coerce a finite integer device-pixel coordinate, or null. Pure. */
function devicePx(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}
/** Normalize a semantic option id to lowercase for comparison. Pure. */
function optionId(value) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}
/** Semantic rect gate shared by QA and fallback projections. Pure. */
function rectPoint(rect) {
  return devicePx(rect?.devCx) !== null && devicePx(rect?.devCy) !== null
    ? {x: devicePx(rect.devCx), y: devicePx(rect.devCy)} : null;
}

/**
 * Validate the Lenny black-market prompt from projected QA `/__qa/ui`.
 * Returns the semantic option id to act on; never compares display labels.
 */
export function evaluateMarketMenu(ui) {
  if (!ui || ui.ok !== true) return {ok: false, reason: 'oracle-invalid: qa-ui-unexposed', menuId: null, optionId: null, optionCount: 0, optionIndex: null};
  if (!ui.hudMenu) return {ok: false, reason: 'oracle-invalid: qa-hud-menu-unexposed', menuId: null, optionId: null, optionCount: 0, optionIndex: null};
  if (ui.hudMenu.id !== MARKET_MENU_ID)
    return {ok: false, reason: 'data-precondition: market-prompt-not-shown', menuId: ui.hudMenu.id, optionId: null, optionCount: 0, optionIndex: null};
  const options = Array.isArray(ui.hudMenu.options) ? ui.hudMenu.options : [];
  const candidate = options.find(item => MARKET_OPTION_IDS.includes(optionId(item?.id)) && item?.blocked == null);
  if (!candidate)
    return {ok: false, reason: 'oracle-invalid: market-option-unexposed', menuId: ui.hudMenu.id, optionId: null, optionCount: options.length, optionIndex: null};
  return {ok: true, reason: null, menuId: ui.hudMenu.id, optionId: candidate.id,
    optionCount: options.length, optionIndex: Number.isInteger(candidate.index) ? candidate.index : options.indexOf(candidate)};
}

/**
 * QA-first touch target for the semantic market option: pair the product's
 * `hudMenu.options[].index` with `touchControls.interactRects[].index` (both
 * come from `platform/qaReadonlyDiag.ts` and are device-pixel rects). Never
 * matches label text. Returns null when the structural pairing is unverified,
 * so the caller can fall back to the DOM projection.
 */
export function findMarketOptionTargetFromQa(ui, optionIndex) {
  const rects = Array.isArray(ui?.interactRects) ? ui.interactRects : [];
  const options = Array.isArray(ui?.hudMenu?.options) ? ui.hudMenu.options : [];
  if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= options.length) return null;
  if (rects.length !== options.length) return null;
  const hit = rects.find(item => item?.index === optionIndex) ?? null;
  const point = hit ? rectPoint(hit.rect) : null;
  return point ? {...point, optionId: options[optionIndex]?.id ?? null, source: 'qa'} : null;
}

/**
 * DOM fallback target for the market option (only used when QA rects are
 * structurally unavailable). Semantic `menuId`/`optionId` only.
 */
export function findMarketOptionTargetFromDom(dom, semanticOptionId) {
  const controls = Array.isArray(dom?.interact?.controls) ? dom.interact.controls : [];
  const wanted = optionId(semanticOptionId);
  const control = controls.find(item => item?.clickable === true && item?.visible === true &&
    item?.menuId === MARKET_MENU_ID && optionId(item?.optionId) === wanted && rectPoint(item?.rect));
  const point = control ? rectPoint(control.rect) : null;
  return point ? {...point, optionId: control.optionId, source: 'dom'} : null;
}

/** Authoritative "shop open" gate from QA UI, with optional DOM fallback. Pure. */
export function evaluateMarketOpen({qaUi = null, dom = null} = {}) {
  const qaCards = Array.isArray(qaUi?.market?.cards) ? qaUi.market.cards : [];
  const domCards = Array.isArray(dom?.market?.cards) ? dom.market.cards : [];
  const qaOpen = qaUi?.topPanel === MARKET_PANEL_ID || qaUi?.market?.open === true;
  const domOpen = dom?.market?.present === true && dom?.market?.visible === true;
  const open = qaOpen || domOpen;
  const cardCount = qaCards.length || domCards.length;
  if (!open) return {ok: false, reason: 'data-precondition: market-panel-not-open', marketOpen: false, cardCount, source: 'qa'};
  if (cardCount < 1) return {ok: false, reason: 'oracle-invalid: market-cards-unexposed', marketOpen: true, cardCount, source: 'qa'};
  return {ok: true, reason: null, marketOpen: true, cardCount, source: qaCards.length ? 'qa' : 'dom'};
}

/**
 * Select the semantic starter pistol card with a real device rect. QA
 * `market.cards` is primary; the DOM projection is a fallback only. The free
 * nature of the offer is derived from product state (`guide.done` lacking
 * `unlock_pistol` => `starterPistolFree`), never from price/label text.
 */
export function selectStarterCard({qaUi = null, dom = null} = {}) {
  const pick = (items, source) => {
    const hit = STARTER_STATES.map(state => items.find(item => item?.offer === STARTER_OFFER &&
      item?.state === state && item?.disabled !== true && item?.visible !== false && rectPoint(item?.rect)))
      .find(Boolean);
    const point = hit ? rectPoint(hit.rect) : null;
    return point ? {ok: true, reason: null,
      candidate: {...point, offer: hit.offer, state: hit.state}, source} : null;
  };
  return pick(Array.isArray(qaUi?.market?.cards) ? qaUi.market.cards : [], 'qa')
    ?? pick(Array.isArray(dom?.market?.cards) ? dom.market.cards : [], 'dom')
    ?? {ok: false, reason: 'oracle-invalid: starter-offer-unexposed', candidate: null, source: null};
}

/** Select the product primary checkout control (DOM fallback only; QA panelButtons carries no semantic ids). */
export function selectCheckoutTargetFromDom(dom) {
  const primary = dom?.market?.primary;
  const point = primary?.present === true && primary?.visible === true && primary?.disabled !== true
    ? rectPoint(primary?.rect) : null;
  return point
    ? {ok: true, reason: null, candidate: {...point, action: primary.action ?? null}, source: 'dom'}
    : {ok: false, reason: 'oracle-invalid: market-checkout-unexposed', candidate: null, source: null};
}

/** QA-first panel close target (`panelCloseRect` from the product QA projection). Pure. */
export function selectPanelCloseTarget(ui, dom = null) {
  const point = rectPoint(ui?.panelClose);
  if (point) return {ok: true, reason: null, candidate: point, source: 'qa'};
  const fallback = dom?.market?.panelClose?.visible === true
    ? rectPoint(dom.market.panelClose.rect) : null;
  return fallback ? {ok: true, reason: null, candidate: fallback, source: 'dom'}
    : {ok: false, reason: 'input-invalid: market-panel-close-rect-unexposed', candidate: null, source: null};
}

/**
 * Evaluate the black-market terminal state from before/after QA status + UI.
 * `guide.done` must gain `unlock_pistol` on the first-claim branch; the
 * already-owned branch must not tap the free claim and must not change guide
 * state. Panels/dialogue/vehicle side effects stay fail-closed.
 */
export function evaluateMarketOutcome({beforeStatus = null, afterStatus = null, afterUi = null,
  marketOpened = false, claimTaps = 0, panelClosed = false, domFallbacks = 0} = {}) {
  const before = Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : null;
  const after = Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : null;
  const hadPistol = before ? before.includes(PISTOL_STEP) : null;
  const evidence = {
    marketOpened, claimTaps, panelClosed, domFallbacks, guideBefore: before, guideAfter: after,
    hadPistol, pistolOracle: 'guide.done:unlock_pistol',
    pistolStepGained: before && after ? !hadPistol && after.includes(PISTOL_STEP) : null,
    topPanel: afterUi?.topPanel ?? null, panelsOpen: afterUi?.panelsOpen ?? null,
    marketOpen: afterUi?.market?.open ?? null, dialogueOpen: afterUi?.dialogue?.open ?? null,
    inVehicle: afterStatus?.player?.inVehicle ?? null, hudMenuId: afterUi?.hudMenu?.id ?? null,
  };
  if (!before || !after) return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: guide-done-unexposed', evidence};
  if (before.some(item => !after.includes(item)))
    return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: task-state-regressed', evidence};
  if (!marketOpened) return {ok: false, status: 'data-precondition', reason: 'data-precondition: market-panel-not-open', evidence};
  if (!panelClosed || afterUi?.panelsOpen !== false || afterUi?.market?.open === true)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: market-panel-not-closed', evidence};
  if (hadPistol && claimTaps > 0)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: starter-pistol-duplicate-claim', evidence};
  if (!hadPistol && (!evidence.pistolStepGained || claimTaps < 1))
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: starter-pistol-not-claimed', evidence};
  if (afterUi?.dialogue?.open !== false || afterStatus?.player?.inVehicle !== false || !afterUi?.hudMenu)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: unexpected-side-effects', evidence};
  return {ok: true, status: 'passed', reason: null, evidence};
}

/**
 * Run the QA-state-first black-market claim over injected adapters.
 *
 * Required: `readUi` (projected QA UI), `readStatus` (projected QA status),
 * `tap({x,y,role})`, `record`, `sleep(ms)`; `overlay` is the PC-equivalent
 * product action bridge (`ctl.interact` on the semantic QA menu option) and is
 * preferred over any rect, `readDom` is an OPTIONAL last-resort fallback
 * consulted only when QA cannot supply a semantic rect, `onState` is optional.
 * `options.maxPolls` bounds each wait, `options.maxClaimTaps` bounds real claim
 * taps. Returns `{ok,status,reason,steps,terminal,taskState,textInfo,evidence}`;
 * never claims success without `guide.done` evidence and clean terminal state.
 * Throws only canonical `<kind>: <kebab-code>` reasons.
 */
export async function runBlackMarketClaim({
  readUi, readStatus, tap, readDom = null, overlay = null, closePanel = null,
  record = async () => {}, sleep = async () => {}, onState = null, options = {},
} = {}) {
  for (const [name, fn] of Object.entries({readUi, readStatus, tap, record, sleep}))
    if (typeof fn !== 'function') throw new Error('env-block: black-market-arguments-invalid');
  if (readDom !== null && typeof readDom !== 'function') throw new Error('env-block: black-market-arguments-invalid');
  if (overlay !== null && (typeof overlay !== 'object' || typeof overlay.act !== 'function'))
    throw new Error('env-block: black-market-arguments-invalid');
  if (closePanel !== null && typeof closePanel !== 'function') throw new Error('env-block: black-market-arguments-invalid');
  if (onState !== null && typeof onState !== 'function') throw new Error('env-block: black-market-arguments-invalid');
  const o = {...DEFAULT_OPTIONS, ...options};
  if (!Number.isSafeInteger(o.maxPolls) || o.maxPolls < 1 || o.maxPolls > 200 ||
      !Number.isSafeInteger(o.pollMs) || o.pollMs < 1 || o.pollMs > 5000 ||
      !Number.isSafeInteger(o.settleMs) || o.settleMs < 0 || o.settleMs > 10000 ||
      !Number.isSafeInteger(o.maxClaimTaps) || o.maxClaimTaps < 1 || o.maxClaimTaps > 6 ||
      typeof o.resumeFromOpenMarket !== 'boolean')
    throw new Error('env-block: black-market-options-invalid');
  const steps = [], textInfo = [];
  let domFallbacks = 0, marketOpened = false, panelClosed = false, claimTaps = 0;
  let afterUi = null, afterStatus = null, terminal = null;
  const readDomFallback = async () => {
    if (!readDom) return null;
    domFallbacks += 1;
    await record({stage: 'market-dom-fallback', count: domFallbacks});
    try { return await readDom(); } catch { return null; }
  };
  const reasonOf = message => {
    const value = typeof message === 'string' ? message : '';
    return /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(value)
      ? value : 'biz-fail: black-market-failed';
  };
  const beforeStatus = await readStatus();
  try {
    const entryUi = await readUi();
    if (o.resumeFromOpenMarket) {
      // Breakpoint regression: continue from an already open shop panel, no
      // reset, no menu/overlay action, no walk or facing.
      const gate = evaluateMarketOpen({qaUi: entryUi});
      if (!gate.ok) throw new Error(gate.reason);
      afterUi = entryUi;
      marketOpened = true;
      textInfo.push({stage: 'market-resumed', topPanel: entryUi?.topPanel ?? null,
        marketOpen: entryUi?.market?.open ?? null, cardCount: gate.cardCount});
      await record({stage: 'market-resumed-from-open-panel', cardCount: gate.cardCount});
    } else {
      const menu = evaluateMarketMenu(entryUi);
      if (!menu.ok) throw new Error(menu.reason);
      if (overlay) {
        // PC-equivalent product action: QA semantic option id -> ctl.interact,
        // no HUD DOM selector involved (device/scene-leave-cdp.mjs:26 whitelist).
        const receipt = await overlay.act({action: 'ctl.interact',
          args: {menu: menu.menuId, option: menu.optionId}});
        if (receipt?.sent !== true) throw new Error('input-invalid: market-open-interface-unverified');
        await record({stage: 'market-open-interface', menuId: menu.menuId, optionId: menu.optionId,
          action: 'ctl.interact', source: 'product-overlay'});
        steps.push({step: 1, role: 'open', optionId: menu.optionId, source: 'product-overlay'});
      } else {
        const target = findMarketOptionTargetFromQa(entryUi, menu.optionIndex)
          ?? (readDom ? findMarketOptionTargetFromDom(await readDomFallback(), menu.optionId) : null);
        if (!target) throw new Error('input-invalid: market-option-rect-unexposed');
        const openReceipt = await tap({x: target.x, y: target.y, role: 'open'});
        if (openReceipt?.delivered !== true || openReceipt?.released !== true)
          throw new Error('input-invalid: market-open-tap-unverified');
        await record({stage: 'market-open-tap', menuId: menu.menuId, optionId: target.optionId,
          x: target.x, y: target.y, source: target.source});
        steps.push({step: 1, role: 'open', x: target.x, y: target.y, optionId: target.optionId, source: target.source});
      }
      for (let poll = 0; poll <= o.maxPolls; poll++) {
        afterUi = await readUi();
        const gate = evaluateMarketOpen({qaUi: afterUi});
        if (gate.ok) {
          marketOpened = true;
          textInfo.push({stage: 'market-open', topPanel: afterUi?.topPanel ?? null,
            marketOpen: afterUi?.market?.open ?? null, cardCount: gate.cardCount});
          await onState?.('market-open', {menuId: menu.menuId, optionId: menu.optionId});
          break;
        }
        if (poll === o.maxPolls) {
          const dom = await readDomFallback();
          const fallback = evaluateMarketOpen({qaUi: afterUi, dom});
          if (fallback.ok) { marketOpened = true; break; }
          throw new Error(fallback.reason);
        }
        await sleep(o.pollMs);
      }
    }

    const hadPistol = Array.isArray(beforeStatus?.guide?.done) && beforeStatus.guide.done.includes(PISTOL_STEP);
    if (!hadPistol) {
      // Product two-step starter: `unlock` (free supply unlock) -> `buy` (one-time
      // free claim), driven by QA card states, capped by maxClaimTaps.
      let previousState = null;
      for (let attempt = 1; attempt <= o.maxClaimTaps; attempt++) {
        afterUi = await readUi();
        const selection = selectStarterCard({qaUi: afterUi,
          dom: selectionNeedsDom(afterUi) ? await readDomFallback() : null});
        if (!selection.ok) throw new Error(selection.reason);
        if (selection.candidate.state === previousState) throw new Error('biz-fail: market-state-not-advanced');
        previousState = selection.candidate.state;
        const selectReceipt = await tap({x: selection.candidate.x, y: selection.candidate.y, role: 'select'});
        if (selectReceipt?.delivered !== true || selectReceipt?.released !== true)
          throw new Error('input-invalid: market-card-tap-unverified');
        await record({stage: 'market-card-tap', offer: selection.candidate.offer, state: selection.candidate.state,
          source: selection.source, x: selection.candidate.x, y: selection.candidate.y});
        steps.push({step: steps.length + 1, role: 'select', ...selection.candidate, source: selection.source});
        await sleep(o.settleMs);

        const checkout = selectCheckoutTargetFromDom(await readDomFallback());
        if (!checkout.ok) throw new Error(checkout.reason);
        const receipt = await tap({x: checkout.candidate.x, y: checkout.candidate.y, role: 'claim'});
        if (receipt?.delivered !== true || receipt?.released !== true)
          throw new Error('input-invalid: market-claim-tap-unverified');
        claimTaps += 1;
        await record({stage: 'market-claim-tap', attempt, action: checkout.candidate.action,
          x: checkout.candidate.x, y: checkout.candidate.y, source: checkout.source});
        steps.push({step: steps.length + 1, role: 'claim', ...checkout.candidate, source: checkout.source});
        for (let poll = 0; poll <= o.maxPolls; poll++) {
          afterStatus = await readStatus();
          afterUi = await readUi();
          const done = Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [];
          if (done.includes(PISTOL_STEP)) { terminal = 'task-state-advanced'; break; }
          const next = selectStarterCard({qaUi: afterUi});
          if (next.ok && next.candidate.state !== previousState) break;
          if (poll === o.maxPolls) break;
          await sleep(o.pollMs);
        }
        if (terminal) break;
      }
      if (!terminal) throw new Error('biz-fail: starter-pistol-not-claimed');
    } else {
      terminal = 'already-owned-no-claim';
      await record({stage: 'market-claim-skipped-owned', pistolStep: PISTOL_STEP});
      await onState?.('market-claim-skipped-owned', {pistolStep: PISTOL_STEP});
    }

    if (closePanel) {
      // Product-level panel close (real BACK key), no DOM close selector needed.
      const receipt = await closePanel();
      if (receipt?.sent !== true) throw new Error('input-invalid: market-panel-close-unverified');
      await record({stage: 'market-close-back', source: 'product-back'});
      steps.push({step: steps.length + 1, role: 'close', source: 'product-back'});
    } else {
      const closeUi = afterUi ?? await readUi();
      const close = selectPanelCloseTarget(closeUi,
        rectPoint(closeUi?.panelClose) ? null : await readDomFallback());
      if (!close.ok) throw new Error(close.reason);
      const closeReceipt = await tap({x: close.candidate.x, y: close.candidate.y, role: 'close'});
      if (closeReceipt?.delivered !== true || closeReceipt?.released !== true)
        throw new Error('input-invalid: market-panel-close-unverified');
      await record({stage: 'market-close-tap', x: close.candidate.x, y: close.candidate.y, source: close.source});
      steps.push({step: steps.length + 1, role: 'close', ...close.candidate, source: close.source});
    }
    for (let poll = 0; poll <= o.maxPolls; poll++) {
      afterUi = await readUi();
      afterStatus = await readStatus();
      if (afterUi?.panelsOpen === false && afterUi?.market?.open !== true) { panelClosed = true; break; }
      if (poll === o.maxPolls) break;
      await sleep(o.pollMs);
    }
    if (!panelClosed) throw new Error('biz-fail: market-panel-not-closed');

    const outcome = evaluateMarketOutcome({beforeStatus, afterStatus, afterUi, marketOpened, claimTaps, panelClosed, domFallbacks});
    await onState?.(outcome.ok ? 'market-advanced' : 'market-failed', {terminal, outcome});
    return {
      ok: outcome.ok, status: outcome.ok ? 'passed' : outcome.status,
      reason: outcome.ok ? null : outcome.reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [],
        added: outcome.evidence.pistolStepGained ? [PISTOL_STEP] : [], pistolOracle: outcome.evidence.pistolOracle},
      textInfo, evidence: outcome.evidence,
    };
  } catch (error) {
    const reason = reasonOf(error?.message);
    await record({stage: 'market-error', reason, error: sanitizeError(error)});
    await onState?.('market-failed', {reason});
    return {ok: false, status: reason.split(': ')[0], reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: [],
        pistolOracle: 'guide.done:unlock_pistol'},
      textInfo, evidence: null, domFallbacks};
  }
}

/** QA cards are primary; DOM is consulted only when they cannot supply a semantic rect. Pure. */
function selectionNeedsDom(qaUi) {
  const cards = Array.isArray(qaUi?.market?.cards) ? qaUi.market.cards : [];
  return !cards.some(item => item?.offer === STARTER_OFFER && rectPoint(item?.rect));
}
