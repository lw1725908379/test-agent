/**
 * Test-only profile check for the dedicated Android account after its intro
 * seat has been released, confirming a fresh-creation profile. Layer: one-off
 * tools script reusing test/flows/admin-api.mjs (PC dependency). Reads .secrets
 * login/session files (categories only) and the PC session to gate distinct
 * accounts; performs an Admin login plus a realm login and profile.view read.
 * Side effects are limited to those logins; no profile write. Emits one JSON
 * line; exitCode=2 on gate failure, identity mismatch or unexpected state.
 */
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {adminLogin,adminLocatePlayer} from '../../test/flows/admin-api.mjs';
const origin='https://rn-test.zaohua.top';
try {
  const c=JSON.parse(readFileSync('.secrets/android-login.json','utf8'));
  const s=JSON.parse(readFileSync('.secrets/android-test-session.json','utf8'));
  const pc=JSON.parse(readFileSync('test/.session/game-session.json','utf8'));
  if(!c.user || !c.password || c.user!==s.user || s.origin!==origin || !s.openid || !pc.openid || s.openid===pc.openid) throw Error('account-gate');
  process.env.RN_ADMIN_BASE='https://rn-admin-test.zaohua.top';
  const a=await adminLogin(); if(!a.ok)throw Error('admin-login');
  const seat=await adminLocatePlayer(s.openid,{realmId:'intro',cycleEpoch:1});
  if(!seat.ok || seat.data?.seated!==false)throw Error('seat-not-released');
  const headers={'Content-Type':'application/json','X-Redname-Client-Version':'0.1.0','X-Redname-Client-Proto':'83','X-Redname-Client-Platform':'web','X-Redname-Client-Channel':'web'};
  const login=await fetch(origin+'/api/realm/login',{method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({name:c.user,password:c.password,op_id:randomUUID()})});
  const j=await login.json(); const identity=j.data??j;
  if(!login.ok || (typeof j.code==='number' && j.code!==0) || identity.openid!==s.openid || !identity.token)throw Error('identity-unverified');
  const r=await fetch(origin+'/api/realm/profile.view',{method:'POST',headers:{...headers,Authorization:`Bearer ${identity.token}`},redirect:'error',signal:AbortSignal.timeout(15000),body:JSON.stringify({realm_id:'permanent',cycle_epoch:1,op_id:randomUUID()})});
  const result=await r.json(), p=result.data;
  if(!r.ok || result.code!==0 || !p) throw Error('profile-unavailable');
  const state={nameEmpty:p.name==='',aliasLocked:p.alias_locked===true,realmEmpty:p.realm==='',epoch:p.epoch,prisonCleared:p.prison_cleared,hasSentence:!!p.sentence};
  console.log(JSON.stringify({status:'profile-read',identityMatches:true,state}));
  if(!state.nameEmpty || state.aliasLocked || !state.realmEmpty || state.epoch!==0 || state.prisonCleared!==false) process.exitCode=2;
} catch(e){console.log(JSON.stringify({status:'blocked',reason:/^[a-z-]+$/.test(e.message)?e.message:'operation-failed'}));process.exitCode=2;}
