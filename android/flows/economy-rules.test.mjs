/**
 * Offline, product-source-aligned tests for economy verdicts.
 * Fixtures mirror `game/src/core/state.ts:132-160` PlayerState / LennyAccount
 * and the dictionary constants cited in economy-rules.mjs; no device is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ECONOMY_RULES, lennyCleanOf, diffEconomy, evaluateNoChange, evaluateBankOpening,
  evaluateWithdrawParity, evaluateTellerFactionBlock, evaluateWashLoad, evaluateWashSlice,
  evaluateStashLimit, evaluateStashParity, evaluateRepayment, evaluateResearchEligibility,
  evaluateBarterEligibility, evaluateShopPurchase, ingredientId,
} from './economy-rules.mjs';

const wallet = (over = {}) => ({
  cash: 100000, deposit: 500000, bankOpen: true, identity: 'civilian',
  lennyDebt: 1000000, lennyPaid: false, lennyCash: 0,
  launder: {remaining: 0, total: 0, credited: 0, progress: 0, startedAtMs: null,
    processed: 0, damaged: 0, deviceId: null},
  tree: [], freeResearch: false, years: 20, sentenceYears: null,
  sceneLocId: 'roam', sceneKind: 'city', ...over,
});

test('rule constants match the product dictionaries', () => {
  assert.equal(ECONOMY_RULES.bankOpenFee, 5000);          // levelBlueprints.ts:489-497
  assert.equal(ECONOMY_RULES.washSliceDirty, 10000);      // realm-economy-rules.json:27-32
  assert.equal(ECONOMY_RULES.washCleanRatio, 0.5);
  assert.equal(ECONOMY_RULES.washBatchCap, 100000);
  assert.equal(ECONOMY_RULES.stashCells * ECONOMY_RULES.stashCellCash, ECONOMY_RULES.stashCap);
  assert.equal(ECONOMY_RULES.stashCap, 150000);           // bank.ts:50-57
  assert.equal(ECONOMY_RULES.lennyDebt, 1000000);         // config.ts:51-52
  assert.deepEqual([...ECONOMY_RULES.bankTellerAllowedFactions], ['civilian']);
  assert.equal(lennyCleanOf(10000), 5000);
  assert.equal(lennyCleanOf(9999), 4999);
  assert.equal(lennyCleanOf(null), null);
});

test('RN-055 bank opening charges the fee once and never credits deposit', () => {
  const before = wallet({cash: 20000, deposit: 0, bankOpen: false});
  const after = wallet({cash: 15000, deposit: 0, bankOpen: true});
  assert.equal(evaluateBankOpening(before, after).status, 'verified');
  assert.match(evaluateBankOpening(before, wallet({cash: 14000, bankOpen: true})).reasons[0], /opening-fee-mismatch/);
  assert.ok(evaluateBankOpening(after, after).reasons.includes('already-open-before'));
  assert.ok(evaluateBankOpening(before, wallet({cash: 15000, deposit: 10, bankOpen: true})).reasons.includes('deposit-changed-on-opening'));
  assert.equal(evaluateBankOpening(null, after).status, 'oracle-invalid');
});

test('RN-056 withdraw parity is 1:1 with no fee or side effects', () => {
  const before = wallet();
  const after = wallet({cash: 120000, deposit: 480000});
  assert.equal(evaluateWithdrawParity(before, after, 20000).status, 'verified');
  assert.equal(evaluateWithdrawParity(before, after, 19999).status, 'biz-fail');
  assert.ok(evaluateWithdrawParity(before, wallet({cash: 120000, deposit: 480000, lennyCash: 1}), 20000)
    .reasons.includes('unrelated-wallet-field-changed'));
  assert.equal(evaluateWithdrawParity(wallet({bankOpen: false}), wallet({bankOpen: false, cash: 120000, deposit: 480000}), 20000).status, 'biz-fail');
  assert.equal(evaluateWithdrawParity(before, {}, 20000).status, 'oracle-invalid');
});

test('RN-057 counter refusal is a state invariant, not a text assertion', () => {
  const before = wallet({identity: 'police'});
  assert.equal(evaluateTellerFactionBlock(before, wallet({identity: 'police'}), 'police',
    '只有普通游客可以在银行柜台办理业务').status, 'verified');
  assert.equal(evaluateTellerFactionBlock(before, wallet({identity: 'criminal'}), 'criminal',
    'translated refusal wording').status, 'verified');
  assert.ok(evaluateTellerFactionBlock(before, before, 'civilian', 'x').reasons.includes('identity-allowed'));
  assert.ok(evaluateTellerFactionBlock(before, before, 'police', '').reasons.includes('blocked-option-unexposed'));
  assert.ok(evaluateTellerFactionBlock(before, wallet({identity: 'police', cash: 90000}), 'police', 'x').reasons.includes('cash-changed'));
  assert.equal(evaluateTellerFactionBlock(before, null, 'police', 'x').status, 'oracle-invalid');
});

test('RN-054 wash load enforces the 100000 batch cap and defers the credit', () => {
  const before = wallet({cash: 120000});
  const load = amount => wallet({cash: 120000 - amount, launder: {remaining: amount}});
  const r = evaluateWashLoad(before, load(20000), 20000);
  assert.equal(r.status, 'verified');
  assert.equal(r.expectedCleanRemaining, 10000);
  assert.equal(evaluateWashLoad(before, load(100000), 100000).status, 'verified');
  assert.ok(evaluateWashLoad(before, load(100001), 100001).reasons.includes('load-out-of-range-100001'));
  assert.ok(evaluateWashLoad(before, wallet({cash: 100000, deposit: 505000, launder: {remaining: 20000}}), 20000)
    .reasons.includes('deposit-changed-before-settlement'));
  assert.equal(evaluateWashLoad(before, {}, 20000).status, 'oracle-invalid');
});

test('RN-054 each 10000 dirty slice credits exactly 5000 deposit', () => {
  const before = wallet({launder: {remaining: 20000, credited: 0}});
  const after = wallet({deposit: 505000, launder: {remaining: 10000, credited: 5000}});
  const r = evaluateWashSlice(before, after);
  assert.equal(r.status, 'verified');
  assert.equal(r.clean, 5000);
  assert.equal(evaluateWashSlice(before, wallet({deposit: 510000, launder: {remaining: 10000}})).status, 'biz-fail');
  assert.equal(evaluateWashSlice(before, after, {dirty: 5000}).status, 'biz-fail');
  assert.equal(evaluateWashSlice(before, {}, {}).status, 'oracle-invalid');
});

test('RN-053 stash cap boundary and 1:1 stash/withdraw', () => {
  assert.equal(evaluateStashLimit(125000, 25000).allowed, true);
  assert.equal(evaluateStashLimit(125000, 25001).allowed, false);
  assert.equal(evaluateStashLimit(150000, 1).reasons[0], 'stash-cap-150000-exceeded');
  assert.equal(evaluateStashLimit(null, 1).status, 'oracle-invalid');
  const before = wallet({cash: 100000, lennyCash: 0});
  assert.equal(evaluateStashParity(before, wallet({cash: 75000, lennyCash: 25000}), 25000).status, 'verified');
  assert.equal(evaluateStashParity(wallet({cash: 75000, lennyCash: 25000}), before, 25000,
    {direction: 'withdraw'}).status, 'verified');
  assert.ok(evaluateStashParity(before, wallet({cash: 74000, lennyCash: 25000}), 25000).reasons.includes('cash-delta--26000'));
});

test('RN-051 repayment debits deposit and debt, never hot cash', () => {
  const before = wallet();
  assert.equal(evaluateRepayment(before, wallet({deposit: 499000, lennyDebt: 999000}), 1000).status, 'verified');
  const rich = wallet({deposit: 1000000});
  const cleared = evaluateRepayment(rich, wallet({deposit: 0, lennyDebt: 0, lennyPaid: true}), 1000000);
  assert.equal(cleared.status, 'verified');
  assert.equal(cleared.cleared, true);
  assert.ok(evaluateRepayment(rich, wallet({deposit: 0, lennyDebt: 0}), 1000000).reasons.includes('paid-flag-missing'));
  assert.ok(evaluateRepayment(before, wallet({cash: 99000, deposit: 499000, lennyDebt: 999000}), 1000)
    .reasons.includes('hot-cash-used'));
  assert.ok(evaluateRepayment(before, wallet({deposit: 0, lennyDebt: 999000}), 1000001).reasons.includes('amount-above-debt'));
  assert.ok(evaluateRepayment(before, before, 600000).reasons.includes('deposit-insufficient'));
});

test('RN-058 research gate order follows canResearch/treeNodeState', () => {
  const node = {id: 'n1', research: 4000, years: 30, requires: ['n0'], enabled: true};
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 5000, place: 'motel', unlocked: ['n0']}).status, 'verified');
  assert.equal(evaluateResearchEligibility({node, years: 20, dirtyTotal: 5000, place: 'motel'}).reason, 'heat-insufficient');
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 5000, place: 'motel'}).reason, 'prerequisite-missing');
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 100, place: 'motel', unlocked: ['n0']}).reason, 'dirty-cash-insufficient');
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 100, place: 'roam', unlocked: ['n0']}).reason, 'place-not-allowed');
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 0, place: 'motel',
    unlocked: ['n0'], freeResearch: true}).status, 'verified');
  assert.equal(evaluateResearchEligibility({node, years: 40, dirtyTotal: 5000, place: 'motel', unlocked: ['n1']}).reason,
    'already-researched');
  assert.equal(evaluateResearchEligibility({years: null, dirtyTotal: 5000, place: 'motel'}).status, 'oracle-invalid');
});

test('RN-052 barter gate order and shop purchase conservation', () => {
  const recipe = {id: 'drill', cash: 50000, ingredients: [{id: 'usb', count: 2}, {id: 'cam_epic', count: 1}]};
  const enough = {usb: 2, cam_epic: 1};
  assert.equal(evaluateBarterEligibility({recipe, cash: 60000, materials: enough, bagRoom: 2}).status, 'verified');
  assert.equal(evaluateBarterEligibility({recipe, cash: 60000, materials: {usb: 1}, bagRoom: 2}).reason, 'material-missing');
  assert.equal(evaluateBarterEligibility({recipe, cash: 10000, materials: enough, bagRoom: 2}).reason, 'hot-cash-insufficient');
  assert.equal(evaluateBarterEligibility({recipe, cash: 60000, materials: enough, bagRoom: 0}).reason, 'bag-full');
  assert.equal(evaluateBarterEligibility({recipe, cash: null, materials: enough, bagRoom: 2}).status, 'oracle-invalid');
  const before = wallet({cash: 100000});
  assert.equal(evaluateShopPurchase(before, wallet({cash: 99500}), 500).status, 'verified');
  assert.ok(evaluateShopPurchase(before, wallet({cash: 99500, lennyCash: 500}), 500).reasons.includes('other-funds-used'));
  assert.equal(diffEconomy(before, wallet({cash: 99500})).cash, -500);
  assert.equal(evaluateNoChange(before, before).status, 'verified');
  assert.ok(evaluateNoChange(before, wallet({cash: 99000})).reasons.includes('cash-changed'));
});

test('barter eligibility accepts the product dictionary ids[] ingredient shape', () => {
  const recipe = {id: 'drill', cash: 50000, ingredients: [
    {ids: ['cam_epic'], count: 1, filled: true}, {ids: ['usb'], count: 2, filled: true}]};
  assert.equal(ingredientId(recipe.ingredients[0]), 'cam_epic');
  assert.equal(evaluateBarterEligibility({recipe, cash: 60000, materials: {cam_epic: 1, usb: 2}, bagRoom: 2}).status, 'verified');
  assert.equal(evaluateBarterEligibility({recipe, cash: 60000, materials: {cam_epic: 1, usb: 1}, bagRoom: 2}).reason, 'material-missing');
  assert.equal(evaluateBarterEligibility({recipe, cash: 10000, materials: {cam_epic: 1, usb: 2}, bagRoom: 2}).reason, 'hot-cash-insufficient');
});
