/** Offline test for the product QA shop projection (no device). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {projectQaUi} from './qa-diag.mjs';

const rect = {x: 1, y: 2, w: 30, h: 10, cx: 16, cy: 7, devCx: 48, devCy: 21};

test('projectQaUi bounds shop offer ids/prices and drops unknown card fields', () => {
  const raw = {
    ok: true, panelsOpen: true, topPanel: 'shop',
    market: {open: true, cards: [
      {offer: 'pistol_mk1', state: 'available', price: '$213', text: '新手手枪', rect, secret: 'drop'},
      {offer: 'x'.repeat(120), state: null, price: null, text: 'y'.repeat(200), rect},
      {index: 7, offer: 'ammo_9', state: 'owned', price: '$90', text: '弹药', rect: null},
    ]},
  };
  const ui = projectQaUi(raw);
  assert.equal(ui.ok, true);
  assert.equal(ui.market.open, true);
  assert.equal(ui.market.cards.length, 3);
  assert.equal(ui.market.cards[0].offer, 'pistol_mk1');
  assert.equal(ui.market.cards[0].price, '$213');
  assert.equal(ui.market.cards[0].secret, undefined);
  assert.equal(ui.market.cards[1].offer.length, 64);
  assert.equal(ui.market.cards[1].text.length, 80);
  assert.equal(ui.market.cards[2].index, 7);
  assert.equal(ui.market.cards[2].rect, null);
  assert.equal(JSON.stringify(ui).includes('secret'), false);
  assert.equal(projectQaUi({ok: true, market: null}).market, null);
});
