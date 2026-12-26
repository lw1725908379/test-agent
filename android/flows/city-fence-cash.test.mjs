import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_STEP, doubleTapSlot, evaluateCashClaim, evaluateCashInterrupt, evaluateCashStepClaim, parseMoney, readCurrencyAmount,
} from './city-fence-cash.mjs';

test('parseMoney accepts compact product currency text and rejects empty values', () => {
  assert.equal(parseMoney('$15,000'), 15000);
  assert.equal(parseMoney('12.5k'), 12500);
  assert.equal(parseMoney(null), null);
  assert.equal(parseMoney('n/a'), null);
});

test('readCurrencyAmount only uses projected currency-bar kind/value', () => {
  const ok = readCurrencyAmount({ok: true, currencyBalances: [
    {kind: 'deposit', value: '$9,000'}, {kind: 'cash', value: '$1,250'},
  ]}, 'cash');
  assert.equal(ok.ok, true);
  assert.equal(ok.amount, 1250);
  assert.equal(readCurrencyAmount({ok: true, currencyBalances: []}, 'cash').reason, 'currency-cash-unparsed');
  assert.equal(readCurrencyAmount({ok: false}, 'cash').reason, 'currency-bar-unexposed');
});

test('evaluateCashClaim requires a wallet increase and idle action', () => {
  assert.equal(evaluateCashClaim({beforeCash: 100, afterCash: 15100, actionIdle: true, holdStillAvailable: true}).ok, true);
  assert.equal(evaluateCashClaim({beforeCash: 100, afterCash: 100, actionIdle: true}).reason, 'wallet-cash-did-not-increase');
  assert.equal(evaluateCashClaim({beforeCash: 100, afterCash: 200, actionIdle: false}).reason, 'cash-claim-action-not-idle');
  assert.equal(evaluateCashClaim({beforeCash: null, afterCash: 1, actionIdle: true}).status, 'oracle-invalid');
});

test('evaluateCashStepClaim requires a 15000 wallet step and matching pending drop', () => {
  assert.equal(evaluateCashStepClaim({
    beforeCash: 1000, afterCash: 1000 + CASH_STEP, pendingBefore: 45_000, pendingAfter: 30_000, actionIdle: true,
  }).ok, true);
  assert.equal(evaluateCashStepClaim({
    beforeCash: 1000, afterCash: 2000, pendingBefore: 45_000, pendingAfter: 44_000, actionIdle: true,
  }).reason, 'wallet-delta-not-cash-step');
  assert.equal(evaluateCashStepClaim({
    beforeCash: 1000, afterCash: 1000 + CASH_STEP, pendingBefore: 10_000, pendingAfter: 0, actionIdle: true,
  }).status, 'data-precondition');
});

test('evaluateCashInterrupt keeps claimed cash and remaining pending after a stopped cast', () => {
  assert.equal(evaluateCashInterrupt({
    walletBefore: 16_000, walletAfter: 16_000, pendingBefore: 30_000, pendingAfter: 30_000,
    actionIdle: true, interruptObserved: true,
  }).ok, true);
  assert.equal(evaluateCashInterrupt({
    walletBefore: 16_000, walletAfter: 31_000, pendingBefore: 30_000, pendingAfter: 15_000,
    actionIdle: true, interruptObserved: true,
  }).reason, 'interrupted-claim-changed-wallet');
  assert.equal(evaluateCashInterrupt({
    walletBefore: 16_000, walletAfter: 16_000, pendingBefore: 30_000, pendingAfter: 30_000,
    actionIdle: true, interruptObserved: false,
  }).reason, 'cash-cast-interrupt-not-observed');
});

test('doubleTapSlot prefers one-shell tapPhysicalDouble over two ADB round-trips', async () => {
  const calls = [];
  const runtime = {
    physicalPointFromRect: () => ({ok: true, x: 120, y: 340}),
    tapPhysical: async () => {
      calls.push('tap');
      return {delivered: true};
    },
    tapPhysicalDouble: async (x, y) => {
      calls.push(['double', x, y]);
      return {delivered: true, method: 'adb-input-double-tap'};
    },
  };
  const res = await doubleTapSlot(runtime, {viewport: {}}, {visible: true, rect: {x: 1, y: 2, w: 8, h: 8}});
  assert.equal(res.ok, true);
  assert.equal(res.method, 'adb-input-double-tap');
  assert.deepEqual(calls, [['double', 120, 340]]);
});
