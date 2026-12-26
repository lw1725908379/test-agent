/**
 * Offline tests for flows/prison-reset.mjs: Admin gm.guide.reset(RESET_PRISON)
 * precondition order (seat released -> reset -> profile/seat readback ->
 * character alias), fail-closed stages and sanitized evidence. No device,
 * network, admin session or credentials are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resetPrisonProfile, RESET_PRISON_MODE, PRISON_RESET_STEPS} from './prison-reset.mjs';

const account = {openid: 'dedicated-openid'};
const shellApp = {page: {}};
const ack = {ok: true, status: 200, code: 0, reason: null, data: {prisonReset: true, evictedFromScene: false}};
const seatFree = {ok: true, status: 200, data: {seated: false, accountMatches: true, scene: null}};
const profileReset = {hasName: false, aliasLocked: false, realm: '', epoch: 0, prisonCleared: false, hasSentence: true};
const profileNamed = {...profileReset, hasName: true};

const harness = (overrides = {}) => {
  const calls = [];
  let seatCall = 0;
  const deps = {
    locatePlayer: async (openid, opts) => {
      calls.push(['locate', openid, opts]);
      seatCall += 1;
      if (overrides.seatPre && seatCall === 1) return overrides.seatPre;
      if (overrides.seatAfter && seatCall >= 2) return overrides.seatAfter;
      return seatFree;
    },
    guideReset: async (openid, opts) => {
      calls.push(['reset', openid, opts]);
      return overrides.ack ?? ack;
    },
    readProfile: async () => {
      calls.push(['profile']);
      if (overrides.profileError) throw overrides.profileError;
      return overrides.profile ?? profileReset;
    },
    ensureCharacterViaApi: async (app, acct, opts) => {
      calls.push(['character', acct.openid, opts]);
      if (overrides.characterError) throw overrides.characterError;
      return overrides.character ?? {status: 'created', profile: profileNamed, aliasAttempts: 1};
    },
  };
  return {calls, deps};
};

test('reset runs seat-check -> gm.guide.reset(RESET_PRISON) -> readback -> character in that exact order', async () => {
  const h = harness();
  const result = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'AndroidQA021', deps: h.deps});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.stage, 'done');
  assert.deepEqual(result.evidence.steps, [...PRISON_RESET_STEPS]);
  assert.equal(result.evidence.executed, true);
  assert.equal(result.evidence.mode, RESET_PRISON_MODE);
  assert.equal(result.evidence.ack.ok, true);
  assert.equal(result.evidence.ack.data.prisonReset, true);
  assert.equal(result.evidence.readback.ok, true);
  assert.equal(result.evidence.character.hasName, true);
  assert.equal(result.profile.hasName, true);
  assert.equal(result.aliasAttempts, 1);
  assert.deepEqual(h.calls.map(c => c[0]), ['locate', 'reset', 'profile', 'locate', 'character']);
  assert.deepEqual(h.calls[1][2], {
    mode: RESET_PRISON_MODE, realmId: 'intro', cycleEpoch: 1, clearResearchTree: false,
  });
  assert.equal(h.calls[4][2].nickname, 'AndroidQA021');
  const serialized = JSON.stringify(result.evidence);
  assert.equal(serialized.includes('dedicated-openid'), false, 'openid must not leak into evidence');
});

test('reset refuses when the seat is still held or unreadable (no Admin write)', async () => {
  const held = harness({seatPre: {ok: true, status: 200, data: {seated: true, accountMatches: true}}});
  const r1 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: held.deps});
  assert.equal(r1.ok, false);
  assert.equal(r1.stage, 'seat-pre');
  assert.equal(r1.reason, 'data-precondition: seat-not-released-before-reset');
  assert.equal(r1.evidence.executed, false);
  assert.deepEqual(held.calls.map(c => c[0]), ['locate']);

  const unreadable = harness({seatPre: {ok: true, status: 200, data: {seated: false, accountMatches: false}}});
  const r2 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: unreadable.deps});
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'env-block: seat-before-reset-unverified');
  assert.deepEqual(unreadable.calls.map(c => c[0]), ['locate']);
});

test('reset fails closed when ACK lacks prisonReset or reads no profile', async () => {
  const badAck = harness({ack: {ok: true, status: 200, code: 0, data: {prisonReset: false}}});
  const r1 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: badAck.deps});
  assert.equal(r1.ok, false);
  assert.equal(r1.stage, 'ack');
  assert.equal(r1.reason, 'env-block: reset-not-acknowledged');
  assert.equal(r1.evidence.executed, true);
  assert.deepEqual(badAck.calls.map(c => c[0]), ['locate', 'reset']);

  const noProfile = harness({profileError: new Error('env-block: profile unavailable')});
  const r2 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: noProfile.deps});
  assert.equal(r2.ok, false);
  assert.equal(r2.stage, 'readback');
  assert.equal(r2.reason, 'data-precondition: reset-profile-unreadable');
  assert.equal(r2.evidence.readback.ok, false);
  assert.deepEqual(noProfile.calls.map(c => c[0]), ['locate', 'reset', 'profile']);
});

test('reset readback rejects stale profile/seat state before creating a character', async () => {
  const stale = harness({profile: {...profileReset, realm: '5'}});
  const r1 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: stale.deps});
  assert.equal(r1.ok, false);
  assert.equal(r1.stage, 'readback');
  assert.equal(r1.reason, 'data-precondition: reset-realm-not-empty');
  assert.equal(r1.evidence.readback.reasons.includes('realm-not-empty'), true);
  assert.deepEqual(stale.calls.map(c => c[0]), ['locate', 'reset', 'profile', 'locate']);

  const seatHeldAfter = harness({seatAfter: {ok: true, status: 200, data: {seated: true, accountMatches: true}}});
  const r2 = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: seatHeldAfter.deps});
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'data-precondition: reset-seat-still-held');
});

test('reset returns character failure evidence without losing the readback', async () => {
  const h = harness({characterError: new Error('env-block: character alias not confirmed')});
  const r = await resetPrisonProfile({admin: {}, shellApp, account, nickname: 'n', deps: h.deps});
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'character');
  assert.equal(r.reason, 'env-block: character alias not confirmed');
  assert.equal(r.evidence.readback.ok, true);
  assert.equal(r.evidence.character.status, 'failed');
  assert.equal(JSON.stringify(r.evidence).includes('boom'), false);
});

test('reset validates required inputs before any write', async () => {
  const noShell = await resetPrisonProfile({admin: {}, shellApp: null, account, nickname: 'n'});
  assert.equal(noShell.ok, false);
  assert.equal(noShell.reason, 'env-block: shell-session-required');
  const noAdmin = await resetPrisonProfile({admin: null, shellApp, account, nickname: 'n'});
  assert.equal(noAdmin.ok, false);
  assert.equal(noAdmin.reason, 'env-block: admin-unavailable');
  assert.equal(noAdmin.evidence.executed, false);
});
