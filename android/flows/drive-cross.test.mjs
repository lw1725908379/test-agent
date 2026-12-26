/** Offline gate for the product-state crossing verdict (no device/QA calls). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {CROSS_DEFAULTS, crossHoldCommand, evaluateCrossOutcome} from './drive-cross.mjs';

const ui = () => ({panelsOpen: false, dialogue: {open: false}});

test('crossing verdict uses authoritative guide state, not position', () => {
  const before = {guide: {step: 'enter_miami', done: ['rent_and_board']}, player: {inVehicle: true}};
  assert.equal(evaluateCrossOutcome({status: before, ui: ui()}).ok, false);
  assert.equal(evaluateCrossOutcome({status: before, ui: ui()}).reason, 'biz-fail: crossing-not-observed');
  const done = {...before, guide: {step: 'become_criminal', done: ['rent_and_board', 'enter_miami']}};
  const win = evaluateCrossOutcome({status: done, ui: ui()});
  assert.equal(win.ok, true);
  assert.equal(win.terminal, 'crossing-observed');
  assert.deepEqual(win.evidence.guideDone, ['rent_and_board', 'enter_miami']);
  // city_enter -> enter_miami compatibility (guide.ts:292), and activeStep advance.
  assert.equal(evaluateCrossOutcome({status: {...before, guide: {step: null, done: ['city_enter']}}}).ok, true);
  assert.equal(evaluateCrossOutcome({status: {...before, guide: {step: 'become_criminal', done: []}}}).ok, true);
});

test('realm-map pins are DOM fallback only; malformed state fails closed', () => {
  const empty = {guide: {step: 'enter_miami', done: []}, player: {inVehicle: true}};
  assert.equal(evaluateCrossOutcome({status: empty, pinCount: 3}).terminal, 'realm-map-observed');
  assert.equal(evaluateCrossOutcome({status: empty, pinCount: 0}).ok, false);
  assert.equal(evaluateCrossOutcome({status: empty, pinCount: -5}).ok, false);
  assert.equal(evaluateCrossOutcome({status: null}).ok, false);
  assert.deepEqual(evaluateCrossOutcome().evidence.guideDone, []);
});

test('PC holdKeyUntil("w") equivalent is a bounded continuous throttle command', () => {
  assert.deepEqual(crossHoldCommand(), {dir: 0, throttle: true, brake: false});
  assert.ok(CROSS_DEFAULTS.maxPolls * CROSS_DEFAULTS.pollMs >= 78000,
    'bounds cover the ~78s roam load seen by the PC spec');
});

test('realm-map (hybrid-shell) product state is authoritative when guide is empty', () => {
  const shell = {player: null, guide: {step: null, done: []}};
  const win = evaluateCrossOutcome({status: shell, ui: {panelsOpen: true}, hostKind: 'hybrid-shell'});
  assert.equal(win.ok, true);
  assert.equal(win.terminal, 'realm-map-observed');
  assert.equal(win.evidence.hostKind, 'hybrid-shell');
  assert.equal(evaluateCrossOutcome({status: shell, ui: {panelsOpen: false}, hostKind: 'hybrid-shell'}).ok, false);
  assert.equal(evaluateCrossOutcome({status: shell, ui: {panelsOpen: true}, hostKind: 'hybrid-scene'}).ok, false);
});
