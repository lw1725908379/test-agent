import test from 'node:test';
import assert from 'node:assert/strict';
import {holdInteractUntil, moveAwayDuringCashHold, sampleHeldInteract} from './city-cash-actions.mjs';

test('holdInteractUntil waits for an active collect and observed settlement then releases', async () => {
  let reads = 0, released = 0;
  const runtime = {
    pressSceneInteract: async () => ({delivered: true}),
    readUi: async () => ({action: {active: ++reads > 1, kind: reads > 1 ? 'collect' : null}}),
    releaseSceneInteract: async () => { released++; },
  };
  const out = await holdInteractUntil(runtime, {optionId: 'cash', probe: async () => ({done: reads > 2, amount: reads}) , pollMs: 30});
  assert.equal(out.ok, true);
  assert.equal(out.activeObserved, true);
  assert.equal(released, 1);
});

test('sampleHeldInteract captures an in-progress action and releases after the partial hold', async () => {
  let released = 0;
  const runtime = {
    pressSceneInteract: async () => ({delivered: true}),
    readUi: async () => ({action: {active: true, kind: 'collect', progress: 0.4, t: 0.3, dur: 0.75}}),
    releaseSceneInteract: async () => { released++; },
  };
  const out = await sampleHeldInteract(runtime, {optionId: 'cash', durationMs: 120, pollMs: 30});
  assert.equal(out.ok, true);
  assert.equal(out.peak.progress, 0.4);
  assert.equal(released, 1);
});

test('moveAwayDuringCashHold confirms movement interruption before reaching 3m and releases both pointers', async () => {
  let statusReads = 0, uiReads = 0, moved = null, interactionReleases = 0, stickReleases = 0;
  const runtime = {
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {
      x: ++statusReads < 3 ? 1 : 3.2, z: 0, camYaw: 0,
    }}),
    pressSceneInteract: async () => ({delivered: true}),
    readUi: async () => ({ok: true, action: ++uiReads < 3 ? {active: true, kind: 'collect'} : {active: false, kind: null}}),
    setWalkStick: async axes => { moved = axes; },
    releaseSceneInteract: async () => { interactionReleases++; },
    releaseWalkStick: async () => { stickReleases++; },
  };
  const out = await moveAwayDuringCashHold(runtime, {optionId: 'cash', cashTarget: {x: 0, z: 0},
    pollMs: 30, maxMs: 1000});
  assert.equal(out.ok, true);
  assert.equal(out.interruptCause, 'movement-input');
  assert.ok(out.finalDistance >= 3);
  assert.ok(moved && Math.hypot(moved.right, moved.forward) <= 0.8 + 1e-9);
  assert.equal(interactionReleases, 1);
  assert.equal(stickReleases, 1);
});

test('moveAwayDuringCashHold still releases the walk stick when interact release fails', async () => {
  let statusReads = 0, uiReads = 0, interactionReleases = 0, stickReleases = 0;
  const runtime = {
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {
      x: ++statusReads < 3 ? 1 : 3.2, z: 0, camYaw: 0,
    }}),
    pressSceneInteract: async () => ({delivered: true}),
    readUi: async () => ({ok: true, action: ++uiReads < 3 ? {active: true, kind: 'collect'} : {active: false, kind: null}}),
    setWalkStick: async () => {},
    releaseSceneInteract: async () => {
      interactionReleases++;
      throw new Error('walk-touch-pointer-release-unverified');
    },
    releaseWalkStick: async () => { stickReleases++; },
  };
  const out = await moveAwayDuringCashHold(runtime, {optionId: 'cash', cashTarget: {x: 0, z: 0},
    pollMs: 30, maxMs: 1000});
  assert.equal(out.ok, true);
  assert.equal(interactionReleases, 1);
  assert.equal(stickReleases, 1);
});

test('moveAwayDuringCashHold fails if the product action never becomes active', async () => {
  let interactionReleases = 0, stickReleases = 0;
  const runtime = {
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {x: 1, z: 0, camYaw: 0}}),
    pressSceneInteract: async () => ({delivered: true}),
    readUi: async () => ({ok: true, action: {active: false, kind: null}}),
    setWalkStick: async () => assert.fail('movement must not start before cash action'),
    releaseSceneInteract: async () => { interactionReleases++; },
    releaseWalkStick: async () => { stickReleases++; },
  };
  const out = await moveAwayDuringCashHold(runtime, {optionId: 'cash', cashTarget: {x: 0, z: 0},
    actionStartMs: 100, maxMs: 500, pollMs: 30});
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'cash-collect-action-never-started');
  assert.equal(interactionReleases, 1);
  assert.equal(stickReleases, 0);
});
