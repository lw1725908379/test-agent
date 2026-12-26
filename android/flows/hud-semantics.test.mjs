import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateIdentity, classifyHudSemantics, evaluateHudIdentity, evaluateMaskUpActive, isActionIdle,
  evaluateHudActionDom, findHintCardPrimary, findControl, findInteractItem,
} from './hud-semantics.mjs';

const status = (identity, extra = {}) => ({ok: true, scene: {locId: 'roam'}, player: {identity, ...extra}});

test('evaluateIdentity reads authoritative QA player.identity', () => {
  assert.equal(evaluateIdentity(status('civilian'), 'civilian', {sceneId: 'roam'}).ok, true);
  const bad = evaluateIdentity(status('criminal'), 'civilian', {sceneId: 'roam'});
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 'biz-fail');
  assert.equal(evaluateIdentity(status(null), 'civilian').status, 'oracle-invalid');
  assert.ok(evaluateIdentity(status('civilian'), 'civilian', {sceneId: 'motel'}).reasons.includes('scene-mismatch'));
});

const dom = (controls, weaponSlots, tactical = {}) => ({ok: true, controls, weaponSlots, tacticalAction: tactical, buffs: []});
const fire = mode => ({id: 'fire', mode, rect: {x: 1, y: 1, w: 40, h: 40}, visible: true, disabled: false});
const slots = locked => [{locked, empty: true, selected: false}, {locked, empty: true, selected: false}];

test('classifyHudSemantics maps fire mode / weapon locks / tactical role', () => {
  const civ = classifyHudSemantics(dom([fire('mask')], slots(true), {present: true, hidden: true}));
  assert.equal(civ.ok, true);
  assert.equal(civ.signal, 'civilian');
  assert.equal(civ.fireMode, 'mask');
  assert.equal(civ.weaponSlots.allLocked, true);
  const crim = classifyHudSemantics(dom([fire('fire')], slots(false), {present: true, hidden: false, role: 'crim'}));
  assert.equal(crim.signal, 'criminal');
  assert.equal(crim.weaponSlots.allLocked, false);
  const cop = classifyHudSemantics(dom([fire('fire')], slots(false), {present: true, hidden: false, role: 'cop'}));
  assert.equal(cop.signal, 'police');
  const amb = classifyHudSemantics(dom([fire('drop')], slots(true)));
  assert.equal(amb.ok, true);
  assert.equal(amb.signal, 'civilian');
  const missing = classifyHudSemantics(dom([], []));
  assert.equal(missing.ok, false);
});

test('evaluateHudIdentity agrees with expected identity and fails closed on ambiguous DOM', () => {
  const civ = evaluateHudIdentity(dom([fire('mask')], slots(true)), 'civilian');
  assert.equal(civ.ok, true);
  const wrong = evaluateHudIdentity(dom([fire('fire')], slots(false), {present: true, hidden: false, role: 'crim'}), 'civilian');
  assert.equal(wrong.ok, false);
  assert.equal(wrong.status, 'biz-fail');
  assert.equal(evaluateHudIdentity({ok: false, reason: 'off'}, 'civilian').status, 'oracle-invalid');
});

test('maskUp action helpers require active kind maskUp and minimum duration', () => {
  const ui = {ok: true, action: {active: true, kind: 'maskUp', t: 0.4, dur: 3, progress: 0.13}};
  const up = evaluateMaskUpActive(ui);
  assert.equal(up.ok, true);
  assert.equal(up.action.kind, 'maskUp');
  assert.equal(evaluateMaskUpActive({ok: true, action: {active: true, kind: 'maskUp', dur: 1}}).ok, false);
  assert.equal(evaluateMaskUpActive({ok: true, action: {active: true, kind: 'search', dur: 3}}).ok, false);
  assert.equal(isActionIdle({ok: true, action: {active: false, kind: null}}), true);
  assert.equal(isActionIdle({ok: true, action: {active: true, kind: 'maskUp'}}), false);
  assert.equal(isActionIdle({ok: true, action: null}), null);
});

test('HUD DOM helpers project action visibility, hint primary button, controls and interact rows', () => {
  assert.equal(evaluateHudActionDom({ok: true, action: {on: false}}, {expectOn: false}).ok, true);
  assert.equal(evaluateHudActionDom({ok: true, action: {on: true}}, {expectOn: false}).ok, false);
  const card = {ok: true, hintCard: {present: true, visible: true, buttons: [
    {kind: 'cancel', visible: true, disabled: false, rect: {x: 1, y: 1, w: 10, h: 10}},
    {kind: 'primary', visible: true, disabled: false, rect: {x: 2, y: 2, w: 10, h: 10}, bgColor: 'rgb(207, 0, 50)'},
  ]}};
  assert.equal(findHintCardPrimary(card).kind, 'primary');
  assert.equal(findControl(dom([fire('mask')], slots(true)), 'fire').mode, 'mask');
  const item = {ok: true, interactItems: [{optionId: '["inter:x","use",null]', option: 'use', visible: true, rect: {x: 1, y: 1, w: 5, h: 5}}]};
  assert.equal(findInteractItem(item, {optionId: 'use'}).option, 'use');
});
