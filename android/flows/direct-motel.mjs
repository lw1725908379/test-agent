/**
 * ROW-019-032 shared "quick enter motel" precondition. Interface-only, no UI taps.
 *
 * Layer: flows. Owns the shell-side product API chain and the hybrid resume
 * navigation; device ownership, lease, result.json and screenshots stay with
 * the caller (spec/CLI). All device/page I/O is injectable for offline tests.
 *
 * 使用前提 (caller MUST satisfy before calling):
 *  1. 独占设备租约已由 caller 持有；同一时刻只有一个 flow 操作该设备。
 *  2. `app` 是已绑定、test 后端、shell 前台的 RED NAME Chromium 页（不是 Unity 场景页）。
 *     进入 shell 的可靠方式：`am force-stop <pkg>` 后 `am start --activity-clear-task`；
 *     普通 `am start` 或 `KEYCODE_BACK` 会把客户端卡在 Unity/transition，不要使用。
 *  3. `account` 来自 android-exclusive 专用账号（openid 仅用于会话匹配，不回显）。
 *  4. 目标 realm 存在于 `world.list`；`realm.join` 的 cycle_epoch 必须用
 *     `world.list.realms[realm].epoch`（权威当前值），不能用 sentence.epoch 或调用方猜测值，
 *     否则报 10006。
 *  5. 账号处于「已收网/有 verdict」状态时，`prepareVerdictReceipt` 必须先写回执，
 *     否则 recover 后的 wipeReport 会拦截开场；这是接口写入，不是点弹窗。
 *  6. `window.__game` 在本 QA 包被 VITE_STRIP_DEBUG_GLOBALS 剥离，`g.act('travel.go')`
 *     不可用；本 flow 用 hybrid `realm-scene=tavern` 路由（scenes.ts: tavern->motel）等价直达。
 *  7. 本 flow 只保证「导航已发起 + shell 侧归一成功」；场景就绪与起点归一由
 *     `waitMotelReady` 用只读 QA 独立验证，不能用 goto 成功代替。
 *
 * 副作用：realm.join 写入账号州服归属；verdict 回执写 sessionStorage/localStorage；
 * shell 页导航到 tavern resume。无产品源码改动，不写死显示文案作判据。
 */
import {verifyBackend, readIdentity, ensureAuthenticatedViaApi, loginViaApi, signOutRealmViaShell} from './account.mjs';
import {prepareVerdictReceipt} from './verdict-receipt.mjs';
import {buildRealmSceneRoute, MOTEL_REALM_SCENE, MOTEL_LOC_ID} from './lenny-start.mjs';
import {sanitizeError, sanitizeErrorMessage} from '../framework/error-evidence.mjs';

/** Pure evaluator for the bounded realm-normalization projection returned by the shell. */
export function evaluateRealmNormalization(value, {targetRealm = null} = {}) {
  const v = value && typeof value === 'object' ? value : {};
  if (v.ok !== true) {
    return {ok:false, stage:v.stage ?? 'unknown', code:v.code ?? null,
      reason:v.reason ?? 'realm-normalization-failed', epoch:null};
  }
  const epoch = Number(v.epoch);
  if (!Number.isInteger(epoch) || epoch <= 0)
    return {ok:false, stage:'epoch', code:null, reason:'authoritative-epoch-invalid', epoch};
  if (targetRealm !== null && String(v.targetRealm ?? '') !== String(targetRealm))
    return {ok:false, stage:'realm', code:null, reason:'target-realm-mismatch', epoch};
  if (!['already','joined'].includes(v.how))
    return {ok:false, stage:'how', code:null, reason:'normalization-how-invalid', epoch};
  return {ok:true, stage:null, code:null, reason:null, how:v.how, epoch,
    profile:v.profile ?? null, targetRealm:String(v.targetRealm)};
}

/**
 * Read-only, bounded realm normalization inside the authenticated shell:
 * profile.view -> world.list -> (realm.join if needed). Returns only a small
 * projection (no token/openid/raw profile). Pure w.r.t. product source.
 */
export async function normalizeRealmFromShell(app, account, {targetRealm, timeoutMs = 10000} = {}) {
  if (!app?.page || typeof app.page.evaluate !== 'function') throw new Error('env-block: shell-app-required');
  if (!account || typeof account.openid !== 'string' || !account.openid) throw new Error('env-block: account-required');
  if (typeof targetRealm !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(targetRealm)) throw new Error('env-block: target-realm-invalid');
  return app.page.evaluate(async ({expectedOpenid, realm, timeout}) => {
    const s = JSON.parse(sessionStorage.getItem('redname.realm.session') || 'null');
    if (!s?.token || s.openid !== expectedOpenid) return {ok:false, stage:'session', reason:'session-invalid'};
    const H = {'Content-Type':'application/json', 'X-Redname-Client-Proto':'83', Authorization:'Bearer '+s.token};
    const call = async (action, body) => {
      const r = await fetch('/api/realm/'+action, {method:'POST', headers:H,
        body:JSON.stringify({...body, op_id:crypto.randomUUID()}), signal:AbortSignal.timeout(timeout)});
      const j = await r.json().catch(()=>null);
      return {ok:r.ok && (j?.code===0 || j?.code===null), code:j?.code??null, http:r.status, data:j?.data??null};
    };
    const pv = await call('profile.view', {realm_id:'permanent', cycle_epoch:1});
    if (!pv.ok || !pv.data) return {ok:false, stage:'profile.view', code:pv.code, http:pv.http};
    const profile = {realm:pv.data.realm??null, epoch:pv.data.epoch??null,
      prisonCleared:pv.data.prison_cleared??null,
      hasSentence:pv.data.sentence!=null, verdict:pv.data.verdict??null};
    const worlds = await call('world.list', {realm_id:'permanent', cycle_epoch:1});
    const row = worlds.data?.realms?.[String(realm)];
    const epoch = Number(row?.epoch)||0;
    if (String(profile.realm)===String(realm) && epoch>0)
      return {ok:true, how:'already', profile, targetRealm:String(realm), epoch};
    if (!epoch) return {ok:false, stage:'world.list', reason:'realm-not-found', profile};
    const jr = await call('realm.join', {realm_id:String(realm), cycle_epoch:epoch});
    if (!jr.ok) return {ok:false, stage:'realm.join', code:jr.code, http:jr.http, profile, targetRealm:String(realm), epoch};
    return {ok:true, how:'joined', profile, targetRealm:String(realm), epoch};
  }, {expectedOpenid:account.openid, realm:targetRealm, timeout:timeoutMs});
}

