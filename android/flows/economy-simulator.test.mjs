/**
 * Offline simulation suite for RN-051..RN-058.
 *
 * Replaces most device trial-and-error with:
 *  - full S2+S3 scenario replay against a Fake product state machine,
 *  - fault injection (stripped oracle, rejected GM, dead bridge, identity drift),
 *  - virtual clock for 167s laundering slices,
 *  - seeded model-based / property checks and deterministic replay,
 *  - product-shaped dictionary fixtures (record-replay style inputs).
 * No device, adb, WebView, network or credentials are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EconomySimulator, createSimulatedIo, replayScenario, seeded, referenceModel, checkInvariants,
} from './economy-simulator.mjs';
import {ECONOMY_CASE_REGISTRY} from './economy-cases.mjs';
import {evaluateNoChange} from './economy-rules.mjs';

const CASE_IDS = Object.keys(ECONOMY_CASE_REGISTRY);
/** Product-shaped fixture, mirroring barter-rules.json / tech-tree.json wrappers. */
const DICTIONARIES = Object.freeze({
  'tech-tree.json': {nodes: [
    {id: 'node_cheap', research: 100, years: 0, requires: [], enabled: true},
    {id: 'node_hot', research: 100, years: 300, requires: [], enabled: true},
  ]},
  'barter-rules.json': {recipes: [
    {id: 'recipe_usb', cash: 5000, ingredients: [{ids: ['usb'], count: 2, filled: true}]},
    {id: 'recipe_cash', cash: 5000, ingredients: []},
  ]},
});
const simOptions = () => ({
  dictionaries: DICTIONARIES,
  recipes: DICTIONARIES['barter-rules.json'].recipes,
  nodes: DICTIONARIES['tech-tree.json'].nodes,
});
const simulator = (over = {}) => new EconomySimulator({...simOptions(), ...over});

test('all eight economy scenarios replay their setup + business step offline', async () => {
  for (const caseId of CASE_IDS) {
    const sim = simulator();
    const out = await replayScenario(caseId, {sim, dictionaries: DICTIONARIES});
    assert.equal(out.ok, true, `${caseId}: ${out.reason}`);
    assert.equal(out.gates.setup, 'verified');
    const [a2, gate] = ECONOMY_CASE_REGISTRY[caseId].assertionGates.find(([id]) => id === 'A2');
    assert.equal(a2, 'A2');
    assert.equal(out.gates[gate], 'verified', `${caseId} main gate ${gate}`);
    assert.ok(out.shots.includes('02-economy-result.png'));
    assert.ok(out.events.some(event => ['command', 'touch-interact', 'identity', 'wash-slice'].includes(event.event)),
      `${caseId} has observable business actions`);
    assert.equal(checkInvariants(null, out.state).ok, true, `${caseId} wallet invariants`);
  }
});

test('stripped product-state oracle fails closed instead of green-passing', async () => {
  const sim = simulator({faults: {productStateUnavailable: true}});
  const out = await replayScenario('RN-055', {sim, dictionaries: DICTIONARIES});
  assert.equal(out.ok, false);
  assert.match(out.reason, /oracle-invalid/);
  assert.equal(out.gates.setup, undefined);
  assert.equal(out.gates.opening, undefined);
});

test('GM rejection, dead bridge and identity drift produce attributable failures', async () => {
  const cases = [
    [{faults: {gmReject: 'GM_COMMAND_KIND_CASH'}}, 'RN-055', /gm-command-rejected/],
    [{faults: {overlayNotSent: true}}, 'RN-055', /env-block: overlay-overlay-bridge-unavailable/],
    [{faults: {identityDrift: true}}, 'RN-057', /data-precondition|biz-fail|oracle-invalid/],
  ];
  for (const [over, caseId, expected] of cases) {
    const sim = simulator(over);
    const out = await replayScenario(caseId, {sim, dictionaries: DICTIONARIES});
    assert.equal(out.ok, false, caseId);
    assert.match(out.reason, expected, `${caseId}: ${out.reason}`);
  }
});

test('virtual clock settles one 10000 dirty slice into 5000 deposit', () => {
  const sim = simulator({state: {cash: 20000, deposit: 500000, bankOpen: true}});
  assert.equal(sim.apply('economy.loadLaunderer', {amount: 20000}).ok, true);
  const before = sim.snapshot().state;
  assert.equal(sim.tick(200).slices, 1);
  const after = sim.snapshot().state;
  assert.equal(after.deposit - before.deposit, 5000);
  assert.equal(before.launder.remaining - after.launder.remaining, 10000);
  assert.ok(sim.log().some(event => event.event === 'wash-slice' && event.clean === 5000));
  assert.equal(checkInvariants(before, after).ok, true);
});

test('product refusals never mutate the wallet (state invariant)', () => {
  const sim = simulator({state: {cash: 1000, deposit: 0, bankOpen: false}});
  const before = sim.snapshot().state;
  for (const [action, args] of [
    ['economy.withdrawDeposit', {amount: 100}],
    ['economy.openBank', {}],
    ['economy.loadLaunderer', {amount: 20000}],
    ['economy.repayLenny', {amount: 100}],
  ]) assert.equal(sim.apply(action, args).ok, false, action);
  assert.equal(evaluateNoChange(before, sim.snapshot().state).status, 'verified');
});

test('seeded model-based sequences agree with the reference model and invariants', () => {
  const ops = [
    ['gm', 'GM_COMMAND_KIND_CASH', {}],
    ['gm', 'GM_COMMAND_KIND_DEPOSIT', {}],
    ['act', 'economy.openBank', {}],
    ['act', 'economy.withdrawDeposit', {amount: 10000}],
    ['act', 'economy.stashCash', {amount: 25000}],
    ['act', 'economy.withdrawCash', {amount: 25000}],
    ['act', 'economy.repayLenny', {amount: 1000}],
  ];
  for (const seed of [1, 7, 42, 1234]) {
    const sim = simulator({state: {cash: 0, deposit: 0, bankOpen: false}, seed});
    const rand = seeded(seed);
    let model = referenceModel(sim.snapshot().state);
    for (let i = 0; i < 60; i += 1) {
      const [kind, name, args] = ops[Math.floor(rand() * ops.length)];
      if (kind === 'gm') sim.gm(name, args); else sim.apply(name, args);
      const state = sim.snapshot().state;
      assert.equal(checkInvariants(model, state).ok, true, `seed ${seed} step ${i}`);
      // Reference model tracks observably equivalent fields, never internals.
      model = referenceModel(state);
      assert.equal(model.cash, state.cash);
      assert.equal(model.deposit, state.deposit);
    }
  }
});

test('same seed replays deterministically (record-replay property)', async () => {
  const run = async seed => {
    const sim = simulator({seed});
    const out = await replayScenario('RN-054', {sim, dictionaries: DICTIONARIES});
    return {ok: out.ok, gates: out.gates, events: sim.log().filter(e => e.event === 'command' || e.event === 'wash-slice')};
  };
  assert.deepEqual(await run(9), await run(9));
});

test('simulated IO exposes only the injected runtime surface', () => {
  const sim = simulator();
  const ctx = createSimulatedIo(sim, {caseId: 'RN-055', dictionaries: DICTIONARIES});
  assert.equal(typeof ctx.io.readProductState, 'function');
  assert.equal(typeof ctx.config.movement.gotoInteract, 'function');
  assert.equal(ctx.config.dictionaries['tech-tree.json'].nodes.length, 2);
  assert.equal(ctx.runtime.baseline.identity, 'civilian');
  assert.equal(ctx.result.economy.oracle, 'pending');
});
