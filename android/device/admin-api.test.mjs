/**
 * Offline contract tests for the Android-only Admin client.
 * A fake fetch records request bodies so assertions verify credential scope,
 * expected_generation transport and sanitization. No network or device used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createAndroidAdminClient, androidAdminCredentialsFromEnv, androidAdminCredentialsFromSecrets} from './admin-api.mjs';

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

test('credentials come only from RN_ANDROID_ADMIN_* and never from PC env', () => {
  const env = {RN_USER: 'pc-user', RN_PASSWORD: 'pc-pass', RN_ANDROID_ADMIN_USER: ' android-op ', RN_ANDROID_ADMIN_PASSWORD: 'android-secret'};
  const creds = androidAdminCredentialsFromEnv(env);
  assert.equal(creds.username, 'android-op');
  assert.equal(creds.password, 'android-secret');
  assert.equal(creds.base, 'https://rn-admin-test.zaohua.top');
  assert.equal(androidAdminCredentialsFromEnv({RN_USER: 'pc-user', RN_PASSWORD: 'pc-pass'}), null);
});

test('android admin factory refuses missing Android credentials', () => {
  assert.throws(() => createAndroidAdminClient({base: 'https://x.test', username: '', password: 'p'}), /credentials-required/);
  assert.throws(() => createAndroidAdminClient({base: 'http://x.test', username: 'u', password: 'p'}), /base-invalid/);
});

test('scene.sim.apply carries expected_generation unchanged and op id', async () => {
  const fetchImpl = fakeFetch({});
  const admin = createAndroidAdminClient({base: 'https://rn-admin-test.zaohua.top', username: 'u', password: '<redacted>', fetchImpl, idFactory: () => 'id-1'});
  const ack = await admin.sceneSimApply({openid: 'op-1', realmId: 'intro', command: 'SIM_COMMAND_KIND_TELEPORT', params: {x: 1, y: 2, z: 3}, expectedGeneration: ' gen-42 ', cycleEpoch: 1});
  assert.equal(ack.ok, true);
  const sim = fetchImpl.calls.find(c => c.path.endsWith('/api/admin/scene.sim.apply'));
  assert.equal(sim.body.expected_generation, 'gen-42');
  assert.equal(sim.body.command, 'SIM_COMMAND_KIND_TELEPORT');
  assert.equal(sim.body.op.op_id, 'scene.sim.apply:id-1');
  assert.equal(sim.body.op.cycle_epoch, 1);
  assert.ok(!JSON.stringify(ack).includes('secret-pw'));
  const simBodies = fetchImpl.calls.filter(c => c.path.endsWith('scene.sim.apply')).map(c => c.body);
  assert.ok(!JSON.stringify(simBodies).includes('secret-pw'));
});

test('scene.sim.apply refuses missing generation before sending any request', async () => {
  const fetchImpl = fakeFetch({});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl});
  const r = await admin.sceneSimApply({openid: 'op-1', realmId: 'intro', command: 'SIM_COMMAND_KIND_TELEPORT', params: {x: 1, y: 2, z: 3}, expectedGeneration: '   '});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'expected-generation-required');
  assert.equal(fetchImpl.calls.length, 0);
});

test('locatePlayer returns sanitized seat without openid echo', async () => {
  const fetchImpl = fakeFetch({'gm.locate_player': {status: 200, json: OK_JSON({seated: true, openid: 'full-openid-secret', pod: {pod_id: 'pod-1', generation: 'gen-42', scene: 'prison', status: 'ACTIVE'}})}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl});
  const r = await admin.locatePlayer('full-openid-secret', {realmId: 'intro'});
  assert.equal(r.ok, true);
  assert.equal(r.data.podGeneration, 'gen-42');
  assert.equal(r.data.accountMatches, true);
  assert.ok(!JSON.stringify(r).includes('full-openid-secret'));
});

test('login state is boolean-only and close clears session', async () => {
  const fetchImpl = fakeFetch({'auth.login': {status: 200, cookies: ['session=abc123; HttpOnly'], json: OK_JSON({access_token: 'tok-secret', expires_at_ms: Date.now() + 3600_000})}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: '<redacted>', fetchImpl});
  const lg = await admin.login();
  assert.equal(lg.ok, true);
  assert.equal(lg.cookie, true);
  assert.equal(lg.bearer, true);
  assert.ok(!JSON.stringify(lg).includes('tok-secret'));
  assert.ok(!JSON.stringify(lg).includes('pw-secret'));
  assert.ok(!JSON.stringify(admin.sessionState()).includes('abc123'));
  admin.close();
  assert.equal(admin.sessionState().loggedIn, false);
});

test('scene.sim.apply unwraps GMCommandResponse nested Node message', async () => {
  const fetchImpl = fakeFetch({
    'scene.sim.apply': {status: 200, json: OK_JSON({
      op_id: 'scene.sim.apply:id-1',
      data: {message: '无敌锁血已开启', persist: true},
    })},
  });
  const admin = createAndroidAdminClient({base: 'https://rn-admin-test.zaohua.top', username: 'u', password: '<redacted>', fetchImpl, idFactory: () => 'id-1'});
  const ack = await admin.sceneSimApplyPlain({
    openid: 'op-1', realmId: '5', command: 'SIM_COMMAND_KIND_HEAL', params: {god: true}, cycleEpoch: 6,
  });
  assert.equal(ack.ok, true);
  assert.equal(ack.message, '无敌锁血已开启');
  assert.equal(ack.data.message, '无敌锁血已开启');
});

test('sceneSimApplyPlain omits expected_generation (non-atomic path)', async () => {
  const fetchImpl = fakeFetch({});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: '<redacted>', fetchImpl, idFactory: () => 'id-p'});
  const ack = await admin.sceneSimApplyPlain({openid: 'op-1', realmId: 'intro', command: 'SIM_COMMAND_KIND_TELEPORT', params: {x: 25, y: 8.4, z: 23.5}, cycleEpoch: 1});
  assert.equal(ack.ok, true);
  const sim = fetchImpl.calls.find(c => c.path.endsWith('scene.sim.apply'));
  assert.equal(Object.hasOwn(sim.body, 'expected_generation'), false);
  assert.equal(sim.body.params.x, 25);
  assert.equal(sim.body.op.op_id, 'scene.sim.apply:id-p');
  assert.ok(!JSON.stringify(sim.body).includes('pw-secret'));
});

test('androidAdminCredentialsFromSecrets reads only android-login.json', async () => {
  const {mkdtemp, mkdir, writeFile, rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const dir = await mkdtemp(path.join(tmpdir(), 'android-admin-'));
  try {
    await mkdir(path.join(dir, '.secrets'));
    await writeFile(path.join(dir, '.secrets', 'android-login.json'), JSON.stringify({user: 'android-op', password: '<redacted>'}));
    const creds = await androidAdminCredentialsFromSecrets(dir, {});
    assert.equal(creds.username, 'android-op');
    assert.equal(creds.password, 'android-pw');
    assert.equal(creds.base, 'https://rn-admin-test.zaohua.top');
    assert.equal(await androidAdminCredentialsFromSecrets('/nonexistent-path-xyz'), null);
  } finally { await rm(dir, {recursive: true, force: true}); }
});


test('evictPlayer posts player.scene.evict contract and strips openid from result', async () => {
  const fetchImpl = fakeFetch({'player.scene.evict': {status: 200, json: OK_JSON({
    openid: 'full-openid-secret', evicted: true, mode: 'gamesvr', pod_id: 'pod-1', generation: 'gen-1',
    realm_id: 'intro', cycle_epoch: 1, scene: 'prison',
  })}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl, idFactory: () => 'id-evict'});
  const r = await admin.evictPlayer({openid: 'full-openid-secret', realmId: 'intro', cycleEpoch: 1, reason: 'android-prelude-leave'});
  assert.equal(r.ok, true);
  assert.equal(r.data.evicted, true);
  assert.equal(r.data.mode, 'gamesvr');
  const call = fetchImpl.calls.find(c => c.path.endsWith('/api/admin/player.scene.evict'));
  assert.equal(call.body.openid, 'full-openid-secret');
  assert.equal(call.body.realm_id, 'intro');
  assert.equal(call.body.op.op_id, 'player.scene.evict:id-evict');
  assert.equal(call.body.op.cycle_epoch, 1);
  assert.ok(!JSON.stringify(r).includes('full-openid-secret'));
});

test('evictPlayer rejects invalid arguments before any request', async () => {
  const fetchImpl = fakeFetch({});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl});
  const r = await admin.evictPlayer({openid: '', realmId: 'intro'});
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'arguments-invalid');
  assert.equal(fetchImpl.calls.length, 0);
});

test('me projects scope/bindings and passes explicit read-only scope', async () => {  const fetchImpl = fakeFetch({'auth.me': {status: 200, json: OK_JSON({
    scope: 'world/intro', bindings: [{subject_id: 'hidden-subject', role_id: 'gm.operator', scope: ''}],
    effective_permissions: ['scene.sim.apply'], expires_at_ms: Date.now() + 3600_000,
  })}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl});
  const r = await admin.me({scope: 'world/intro'});
  assert.equal(r.ok, true);
  assert.equal(r.scope, 'world/intro');
  assert.deepEqual(r.bindings, [{roleId: 'gm.operator', scope: ''}]);
  assert.equal(r.permissions.includes('scene.sim.apply'), true);
  const call = fetchImpl.calls.find(c => c.path.endsWith('/api/admin/auth.me'));
  assert.deepEqual(call.body, {scope: 'world/intro'});
  assert.ok(!JSON.stringify(r).includes('hidden-subject'));
});

test('guideReset posts gm.guide.reset with mode/realm/op and strips openid', async () => {
  const fetchImpl = fakeFetch({'gm.guide.reset': {status: 200, json: OK_JSON({
    openid: 'full-openid-secret', prison_reset: true, evicted_from_scene: true, account_updated: true,
    realm_id: 'intro', cycle_epoch: 1,
  })}});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl, idFactory: () => 'id-reset'});
  const r = await admin.guideReset('full-openid-secret', {mode: 'ADMIN_GM_GUIDE_MODE_RESET_PRISON', realmId: 'intro', cycleEpoch: 1});
  assert.equal(r.ok, true);
  assert.equal(r.data.prisonReset, true);
  assert.equal(r.data.evictedFromScene, true);
  assert.equal(r.data.accountUpdated, true);
  assert.equal(r.data.realmId, 'intro');
  const call = fetchImpl.calls.find(c => c.path.endsWith('/api/admin/gm.guide.reset'));
  assert.equal(call.body.target_openid, 'full-openid-secret');
  assert.equal(call.body.mode, 'ADMIN_GM_GUIDE_MODE_RESET_PRISON');
  assert.equal(call.body.realm_id, 'intro');
  assert.equal(call.body.clear_research_tree, false);
  assert.equal(call.body.op.op_id, 'gm.guide.reset:id-reset');
  assert.equal(call.body.op.cycle_epoch, 1);
  assert.ok(!JSON.stringify(r).includes('full-openid-secret'));
});

test('guideReset rejects invalid mode/openid before any request', async () => {
  const fetchImpl = fakeFetch({});
  const admin = createAndroidAdminClient({base: 'https://x.test', username: 'u', password: 'p', fetchImpl});
  const badMode = await admin.guideReset('op-1', {mode: 'RESET'});
  assert.equal(badMode.ok, false);
  assert.equal(badMode.reason, 'arguments-invalid');
  const badOpenid = await admin.guideReset('', {});
  assert.equal(badOpenid.ok, false);
  assert.equal(fetchImpl.calls.length, 0);
});
