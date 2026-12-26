/**
 * Offline unit tests for account.mjs. Verifies identity reuse/verification,
 * API login + session restore with atomic persistence, and API-only character
 * creation against in-process fake shells. A vm-backed fixture runs the real
 * in-page login closure with controlled fetch/sessionStorage. No device,
 * network or real credential I/O. Test titles carry verification intent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { ensureAuthenticated, ensureAuthenticatedViaApi, ensureCharacter, ensureCharacterViaApi, loginViaApi, restoreApiSession, signOutRealmViaShell, confirmAccountExitNoticeViaShell } from './account.mjs';

/**
 * Build a minimal bound-shell stub for the non-API login/creation paths.
 * Options set the canned backend, identity, profile and form visibility; taps
 * are counted for assertions that no input happened. page.evaluate routes by
 * source snippet. No real storage or fetch behind this fixture.
 */
function stub({identity='verified',backend='test',hasName=true,creationVisible=false,hasSentence=true}={}) {
  let taps=0;
  const page={
    evaluate:async fn => {
      const src=String(fn);
      if(src.includes('/__dev/env')) return {current:backend,origin:'https://rn-test.zaohua.top'};
      if(src.includes('/profile.view')) return {hasName,aliasLocked:false,realm:'',epoch:0,prisonCleared:false,hasSentence};
      if(src.includes('/api/realm/me')) return {status:identity};
      throw Error('unexpected evaluation');
    },
    getByRole:()=>({isVisible:async()=>creationVisible,count:async()=>1}),
  };
  return {page,assertBound:async()=>{},tap:async()=>{taps++;},get taps(){return taps}};
}
const account={openid:'dedicated',user:'test',password:'secret'};

test('reuses a server-verified identity and existing character without input',async()=>{
  const app=stub();
  assert.equal((await ensureAuthenticated(app,account)).status,'reused');
  assert.equal((await ensureCharacter(app,account,{nickname:'AndroidQA'})).status,'reused');
  assert.equal(app.taps,0);
});
test('refuses an unverified or different account before any action',async()=>{
  const app=stub({identity:'mismatch'});
  await assert.rejects(ensureAuthenticated(app,account),/existing account cannot be verified/);
  await assert.rejects(ensureCharacter(app,account,{nickname:'AndroidQA'}),/account unverified/);
  assert.equal(app.taps,0);
});
test('refuses a different backend and missing creation form',async()=>{
  await assert.rejects(ensureAuthenticated(stub({backend:'other'}),account),/backend unverified/);
  await assert.rejects(ensureCharacter(stub({hasName:false}),account,{nickname:'AndroidQA',transitionTimeoutMs:1}),/creation unavailable/);
  await assert.rejects(ensureCharacter(stub({hasName:true,hasSentence:false}),account,{nickname:'AndroidQA',transitionTimeoutMs:1}),/creation unavailable/);
});

test('login and creation wait for identity and profile rather than accepting a tap',async()=>{
  let identity='missing', hasName=false, creation=true, filled=false;
  const page={
    waitForResponse:async()=>({ok:()=>true,json:async()=>({code:0})}),
    evaluate:async fn=>{
      const src=String(fn);
      if(src.includes('/__dev/env')) return {current:'test',origin:'https://rn-test.zaohua.top'};
      if(src.includes('/api/realm/login')) return {status:'unsupported'};
      if(src.includes('/api/realm/me')) return {status:identity};
      if(src.includes('/profile.view')) return {hasName,aliasLocked:false,realm:'',epoch:0,prisonCleared:false,hasSentence:true};
      if(src.includes('HTMLInputElement.prototype')) {filled=true;return;}
      throw Error('unexpected evaluation');
    },
    getByRole:(_role,{name})=>({name,count:async()=>1,isVisible:async()=>name==='NICKNAME' ? creation : false,fill:async()=>{}}),
    locator:selector=>({name:/submit-character|data-role=run/.test(selector)?'RUN':'unknown',count:async()=>1}),
  };
  const app={page,assertBound:async()=>{},tap:async locator=>{
    if(locator.name==='Sign in') {assert.equal(filled,true);identity='verified';}
    if(locator.name==='RUN') {hasName=true;creation=false;}
  }};
  assert.equal((await ensureAuthenticated(app,account,{sessionPath:path.join(tmpdir(),'rn-nonexistent-test-session.json')})).status,'signed-in');
  assert.equal((await ensureCharacter(app,account,{nickname:'AndroidQA'})).status,'created');
});

