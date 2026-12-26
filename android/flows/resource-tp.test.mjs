import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  HALF_STEP_BACK_M, LIVE_STAND_NEAR_M, normalizeStandSnapshot, liveWalkStand,
  selectResourceTargets, computeBackstepStand,
  evaluateResourceTpLanding, evaluateResourceInteraction, runResourceTp,
} from './resource-tp.mjs';

const standRaw = (overrides = {}) => ({
  ok: true, found: true, matchedBy: 'inter_id',
  target: {id: 'exit_west', menuId: 'inter:exit_west', kind: 'exit', label: '西跨海大桥', enabled: true, hidden: false,
    x: 22, y: 2, z: 772, yaw: null, radius: 2.5, zone: null, nearestPoint: {x: 22, z: 771.5}},
  stand: {x: 22, y: 2, z: 770.6, faceYaw: 0, source: 'walkStand', pathReachableFromPlayer: true, pathLength: 1.2},
  tpCheck: {playerX: 22, playerY: 2, playerZ: 770.6, grounded: true, speed2d: 0, dist2d: 0.3,
    surfaceDist2d: 0.2, canInteract: true, blockReason: null, inHudMenu: true, hudOptions: []},
  ...overrides,
});

test('normalizeStandSnapshot keeps bounded target/stand/tpCheck and fails closed', () => {
  const snap = normalizeStandSnapshot(standRaw());
  assert.equal(snap.ok, true);
  assert.equal(snap.target.menuId, 'inter:exit_west');
  assert.deepEqual(snap.target.nearestPoint, {x: 22, z: 771.5});
  assert.equal(snap.stand.faceYaw, 0);
  assert.equal(snap.tpCheck.canInteract, true);
  assert.equal(normalizeStandSnapshot({ok: true, found: false}).reason, 'target-not-found');
  assert.equal(normalizeStandSnapshot({ok: false, reason: 'off'}).ok, false);
});

test('selectResourceTargets dedupes containers/interactables, filters disabled/hidden/kinds', () => {
  const entities = {ok: true, containers: [
    {id: 'c1', kind: 'city_cargo', enabled: true, hidden: false, x: 1, y: 2, z: 3, radius: 2.5, dist2d: 5},
    {id: 'c2', kind: 'city_cargo', enabled: true, hidden: true, x: 1, y: 2, z: 3, dist2d: 1},
    {id: 'c3', kind: 'hide_object', enabled: true, hidden: false, x: 4, y: 2, z: 5, dist2d: 2},
  ], interactables: [
    {id: 'c1', kind: 'city_cargo', enabled: true, hidden: false, x: 1, y: 2, z: 3, dist2d: 5},
    {id: 'e1', kind: 'exit', enabled: true, hidden: false, x: 22, y: 2, z: 772, radius: 2.5, dist2d: 3, canInteractNow: true},
  ]};
  assert.deepEqual(selectResourceTargets(entities, {kinds: ['city_cargo']}).map(t => t.id), ['c1']);
  assert.deepEqual(selectResourceTargets(entities, {kinds: ['exit']}).map(t => t.id), ['e1']);
  assert.deepEqual(selectResourceTargets(entities, {ids: ['c3']}).map(t => t.id), ['c3']);
  assert.equal(selectResourceTargets(null).length, 0);
});

test('computeBackstepStand retreats half a step from nearestPoint toward product stand direction', () => {
  const target = {id: 'x', x: 0, y: 2, z: 0, radius: 2.5, yaw: null, nearestPoint: {x: 0, z: 0.5}};
  const stand = {x: 0, y: 2, z: 1.5, faceYaw: 0};
  const out = computeBackstepStand({target, stand});
  assert.equal(out.ok, true);
  assert.equal(HALF_STEP_BACK_M, 0.5);
  // interaction point (0,0.5) + 0.5m outward (+Z) = (0,1.0); faces back toward interaction point (-Z).
  assert.equal(out.point.x, 0);
  assert.equal(out.point.z, 1);
  assert.equal(out.point.y, 2);
  assert.equal(out.directionSource, 'product-stand');
  assert.equal(out.stepBackM, 0.5);
  assert.equal(out.clamped, false);
  assert.ok(Math.abs(Math.abs(out.faceYaw) - Math.PI) < 1e-6);
});

