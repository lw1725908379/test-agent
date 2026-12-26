import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  countVisibleItemLabel, parseVisibleStackCount, readProductItems, resolveUniqueVisibleItem,
  selectBagFiller, selectProductCargo, selectProductValuable,
} from './product-items.mjs';

test('readProductItems bounds dictionary metadata and preserves key mapping/sell value', async () => {
  const result = await readProductItems({items: [
    {id: 'crown', name: '帝国金冠', cat: 'valuable', sell: 680000, key: {opens: 'RoomKey1'}, token: 'drop'},
    {id: '', name: 'invalid'},
  ]});
  assert.equal(result.ok, true);
  assert.deepEqual(result.items, [{id: 'crown', name: '帝国金冠', cat: 'valuable', sell: 680000,
    price: null, retired: false, key: {opens: 'RoomKey1'}}]);
  assert.equal(JSON.stringify(result).includes('token'), false);
});

test('selectProductCargo prefers the live electronics crate from the cargo table', async () => {
  const catalog = await readProductItems({items: [], cargo: [
    {id: 'suitcase_1', name: '手提箱', price: 8000},
    {id: 'crate_electronics', name: '电子货箱', price: 25000},
  ]});
  assert.equal(selectProductCargo(catalog.cargo).id, 'crate_electronics');
  assert.equal(selectProductCargo([{id: 'suitcase_1', price: 8000}]).id, 'suitcase_1');
  assert.equal(selectProductCargo([]), null);
});

test('selectProductValuable avoids visible inventory names and rejects retired or low-value items', async () => {
  const catalog = (await readProductItems({items: [
    {id: 'crown', name: '帝国金冠', cat: 'valuable', sell: 680000},
    {id: 'painting', name: '名画', cat: 'valuable', sell: 420000},
    {id: 'old', name: '旧物', cat: 'valuable', sell: 900000, retired: true},
    {id: 'coin', name: '硬币', cat: 'valuable', sell: 10},
  ]})).items;
  assert.equal(selectProductValuable(catalog, {existingNames: ['帝国金冠']}).id, 'painting');
  assert.equal(selectProductValuable(catalog, {existingNames: ['帝国金冠', '名画'] }), null);
});

test('selectBagFiller prefers the PC watch filler when the dictionary still has it', () => {
  assert.equal(selectBagFiller([{id: 'watch', name: '手表', cat: 'valuable', retired: false}]).id, 'watch');
  assert.equal(selectBagFiller([{id: 'crown', name: '帝国金冠', cat: 'valuable', retired: false}]).id, 'crown');
  assert.equal(selectBagFiller([]), null);
});

test('temporary visible-label fallback requires a unique product name and reconciles quantities', () => {
  const rows = [
    {id: 'ring_gold', name: '金戒指', retired: false},
    {id: 'watch_gold', name: '金表', retired: false},
    {id: 'old_ring', name: '旧戒指', retired: true},
  ];
  assert.deepEqual(resolveUniqueVisibleItem(rows, '金戒指'), {
    ok: true, item: {id: 'ring_gold', name: '金戒指'}, reason: null,
  });
  assert.equal(resolveUniqueVisibleItem(rows, 'missing').reason, 'visible-item-label-unmapped');
  assert.equal(resolveUniqueVisibleItem([...rows, {id: 'ring_alt', name: '金戒指'}], '金戒指').reason,
    'visible-item-label-ambiguous');
  assert.equal(parseVisibleStackCount(null), 1);
  assert.equal(parseVisibleStackCount('× 2'), 2);
  assert.equal(parseVisibleStackCount('not a count'), null);
  assert.equal(countVisibleItemLabel([
    {state: 'filled', label: '金戒指', count: null},
    {state: 'filled', label: '金戒指', count: '2'},
    {state: 'empty', label: '金戒指', count: null},
  ], '金戒指'), 3);
  assert.equal(countVisibleItemLabel([{state: 'filled', label: '金戒指', count: '??'}], '金戒指'), null);
});