/**
 * Build a vm-backed fixture for loginViaApi/restoreApiSession: a temp session
 * file plus a shell whose page.evaluate actually executes the in-page closure
 * with controlled fetch/sessionStorage/location globals. Options simulate a
 * rejected login, a wrong /me identity and differing stored/login openids.
 * Returns the app, sessionPath and request/reload/tap counters; callers must
 * remove the temp directory.
 */
async function apiFixture({mismatch=false,reject=false,storedAccount='dedicated',remoteMe='dedicated',loginOpenid='dedicated'}={}) {
  const directory=await mkdtemp(path.join(tmpdir(),'rn-android-auth-'));
  const sessionPath=path.join(directory,'session.json');
  const store=()=>{const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};};
  const sessionStorage=store(),localStorage=store();let loginRequests=0,meRequests=0,reloads=0,taps=0;
  const fixedSession={openid:storedAccount,token:'test-token',expires:Math.floor(Date.now()/1000)+3600};
  const fetch=async (url,options={})=>{
    if(url==='/api/realm/login'){loginRequests++;return {ok:!reject,status:reject?401:200,json:async()=>reject?{code:10002}:{code:0,data:{...fixedSession,openid:loginOpenid}}};}
    if(url==='/api/realm/me'){
      meRequests++;
      if(options?.headers?.Authorization==='Bearer stale-token')
        return {ok:true,status:200,json:async()=>({code:40002,reason:'lobby.invalid_token'})};
      return {ok:true,status:200,json:async()=>({code:0,data:{openid:mismatch?'someone-else':remoteMe}})};
    }
    throw Error('unexpected request');
  };
  const globals={URL,Date,Number,JSON,AbortSignal,crypto:globalThis.crypto,sessionStorage,localStorage,fetch,
    location:{href:'http://127.0.0.1:1234/index.html'},document:{title:'RED NAME'},navigator:{userAgent:'Android'},window:{}};
  const page={evaluate:async(fn,arg)=>{
    const src=String(fn);
    if(src.includes('/__dev/env'))return {current:'test',origin:'https://rn-test.zaohua.top'};
    if(src.includes('/api/realm/login') || src.includes("if(u.protocol!==")) return vm.runInNewContext(`(${src})`,globals)(arg);
    if(src.includes('/api/realm/me'))return {status:sessionStorage.getItem('redname.realm.session')?'verified':'missing'};
    throw Error('unexpected evaluation');
  },reload:async()=>{reloads++;}};
  const app={page,assertBound:async()=>{},rebindDocument:async()=>{},tap:async()=>{taps++;}};
  return {app,sessionPath,directory,sessionStorage,get loginRequests(){return loginRequests},get meRequests(){return meRequests},get reloads(){return reloads},get taps(){return taps}};
}

test('API login saves a verified session and later restores it without another login',async()=>{
  const f=await apiFixture();
  try {
    assert.equal((await loginViaApi(f.app,account,{sessionPath:f.sessionPath})).status,'signed-in-api');
    const saved=JSON.parse(await readFile(f.sessionPath,'utf8'));
    assert.equal(saved.openid,account.openid);assert.equal(saved.origin,'https://rn-test.zaohua.top');
    f.sessionStorage.removeItem('redname.realm.session');
    assert.equal((await restoreApiSession(f.app,account,{sessionPath:f.sessionPath})).status,'restored');
    f.sessionStorage.removeItem('redname.realm.session');
    const ensured=await ensureAuthenticatedViaApi(f.app,account,{sessionPath:f.sessionPath});
    assert.equal(ensured.status,'reused');
    assert.equal(ensured.source,'restored-cache');
    assert.equal(f.loginRequests,1);assert.equal(f.meRequests,3);assert.equal(f.reloads,3);assert.equal(f.taps,0);
  } finally {await rm(f.directory,{recursive:true,force:true});}
});

