/**
 * Offline unit tests for intro-entry.mjs. Verifies clean route construction,
 * seat reuse/retry and launch ordering against an in-process fake shell.
 * No device or network I/O; test titles carry the verification intent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIntroRoute,ensureIntroSeatViaApi,launchIntroFromShell,INTRO_ROUTE} from './intro-entry.mjs';

const account={openid:'test-account'};
const profile={hasName:true,realm:'',epoch:0,prisonCleared:false};
const env={current:'test',origin:'https://rn-test.zaohua.top'};

/**
 * Build a fake bound shell whose page.evaluate routes by source snippet to
 * canned env/identity/verdict/profile/realm responses. `post` simulates the
 * realm API action->reply contract; the returned `calls`/`evaluateCalls` let
 * tests assert navigation and posted actions without any product I/O.
 */
function shell({identity='verified',profileValue=profile,post,verdict='prepared'}={}) {
  const calls=[];
  const evaluateCalls=[];
  const page={
    evaluate:async (fn,arg)=>{
      const src=String(fn);
      evaluateCalls.push({src,arg});
      if(src.includes('/__dev/env')) return env;
      if(src.includes('/api/realm/me')) return {status:identity};
      if(src.includes('redname.verdict.')) return verdict;
      if(src.includes('/api/realm/'+"'"+'+action')) return post(arg.action,arg.body);
      if(src.includes('/profile.view')) return profileValue;
      throw Error('unexpected evaluation: '+src.slice(0,100));
    },
    url:()=> 'http://127.0.0.1:1234/index.html?realm=old&lang=en',
    goto:async(url,options)=>{calls.push({url,options})},
  };
  const app={assertBound:async()=>{},page};
  return {app,calls,evaluateCalls};
}

/**
 * Poll a synchronous predicate across short macrotasks for bounded async test
 * setup. Throws when the condition is not reached so a broken cancellation
 * path cannot silently pass.
 */
async function waitForCondition(predicate,attempts=100) {
  for(let i=0;i<attempts;i++){
    if(predicate())return;
    await new Promise(resolve=>setTimeout(resolve,1));
  }
  throw Error('condition not reached');
}

test('intro route keeps non-sensitive options and removes prior route and secrets',()=>{
  const url=new URL(buildIntroRoute('http://127.0.0.1:1234/index.html?realm=old&token=secret&lang=en#receipt'));
  assert.equal(url.searchParams.get('realm'),'intro');
  assert.equal(url.searchParams.get('realm-scene'),'prison');
  assert.equal(url.searchParams.get('epoch'),'1');
  assert.equal(url.searchParams.get('resume'),'1');
  assert.equal(url.searchParams.get('lang'),'en');
  assert.equal(url.searchParams.has('token'),false);
  assert.equal(url.hash,'');
  assert.throws(()=>buildIntroRoute('https://example.com/index.html'),/target invalid/);
});

test('launch refuses a missing name before receipt or navigation',async()=>{
  const {app,calls}=shell({profileValue:{...profile,hasName:false}});
  await assert.rejects(launchIntroFromShell({app,account}),/character-name-required/);
  assert.equal(calls.length,0);
});

test('route.view seated reuses the seat without calling prison.enter',async()=>{
  const calls=[];
  const {app}=shell({post:(action,body)=>{
    calls.push({action,body});
    return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false};
  }});
  const result=await ensureIntroSeatViaApi({app,account});
  assert.equal(result.seat.source,'route.view');
  assert.equal(result.seat.hasTicket,false);
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,'route.view');
  assert.equal(calls[0].body.realm_id,'intro');
  assert.equal(calls[0].body.cycle_epoch,1);
});

test('prison.enter retries room.not_ready with one fixed op_id and never leaks tickets',async()=>{
  const calls=[];
  const {app}=shell({post:(action,body)=>{
    calls.push({action,body});
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    if(calls.filter(x=>x.action==='prison.enter').length===1)
      return {status:'rejected',http:503,code:60003,reason:'room.not_ready',ok:false,dataStatus:null,hasTicket:false};
    return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'ACTIVE',hasTicket:true};
  }});
  const result=await ensureIntroSeatViaApi({app,account,retryDelayMs:0});
  const enters=calls.filter(x=>x.action==='prison.enter');
  assert.equal(enters.length,2);
  assert.equal(enters[0].body.op_id,enters[1].body.op_id);
  assert.equal(new Set(enters.map(x=>x.body.op_id)).size,1);
  assert.equal(result.seat.source,'prison.enter');
  assert.equal(result.seat.hasTicket,true);
  assert.equal(JSON.stringify(result).includes('secret-ticket'),false);
});

