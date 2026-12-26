import {test} from 'node:test';
import assert from 'node:assert/strict';
import {HUD_DOM_READ_EXPRESSION, projectHudDom} from './scene-dom.mjs';

test('projectHudDom keeps bounded controls/weaponSlots/interact option parsing and drops unknown fields', () => {
  const raw = {
    ok: true, url: 'https://rn-ui.local/index.html?mobile=1', origin: 'https://rn-ui.local', title: 'RED NAME',
    readyState: 'complete', viewport: {cssW: 891, cssH: 405, dpr: 2.6667}, secret: 'drop',
    bagButton: {ariaLabel: 'TAB', disabled: false, rect: {x: 40, y: 300, w: 50, h: 50}, visible: true},
    controls: [{id: 'fire', mode: 'mask', ariaLabel: '戴面具', pressed: null, disabled: false,
      className: 'ctl round field-glyph', rect: {x: 100, y: 200, w: 80, h: 80}, visible: true, extra: 'drop'}],
    weaponSlots: [{slot: '0', locked: true, empty: true, selected: false, rect: {x: 10, y: 10, w: 40, h: 40}, visible: true}],
    action: {present: true, visible: true, on: true, error: false, supply: false, label: '正在戴上面具'},
    buffs: [{className: 'buff-chip role', ariaLabel: '普通游客', title: '普通游客'}],
    tacticalAction: {present: true, hidden: true, role: null, ariaLabel: '投降', disabled: false},
    interactItems: [{optionId: '["inter:exit_west","use",null]', state: 'use', busy: false,
      ariaLabel: '撤离区 离开', rect: {x: 5, y: 6, w: 70, h: 30}, visible: true}],
    hintCard: {present: false, visible: false, buttons: []},
    panelIds: ['hintCard'], toasts: ['戴面具需要按住约 0.4 秒，已取消'],
  };
  const out = projectHudDom(raw);
  assert.equal(out.ok, true);
  assert.equal(out.controls[0].id, 'fire');
  assert.deepEqual(out.bagButton, {ariaLabel: 'TAB', disabled: false, rect: {x: 40, y: 300, w: 50, h: 50}, visible: true});
  assert.equal(out.controls[0].mode, 'mask');
  assert.equal(out.weaponSlots[0].locked, true);
  assert.equal(out.action.on, true);
  assert.deepEqual(out.toasts, ['戴面具需要按住约 0.4 秒，已取消']);
  assert.deepEqual(out.interactItems[0], {
    optionId: '["inter:exit_west","use",null]', menuId: 'inter:exit_west', option: 'use', targetId: null,
    state: 'use', busy: false, ariaLabel: '撤离区 离开', rect: {x: 5, y: 6, w: 70, h: 30}, visible: true,
  });
  assert.equal(JSON.stringify(out).includes('drop'), false);
  assert.equal(JSON.stringify(out).includes('secret'), false);
  assert.equal(projectHudDom({ok: false, reason: 'off'}).ok, false);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-tctl="bag"/);
  assert.match(HUD_DOM_READ_EXPRESSION, /text: clean\(b.textContent, 40\)/);
});

test('projectHudDom keeps police death overlay and arrest bribe submit geometry', () => {
  const out = projectHudDom({ok: true,
    downedOverlay: {present: true, cause: 'death', buttons: [
      {kind: 'primary', disabled: false, rect: {x: 10, y: 20, w: 80, h: 30}, secret: 'drop'},
    ]},
    arrestBribe: {present: true, mode: 'bribe-ready', submitDisabled: false,
      submitRect: {x: 40, y: 50, w: 90, h: 28}, deposit: 999},
  });
  assert.equal(out.downedOverlay.present, true);
  assert.equal(out.downedOverlay.cause, 'death');
  assert.equal(out.downedOverlay.buttons[0].kind, 'primary');
  assert.equal(out.arrestBribe.submitRect.w, 90);
  assert.equal(JSON.stringify(out).includes('drop'), false);
  assert.equal(JSON.stringify(out).includes('999'), false);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-rn-component="downed-overlay"/);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-arrest-action="submit"/);
});

