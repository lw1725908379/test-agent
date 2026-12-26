/**
 * Framework-level login/session precondition for the Android Playwright suite.
 *
 * Layer: framework setup module. It owns the one-time authentication
 * precondition for a run and is wired as `globalSetup` in
 * `playwright.android.config.mjs`; specs consume the verified session instead
 * of implementing login. Aligned with the PC mature flow: bootstrap the test
 * account session once per run, persist an atomic local session cache and let
 * later runs/specs reuse it via `/api/realm/me` verification and cache restore.
 *
 * I/O & side effects: attaches the foreground Hybrid shell through an owned
 * temporary ADB forward, verifies the test backend, reuses a verified identity
 * or cached session (`.secrets/android-api-session.json`) and only calls the
 * API login when no usable session exists; writes sanitized evidence to
 * `.reports/runs/<runId>/framework-login.json`. No credential, token or openid
 * value is logged or returned. When the device is not configured, the
 * foreground is Unity (shell parked) or shell attach fails, the global setup
 * records `deferred` and does not block the run; the same framework helper is
 * invoked again once a spec legitimately reaches the shell.
 */
import path from 'node:path';
import {mkdir, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {loadEffectiveConfig} from './device-config.mjs';
import {
  readAccountConfig, verifyBackend, readIdentity, restoreApiSession, loginViaApi,
} from '../flows/account.mjs';
import {connectShell, resolvePackage, SHELL_ACTIVITY, UNITY_ACTIVITY} from '../device/app.mjs';

const SAVED_SESSION_UNUSABLE = /^env-block: saved session (unreadable|evaluation unavailable|server verification failed)$/;

/**
 * Reduce an unknown error to a short kebab reason code without leaking raw
 * stderr, credentials or tokens. Pure.
 */
export function safeReason(error, fallback = 'unavailable') {
  const message = String(error?.message ?? error ?? '');
  const match = message.match(/^(?:env-block|data-precondition|input-invalid|needs-human): ([a-z0-9-]+)$/i);
  if (match) return match[1].toLowerCase();
  return fallback;
}

/**
 * Read the current foreground Activity kind for the configured package using
 * read-only ADB `dumpsys activity activities`. Returns 'shell', 'unity',
 * 'other' or 'unavailable'; never throws.
 */
export function readForegroundActivity({adb, serial, packageName, timeoutMs = 8000} = {}) {
  if (!adb || !serial) return 'unavailable';
  let packageId;
  try { packageId = resolvePackage(packageName); } catch { return 'unavailable'; }
  try {
    const dump = execFileSync(adb, ['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], {
      encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const top = dump.split(/\r?\n/).find(line => line.includes('topResumedActivity=')) ?? '';
    if (top.includes(`${packageId}/${SHELL_ACTIVITY}`)) return 'shell';
    if (top.includes(`${packageId}/${UNITY_ACTIVITY}`)) return 'unity';
    return 'other';
  } catch {
    return 'unavailable';
  }
}

/**
 * Framework session precondition for a bound shell app. Reuses a verified live
 * identity, restores a cached session file (no credential login), and only
 * performs the API login when the cache is missing/expired and `allowLogin` is
 * true. Never touches the visible login form. `deps` is injectable for offline
 * tests. Returns {ok,status,source,loginRequests,identityStatus,reason?} where
 * status is 'reused' | 'signed-in-api' | 'login-required' | 'blocked' and
 * source is 'existing-session' | 'restored-cache' | 'api-login' | null.
 */
export async function ensureFrameworkShellSession({
  app, account, sessionPath = undefined, allowLogin = true, deps = {},
} = {}) {
  if (!app?.page || !account?.openid) throw new Error('env-block: framework session arguments required');
  const impl = {
    verifyBackend, readIdentity, restoreApiSession, loginViaApi, ...deps,
  };
  const options = typeof sessionPath === 'string' && sessionPath ? {sessionPath} : {};
  await impl.verifyBackend(app);
  const identity = await impl.readIdentity(app, account.openid);
  if (identity.status === 'verified') {
    return {ok: true, status: 'reused', source: 'existing-session', loginRequests: 0, identityStatus: 'verified', reason: null};
  }
  if (identity.status !== 'missing') {
    return {ok: false, status: 'blocked', source: null, loginRequests: 0,
      identityStatus: identity.status ?? 'unknown', reason: 'identity-unverifiable'};
  }
  let cached;
  try {
    cached = await impl.restoreApiSession(app, account, options);
  } catch (error) {
    if (!SAVED_SESSION_UNUSABLE.test(String(error?.message ?? ''))) throw error;
    cached = {status: 'unusable'};
  }
  if (cached.status === 'restored') {
    return {ok: true, status: 'reused', source: 'restored-cache', loginRequests: 0, identityStatus: 'verified', reason: null};
  }
  if (!allowLogin) {
    return {ok: false, status: 'login-required', source: null, loginRequests: 0,
      identityStatus: 'missing', reason: 'framework-login-required'};
  }
  const api = await impl.loginViaApi(app, account, options);
  if (api.status === 'signed-in-api') {
    return {ok: true, status: 'signed-in-api', source: 'api-login', loginRequests: 1, identityStatus: 'verified', reason: null};
  }
  return {ok: false, status: 'blocked', source: null, loginRequests: 0,
    identityStatus: 'missing', reason: 'shell-login-unverified'};
}

/**
 * Run the framework login precondition once for a foreground shell. When the
 * foreground is Unity (shell parked) or unknown the precondition is deferred
 * with `reuse:'unity-session'` or a reason instead of failing the run. The
 * owned shell connection (forward/CDP) is always closed in `finally`.
 * Injectable deps support offline tests. Returns a sanitized evidence object.
 */
export async function bootstrapFrameworkLogin({
  adb, serial, packageName, account, foreground = null,
  connect = connectShell, readForeground = readForegroundActivity,
  ensure = ensureFrameworkShellSession, deps = {},
} = {}) {
  const base = {layer: 'framework-login', loginRequests: 0};
  if (!adb || !serial) return {...base, ok: false, status: 'skipped', reason: 'device-not-configured', foreground: 'unavailable'};
  if (!account || typeof account.openid !== 'string' || !account.openid)
    return {...base, ok: false, status: 'skipped', reason: 'account-not-configured', foreground: 'unknown'};
  const fg = foreground ?? readForeground({adb, serial, packageName});
  if (fg === 'unity') {
    return {...base, ok: false, status: 'deferred', reason: 'unity-foreground-shell-parked',
      foreground: 'unity', reuse: 'unity-session'};
  }
  if (fg !== 'shell') {
    return {...base, ok: false, status: 'deferred', reason: `foreground-${fg || 'unknown'}`, foreground: fg || 'unknown'};
  }
  let app = null;
  try {
    app = await connect({adb, serial, packageName});
    const result = await ensure({app, account, deps});
    return {...base, ...result, foreground: 'shell', loginRequests: result.loginRequests ?? 0};
  } catch (error) {
    return {...base, ok: false, status: 'deferred', reason: `shell-bootstrap-${safeReason(error, 'failed')}`,
      foreground: 'shell'};
  } finally {
    if (app) { try { await app.close(); } catch { /* cleanup failure is reported by the next shell attach */ } }
  }
}

/**
 * Playwright `globalSetup` entry: execute the framework login precondition
 * once per run (best-effort, never throws), persist sanitized evidence under
 * `.reports/runs/<runId>/framework-login.json` and print one summary line.
 * `deps` allows offline tests to inject config/account/bootstrap/write hooks.
 */
export async function runFrameworkGlobalSetup({env = process.env, deps = {}} = {}) {
  const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const runId = /^[a-z0-9][a-z0-9-]{0,79}$/.test(env.RN_ANDROID_RUN_ID ?? '') ? env.RN_ANDROID_RUN_ID : 'local';
  const reportsDir = path.join(androidRoot, '.reports', 'runs', runId);
  const loadConfig = deps.loadEffectiveConfig ?? loadEffectiveConfig;
  const loadAccount = deps.readAccountConfig ?? readAccountConfig;
  const bootstrap = deps.bootstrapFrameworkLogin ?? bootstrapFrameworkLogin;
  let evidence;
  try {
    const config = (loadConfig({env})?.config) ?? {};
    const adb = env.RN_ANDROID_ADB || config.adbPath || null;
    const serial = env.RN_ANDROID_SERIAL || config.serial || null;
    const packageName = env.RN_ANDROID_PACKAGE || config.packageName || undefined;
    let account = null, accountReason = null;
    try { account = await loadAccount({scope: 'android-exclusive', exclusiveAccount: true}); }
    catch (error) { accountReason = safeReason(error, 'account-unavailable'); }
    if (!account) {
      evidence = {ok: false, status: 'skipped', reason: accountReason ?? 'account-not-configured',
        foreground: 'unknown', loginRequests: 0};
    } else {
      evidence = await bootstrap({adb, serial, packageName, account, env, deps: deps.bootstrapDeps ?? {}});
    }
  } catch (error) {
    evidence = {ok: false, status: 'deferred', reason: `framework-setup-${safeReason(error, 'failed')}`,
      foreground: 'unknown', loginRequests: 0};
  }
  const record = {
    schemaVersion: 1, layer: 'framework-global-setup', runId, at: new Date().toISOString(),
    ok: evidence.ok === true, status: evidence.status ?? 'deferred',
    foreground: evidence.foreground ?? 'unknown', source: evidence.source ?? null,
    reuse: evidence.reuse ?? null, loginRequests: evidence.loginRequests ?? 0,
    identityStatus: evidence.identityStatus ?? null, reason: evidence.reason ?? null,
  };
  const write = deps.writeEvidence ?? (async (file, body) => {
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, JSON.stringify(body, null, 2) + '\n');
  });
  const log = deps.log ?? (line => console.log(line));
  try { await write(path.join(reportsDir, 'framework-login.json'), record); } catch { /* evidence write is best-effort */ }
  try { log('[framework-login] ' + JSON.stringify(record)); } catch { /* logging must not fail setup */ }
  return record;
}

/** Playwright globalSetup default export. */
export default async function globalSetup() {
  await runFrameworkGlobalSetup();
}
