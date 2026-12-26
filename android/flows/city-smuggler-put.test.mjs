import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateSmugglerCashClaim, evaluateSmugglerPut, isCarryingCargo} from './city-smuggler-put.mjs';

test('isCarryingCargo follows fire data-mode=drop only', () => {
  assert.equal(isCarryingCargo({ok: true, controls: [{id: 'fire', mode: 'drop'}]}), true);
  assert.equal(isCarryingCargo({ok: true, controls: [{id: 'fire', mode: 'mask'}]}), false);
  assert.equal(isCarryingCargo({ok: true, controls: []}), false);
});

test('evaluateSmugglerPut fail-closes when still carrying or put stays open', () => {
  const pass = evaluateSmugglerPut({carriedBefore: true, carriedAfter: false, putAfter: null, toastBefore: 1, toastAfter: 2});
  assert.equal(pass.ok, true);
  assert.equal(pass.toastGrew, true);
  assert.equal(evaluateSmugglerPut({carriedBefore: true, carriedAfter: true, putAfter: null}).reason, 'still-carrying-after-put');
  assert.equal(evaluateSmugglerPut({carriedBefore: true, carriedAfter: false, putAfter: {id: 'put', blocked: null}}).reason, 'put-option-still-unblocked');
  assert.equal(evaluateSmugglerPut({carriedBefore: false, carriedAfter: false, putAfter: null}).status, 'oracle-invalid');
});

test('evaluateSmugglerCashClaim requires idle settlement and a positive same-run wallet delta', () => {
  assert.deepEqual(evaluateSmugglerCashClaim({beforeCash: 25_000, afterCash: 40_000,
    actionIdle: true, holdAvailable: true}), {
    ok: true, status: 'verified', reason: null, delta: 15_000, holdAvailable: true,
  });
  assert.equal(evaluateSmugglerCashClaim({beforeCash: 1, afterCash: 1, actionIdle: true}).reason,
    'wallet-cash-did-not-increase');
  assert.equal(evaluateSmugglerCashClaim({beforeCash: 1, afterCash: 2, actionIdle: false}).reason,
    'cash-claim-action-not-idle');
  assert.equal(evaluateSmugglerCashClaim({beforeCash: null, afterCash: 2, actionIdle: true}).status,
    'oracle-invalid');
});