test('computeBackstepStand clamps to live radius and falls back to target yaw', () => {
  const target = {x: 0, y: 2, z: 0, radius: 0.8, yaw: 0};
  const clamped = computeBackstepStand({target, stand: null, stepBackM: 0.5});
  assert.equal(clamped.ok, true);
  assert.equal(clamped.point.z, 0.5);
  const tight = computeBackstepStand({target: {x: 0, y: 2, z: 0, radius: 0.12, yaw: 0}, stand: null, stepBackM: 0.5});
  assert.equal(tight.ok, false);
  assert.equal(tight.reason, 'backstep-outside-radius');
  const withStand = computeBackstepStand({target: {x: 0, y: 2, z: 0, radius: 0.4, yaw: null}, stand: {x: 0, y: 2, z: 0.8}});
  assert.equal(withStand.ok, true);
  assert.equal(withStand.point.z, 0.35);
  assert.equal(withStand.clamped, true);
});

test('evaluateResourceTpLanding verifies position, on-foot, settled and player identity', () => {
  const point = {x: 22, y: 2, z: 771};
  const status = {ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'criminal',
    x: 22.2, y: 2, z: 771.1, grounded: true, swimming: false, inVehicle: false, speed: 0.02}};
  const out = evaluateResourceTpLanding({status, point});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.identity, 'criminal');
  assert.ok(evaluateResourceTpLanding({status: {...status, player: {...status.player, inVehicle: true}}, point}).reasons.includes('landing-in-vehicle'));
  assert.ok(evaluateResourceTpLanding({status: {...status, player: {...status.player, x: 25}}, point}).reasons.includes('landing-xz-out-of-tolerance'));
  assert.ok(evaluateResourceTpLanding({status: {...status, player: {...status.player, swimming: true}}, point}).reasons.includes('landing-swimming'));
});

test('evaluateResourceInteraction requires live canInteract and target-owned hudMenu', () => {
  const snap = normalizeStandSnapshot(standRaw());
  const ui = {ok: true, hudMenu: {id: 'inter:exit_west', title: '撤离区', options: [{id: 'use', blocked: null, hold: true}]}};
  const ok = evaluateResourceInteraction({stand: snap, ui, targetId: 'exit_west'});
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.hudMenu.id, 'inter:exit_west');
  const blocked = evaluateResourceInteraction({stand: normalizeStandSnapshot(standRaw({tpCheck: {...standRaw().tpCheck, canInteract: false, blockReason: '离目标太远'}})), ui, targetId: 'exit_west'});
  assert.equal(blocked.ok, false);
  assert.ok(blocked.reasons.some(r => r.includes('not-interactable')));
  const wrongMenu = evaluateResourceInteraction({stand: snap, ui: {ok: true, hudMenu: {id: 'inter:other', options: [{id: 'use'}]}}, targetId: 'exit_west'});
  assert.equal(wrongMenu.ok, false);
  assert.ok(wrongMenu.reasons.some(r => r.startsWith('hud-menu-mismatch')));
});

test('liveWalkStand rejects far navFallback leftover XYZ and keeps nearby walkStand', () => {
  assert.equal(LIVE_STAND_NEAR_M, 8);
  const far = normalizeStandSnapshot(standRaw({
    stand: {x: 307.5, y: 0.15, z: 841.1, faceYaw: -1.75, source: 'navFallback', pathReachableFromPlayer: false, pathLength: null},
    tpCheck: {playerX: 307.5, playerY: 0.15, playerZ: 841.1, grounded: true, speed2d: 0, dist2d: 290,
      surfaceDist2d: 290, canInteract: false, blockReason: '离目标太远', inHudMenu: false},
  }));
  assert.equal(liveWalkStand(far), null);
  const near = normalizeStandSnapshot(standRaw());
  assert.equal(liveWalkStand(near).source, 'walkStand');
  assert.equal(liveWalkStand(near).x, 22);
});

