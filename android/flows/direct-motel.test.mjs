import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateRealmNormalization, enterMotelDirectly, normalizeRealmFromShell} from './direct-motel.mjs';

test('evaluateRealmNormalization accepts already/joined with authoritative epoch only', () => {
  const base = {ok:true, how:'joined', targetRealm:'5', epoch:6,
    profile:{realm:'', epoch:0, hasSentence:true}};
  const out = evaluateRealmNormalization(base, {targetRealm:'5'});
  assert.equal(out.ok, true);
  assert.equal(out.epoch, 6);
  assert.equal(evaluateRealmNormalization({...base, epoch:0}, {}).ok, false);
  assert.equal(evaluateRealmNormalization({...base, epoch:1.5}, {}).ok, false);
  assert.equal(evaluateRealmNormalization({...base, how:'unknown'}, {}).ok, false);
  assert.equal(evaluateRealmNormalization({...base, targetRealm:'4'}, {targetRealm:'5'}).ok, false);
  assert.equal(evaluateRealmNormalization({ok:false, stage:'realm.join', code:10006}, {}).stage, 'realm.join');
});

test('enterMotelDirectly runs the full interface chain with injected deps', async () => {
  const calls = [];
  const app = {page:{url:() => 'http://127.0.0.1:12345/index.html?mobile=1&token=secret', goto:async()=>{}}};
  const account = {openid:'op-1'};
  const deps = {
    verifyBackend: async () => calls.push('verify'),
    readIdentity: async () => ({status:'verified'}),
    ensureAuthenticatedViaApi: async () => ({status:'reused'}),
    normalize: async (a, acct, {targetRealm}) => {
      calls.push('normalize');
      assert.equal(targetRealm, '5');
      return {ok:true, how:'joined', targetRealm:'5', epoch:6, profile:{realm:'', epoch:0}};
    },
    prepareVerdictReceipt: async () => { calls.push('verdict'); return {status:'prepared'}; },
    buildRoute: async (url, {realmScene, realmId, cycleEpoch}) => {
      calls.push('route');
      assert.equal(realmScene, 'tavern');
      assert.equal(realmId, '5');
      assert.equal(cycleEpoch, 6);
      return 'http://127.0.0.1:12345/index.html?resume=1&realm-scene=tavern&realm=5&epoch=6';
    },
    goto: async url => { calls.push('goto'); assert.ok(url.includes('realm-scene=tavern')); },
  };
  const out = await enterMotelDirectly({app, account, targetRealm:'5', deps});
  assert.equal(out.ok, true);
  assert.equal(out.epoch, 6);
  assert.equal(out.evidence.auth, 'reused');
  assert.equal(out.evidence.verdict, 'not-required');
  assert.equal(out.evidence.documentLoaded, true);
  assert.deepEqual(calls, ['verify', 'normalize', 'route', 'goto']);
  // Route must not carry the secret-like key from the shell URL.
  assert.ok(!out.evidence.route.includes('token'));
});

test('enterMotelDirectly fails closed at each stage without swallowing reasons', async () => {
  const app = {page:{url:() => 'http://127.0.0.1:1/index.html', goto:async()=>{}}};
  const account = {openid:'op-1'};
  const okBase = {
    verifyBackend: async () => {}, readIdentity: async () => ({status:'verified'}),
    ensureAuthenticatedViaApi: async () => ({status:'reused'}),
    normalize: async () => ({ok:true, how:'joined', targetRealm:'5', epoch:6}),
    prepareVerdictReceipt: async () => ({status:'prepared'}),
    buildRoute: async () => 'http://127.0.0.1:1/index.html?resume=1',
    goto: async () => {},
  };
  const authFail = await enterMotelDirectly({app, account, deps:{...okBase, verifyBackend:async()=>{throw new Error('boom');}}});
  assert.equal(authFail.stage, 'auth');
  assert.match(authFail.reason, /shell-auth-boom/);
  assert.equal(authFail.reason.includes('[object Object]'), false);
  assert.equal((await enterMotelDirectly({app, account, deps:{...okBase, readIdentity:async()=>({status:'missing'})}})).stage, 'identity');
  assert.equal((await enterMotelDirectly({app, account, deps:{...okBase, normalize:async()=>({ok:false, stage:'realm.join', code:10006})}})).stage, 'realm');
  const sentenced = {ok:true, how:'joined', targetRealm:'5', epoch:6,
    profile:{hasSentence:true, realm:'5', epoch:6, verdict:''}};
  assert.equal((await enterMotelDirectly({app, account, deps:{...okBase,
    normalize:async()=>sentenced,
    prepareVerdictReceipt:async()=>{throw new Error('boom');}}})).stage, 'verdict');
  assert.equal((await enterMotelDirectly({app, account, deps:{...okBase, goto:async()=>{throw new Error('boom');}}})).stage, 'navigate');
  assert.equal((await enterMotelDirectly({app:null, account, deps:okBase})).stage, 'app');
});

