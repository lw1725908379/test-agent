import {test} from 'node:test';
import assert from 'node:assert/strict';
import {enterCityDirectly, evaluateCityEntry, CITY_REALM_SCENE, CITY_LOC_ID} from './direct-city.mjs';

test('evaluateCityEntry requires same-realm ready roam status and allows in-vehicle entry', () => {
  const qa = {ok: true, connection: {realmId: '5', realmEpoch: 6, realmScene: 'city', routeReady: true},
    scene: {locId: 'roam'}, player: {present: true, alive: true, x: 1, y: 2, z: 3, identity: 'civilian', inVehicle: true,
      swimming: false, grounded: false, speed: 0}};
  const out = evaluateCityEntry(qa, {realmId: '5', cycleEpoch: 6});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.player.inVehicle, true);
  assert.equal(CITY_REALM_SCENE, 'city');
  assert.equal(CITY_LOC_ID, 'roam');
  assert.ok(evaluateCityEntry({...qa, scene: {locId: 'motel'}}, {realmId: '5', cycleEpoch: 6}).reasons.includes('loc-not-roam'));
  assert.ok(evaluateCityEntry({...qa, connection: {...qa.connection, realmScene: 'tavern'}}, {}).reasons.includes('realm-scene-mismatch'));
  assert.ok(evaluateCityEntry({...qa, connection: {...qa.connection, realmEpoch: 5}}, {realmId: '5', cycleEpoch: 6}).reasons.includes('epoch-mismatch'));
  assert.equal(evaluateCityEntry(null, {}).status, 'oracle-invalid');
});

test('enterCityDirectly navigates to realm-scene=city and strips secret-like keys', async () => {
  const calls = [];
  const app = {page: {url: () => 'http://127.0.0.1:12345/index.html?mobile=1&token=secret', goto: async () => {}}};
  const account = {openid: 'op-1'};
  const out = await enterCityDirectly({app, account, targetRealm: '5', deps: {
    verifyBackend: async () => calls.push('verify'),
    ensureAuthenticatedViaApi: async () => ({status: 'reused'}),
    readIdentity: async () => ({status: 'verified'}),
    normalize: async () => { calls.push('normalize'); return {ok: true, how: 'already', targetRealm: '5', epoch: 6}; },
    prepareVerdictReceipt: async () => { calls.push('verdict'); return {status: 'prepared'}; },
    buildRoute: async (url, opts) => { calls.push('route'); assert.equal(opts.realmScene, 'city'); assert.equal(opts.resume, true); return 'http://127.0.0.1:12345/index.html?resume=1&realm-scene=city&realm=5&epoch=6'; },
    goto: async url => { calls.push('goto'); assert.ok(url.includes('realm-scene=city')); assert.ok(!url.includes('token')); },
  }});
  assert.equal(out.ok, true);
  assert.equal(out.epoch, 6);
  assert.deepEqual(calls, ['verify', 'normalize', 'verdict', 'route', 'goto']);
  assert.ok(!out.evidence.route.includes('token'));
});

test('enterCityDirectly fails closed at each stage', async () => {
  const app = {page: {url: () => 'http://127.0.0.1:1/index.html', goto: async () => {}}};
  const account = {openid: 'op-1'};
  const base = {
    verifyBackend: async () => {}, readIdentity: async () => ({status: 'verified'}),
    ensureAuthenticatedViaApi: async () => ({status: 'reused'}),
    normalize: async () => ({ok: true, how: 'joined', targetRealm: '5', epoch: 6}),
    prepareVerdictReceipt: async () => ({status: 'prepared'}),
    buildRoute: async () => 'http://127.0.0.1:1/index.html?resume=1&realm-scene=city&realm=5&epoch=6',
    goto: async () => {},
  };
  assert.equal((await enterCityDirectly({app, account, deps: {...base, verifyBackend: async () => { throw new Error('boom'); }}})).stage, 'auth');
  assert.equal((await enterCityDirectly({app, account, deps: {...base, readIdentity: async () => ({status: 'missing'})}})).stage, 'identity');
  assert.equal((await enterCityDirectly({app, account, deps: {...base, normalize: async () => ({ok: false, stage: 'realm.join', code: 10006})}})).stage, 'realm');
  assert.equal((await enterCityDirectly({app, account, deps: {...base, prepareVerdictReceipt: async () => { throw new Error('boom'); }}})).stage, 'verdict');
  assert.equal((await enterCityDirectly({app, account, deps: {...base, goto: async () => { throw new Error('boom'); }}})).stage, 'navigate');
  assert.equal((await enterCityDirectly({app: null, account, deps: base})).stage, 'app');
});

test('enterCityDirectly resume:false drops resume=1 for a force-stop hop', async () => {
  const app = {page: {url: () => 'http://127.0.0.1:9/index.html', goto: async () => {}}};
  const account = {openid: 'op-1'};
  let seen = null;
  const out = await enterCityDirectly({app, account, targetRealm: '5', resume: false, deps: {
    verifyBackend: async () => {},
    ensureAuthenticatedViaApi: async () => ({status: 'reused'}),
    readIdentity: async () => ({status: 'verified'}),
    normalize: async () => ({ok: true, how: 'already', targetRealm: '5', epoch: 6}),
    prepareVerdictReceipt: async () => ({status: 'prepared'}),
    buildRoute: async (url, opts) => { seen = opts; return 'http://127.0.0.1:9/index.html?realm-scene=city&realm=5&epoch=6'; },
    goto: async url => { assert.ok(!url.includes('resume=1')); },
  }});
  assert.equal(out.ok, true);
  assert.equal(seen.resume, false);
});
