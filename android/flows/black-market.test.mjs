/**
 * Offline tests for flows/black-market.mjs: QA-state-first projections, DOM
 * fallback only, terminal state oracle, first-claim and already-owned branches.
 * Pure mocks only; no device, network or display-text assertions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MARKET_MENU_ID, STARTER_OFFER, PISTOL_STEP, evaluateMarketMenu, findMarketOptionTargetFromQa,
  findMarketOptionTargetFromDom, evaluateMarketOpen, selectStarterCard, selectCheckoutTargetFromDom,
  selectPanelCloseTarget, evaluateMarketOutcome, runBlackMarketClaim,
} from './black-market.mjs';

const rect = (x, y) => ({x, y, w: 60, h: 30, cx: x + 30, cy: y + 15, devCx: x + 30, devCy: y + 15});
const ui = (over = {}) => ({
  ok: true, panelsOpen: false, topPanel: null,
  panelClose: rect(1800, 60),
  hudMenu: {id: MARKET_MENU_ID, title: '莱尼', selectedIndex: 0, options: [
    {index: 0, id: 'market', text: '黑市', blocked: null},
    {index: 1, id: 'tree', text: '黑市货源', blocked: null},
  ]},
  interactRects: [{index: 0, slot: null, text: '黑市', rect: rect(100, 100)},
    {index: 1, slot: null, text: '黑市货源', rect: rect(100, 150)}],
  market: {open: false, cards: []},
  dialogue: {open: false},
  ...over,
});
const status = done => ({ok: true, player: {inVehicle: false}, guide: {done}});
const shopUi = (over = {}) => ui({panelsOpen: true, topPanel: 'shop',
  market: {open: true, cards: [
    {offer: STARTER_OFFER, state: 'buy', price: '免费领取（限 1 次）', text: '', rect: rect(300, 300)},
  ]}, ...over});
const closedUi = () => ui({panelsOpen: false, topPanel: null, market: {open: false, cards: []}});
const marketDom = (over = {}) => ({
  interact: {controls: [{menuId: MARKET_MENU_ID, optionId: 'market', clickable: true, visible: true, rect: rect(100, 100)}]},
  market: {present: true, visible: true, shop: 'blackmarket', cards: [
    {offer: STARTER_OFFER, state: 'buy', visible: true, disabled: false, rect: rect(300, 300)}],
    primary: {present: true, visible: true, disabled: false, action: 'primary', rect: rect(1500, 800)},
    panelClose: {present: true, visible: true, rect: rect(1800, 60)}},
  ...over,
});

test('QA menu gate and rect pairing ignore display labels', () => {
  const menu = evaluateMarketMenu(ui());
  assert.equal(menu.ok, true);
  assert.equal(menu.optionId, 'market');
  assert.equal(menu.optionIndex, 0);
  assert.deepEqual(findMarketOptionTargetFromQa(ui(), 0), {x: 130, y: 115, optionId: 'market', source: 'qa'});
  assert.equal(findMarketOptionTargetFromQa(ui({interactRects: []}), 0), null);
  assert.equal(findMarketOptionTargetFromQa(ui(), 9), null);
  assert.equal(evaluateMarketMenu(ui({hudMenu: {id: 'inter:other', options: []}})).reason,
    'data-precondition: market-prompt-not-shown');
  assert.equal(evaluateMarketMenu({ok: false}).reason, 'oracle-invalid: qa-ui-unexposed');
  assert.deepEqual(findMarketOptionTargetFromDom(marketDom(), 'market'),
    {x: 130, y: 115, optionId: 'market', source: 'dom'});
});

test('QA market open, starter card, checkout fallback and close target', () => {
  assert.equal(evaluateMarketOpen({qaUi: shopUi()}).ok, true);
  assert.equal(evaluateMarketOpen({qaUi: shopUi()}).source, 'qa');
  assert.equal(evaluateMarketOpen({qaUi: ui()}).reason, 'data-precondition: market-panel-not-open');
  assert.equal(evaluateMarketOpen({qaUi: shopUi({market: {open: true, cards: []}})}).reason,
    'oracle-invalid: market-cards-unexposed');
  const card = selectStarterCard({qaUi: shopUi()});
  assert.equal(card.source, 'qa');
  assert.deepEqual(card.candidate, {x: 330, y: 315, offer: STARTER_OFFER, state: 'buy'});
  assert.equal(selectStarterCard({qaUi: ui(), dom: marketDom()}).source, 'dom');
  assert.equal(selectStarterCard({qaUi: ui()}).reason, 'oracle-invalid: starter-offer-unexposed');
  assert.equal(selectCheckoutTargetFromDom(marketDom()).candidate.x, 1530);
  assert.equal(selectCheckoutTargetFromDom(null).reason, 'oracle-invalid: market-checkout-unexposed');
  assert.equal(selectPanelCloseTarget(shopUi()).source, 'qa');
  assert.equal(selectPanelCloseTarget(ui({panelClose: null}), marketDom()).source, 'dom');
  assert.equal(selectPanelCloseTarget(shopUi({panelClose: null})).ok, false);
});

test('outcome requires guide.done unlock_pistol and clean side effects', () => {
  const ok = evaluateMarketOutcome({beforeStatus: status([]), afterStatus: status([PISTOL_STEP]),
    afterUi: closedUi(), marketOpened: true, claimTaps: 1, panelClosed: true});
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.pistolOracle, 'guide.done:unlock_pistol');
  assert.equal(ok.evidence.domFallbacks, 0);
  const owned = evaluateMarketOutcome({beforeStatus: status([PISTOL_STEP]), afterStatus: status([PISTOL_STEP]),
    afterUi: closedUi(), marketOpened: true, claimTaps: 0, panelClosed: true});
  assert.equal(owned.ok, true);
  assert.equal(evaluateMarketOutcome({beforeStatus: status([PISTOL_STEP]), afterStatus: status([PISTOL_STEP]),
    afterUi: closedUi(), marketOpened: true, claimTaps: 1, panelClosed: true}).reason,
  'biz-fail: starter-pistol-duplicate-claim');
  assert.equal(evaluateMarketOutcome({beforeStatus: status([]), afterStatus: status([]),
    afterUi: closedUi(), marketOpened: true, claimTaps: 1, panelClosed: true}).reason,
  'biz-fail: starter-pistol-not-claimed');
  assert.equal(evaluateMarketOutcome({beforeStatus: status(['prison_talk']), afterStatus: status([]),
    afterUi: closedUi(), marketOpened: true, claimTaps: 1, panelClosed: true}).reason,
  'oracle-invalid: task-state-regressed');
  assert.equal(evaluateMarketOutcome({beforeStatus: status([PISTOL_STEP]), afterStatus: status([PISTOL_STEP]),
    afterUi: shopUi(), marketOpened: true, claimTaps: 0, panelClosed: true}).reason,
  'biz-fail: market-panel-not-closed');
});

test('already-owned branch runs QA-only with zero DOM fallbacks and no claim tap', async () => {
  let view = ui();
  const taps = [], records = [];
  const result = await runBlackMarketClaim({
    readUi: async () => view,
    readStatus: async () => status([PISTOL_STEP]),
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'open') view = shopUi();
      else if (role === 'close') view = closedUi();
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxPolls: 2, maxClaimTaps: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'already-owned-no-claim');
  assert.equal(result.evidence.domFallbacks, 0);
  assert.deepEqual(taps, ['open', 'close']);
  assert.ok(records.some(event => event.stage === 'market-claim-skipped-owned'));
});

test('first-claim branch uses DOM only for checkout and observes guide.done', async () => {
  let view = ui(), done = [];
  const taps = [], records = [];
  const result = await runBlackMarketClaim({
    readUi: async () => view,
    readStatus: async () => status(done),
    readDom: async () => marketDom(),
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'open') view = shopUi();
      else if (role === 'claim') done = [PISTOL_STEP];
      else if (role === 'close') view = closedUi();
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxPolls: 2, maxClaimTaps: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.deepEqual(result.taskState.added, [PISTOL_STEP]);
  assert.deepEqual(taps, ['open', 'select', 'claim', 'close']);
  assert.ok(result.evidence.domFallbacks >= 1);
  assert.ok(records.filter(event => event.stage === 'market-dom-fallback').length >= 1);
  assert.equal(result.evidence.hadPistol, false);
});

test('two-step starter: QA unlock state then free buy, closed by product back', async () => {
  let view = shopUi({market: {open: true, cards: [
    {offer: STARTER_OFFER, state: 'unlock', price: null, text: '', rect: rect(300, 300)}]}});
  let done = [], primary = {present: true, visible: true, disabled: false, action: 'primary', rect: rect(1500, 800)};
  const taps = [], records = [];
  const result = await runBlackMarketClaim({
    readUi: async () => view,
    readStatus: async () => status(done),
    readDom: async () => marketDom({market: {...marketDom().market, primary}}),
    overlay: {act: async () => ({sent: true})},
    closePanel: async () => { view = closedUi(); return {sent: true}; },
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'claim') {
        const card = view.market.cards[0];
        if (card.state === 'unlock') view = shopUi({market: {open: true, cards: [
          {offer: STARTER_OFFER, state: 'buy', price: '免费领取（限 1 次）', text: '', rect: rect(300, 300)}]}});
        else done = [PISTOL_STEP];
      }
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxPolls: 2, maxClaimTaps: 4},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.deepEqual(result.steps.filter(s => s.role === 'select').map(s => s.state), ['unlock', 'buy']);
  assert.equal(result.evidence.claimTaps, 2);
  assert.ok(records.some(event => event.stage === 'market-close-back'));
});

test('product ctl.interact overlay is preferred over any DOM/rect path', async () => {
  let view = ui({interactRects: []});
  const taps = [], records = [], actions = [];
  const base = {
    readUi: async () => view,
    readStatus: async () => status([PISTOL_STEP]),
    overlay: {act: async ({action, args}) => {
      actions.push({action, args});
      if (action === 'ctl.interact') view = shopUi();
      return {sent: true};
    }},
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'close') view = closedUi();
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxPolls: 2},
  };
  const result = await runBlackMarketClaim(base);
  assert.equal(result.ok, true);
  assert.equal(result.steps[0].source, 'product-overlay');
  assert.deepEqual(actions, [{action: 'ctl.interact', args: {menu: MARKET_MENU_ID, option: 'market'}}]);
  assert.deepEqual(taps, ['close']);
  assert.equal(result.evidence.domFallbacks, 0);
  assert.ok(records.some(event => event.stage === 'market-open-interface'));
  const bad = await runBlackMarketClaim({...base, overlay: {act: async () => ({sent: false})}});
  assert.equal(bad.reason, 'input-invalid: market-open-interface-unverified');
});

test('resume from an already open market panel skips all open actions', async () => {
  let view = shopUi(), done = [];
  const taps = [], records = [];
  const result = await runBlackMarketClaim({
    readUi: async () => view,
    readStatus: async () => status(done),
    readDom: async () => marketDom(),
    closePanel: async () => { view = closedUi(); return {sent: true}; },
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'claim') done = [PISTOL_STEP];
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxPolls: 2, maxClaimTaps: 4, resumeFromOpenMarket: true},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.ok(records.some(event => event.stage === 'market-resumed-from-open-panel'));
  assert.equal(taps.includes('open'), false);
  assert.equal(result.steps[0].role, 'select');
});

test('fail closed on missing QA option rect, bad taps and invalid options', async () => {
  const base = {readUi: async () => ui({interactRects: []}), readStatus: async () => status([]),
    sleep: async () => {}, options: {maxPolls: 2}};
  const noRect = await runBlackMarketClaim({...base, tap: async () => ({delivered: true, released: true})});
  assert.equal(noRect.reason, 'input-invalid: market-option-rect-unexposed');
  const badTap = await runBlackMarketClaim({...base, readUi: async () => ui(),
    tap: async () => ({delivered: false, released: false})});
  assert.equal(badTap.reason, 'input-invalid: market-open-tap-unverified');
  await assert.rejects(runBlackMarketClaim({...base, tap: null}), /env-block: black-market-arguments-invalid/);
  await assert.rejects(runBlackMarketClaim({...base, tap: async () => ({delivered: true, released: true}),
    options: {maxPolls: 999}}), /env-block: black-market-options-invalid/);
});
