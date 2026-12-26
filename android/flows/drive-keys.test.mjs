/** Offline tests for the injected product host-key driving adapter. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {DRIVE_KEY_CODES, desiredDriveKeys, diffDriveKeys, createDriveKeyAdapter} from './drive-keys.mjs';

test('desired keys come only from the tracking command; throttle and steer coexist', () => {
  assert.deepEqual([...desiredDriveKeys({dir: -1, throttle: true})].sort(), ['KeyA', 'KeyW']);
  assert.deepEqual([...desiredDriveKeys({dir: 1, brake: true})].sort(), ['KeyD', 'KeyS']);
  assert.deepEqual([...desiredDriveKeys({dir: 0, brake: true, throttle: true})], [DRIVE_KEY_CODES.backward]);
  assert.equal(desiredDriveKeys().size, 0);
});

test('diff is order-stable: releases first, then presses, only changed codes', () => {
  assert.deepEqual(diffDriveKeys(new Set(['KeyW', 'KeyA']), new Set(['KeyW', 'KeyD'])),
    [{code: 'KeyA', down: false}, {code: 'KeyD', down: true}]);
  assert.deepEqual(diffDriveKeys(new Set(), new Set(['KeyW', 'KeyA'])).map(c => c.down), [true, true]);
  assert.deepEqual(diffDriveKeys(new Set(['KeyW']), new Set()), [{code: 'KeyW', down: false}]);
});

test('adapter sends only changes, records evidence and fails closed on unverified receipts', async () => {
  const sent = [], records = [];
  const adapter = createDriveKeyAdapter({keyState: async c => { sent.push(c); return {sent: true}; },
    clearKeys: async () => ({sent: true}), record: async e => records.push(e)});
  const a = await adapter.drive({dir: -1, throttle: true});
  assert.equal(a.ok, true);
  assert.deepEqual(sent, [{code: 'KeyW', down: true}, {code: 'KeyA', down: true}]);
  const b = await adapter.drive({dir: 1, throttle: true});
  assert.equal(b.ok, true);
  assert.deepEqual(sent.slice(2), [{code: 'KeyA', down: false}, {code: 'KeyD', down: true}]);
  assert.deepEqual([...adapter.held].sort(), ['KeyD', 'KeyW']);
  assert.equal(records.length, 2);
  const release = await adapter.release();
  assert.equal(release.ok, true);
  assert.equal(adapter.held.size, 0);
});

test('unverified key receipt / missing clear is fail-closed and does not mutate held', async () => {
  const adapter = createDriveKeyAdapter({keyState: async () => ({sent: false})});
  assert.equal((await adapter.drive({throttle: true})).ok, false);
  assert.equal(adapter.held.size, 0);
  assert.equal((await adapter.release()).ok, false);
  const broken = createDriveKeyAdapter({keyState: async () => ({sent: true}), clearKeys: async () => null});
  await broken.drive({throttle: true});
  assert.equal((await broken.release()).ok, false);
  assert.equal(broken.held.size, 1);
  assert.throws(() => createDriveKeyAdapter({}), /env-block: drive-keys-arguments-invalid/);
});
