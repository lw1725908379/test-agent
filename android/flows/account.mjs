/**
 * Android account/identity and character-creation flow. Layer: flows, called
 * by specs with a bound shell `app` and a dedicated `account` obtained through
 * readAccountConfig. I/O and side effects owned here: reads `.secrets/*` and
 * (in the PC-isolated mode) `test/.session` + `test/.env.local`, same-origin
 * realm API writes inside the shell, in-page sessionStorage writes on login/
 * restore, and an atomic on-disk API-session cache under `.secrets`.
 * Credentials and tokens never enter a return value, URL or report — only
 * status codes leave. Identity scope/exclusive ownership must be declared by
 * the caller; this module never fabricates or locks a cross-host identity.
 */
import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// Read a UTF-8 JSON file relative to the repository root; parse errors surface.
const readJson = async name => JSON.parse(await readFile(path.join(root,name),'utf8'));
const defaultSessionPath=path.join(root,'.secrets','android-api-session.json');

// Default mode preserves the existing PC isolation gate. Standalone callers
// explicitly declare externally coordinated account ownership; no PC identity
// is fabricated and the declaration is not a cross-host lock.
/**
 * Load and return {user,password,openid} for the dedicated Android account.
 * `scope:'pc-isolated'` (default) additionally requires a distinct PC user and
 * openid; `scope:'android-exclusive'` requires `exclusiveAccount===true` as a
 * declaration of external ownership. Reads only config files; returns the
 * password to the caller (never logged). Throws `env-block` on config errors,
 * isolation conflicts or an undeclared exclusive scope.
 */
export async function readAccountConfig({scope='pc-isolated',exclusiveAccount=false}={}) {
  if(!['pc-isolated','android-exclusive'].includes(scope))throw new Error('env-block: identity scope invalid');
  const [login, expected] = await Promise.all([
    readJson('.secrets/android-login.json'), readJson('.secrets/android-test-session.json'),
  ]);
  if(!login.user || !login.password || login.user!==expected.user || !expected.openid ||
     expected.origin!=='https://rn-test.zaohua.top')throw new Error('env-block: android account config');
  if(scope==='android-exclusive'){
    if(exclusiveAccount!==true)throw new Error('env-block: account ownership unconfirmed');
  }else{
    const [pc,pcEnv]=await Promise.all([readJson('test/.session/game-session.json'),readFile(path.join(root,'test/.env.local'),'utf8')]);
    const match=pcEnv.match(/^\s*RN_USER\s*=\s*([^\r\n]*)/m);
    const pcUser=match?.[1]?.trim().replace(/^['"]|['"]$/g,'');
    if(!pc.openid || !pcUser || pcUser===login.user || expected.openid===pc.openid)throw new Error('env-block: account isolation');
  }
  return {user:login.user,password:login.password,openid:expected.openid};
}

/**
 * Assert the shell is bound and serving the test backend at the exact expected
 * origin, by reading `/__dev/env` in-page. No state is written. Throws
 * `env-block` on a wrong environment, wrong origin or a failed/unbound read;
 * returns nothing on success.
 */
export async function verifyBackend(app) {
  await app.assertBound();
  const env = await app.page.evaluate(async()=>{
    const r=await fetch('/__dev/env',{cache:'no-store',signal:AbortSignal.timeout(4000)});
    if(!r.ok)return null;
    const x=await r.json(); return {current:x.current,origin:x.origin};
  });
  if(env?.current!=='test' || env.origin!=='https://rn-test.zaohua.top') throw new Error('env-block: backend unverified');
}

/**
 * Verify the shell's session identity against `expectedOpenid` and the server.
 * Reads sessionStorage and POSTs `/api/realm/me` in-page; no writes. Returns
 * {status} of `verified`, `missing` (no/expired/invalid session), `mismatch`
 * (openid differs from expected or server) or `unavailable` (network/error).
 * Callers treat anything but `verified` as unusable; no exception is thrown.
 */
export async function readIdentity(app, expectedOpenid) {
  await app.assertBound();
  return app.page.evaluate(async expected=>{
    try {
      const s=JSON.parse(sessionStorage.getItem('redname.realm.session'));
      if (!s?.token || !s.openid) return {status:'missing'};
      if(s.openid!==expected) return {status:'mismatch'};
      if(typeof s.expires!=='number' || s.expires<=Date.now()/1000) return {status:'missing'};
      const r=await fetch('/api/realm/me',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.token},body:'{}',signal:AbortSignal.timeout(7000)});
      const j=await r.json(); const id=j.data?.openid ?? j.openid;
      if(r.status===401 || j.code===10002) return {status:'missing'};
      if(!r.ok || j.code!==0 || !id) return {status:'unavailable'};
      return {status:id===s.openid ? 'verified' : 'mismatch'};
    } catch { return {status:'unavailable'}; }
  }, expectedOpenid);
}

/**
 * Wait `ms` milliseconds before continuing a retry/backoff loop. No I/O or
 * state beyond the timer; resolves after the delay.
 */
async function sleep(ms) {
  await new Promise(resolve => setTimeout(resolve, ms));
}

// Same-origin realm write/read used by the API-only prelude. Only safe
// response metadata leaves the page; tokens, tickets and raw profile payloads
// never cross the bridge or enter reports.
/**
 * POST `body` to `/api/realm/<action>` inside the bound shell with the session
 * token and platform/build headers. `action` must be a short identifier and
 * `timeoutMs` (default 10000) is in milliseconds. Returns safe metadata only:
 * {status,http,code,reason,ok,dataStatus,hasTicket,loggedOut}; `status` is `ok`,
 * `rejected`, `session-invalid` (openid mismatch, no call made), or
 * `unavailable` (timeout/network). Throws `env-block` for an invalid action or
 * unbound shell. The token/ticket never leave the page.
 */
