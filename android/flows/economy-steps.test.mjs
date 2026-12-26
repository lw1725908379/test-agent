/** Offline tests for the injected economy step helpers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requireOracle, readMenu, submitAct, assertVerdict, restoreIdentity,
} from './economy-steps.mjs';

const io = (over = {}) => ({
  readProductState: async () => ({ok: true, state: {cash: 100000, deposit: 500000, lennyCash: 0, lennyDebt: 1000000}}),
  readStatus: async () => ({ok: true, player: {identity: 'civilian'}, scene: {locId: 'roam'}}),
  readUi: async () => ({ok: true, hudMenu: {id: 'inter:lenny', options: [{id: 'debt', blocked: null}]}}),
  overlayAct: async () => ({sent: true}),
  recordEvent: async () => {},
  setGate: () => {},
  ...over,
});

test('requireOracle fails closed on a stripped or invalid product state', async () => {
  const snap = await requireOracle(io());
  assert.equal(snap.oracle, 'verified');
  await assert.rejects(requireOracle(io({readProductState: async () => ({ok: false, reason: 'product-state-unavailable'})})),
    /oracle-invalid: oracle-invalid/);
  await assert.rejects(requireOracle(io({readStatus: async () => ({ok: false})})), /oracle-invalid/);
});

test('readMenu uses semantic ids, never translated text', async () => {
  const out = await readMenu(io(), {menuId: 'inter:lenny', optionId: 'debt'});
  assert.equal(out.option.id, 'debt');
  await assert.rejects(readMenu(io(), {menuId: 'inter:bank'}), /oracle-invalid: menu-inter:bank-unexposed/);
});

test('submitAct enforces the product-command whitelist and bridge receipt', async () => {
  const calls = [];
  const out = await submitAct(io({overlayAct: async (a, b) => { calls.push([a, b]); return {sent: true}; }}),
    'economy.withdrawDeposit', {amount: 5000});
  assert.equal(out.sent, true);
  assert.deepEqual(calls, [['economy.withdrawDeposit', {amount: 5000}]]);
  await assert.rejects(submitAct(io(), 'tools.gm', {id: 'cash'}), /env-block: economy-action-not-allowed/);
  await assert.rejects(submitAct(io({overlayAct: async () => ({sent: false, reason: 'overlay-bridge-unavailable'})}),
    'economy.openBank'), /env-block: overlay-overlay-bridge-unavailable/);
});

test('assertVerdict records evidence and fails closed on biz-fail/oracle-invalid', () => {
  const gates = {};
  const result = {};
  const ctx = {io: io({setGate: (k, v) => { gates[k] = v; }}), result, gate: 'parity', key: 'parityVerdict', label: '取款守恒'};
  assertVerdict({ok: true, status: 'verified', reasons: []}, ctx);
  assert.equal(gates.parity, 'verified');
  assert.equal(result.parityVerdict.status, 'verified');
  assert.throws(() => assertVerdict({ok: false, status: 'biz-fail', reasons: ['cash-delta-0']}, ctx),
    /biz-fail: 取款守恒-cash-delta-0/);
  assert.throws(() => assertVerdict({ok: false, status: 'oracle-invalid', reasons: []}, ctx), /oracle-invalid/);
});

test('restoreIdentity requires both the restore receipt and QA readback', async () => {
  const runtime = {baseline: {identity: 'civilian'}};
  const result = {};
  const ok = await restoreIdentity({io: io({restoreIdentityBaseline: async () => ({ok: true})}), result, runtime});
  assert.equal(ok.ok, true);
  await assert.rejects(restoreIdentity({io: io({restoreIdentityBaseline: async () => ({ok: false})}), result, runtime}),
    /identity-restore-unverified/);
  await assert.rejects(restoreIdentity({io: io({readStatus: async () => ({ok: true, player: {identity: 'police'}}),
    restoreIdentityBaseline: async () => ({ok: true})}), result, runtime}), /identity-restore-unverified/);
});
