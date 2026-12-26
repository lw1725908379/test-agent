/** Offline tests for the anchor-tolerant interact menu gateway. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMenuOption, rowOptionId, matchInteractItem, resolveInteractChannel,
  INTERACT_ID_ATTRS} from './interact-menu.mjs';

const ui = (options = [{id: 'duty', blocked: null, hold: false}, {id: 'salary', blocked: '没有待领的执勤奖励'}]) =>
  ({ok: true, panelsOpen: false, hudMenu: {id: 'inter:policedesk', title: '警局前台', options}});
const dom = (items = []) => ({ok: true, viewport: {cssW: 792, cssH: 360}, interactItems: items});
const rect = {x: 100, y: 100, w: 200, h: 60, cx: 200, cy: 130};

test('menu model is authoritative: option state comes from hudMenu, never text', () => {
  const ok = evaluateMenuOption(ui(), {optionId: 'duty', menuId: 'inter:policedesk'});
  assert.equal(ok.ok, true);
  assert.equal(ok.hold, false);
  assert.equal(evaluateMenuOption(ui(), {optionId: 'salary'}).ok, false);
  assert.equal(evaluateMenuOption(ui(), {optionId: 'missing'}).reasons[0], 'option-unexposed:missing');
  assert.equal(evaluateMenuOption(null, {optionId: 'duty'}).status, 'oracle-invalid');
  assert.equal(evaluateMenuOption(ui(), {optionId: 'duty', menuId: 'inter:other'}).ok, false);
});

test('DOM redesign does not block: no row degrades to product command with drift evidence', () => {
  const out = resolveInteractChannel({ui: ui(), dom: dom([]), optionId: 'duty', preferTouch: true});
  assert.equal(out.ok, true);
  assert.equal(out.channel, 'product-command');
  assert.equal(out.menuId, 'inter:policedesk');
  assert.deepEqual(out.drift.seen, []);
  const missing = resolveInteractChannel({ui: ui(), dom: dom([]), optionId: 'nope'});
  assert.equal(missing.status, 'oracle-invalid');
});

test('rowOptionId accepts JSON arrays and all semantic attribute spellings', () => {
  assert.equal(rowOptionId({optionId: '["inter:policedesk","duty",null]'}), 'duty');
  assert.equal(rowOptionId({'data-option-id': 'salary'}), 'salary');
  assert.equal(rowOptionId({option: 'hide'}), 'hide');
  assert.equal(rowOptionId({}), null);
  assert.ok(INTERACT_ID_ATTRS.length >= 4);
});

test('semantic row matching ignores hidden/rectless rows and enables real touch', () => {
  const items = [
    {optionId: 'salary', rect, visible: true},
    {'data-option-id': 'duty', rect: null, visible: true},
    {optionId: '["inter:policedesk","duty",null]', rect, visible: true, menuId: 'inter:policedesk'},
  ];
  const m = matchInteractItem(dom(items), {optionId: 'duty', menuId: 'inter:policedesk'});
  assert.equal(m.optionId, 'duty');
  assert.equal(m.item.rect.cx, 200);
  assert.equal(m.drift.matchedBy, 'semantic-option-id');
  const out = resolveInteractChannel({ui: ui(), dom: dom(items), optionId: 'duty', preferTouch: true});
  assert.equal(out.channel, 'scene-touch');
  assert.equal(out.item, m.item);
});

test('hold option is exposed so callers can choose tap vs long press', () => {
  const out = resolveInteractChannel({ui: ui([{id: 'cash', hold: true, blocked: null}]), dom: dom([]), optionId: 'cash'});
  assert.equal(out.hold, true);
  assert.equal(out.channel, 'product-command');
});