export async function postRealmFromShell(app, account, action, body, {timeoutMs=10000}={}) {
  if (typeof action !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/i.test(action))
    throw new Error('env-block: realm action invalid');
  await app.assertBound();
  return app.page.evaluate(async ({action,body,expectedOpenid,timeoutMs})=>{
    try {
      const s=JSON.parse(sessionStorage.getItem('redname.realm.session')||'null');
      if(!s?.token || !s.openid || s.openid!==expectedOpenid)
        return {status:'session-invalid',http:0,code:null,reason:'session-invalid',ok:false,loggedOut:false};
      const native=window.ForgeaxNative;
      const identity=native && native.__isWebFallback!==true ? native.rednameClientIdentity : null;
      const ua=navigator?.userAgent||'';
      let platform='web';
      if(identity?.platform==='ios' || identity?.platform==='android') platform=identity.platform;
      else if(/Android/i.test(ua)) platform='android';
      else if(/iPhone|iPad|iPod/i.test(ua) || (navigator?.platform==='MacIntel' && (navigator?.maxTouchPoints??0)>1)) platform='ios';
      const build=String(identity?.appBuild??'');
      const versionMatch=/^v?(\d+)(?:\s|·|$)/.exec(String(window.__BUILD_VERSION__??'').trim());
      const clientVersion=versionMatch && Number(versionMatch[1])>0 ? `0.1.${versionMatch[1]}` : '0.1.0';
      const headers={
        'Content-Type':'application/json',
        'Authorization':'Bearer '+s.token,
        'X-Redname-Client-Version':clientVersion,
        'X-Redname-Client-Proto':'83',
        'X-Redname-Client-Platform':platform,
      };
      if(identity && identity.platform===platform && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(identity.channel??'')) {
        headers['X-Redname-Client-Channel']=identity.channel;
        if(/^[1-9][0-9]{0,15}$/.test(build) && Number.isSafeInteger(Number(build))) headers['X-Redname-App-Build']=build;
      } else if(platform==='web') headers['X-Redname-Client-Channel']='web';
      const r=await fetch('/api/realm/'+action,{
        method:'POST',
        credentials:'same-origin',
        headers,
        body:JSON.stringify(body),
        signal:AbortSignal.timeout(timeoutMs),
      });
      let j=null;
      try { j=await r.json(); } catch {}
      const code=typeof j?.code==='number' ? j.code : null;
      const reason=typeof j?.reason==='string' ? j.reason : null;
      const data=j?.data && typeof j.data==='object' ? j.data : null;
      const ok=Boolean(r.ok && j?.ok!==false && (code===0 || (code===null && j && typeof j==='object' && 'data' in j)));
      return {
        status:ok ? 'ok' : 'rejected',
        http:r.status,
        code,
        reason,
        ok,
        dataStatus:typeof data?.status==='string' ? data.status : null,
        hasTicket:typeof data?.ticket==='string' && data.ticket.length>0,
        loggedOut:data?.logged_out===true,
      };
    } catch(error) {
      return {status:'unavailable',http:0,code:null,reason:error?.name==='TimeoutError'?'timeout':'network-error',ok:false,loggedOut:false};
    }
  },{action,body,expectedOpenid:account.openid,timeoutMs});
}

/**
 * Sign out the dedicated account through the product's direct HTTP contract
 * `POST /api/realm/logout` inside the bound shell, then clear local login
 * keys and verify the account is no longer authenticated.
 *
 * The logout request uses `postRealmFromShell` (current shell session token +
 * same-origin credentials); no GM/Admin call and no UI click. Local cleanup
 * mirrors the product's `setRealmSession(null)` storage keys
 * (`redname.realm.session`, `redname.ace.registeredUser`). Verification
 * removes the Authorization header from `POST /api/realm/me` and requires a
 * non-authenticated response; both local keys must be absent. Returns safe
 * metadata only: `{status:'signed-out'|'failed',reason,logout,me,local}`.
 * Native MSDK/channel logout is not performed by this HTTP-only helper.
 * @param {{page:Object,assertBound:Function}} app bound shell adapter
 * @param {{openid:string}} account dedicated account identity
 * @param {{timeoutMs?:number}} [options] request timeout in ms (default 15000)
 */