/**
 * One interface-only entry into motel from the shell. Verifies the shell is
 * authenticated, normalizes the realm, prepares the verdict receipt, and
 * navigates to the tavern resume route. Returns `{ok, stage, reason, evidence}`;
 * never throws for precondition failures (caller decides how to persist them).
 * @param {Object} args
 * @param {Object} args.app bound shell app (Playwright page + assertBound/close)
 * @param {Object} args.account android-exclusive account
 * @param {string} [args.targetRealm='5']
 * @param {Object} [args.deps] injectable: verifyBackend, readIdentity, ensureAuthenticatedViaApi,
 *   signOut, login, rebind, normalize, prepareVerdictReceipt, buildRoute, goto, closeApp
 */
export async function enterMotelDirectly({
  app, account, targetRealm = '5', resume = true, freshLogin = false, deps = {},
} = {}) {
  const evidence = {
    targetRealm, auth:null, realm:null, verdict:null, route:null,
    documentLoaded:false, error:null,
  };
  const fail = (stage, reason) => ({ok:false, stage, reason, evidence});
  if (!app?.page || typeof app.page.goto !== 'function') return fail('app', 'env-block: shell-app-required');
  if (!account || typeof account.openid !== 'string' || !account.openid) return fail('account', 'env-block: account-required');
  if (typeof targetRealm !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(targetRealm)) return fail('realm', 'env-block: target-realm-invalid');

  const vb = deps.verifyBackend ?? verifyBackend;
  const ri = deps.readIdentity ?? readIdentity;
  const authFn = deps.ensureAuthenticatedViaApi ?? ensureAuthenticatedViaApi;
  const signOut = deps.signOut ?? signOutRealmViaShell;
  const login = deps.login ?? loginViaApi;
  const normalize = deps.normalize ?? normalizeRealmFromShell;
  const verdict = deps.prepareVerdictReceipt ?? prepareVerdictReceipt;
  const build = deps.buildRoute ?? buildRealmSceneRoute;
  const goto = deps.goto ?? (url => app.page.goto(url, {waitUntil:'domcontentloaded', timeout:30000}));
  const rebind = deps.rebind ?? (typeof app.rebindDocument === 'function' ? () => app.rebindDocument() : null);

  try {
    await vb(app);
    if (freshLogin) {
      // Cross-scene hop needs a NEW seat: sign out then log in via API, never
      // restore a cached session of the occupied city seat (Cursor guidance).
      const signedOut = await signOut(app, account);
      evidence.signOut = signedOut?.status ?? null;
      // logout 可能让 shell 文档换代；loginViaApi 的 assertBound 认 timeOrigin，
      // 不先 rebind 会直接 env-block: target changed。
      if (typeof rebind === 'function') await rebind();
      const auth = await login(app, account);
      evidence.auth = auth?.status ?? null;
    } else {
      const auth = await authFn(app, account);
      evidence.auth = auth?.status ?? null;
    }
    if ((await ri(app, account.openid)).status !== 'verified') return fail('identity', 'env-block: identity-unverified');
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('auth', `env-block: shell-auth-${sanitizeErrorMessage(error)}`);
  }

  let norm;
  try { norm = await normalize(app, account, {targetRealm}); }
  catch (error) { evidence.error = sanitizeError(error); return fail('realm', 'env-block: realm-normalization-unavailable'); }
  const normEval = evaluateRealmNormalization(norm, {targetRealm});
  evidence.realm = normEval;
  if (!normEval.ok) return fail('realm', `env-block: realm-normalization-${normEval.reason}`);

  try {
    // profile.view 已在 normalize 拿到：无 sentence 不需要写回执。freshLogin 后
    // 再打一次 profile.view 会在换代文档上变成 verdict receipt unavailable。
    if (normEval.profile?.hasSentence === true) {
      const receipt = await verdict(app, account);
      evidence.verdict = receipt?.status ?? null;
    } else {
      evidence.verdict = 'not-required';
    }
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('verdict', `env-block: verdict-receipt-unavailable:${sanitizeErrorMessage(error)}`);
  }

  let route;
  try {
    route = await build(app.page.url(), {realmScene:MOTEL_REALM_SCENE,
      realmId:targetRealm, cycleEpoch:normEval.epoch, resume});
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('route', 'env-block: realm-scene-route-invalid');
  }
  evidence.route = new URL(route).search;
  try {
    await goto(route);
    evidence.documentLoaded = true;
  } catch (error) {
    evidence.error = sanitizeError(error);
    return fail('navigate', 'env-block: tavern-resume-navigation-failed');
  }
  return {ok:true, stage:'done', reason:null, evidence, epoch:normEval.epoch};
}
