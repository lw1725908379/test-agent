/**
 * Unit tests for `flows/target-prefilter.mjs` (pure offline ranking + fallback).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bareDoorId, cargoDoorPoint, isAtCargoDoor, rankDoorCandidates, rankInteractCandidates, readProductStaticLocks,
} from './target-prefilter.mjs';

const MOCK_DOOR_DATA = {
  locks: new Map([
    ['miami_door_B51_0', 'ordinary'],
    ['miami_15_RoomKey12_door', 'RoomKey12'],
    ['grandhotel_VipKey1_door', 'VipKey1'],
    ['bank_vault_door', 'vault_bank'],
    ['holding_cell_door', 'police_holding'],
  ]),
  breakable: new Map([['miami_door_B51_0', true]]),
  keyLocks: new Set(['RoomKey12', 'VipKey1']),
};

const LIVE_DOORS = [
  {id: 'door:miami_door_B51_0', dist2d: 4},
  {id: 'door:bank_vault_door', dist2d: 6},
  {id: 'door:holding_cell_door', dist2d: 8},
  {id: 'door:grandhotel_VipKey1_door', dist2d: 30},
  {id: 'door:miami_15_RoomKey12_door', dist2d: 18},
];

test('bareDoorId strips door: prefix only', () => {
  assert.equal(bareDoorId('door:miami_15_RoomKey12_door'), 'miami_15_RoomKey12_door');
  assert.equal(bareDoorId('miami_15_RoomKey12_door'), 'miami_15_RoomKey12_door');
});

test('rankDoorCandidates selects key-locked doors nearest-first using static lock map', () => {
  const res = rankDoorCandidates(LIVE_DOORS, {mode: 'key-locked', doorData: MOCK_DOOR_DATA, max: 3});
  assert.equal(res.source, 'static-lock-map');
  assert.deepEqual(res.ordered.map(row => [row.target.id, row.lock]), [
    ['door:miami_15_RoomKey12_door', 'RoomKey12'],
    ['door:grandhotel_VipKey1_door', 'VipKey1'],
  ]);
});

test('rankDoorCandidates supports ordinary-locked mode and excludes heist/holding locks', () => {
  const res = rankDoorCandidates(LIVE_DOORS, {mode: 'ordinary-locked', doorData: MOCK_DOOR_DATA, max: 3});
  assert.equal(res.source, 'static-lock-map');
  assert.deepEqual(res.ordered.map(row => row.target.id), ['door:miami_door_B51_0']);
});

test('rankDoorCandidates falls back to id heuristic when static data is absent or misses all live ids', () => {
  const absent = rankDoorCandidates(LIVE_DOORS, {mode: 'key-locked', doorData: null, fallbackMax: 4});
  assert.equal(absent.source, 'heuristic-fallback');
  assert.equal(absent.ordered[0].target.id, 'door:miami_15_RoomKey12_door');
  assert.equal(absent.ordered[1].target.id, 'door:grandhotel_VipKey1_door');

  const drifted = rankDoorCandidates([{id: 'door:new_VipKey99_door', dist2d: 12}], {
    mode: 'key-locked', doorData: MOCK_DOOR_DATA,
  });
  assert.equal(drifted.source, 'heuristic-fallback');
  assert.equal(drifted.ordered[0].target.id, 'door:new_VipKey99_door');
});

test('rankInteractCandidates filters locked and floor delta then applies prefer/avoid tiers', () => {
  const items = [
    {id: 'b25_reg_front', locked: false, y: 0.2, dist2d: 3},
    {id: 'b25_cupboard_locked', locked: true, y: 0.2, dist2d: 4},
    {id: 'b25_cupboard_upstairs', locked: false, y: 4.2, dist2d: 5},
    {id: 'b25_cupboard_ground', locked: false, y: 0.3, dist2d: 12},
    {id: 'b25_misc_crate', locked: false, y: 0.2, dist2d: 6},
  ];
  const ranked = rankInteractCandidates(items, {
    excludeLocked: true, maxDy: 1.2, playerY: 0.2,
    preferPattern: /cupboard/i, avoidPattern: /_reg_/i, max: 5,
  });
  assert.deepEqual(ranked.map(item => item.id), [
    'b25_cupboard_ground', 'b25_misc_crate', 'b25_reg_front',
  ]);
});

test('readProductStaticLocks degrades cleanly to null on nonexistent productRoot', () => {
  assert.equal(readProductStaticLocks({productRoot: 'D:/nonexistent-redname-root', forceReload: true}), null);
});

test('cargoDoorPoint lands behind the van (yaw 0 = -z) inside the atCargoDoor zone', () => {
  const van = {id: 'smuggler', x: 100, y: 0.2, z: 400, yaw: 0};
  const point = cargoDoorPoint(van);
  assert.ok(point);
  assert.ok(Math.abs(point.x - 100) < 1e-9);
  assert.ok(Math.abs(point.z - (400 - (5.1 / 2 + 1.0))) < 1e-9);
  assert.equal(isAtCargoDoor(point, van), true);
  // Flank point beside the van must fail the cargo-door zone test.
  assert.equal(isAtCargoDoor({x: 103.5, z: 400}, van), false);
});

test('cargoDoorPoint rotates with van yaw (yaw pi/2 = -x)', () => {
  const van = {id: 'smuggler', x: 100, y: 0, z: 400, yaw: Math.PI / 2};
  const point = cargoDoorPoint(van);
  assert.ok(Math.abs(point.x - (100 - (5.1 / 2 + 1.0))) < 1e-9);
  assert.ok(Math.abs(point.z - 400) < 1e-9);
  assert.equal(isAtCargoDoor(point, van), true);
});