export async function signOutRealmViaShell(app, account, {timeoutMs=15000}={}) {
  if (!app?.page || typeof app.assertBound !== 'function' || !account?.openid)
    throw new Error('env-block: sign-out arguments required');
  await app.assertBound();
  const logout = await postRealmFromShell(app, account, 'logout', {}, {timeoutMs});
  const logoutSummary = {
    status: logout.status, http: logout.http, code: logout.code, loggedOut: logout.loggedOut === true,
  };
  if (logout.status !== 'ok' || logout.loggedOut !== true) {
    return {
      status: 'failed',
      reason: logout.status === 'ok' ? 'logout-not-acknowledged' : `logout-${logout.status}`,
      logout: logoutSummary, me: null, local: null,
    };
  }
  const verify = await app.page.evaluate(async ({timeoutMs: verifyTimeoutMs}) => {
    const out = {
      local: {realmSessionCleared:false, aceRegistrationCleared:false},
      me: {http:0, code:null, unauthenticated:false, error:null},
    };
    try {
      sessionStorage.removeItem('redname.realm.session');
      out.local.realmSessionCleared = sessionStorage.getItem('redname.realm.session') === null;
      sessionStorage.removeItem('redname.ace.registeredUser');
      out.local.aceRegistrationCleared = sessionStorage.getItem('redname.ace.registeredUser') === null;
    } catch { return out; }
    try {
      const native = window.ForgeaxNative;
      const identity = native && native.__isWebFallback !== true ? native.rednameClientIdentity : null;
      const ua = navigator?.userAgent || '';
      let platform = 'web';
      if (identity?.platform === 'ios' || identity?.platform === 'android') platform = identity.platform;
      else if (/Android/i.test(ua)) platform = 'android';
      else if (/iPhone|iPad|iPod/i.test(ua) || (navigator?.platform === 'MacIntel' && (navigator?.maxTouchPoints ?? 0) > 1)) platform = 'ios';
      const headers = {
        'Content-Type': 'application/json',
        'X-Redname-Client-Proto': '83',
        'X-Redname-Client-Platform': platform,
      };
      if (identity && identity.platform === platform && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(identity.channel ?? '')) {
        headers['X-Redname-Client-Channel'] = identity.channel;
      } else if (platform === 'web') headers['X-Redname-Client-Channel'] = 'web';
      const r = await fetch('/api/realm/me', {
        method: 'POST', credentials: 'same-origin', headers, body: '{}',
        signal: AbortSignal.timeout(verifyTimeoutMs),
      });
      let j = null;
      try { j = await r.json(); } catch {}
      const code = typeof j?.code === 'number' ? j.code : null;
      const openid = j?.data?.openid ?? j?.openid;
      const authenticated = Boolean(r.ok && code === 0 && typeof openid === 'string' && openid);
      out.me = {http: r.status, code, unauthenticated: !authenticated, error: null};
    } catch (error) {
      out.me = {
        http: 0, code: null, unauthenticated: false,
        error: error?.name === 'TimeoutError' ? 'timeout' : 'network-error',
      };
    }
    return out;
  }, {timeoutMs});
  const localOk = verify?.local?.realmSessionCleared === true && verify?.local?.aceRegistrationCleared === true;
  const meOk = verify?.me?.unauthenticated === true;
  if (!localOk || !meOk) {
    return {
      status: 'failed',
      reason: !localOk ? 'local-session-not-cleared' : 'me-still-authenticated',
      logout: logoutSummary,
      me: verify?.me ?? null,
      local: verify?.local ?? null,
    };
  }
  return {
    status: 'signed-out',
    logout: logoutSummary,
    me: {http: verify.me.http, code: verify.me.code, unauthenticated: true},
    local: {realmSessionCleared: true, aceRegistrationCleared: true},
  };
}

/** Product titles for the login-invalid/session-expired exit notice. */
const SESSION_EXPIRED_TITLES = new Set(['登录已失效', 'Session expired']);
// Mirror of the query keys stripped by product mainMenuURL (net/realmApi.ts:649-654).
const MAIN_MENU_STRIPPED_KEYS = ['realm-scene','realm','epoch','location','battle','clan','resume','enterBattle','_v','_upgradeFrom','main-menu'];
const sleepMs = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Read the product's persisted account-exit notice and modal state inside the
 * bound shell without clicking any control. Returns bounded title/body text
 * for classification only; callers must not persist them.
 */
async function readAccountExitNotice(app) {
  return app.page.evaluate(() => {
    const raw = sessionStorage.getItem('redname.account.ban');
    let title = null, body = null;
    try {
      const parsed = raw ? JSON.parse(raw) : null;
      if (typeof parsed?.title === 'string') title = parsed.title.slice(0, 80);
      if (typeof parsed?.body === 'string') body = parsed.body.slice(0, 160);
    } catch { /* malformed notice is treated as present but unrecognized */ }
    const modal = document.querySelector('[data-rn-component="account-ban-modal"]');
    const modalPresent = Boolean(modal);
    const labels = modal
      ? [...modal.querySelectorAll('button')].map(b => (b.textContent || '').trim()).filter(Boolean).slice(0, 4)
      : [];
    return {
      persisted: raw !== null, title, body, modalPresent,
      modalVisible: Boolean(modal && (modal.offsetParent !== null || modal.getClientRects().length > 0)),
      labels,
    };
  });
}

/** Classify whether a persisted notice is the login-invalid/session-expired kick prompt. */
function isSessionExpiredNotice(probe) {
  const title = String(probe?.title ?? '').trim();
  const body = String(probe?.body ?? '').trim();
  return SESSION_EXPIRED_TITLES.has(title) || /登录已失效|Session expired/i.test(body);
}

/** Remove product mainMenuURL-stripped query keys from the current shell URL. */
function shellMainMenuUrl(currentUrl) {
  const url = new URL(currentUrl);
  for (const key of MAIN_MENU_STRIPPED_KEYS) url.searchParams.delete(key);
  return url.href;
}

/**
 * Replace clicking the account-exit modal's `我知道了`/`Got it` button with the
 * product's own confirm side effects: call `POST /api/realm/logout`, clear the
 * persisted exit notice + online/realm/ACE local keys, and reload the shell main
 * menu URL. The product exposes no exported dismiss API or global handle; this
 * mirrors `accountPenaltyView.ts:88-96` (onConfirm) without DOM input.
 *
 * Only handles the login-invalid/session-expired notice (`登录已失效` /
 * `Session expired`); other notices such as account bans return
 * `unsupported-notice` untouched. Waits up to `waitMs` for a notice to arrive
 * (the server sends the kicked frame on periodic WS verification). Returns
 * sanitized metadata only: `{status:'cleared'|'not-required'|'unsupported-notice'|'failed',
 * reason?, evidence:{...}}`; never returns raw notice text or tokens.
 * @param {{page:Object,assertBound:Function}} app bound shell adapter
 * @param {{timeoutMs?:number, waitMs?:number, pollMs?:number}} [options]
 */