test('API login fails closed on rejected login or wrong server identity',async()=>{
  for(const config of [{reject:true},{mismatch:true},{loginOpenid:'other'}]) {
    const f=await apiFixture(config);
    try {await assert.rejects(loginViaApi(f.app,account,{sessionPath:f.sessionPath}),/api login rejected or unverified/);
      await assert.rejects(readFile(f.sessionPath),{code:'ENOENT'});assert.equal(f.reloads,0);assert.equal(f.taps,0);
    } finally {await rm(f.directory,{recursive:true,force:true});}
  }
});

test('API-only auth falls through a stale cached session to /api/realm/login without UI',async()=>{
  const f=await apiFixture();
  try {
    await writeFile(f.sessionPath,JSON.stringify({
      origin:'https://rn-test.zaohua.top',openid:'dedicated',token:'stale-token',expires:Math.floor(Date.now()/1000)+3600,
    }));
    const result=await ensureAuthenticatedViaApi(f.app,account,{sessionPath:f.sessionPath});
    assert.equal(result.status,'signed-in-api');
    assert.equal(f.loginRequests,1);
    assert.equal(f.reloads,1);
    assert.equal(f.taps,0);
    const stored=JSON.parse(f.sessionStorage.getItem('redname.realm.session'));
    assert.equal(stored.token,'test-token');
  } finally {await rm(f.directory,{recursive:true,force:true});}
});