test('normalizeRealmFromShell requires valid arguments before touching the page', async () => {
  await assert.rejects(normalizeRealmFromShell(null, {openid:'op'}, {targetRealm:'5'}), /shell-app-required/);
  await assert.rejects(normalizeRealmFromShell({page:{evaluate:async()=>({})}}, null, {targetRealm:'5'}), /account-required/);
  await assert.rejects(normalizeRealmFromShell({page:{evaluate:async()=>({})}}, {openid:'op'}, {targetRealm:'bad realm'}), /target-realm-invalid/);
});

test('player motel hop reuses the live session and drops resume=1', async () => {
  const calls = [];
  const app = {page:{url:() => 'http://127.0.0.1:12345/index.html?mobile=1', goto:async()=>{}}};
  const account = {openid:'op-1'};
  const deps = {
    verifyBackend: async () => {},
    readIdentity: async () => ({status:'verified'}),
    ensureAuthenticatedViaApi: async () => { calls.push('reused'); return {status:'reused'}; },
    signOut: async () => { calls.push('signOut'); return {status:'signed-out'}; },
    login: async () => { calls.push('login'); return {status:'signed-in-api'}; },
    normalize: async () => ({ok:true, how:'already', targetRealm:'5', epoch:6}),
    prepareVerdictReceipt: async () => { calls.push('verdict'); return {status:'prepared'}; },
    buildRoute: async (url, {realmScene, cycleEpoch, resume}) => {
      calls.push('route');
      assert.equal(realmScene, 'tavern');
      assert.equal(cycleEpoch, 6);
      assert.equal(resume, false);
      return 'http://127.0.0.1:12345/index.html?realm-scene=tavern&realm=5&epoch=6';
    },
    goto: async url => { calls.push('goto'); assert.equal(url.includes('resume=1'), false); },
  };
  const out = await enterMotelDirectly({app, account, targetRealm:'5', resume:false, freshLogin:false, deps});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.auth, 'reused');
  assert.equal(out.evidence.signOut, undefined);
  assert.equal(calls.includes('signOut'), false);
  assert.equal(calls.includes('login'), false);
  assert.ok(calls.includes('reused'));
  assert.equal(out.evidence.verdict, 'not-required');
});

test('cross-scene motel hop signs out, logs in fresh and drops resume=1', async () => {
  const calls = [];
  const app = {page:{url:() => 'http://127.0.0.1:12345/index.html?mobile=1', goto:async()=>{}}};
  const account = {openid:'op-1'};
  const deps = {
    verifyBackend: async () => {},
    readIdentity: async () => ({status:'verified'}),
    ensureAuthenticatedViaApi: async () => { calls.push('reused'); return {status:'reused'}; },
    signOut: async () => { calls.push('signOut'); return {status:'signed-out'}; },
    rebind: async () => { calls.push('rebind'); },
    login: async () => { calls.push('login'); return {status:'signed-in-api'}; },
    normalize: async () => ({ok:true, how:'joined', targetRealm:'5', epoch:6}),
    prepareVerdictReceipt: async () => ({status:'prepared'}),
    buildRoute: async (url, {realmScene, cycleEpoch, resume}) => {
      calls.push('route');
      assert.equal(realmScene, 'tavern');
      assert.equal(cycleEpoch, 6);
      assert.equal(resume, false);
      return 'http://127.0.0.1:12345/index.html?realm-scene=tavern&realm=5&epoch=6';
    },
    goto: async url => { calls.push('goto'); assert.equal(url.includes('resume=1'), false); },
  };
  const out = await enterMotelDirectly({app, account, targetRealm:'5', resume:false, freshLogin:true, deps});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.auth, 'signed-in-api');
  assert.equal(out.evidence.signOut, 'signed-out');
  assert.ok(calls.includes('signOut') && calls.includes('login'));
  assert.equal(calls.includes('reused'), false);
  assert.deepEqual(calls.filter(c => c === 'signOut' || c === 'rebind' || c === 'login'),
    ['signOut', 'rebind', 'login']);
  assert.equal(out.evidence.verdict, 'not-required');
});

test('enterMotelDirectly writes verdict receipt only when profile has a sentence', async () => {
  const calls = [];
  const app = {page:{url:() => 'http://127.0.0.1:1/index.html', goto:async()=>{}}};
  const account = {openid:'op-1'};
  const deps = {
    verifyBackend: async () => {},
    readIdentity: async () => ({status:'verified'}),
    ensureAuthenticatedViaApi: async () => ({status:'reused'}),
    normalize: async () => ({ok:true, how:'joined', targetRealm:'5', epoch:6,
      profile:{hasSentence:true, realm:'5', epoch:6, verdict:'x'}}),
    prepareVerdictReceipt: async () => { calls.push('verdict'); return {status:'prepared'}; },
    buildRoute: async () => 'http://127.0.0.1:1/index.html?resume=1',
    goto: async () => {},
  };
  const out = await enterMotelDirectly({app, account, deps});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.verdict, 'prepared');
  assert.deepEqual(calls, ['verdict']);
});
