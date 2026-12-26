/** Offline gate: idempotent state predicate + guard clauses for on-foot setup. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {ON_FOOT_ACTIONS, evaluateOnFootPrecondition, evaluateOnFootReadback} from './on-foot-precondition.mjs';

const status = (over = {}) => ({ok: true, host: {kind: 'hybrid-scene'},
  player: {present: true, inVehicle: false, x: 133.4, z: 287.7}, ui: {panelsOpen: false}, ...over});
const hud = {leaveVisible: true, leavePoint: {cxDev: 2253, cyDev: 581}};

test('oracle guard fails closed; no state guessing by host kind', () => {
  assert.equal(evaluateOnFootPrecondition(null).action, ON_FOOT_ACTIONS.BLOCK);
  assert.equal(evaluateOnFootPrecondition({ok: false}).action, ON_FOOT_ACTIONS.BLOCK);
  assert.equal(evaluateOnFootPrecondition({ok: true}).action, ON_FOOT_ACTIONS.BLOCK);
});

test('idempotent no-op is a state predicate, not a hardcoded realm-map branch', () => {
  for (const over of [
    {host: {kind: 'hybrid-shell'}, player: null},
    {host: {kind: 'hybrid-scene'}, player: {present: false}},
    {host: {kind: 'hybrid-shell'}, player: {present: true, inVehicle: false}},
    {host: {kind: 'hybrid-scene'}, player: {present: true, inVehicle: false}},
  ]) {
    const v = evaluateOnFootPrecondition(status(over));
    assert.equal(v.action, ON_FOOT_ACTIONS.NOOP, JSON.stringify(over));
    assert.equal(v.ok, true);
  }
});

test('occupied vehicle requires an observable HUD before any action', () => {
  const inCar = status({player: {present: true, inVehicle: true}});
  assert.equal(evaluateOnFootPrecondition(inCar).action, ON_FOOT_ACTIONS.WAIT_HUD);
  assert.equal(evaluateOnFootPrecondition(inCar, {hud: {leaveVisible: false}}).action, ON_FOOT_ACTIONS.WAIT_HUD);
  const ready = evaluateOnFootPrecondition(inCar, {hud});
  assert.equal(ready.action, ON_FOOT_ACTIONS.HOLD_LEAVE);
  assert.deepEqual(ready.evidence.leavePoint, {cxDev: 2253, cyDev: 581});
  assert.equal(ready.evidence.hostKind, 'hybrid-scene');
});

test('readback is a bounded product-state predicate', () => {
  assert.equal(evaluateOnFootReadback(status()).onFoot, true);
  assert.equal(evaluateOnFootReadback(status({player: {present: true, inVehicle: true}})).onFoot, false);
  const bad = evaluateOnFootReadback(null);
  assert.equal(bad.onFoot, false);
  assert.deepEqual(bad.reasons, ['oracle-invalid: qa-status-unavailable']);
});