export async function confirmAccountExitNoticeViaShell(app, { timeoutMs = 15000, waitMs = 0, pollMs = 250 } = {}) {
  if (!app?.page || typeof app.assertBound !== 'function')
    throw new Error('env-block: account-exit-notice arguments required');
  await app.assertBound();
  const requestTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000;
  const maxWait = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0;
  const interval = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 250;
  let probe = await readAccountExitNotice(app);
  const deadline = performance.now() + maxWait;
  while (!probe.persisted && !probe.modalPresent && performance.now() < deadline) {
    await sleepMs(Math.min(interval, Math.max(0, deadline - performance.now())));
    probe = await readAccountExitNotice(app);
  }
  const evidence = {
    persistedBefore: probe.persisted === true,
    modalPresentBefore: probe.modalPresent === true,
    modalVisibleBefore: probe.modalVisible === true,
    confirmLabelPresent: Array.isArray(probe.labels) && probe.labels.some(label => label === '我知道了' || /got it/i.test(label)),
    noticeKind: null,
    logout: null,
    local: null,
    navigation: 'not-required',
    modalPresentAfter: null,
    persistedAfter: null,
  };
  if (!probe.persisted && !probe.modalPresent)
    return { status: 'not-required', evidence };
  if (!isSessionExpiredNotice(probe))
    return { status: 'unsupported-notice', reason: 'notice-not-session-expired', evidence };
  evidence.noticeKind = 'session-expired';

  const cleanup = await app.page.evaluate(async ({ timeoutMs: requestTimeout }) => {
    const out = {
      logout: { status: 'unavailable', http: 0, code: null, loggedOut: false },
      local: {
        noticeCleared: false, realmSessionCleared: false, aceRegistrationCleared: false,
        onlineSessionCleared: false, onlineLocalTokenCleared: false,
      },
    };
    try {
      const native = window.ForgeaxNative;
      const identity = native && native.__isWebFallback !== true ? native.rednameClientIdentity : null;
      const ua = navigator?.userAgent || '';
      let platform = 'web';
      if (identity?.platform === 'ios' || identity?.platform === 'android') platform = identity.platform;
      else if (/Android/i.test(ua)) platform = 'android';
      else if (/iPhone|iPad|iPod/i.test(ua) || (navigator?.platform === 'MacIntel' && (navigator?.maxTouchPoints ?? 0) > 1)) platform = 'ios';
      const headers = {
        'Content-Type': 'application/json',
        'X-Redname-Client-Proto': '83',
        'X-Redname-Client-Platform': platform,
      };
      if (identity && identity.platform === platform && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(identity.channel ?? '')) {
        headers['X-Redname-Client-Channel'] = identity.channel;
      } else if (platform === 'web') headers['X-Redname-Client-Channel'] = 'web';
      try {
        const current = JSON.parse(sessionStorage.getItem('redname.realm.session') || 'null');
        if (typeof current?.token === 'string' && current.token) headers.Authorization = 'Bearer ' + current.token;
      } catch { /* no usable session token: logout without Authorization still clears cookie */ }
      try {
        const r = await fetch('/api/realm/logout', {
          method: 'POST', credentials: 'same-origin', headers, body: '{}',
          signal: AbortSignal.timeout(requestTimeout),
        });
        let j = null;
        try { j = await r.json(); } catch {}
        out.logout = {
          status: r.ok ? 'ok' : 'rejected', http: r.status,
          code: typeof j?.code === 'number' ? j.code : null,
          loggedOut: j?.data?.logged_out === true,
        };
      } catch (error) {
        out.logout = {
          status: error?.name === 'TimeoutError' ? 'timeout' : 'network-error',
          http: 0, code: null, loggedOut: false,
        };
      }
    } catch {
      out.logout = { status: 'unavailable', http: 0, code: null, loggedOut: false };
    }
    try {
      sessionStorage.removeItem('redname.account.ban');
      out.local.noticeCleared = sessionStorage.getItem('redname.account.ban') === null;
      sessionStorage.removeItem('redname.realm.session');
      out.local.realmSessionCleared = sessionStorage.getItem('redname.realm.session') === null;
      sessionStorage.removeItem('redname.ace.registeredUser');
      out.local.aceRegistrationCleared = sessionStorage.getItem('redname.ace.registeredUser') === null;
      const sessionKeys = [];
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key) sessionKeys.push(key);
      }
      for (const key of sessionKeys) {
        if (/^robrun\.online\.(?:session|sessionName|recover)(?:\..*)?$/.test(key)) sessionStorage.removeItem(key);
      }
      let remainingSession = false;
      for (let i = 0; i < sessionStorage.length; i++) {
        const key = sessionStorage.key(i);
        if (key && /^robrun\.online\.(?:session|sessionName|recover)(?:\..*)?$/.test(key)) remainingSession = true;
      }
      out.local.onlineSessionCleared = !remainingSession;
      const localKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) localKeys.push(key);
      }
      for (const key of localKeys) {
        if (/^robrun\.online\.token(?:\..*)?$/.test(key)) localStorage.removeItem(key);
      }
      let remainingLocal = false;
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && /^robrun\.online\.token(?:\..*)?$/.test(key)) remainingLocal = true;
      }
      out.local.onlineLocalTokenCleared = !remainingLocal;
    } catch {
      out.local.failed = true;
    }
    return out;
  }, { timeoutMs: requestTimeout });
  evidence.logout = cleanup?.logout ?? evidence.logout;
  evidence.local = cleanup?.local ?? null;
  const localOk = cleanup?.local?.noticeCleared === true &&
    cleanup?.local?.realmSessionCleared === true &&
    cleanup?.local?.aceRegistrationCleared === true &&
    cleanup?.local?.onlineSessionCleared === true &&
    cleanup?.local?.onlineLocalTokenCleared === true &&
    cleanup?.local?.failed !== true;
  if (!localOk)
    return { status: 'failed', reason: 'local-notice-not-cleared', evidence };

  try {
    const target = shellMainMenuUrl(app.page.url());
    await app.page.goto(target, { waitUntil: 'domcontentloaded', timeout: requestTimeout });
    let after = await readAccountExitNotice(app);
    const afterDeadline = performance.now() + 5000;
    while ((after.persisted || after.modalPresent) && performance.now() < afterDeadline) {
      await sleepMs(interval);
      after = await readAccountExitNotice(app);
    }
    evidence.navigation = 'main-menu-reload';
    evidence.modalPresentAfter = after.modalPresent === true;
    evidence.persistedAfter = after.persisted === true;
    if (evidence.persistedAfter || evidence.modalPresentAfter)
      return { status: 'failed', reason: 'notice-still-present-after-reload', evidence };
  } catch {
    evidence.navigation = 'failed';
    return { status: 'failed', reason: 'main-menu-reload-failed', evidence };
  }
  return { status: 'cleared', evidence };
}