test('projectHudDom tolerates malformed rects and missing arrays', () => {
  const out = projectHudDom({ok: true, viewport: {cssW: 0, cssH: -1, dpr: 1}, controls: [{id: 'fire', rect: {x: 1, w: 0}}], weaponSlots: null});
  assert.equal(out.ok, true);
  assert.equal(out.controls[0].rect, null);
  assert.deepEqual(out.weaponSlots, []);
  assert.equal(out.viewport.cssW, 0);
  assert.equal(out.hintCard.present, false);
});

test('projectHudDom keeps bounded item-grid, revealed-slot and bag-capacity semantics', () => {
  const out = projectHudDom({ok: true,
    itemGrids: [{kind: 'container', variant: 'loot-box', empty: false,
      rect: {x: 10, y: 20, w: 300, h: 200}, secret: 'drop', slots: [
        {slot: '2', kind: 'bag', variant: 'loot', state: 'filled', selected: true, disabled: false,
          eligible: true, dim: false,
          reveal: 'open', label: '测试贵重物', count: '1', price: '',
          rect: {x: 30, y: 40, w: 50, h: 50}, visible: true, itemId: 'drop'},
        {state: 'empty', reveal: 'scan', rect: {x: 0, y: 0, w: 0, h: 0}},
      ]}],
    bagViews: [{mode: 'loot', readOnly: false, ratioText: '8/8', used: 8, capacity: 8,
      rect: {x: 5, y: 5, w: 500, h: 300}, openid: 'drop'}],
    currencyBalances: [{kind: 'cash', value: '$15,000', ariaLabel: '热钱 $15,000', raw: 'drop'}],
    tradeViews: [{kind: 'fence', panelId: 'fence', rect: {x: 20, y: 20, w: 400, h: 300},
      payoutVisible: true, payoutAmount: '$15,000', summary: [{label: '成交金额', value: '$15,000', emphasis: true}],
      slots: [{slot: '3', label: '贵重物', selected: true, price: '$15,000', count: '', rect: {x: 50, y: 60, w: 40, h: 40}, visible: true}],
      primaryButton: {disabled: false, label: '完成交易 $15,000', rect: {x: 200, y: 200, w: 100, h: 30}}}],
  });
  assert.equal(out.itemGrids[0].kind, 'container');
  assert.equal(out.itemGrids[0].slots[0].reveal, 'open');
  assert.equal(out.itemGrids[0].slots[0].selected, true);
  assert.equal(out.itemGrids[0].slots[0].eligible, true);
  assert.equal(out.itemGrids[0].slots[0].rect.w, 50);
  assert.equal(out.itemGrids[0].slots[1].rect, null);
  assert.deepEqual(out.bagViews[0], {
    mode: 'loot', readOnly: false, ratioText: '8/8', used: 8, capacity: 8,
    rect: {x: 5, y: 5, w: 500, h: 300}, takeAllRect: null, takeAllDisabled: null,
  });
  assert.deepEqual(out.currencyBalances, [{kind: 'cash', value: '$15,000', ariaLabel: '热钱 $15,000'}]);
  assert.equal(out.tradeViews[0].kind, 'fence');
  assert.equal(out.tradeViews[0].payoutVisible, true);
  assert.equal(out.tradeViews[0].slots[0].selected, true);
  assert.equal(out.tradeViews[0].primaryButton.disabled, false);
  const json = JSON.stringify(out);
  assert.equal(json.includes('itemId'), false);
  assert.equal(json.includes('secret'), false);
  assert.equal(json.includes('openid'), false);
});