test('runResourceTp prefers product collision-checked stand over blind 0.5m backstep', async () => {
  const calls = [];
  let landed = false;
  const pointStatus = () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
    x: landed ? 22 : 10, y: landed ? 2 : 5, z: landed ? 770.6 : 700, grounded: landed, swimming: false, inVehicle: !landed, speed: landed ? 0.01 : 0}});
  const result = await runResourceTp({
    targetId: 'exit_west',
    readStatus: async () => pointStatus(),
    readStand: async () => standRaw(),
    teleport: async point => { calls.push({teleport: point}); landed = true; return {ok: true, status: 200}; },
    alignFacing: async ({target, facePoint, faceYaw}) => { calls.push({face: {target, facePoint, faceYaw}}); return {ok: true, status: 'verified', evidence: {final: {actorAligned: true}}}; },
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:exit_west', options: [{id: 'use', blocked: null, hold: true}]}}),
    expectedScene: 'roam', sleep: async () => {},
  });
  assert.equal(result.ok, true);
  const tp = calls.find(c => c.teleport).teleport;
  assert.equal(tp.x, 22);
  assert.equal(tp.y, 2);
  assert.equal(tp.z, 770.6);
  const face = calls.find(c => c.face).face;
  assert.deepEqual(face.facePoint, {x: 22, z: 771.5});
  assert.equal(result.interaction.evidence.hudMenu.id, 'inter:exit_west');
});

test('runResourceTp rejects solid container without collision-free stand and rejects clipping landing', async () => {
  const noStand = await runResourceTp({
    targetId: 'b08_ws_cab',
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, x: 10, y: 0.2, z: 10, grounded: true, swimming: false, inVehicle: false, speed: 0}}),
    readStand: async () => standRaw({
      target: {id: 'b08_ws_cab', menuId: 'inter:b08_ws_cab', kind: 'city_container', label: '储物柜', enabled: true, hidden: false,
        x: 22, y: 0.2, z: 772, yaw: 0, radius: 2.2, zone: null, nearestPoint: {x: 22, z: 771.5}},
      stand: null,
    }),
    teleport: async () => { throw new Error('must-not-tp-without-collision-free-stand'); },
    alignFacing: async () => ({ok: true}),
    sleep: async () => {},
  });
  assert.equal(noStand.ok, false);
  assert.equal(noStand.reason, 'resource-stand-collision-free-unavailable');

  let landed = false;
  const clipping = await runResourceTp({
    targetId: 'b08_ws_cab',
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true,
      x: landed ? 22 : 10, y: 0.2, z: landed ? 770.6 : 10, grounded: true, swimming: false, inVehicle: false, speed: 0}}),
    readStand: async () => standRaw({
      target: {id: 'b08_ws_cab', menuId: 'inter:b08_ws_cab', kind: 'city_container', label: '储物柜', enabled: true, hidden: false,
        x: 22, y: 0.2, z: 772, yaw: 0, radius: 2.2, zone: null, nearestPoint: {x: 22, z: 771.5}},
      stand: {x: 22, y: 0.2, z: 770.6, faceYaw: 0, source: 'navFallback', pathReachableFromPlayer: false, pathLength: null},
      tpCheck: {playerX: 22, playerY: 0.2, playerZ: 771.4, grounded: true, speed2d: 0, dist2d: 0.6,
        surfaceDist2d: 0.12, canInteract: true, blockReason: null, inHudMenu: true, hudOptions: []},
    }),
    teleport: async () => { landed = true; return {ok: true, status: 200}; },
    alignFacing: async () => ({ok: true}),
    sleep: async () => {},
  });
  assert.equal(clipping.ok, false);
  assert.equal(clipping.reason, 'resource-tp-inside-target-collision');
});