test('launch prepares receipt and navigates through the clean intro route',async()=>{
  const calls=[];
  const {app,calls:navigation}=shell({
    post:(action,body)=>{
      calls.push({action,body});
      return action==='route.view'
        ? {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false}
        : {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'ACTIVE',hasTicket:true};
    },
    verdict:'prepared',
  });
  const result=await launchIntroFromShell({app,account});
  assert.equal(result.receipt,'prepared');
  assert.equal(result.documentLoaded,true);
  assert.equal(result.route,INTRO_ROUTE);
  assert.equal(navigation.length,1);
  const target=new URL(navigation[0].url);
  assert.equal(target.searchParams.get('realm-scene'),'prison');
  assert.equal(target.searchParams.get('realm'),'intro');
  assert.equal(target.searchParams.get('epoch'),'1');
  assert.equal(target.searchParams.get('resume'),'1');
  assert.equal(target.href.includes('secret'),false);
  assert.equal(target.href.includes('receipt'),false);
});

test('launch rejects a mismatched shell identity before seat or navigation',async()=>{
  const calls=[];
  const {app,calls:navigation}=shell({
    identity:'mismatch',
    post:(action,body)=>{calls.push({action,body});return {status:'ok',http:200,code:0,ok:true,dataStatus:'seated',hasTicket:false};},
  });
  await assert.rejects(launchIntroFromShell({app,account}),/identity unverified/);
  assert.equal(calls.length,0);
  assert.equal(navigation.length,0);
});

