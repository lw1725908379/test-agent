/**
 * Offline tests for flows/parking-terminal.mjs: QA-state-first terminal,
 * semantic menu/vehicle oracles, runtime defId tracking and fail-closed outcome.
 * Pure mocks only; no device, network or display-text assertions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateParkingTerminals, evaluateParkingMenu, evaluatePlayerVehicle,
  evaluateParkingOutcome, runParkingTerminalStage, buildInteractionStandCandidates,
  menuTargetsTerminal,
} from './parking-terminal.mjs';

const term = (id, dist2d = 5, canInteractNow = true) => ({
  id, kind: 'terminal', label: '停车终端', enabled: true, hidden: false,
  canInteractNow, x: 133, z: 288, y: 1.48, radius: 2.8, dist2d, blockReason: null,
});
const entities = (over = {}) => ({ok: true, locId: 'motel', counts: {vehicles: 0},
  playerPos: {x: 112.2, y: 2.08, z: 279.1, grounded: true},
  interactables: [term('motel_parking'), term('motel_parking_1', 9, false)],
  vehicles: [], ...over});
const ui = (over = {}) => ({ok: true, panelsOpen: false, dialogue: {open: false},
  hudMenu: {id: 'inter:motel_parking', title: '停车终端', selectedIndex: 0,
    options: [{index: 0, id: 'summon', text: '召唤车辆', blocked: null},
      {index: 1, id: 'garage', text: '车库', blocked: null}]}, ...over});
const status = done => ({ok: true, player: {inVehicle: false}, guide: {done}});
const car = (id, uid, defId) => ({id, uid, defId, owner: 'player', mine: true, x: 150, z: 286});

test('terminal/menu/vehicle oracles use semantic ids and runtime defId only', () => {
  const t = evaluateParkingTerminals(entities());
  assert.equal(t.ok, true);
  assert.equal(t.selected.id, 'motel_parking');
  assert.equal(t.candidates.length, 2);
  assert.equal(evaluateParkingTerminals({ok: false}).reason, 'oracle-invalid: qa-entities-unexposed');
  assert.equal(evaluateParkingTerminals(entities({interactables: []})).reason,
    'data-precondition: parking-terminal-unavailable');
  const m = evaluateParkingMenu(ui());
  assert.equal(m.spawnOption, 'summon');
  assert.equal(m.menuId, 'inter:motel_parking');
  assert.equal(evaluateParkingMenu(ui({hudMenu: null})).reason, 'data-precondition: parking-menu-unavailable');
  const v = evaluatePlayerVehicle({before: entities(), after: entities({vehicles: [car('15', 'vaeo8x4', 'valkyra')]})});
  assert.equal(v.ok, true);
  assert.equal(v.defId, 'valkyra');
  assert.equal(v.added, true);
  assert.equal(evaluatePlayerVehicle({before: entities(), after: entities()}).reason,
    'biz-fail: player-vehicle-not-observed');
  assert.equal(evaluatePlayerVehicle({before: entities(), after: entities({vehicles: [{id:'9',defId:'rental',owner:'npc'}]})}).ok, false);
});

test('interaction stand candidates stay strictly inside the product radius, best-first', () => {
  const t = term('motel_parking');
  const stands = buildInteractionStandCandidates(t, {x: 112.2, y: 2.08, z: 279.1});
  assert.ok(stands.length >= 3);
  assert.ok(stands.every(s => Math.hypot(s.x - t.x, s.z - t.z) < t.radius));
  assert.ok(stands.every(s => s.score >= 0));
  assert.deepEqual([...stands].sort((a, b) => a.score - b.score).map(s => s.score), stands.map(s => s.score));
  assert.equal(buildInteractionStandCandidates({...t, radius: null}, {x: 1, z: 2}).length, 0);
  assert.equal(buildInteractionStandCandidates(t, null).length, 0);
});

test('outcome requires terminal, menu, action, runtime vehicle and clean side effects', () => {
  const base = {beforeStatus: status([]), afterStatus: status(['unlock_pistol']), afterUi: ui(),
    terminalReached: true, menuObserved: true, action: 'summon',
    vehicle: evaluatePlayerVehicle({before: entities(), after: entities({vehicles: [car('15','u1','rental')]})})};
  assert.equal(evaluateParkingOutcome(base).ok, true);
  assert.equal(evaluateParkingOutcome({...base, afterUi: ui({panelsOpen: true})}).reason,
    'biz-fail: unexpected-side-effects');
  assert.equal(evaluateParkingOutcome({...base, action: null}).reason,
    'input-invalid: parking-action-unverified');
  assert.equal(evaluateParkingOutcome({...base, terminalReached: false}).reason,
    'data-precondition: parking-terminal-unreachable');
  assert.equal(evaluateParkingOutcome({...base, beforeStatus: status(['prison_talk']), afterStatus: status([])}).reason,
    'oracle-invalid: task-state-regressed');
});

test('QA-first stage summons a runtime vehicle and never hardcodes rental', async () => {
  let view = entities(), spawned = false;
  const records = [], actions = [];
  const result = await runParkingTerminalStage({
    readUi: async () => ui(),
    readStatus: async () => status(['unlock_pistol']),
    readEntities: async () => spawned ? entities({vehicles: [car('15','vaeo8x4','valkyra')]}) : view,
    walkToTerminal: async () => ({ok: true, via: 'qa-walk'}),
    overlay: {act: async payload => { actions.push(payload); spawned = true; return {sent: true}; }},
    record: async e => records.push(e),
    sleep: async () => {},
    options: {maxPolls: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'player-vehicle-observed');
  assert.equal(result.evidence.vehicleDefId, 'valkyra');
  assert.deepEqual(actions, [{action: 'ctl.interact', args: {menu: 'inter:motel_parking', option: 'summon'}}]);
  assert.ok(records.some(e => e.stage === 'parking-action-requested'));
});

test('reuse branch takes no spawn action when a player car already exists', async () => {
  const existing = entities({vehicles: [car('2','u2','rental')]});
  const records = [];
  let actions = 0;
  const result = await runParkingTerminalStage({
    readUi: async () => ui({hudMenu: {id: 'inter:motel_parking', options: [{id: 'garage', blocked: null}]}}),
    readStatus: async () => status(['unlock_pistol']),
    readEntities: async () => existing,
    walkToTerminal: async () => ({ok: true, via: 'qa-walk'}),
    overlay: {act: async () => { actions += 1; return {sent: true}; }},
    record: async e => records.push(e),
    sleep: async () => {},
    options: {maxPolls: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'existing-vehicle-reused');
  assert.equal(actions, 0);
  assert.ok(records.some(e => e.stage === 'parking-existing-vehicle-reused'));
});

test('fail closed on missing terminal, undelivered action and invalid adapters', async () => {
  const base = {readUi: async () => ui(), readStatus: async () => status([]),
    readEntities: async () => entities(), walkToTerminal: async () => ({ok: true}),
    overlay: {act: async () => ({sent: true})}, sleep: async () => {}, options: {maxPolls: 2}};
  const noTerminal = await runParkingTerminalStage({...base, readEntities: async () => entities({interactables: []})});
  assert.equal(noTerminal.reason, 'data-precondition: parking-terminal-unavailable');
  const badAction = await runParkingTerminalStage({...base, overlay: {act: async () => ({sent: false})}});
  assert.equal(badAction.reason, 'input-invalid: parking-action-not-delivered');
  const badWalk = await runParkingTerminalStage({...base, walkToTerminal: async () => ({ok: false, reason: 'data-precondition: parking-terminal-unreachable'})});
  assert.equal(badWalk.reason, 'data-precondition: parking-terminal-unreachable');
  await assert.rejects(runParkingTerminalStage({...base, overlay: null}), /env-block: parking-terminal-arguments-invalid/);
  await assert.rejects(runParkingTerminalStage({...base, options: {maxPolls: 999}}), /env-block: parking-terminal-options-invalid/);
});

test('live HUD menu must belong to the runtime terminal, not a nearby interactable', () => {
  const m = evaluateParkingMenu(ui());
  assert.equal(menuTargetsTerminal(m, 'motel_parking'), true);
  assert.equal(menuTargetsTerminal(m, 'motel_parking_1'), false);
  const other = evaluateParkingMenu(ui({hudMenu: {id: 'inter:reef_cargo_supplier',
    options: [{index: 0, id: 'talk', blocked: null}]}}));
  assert.equal(menuTargetsTerminal(other, 'motel_parking'), false);
  assert.equal(menuTargetsTerminal(null, 'motel_parking'), false);
});

test('stage rejects a nearby menu, records mismatch and only acts on the terminal menu', async () => {
  const records = [], actions = [];
  const base = {
    readStatus: async () => status(['unlock_pistol']),
    readEntities: async () => entities(),
    walkToTerminal: async () => ({ok: true, via: 'qa-walk'}),
    overlay: {act: async payload => { actions.push(payload); return {sent: true}; }},
    record: async e => records.push(e), sleep: async () => {}, options: {maxPolls: 1},
  };
  const wrong = await runParkingTerminalStage({...base,
    readUi: async () => ui({hudMenu: {id: 'inter:reef_cargo_supplier',
      options: [{index: 0, id: 'talk', blocked: null}]}})});
  assert.equal(wrong.reason, 'data-precondition: parking-menu-unavailable');
  assert.equal(actions.length, 0);
  assert.ok(records.some(e => e.stage === 'parking-menu-mismatch' &&
    e.menuId === 'inter:reef_cargo_supplier' && e.targetId === 'motel_parking'));

  let reads = 0, spawned = false;
  const recovered = await runParkingTerminalStage({...base,
    readUi: async () => (reads++ < 2 ? ui({hudMenu: {id: 'inter:reef_cargo_supplier',
      options: [{index: 0, id: 'talk', blocked: null}]}}) : ui()),
    readEntities: async () => spawned ? entities({vehicles: [car('15','u1','rental')]}) : entities(),
    overlay: {act: async payload => { actions.push(payload); spawned = true; return {sent: true}; }}});
  assert.equal(recovered.ok, true);
  assert.deepEqual(actions, [{action: 'ctl.interact', args: {menu: 'inter:motel_parking', option: 'summon'}}]);
});

test('product bridge first, then one bounded DOM option click when the vehicle has not appeared', async () => {
  let spawned = false, clicks = 0;
  const records = [], actions = [];
  const ui = () => ({ok: true, panelsOpen: false, dialogue: {open: false},
    hudMenu: {id: 'inter:motel_parking', options: [{id: 'summon', blocked: null}, {id: 'garage', blocked: null}]}});
  const status = () => ({ok: true, player: {inVehicle: false}, guide: {done: ['unlock_pistol']}});
  const ents = () => ({ok: true, playerPos: {x: 112, y: 2.08, z: 279},
    interactables: [term('motel_parking')], vehicles: []});
  const result = await runParkingTerminalStage({
    readUi: async () => ui(), readStatus: async () => status(),
    readEntities: async () => spawned ? {...ents(), vehicles: [car('2', 'u2', 'rental')]} : ents(),
    walkToTerminal: async () => ({ok: true, via: 'qa-coordinate-walk'}),
    overlay: {act: async payload => { actions.push(payload); return {sent: true}; }},
    fallbackClick: async ({menu, option}) => {
      clicks += 1; spawned = true;
      assert.equal(menu, 'inter:motel_parking');
      assert.equal(option, 'summon');
      return {clicked: true, reason: null};
    },
    record: async e => records.push(e), sleep: async () => {}, options: {maxPolls: 6, fallbackClickAfterPolls: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'player-vehicle-observed');
  assert.deepEqual(actions, [{action: 'ctl.interact', args: {menu: 'inter:motel_parking', option: 'summon'}}]);
  assert.equal(clicks, 1, 'DOM fallback fires exactly once');
  assert.equal(records.filter(e => e.stage === 'parking-ui-click-fallback').length, 1);
  assert.equal(records.find(e => e.stage === 'parking-ui-click-fallback').clicked, true);
});
