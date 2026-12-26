/**
 * Offline tests for the controlled product-state projection. No device,
 * WebView, network or credentials are touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCT_STATE_FIELDS, PRODUCT_STATE_READ_EXPRESSION, projectProductState, projectQaWallet,
} from './product-state.mjs';

const sample = (over = {}) => ({
  ok: true, origin: 'https://rn-ui.local', url: 'https://rn-ui.local/index.html',
  state: {
    cash: 120000, deposit: 500000, bankOpen: true, identity: 'civilian',
    lennyDebt: 1000000, lennyPaid: false, lennyCash: 0, lennyInvCount: 0,
    launder: {remaining: 0, total: 0, credited: 0, progress: 0, startedAtMs: null,
      processed: 0, damaged: 0, deviceId: null},
    tree: ['lockpick'], freeResearch: false, years: 20, sentenceYears: null,
    sceneLocId: 'roam', sceneKind: 'city', ...over,
  },
});

test('projectProductState keeps only whitelisted, finite, bounded fields', () => {
  const out = projectProductState(sample({
    cash: 42.5, sentenceYears: Infinity, tree: Array.from({length: 260}, (_, i) => `n${i}`),
    freeResearch: 'yes', years: NaN, unexpected: 'must-not-leak',
  }));
  assert.equal(out.ok, true);
  assert.equal(out.state.cash, 42.5);
  assert.equal(out.state.sentenceYears, null);
  assert.equal(projectProductState(sample({lennyCash: Infinity})).reason, 'product-state-unexposed-lennyCash');
  assert.equal(out.state.tree.length, 200);
  assert.equal(out.state.freeResearch, false);
  assert.equal(out.state.years, null);
  assert.equal(out.state.unexpected, undefined);
  assert.deepEqual(Object.keys(out.state).sort(), [...PRODUCT_STATE_FIELDS].sort());
});

test('projectProductState fails closed on unavailable debug global or missing wallet fields', () => {
  assert.deepEqual(projectProductState(null), {ok: false, reason: 'product-state-invalid'});
  assert.deepEqual(projectProductState({ok: false, reason: 'product-state-unavailable'}),
    {ok: false, reason: 'product-state-unavailable'});
  const missing = projectProductState(sample({deposit: '500'}));
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'product-state-unexposed-deposit');
  assert.equal(missing.state.deposit, null);
});

test('projectProductState projects p.detention like PC readState (points/decayIn/releaseIn)', () => {
  const held = projectProductState(sample({detention: {points: 20, decayIn: 4, releaseIn: 88}}));
  assert.equal(held.ok, true);
  assert.deepEqual(held.state.detention, {points: 20, decayIn: 4, releaseIn: 88});
  const missing = projectProductState(sample());
  assert.deepEqual(missing.state.detention, {points: 0, decayIn: 0, releaseIn: 0});
});

test('fixed expression is read-only, whitelisted, bounded and free of DOM/text selectors', () => {
  assert.match(PRODUCT_STATE_READ_EXPRESSION, /window\.__game/);
  assert.match(PRODUCT_STATE_READ_EXPRESSION, /bounded\(p\.tree, 200\)/);
  assert.match(PRODUCT_STATE_READ_EXPRESSION, /p\.detention/);
  for (const forbidden of ['querySelector', 'data-rn', 'className', 'textContent', 'g.act(', 'localStorage', '__rnOverlayIngest']) {
    assert.equal(PRODUCT_STATE_READ_EXPRESSION.includes(forbidden), false, `must not contain ${forbidden}`);
  }
});


test('projectQaWallet consumes /__qa/status.player.wallet and fails closed before product patch', () => {
  const status = (wallet) => ({ok: true, scene: {locId: 'roam'},
    player: {identity: 'civilian', wallet}});
  assert.equal(projectQaWallet(status(undefined)).reason, 'wallet-projection-unavailable');
  assert.equal(projectQaWallet(null).reason, 'qa-status-unavailable');
  assert.equal(projectQaWallet(status({cash: 100, deposit: 0, bankOpen: false,
    lennyDebt: 1000000, lennyCash: 0, treeCount: 3})).state.treeCount, 3);
  assert.match(projectQaWallet(status({cash: 100})).reason, /wallet-field-unexposed/);
  assert.equal(projectQaWallet(status({cash: Infinity, deposit: 0, bankOpen: false,
    lennyDebt: 1000000, lennyCash: 0})).ok, false);
});
