/**
 * Offline tests for framework/session-bootstrap.mjs: the framework-owned login
 * precondition reuses a verified identity or cached session, only performs one
 * API login when the cache is unusable, defers when the foreground is Unity or
 * shell attach fails, and writes sanitized globalSetup evidence. No device,
 * network or credentials are used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  safeReason, ensureFrameworkShellSession, bootstrapFrameworkLogin, runFrameworkGlobalSetup,
} from './session-bootstrap.mjs';

const account = {openid: 'dedicated-openid'};
const app = {page: {}};

test('framework session reuses verified identity without restore or login', async () => {
  const calls = [];
  const result = await ensureFrameworkShellSession({
    app, account, deps: {
      verifyBackend: async () => { calls.push('env'); },
      readIdentity: async () => { calls.push('identity'); return {status: 'verified'}; },
      restoreApiSession: async () => { calls.push('restore'); return {status: 'missing'}; },
      loginViaApi: async () => { calls.push('login'); return {status: 'signed-in-api'}; },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'reused');
  assert.equal(result.source, 'existing-session');
  assert.equal(result.loginRequests, 0);
  assert.deepEqual(calls, ['env', 'identity']);
});

test('framework session restores a cached session without calling login', async () => {
  const calls = [];
  const result = await ensureFrameworkShellSession({
    app, account, deps: {
      verifyBackend: async () => { calls.push('env'); },
      readIdentity: async () => { calls.push('identity'); return {status: 'missing'}; },
      restoreApiSession: async () => { calls.push('restore'); return {status: 'restored'}; },
      loginViaApi: async () => { calls.push('login'); return {status: 'signed-in-api'}; },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'reused');
  assert.equal(result.source, 'restored-cache');
  assert.equal(result.loginRequests, 0);
  assert.deepEqual(calls, ['env', 'identity', 'restore']);
});

test('framework session logs in once only when the cache is unusable and counts one login', async () => {
  const calls = [];
  const result = await ensureFrameworkShellSession({
    app, account, deps: {
      verifyBackend: async () => { calls.push('env'); },
      readIdentity: async () => { calls.push('identity'); return {status: 'missing'}; },
      restoreApiSession: async () => { calls.push('restore'); throw new Error('env-block: saved session unreadable'); },
      loginViaApi: async () => { calls.push('login'); return {status: 'signed-in-api'}; },
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'signed-in-api');
  assert.equal(result.source, 'api-login');
  assert.equal(result.loginRequests, 1);
  assert.deepEqual(calls, ['env', 'identity', 'restore', 'login']);
});

test('framework session fails closed without login when allowLogin is false or identity mismatches', async () => {
  let loginCalls = 0;
  const deps = {
    verifyBackend: async () => {},
    readIdentity: async () => ({status: 'missing'}),
    restoreApiSession: async () => ({status: 'missing'}),
    loginViaApi: async () => { loginCalls += 1; return {status: 'signed-in-api'}; },
  };
  const noLogin = await ensureFrameworkShellSession({app, account, allowLogin: false, deps});
  assert.equal(noLogin.ok, false);
  assert.equal(noLogin.status, 'login-required');
  assert.equal(noLogin.reason, 'framework-login-required');
  assert.equal(loginCalls, 0);

  const mismatch = await ensureFrameworkShellSession({
    app, account, deps: {...deps, readIdentity: async () => ({status: 'mismatch'})},
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 'blocked');
  assert.equal(mismatch.reason, 'identity-unverifiable');
  assert.equal(loginCalls, 0);
});

test('bootstrap defers on Unity foreground or missing device without touching the shell', async () => {
  let connects = 0;
  const connect = async () => { connects += 1; return {close: async () => {}}; };
  const missing = await bootstrapFrameworkLogin({adb: null, serial: null, account, connect});
  assert.equal(missing.status, 'skipped');
  assert.equal(missing.reason, 'device-not-configured');

  const unity = await bootstrapFrameworkLogin({
    adb: 'adb', serial: 'serial', packageName: 'pkg', account, connect,
    readForeground: () => 'unity',
  });
  assert.equal(unity.status, 'deferred');
  assert.equal(unity.reason, 'unity-foreground-shell-parked');
  assert.equal(unity.reuse, 'unity-session');
  assert.equal(unity.loginRequests, 0);
  assert.equal(connects, 0);
});

test('bootstrap reuses/restores the shell session once and always closes its owned shell', async () => {
  let closes = 0;
  let ensured = 0;
  const result = await bootstrapFrameworkLogin({
    adb: 'adb', serial: 'serial', packageName: 'pkg', account,
    connect: async () => ({page: {}, close: async () => { closes += 1; }}),
    readForeground: () => 'shell',
    ensure: async ({app: bound, account: acct}) => {
      ensured += 1;
      assert.equal(bound.page !== undefined, true);
      assert.equal(acct.openid, account.openid);
      return {ok: true, status: 'reused', source: 'restored-cache', loginRequests: 0, identityStatus: 'verified', reason: null};
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'reused');
  assert.equal(result.source, 'restored-cache');
  assert.equal(result.foreground, 'shell');
  assert.equal(result.loginRequests, 0);
  assert.equal(ensured, 1);
  assert.equal(closes, 1);

  let failedCloses = 0;
  const attachError = await bootstrapFrameworkLogin({
    adb: 'adb', serial: 'serial', packageName: 'pkg', account,
    connect: async () => { throw new Error('env-block: shell is not foreground'); },
    readForeground: () => 'shell',
  });
  assert.equal(attachError.status, 'deferred');
  assert.match(attachError.reason, /^shell-bootstrap-/);
  assert.equal(failedCloses, 0);
});

test('global setup writes sanitized framework-login.json once and never throws', async () => {
  const writes = [];
  const logs = [];
  const evidence = await runFrameworkGlobalSetup({
    env: {RN_ANDROID_RUN_ID: 'unit-run'},
    deps: {
      loadEffectiveConfig: () => ({config: {adbPath: 'adb', serial: 'serial', packageName: 'pkg'}}),
      readAccountConfig: async () => account,
      bootstrapFrameworkLogin: async () => ({ok: false, status: 'deferred', reason: 'unity-foreground-shell-parked',
        foreground: 'unity', reuse: 'unity-session', loginRequests: 0}),
      writeEvidence: async (file, body) => { writes.push({file, body}); },
      log: line => logs.push(line),
    },
  });
  assert.equal(evidence.status, 'deferred');
  assert.equal(evidence.foreground, 'unity');
  assert.equal(writes.length, 1);
  assert.equal(path.basename(writes[0].file), 'framework-login.json');
  assert.equal(writes[0].file.includes(`unit-run`), true);
  const body = writes[0].body;
  assert.equal(body.layer, 'framework-global-setup');
  assert.equal(body.runId, 'unit-run');
  assert.equal(body.status, 'deferred');
  assert.equal(body.loginRequests, 0);
  assert.equal(JSON.stringify(body).includes('dedicated-openid'), false);
  assert.equal(JSON.stringify(body).includes('token'), false);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^\[framework-login\] /);

  const skippedWrites = [];
  const skipped = await runFrameworkGlobalSetup({
    env: {RN_ANDROID_RUN_ID: 'unit-run'},
    deps: {
      loadEffectiveConfig: () => ({config: {}}),
      readAccountConfig: async () => { throw new Error('env-block: android account config'); },
      writeEvidence: async (file, body) => { skippedWrites.push(body); },
      log: () => {},
    },
  });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'account-unavailable');
  assert.equal(skippedWrites[0].loginRequests, 0);

  const deferred = await runFrameworkGlobalSetup({
    env: {RN_ANDROID_RUN_ID: 'unit-run'},
    deps: {
      loadEffectiveConfig: () => { throw new Error('boom'); },
      writeEvidence: async () => {},
      log: () => {},
    },
  });
  assert.equal(deferred.status, 'deferred');
  assert.equal(deferred.reason, 'framework-setup-failed');
});

test('safeReason extracts framework kebab codes and falls back without leaking details', () => {
  assert.equal(safeReason(new Error('env-block: shell-banner-changed')), 'shell-banner-changed');
  assert.equal(safeReason(new Error('data-precondition: seat-not-released-before-reset')), 'seat-not-released-before-reset');
  assert.equal(safeReason(new Error('env-block: shell is not foreground')), 'unavailable');
  assert.equal(safeReason(new Error('unexpected token abc')), 'unavailable');
  assert.equal(safeReason(null, 'failed'), 'failed');
});