test('far leftover navFallback is not the TP point; landing re-queries stand', async () => {
  const far = standRaw({
    stand: {x: 307.5, y: 0.15, z: 841.1, faceYaw: -1.75, source: 'navFallback', pathReachableFromPlayer: false, pathLength: null},
    tpCheck: {playerX: 307.5, playerY: 0.15, playerZ: 841.1, grounded: true, speed2d: 0, dist2d: 290,
      surfaceDist2d: 290, canInteract: false, blockReason: '离目标太远', inHudMenu: false},
  });
  const near = standRaw();
  let landed = false;
  let standReads = 0;
  let tpPoint = null;
  const calls = [];
  const out = await runResourceTp({
    targetId: 'exit_west',
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
      x: landed ? tpPoint.x : 307.5, y: landed ? tpPoint.y : 0.15, z: landed ? tpPoint.z : 841.1,
      grounded: true, swimming: false, inVehicle: false, speed: landed ? 0.01 : 0}}),
    readStand: async () => { standReads += 1; return landed ? near : far; },
    teleport: async point => { tpPoint = point; calls.push({teleport: point}); landed = true; return {ok: true, status: 200}; },
    alignFacing: async args => { calls.push({face: args}); return {ok: true, status: 'verified', evidence: {final: {actorAligned: true}}}; },
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:exit_west', options: [{id: 'use', hold: true}]}}),
    expectedScene: 'roam', sleep: async () => {},
  });
  assert.equal(out.ok, true);
  const tp = calls.find(c => c.teleport).teleport;
  assert.ok(Math.hypot(tp.x - 307.5, tp.z - 841.1) > 50, 'must not TP to leftover local10 XYZ');
  assert.ok(Math.hypot(tp.x - 22, tp.z - 771.5) < 2, 'TP must sit on live exit nearestPoint backstep');
  assert.ok(standReads >= 2, 'must re-query /__qa/stand after landing');
  const face = calls.find(c => c.face).face;
  assert.deepEqual(face.facePoint, {x: 22, z: 771.5});
  assert.notEqual(face.faceYaw, -1.75, 'must not reuse leftover navFallback yaw');
});

test('after TP, live nearestPoint facing runs only when menu is not yet open', async () => {
  const calls = [];
  let landed = false;
  let faced = false;
  const pre = standRaw({
    tpCheck: {playerX: 22, playerY: 2, playerZ: 770.6, grounded: true, speed2d: 0, dist2d: 0.3,
      surfaceDist2d: 0.2, canInteract: false, blockReason: null, inHudMenu: false},
  });
  const postNoMenu = standRaw({
    tpCheck: {playerX: 22, playerY: 2, playerZ: 771, grounded: true, speed2d: 0, dist2d: 0.2,
      surfaceDist2d: 0.2, canInteract: true, blockReason: null, inHudMenu: false},
  });
  const result = await runResourceTp({
    targetId: 'exit_west',
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true,
      x: landed ? 22 : 10, y: 2, z: landed ? 770.6 : 700, grounded: true, swimming: false, inVehicle: false, speed: 0.01}}),
    readStand: async () => landed ? postNoMenu : pre,
    teleport: async point => { calls.push({teleport: point}); landed = true; return {ok: true}; },
    alignFacing: async ({facePoint}) => {
      faced = true;
      calls.push({face: {facePoint}});
      return {ok: true, status: 'verified', evidence: {final: {actorAligned: true}}};
    },
    readUi: async () => faced
      ? {ok: true, hudMenu: {id: 'inter:exit_west', options: [{id: 'use', hold: true}]}}
      : {ok: true, hudMenu: null},
    expectedScene: 'roam', sleep: async () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(faced, true);
  assert.deepEqual(calls.find(c => c.face).face.facePoint, {x: 22, z: 771.5});
});

test('runResourceTp fails closed when target unavailable or landing never settles', async () => {
  const missing = await runResourceTp({
    targetId: 'exit_west', readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true}}),
    readStand: async () => ({ok: true, found: false}), teleport: async () => ({ok: true}),
    alignFacing: async () => ({ok: true}), sleep: async () => {},
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, 'data-precondition');
  const noLand = await runResourceTp({
    targetId: 'exit_west', readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, x: 5, y: 2, z: 5, grounded: true, swimming: false, inVehicle: true, speed: 0}}),
    readStand: async () => standRaw(), teleport: async () => ({ok: true}), alignFacing: async () => ({ok: true}),
    expectedScene: 'roam', landTimeoutMs: 1, sleep: async () => {},
  });
  assert.equal(noLand.ok, false);
  assert.match(noLand.reason, /resource-tp-landing-unverified|resource-stand/);
});
