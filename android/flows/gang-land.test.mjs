/**
 * Offline tests for gang/territory pure verdicts, overlay arg bounds, and
 * injected IO helpers. No device, adb, or lease.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {GANG_ACTIONS, isGangAction, sanitizeGangActionArgs} from './gang-actions.mjs';
import {
  GANG_RULES, POWER_TIERS, WAR_SIZE, evaluateClanChat, evaluateExistingGang,
  evaluateFoundGang, evaluateGangClaim, evaluateGangDeposit, evaluatePlaceBid,
  evaluatePowerPanel, evaluateTaxClaim, evaluateWarEntry, evaluateWithdrawBid,
  parseMemberFraction, parseMoney,
} from './gang-rules.mjs';
import {readGangSnapshot, uniqueClanIdentity, waitGangState, prepareGangWallet} from './gang-land.mjs';
import {describeGangDisplay} from './gang-case.mjs';
import {gangCaseConfig} from './gang-cases.mjs';

test('dictionary foundCost 5500 capacity 100 minMembers 3', () => {
  assert.equal(GANG_RULES.foundCost, 5500);
  assert.equal(GANG_RULES.capacity, 100);
  assert.equal(GANG_RULES.minMembersToBid, 3);
  assert.deepEqual([...WAR_SIZE], [0, 3, 6, 12]);
  assert.equal(POWER_TIERS.length, 5);
});

test('parseMoney and member fraction', () => {
  assert.equal(parseMoney('$5,500'), 5500);
  assert.deepEqual(parseMemberFraction('1/100'), {members: 1, capacity: 100});
  assert.equal(parseMemberFraction('bad'), null);
});

test('foundGang conservation and already-in-gang reuse', () => {
  const ok = evaluateFoundGang({
    beforeInGang: false, afterInGang: true, depositBefore: 10000, depositAfter: 4500,
    members: 1, capacity: 100, leader: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(evaluateFoundGang({
    beforeInGang: false, afterInGang: true, depositBefore: 10000, depositAfter: 5000,
    members: 1, capacity: 100, leader: true,
  }).ok, false);
  const reuse = evaluateExistingGang({inGang: true, members: 4, capacity: 100, leader: true});
  assert.equal(reuse.ok, true);
  assert.equal(reuse.reusedExisting, true);
});

test('deposit conservation and irreversible claim gate', () => {
  assert.equal(evaluateGangDeposit({
    depositBefore: 8000, depositAfter: 7000, bankBefore: 100, bankAfter: 1100, amount: 1000,
  }).ok, true);
  assert.equal(evaluateGangClaim({pendingBefore: 0, pendingAfter: 0}).status, 'biz-fail');
  assert.equal(evaluateGangClaim({
    pendingBefore: 5000, pendingAfter: 0, cashBefore: 0, cashAfter: 5000,
    inSettlement: true, atTaxVan: true,
  }).ok, true);
});

test('placeBid member gate does not move funds', () => {
  const v = evaluatePlaceBid({
    members: 1, inWindow: true, allowedRank: true,
    bankBefore: 10, bankAfter: 10, frozenBefore: 0, frozenAfter: 0, amount: 50000,
    productError: '至少需要三名成员',
  });
  assert.equal(v.ok, false);
  assert.ok(v.reasons.includes('min-members-to-bid'));
  assert.equal(v.fundsUnchanged, true);
  assert.equal(evaluatePlaceBid({
    members: 3, inWindow: true, allowedRank: true,
    bankBefore: 100000, bankAfter: 50000, frozenBefore: 0, frozenAfter: 50000, amount: 50000,
  }).ok, true);
  assert.equal(evaluateWithdrawBid({
    frozenBefore: 50000, frozenAfter: 0, bankBefore: 0, bankAfter: 50000, amount: 50000,
  }).ok, true);
});

test('war entry civilian and no party', () => {
  assert.equal(evaluateWarEntry({
    identity: 'criminal', partySize: 1, inGang: true, hasWar: true, joinBlock: null, warSize: 3,
  }).ok, false);
  assert.equal(evaluateWarEntry({
    identity: 'civilian', partySize: 2, inGang: true, hasWar: true, joinBlock: null, warSize: 3,
  }).ok, false);
  assert.equal(evaluateWarEntry({
    identity: 'civilian', partySize: 1, inGang: true, hasWar: true, joinBlock: null, warSize: 6,
  }).ok, true);
});

test('power panel five layers and tax cash', () => {
  assert.equal(evaluatePowerPanel({
    tierIds: [...POWER_TIERS], currentTierId: 'drifter', nextStepPresent: true,
  }).ok, true);
  assert.equal(evaluatePowerPanel({
    tierIds: ['a'], currentTierId: 'drifter', nextStepPresent: true,
  }).ok, false);
  assert.equal(evaluateTaxClaim({
    dueBefore: 100, dueAfter: 0, cashBefore: 0, cashAfter: 100, siteId: 'site_1',
  }).ok, true);
});

test('clan chat structured channel', () => {
  assert.equal(evaluateClanChat({channel: 'clan', sent: true, messageAppeared: true}).ok, true);
  assert.equal(evaluateClanChat({channel: 'global', sent: true, messageAppeared: true}).ok, false);
});

test('overlay args reject invalid found/chat/bid', () => {
  assert.equal(isGangAction('gangs.foundGang'), true);
  assert.ok(GANG_ACTIONS.includes('pyramid.collectSettlementTax'));
  assert.equal(sanitizeGangActionArgs('gangs.foundGang', {name: 'ab', tag: 'ABCD'}).ok, false);
  assert.equal(sanitizeGangActionArgs('gangs.foundGang', {name: 'QaClan01', tag: 'AB1'}).ok, false);
  assert.equal(sanitizeGangActionArgs('gangs.foundGang', {name: 'QaClan01', tag: 'AB12'}).ok, true);
  assert.equal(sanitizeGangActionArgs('gangs.depositGang', {amount: 0}).ok, false);
  assert.equal(sanitizeGangActionArgs('party.chat', {channel: 'global', text: 'hi'}).ok, false);
  assert.equal(sanitizeGangActionArgs('party.chat', {channel: 'clan', text: 'hi'}).ok, true);
  assert.equal(sanitizeGangActionArgs('pyramid.collectSettlementTax', {id: 'ok_1'}).ok, true);
});

test('unique clan identity matches product length rules', () => {
  const id = uniqueClanIdentity(() => 1_700_000_000_000);
  assert.ok([...id.name].length >= 4 && [...id.name].length <= 16);
  assert.match(id.tag, /^[A-Z0-9]{4}$/);
});

test('readGangSnapshot maps hub members tile without labels as verdict', async () => {
  const io = {
    readProductState: async () => ({ok: true, state: {deposit: 9000, cash: 10, bankOpen: true}}),
    readStatus: async () => ({ok: true, player: {identity: 'civilian'}, scene: {locId: 'roam'}}),
    readUi: async () => ({ok: true}),
    readSceneDom: async () => ({ok: true, gangLand: {
      hub: {present: true, mode: 'home', stats: [{value: '1/100'}], membersText: '1/100',
        footer: [{id: 'edit'}], tabs: []},
      pyramid: {present: false, tierIds: []},
      chat: {present: false, messageCount: 0},
    }}),
  };
  const snap = await readGangSnapshot(io);
  assert.equal(snap.inGang, true);
  assert.equal(snap.members, 1);
  assert.equal(snap.capacity, 100);
  assert.equal(snap.leader, true);
  assert.equal(snap.deposit, 9000);
});

test('waitGangState times out with fake clock', async () => {
  let t = 0;
  const io = {
    readProductState: async () => ({ok: false}),
    readStatus: async () => ({ok: true, player: {identity: 'civilian'}, scene: {locId: 'roam'}}),
    readUi: async () => ({}),
    readSceneDom: async () => ({ok: true, gangLand: {hub: {mode: 'gate', stats: [], footer: []}}}),
  };
  const out = await waitGangState(io, s => s.inGang === true, {
    timeoutMs: 30, pollMs: 10, wait: async () => { t += 10; }, now: () => t,
  });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'gang-state-timeout');
});

test('display rows fail closed on missing gates', () => {
  const rows = describeGangDisplay({gates: {entry: 'verified'}, status: 'failed', reason: 'x'}, [
    {name: 'a', gates: ['entry', 'onFoot']},
  ]);
  assert.equal(rows[0].status, 'failed');
});

test('gangCaseConfig covers five table ids and JSON-serializable steps', () => {
  for (const id of ['RN-065', 'RN-066', 'RN-067', 'RN-068', 'RN-069']) {
    const cfg = gangCaseConfig(id, {caseId: id});
    assert.equal(cfg.caseId, id);
    assert.ok(cfg.steps.length >= 2);
    JSON.stringify(cfg.shotNames);
    JSON.stringify(cfg.gateExpectations);
  }
});

test('prepareGangWallet fails fast when the QA wallet oracle is not projected', async () => {
  const io = {
    readProductState: async () => ({ok: false, reason: 'wallet-projection-unavailable'}),
    readStatus: async () => ({ok: true, scene: {locId: 'roam'}, player: {identity: 'civilian'}}),
    readUi: async () => ({ok: true}), readSceneDom: async () => ({ok: true, gangLand: null}),
    economyGm: async () => { throw new Error('must not spend GM when oracle is unavailable'); },
  };
  const out = await prepareGangWallet(io);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'oracle-invalid: wallet-projection-unavailable');
});
