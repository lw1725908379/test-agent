import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  readGodFromStatus, evaluateHealGodAck, setGodGuardState, beginGodGuard, restoreGodGuard,
} from './god-guard.mjs';

const status = (overrides = {}) => ({
  ok: true,
  player: {present: true, identity: 'civilian', hp: 100, maxHp: 100, ...overrides},
});

test('readGodFromStatus keeps unprojected god as null and fails closed without player', () => {
  assert.deepEqual(readGodFromStatus(status()).source, 'unprojected');
  assert.equal(readGodFromStatus(status()).god, null);
  assert.equal(readGodFromStatus(status({godMode: true})).god, true);
  assert.equal(readGodFromStatus({ok: false}).ok, false);
  assert.equal(readGodFromStatus({ok: true, player: null}).ok, false);
});

test('evaluateHealGodAck requires the product lock-blood message, not a generic heal', () => {
  assert.equal(evaluateHealGodAck({ok: true, message: '无敌锁血已开启'}, true).ok, true);
  assert.equal(evaluateHealGodAck({ok: true, message: '无敌锁血已关闭'}, false).ok, true);
  assert.equal(evaluateHealGodAck({ok: true, message: '生命已回满'}, true).ok, false);
  assert.equal(evaluateHealGodAck({ok: false, reason: 'denied'}, true).ok, false);
});

test('setGodGuardState writes explicit heal.god and accepts ACK when QA has no godMode', async () => {
  const calls = [];
  const out = await setGodGuardState({
    adminSim: async (command, params) => {
      calls.push({command, params});
      return {ok: true, message: '无敌锁血已开启'};
    },
    readStatus: async () => status(),
    desired: true, sleep: async () => {}, timeoutMs: 50, pollMs: 1,
  });
  assert.equal(out.ok, true);
  assert.equal(out.method, 'heal.god-ack');
  assert.deepEqual(calls[0], {command: 'HEAL', params: {god: true}});
});

test('setGodGuardState polls QA godMode when the product projects it', async () => {
  let god = false;
  const out = await setGodGuardState({
    adminSim: async () => { god = true; return {ok: true, message: '无敌锁血已开启'}; },
    readStatus: async () => status({godMode: god}),
    desired: true, sleep: async () => {}, timeoutMs: 50, pollMs: 1,
  });
  assert.equal(out.ok, true);
  assert.equal(out.method, 'heal.god');
  assert.equal(out.after, true);
});

test('beginGodGuard keeps an already-on baseline and restore returns to off', async () => {
  const already = await beginGodGuard({
    adminSim: async () => { throw new Error('should-not-write'); },
    readStatus: async () => status({godMode: true}),
    sleep: async () => {},
  });
  assert.equal(already.ok, true);
  assert.equal(already.action, 'already-on');
  assert.equal(already.toggled, false);

  let god = false;
  const begun = await beginGodGuard({
    adminSim: async (_c, params) => {
      god = params.god === true;
      return {ok: true, message: god ? '无敌锁血已开启' : '无敌锁血已关闭'};
    },
    readStatus: async () => status({godMode: god}),
    sleep: async () => {}, timeoutMs: 50, pollMs: 1,
  });
  assert.equal(begun.ok, true);
  assert.equal(begun.toggled, true);
  const restored = await restoreGodGuard({
    adminSim: async (_c, params) => {
      god = params.god === true;
      return {ok: true, message: god ? '无敌锁血已开启' : '无敌锁血已关闭'};
    },
    readStatus: async () => status({godMode: god}),
    guard: begun, sleep: async () => {}, timeoutMs: 50, pollMs: 1,
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.target, false);
  assert.equal(god, false);
});

test('heal that only fills HP is not treated as god-on', async () => {
  const out = await setGodGuardState({
    adminSim: async () => ({ok: true, message: '生命已回满'}),
    readStatus: async () => status(),
    desired: true, sleep: async () => {}, timeoutMs: 40, pollMs: 1,
  });
  assert.equal(out.ok, false);
  assert.match(out.reason, /heal-god-message-mismatch|god-set-not-confirmed/);
});
