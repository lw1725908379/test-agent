/**
 * Android intro/prison entry flow. Layer: flows, called by specs with an
 * already-bound shell `app` and a dedicated `account`. I/O and side effects
 * owned here: same-origin realm API writes (seat reservation), verdict-receipt
 * sessionStorage write (delegated), and a shell `page.goto` navigation. It
 * never verifies the Unity handoff or scene state; that stays the caller's job.
 */
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {postRealmFromShell,readIdentity,readProfile,verifyBackend} from './account.mjs';
import {prepareVerdictReceipt} from './verdict-receipt.mjs';

// This is a client-side launch route, not an HTTP endpoint or proof of a scene connection.
export const INTRO_ROUTE = 'resume=1&realm-scene=prison&realm=intro&epoch=1';

/**
 * Build a clean local intro launch URL from `currentUrl`. Preserves benign
 * query options (e.g. lang) while deleting prior route keys, any secret-like
 * keys (token/password/ticket/receipt/openid/authorization) and the fragment.
 * Restricted to the 127.0.0.1 /index.html shell; throws `env-block` otherwise.
 * Pure string work; no navigation or I/O.
 */
export function buildIntroRoute(currentUrl) {
  const url = new URL(currentUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/index.html')
    throw new Error('env-block: intro shell target invalid');
  for (const key of ['realm-scene','realm','epoch','resume','location','battle','clan','main-menu']) url.searchParams.delete(key);
  for (const key of [...url.searchParams.keys()]) {
    if (/token|password|ticket|receipt|openid|authorization/i.test(key)) url.searchParams.delete(key);
  }
  url.hash = '';
  url.searchParams.set('resume','1');
  url.searchParams.set('realm-scene','prison');
  url.searchParams.set('realm','intro');
  url.searchParams.set('epoch','1');
  return url.href;
}

const SEAT_STATES=new Set(['seated','active']);
const MAX_LOADING_ATTEMPTS=100;

/**
 * Build the cancellation error used by intro entry. `AbortError` is distinct
 * from env/data failures so callers and task trackers can classify an
 * intentional cancel without confusing it with a reservation failure.
 */
function introAbortError(signal) {
  const error=new Error('env-block: intro cancelled');
  error.name='AbortError';
  if(signal?.reason!==undefined) error.cause=signal.reason;
  return error;
}

/**
 * Fail closed at an async boundary when the caller's signal is already aborted.
 * The underlying page/network call is bounded by its own timeout; this check
 * prevents any later phase from starting after cancellation is observed.
 */
function throwIfIntroAborted(signal) {
  if(signal?.aborted) throw introAbortError(signal);
}

/**
 * Wait for `ms` milliseconds while honouring an AbortSignal. The timer and
 * abort listener are always detached on settle, so cancellation does not leave
 * a pending timer or listener behind.
 */
function abortableSleep(ms, signal) {
  throwIfIntroAborted(signal);
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      fn(value);
    };
    const onAbort=()=>finish(reject,introAbortError(signal));
    const timer=setTimeout(()=>finish(resolve),ms);
    signal?.addEventListener('abort',onAbort,{once:true});
  });
}

/**
 * Gate that the account is at a pristine intro profile before reserving a
 * seat: a name must exist, with no realm/epoch and prison not yet cleared.
 * Throws `data-precondition` for an unexpected profile; pure, no side effects.
 */
function validateIntroProfile(profile) {
  if (!profile.hasName) throw new Error('data-precondition: character-name-required');
  if (profile.realm || Number(profile.epoch) > 0 || profile.prisonCleared !== false)
    throw new Error('data-precondition: intro-profile-state-unexpected');
}

/**
 * Reduce a realm API response to a safe, loggable seat summary that never
 * carries a token or ticket: status, http, code, hasTicket and the originating
 * API action (`source`). Coerces missing fields to null/false; no I/O.
 */
function seatSummary(result, source) {
  return {
    source,
    status: result.dataStatus ?? result.status ?? 'unknown',
    http: Number.isFinite(result.http) ? result.http : 0,
    code: typeof result.code === 'number' ? result.code : null,
    hasTicket: result.hasTicket === true,
  };
}

/**
 * Reserve the intro/prison scene through the same-origin product API. A
 * route.view seat reuses the existing reservation; otherwise prison.enter is
 * retried with one fixed op_id until the server confirms a ticket or seat.
 *
 * Requires `app.page` and `account.openid` plus a verified backend/identity;
 * `timeoutMs`, `retryDelayMs` and `requestTimeoutMs` are in milliseconds and
 * fall back to 60000/350/15000 when invalid; the retry deadline uses a
 * monotonic clock so wall-clock adjustments cannot extend or shorten it.
 * `signal` is checked before phases, after each awaited request and during the
 * retry wait. A request already in flight is only bounded by its own timeout:
 * cancellation is observed when it settles, and no later write is started.
 * `now`/`sleepImpl` are optional offline-test clocks/waits. Returns {profile,
 * seat} on a confirmed seat. Throws `env-block` for bad identity/route/
 * unavailable reservation, `data-precondition` when the seat stays
 * unconfirmed, or an `AbortError` when cancelled; error objects carry
 * http/code/reason for diagnosis. Writes only realm seat state.
 */
