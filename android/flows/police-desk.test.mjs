/**
 * Offline tests for police-desk evaluators (RN-038..RN-044). No device, no
 * network: pure projections only, so every blocked/abnormal branch is covered
 * before the single-phone debug run.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBlockedDeskRow, evaluateBribeOffer, evaluateBribeRelease, evaluateChestBlock, evaluateDepositDebit,
  evaluateDeskMenu, evaluateDutyDialog, evaluateEquipPanel, evaluatePoliceDeath, evaluatePoliceDeathLoss,
  evaluateSalaryClaim, evaluateShiftIncome, nextBribeAmount, parseDutyEarnings, selectDownedPrimary, selectPoliceDesk,
} from './police-desk.mjs';

const desk = (id, blocked = null) => ({id, blocked});

test('selectPoliceDesk keeps only live enabled desks and orders by distance', () => {
  const entities = {ok: true, interactables: [
    {id: 'far', kind: 'policedesk', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 20},
    {id: 'near', kind: 'policedesk', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 2},
    {id: 'hidden', kind: 'policedesk', enabled: true, hidden: true, x: 1, y: 0, z: 1, dist2d: 0},
    {id: 'off', kind: 'policedesk', enabled: false, x: 1, y: 0, z: 1, dist2d: 0},
    {id: 'other', kind: 'city_cash', enabled: true, x: 1, y: 0, z: 1, dist2d: 0},
  ]};
  assert.equal(selectPoliceDesk(entities)?.id, 'near');
  assert.equal(selectPoliceDesk({ok: false}), null);
});

test('evaluateDeskMenu verifies start/end duty shape without matching text', () => {
  const civilian = {ok: true, hudMenu: {id: 'inter:desk', options: [desk('duty'), desk('salary', '没有待领的执勤奖励'), desk('speak')]}};
  assert.equal(evaluateDeskMenu(civilian, {expect: {duty: 'start'}}).ok, true);
  const startBlocked = evaluateDeskMenu({ok: true, hudMenu: {id: 'inter:desk', options: [desk('duty', '请先领完执勤奖励')]}},
    {expect: {duty: 'start'}});
  assert.equal(startBlocked.ok, false);
  assert.equal(startBlocked.reasons.includes('duty-blocked'), true);
  const police = {ok: true, hudMenu: {id: 'inter:desk', options: [desk('duty'), desk('equip'), desk('salary', '仅普通游客可用')]}};
  assert.equal(evaluateDeskMenu(police, {expect: {duty: 'end', equip: true, salary: false}}).ok, true);
  assert.equal(evaluateDeskMenu({ok: false}, {expect: {}}).status, 'oracle-invalid');
});

test('evaluateBlockedDeskRow requires blocked + no police panel opened', () => {
  const option = desk('speak', '拉美西斯不想和你说话！');
  assert.equal(evaluateBlockedDeskRow({option, panelsBefore: [], panelsAfter: []}).ok, true);
  assert.equal(evaluateBlockedDeskRow({option, panelsBefore: [], panelsAfter: ['policeEquip']}).reason,
    'blocked-row-opened-policeEquip');
  assert.equal(evaluateBlockedDeskRow({option: desk('duty')}).reason, 'desk-option-not-blocked');
  assert.equal(evaluateBlockedDeskRow({}).status, 'oracle-invalid');
});

test('evaluateEquipPanel finds a selectable card and enabled primary confirm', () => {
  const dom = {ok: true, policeEquip: {
    cards: [{preset: 'patrol', locked: false, selectRect: {x: 1, y: 1, w: 10, h: 10}},
      {preset: 'sergeant_1', locked: true, selectRect: null}],
    actions: [{kind: 'secondary', rect: {x: 1, y: 1, w: 5, h: 5}, disabled: false},
      {kind: 'primary', rect: {x: 2, y: 2, w: 20, h: 8}, disabled: false}],
  }};
  const ok = evaluateEquipPanel(dom);
  assert.equal(ok.ok, true);
  assert.equal(ok.card.preset, 'patrol');
  assert.equal(ok.confirm.kind, 'primary');
  assert.equal(evaluateEquipPanel(dom, {preset: 'sergeant_1'}).card.preset, 'patrol');
  const disabled = {ok: true, policeEquip: {cards: dom.policeEquip.cards,
    actions: [{kind: 'primary', rect: {x: 2, y: 2, w: 20, h: 8}, disabled: true}]}};
  assert.equal(evaluateEquipPanel(disabled).reasons.includes('equip-confirm-disabled'), true);
  assert.equal(evaluateEquipPanel({ok: true, policeEquip: null}).status, 'oracle-invalid');
});

test('evaluateDutyDialog requires both confirm and cancel touch targets', () => {
  const ok = evaluateDutyDialog({ok: true, policeDuty: {
    confirm: {disabled: false, rect: {x: 1, y: 1, w: 10, h: 10}},
    cancel: {disabled: false, rect: {x: 2, y: 2, w: 10, h: 10}}, earningsText: '$15,000',
  }});
  assert.equal(ok.ok, true);
  assert.equal(evaluateDutyDialog({ok: true, policeDuty: {confirm: {rect: {x: 1, y: 1, w: 5, h: 5}}}}).reason,
    'duty-cancel-unexposed');
  assert.equal(evaluateDutyDialog({ok: true, policeDuty: {
    confirm: {disabled: true, rect: {x: 1, y: 1, w: 5, h: 5}}, cancel: {rect: {x: 2, y: 2, w: 5, h: 5}},
  }}).reason, 'duty-confirm-disabled');
});

test('parseDutyEarnings reads the product earnings readout', () => {
  assert.equal(parseDutyEarnings('$15,000'), 15000);
  assert.equal(parseDutyEarnings('12.5k'), 12500);
  assert.equal(parseDutyEarnings(''), null);
  assert.equal(parseDutyEarnings(null), null);
});

test('evaluateBribeOffer separates reject and accept paths', () => {
  const dom = {ok: true, bribeOffers: {offers: [{offerId: '1', state: 'open',
    acceptRect: {x: 1, y: 1, w: 5, h: 5}, rejectRect: {x: 2, y: 2, w: 5, h: 5}, acceptDisabled: false}]}};
  assert.equal(evaluateBribeOffer(dom, {expect: 'reject'}).ok, true);
  assert.equal(evaluateBribeOffer(dom, {expect: 'accept'}).ok, true);
  const disabled = {ok: true, bribeOffers: {offers: [{offerId: '1', acceptRect: {x: 1, y: 1, w: 5, h: 5}, acceptDisabled: true}]}};
  assert.equal(evaluateBribeOffer(disabled, {expect: 'accept'}).reason, 'bribe-accept-disabled');
  assert.equal(evaluateBribeOffer({ok: true, bribeOffers: null}).status, 'oracle-invalid');
});

test('evaluateSalaryClaim accepts cash or deposit increase after take-all', () => {
  const cash = {panelOpened: true, takeAllDelivered: true, panelClosed: true, cashBefore: 100, cashAfter: 15100};
  assert.equal(evaluateSalaryClaim(cash).ok, true);
  assert.equal(evaluateSalaryClaim(cash).delta, 15000);
  const bank = {panelOpened: true, takeAllDelivered: true, panelClosed: true,
    cashBefore: 100, cashAfter: 100, depositBefore: 0, depositAfter: 15000};
  assert.equal(evaluateSalaryClaim(bank).ok, true);
  assert.equal(evaluateSalaryClaim({...cash, panelOpened: false}).reason, 'salary-box-not-opened');
  assert.equal(evaluateSalaryClaim({...cash, cashAfter: 100}).reason, 'wallet-did-not-increase');
  assert.equal(evaluateSalaryClaim({panelOpened: true, takeAllDelivered: true, panelClosed: true}).status, 'oracle-invalid');
});

test('evaluateChestBlock refuses an emptied chest instead of washing the gate', () => {
  assert.equal(evaluateChestBlock({dutyBlocked: true}).ok, true);
  assert.equal(evaluateChestBlock({dutyBlocked: false}).reason, 'chest-emptied-cannot-verify-block');
  assert.equal(evaluateChestBlock({dutyBlocked: true, openedPanels: ['policeEquip']}).reason,
    'blocked-duty-opened-policeEquip');
});

test('evaluatePoliceDeathLoss samples issued kit after death, respawn re-issues it', () => {
  const lost = evaluatePoliceDeathLoss({identity: 'police', alive: false,
    issuedBefore: ['0'], issuedAfterDeath: [], downedCause: 'death'});
  assert.equal(lost.ok, true);
  const kept = evaluatePoliceDeathLoss({identity: 'police', alive: false,
    issuedBefore: ['0'], issuedAfterDeath: ['0'], downedCause: 'death'});
  assert.equal(kept.reasons.includes('issued-gear-not-lost'), true);
  const respawn = evaluatePoliceDeath({identityBefore: 'police', identityAfter: 'police',
    personalBefore: ['personal-bag'], personalAfter: ['personal-bag'],
    issuedBefore: ['0'], issuedAfter: ['0'], respawnLocId: 'roam', deathLoss: true, aliveAfter: true});
  assert.equal(respawn.ok, true);
  const lostPersonal = evaluatePoliceDeath({identityBefore: 'police', identityAfter: 'police',
    personalBefore: ['personal-bag'], personalAfter: [], issuedBefore: ['0'], issuedAfter: ['0'],
    respawnLocId: 'roam', deathLoss: true});
  assert.equal(lostPersonal.reasons.includes('personal-gear-lost'), true);
});

test('evaluateBribeRelease refuses undefined cuffed and AI-jail without bribe overlay', () => {
  assert.equal(evaluateBribeRelease({status: {ok: true, player: {cuffed: false}}, overlayCause: 'bribe'}).ok, true);
  assert.equal(evaluateBribeRelease({status: {ok: false}, overlayCause: 'bribe'}).reason, 'cuffed-unexposed');
  assert.equal(evaluateBribeRelease({status: {ok: true, player: {}}, overlayCause: 'bribe'}).reason, 'cuffed-unexposed');
  assert.equal(evaluateBribeRelease({status: {ok: true, player: {cuffed: true}}, overlayCause: 'bribe'}).reason, 'still-cuffed');
  assert.equal(evaluateBribeRelease({status: {ok: true, player: {cuffed: false}}, overlayCause: null}).reason,
    'bribe-departure-not-shown');
});

test('evaluateDepositDebit and evaluateShiftIncome fail closed on missing oracles', () => {
  assert.equal(evaluateDepositDebit({depositBefore: 100000, depositAfter: 80000}).debit, 20000);
  assert.equal(evaluateDepositDebit({depositBefore: 100000, depositAfter: 100000}).reason, 'deposit-did-not-decrease');
  assert.equal(evaluateDepositDebit({}).status, 'oracle-invalid');
  assert.equal(evaluateShiftIncome({jailed: true, earnings: 15000}).ok, true);
  assert.equal(evaluateShiftIncome({jailed: true, earnings: 0}).reason, 'shift-earnings-unexposed');
  assert.equal(evaluateShiftIncome({jailed: false, earnings: 15000}).reason, 'jail-not-completed');
});

test('nextBribeAmount and selectDownedPrimary stay fail-closed', () => {
  assert.equal(nextBribeAmount(10000), 20000);
  assert.equal(nextBribeAmount(1_500_000), null);
  assert.equal(selectDownedPrimary({present: true, buttons: [
    {kind: 'unavailable', disabled: true, rect: {x: 1, y: 1, w: 10, h: 10}},
    {kind: 'primary', disabled: false, rect: {x: 2, y: 2, w: 10, h: 10}},
  ]}).kind, 'primary');
  assert.equal(selectDownedPrimary({present: false}), null);
});
