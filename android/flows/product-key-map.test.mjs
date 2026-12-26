import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveProductKeyItem} from './product-key-map.mjs';

const items = [
  {id: 'room_key_4', name: '大沼泽户外战术军械库钥匙', key: {opens: 'RoomKey4'}},
  {id: 'room_key_2', name: '旧钥匙', key: {opens: 'RoomKey2'}, retired: true},
  {id: 'safe_key', name: '保险箱钥匙', key: {opens: 'safe_01'}},
];

test('resolveProductKeyItem maps one current product key named by the missing-tool menu', async () => {
  const result = await resolveProductKeyItem('背包里需要 大沼泽户外战术军械库钥匙', {items});
  assert.deepEqual(result, {ok: true, item: {id: 'room_key_4', name: '大沼泽户外战术军械库钥匙', lock: 'RoomKey4'}, reason: null});
});

test('resolveProductKeyItem fails closed on non-key, retired, unknown and ambiguous names', async () => {
  assert.equal((await resolveProductKeyItem('缺少钻机', {items})).reason, 'missing-key-name-unrecognized');
  assert.equal((await resolveProductKeyItem('背包里需要 不存在的钥匙', {items})).reason, 'product-key-name-unmapped');
  assert.equal((await resolveProductKeyItem('背包里需要 旧钥匙', {items})).reason, 'product-key-name-unmapped');
  const ambiguous = await resolveProductKeyItem('背包里需要 重复钥匙', {items: [
    {id: 'key_a', name: '重复钥匙', key: {opens: 'RoomKey1'}},
    {id: 'key_b', name: '重复钥匙', key: {opens: 'RoomKey2'}},
  ]});
  assert.equal(ambiguous.reason, 'product-key-name-ambiguous');
  assert.equal((await resolveProductKeyItem('', {items})).reason, 'missing-tool-reason-unavailable');
});
