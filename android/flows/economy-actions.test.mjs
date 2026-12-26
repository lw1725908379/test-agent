/** Offline tests for the product-command whitelist and argument bounds. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {ECONOMY_ACTIONS, AMOUNT_ACTIONS, isEconomyAction, validateEconomyArgs} from './economy-actions.mjs';

test('whitelist contains only economy product commands, no GM/tools writes', () => {
  assert.equal(ECONOMY_ACTIONS.length, 9);
  assert.ok(ECONOMY_ACTIONS.every(action => action.startsWith('economy.')));
  assert.equal(isEconomyAction('economy.openBank'), true);
  assert.equal(isEconomyAction('tools.teleport'), false);
  assert.equal(isEconomyAction('GM_COMMAND_KIND_CASH'), false);
  assert.equal(isEconomyAction(null), false);
  assert.ok(AMOUNT_ACTIONS.every(action => ECONOMY_ACTIONS.includes(action)));
});

test('validateEconomyArgs bounds amounts, ids and shop purchases', () => {
  assert.equal(validateEconomyArgs('economy.openBank', {}).ok, true);
  assert.equal(validateEconomyArgs('economy.withdrawDeposit', {amount: 5000}).ok, true);
  assert.match(validateEconomyArgs('economy.withdrawDeposit', {amount: 0}).reason, /amount-invalid/);
  assert.match(validateEconomyArgs('economy.loadLaunderer', {amount: 5000001}).reason, /amount-invalid/);
  assert.equal(validateEconomyArgs('economy.loadLaunderer', {amount: 100000}).ok, true);
  assert.match(validateEconomyArgs('economy.research', {id: 'n1', amount: 2}).reason, /arg-unexpected/);
  assert.equal(validateEconomyArgs('economy.research', {id: 'lockpick'}).ok, true);
  assert.equal(validateEconomyArgs('economy.buy', {shop: 'blackmarket', entry: 'pistol', qty: 1}).ok, true);
  assert.match(validateEconomyArgs('economy.buy', {shop: 'blackmarket'}).reason, /entry-invalid/);
  assert.equal(validateEconomyArgs('tools.gm', {id: 'cash'}).ok, false);
  assert.equal(validateEconomyArgs('economy.stashCash', null).ok, false);
});