// Login runs inside the verified Android shell. Credentials never enter a URL,
// test attachment or return value. The shell reload is required because the
// product also caches the realm session in module memory.
/**
 * Log in via the same-origin API and persist an atomic session cache. Requires
 * a bound test shell and `account` {user,password,openid}; `sessionPath` defaults
 * under `.secrets`. Writes sessionStorage in-page and a 0600 file via temp+rename;
 * then reloads and rebinds the shell. Returns {status:'signed-in-api'} or
 * {status:'unsupported'} when the endpoint is absent. Throws `env-block` on
 * rejected/unverified login, persistence failure or a failed session restore.
 * A partial state is left for the caller, never retried in the reload step.
 */
export async function loginViaApi(app, account, {sessionPath=defaultSessionPath}={}) {
  await verifyBackend(app);
  await app.assertBound();
  let result;
  try {
    result=await app.page.evaluate(async ({user,password,expectedOpenid})=>{
      try {
        const u=new URL(location.href);
        if(u.protocol!=='http:' || u.hostname!=='127.0.0.1' || u.pathname!=='/index.html' || document.title!=='RED NAME') return {status:'target-invalid'};
        const deviceKey='redname.tlog.device_id';
        let device=localStorage.getItem(deviceKey)?.trim() ?? '';
        if(!/^[A-Za-z0-9_-]{8,64}$/.test(device)) {device=crypto.randomUUID();localStorage.setItem(deviceKey,device);}
        const native=window.ForgeaxNative;
        const identity=native?.rednameClientIdentity;
        const platform=identity?.platform==='android' || /Android/i.test(navigator.userAgent) ? 'android' : 'web';
        const build=String(identity?.appBuild??'');
        const versionMatch=String(window.__BUILD_VERSION__??'').match(/^v?(\d+)(?:\s|·|$)/);
        const headers={'Content-Type':'application/json','X-Redname-Client-Version':versionMatch?`0.1.${versionMatch[1]}`:'0.1.0',
          'X-Redname-Client-Proto':'83','X-Redname-Client-Platform':platform,
          'X-Redname-Ace-Platform':platform==='android'?'1':'99','X-Redname-Device-Id':device};
        if(identity?.platform===platform && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(identity.channel??'')) {
          headers['X-Redname-Client-Channel']=identity.channel;
          if(/^[1-9][0-9]{0,15}$/.test(build) && Number.isSafeInteger(Number(build))) headers['X-Redname-App-Build']=build;
        } else if(platform==='web') headers['X-Redname-Client-Channel']='web';
        const r=await fetch('/api/realm/login',{method:'POST',credentials:'same-origin',headers,
          body:JSON.stringify({name:user,password,op_id:crypto.randomUUID()}),signal:AbortSignal.timeout(10000)});
        if(r.status===404 || r.status===405 || r.status===501) return {status:'unsupported'};
        let j;try {j=await r.json();} catch {return {status:'invalid-response'};}
        const data=j?.data??j;
        if(!r.ok || (typeof j?.code==='number' && j.code!==0)) return {status:'rejected'};
        const expires=Number(data?.expires);
        if(data?.openid!==expectedOpenid || typeof data?.token!=='string' || !data.token ||
           !Number.isFinite(expires) || expires<=Date.now()/1000) return {status:'identity-or-session-invalid'};
        const session={openid:data.openid,token:data.token,expires};
        const verify=await fetch('/api/realm/me',{method:'POST',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Redname-Client-Proto':'83',Authorization:'Bearer '+session.token},
          body:'{}',signal:AbortSignal.timeout(7000)});
        const me=await verify.json();
        if(!verify.ok || me.code!==0 || (me.data?.openid??me.openid)!==expectedOpenid) return {status:'identity-unverified'};
        sessionStorage.setItem('redname.realm.session',JSON.stringify(session));
        return {status:'ok',session};
      } catch {return {status:'unavailable'};}
    },{user:account.user,password:account.password,expectedOpenid:account.openid});
  } catch { throw new Error('env-block: api login evaluation unavailable'); }
  if(result?.status==='unsupported') return {status:'unsupported'};
  if(result?.status!=='ok' || result.session?.openid!==account.openid ||
     typeof result.session?.token!=='string' || !result.session.token ||
     !Number.isFinite(result.session?.expires) || result.session.expires<=Date.now()/1000)
    throw new Error('env-block: api login rejected or unverified');
  // A separate file avoids clobbering the existing Android identity baseline.
  const target=sessionPath;
  const temp=target+'.'+randomUUID()+'.tmp';
  try {
    await writeFile(temp,JSON.stringify({...result.session,origin:'https://rn-test.zaohua.top'})+'\n',{mode:0o600,flag:'wx'});
    await rename(temp,target);
  } catch { await unlink(temp).catch(()=>{});throw new Error('env-block: api session persistence failed'); }
  // A failed reload can leave the document changed; do not retry a login there.
  await reloadAndVerify(app,account);
  return {status:'signed-in-api'};
}

