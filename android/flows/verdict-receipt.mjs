/**
 * Prepare the local verdict receipt in an authenticated Android shell.
 * Layer: flows, called by entry/login flows with a bound `app` and dedicated
 * `account`. Side effect: writes `redname.verdict.<openid>` into both session-
 * and localStorage inside the shell; only a safe status string leaves the page
 * (no token/ticket/raw profile). Does not enter or verify a scene.
 */
import {verifyBackend, readIdentity} from './account.mjs';

// Equivalent to PC's primeVerdictReceiptViaApi for an authenticated Android shell.
// This only acknowledges the current report; it does not enter or verify a scene.
/**
 * Acknowledge the current verdict into a shell-local receipt after verifying
 * backend and identity. Requires `app.assertBound` and `account.openid` matching
 * the session; reads profile.view in-page. Returns {status} with `prepared` or
 * `not-required` on success. Throws `env-block` for unverified identity/backend
 * or an unavailable/invalid receipt; the in-page catch maps failures to status
 * strings. No scene navigation or account mutation.
 */
export async function prepareVerdictReceipt(app, account) {
  await verifyBackend(app);
  if ((await readIdentity(app, account.openid)).status !== 'verified')
    throw new Error('env-block: account unverified');
  await app.assertBound();
  const result = await app.page.evaluate(async expected => {
    try {
      const s = JSON.parse(sessionStorage.getItem('redname.realm.session') || 'null');
      if (!s?.token || s.openid !== expected) return 'identity-invalid';
      const r = await fetch('/api/realm/profile.view', {
        method: 'POST',
        headers: {'Content-Type':'application/json','X-Redname-Client-Proto':'83',Authorization:'Bearer '+s.token},
        body: JSON.stringify({realm_id:'permanent',cycle_epoch:1,op_id:crypto.randomUUID()}),
        signal: AbortSignal.timeout(7000),
      });
      const j = await r.json();
      if (!r.ok || j.code !== 0 || !j.data) return 'profile-unavailable';
      const p = j.data;
      if (!p.sentence) return 'not-required';
      if (typeof p.sentence.realm !== 'string' || !Number.isFinite(p.sentence.epoch) ||
          !Object.hasOwn(p, 'verdict')) return 'profile-invalid';
      const key='redname.verdict.'+expected;
      const value=JSON.stringify([p.sentence.realm,p.sentence.epoch,p.verdict]);
      sessionStorage.setItem(key,value);
      localStorage.setItem(key,value);
      return sessionStorage.getItem(key)===value && localStorage.getItem(key)===value ? 'prepared' : 'write-failed';
    } catch { return 'unavailable'; }
  }, account.openid);
  if (!['prepared','not-required'].includes(result)) throw new Error('env-block: verdict receipt unavailable');
  return {status:result};
}
