/**
 * Offline tests for the temporary hard-coded prison spawn configuration.
 * Verifies version anchoring from live tattooist coordinates and fail-closed
 * behavior on unknown/partial input. No device or product mutation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveSpawnByTattooist,PRISON_SPAWNS} from './spawn-point-config.mjs';

test('v2 tattooist anchor resolves v2 intake spawn with product source', () => {
  const r = resolveSpawnByTattooist({x: 64, y: 8.5, z: 17});
  assert.equal(r.variant, 'prison-v2');
  assert.deepEqual({x: r.spawn.x, y: r.spawn.y, z: r.spawn.z}, {x: 25, y: 8.4, z: 23.5});
  assert.match(r.source, /prison-v2\.map\.json/);
});

test('v3 tattooist anchor resolves v3 intake spawn', () => {
  const r = resolveSpawnByTattooist({x: 84, y: 8.4, z: 20.5});
  assert.equal(r.variant, 'prison-v3');
  assert.deepEqual({x: r.spawn.x, y: r.spawn.y, z: r.spawn.z}, {x: 36, y: 8.4, z: 29.5});
});

test('unknown or partial target fails closed (no guessed coordinate)', () => {
  assert.equal(resolveSpawnByTattooist({x: 1, y: 2, z: 3}), null);
  assert.equal(resolveSpawnByTattooist({x: 64, y: 8.5, z: NaN}), null);
  assert.equal(resolveSpawnByTattooist(null), null);
  // small tolerance around the anchor still matches
  assert.equal(resolveSpawnByTattooist({x: 64.2, y: 8.5, z: 17.1})?.variant, 'prison-v2');
});

test('config marks generated source and TODO via exported metadata', () => {
  assert.ok(Object.keys(PRISON_SPAWNS).includes('prison-v2'));
  assert.ok(Object.keys(PRISON_SPAWNS).includes('prison-v3'));
  assert.ok(PRISON_SPAWNS['prison-v2'].source.endsWith('data.spawns.intake[0]'));
});
