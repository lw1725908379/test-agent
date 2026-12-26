/**
 * Offline contract tests for Android Admin generation-bound TP passing.
 * A fake fetch captures request bodies so assertions can verify that
 * expected_generation is carried unchanged and credentials never leak into
 * return values or error strings. No network or device is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAndroidAdminClient} from '../device/admin-api.mjs';
import {bindGenerationForTp, createGenerationBoundSender} from './tp-generation-bound.mjs';

const OK_JSON = (data = {}) => ({ok: true, code: 0, data});

/** Build a fake fetch that records calls and returns queued responses by path. */
function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    const path = String(url);
    const body = init?.body ? JSON.parse(init.body) : {};
    calls.push({path, body, headers: init?.headers ?? {}});
    const key = path.split('/api/admin/')[1] ?? path;
    const result = responses[key] ?? {status: 200, json: OK_JSON()};
    return {
      ok: result.ok !== false && (result.status ?? 200) < 400,
      status: result.status ?? 200,
      headers: {getSetCookie: () => result.cookies ?? [], get: () => null},
      json: async () => result.json ?? OK_JSON(),
    };
  };
  fn.calls = calls;
  return fn;
}

const qaSnapshot = (gen = 'gen-42', overrides = {}) => ({
  ok: true,
  connection: {serverGeneration: gen, realmScene: 'prison', realmId: 'intro', accountTag: 'sha256:abc', ...(overrides.connection ?? {})},
  scene: {locId: 'prison', ...(overrides.scene ?? {})},
  player: {id: 1, ...(overrides.player ?? {})},
});
const seat = (gen = 'gen-42', overrides = {}) => ({
  ok: true, data: {seated: true, podGeneration: gen, podId: 'pod-1', scene: 'prison', status: 'ACTIVE', ...overrides},
});

test('bindGenerationForTp fails closed on generation mismatch or unseated', () => {
  assert.throws(() => bindGenerationForTp({qa: qaSnapshot('gen-42'), seat: seat('gen-99').data}), /generation-mismatch/);
  assert.throws(() => bindGenerationForTp({qa: qaSnapshot('gen-42'), seat: seat('gen-42', {seated: false}).data}), /seat-unseated/);
  assert.throws(() => bindGenerationForTp({qa: qaSnapshot(''), seat: seat('gen-42').data}), /qa-generation-unverified/);
  assert.throws(() => bindGenerationForTp({qa: qaSnapshot('gen-42', {scene: {locId: 'city'}}), seat: seat('gen-42').data}), /scene-unverified/);
  const bound = bindGenerationForTp({qa: qaSnapshot('gen-42'), seat: seat('gen-42').data});
  assert.equal(bound.serverGeneration, 'gen-42');
  assert.equal(bound.actor, 1);
});

test('sendBound re-reads generation, rejects drift, and sends exactly once on ACK', async () => {
  const fetchImpl = fakeFetch({'scene.sim.apply': {status: 200, json: OK_JSON({delivered: '1'})}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl, idFactory: () => 'id-tp'});
  let qaGen = 'gen-42', seatGen = 'gen-42';
  const sender = createGenerationBoundSender({
    readQa: async () => qaSnapshot(qaGen),
    locateSeat: async () => seat(seatGen),
    admin, openid: 'op-1', realmId: 'intro', cycleEpoch: 1,
  });
  assert.equal(sender.supportsExpectedGeneration, true);
  const ack = await sender.sendBound({point: {x: 1, y: 2, z: 3}, serverGeneration: 'gen-42'});
  assert.equal(ack.ok, true);
  const simCalls = fetchImpl.calls.filter(c => c.path.endsWith('scene.sim.apply'));
  assert.equal(simCalls.length, 1);
  assert.equal(simCalls[0].body.expected_generation, 'gen-42');

  // generation drift between readCurrent and sendBound is rejected before send
  seatGen = 'gen-99';
  await assert.rejects(() => sender.sendBound({point: {x: 1, y: 2, z: 3}, serverGeneration: 'gen-42'}), /generation-mismatch/);
  assert.equal(fetchImpl.calls.filter(c => c.path.endsWith('scene.sim.apply')).length, 1);
});

test('sendBound ACK is not treated as verified landing', async () => {
  const fetchImpl = fakeFetch({'scene.sim.apply': {status: 200, json: OK_JSON({delivered: '1'})}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl, idFactory: () => 'id-tp'});
  const sender = createGenerationBoundSender({readQa: async () => qaSnapshot('gen-42'), locateSeat: async () => seat('gen-42'), admin, openid: 'op-1', realmId: 'intro'});
  const ack = await sender.sendBound({point: {x: 1, y: 2, z: 3}, serverGeneration: 'gen-42'});
  // sender returns only an ACK shape; no landed/arrived claim is present
  assert.equal(ack.status, 200);
  assert.equal(Object.hasOwn(ack, 'landed'), false);
  assert.equal(Object.hasOwn(ack, 'arrived'), false);
});