test('falls back to visible sign-in when API session is lost after reload',async()=>{
  const directory=await mkdtemp(path.join(tmpdir(),'rn-android-auth-fallback-'));
  const sessionPath=path.join(directory,'session.json');
  let identity='missing',reloads=0,taps=0,filled=false;
  const page={
    evaluate:async fn=>{
      const src=String(fn);
      if(src.includes('/__dev/env')) return {current:'test',origin:'https://rn-test.zaohua.top'};
      if(src.includes('/api/realm/login')) return {status:'ok',session:{openid:'dedicated',token:'test-token',expires:Math.floor(Date.now()/1000)+3600}};
      if(src.includes('/api/realm/me')) return {status:identity};
      if(src.includes('HTMLInputElement.prototype')) {filled=true;return;}
      throw Error('unexpected evaluation');
    },
    reload:async()=>{reloads++;},
    getByRole:(_role,{name})=>({name,count:async()=>1,isVisible:async()=>false}),
    locator:()=>({count:async()=>1}),
  };
  const app={page,assertBound:async()=>{},rebindDocument:async()=>{},tap:async locator=>{
    taps++;
    if(locator?.name==='Sign in') {assert.equal(filled,true);identity='verified';}
  }};
  try {
    const result=await ensureAuthenticated(app,account,{sessionPath});
    assert.equal(result.status,'signed-in');
    assert.equal(reloads,1);assert.equal(taps,1);assert.equal(identity,'verified');
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('character creation cannot pass from a tap when alias is rejected',async()=>{
  const app=stub({hasName:false,creationVisible:true});
  app.page.getByRole=(_role,{name})=>({name,count:async()=>1,isVisible:async()=>true,fill:async()=>{}});
  app.page.locator=selector=>({name:selector==='button[data-role=run]'?'RUN':'unknown',count:async()=>1});
  app.page.waitForResponse=async()=>({ok:()=>true,json:async()=>({code:10003})});
  await assert.rejects(ensureCharacter(app,account,{nickname:'AndroidQA'}),/alias not confirmed/);
});

/**
 * Build a strict API-only shell stub: getByRole/locator and tap throw if the
 * code under test touches the UI. `aliasReply` queues realm API replies,
 * `profileAfterAlias` controls whether a successful alias sets hasName, and
 * `calls` records evaluation sources for order assertions.
 */
function apiShell({identity='verified',hasName=true,aliasReply=[],profileAfterAlias=true}={}) {
  const calls=[];
  let currentName=hasName;
  let aliasIndex=0;
  const page={
    evaluate:async(fn,arg)=>{
      const src=String(fn);
      calls.push(src);
      if(src.includes('/__dev/env')) return {current:'test',origin:'https://rn-test.zaohua.top'};
      if(src.includes('/api/realm/me')) return {status:identity};
      if(src.includes('/profile.view')) return {hasName:currentName,aliasLocked:false,realm:'',epoch:0,prisonCleared:false,hasSentence:true};
      if(src.includes('/api/realm/')) {
        const reply=aliasReply[aliasIndex++] ?? {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:null,hasTicket:false};
        if(reply.status==='ok' && profileAfterAlias) currentName=true;
        return reply;
      }
      if(src.includes('restoreApiSession')) return {status:'missing'};
      throw Error('unexpected evaluation: '+src.slice(0,80));
    },
    getByRole:()=>{throw Error('UI access forbidden');},
    locator:()=>{throw Error('UI access forbidden');},
  };
  return {app:{page,assertBound:async()=>{},tap:async()=>{calls.push('tap');throw Error('tap forbidden');}},calls};
}

test('API-only authentication never touches the UI and reuses verified identity',async()=>{
  const {app,calls}=apiShell();
  assert.equal((await ensureAuthenticatedViaApi(app,account)).status,'reused');
  assert.equal(calls.some(x=>x==='tap'),false);
});

test('API-only alias posts the product contract, retries 10009, and verifies profile',async()=>{
  const replies=[
    {status:'rejected',http:503,code:10009,reason:'common.safety_unavailable',ok:false,dataStatus:null,hasTicket:false},
    {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:null,hasTicket:false},
  ];
  const {app,calls}=apiShell({hasName:false,aliasReply:replies});
  const result=await ensureCharacterViaApi(app,account,{nickname:'AndroidQA021',retryDelayMs:0,pollMs:0});
  assert.equal(result.status,'created');
  assert.equal(result.aliasAttempts,2);
  assert.equal(result.profile.hasName,true);
  assert.equal(calls.some(x=>x==='tap'),false);
  assert.equal(calls.some(x=>x.includes('profile-alias-body-check')),false);
});

test('API-only character creation rejects invalid nickname, locked alias, and unconfirmed profile',async()=>{
  const invalid=apiShell({hasName:false});
  await assert.rejects(ensureCharacterViaApi(invalid.app,account,{nickname:'bad  name'}),/nickname invalid/);
  const locked=apiShell({hasName:false});
  locked.app.page.evaluate=async fn=>{
    const src=String(fn);
    if(src.includes('/__dev/env')) return {current:'test',origin:'https://rn-test.zaohua.top'};
    if(src.includes('/api/realm/me')) return {status:'verified'};
    if(src.includes('/profile.view')) return {hasName:false,aliasLocked:true,realm:'',epoch:0,prisonCleared:false,hasSentence:true};
    throw Error('unexpected evaluation');
  };
  await assert.rejects(ensureCharacterViaApi(locked.app,account,{nickname:'AndroidQA021'}),/alias-locked/);
  const unconfirmed=apiShell({hasName:false,aliasReply:[{status:'ok',http:200,code:0,ok:true,dataStatus:null,hasTicket:false}],profileAfterAlias:false});
  await assert.rejects(ensureCharacterViaApi(unconfirmed.app,account,{nickname:'AndroidQA021',timeoutMs:0,pollMs:0,retryDelayMs:0}),/alias not confirmed/);
});

/**
 * Build a vm-backed shell fixture for signOutRealmViaShell. Executes the real
 * in-page postRealmFromShell and cleanup/me-verification closures against fake
 * sessionStorage and fetch; options control the logout/me responses and local
 * cleanup failure. No device, network or real credential I/O.
 */
function signOutFixture({
  initialSession=true,
  logoutPayload={ok:true,status:200,json:{code:0,data:{logged_out:true}}},
  mePayload={ok:false,status:401,json:{code:10002}},
  removeThrows=false,
}={}) {
  const map=new Map();
  if(initialSession){
    map.set('redname.realm.session',JSON.stringify({openid:'dedicated',token:'test-token',expires:Math.floor(Date.now()/1000)+3600}));
    map.set('redname.ace.registeredUser','instance:dedicated');
  }
  const sessionStorage={
    getItem:k=>map.get(k)??null,
    setItem:(k,v)=>map.set(k,v),
    removeItem:k=>{ if(removeThrows) throw Error('storage locked'); map.delete(k); },
  };
  let logoutCalls=0, meCalls=0;
  const fetch=async (url,options={})=>{
    if(url==='/api/realm/logout'){
      logoutCalls++;
      if(options.headers?.Authorization!=='Bearer test-token') throw Error('logout auth header missing');
      return {ok:logoutPayload.ok,status:logoutPayload.status,json:async()=>logoutPayload.json};
    }
    if(url==='/api/realm/me'){
      meCalls++;
      if(options.headers?.Authorization) throw Error('me verification must not send Authorization');
      return {ok:mePayload.ok,status:mePayload.status,json:async()=>mePayload.json};
    }
    throw Error('unexpected request: '+url);
  };
  const globals={
    sessionStorage, window:{}, navigator:{userAgent:'Android'}, AbortSignal, fetch,
    JSON, Date, Number, String, Boolean, Array, Object,
  };
  const page={evaluate:async(fn,arg)=>{
    const src=String(fn);
    if(src.includes('/redname.ace.registeredUser') || src.includes('/api/realm/')){
      return vm.runInNewContext(`(${src})`,globals)(arg);
    }
    if(src.includes('/__dev/env')) return {current:'test',origin:'https://rn-test.zaohua.top'};
    throw Error('unexpected evaluation');
  }};
  const app={page,assertBound:async()=>{}};
  return {app,sessionStorage,keys:()=>[...map.keys()],get logoutCalls(){return logoutCalls},get meCalls(){return meCalls}};
}

test('direct sign-out posts /api/realm/logout, clears local login keys, and verifies /me unauthenticated',async()=>{
  const f=signOutFixture();
  const result=await signOutRealmViaShell(f.app,account);
  assert.equal(result.status,'signed-out');
  assert.equal(result.logout.status,'ok');
  assert.equal(result.logout.loggedOut,true);
  assert.equal(result.me.unauthenticated,true);
  assert.equal(result.me.http,401);
  assert.equal(result.local.realmSessionCleared,true);
  assert.equal(result.local.aceRegistrationCleared,true);
  assert.equal(f.logoutCalls,1);
  assert.equal(f.meCalls,1);
  assert.deepEqual(f.keys(),[]);
  assert.equal(JSON.stringify(result).includes('test-token'),false);
  assert.equal(JSON.stringify(result).includes('dedicated'),false);
});

test('direct sign-out fails closed when logout is rejected, local cleanup fails, or /me remains authenticated',async()=>{
  const missing=signOutFixture({initialSession:false});
  const m=await signOutRealmViaShell(missing.app,account);
  assert.equal(m.status,'failed');
  assert.equal(m.reason,'logout-session-invalid');
  assert.equal(missing.logoutCalls,0);

  const rejected=signOutFixture({logoutPayload:{ok:false,status:503,json:{code:503}}});
  const r=await signOutRealmViaShell(rejected.app,account);
  assert.equal(r.status,'failed');
  assert.equal(r.reason,'logout-rejected');
  assert.equal(r.logout.loggedOut,false);
  assert.equal(rejected.meCalls,0);

  const cleanupFail=signOutFixture({removeThrows:true});
  const c=await signOutRealmViaShell(cleanupFail.app,account);
  assert.equal(c.status,'failed');
  assert.equal(c.reason,'local-session-not-cleared');
  assert.equal(c.me.unauthenticated,false);

  const stillAuth=signOutFixture({mePayload:{ok:true,status:200,json:{code:0,data:{openid:'dedicated'}}}});
  const s=await signOutRealmViaShell(stillAuth.app,account);
  assert.equal(s.status,'failed');
  assert.equal(s.reason,'me-still-authenticated');
  assert.equal(s.me.unauthenticated,false);
  assert.equal(stillAuth.meCalls,1);
});

/**
 * Build a vm-backed shell fixture for the account-exit notice helper.
 * Options control the persisted notice/modal and the logout response; page.goto
 * simulates the product main-menu reload. Returns the app, storage maps and
 * counters for assertions. No real browser or network I/O.
 */
function noticeFixture({
  persisted=true,
  title='登录已失效',
  body='登录已失效，请重新登录',
  modalPresent=true,
  logoutPayload={ok:true,status:200,json:{code:0,data:{logged_out:true}}},
  gotoThrows=false,
}={}) {
  const sessionMap=new Map();
  const localMap=new Map();
  let modal=modalPresent;
  if(persisted){
    sessionMap.set('redname.account.ban',JSON.stringify({title,body}));
    sessionMap.set('robrun.online.session','rt_slot');
    sessionMap.set('robrun.online.sessionName','QA');
    sessionMap.set('robrun.online.recover','rt_recover');
    sessionMap.set('keep.me','1');
  }
  localMap.set('robrun.online.token','rt_local');
  localMap.set('robrun.online.name','QA');
  localMap.set('keep.local','1');
  const makeStorage=map=>({
    get length(){return map.size},
    key:i=>[...map.keys()][i]??null,
    getItem:k=>map.has(k)?map.get(k):null,
    setItem:(k,v)=>map.set(k,String(v)),
    removeItem:k=>map.delete(k),
    dump:()=>Object.fromEntries(map),
  });
  const sessionStorage=makeStorage(sessionMap);
  const localStorage=makeStorage(localMap);
  let logoutCalls=0, gotoCalls=0, lastGoto=null, lastLogoutHeaders=null;
  const fetch=async (url,options={})=>{
    if(url==='/api/realm/logout'){
      logoutCalls++;
      lastLogoutHeaders=options.headers??{};
      return {ok:logoutPayload.ok,status:logoutPayload.status,json:async()=>logoutPayload.json};
    }
    throw Error('unexpected request: '+url);
  };
  let url='http://127.0.0.1:43313/index.html?mobile=1&realm=intro&epoch=1&main-menu=1&keep=1';
  const page={
    url:()=>url,
    goto:async target=>{
      gotoCalls++; lastGoto=target;
      if(gotoThrows) throw Error('goto failed');
      url=target;
      modal=false;
    },
    evaluate:async (fn,arg)=>{
      const src=String(fn);
      const document={querySelector:sel=>{
        if(sel!=='[data-rn-component="account-ban-modal"]' || !modal) return null;
        return {offsetParent:{},getClientRects:()=>[{}],querySelectorAll:()=>[{textContent:'Got it'}]};
      }};
      const globals={sessionStorage,localStorage,document,window:{},navigator:{userAgent:'Android'},AbortSignal,fetch,JSON,Date,Number,String,Boolean,Array,Object};
      if(src.includes('/api/realm/logout')) return vm.runInNewContext(`(${src})`,globals)(arg);
      if(src.includes('redname.account.ban') && src.includes('account-ban-modal')) return vm.runInNewContext(`(${src})`,globals)();
      throw Error('unexpected evaluation');
    },
  };
  return {
    app:{page,assertBound:async()=>{}},
    sessionStorage,localStorage,
    get logoutCalls(){return logoutCalls},
    get gotoCalls(){return gotoCalls},
    get lastGoto(){return lastGoto},
    get lastLogoutHeaders(){return lastLogoutHeaders},
  };
}

test('account-exit notice helper mirrors Got it side effects without DOM click',async()=>{
  const f=noticeFixture();
  const result=await confirmAccountExitNoticeViaShell(f.app,{waitMs:50,pollMs:10,timeoutMs:500});
  assert.equal(result.status,'cleared');
  assert.equal(result.evidence.noticeKind,'session-expired');
  assert.equal(result.evidence.persistedBefore,true);
  assert.equal(result.evidence.modalPresentBefore,true);
  assert.equal(result.evidence.confirmLabelPresent,true);
  assert.equal(result.evidence.logout.status,'ok');
  assert.equal(result.evidence.logout.loggedOut,true);
  assert.equal(f.lastLogoutHeaders.Authorization,undefined);
  assert.equal(result.evidence.local.noticeCleared,true);
  assert.equal(result.evidence.local.realmSessionCleared,true);
  assert.equal(result.evidence.local.aceRegistrationCleared,true);
  assert.equal(result.evidence.local.onlineSessionCleared,true);
  assert.equal(result.evidence.local.onlineLocalTokenCleared,true);
  assert.equal(f.sessionStorage.getItem('redname.account.ban'),null);
  assert.equal(f.sessionStorage.getItem('robrun.online.session'),null);
  assert.equal(f.localStorage.getItem('robrun.online.token'),null);
  assert.equal(f.sessionStorage.getItem('keep.me'),'1');
  assert.equal(f.localStorage.getItem('keep.local'),'1');
  assert.equal(f.gotoCalls,1);
  assert.equal(f.lastGoto,'http://127.0.0.1:43313/index.html?mobile=1&keep=1');
  assert.equal(result.evidence.modalPresentAfter,false);
  assert.equal(result.evidence.persistedAfter,false);
  assert.equal(JSON.stringify(result).includes('登录已失效，请重新登录'),false);
});

test('account-exit notice helper does nothing when absent, rejects other notices, and fails closed on cleanup/reload failure',async()=>{
  const absent=noticeFixture({persisted:false,modalPresent:false});
  const a=await confirmAccountExitNoticeViaShell(absent.app,{waitMs:0});
  assert.equal(a.status,'not-required');
  assert.equal(absent.logoutCalls,0);
  assert.equal(absent.gotoCalls,0);

  const banned=noticeFixture({title:'账号已被封禁',body:'该账号已被封禁，无法继续游戏。'});
  const b=await confirmAccountExitNoticeViaShell(banned.app,{waitMs:0});
  assert.equal(b.status,'unsupported-notice');
  assert.equal(b.reason,'notice-not-session-expired');
  assert.equal(banned.logoutCalls,0);
  assert.equal(banned.gotoCalls,0);
  assert.notEqual(banned.sessionStorage.getItem('redname.account.ban'),null);

  const rejectedLogout=noticeFixture({logoutPayload:{ok:false,status:503,json:{code:503}}});
  const r=await confirmAccountExitNoticeViaShell(rejectedLogout.app,{timeoutMs:500});
  assert.equal(r.status,'cleared');
  assert.equal(r.evidence.logout.status,'rejected');
  assert.equal(r.evidence.logout.loggedOut,false);

  const reloadFail=noticeFixture({gotoThrows:true});
  const g=await confirmAccountExitNoticeViaShell(reloadFail.app,{timeoutMs:500});
  assert.equal(g.status,'failed');
  assert.equal(g.reason,'main-menu-reload-failed');
  assert.equal(reloadFail.sessionStorage.getItem('redname.account.ban'),null);
});