export async function ensureIntroSeatViaApi({
  app,
  account,
  timeoutMs=60000,
  retryDelayMs=350,
  requestTimeoutMs=15000,
  signal,
  now=()=>performance.now(),
  sleepImpl=abortableSleep,
}={}) {
  if (!app?.page || !account?.openid) throw new Error('env-block: intro arguments required');
  throwIfIntroAborted(signal);
  await verifyBackend(app);
  throwIfIntroAborted(signal);
  const identity=await readIdentity(app, account.openid);
  throwIfIntroAborted(signal);
  if (identity.status !== 'verified')
    throw new Error('env-block: intro identity unverified');
  const profile = await readProfile(app);
  throwIfIntroAborted(signal);
  validateIntroProfile(profile);
  const perRequest=Number.isFinite(requestTimeoutMs) && requestTimeoutMs>0 ? requestTimeoutMs : 15000;
  const route = await postRealmFromShell(app, account, 'route.view', {
    realm_id:'intro',
    cycle_epoch:1,
    op_id:randomUUID(),
  }, {timeoutMs:Math.min(perRequest,15000)});
  throwIfIntroAborted(signal);
  if (route.status === 'session-invalid') throw new Error('env-block: intro identity unverified');
  if (route.status === 'ok' && SEAT_STATES.has(route.dataStatus)) {
    return {profile, seat:seatSummary(route,'route.view')};
  }
  // Older Lobby deployments may reject route.view; prison.enter remains the admission oracle.
  if (!(route.status === 'ok' || route.reason === 'common.permission_denied')) {
    const error=new Error('env-block: intro route view unavailable');
    error.http=route.http;
    error.code=route.code;
    error.reason=route.reason??null;
    throw error;
  }
  const opId=randomUUID();
  const totalBudget=Number.isFinite(timeoutMs) && timeoutMs>0 ? timeoutMs : 60000;
  const delay=Number.isFinite(retryDelayMs) && retryDelayMs>=0 ? retryDelayMs : 350;
  const clock=typeof now==='function' ? now : ()=>performance.now();
  const wait=typeof sleepImpl==='function' ? sleepImpl : abortableSleep;
  const deadline=clock()+totalBudget;
  let last=null;
  for (let attempt=1; attempt<=MAX_LOADING_ATTEMPTS; attempt++) {
    throwIfIntroAborted(signal);
    const remaining=deadline-clock();
    if (remaining<=0) break;
    last=await postRealmFromShell(app, account, 'prison.enter', {
      op_id:opId,
      realm_id:'intro',
      cycle_epoch:1,
    }, {timeoutMs:Math.max(1,Math.min(perRequest,remaining))});
    throwIfIntroAborted(signal);
    if (last.status === 'session-invalid') throw new Error('env-block: intro identity unverified');
    const status=String(last.dataStatus??'').toLowerCase();
    if (last.status === 'ok' && (last.hasTicket === true || SEAT_STATES.has(status))) {
      return {profile, seat:{...seatSummary(last,'prison.enter'), status:last.dataStatus ?? 'seated', attempts:attempt}};
    }
    const loading=last.status === 'ok' && (!last.dataStatus || last.dataStatus === 'LOADING' || last.dataStatus === 'WAITING');
    const transient=last.code === 60003 || last.reason === 'room.not_ready' ||
      last.status === 'unavailable' || last.http === 0 || last.http === 408 ||
      last.http === 429 || last.http >= 500;
    if (!(loading || transient) || attempt === MAX_LOADING_ATTEMPTS) break;
    const left=deadline-clock();
    if (left<=0) break;
    await wait(Math.min(delay,left),signal);
    throwIfIntroAborted(signal);
  }
  const error=new Error(last?.status === 'unavailable'
    ? 'env-block: intro prison reservation unavailable'
    : 'data-precondition: intro prison reservation unconfirmed');
  error.http=last?.http??0;
  error.code=last?.code??null;
  error.reason=last?.reason??null;
  throw error;
}

/**
 * Re-read the authenticated phone shell, prepare its local verdict receipt,
 * and navigate through the product's intro launch route. `timeoutMs` bounds
 * the goto (default 30000) in milliseconds; `seatTimeoutMs` (default 60000)
 * bounds the `prison.enter` reservation retries and is passed to the seat
 * helper explicitly. `signal` is checked before/after each awaited phase and
 * during the retry wait; an in-flight page call is bounded by its own timeout
 * and cancellation is observed when it settles. Returns {route, receipt,
 * documentLoaded, profile, seat}; a failed goto is swallowed as
 * `documentLoaded:false`, but a cancellation is propagated as `AbortError`.
 * Throws `env-block` for bad args/identity or a failed seat/receipt. The caller
 * must own the device and independently verify the Unity handoff and scene state.
 */
export async function launchIntroFromShell({
  app,
  account,
  timeoutMs=30000,
  seatTimeoutMs=60000,
  retryDelayMs=350,
  requestTimeoutMs=15000,
  signal,
  now,
  sleepImpl,
}={}) {
  if (!app?.page || !account?.openid) throw new Error('env-block: intro arguments required');
  throwIfIntroAborted(signal);
  const prepared = await ensureIntroSeatViaApi({
    app, account, timeoutMs:seatTimeoutMs, retryDelayMs, requestTimeoutMs, signal, now, sleepImpl,
  });
  throwIfIntroAborted(signal);
  const receipt = await prepareVerdictReceipt(app, account);
  throwIfIntroAborted(signal);
  await app.assertBound();
  throwIfIntroAborted(signal);
  const target = buildIntroRoute(app.page.url());
  let documentLoaded = false;
  try { await app.page.goto(target, {waitUntil:'domcontentloaded',timeout:timeoutMs}); documentLoaded = true; }
  catch {
    throwIfIntroAborted(signal);
    /* The native handoff can invalidate the shell target; caller observes it separately. */
  }
  throwIfIntroAborted(signal);
  return {
    route:INTRO_ROUTE,
    receipt:receipt.status,
    documentLoaded,
    profile:prepared.profile,
    seat:prepared.seat,
  };
}