/**
 * Reload the shell after a session write, rebind its document handle, then
 * re-verify backend and identity. A failed reload leaves the document changed
 * and throws `env-block` without retry; on success the restored server session
 * must verify or an `env-block` error is raised. Owns no cache file.
 */
async function reloadAndVerify(app,account) {
  try {await app.page.reload({waitUntil:'domcontentloaded',timeout:20000});}
  catch {throw new Error('env-block: api session reload failed');}
  if(typeof app.rebindDocument!=='function') throw new Error('env-block: shell rebind unavailable');
  await app.rebindDocument();
  await verifyBackend(app);
  if((await readIdentity(app,account.openid)).status!=='verified') throw new Error('env-block: api session not restored');
}

/**
 * Restore a previously cached API session into the shell if it is still valid.
 * Reads the 0600 cache at `sessionPath` and verifies the token against
 * `/api/realm/me` before writing sessionStorage; reloads/rebinds on success.
 * Returns {status} of `restored`, `missing` (no cache file), or `expired`
 * (locally or server-side). Throws `env-block` on an unreadable/mismatched
 * cache or a failed verification/reload. Never deletes the cache; a valid
 * existing session is reused without a second login.
 */
export async function restoreApiSession(app,account,{sessionPath=defaultSessionPath}={}) {
  let session;
  try {session=JSON.parse(await readFile(sessionPath,'utf8'));}
  catch(error) {if(error.code==='ENOENT') return {status:'missing'};throw new Error('env-block: saved session unreadable');}
  if(session.origin!=='https://rn-test.zaohua.top' || session.openid!==account.openid ||
      typeof session.token!=='string' || !session.token || !Number.isFinite(session.expires))
    throw new Error('env-block: saved session identity mismatch');
  if(session.expires<=Date.now()/1000) return {status:'expired'};
  await verifyBackend(app);
  await app.assertBound();
  let restored;
  try {
    restored=await app.page.evaluate(async ({openid,token,expires})=>{
      try {
        const u=new URL(location.href);
        if(u.protocol!=='http:' || u.hostname!=='127.0.0.1' || u.pathname!=='/index.html' || document.title!=='RED NAME') return 'target-invalid';
        const existing=JSON.parse(sessionStorage.getItem('redname.realm.session')||'null');
        if(existing?.openid && existing.openid!==openid) return 'identity-unverified';
        if(existing?.token && Number(existing.expires)>Date.now()/1000) return 'existing-session';
        const r=await fetch('/api/realm/me',{method:'POST',credentials:'same-origin',
          headers:{'Content-Type':'application/json','X-Redname-Client-Proto':'83',Authorization:'Bearer '+token},
          body:'{}',signal:AbortSignal.timeout(7000)});
        if(r.status===401) return 'expired';
        let j=null;try { j=await r.json(); } catch { return 'identity-unverified'; }
        if(j.code===10002 || j.code===40002) return 'expired';
        if(!r.ok || j.code!==0 || (j.data?.openid??j.openid)!==openid) return 'identity-unverified';
        sessionStorage.setItem('redname.realm.session',JSON.stringify({openid,token,expires}));
        return 'verified';
      }catch{return 'unavailable';}
    },session);
  } catch {throw new Error('env-block: saved session evaluation unavailable');}
  if(restored==='expired') return {status:'expired'};
  if(restored==='existing-session') {
    const state=await readIdentity(app,account.openid);
    if(state.status==='verified') return {status:'restored'};
    if(state.status==='missing') return {status:'expired'};
    throw new Error('env-block: saved session server verification failed');
  }
  if(restored!=='verified') throw new Error('env-block: saved session server verification failed');
  await reloadAndVerify(app,account);
  return {status:'restored'};
}

/**
 * Retry `predicate` every 300ms until it returns a truthy result or `timeoutMs`
 * (default 20000, milliseconds) elapses. Returns the first truthy result;
 * throws `env-block: account transition timeout` on expiry. `predicate` may
 * throw to abort early. No state of its own beyond the timer loop.
 */
async function poll(predicate, timeoutMs=20000) {
  const end=Date.now()+timeoutMs;
  do { const result=await predicate(); if(result) return result; await new Promise(r=>setTimeout(r,300)); } while(Date.now()<end);
  throw new Error('env-block: account transition timeout');
}

/**
 * Bring the shell to an authenticated state for `account`, reusing a verified
 * identity, a restorable cached session or an API login before falling back to
 * the visible Account form. Inputs in-page via native value setters keep the
 * password out of Playwright action logs. Returns {status} of `reused`,
 * `signed-in-api` or `signed-in`. Throws `env-block` when a present account
 * cannot be verified, the form is unavailable, or identity never confirms.
 * `options` are forwarded to session restore/login (e.g. sessionPath).
 */