test('pre-aborted intro seat request writes nothing',async()=>{
  const controller=new AbortController();
  controller.abort();
  const {app,evaluateCalls}=shell({post:()=>({status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false})});
  await assert.rejects(ensureIntroSeatViaApi({app,account,signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(evaluateCalls.length,0);
});

test('reservation deadline uses the monotonic clock instead of wall time',async()=>{
  let elapsed=0;
  const {app}=shell({post:(action)=>{
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    elapsed=60;
    return {status:'rejected',http:503,code:60003,reason:'room.not_ready',ok:false,dataStatus:null,hasTicket:false};
  }});
  await assert.rejects(ensureIntroSeatViaApi({app,account,timeoutMs:50,retryDelayMs:1000,now:()=>elapsed,
    sleepImpl:async()=>{assert.fail('budget must stop retries before sleeping')}}),/reservation unconfirmed/);
});

test('late in-flight seat success after abort never prepares receipt or navigates',async()=>{
  let markEnterStarted=null;
  const started=new Promise(resolve=>{markEnterStarted=resolve});
  let releaseEnter=null;
  const {app,calls:navigation,evaluateCalls}=shell({post:(action)=>{
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    if(action==='prison.enter'){
      markEnterStarted();
      return new Promise(resolve=>{releaseEnter=()=>resolve({status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'ACTIVE',hasTicket:true});});
    }
    throw Error('unexpected realm action');
  }});
  const controller=new AbortController();
  const launch=launchIntroFromShell({app,account,signal:controller.signal,retryDelayMs:0});
  await started;
  controller.abort();
  releaseEnter();
  await assert.rejects(launch,error=>error.name==='AbortError');
  assert.equal(navigation.length,0);
  assert.equal(evaluateCalls.some(call=>call.src.includes('redname.verdict.')),false);
});

test('abort during verdict receipt preparation stops before navigation',async()=>{
  const controller=new AbortController();
  const {app,calls:navigation}=shell({post:()=>({status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false})});
  const evaluate=app.page.evaluate;
  app.page.evaluate=async (fn,arg)=>{
    const result=await evaluate(fn,arg);
    if(String(fn).includes('redname.verdict.')) controller.abort();
    return result;
  };
  await assert.rejects(launchIntroFromShell({app,account,signal:controller.signal}),error=>error.name==='AbortError');
  assert.equal(navigation.length,0);
});

test('launch passes seatTimeoutMs to the prison enter request budget',async()=>{
  const {app,evaluateCalls}=shell({post:(action)=>action==='route.view'
    ? {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false}
    : {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'ACTIVE',hasTicket:true}});
  const result=await launchIntroFromShell({app,account,seatTimeoutMs:40,requestTimeoutMs:15000,now:()=>0});
  assert.equal(result.seat.source,'prison.enter');
  const enterCall=evaluateCalls.find(call=>call.arg?.action==='prison.enter');
  assert.equal(enterCall.arg.timeoutMs,40);
});

test('retry wait aborts promptly and stops further reservation attempts',async()=>{
  let enters=0;
  const listeners=new Set();
  const signal={aborted:false,reason:undefined,
    addEventListener(type,fn){if(type==='abort')listeners.add(fn)},
    removeEventListener(type,fn){if(type==='abort')listeners.delete(fn)},
    abort(){this.aborted=true;for(const fn of [...listeners])fn()},
  };
  const {app}=shell({post:(action)=>{
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    enters++;
    return {status:'rejected',http:503,code:60003,reason:'room.not_ready',ok:false,dataStatus:null,hasTicket:false};
  }});
  const task=ensureIntroSeatViaApi({app,account,signal,retryDelayMs:5000,timeoutMs:10000});
  await waitForCondition(()=>listeners.size===1);
  signal.abort();
  await assert.rejects(task,error=>error.name==='AbortError');
  assert.equal(enters,1);
  assert.equal(listeners.size,0);
});

test('launch propagates cancellation into the reservation retry wait',async()=>{
  let enters=0;
  const listeners=new Set();
  const signal={aborted:false,reason:undefined,
    addEventListener(type,fn){if(type==='abort')listeners.add(fn)},
    removeEventListener(type,fn){if(type==='abort')listeners.delete(fn)},
    abort(){this.aborted=true;for(const fn of [...listeners])fn()},
  };
  const {app,calls:navigation}=shell({post:(action)=>{
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    enters++;
    return {status:'rejected',http:503,code:60003,reason:'room.not_ready',ok:false,dataStatus:null,hasTicket:false};
  }});
  const task=launchIntroFromShell({app,account,signal,retryDelayMs:5000,seatTimeoutMs:10000});
  await waitForCondition(()=>listeners.size===1);
  signal.abort();
  await assert.rejects(task,error=>error.name==='AbortError');
  assert.equal(enters,1);
  assert.equal(listeners.size,0);
  assert.equal(navigation.length,0);
});

test('retry wait removes its listener after a normal timer settle',async()=>{
  let added=0,removed=0,enters=0;
  const listeners=new Set();
  const signal={aborted:false,reason:undefined,
    addEventListener(type,fn){if(type==='abort'){added++;listeners.add(fn)}},
    removeEventListener(type,fn){if(type==='abort'&&listeners.delete(fn))removed++},
  };
  const {app}=shell({post:(action)=>{
    if(action==='route.view') return {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'map',hasTicket:false};
    enters++;
    return enters===1
      ? {status:'rejected',http:503,code:60003,reason:'room.not_ready',ok:false,dataStatus:null,hasTicket:false}
      : {status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'ACTIVE',hasTicket:true};
  }});
  const result=await ensureIntroSeatViaApi({app,account,signal,retryDelayMs:1,timeoutMs:1000});
  assert.equal(enters,2);
  assert.equal(result.seat.source,'prison.enter');
  assert.equal(added,1);
  assert.equal(removed,1);
  assert.equal(listeners.size,0);
});

test('cancellation during navigation is not swallowed as documentLoaded false',async()=>{
  const controller=new AbortController();
  const {app}=shell({post:()=>({status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false})});
  let started;
  const gotoStarted=new Promise(resolve=>{started=resolve});
  let releaseGoto=null;
  app.page.goto=async()=>{started();await new Promise(resolve=>{releaseGoto=resolve})};
  const launch=launchIntroFromShell({app,account,signal:controller.signal});
  await gotoStarted;
  controller.abort();
  releaseGoto();
  await assert.rejects(launch,error=>error.name==='AbortError');
});

test('ordinary navigation failure still reports documentLoaded false',async()=>{
  const {app}=shell({post:()=>({status:'ok',http:200,code:0,reason:null,ok:true,dataStatus:'seated',hasTicket:false})});
  app.page.goto=async()=>{throw Error('navigation interrupted')};
  const result=await launchIntroFromShell({app,account});
  assert.equal(result.documentLoaded,false);
  assert.equal(result.route,INTRO_ROUTE);
});

