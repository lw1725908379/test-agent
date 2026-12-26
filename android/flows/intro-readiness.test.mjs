/**
 * Offline unit tests for intro-readiness.mjs. Verifies the QA readiness gate
 * and the stable-window polling (including generation/clock restarts and
 * fail-closed behavior) using injected snapshots and virtual clocks.
 * No device or product I/O; test titles carry the verification intent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateIntroReadiness,waitForIntroReady} from './intro-readiness.mjs';
const tag='matching';
// Build a fully-ready QA status snapshot; `extra` shallow-overrides top-level
// status fields to simulate a single failed gate in a test.
const ready=(mono=100,extra={})=>({status:{ok:true,monoMs:mono,host:{kind:'hybrid-scene',hybrid:{host3dWorldReady:true}},connection:{accountTag:tag,hasServer:true,routeReady:true,helloReceived:true,awaitingInit:false,realmScene:'prison',wireEpoch:1,initLoadGen:2,locSeq:3},scene:{locId:'prison'},player:{present:true,alive:true,id:4,x:25,y:8.4,z:23.5},...extra}});
test('requires actual player, generation, scene and connection readiness',()=>{
 assert.equal(evaluateIntroReadiness(ready(),tag).ready,true);
 for(const change of [{host:{kind:'hybrid-shell'}},{player:{present:true,alive:false,id:4}},{scene:{locId:'motel'}},{connection:{accountTag:'wrong'}}])assert.equal(evaluateIntroReadiness(ready(100,change),tag).ready,false);
});
test('waits through pending and stable window, without exposing binding keys',async()=>{
 let t=0,i=0;const reports=[];const frames=[ready(100,{host:{kind:'hybrid-shell'}}),ready(200),ready(300),ready(400)];
 const result=await waitForIntroReady({read:async()=>frames[Math.min(i++,frames.length-1)],verifyForeground:async()=>{},expectedTag:tag,timeoutMs:5000,stableMs:1000,pollMs:500,now:()=>t,sleep:async ms=>{t+=ms},onSample:async s=>reports.push(s)});
 assert.equal(result.ready,true);assert.equal(result.attempts,4);assert.equal(JSON.stringify(reports).includes(tag),false);
});
test('generation changes and repeated clock restart the stable window',async()=>{
 let t=0,i=0;const frames=[ready(100),ready(100),ready(200),ready(300,{player:{present:true,alive:true,id:5,x:25,y:8.4,z:23.5}}),ready(400,{player:{present:true,alive:true,id:5,x:25,y:8.4,z:23.5}}),ready(500,{player:{present:true,alive:true,id:5,x:25,y:8.4,z:23.5}})];
 const result=await waitForIntroReady({read:async()=>frames[Math.min(i++,frames.length-1)],verifyForeground:async()=>{},expectedTag:tag,timeoutMs:5000,stableMs:1000,pollMs:500,now:()=>t,sleep:async ms=>{t+=ms}});
 assert.equal(result.ready,true);assert.equal(result.attempts,6);
});
test('fails closed on unavailable state or lost foreground',async()=>{
 let t=0;const result=await waitForIntroReady({read:async()=>{throw Error('offline')},verifyForeground:async()=>{},expectedTag:tag,timeoutMs:1000,pollMs:500,now:()=>t,sleep:async ms=>{t+=ms}});
 assert.equal(result.ready,false);assert.equal(result.reason,'unity-readiness-timeout');
 await assert.rejects(waitForIntroReady({read:async()=>ready(),verifyForeground:async()=>{throw Error('foreground-lost')},expectedTag:tag}),/foreground-lost/);
});