export async function ensureAuthenticated(app, account, options={}) {
  await verifyBackend(app);
  let identity=await readIdentity(app,account.openid);
  if(identity.status==='verified') return {status:'reused'};
  if(identity.status!=='missing') throw new Error('env-block: existing account cannot be verified');
  try {
    const cached=await restoreApiSession(app,account,options);
    if(cached.status==='restored') return {status:'reused'};
    const api=await loginViaApi(app,account,options);
    if(api.status==='signed-in-api') return api;
  } catch(error) {
    const message=String(error?.message??'');
    // A stale Hybrid returning handoff can overwrite the freshly written
    // session on reload. If the shell document is still usable, fall back to
    // the product's visible in-place sign-in form instead of reloading again.
    if(!/^env-block: (saved session server verification failed|api session not restored|api session reload failed)$/.test(message)) throw error;
  }
  const page=app.page;
  const accountButton=page.getByRole('button',{name:'Account',exact:true});
  if(await accountButton.isVisible().catch(()=>false)) await app.tap(accountButton);
  const user=page.getByRole('textbox',{name:'Account',exact:true});
  const password=page.locator('input[type=password][aria-label="Password"]');
  const submit=page.getByRole('button',{name:'Sign in',exact:true});
  if(await user.count()!==1 || await password.count()!==1 || await submit.count()!==1) throw new Error('env-block: login form unavailable');
  await verifyBackend(app);
  // Avoid Playwright action logs containing the password; dispatch input events in the shell form.
  try {
    await page.evaluate(({u,p})=>{
      const fields=[document.querySelector('input[aria-label="Account"]'),document.querySelector('input[type="password"][aria-label="Password"]')];
      if(fields.some(x=>!x)) throw new Error('fields');
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      for(const [field,value] of fields.map((field,i)=>[field,i===0?u:p])) { set.call(field,value); field.dispatchEvent(new Event('input',{bubbles:true})); field.dispatchEvent(new Event('change',{bubbles:true})); }
    },{u:account.user,p:account.password});
  } catch { throw new Error('env-block: login input failed'); }
  await verifyBackend(app);
  await app.tap(submit);
  identity=await poll(async()=>{const x=await readIdentity(app,account.openid);if(x.status==='mismatch') throw new Error('env-block: account mismatch');return x.status==='verified' ? x : null;});
  return {status:'signed-in'};
}

// Strict API-only authentication for automation: never opens or fills the
// Account form when the API path cannot verify the intended identity.
/**
 * Bring the shell to an authenticated state using only the API path: reuse a
 * verified identity, restore a cached session, then API login — never the UI
 * form. Returns {status} of `reused` or `signed-in-api`. Throws `env-block` when
 * identity cannot be verified or the API login fails. An unreadable/unavailable
 * cache, a stale cached session (server-invalidated token such as HTTP 200 /
 * code 40002 or failed `/me` verification), or an expired cache is treated as
 * unusable and falls through to `loginViaApi`; identity-mismatched cache files
 * still fail closed. `options` are forwarded to session restore/login.
 */
export async function ensureAuthenticatedViaApi(app, account, options={}) {
  await verifyBackend(app);
  const identity=await readIdentity(app,account.openid);
  if(identity.status==='verified') return {status:'reused',source:'existing-session'};
  if(identity.status!=='missing') throw new Error('env-block: existing account cannot be verified');
  let cached;
  try {
    cached=await restoreApiSession(app,account,options);
  } catch(error) {
    if(!/^env-block: saved session (unreadable|evaluation unavailable|server verification failed)$/.test(String(error?.message??''))) throw error;
    cached={status:'unusable'};
  }
  if(cached.status==='restored') return {status:'reused',source:'restored-cache'};
  const api=await loginViaApi(app,account,options);
  if(api.status==='signed-in-api') return {...api,source:'api-login'};
  throw new Error('env-block: shell-login-unverified');
}

/**
 * Read the authoritative account profile from `/api/realm/profile.view` in the
 * bound shell. Returns a safe projection {hasName,aliasLocked,realm,epoch,
 * prisonCleared,hasSentence}; raw profile/token never cross the bridge. Throws
 * `env-block: profile unavailable` when the session, response or required
 * fields are missing. Read-only; no state is written.
 */
export async function readProfile(app) {
  await app.assertBound();
  const result=await app.page.evaluate(async()=>{
    try {
      const s=JSON.parse(sessionStorage.getItem('redname.realm.session'));
      if(!s?.token)return null;
      const r=await fetch('/api/realm/profile.view',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.token,'X-Redname-Client-Proto':'83'},body:JSON.stringify({realm_id:'permanent',cycle_epoch:1,op_id:crypto.randomUUID()}),signal:AbortSignal.timeout(7000)});
      const j=await r.json(); if(!r.ok || j.code!==0 || !j.data)return null;
      if(typeof j.data.name!=='string' || typeof j.data.realm!=='string' || typeof j.data.prison_cleared!=='boolean') return null;
      return {hasName:!!j.data.name,aliasLocked:j.data.alias_locked??null,realm:j.data.realm,epoch:j.data.epoch??null,prisonCleared:j.data.prison_cleared,hasSentence:!!j.data.sentence};
    } catch {return null;}
  });
  if(!result) throw new Error('env-block: profile unavailable');
  return result;
}

/**
 * Check a nickname against the product alias rules: 3-24 ASCII letters/digits/
 * spaces, not all digits, no leading/trailing or doubled spaces. Pure predicate;
 * no normalization is applied — an invalid value must be rejected, not fixed.
 */
function validNickname(nickname) {
  return typeof nickname==='string' && /^[A-Za-z0-9 ]{3,24}$/.test(nickname) &&
    !/^\d+$/.test(nickname) && nickname.trim()===nickname && !nickname.includes('  ');
}

// API-only character creation for the reset/creation gate. It posts the
// product's profile.alias contract and confirms the authoritative profile.
/**
 * Create the character via the API only, without touching the creation form.
 * Requires verified identity and a valid `nickname`; retries profile.alias on
 * retryable errors up to `maxAttempts` (default 4) with linear
 * `retryDelayMs` backoff (default 1500, ms), then polls readProfile until
 * `timeoutMs` (default 30000, ms) at `pollMs` (default 400, ms). Returns
 * {status:'reused'|'created',profile,...attempts/http/code}. Throws `env-block`
 * for an invalid/locked alias or an unconfirmed profile; error objects carry
 * http/code/reason. Writes only the product's alias state.
 */
