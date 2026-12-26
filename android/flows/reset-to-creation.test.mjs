/**
 * Offline tests for flows/reset-to-creation.mjs：RESET_PRISON Admin 写 + 返回大厅 +
 * 建角表单校验的顺序、fail-closed 分支与脱敏证据。无设备/网络/凭据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {resetToCharacterCreation, CREATION_RESET_STEPS} from './reset-to-creation.mjs';

const account = {openid: 'dedicated-openid'};
const profileCleared = {hasName: false, aliasLocked: false, realm: '', epoch: 0, prisonCleared: false, hasSentence: true};

function harness(overrides = {}) {
  const calls = [];
  let foreground = overrides.foreground ?? 'unity';
  const deps = {
    locatePlayer: async (openid, opts) => {
      calls.push(['locate', openid, opts]);
      return overrides.seat ?? {ok: true, status: 200, data: {seated: calls.filter(c => c[0] === 'locate').length === 1, accountMatches: true, scene: null}};
    },
    guideReset: async (openid, opts) => {
      calls.push(['reset', openid, opts]);
      return overrides.ack ?? {ok: true, status: 200, code: 0, reason: null,
        data: {prisonReset: true, evictedFromScene: true, accountUpdated: true, realmId: 'intro', cycleEpoch: 1}};
    },
    readForeground: () => {
      calls.push(['foreground']);
      return foreground;
    },
    tapReturnToLobby: async () => {
      calls.push(['tap']);
      if (overrides.tapError) throw overrides.tapError;
      foreground = 'shell';
      return {tapped: true, method: 'uiautomator'};
    },
    connectShell: async () => { calls.push(['connect']); return {page: {}, close: async () => {}}; },
    verifyBackend: async () => { calls.push(['backend']); },
    readIdentity: async () => { calls.push(['identity']); return {status: overrides.identity ?? 'verified'}; },
    readProfile: async () => { calls.push(['profile']); return overrides.profile ?? profileCleared; },
    readPage: async () => {
      calls.push(['page']);
      return overrides.page ?? {hasNicknameInput: true, createCharacterVisible: true, modalVisible: false};
    },
    sleep: async () => {},
  };
  return {calls, deps};
}

test('闭环顺序：seat -> RESET_PRISON -> 返回大厅 -> 壳回读 -> NICKNAME 表单', async () => {
  const h = harness();
  const r = await resetToCharacterCreation({admin: {}, account, deps: h.deps});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.stage, 'done');
  assert.deepEqual(r.evidence.steps, [...CREATION_RESET_STEPS]);
  assert.equal(r.evidence.ack.data.prisonReset, true);
  assert.equal(r.evidence.returnToLobby.tapped, true);
  assert.equal(r.evidence.returnToLobby.foregroundAfter, 'shell');
  assert.equal(r.evidence.creationForm.hasNicknameInput, true);
  assert.deepEqual(h.calls.map(c => c[0]), ['locate', 'reset', 'foreground', 'tap', 'foreground', 'locate', 'connect', 'backend', 'identity', 'profile', 'page']);
  assert.equal(h.calls.find(c => c[0] === 'reset')[2].mode, 'ADMIN_GM_GUIDE_MODE_RESET_PRISON');
  assert.equal(JSON.stringify(r.evidence).includes('dedicated-openid'), false);
});

test('ACK 失败不下发触控、不建角', async () => {
  const h = harness({ack: {ok: false, status: 500, data: null}});
  const r = await resetToCharacterCreation({admin: {}, account, deps: h.deps});
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'ack');
  assert.equal(r.reason, 'env-block: reset-not-acknowledged');
  assert.equal(h.calls.some(c => c[0] === 'tap'), false);
  assert.equal(h.calls.some(c => c[0] === 'page'), false);

  const missing = harness({ack: {ok: true, data: {prisonReset: false}}});
  const r2 = await resetToCharacterCreation({admin: {}, account, deps: missing.deps});
  assert.equal(r2.stage, 'ack');
});

test('返回大厅失败/壳未恢复不判闭环', async () => {
  const h = harness({tapError: new Error('tap failed')});
  const r = await resetToCharacterCreation({admin: {}, account, deps: h.deps});
  assert.equal(r.ok, false);
  assert.equal(r.stage, 'return-to-lobby');
  assert.match(r.reason, /return-to-lobby-failed/);

  const stuck = harness();
  stuck.deps.tapReturnToLobby = async () => ({tapped: true, method: 'calibrated'});
  const r2 = await resetToCharacterCreation({admin: {}, account, deps: stuck.deps});
  assert.equal(r2.ok, false);
  assert.equal(r2.stage, 'return-to-lobby');
  assert.match(r2.reason, /shell-not-restored/);

  const shellAlready = harness({foreground: 'shell'});
  const r3 = await resetToCharacterCreation({admin: {}, account, deps: shellAlready.deps});
  assert.equal(r3.ok, true);
  assert.equal(shellAlready.calls.some(c => c[0] === 'tap'), false);
});

test('档案未清空或表单未出现必须 fail-closed', async () => {
  const named = harness({profile: {...profileCleared, hasName: true}});
  const r = await resetToCharacterCreation({admin: {}, account, deps: named.deps});
  assert.equal(r.stage, 'shell-readback');
  assert.match(r.reason, /creation-profile-unverified/);

  const noForm = harness({page: {hasNicknameInput: false, createCharacterVisible: false, modalVisible: false}});
  const r2 = await resetToCharacterCreation({admin: {}, account, deps: noForm.deps});
  assert.equal(r2.stage, 'creation-form');
  assert.match(r2.reason, /creation-form-unverified/);

  const modal = harness({page: {hasNicknameInput: false, createCharacterVisible: false, modalVisible: true}});
  const r3 = await resetToCharacterCreation({admin: {}, account, deps: modal.deps});
  assert.equal(r3.stage, 'creation-form');
  assert.equal(r3.evidence.creationForm.modalVisible, true);
});