test('projectHudDom treats absent or malformed inventory projections as unavailable', () => {
  const out = projectHudDom({ok: true, itemGrids: [null, {kind: 4, slots: [{state: 'unknown', reveal: 'unknown', label: {x: 1}}]}],
    bagViews: [{used: -1, capacity: '8', mode: 'x'.repeat(80)}], currencyBalances: null, tradeViews: [null]});
  assert.deepEqual(out.itemGrids[1].slots[0], {
    slot: null, kind: null, variant: null, state: null, selected: false, disabled: false, eligible: false, dim: false,
    reveal: null, label: '', count: '', price: '', rect: null, visible: false,
  });
  assert.deepEqual(out.bagViews[0], {
    mode: 'x'.repeat(24), readOnly: false, ratioText: '', used: null, capacity: null, rect: null,
    takeAllRect: null, takeAllDisabled: null,
  });
  assert.deepEqual(out.currencyBalances, []);
  assert.deepEqual(out.tradeViews[0], {kind: null, panelId: null, rect: null, payoutVisible: false, payoutAmount: '',
    summary: [], slots: [], primaryButton: null});
});

test('mobile fence and smuggler trade views project slots, cash-zone state, and primary action without changing PC shape', () => {
  assert.doesNotThrow(() => new Function(`return ${HUD_DOM_READ_EXPRESSION}`));
  assert.match(HUD_DOM_READ_EXPRESSION, /\[data-rn-component="fence-trade-view"\]/);
  assert.match(HUD_DOM_READ_EXPRESSION, /\[data-rn-component="smuggler-trade-view"\]/);
  assert.match(HUD_DOM_READ_EXPRESSION, /\[data-trade-action="primary"\]/);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-cash-zone-state/);

  const out = projectHudDom({ok: true, tradeViews: [
    {kind: 'fence', mobile: true, panelId: 'fence', rect: {x: 10, y: 10, w: 500, h: 300},
      payoutVisible: true, payoutAmount: '$15,000',
      cashZone: {visible: true, state: 'is-protected', title: '货款待领取', amount: '$15,000', badge: '待领取', detail: '前往现金区', owner: 'drop'},
      summary: [{label: '成交金额', value: '$15,000', emphasis: true}],
      slots: [{slot: 'item-key-1', side: 'bag', state: 'filled', label: '贵重物', selected: true,
        price: '$15,000', count: '1', disabled: false, unsellable: false, inBatch: false,
        rect: {x: 20, y: 30, w: 60, h: 60}, visible: true}],
      primaryButton: {disabled: false, label: '完成交易', rect: {x: 100, y: 250, w: 120, h: 40}}},
    {kind: 'smuggler', mobile: true, panelId: 'smuggler', rect: {x: 20, y: 20, w: 500, h: 300},
      payoutVisible: false, payoutAmount: '', cashZone: null,
      hand: {hasCargo: true, included: true, selected: true, disabled: false, title: '手持大件', subtitle: '已加入本批', badge: '待交付', visible: true},
      queue: {visible: true, label: '待结排队', value: '珠宝箱 ×1', rawId: 'drop'},
      slots: [{slot: 'cargo-slot-2', side: 'vehicle', state: 'drop-ready', label: '可装入', selected: false,
        price: '', count: '', disabled: false, unsellable: false, inBatch: false, visible: true}],
      primaryButton: {disabled: true, label: '确认成交', rect: {x: 200, y: 250, w: 120, h: 40}}},
    {kind: 'fence', panelId: 'pc-fence', rect: {x: 1, y: 1, w: 100, h: 100},
      payoutVisible: true, payoutAmount: '$9', summary: [], slots: [],
      primaryButton: {disabled: false, label: '旧 PC 按钮', rect: {x: 5, y: 5, w: 20, h: 20}}},
  ]});

  assert.deepEqual(out.tradeViews[0].cashZone, {visible: true, state: 'is-protected', title: '货款待领取',
    amount: '$15,000', badge: '待领取', splitText: '', detail: '前往现金区'});
  assert.equal(out.tradeViews[0].payoutVisible, true);
  assert.equal(out.tradeViews[0].payoutAmount, '$15,000');
  assert.deepEqual(out.tradeViews[0].slots[0], {slot: 'item-key-1', label: '贵重物', selected: true,
    price: '$15,000', count: '1', rect: {x: 20, y: 30, w: 60, h: 60}, visible: true,
    side: 'bag', state: 'filled', disabled: false, unsellable: false, inBatch: false});
  assert.equal(out.tradeViews[0].primaryButton.disabled, false);
  assert.equal(out.tradeViews[0].primaryButton.label, '完成交易');
  assert.deepEqual(out.tradeViews[1].hand, {hasCargo: true, included: true, selected: true, disabled: false,
    title: '手持大件', subtitle: '已加入本批', badge: '待交付', rect: null, visible: true});
  assert.deepEqual(out.tradeViews[1].queue, {visible: true, label: '待结排队', value: '珠宝箱 ×1'});
  assert.equal(out.tradeViews[1].slots[0].state, 'drop-ready');
  assert.equal(out.tradeViews[1].primaryButton.disabled, true);
  assert.deepEqual(out.tradeViews[2], {kind: 'fence', panelId: 'pc-fence', rect: {x: 1, y: 1, w: 100, h: 100},
    payoutVisible: true, payoutAmount: '$9', summary: [], slots: [],
    primaryButton: {disabled: false, label: '旧 PC 按钮', rect: {x: 5, y: 5, w: 20, h: 20}}});
  const json = JSON.stringify(out.tradeViews);
  assert.equal(json.includes('owner'), false);
  assert.equal(json.includes('rawId'), false);
});

