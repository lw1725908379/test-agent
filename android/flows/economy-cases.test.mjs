/** Offline gate tests for the eight economy case configurations. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ECONOMY_CASE_REGISTRY, ECONOMY_SHOTS, economyCaseConfig, dictionaryList, barterIngredients,
  selectResearchNodes, selectBarterRecipe, parseShopPrice, selectShopEntry,
} from './economy-cases.mjs';

test('all eight cases are independently executable and gate-complete', () => {
  assert.equal(Object.keys(ECONOMY_CASE_REGISTRY).length, 8);
  for (const [caseId, cfg] of Object.entries(ECONOMY_CASE_REGISTRY)) {
    assert.equal(cfg.caseId, caseId);
    assert.ok(['city', 'motel'].includes(cfg.scene));
    assert.equal(cfg.shotNames.length, 3);
    assert.deepEqual(cfg.shotNames, [...ECONOMY_SHOTS]);
    assert.ok(Array.isArray(cfg.commands));
    assert.ok(cfg.commands.every(c => /^GM_COMMAND_KIND_[A-Z_]+$/.test(c)), `${caseId} GM-only setup`);
    assert.deepEqual(cfg.steps.map(s => s.id), ['S1', 'S2', 'S3', 'S4']);
    assert.equal(cfg.displaySteps.length, 3);
    assert.ok(cfg.displaySteps.every(s => (s.name.match(/[一-龥]/g) ?? []).length >= 2), `${caseId} Chinese steps`);
    for (const [, gate] of cfg.assertionGates) assert.equal(cfg.gateExpectations[gate], 'verified');
    for (const step of cfg.displaySteps) for (const gate of step.gates)
      assert.equal(cfg.gateExpectations[gate], 'verified', `${caseId} display gate ${gate}`);
    assert.ok(cfg.gateExpectations.cleanup === 'verified' && cfg.gateExpectations.restore === 'verified');
    const bound = economyCaseConfig(caseId, {assertions: [], frontendDisplay: {}});
    assert.equal(bound.doc.assertions.length, 0);
  }
});

test('selectResearchNodes picks an affordable eligible node and a heat-blocked node', () => {
  const nodes = [
    {id: 'n0', research: 100, years: 0, requires: [], enabled: true},
    {id: 'n1', research: 4000, years: 30, requires: ['n0'], enabled: true},
    {id: 'n2', research: 500, years: 300, requires: [], enabled: true},
  ];
  const out = selectResearchNodes(nodes, {unlocked: ['n0'], years: 40, dirtyTotal: 5000, place: 'motel'});
  assert.equal(out.eligible.id, 'n1');
  assert.equal(out.heatBlocked.id, 'n2');
  assert.equal(selectResearchNodes(nodes, {unlocked: ['n0'], years: 5, dirtyTotal: 0, place: 'roam'}).eligible, null);
  assert.equal(selectResearchNodes([]).eligible, null);
});

test('shop/barter selectors use semantic ids and numeric prices only', () => {
  assert.equal(parseShopPrice('$1,250'), 1250);
  assert.equal(parseShopPrice('$213'), 213);
  assert.equal(parseShopPrice(null), null);
  assert.equal(parseShopPrice('free'), null);
  assert.equal(selectShopEntry({cards: [{offer: 'pistol', price: '$213', state: 'available'},
    {offer: 'ammo', price: '$90', state: 'owned'}]}).offer, 'pistol');
  assert.equal(selectShopEntry({cards: [{offer: '', price: '$1'}]}), null);
  assert.equal(selectShopEntry(null), null);
  const recipes = [{id: 'with-materials', cash: 100, ingredients: [{id: 'usb', count: 2}]},
    {id: 'cash-only', cash: 500, ingredients: []}, {id: 'too-expensive', cash: 50000}];
  assert.equal(selectBarterRecipe(recipes, {cash: 1000}).id, 'with-materials');
  assert.equal(selectBarterRecipe([recipes[1]], {cash: 1000}).id, 'cash-only');
  assert.equal(selectBarterRecipe(recipes, {cash: 0}), null);
});

test('dictionaryList tolerates product dictionary wrappers and fails closed', () => {
  assert.deepEqual(dictionaryList([{id: 'a'}]), [{id: 'a'}]);
  assert.deepEqual(dictionaryList({nodes: [{id: 'n'}]}, ['nodes']), [{id: 'n'}]);
  assert.deepEqual(dictionaryList({BARTER_RECIPES: [{id: 'r'}]}, ['recipes', 'BARTER_RECIPES']), [{id: 'r'}]);
  assert.deepEqual(dictionaryList({rules: [{id: 'x'}]}, ['nodes']), [{id: 'x'}]);
  assert.deepEqual(dictionaryList(null), []);
  assert.deepEqual(dictionaryList({a: 1, b: 'text'}), []);
});

test('barterIngredients normalizes the real barter-rules.json ingredient shape', () => {
  const recipe = {id: 'drill', cash: 50000, ingredients: [
    {ids: ['cam_epic'], count: 1, filled: true, label: '满充高清运动相机'},
    {ids: ['usb'], count: 2, filled: true, label: '满充 USB'},
    {count: 3},
  ]};
  assert.deepEqual(barterIngredients(recipe), [
    {itemId: 'cam_epic', count: 1, filled: true},
    {itemId: 'usb', count: 2, filled: true},
  ]);
  assert.deepEqual(barterIngredients({id: 'legacy', ingredients: [{id: 'x'}]}), [{itemId: 'x', count: 1, filled: false}]);
  assert.deepEqual(barterIngredients(null), []);
});
