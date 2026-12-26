import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareLiveInteractTarget, selectLiveInteractables} from './live-interact-stage.mjs';

const baseStatus = (changes = {}) => ({
  ok: true,
  scene: {locId: 'roam'},
  connection: {realmId: '5', realmEpoch: 3, wireEpoch: 7, initLoadGen: 2, locSeq: 4},
  player: {x: 10, y: 1, z: 20, grounded: true, swimming: false, inVehicle: false, speed: 0},
  ...changes,
});

const target = {id: 'door_live_1', kind: 'door', x: 10, y: 1, z: 20, enabled: true, hidden: false};

function fakeIo(overrides = {}) {
  const events = [];
  let statusRead = 0;
  return {
    events,
    readStatus: async () => {
      statusRead += 1;
      events.push(`status:${statusRead}`);
      return baseStatus();
    },
    readStand: async id => ({ok: true, found: true, target: {id, x: 10, y: 1, z: 20,
      nearestPoint: {x: 10, z: 20}, radius: 2}, stand: {x: 10, y: 1, z: 20, source: 'walkStand', pathReachableFromPlayer: true},
      tpCheck: {canInteract: false, blockReason: 'missing-tool'}}),
    teleport: async point => { events.push(`teleport:${point.x},${point.y},${point.z}`); return {ok: true}; },
    alignFacing: async () => { events.push('face'); return {ok: true, status: 'verified'}; },
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:door_live_1', options: [
      {id: 'key', blocked: 'missing tool', missingTool: true, hold: false, seconds: 0},
    ]}}),
    ...overrides,
  };
}

test('selectLiveInteractables keeps blocked targets and returns bounded live ordering', () => {
  const rows = selectLiveInteractables({ok: true,
    interactables: [
      {id: 'far', kind: 'door', x: 0, y: 0, z: 0, enabled: true, hidden: false, dist2d: 9, canInteractNow: false},
      {id: 'near', kind: 'door', x: 1, y: 0, z: 0, enabled: true, hidden: false, dist2d: 1, canInteractNow: false},
      {id: 'hidden', kind: 'door', x: 0, y: 0, z: 0, enabled: true, hidden: true, dist2d: 0},
      {id: 'bad', kind: 'door', x: NaN, y: 0, z: 0, enabled: true, hidden: false},
    ], containers: [{id: 'near', kind: 'door', x: 1, y: 0, z: 0, enabled: true, hidden: false, dist2d: 1}],
  }, {kinds: ['door'], max: 1});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'near');
  assert.equal(rows[0].canInteractNow, false);
  assert.deepEqual(selectLiveInteractables({ok: false, interactables: []}), []);
});

test('prepareLiveInteractTarget accepts a target-bound missing-tool menu without treating it as interactable', async () => {
  const io = fakeIo();
  const result = await prepareLiveInteractTarget({target, io, timeoutMs: 0, pollMs: 0,
    menuPredicate: menu => menu.options.some(option => option.missingTool === true && Boolean(option.blocked))});
  assert.equal(result.ok, true);
  assert.equal(result.status, 'verified');
  assert.equal(result.evidence.stand.source, 'walkStand');
  assert.equal(result.evidence.menu.options[0].missingTool, true);
  assert.equal(io.events.includes('face'), true);
});

test('prepareLiveInteractTarget rejects changed Unity connection before facing or input', async () => {
  let read = 0;
  const io = fakeIo({readStatus: async () => {
    read += 1;
    return baseStatus({connection: {realmId: '5', realmEpoch: 3,
      wireEpoch: read === 1 ? 7 : 8, initLoadGen: 2, locSeq: 4}});
  }});
  const result = await prepareLiveInteractTarget({target, io, timeoutMs: 0, pollMs: 0});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'oracle-invalid');
  assert.equal(result.reason, 'unity-connection-changed');
  assert.equal(io.events.includes('face'), false);
});

test('prepareLiveInteractTarget still accepts the menu when facing drag fails (menu is authoritative)', async () => {
  const io = fakeIo({alignFacing: async () => ({ok: false, status: 'data-precondition', reason: 'drag-unconverged'})});
  const result = await prepareLiveInteractTarget({target, io, timeoutMs: 0, pollMs: 0});
  assert.equal(result.ok, true);
  assert.equal(result.evidence.facing.ok, false);
  assert.equal(result.evidence.facing.reason, 'drag-unconverged');
});

test('prepareLiveInteractTarget reports facing reason when facing and menu both fail', async () => {
  const io = fakeIo({
    alignFacing: async () => ({ok: false, status: 'data-precondition', reason: 'drag-unconverged'}),
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:other', options: [{id: 'open'}]}}),
  });
  const result = await prepareLiveInteractTarget({target, io, timeoutMs: 0, pollMs: 0});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'target-facing-unverified');
});

test('prepareLiveInteractTarget fails closed on unbound menu or unavailable stand', async () => {
  const wrongMenu = fakeIo({readUi: async () => ({ok: true, hudMenu: {id: 'inter:other', options: [{id: 'open'}]}})});
  const menuResult = await prepareLiveInteractTarget({target, io: wrongMenu, timeoutMs: 0, pollMs: 0});
  assert.equal(menuResult.ok, false);
  assert.equal(menuResult.reason, 'target-bound-menu-unavailable');

  const missingStand = fakeIo({readStand: async () => ({ok: false, reason: 'not-found'})});
  const standResult = await prepareLiveInteractTarget({target, io: missingStand, timeoutMs: 0, pollMs: 0});
  assert.equal(standResult.ok, false);
  assert.equal(standResult.status, 'oracle-invalid');
  assert.equal(standResult.reason, 'stand-target-not-found');
});
