/**
 * Standalone maintenance entry: reset the dedicated Android test account's prison guide state via the
 * admin GM API. Layer: one-off script adapted from test/flows/admin-api.mjs and story.mjs (PC code is
 * reference only, never executed here).
 * I/O & side effects: reads local session JSON files (Android test session and PC bundle) solely for an
 *   account-isolation/expiry gate; credential values are never printed. Performs read-only realm
 *   profile/route views, then the admin `gm.guide.reset` WRITE that mutates the dedicated account's
 *   guide state. Emits one JSON status line; sets exitCode 2 with `{status:'blocked'}` on any gate failure.
 * Scope: dedicated Android account only; never point at the PC account or production realm.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { loadEnv } from '../test/env.mjs';
const game = 'https://rn-test.zaohua.top', admin = 'https://rn-admin-test.zaohua.top';
try {
  const s = JSON.parse(readFileSync('.secrets/android-test-session.json','utf8'));
  const pc = JSON.parse(readFileSync('test/.session/game-session.json','utf8'));
  if (s.origin !== game || !s.openid || !s.token || s.openid === pc.openid || !pc.openid || s.expires * 1000 <= Date.now()) throw Error('account-gate');
  const headers = {'Content-Type':'application/json',Authorization:`Bearer ${s.token}`,'X-Redname-Client-Version':'0.1.0','X-Redname-Client-Proto':'83','X-Redname-Client-Platform':'web','X-Redname-Client-Channel':'web'};
  /**
   * Read one realm view for the dedicated account (POST + bearer token + fresh `op_id`).
   * Params: `action` = view name (`profile.view` / `route.view`), `realm` = realm id string,
   * `epoch` = cycle_epoch number. Contract: throws `<action>-unavailable` on non-2xx, `code !== 0`
   * or missing `data`; otherwise returns `data`. Read-only on the backend but sends credentials;
   * 15s abort timeout, no retry.
   */
  const read = async (action, realm, epoch) => {
    const res = await fetch(`${game}/api/realm/${action}`,{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({realm_id:realm,cycle_epoch:epoch,op_id:randomUUID()})});
    const json = await res.json(); if (!res.ok || json.code !== 0 || !json.data) throw Error(`${action}-unavailable`); return json.data;
  };
  const before = await read('profile.view','permanent',1);
  if (!before.realm || !before.epoch) throw Error('profile-scope-missing');
  const route = await read('route.view',String(before.realm),Number(before.epoch));
  if (route.status !== 'map') throw Error('scene-not-released');
  const env = loadEnv(); const username = process.env.RN_ADMIN_USER || env.RN_USER; const password = process.env.RN_ADMIN_PASSWORD || env.RN_PASSWORD;
  if (!username || !password) throw Error('admin-credentials-missing');
  const login = await fetch(`${admin}/api/admin/auth.login`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Redname-Request':'1'},body:JSON.stringify({username,password})});
  const lj = await login.json(); if (!login.ok || (typeof lj.code === 'number' && lj.code !== 0) || lj.ok === false) throw Error(`admin-login-http-${login.status}`);
  const cookie = login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; '); const token = lj.data?.access_token || lj.access_token;
  if (!cookie && !token) throw Error('admin-session-missing');
  const res = await fetch(`${admin}/api/admin/gm.guide.reset`,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json','X-Redname-Request':'1',...(cookie?{Cookie:cookie}:{}),...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify({target_openid:s.openid,clear_research_tree:false,mode:'ADMIN_GM_GUIDE_MODE_RESET_PRISON',realm_id:String(before.realm),op:{op_id:`gm.guide.reset:${randomUUID()}`,cycle_epoch:Number(before.epoch)}})});
  const reply = await res.json(); if (!res.ok || (typeof reply.code === 'number' && reply.code !== 0) || reply.ok === false) throw Error(`reset-rejected-http-${res.status}-code-${reply.code ?? 'unknown'}`);
  const after = await read('profile.view','permanent',1);
  console.log(JSON.stringify({status:'reset-acknowledged',before:{realm:before.realm,epoch:before.epoch,route:route.status,prisonCleared:before.prison_cleared},after:{realm:after.realm,epoch:after.epoch,prisonCleared:after.prison_cleared},sceneState:'unverified'}));
} catch(e) { console.log(JSON.stringify({status:'blocked',reason:e.message})); process.exitCode=2; }
