/**
 * Offline tests for flows/vehicle-boarding.mjs: uid-first car re-resolution,
 * door approach policy, coordinate settle gate and authoritative inCar verdict.
 * Pure mocks only; no device, network or display-text assertions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePlayerCar, buildDoorApproach, evaluateCarSettled, evaluateBoardRange, evaluateBoardMenu,
  evaluateBoardingOutcome, runVehicleBoardingStage,
} from './vehicle-boarding.mjs';

const car = (over = {}) => ({id: '15', uid: 'vaeo8x4', defId: 'rental', owner: 'player', mine: true,
  x: 130, y: 1.48, z: 295, yaw: 1.57,
  door: {x: 129, z: 295}, body: [2, 1, 4], speed: 0, ...over});
const entities = (over = {}) => ({ok: true, locId: 'motel', playerPos: {x: 112, y: 2.08, z: 279},
  interactables: [], vehicles: [car()], ...over});
const status = (over = {}) => ({ok: true, guide: {done: ['prison_talk', 'lenny_talk', 'unlock_pistol']},
  player: {inVehicle: false, vehicleId: null, x: 128.5, y: 1.48, z: 295}, ...over});
const ui = () => ({ok: true, panelsOpen: false, dialogue: {open: false},
  hudMenu: {id: 'veh:15:door', options: [{id: 'enter', blocked: null}]}});

test('uid-first car resolution, door approach and settle gate', () => {
  const rebuilt = entities({vehicles: [car({id: '22', x: 130.1, z: 295.1, door: {x: 129.1, z: 295.1}})]});
  const pick = evaluatePlayerCar({before: entities(), after: rebuilt});
  assert.equal(pick.ok, true);
  assert.equal(pick.car.uid, 'vaeo8x4');
  assert.equal(pick.car.id, '22');
  const points = buildDoorApproach(car(), {x: 112, z: 279});
  assert.equal(points.ok, true);
  assert.ok(Math.hypot(points.approach.x - car().x, points.approach.z - car().z) >
    Math.hypot(points.entry.x - car().x, points.entry.z - car().z));
  assert.equal(buildDoorApproach(car({door: null}), {}).reason, 'oracle-invalid: vehicle-door-unexposed');
  assert.equal(evaluateCarSettled([{x: 150, z: 286}, {x: 150.4, z: 286.4}]).reason,
    'data-precondition: car-coordinates-unstable');
  assert.equal(evaluateCarSettled([{x: 150.4, z: 286.4}, {x: 150.4, z: 286.4}]).ok, true);
  assert.equal(evaluateCarSettled([]).ok, false);
  assert.equal(evaluateBoardRange(car(), {x: 128.5, z: 295}).ok, true);
  assert.equal(evaluateBoardRange(car(), {x: 120, z: 295}).reason, 'data-precondition: board-out-of-reach');
  assert.equal(evaluateBoardMenu(ui(), '15').ok, true);
  assert.equal(evaluateBoardMenu({hudMenu: {id: 'inter:lenny', options: []}}, '15').reason,
    'data-precondition: board-menu-unavailable');
});

test('outcome requires inVehicle and clean side effects; reuse is a pass', () => {
  const base = {beforeStatus: status(), afterStatus: status({player: {inVehicle: true, vehicleId: '15', x: 128.5, z: 295}}),
    afterUi: ui(), carReached: true, enterAction: 'enter', carUid: 'vaeo8x4'};
  assert.equal(evaluateBoardingOutcome(base).ok, true);
  assert.equal(evaluateBoardingOutcome({...base, afterStatus: status()}).reason, 'biz-fail: boarding-not-observed');
  assert.equal(evaluateBoardingOutcome({...base, enterAction: null}).reason, 'input-invalid: board-action-unverified');
  assert.equal(evaluateBoardingOutcome({...base, afterUi: {...ui(), panelsOpen: true}}).reason,
    'biz-fail: unexpected-side-effects');
  assert.equal(evaluateBoardingOutcome({beforeStatus: status({player: {inVehicle: true}}),
    afterStatus: status({player: {inVehicle: true}}), afterUi: ui(), carReached: false, enterAction: null}).ok, true);
});

test('QA-first boarding stage walks door, enters and observes inVehicle', async () => {
  let boarded = false;
  const actions = [], records = [];
  const result = await runVehicleBoardingStage({
    readUi: async () => ui(),
    readStatus: async () => status({player: {inVehicle: boarded, vehicleId: boarded ? '15' : null, x: 128.5, y: 1.48, z: 295}}),
    readEntities: async () => entities(),
    overlay: {act: async payload => { actions.push(payload); boarded = true; return {sent: true}; }},
    walkToDoor: async () => ({ok: true, via: 'qa-walk'}),
    faceDoor: async () => ({ok: true, boardDist: 1.5, ownMenu: true}),
    record: async e => records.push(e),
    sleep: async () => {},
    options: {maxPolls: 4, minSettleSamples: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'boarded');
  assert.equal(result.evidence.inVehicle, true);
  assert.deepEqual(actions, [{action: 'ctl.interact', args: {menu: 'veh:15:door', option: 'enter'}}]);
  assert.ok(records.some(e => e.stage === 'vehicle-door-planned'));
  assert.equal(result.steps.length, 2);
});

test('fail closed on missing door, unverified enter and unstable car', async () => {
  const base = {readUi: async () => ui(), readStatus: async () => status(),
    walkToDoor: async () => ({ok: true}), faceDoor: async () => ({ok: true}),
    overlay: {act: async () => ({sent: true})}, sleep: async () => {}, options: {maxPolls: 3, minSettleSamples: 2}};
  const noDoor = await runVehicleBoardingStage({...base, readEntities: async () => entities({vehicles: [car({door: null})]})});
  assert.equal(noDoor.reason, 'oracle-invalid: vehicle-door-unexposed');
  const badAction = await runVehicleBoardingStage({...base, readEntities: async () => entities(),
    overlay: {act: async () => ({sent: false})}});
  assert.equal(badAction.reason, 'input-invalid: board-action-not-delivered');
  await assert.rejects(runVehicleBoardingStage({...base, readEntities: null}), /env-block: vehicle-boarding-arguments-invalid/);
  await assert.rejects(runVehicleBoardingStage({...base, readEntities: async () => entities(), options: {maxPolls: 999}}),
    /env-block: vehicle-boarding-options-invalid/);
});