export async function ensureCharacterViaApi(app, account, {
  nickname,
  timeoutMs=30000,
  pollMs=400,
  maxAttempts=4,
  retryDelayMs=1500,
}={}) {
  await verifyBackend(app);
  if((await readIdentity(app,account.openid)).status!=='verified') throw new Error('env-block: account unverified');
  let profile=await readProfile(app);
  if(profile.hasName) return {status:'reused',profile,aliasAttempts:0,http:null,code:null};
  if(profile.aliasLocked===true) throw new Error('data-precondition: alias-locked');
  if(!validNickname(nickname)) throw new Error('env-block: nickname invalid');
  const attemptsLimit=Number.isSafeInteger(maxAttempts) && maxAttempts>=1 && maxAttempts<=4 ? maxAttempts : 4;
  const backoff=Number.isFinite(retryDelayMs) && retryDelayMs>=0 ? retryDelayMs : 1500;
  let last={http:0,code:null,reason:'not-attempted',ok:false};
  for(let attempt=1;attempt<=attemptsLimit;attempt++){
    last=await postRealmFromShell(app,account,'profile.alias',{op_id:randomUUID(),alias:nickname},{timeoutMs:15000});
    last.attempt=attempt;
    if(last.status==='ok' && last.ok) break;
    if(last.status==='session-invalid') throw new Error('env-block: account unverified');
    const retryable=last.status==='unavailable' || last.http===0 || last.http>=500 || last.http<200 || last.http>=300 || last.code===10009;
    if(!retryable || attempt===attemptsLimit){
      const error=new Error('env-block: character alias not confirmed');
      error.http=last.http;
      error.code=last.code;
      error.reason=last.reason??null;
      throw error;
    }
    await sleep(backoff*attempt);
  }
  if(!(last.status==='ok' && last.ok)){
    const error=new Error('env-block: character alias not confirmed');
    error.http=last.http;
    error.code=last.code;
    error.reason=last.reason??null;
    throw error;
  }
  const deadline=Date.now()+(Number.isFinite(timeoutMs) && timeoutMs>=0 ? timeoutMs : 30000);
  const wait=Number.isFinite(pollMs) && pollMs>=0 ? pollMs : 400;
  let after=null;
  let profileUnavailable=false;
  while(true){
    try {
      after=await readProfile(app);
      profileUnavailable=false;
      if(after.hasName) break;
    } catch {
      profileUnavailable=true;
    }
    if(Date.now()>=deadline){
      const error=new Error('env-block: character alias not confirmed');
      error.http=last.http;
      error.code=last.code;
      error.reason=profileUnavailable?'profile-unavailable':'alias-not-visible';
      throw error;
    }
    await sleep(wait);
  }
  return {status:'created',profile:after,aliasAttempts:last.attempt,http:last.http,code:last.code};
}

// Uses the product's form and its native handoff; profile.alias alone does not complete creation.
/**
 * Create the character through the visible creation form and native handoff.
 * Reuses an existing character when present; otherwise waits up to
 * `transitionTimeoutMs` (default 20000, ms) for the form, validates `nickname`
 * locally, taps submit and waits for the alias response (code 0) plus a
 * refreshed profile. 新版移动端建角 RUN 按钮为 button[data-action="submit-character"]（旧版 data-role=run 兜底）。 Returns {status:'reused'|'created',profile}. Throws
 * `env-block` on unverified identity, a missing form/submit, invalid nickname,
 * a rejected alias or an unconfirmed profile. Writes product alias state via
 * the form; no raw profile/token is returned.
 */
export async function ensureCharacter(app, account, {nickname, transitionTimeoutMs=20000} = {}) {
  await verifyBackend(app);
  if((await readIdentity(app,account.openid)).status!=='verified') throw new Error('env-block: account unverified');
  let profile=await readProfile(app);
  const name=app.page.getByRole('textbox',{name:'NICKNAME',exact:true});
  let creationVisible=await name.isVisible().catch(()=>false);
  // Mobile prefilled names may still require creation; see needsRealmCreation in realmClient.ts.
  const creationRequired=!profile.hasName || (profile.aliasLocked===false && !profile.realm && !profile.prisonCleared && !profile.hasSentence);
  if(!creationVisible && !creationRequired) return {status:'reused',profile};
  if(!creationVisible) {
    await poll(async()=>{
      await app.assertBound();
      creationVisible=await name.isVisible().catch(()=>false);
      return creationVisible;
    },transitionTimeoutMs).catch(error=>{if(error.message==='env-block: account transition timeout') throw new Error('env-block: character creation unavailable'); throw error;});
  }
  if(typeof nickname!=='string' || !/^[A-Za-z0-9 ]{3,24}$/.test(nickname) || /^\d+$/.test(nickname) || nickname.trim()!==nickname || nickname.includes('  ')) throw new Error('env-block: nickname invalid');
  const submitNew = app.page.locator('button[data-action="submit-character"]');
  const submit = await submitNew.count() === 1 ? submitNew : app.page.locator('button[data-role=run]');
  if(await submit.count()!==1) throw new Error('env-block: character submit unavailable');
  await name.fill(nickname);
  await verifyBackend(app);
  if((await readIdentity(app,account.openid)).status!=='verified') throw new Error('env-block: account unverified');
  const aliasReply=app.page.waitForResponse(r=>{
    try { return new URL(r.url()).pathname==='/api/realm/profile.alias' && r.request().method()==='POST'; } catch { return false; }
  },{timeout:15000}).then(async r=>({ok:r.ok(),code:(await r.json()).code??null})).catch(()=>null);
  await app.tap(submit);
  const response=await aliasReply;
  if(!response?.ok || response.code!==0) throw new Error('env-block: character alias not confirmed');
  const after=await poll(async()=>{const p=await readProfile(app);return p.hasName && !await name.isVisible().catch(()=>false) ? p : null;});
  return {status:'created',profile:after};
}



