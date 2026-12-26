/**
 * Offline tests for the shared economy case driver. All device I/O is stubbed;
 * no adb, WebView, Admin API or credentials are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  economyIo, readEconomySnapshot, waitEconomyState, prepareEconomySetup, describeEconomyDisplay,
} from './economy-case.mjs';

const state = (cash = 100000) => ({ok: true, state: {cash, deposit: 500000, bankOpen: true,
  lennyDebt: 1000000, lennyCash: 0}});

const ioStub = (over = {}) => ({
  readProductState: async () => state(),
  readStatus: async () => ({ok: true, player: {identity: 'civilian'}, scene: {locId: 'roam'}}),
  readUi: async () => ({ok: true, panelsOpen: false, topPanel: null}),
  ...over,
});

test('economyIo exposes only the bounded runtime surface used by steps', () => {
  const calls = [];
  const runtime = new Proxy({}, {get: (_t, key) => (...args) => { calls.push([key, ...args]); return key; }});
  const io = economyIo(runtime);
  assert.equal(typeof io.readProductState, 'function');
  assert.equal(io.readUi(), 'readUi');
  assert.equal(io.economyGm('GM_COMMAND_KIND_CASH'), 'economyGm');
  assert.ok(calls.every(([key]) => typeof key === 'string'));
  assert.equal(typeof io.tapSceneInteract, 'function');
  assert.equal(io.unexposedRuntimeMethod, undefined);
});

test('readEconomySnapshot fails closed when the wallet oracle is unavailable', async () => {
  const ok = await readEconomySnapshot(ioStub());
  assert.equal(ok.ok, true);
  assert.equal(ok.oracle, 'verified');
  assert.equal(ok.state.cash, 100000);
  assert.equal(ok.identity, 'civilian');
  const stripped = await readEconomySnapshot(ioStub({readProductState: async () => ({ok: false, reason: 'product-state-unavailable'})}));
  assert.equal(stripped.oracle, 'oracle-invalid');
  assert.equal(stripped.state, null);
  const threw = await readEconomySnapshot(ioStub({readProductState: async () => { throw new Error('cdp'); }}));
  assert.equal(threw.oracle, 'oracle-invalid');
});

test('waitEconomyState polls with bounded attempts and never reports timeout as success', async () => {
  let cash = 100000;
  const io = ioStub({readProductState: async () => state(cash)});
  const polled = await waitEconomyState(io, snap => snap.state.cash === 105000,
    {timeoutMs: 1000, pollMs: 10, wait: async () => { cash += 5000; }});
  assert.equal(polled.ok, true);
  assert.equal(polled.attempts, 2);
  assert.equal(polled.snapshot.state.cash, 105000);
  const timeout = await waitEconomyState(ioStub(), () => false,
    {timeoutMs: 30, pollMs: 10, wait: async () => {}});
  assert.equal(timeout.reason, 'economy-state-timeout');
  const invalid = await waitEconomyState(ioStub({readProductState: async () => ({ok: false})}), () => true,
    {timeoutMs: 30, pollMs: 10, wait: async () => {}});
  assert.match(invalid.reason, /oracle-invalid/);
  const failFast = await waitEconomyState(ioStub(), () => ({failFast: true, reason: 'biz-fail'}),
    {timeoutMs: 30, pollMs: 10, wait: async () => {}});
  assert.equal(failFast.reason, 'biz-fail');
});

test('prepareEconomySetup validates commands, records receipts and requires readback', async () => {
  const applied = [];
  const io = ioStub({economyGm: async command => { applied.push(command); return {ok: true, status: 200}; }});
  const out = await prepareEconomySetup(io, ['GM_COMMAND_KIND_CASH', 'GM_COMMAND_KIND_DEPOSIT'],
    {timeoutMs: 30, pollMs: 10, wait: async () => {}});
  assert.equal(out.ok, true);
  assert.deepEqual(applied, ['GM_COMMAND_KIND_CASH', 'GM_COMMAND_KIND_DEPOSIT']);
  assert.equal(out.applied.length, 2);
  assert.equal(out.snapshot.ok, true);
  const bad = await prepareEconomySetup(io, ['tools.teleport'], {timeoutMs: 30, wait: async () => {}});
  assert.equal(bad.reason, 'gm-command-invalid');
  const rejected = await prepareEconomySetup(ioStub({economyGm: async () => ({ok: false, reason: 'permission_denied'})}),
    ['GM_COMMAND_KIND_TREE'], {timeoutMs: 30, wait: async () => {}});
  assert.equal(rejected.reason, 'gm-command-rejected:GM_COMMAND_KIND_TREE');
});

test('describeEconomyDisplay maps verified gates to PC-shaped business statuses', () => {
  const steps = [{name: '开户并支付费用', gates: ['entry', 'opening']}, {name: '取款 1:1', gates: ['parity']}];
  const passed = describeEconomyDisplay({status: 'passed', gates: {entry: 'verified', opening: 'verified', parity: 'verified'}}, steps);
  assert.deepEqual(passed.map(row => row.status), ['passed', 'passed']);
  const blocked = describeEconomyDisplay({status: 'oracle-invalid', reason: 'x', gates: {entry: 'verified'}}, steps);
  assert.deepEqual(blocked.map(row => row.status), ['blocked', 'blocked']);
  assert.match(blocked[0].message, /业务校验未完成/);
});
