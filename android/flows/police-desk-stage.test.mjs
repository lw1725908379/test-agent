/**
 * Offline tests for the police-desk IO helpers. Uses fake runtime IO so the
 * happy path, candidate fallback and every fail-closed branch are covered
 * without a device or a forwarded port.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acceptBotBribe, closePanel, countFilledSlots, preparePoliceDesk, sampleDutyEarnings, tapRect, waitPanels} from './police-desk-stage.mjs';

const status = {ok: true, scene: {locId: 'roam'},
  connection: {realmId: '5', realmEpoch: 3, wireEpoch: 7, initLoadGen: 2, locSeq: 4},
  player: {x: 1, y: 0, z: 1, grounded: true, swimming: false, inVehicle: false, speed: 0}};

function fakeRuntime(overrides = {}) {
  const events = [];
  return {
    events,
    readStatus: async () => status,
    readStand: async id => ({ok: true, found: true, target: {id, x: 1, y: 0, z: 1},
      nearestPoint: {x: 1, z: 1}, radius: 2, stand: {x: 1, y: 0, z: 1, source: 'walkStand', pathReachableFromPlayer: true},
      tpCheck: {canInteract: true, blockReason: null}}),
    teleport: async point => { events.push(`tp:${point.x},${point.z}`); return {ok: true}; },
    alignFacing: async () => { events.push('face'); return {ok: true, status: 'verified'}; },
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:desk_1', options: [{id: 'duty'}, {id: 'salary'}]}}),
    readEntities: async () => ({ok: true, interactables: [
      {id: 'desk_1', kind: 'policedesk', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1}]}),
    readSceneDom: async () => ({ok: true, panelIds: [], viewport: {cssW: 800, cssH: 400}, panelCloseRect: null,
      bagViews: [], itemGrids: []}),
    physicalPointFromRect: rect => ({ok: true, x: rect.x + 1, y: rect.y + 1}),
    tapPhysical: async (x, y) => { events.push(`tap:${x},${y}`); return {delivered: true}; },
    tapSceneInteract: async (optionId, opts) => { events.push(`interact:${optionId}:${opts.menuId}`); return {delivered: true}; },
    ...overrides,
  };
}

test('preparePoliceDesk returns the live desk with its product menu', async () => {
  const runtime = fakeRuntime();
  const result = await preparePoliceDesk(runtime, {timeoutMs: 0});
  assert.equal(result.ok, true);
  assert.equal(result.desk.id, 'desk_1');
  assert.equal(result.menu.options[0].id, 'duty');
});

test('preparePoliceDesk falls back across candidates and fails closed when none match', async () => {
  let calls = 0;
  const runtime = fakeRuntime({
    readEntities: async () => ({ok: true, interactables: [
      {id: 'desk_a', kind: 'policedesk', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1},
      {id: 'desk_b', kind: 'policedesk', enabled: true, hidden: false, x: 2, y: 0, z: 2, dist2d: 2}]}),
    readUi: async () => {
      calls += 1;
      return calls === 1
        ? {ok: true, hudMenu: {id: 'inter:desk_a', options: [{id: 'speak'}]}}
        : {ok: true, hudMenu: {id: 'inter:desk_b', options: [{id: 'duty'}]}};
    },
  });
  const result = await preparePoliceDesk(runtime, {timeoutMs: 0});
  assert.equal(result.ok, true);
  assert.equal(result.desk.id, 'desk_b');
  assert.equal(result.tried.length, 1);

  const empty = await preparePoliceDesk(fakeRuntime({readEntities: async () => ({ok: true, interactables: []})}));
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'live-police-desk-unavailable');
});

test('tapRect refuses missing rects and undelivered touches', async () => {
  const runtime = fakeRuntime();
  assert.equal((await tapRect(runtime, null, {cssW: 800, cssH: 400})).reason, 'rect-unavailable');
  const undelivered = fakeRuntime({tapPhysical: async () => ({delivered: false})});
  const res = await tapRect(undelivered, {x: 1, y: 1, w: 10, h: 10}, {cssW: 800, cssH: 400});
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'touch-not-delivered');
});

test('waitPanels reports present ids and times out with the last snapshot', async () => {
  const runtime = fakeRuntime({readSceneDom: async () => ({ok: true, panelIds: ['policeEquip']})});
  const hit = await waitPanels(runtime, ['policeEquip', 'policeDuty'], {timeoutMs: 0});
  assert.equal(hit.ok, true);
  assert.deepEqual(hit.present, ['policeEquip']);
  const miss = await waitPanels(fakeRuntime(), ['policeDuty'], {timeoutMs: 0});
  assert.equal(miss.ok, false);
});

test('closePanel is a no-op when absent and fails closed without a close control', async () => {
  const runtime = fakeRuntime();
  assert.equal((await closePanel(runtime, 'policeDuty')).already, true);
  const stuck = fakeRuntime({readSceneDom: async () => ({ok: true, panelIds: ['policeDuty'], panelCloseRect: null})});
  const res = await closePanel(stuck, 'policeDuty', {timeoutMs: 0});
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'panel-close-control-unavailable');
});

test('countFilledSlots reads one projected grid kind and returns null when absent', () => {
  const dom = {ok: true, itemGrids: [{kind: 'bag', slots: [{state: 'filled'}, {state: 'empty'}, {state: 'filled'}]}]};
  assert.equal(countFilledSlots(dom, 'bag'), 2);
  assert.equal(countFilledSlots(dom, 'container'), null);
});

function botBribeRuntime({offerId = 'bot:5', amountText = '$12,000', qaOk = true} = {}) {
  let opened = false;
  let accepted = false;
  const runtime = fakeRuntime({
    readUi: async () => ({ok: true, hudMenu: {id: 'inter:cuffed_5', options: [{id: 'bribe', blocked: false}]}}),
    tapSceneInteract: async () => { opened = true; return {delivered: true}; },
    readSceneDom: async () => ({ok: true, viewport: {cssW: 800, cssH: 400},
      bribeOffers: {offers: opened && !accepted ? [{offerId, amountText, acceptDisabled: false, acceptRect: {x: 1, y: 1, w: 2, h: 2}}] : []}}),
    tapPhysical: async () => { accepted = true; return {delivered: true}; },
    readEntities: async () => ({ok: qaOk, interactables: []}),
    waitFor: async probe => { const sample = await probe(); return {ok: sample.ok === true, status: sample}; },
  });
  return {runtime, wasAccepted: () => accepted};
}

test('acceptBotBribe requires the same target and checks the observed outcome', async () => {
  const sim = botBribeRuntime();
  const result = await acceptBotBribe(sim.runtime, {targetId: 'cuffed_5'});
  assert.equal(result.ok, true);
  assert.equal(result.amount, 12_000);
  assert.equal(sim.wasAccepted(), true);

  const wrong = botBribeRuntime({offerId: 'bot:6'});
  assert.equal((await acceptBotBribe(wrong.runtime, {targetId: 'cuffed_5'})).reason, 'bribe-offer-target-mismatch');
  assert.equal(wrong.wasAccepted(), false);

  const unknown = botBribeRuntime({qaOk: false});
  assert.equal((await acceptBotBribe(unknown.runtime, {targetId: 'cuffed_5'})).status, 'oracle-invalid');
});

test('sampleDutyEarnings records whether duty ended when the dialog is absent', async () => {
  const runtime = fakeRuntime({readStatus: async () => ({ok: true, player: {identity: 'civilian'}})});
  const result = await sampleDutyEarnings(runtime, {timeoutMs: 0});
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'duty-ended-without-confirmation');
  assert.equal(result.evidence.identity, 'civilian');
  assert.deepEqual(result.evidence.domPanels, []);
});