test('projectHudDom keeps bounded gang-land hub/pyramid/chat ids', () => {
  assert.match(HUD_DOM_READ_EXPRESSION, /data-rn-component="gang-hub-view"/);
  assert.match(HUD_DOM_READ_EXPRESSION, /field-notification:not\(\[hidden\]\)/);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-hud="field-notices"/);
  assert.match(HUD_DOM_READ_EXPRESSION, /let panelCloseRect = null/);
  assert.match(HUD_DOM_READ_EXPRESSION, /data-rn-component="pyramid-view"/);
  const out = projectHudDom({ok: true, gangLand: {
    hub: {present: true, mode: 'home', membersText: '1/100',
      stats: [{id: 'members', key: 'drop-label', value: '1/100'}],
      footer: [{id: 'edit', disabled: false, rect: {x: 1, y: 2, w: 10, h: 10}}],
      tabs: [{id: 'conflicts', selected: false, rect: {x: 2, y: 2, w: 20, h: 10}}]},
    pyramid: {present: true, currentTierId: 'drifter', nextStepPresent: true,
      tierIds: ['drifter', 'resident', 'settlement owner', 'district lord', 'Shadow Governor']},
    chat: {present: true, activeTab: 'clan', messageCount: 2, tabs: [{id: 'clan', selected: true}]},
  }});
  assert.equal(out.gangLand.hub.mode, 'home');
  assert.equal(out.gangLand.hub.membersText, '1/100');
  assert.equal(out.gangLand.pyramid.tierIds.length, 5);
  assert.equal(out.gangLand.chat.activeTab, 'clan');
  assert.equal(JSON.stringify(out).includes('drop-label'), true);
});

test('projectHudDom projects detention-notice remaining text', () => {
  assert.match(HUD_DOM_READ_EXPRESSION, /data-rn-component="detention-notice"/);
  assert.match(HUD_DOM_READ_EXPRESSION, /rn-detention-time/);
  const out = projectHudDom({ok: true, detentionNotice: {visible: true, phase: 'held', remainingText: '1:29 extra'}});
  assert.deepEqual(out.detentionNotice, {visible: true, phase: 'held', remainingText: '1:29 extra'});
  const hidden = projectHudDom({ok: true});
  assert.equal(hidden.detentionNotice.visible, false);
});

