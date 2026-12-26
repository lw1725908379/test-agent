/**
 * Offline contract tests for qa-motion.mjs window evaluation and conversion.
 *
 * The `status()` and `trajectory()` fixtures build one consistent prison /
 * hybrid-scene window with contiguous fresh samples; each test mutates a single
 * field to pin fail-closed binding, generation and clock rules. No device or
 * QA endpoint is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateQaMotionWindow,toWalkSample,openQaWalkMotion,readQaMotionWindow,QA_HELD_FORWARD_TIMEOUT_MS,heldReadBudget} from './qa-motion.mjs';
import {createHash} from 'node:crypto';
import {resolveAndroidRunPolicy} from '../framework/runtime-policy.mjs';

const tag='sha256:expected-tag';
/**
 * Build a projected QA status fixture at a given device elapsedRealtime ms.
 * Uses a fixed expected account tag and a fully ready Unity/prison scene so a
 * test can vary one field without tripping unrelated gates.
 */
const status=(monoMs=1000)=>({ok:true,monoMs,
  host:{kind:'hybrid-scene',viewport:{cssW:960,cssH:540,dpr:1},hybrid:{host3dWorldReady:true}},
  connection:{accountTag:tag,realmId:'intro',realmEpoch:1,realmScene:'prison',podId:'pod-1',serverGeneration:'generation-1',hasServer:true,routeReady:true,
    helloReceived:true,awaitingInit:false,wireEpoch:4,initLoadGen:7,locSeq:9},
  scene:{locId:'prison'},player:{present:true,alive:true,id:12,x:25,y:8.4,z:23.5,grounded:true}});
const ping={ok:true,latestSeq:10};
/**
 * Build six contiguous samples starting at `first` seq with increasing monoMs,
 * a matching locSeq/locId and a body yaw. Includes charYaw so degree conversion
 * can be asserted; tests delete it to check the null fallback.
 */
const trajectory=(first=11)=>({ok:true,droppedBeforeSeq:0,samples:Array.from({length:6},(_,i)=>({
  seq:first+i,monoMs:1010+i*10,simTime:1+i*.01,locSeq:9,locId:'prison',
  x:25+i*.01,y:8.4,z:23.5,vx:0.2,vy:0,vz:0,speed2d:.2,grounded:true,
  camYaw:Math.PI/2,charYaw:0,stickActive:false,stickPhase:'idle',stickX:0,stickY:0,
  stickSprint:false,stickStopped:false,intentMx:0,intentMz:0,intentSprint:false,
}))});

test('accepts six new samples bound to one QA agent and a fresh status window',()=>{
  const r=evaluateQaMotionWindow({before:status(1000),after:status(1080),beforeAgentId:'scene-agent-1',
    afterAgentId:'scene-agent-1',ping,trajectory:trajectory(),expectedTag:tag,afterStatusRttMs:10});
  assert.equal(r.ready,true);
  assert.equal(r.agentGenerationStable,true);
  assert.equal(r.ageUpperMs,30);
  assert.equal(r.sampleCount,6);
  assert.equal(toWalkSample(r).actorYaw,0);
  assert.equal(toWalkSample(r).cameraYaw,90);
});

test('a missing body yaw stays unavailable rather than becoming camera yaw',()=>{
  const t=trajectory();delete t.samples.at(-1).charYaw;
  const r=evaluateQaMotionWindow({before:status(1000),after:status(1080),beforeAgentId:'same',
    afterAgentId:'same',ping,trajectory:t,expectedTag:tag,afterStatusRttMs:10});
  assert.equal(r.ready,true);
  assert.equal(toWalkSample(r).actorYaw,null);
});

test('rejects document-agent changes, account changes, gaps and stale frames',()=>{
  let r=evaluateQaMotionWindow({before:status(),after:status(1080),beforeAgentId:'old',afterAgentId:'new',ping,
    trajectory:trajectory(),expectedTag:tag,afterStatusRttMs:10});
  assert.equal(r.reason,'document-generation-changed');
  const wrong=status();wrong.connection.accountTag='other';
  r=evaluateQaMotionWindow({before:wrong,after:status(1080),beforeAgentId:'same',afterAgentId:'same',ping,
    trajectory:trajectory(),expectedTag:tag,afterStatusRttMs:10});
  assert.equal(r.reason,'account-mismatch');
  const gap=trajectory();gap.samples[2].seq++;
  r=evaluateQaMotionWindow({before:status(),after:status(1080),beforeAgentId:'same',afterAgentId:'same',ping,
    trajectory:gap,expectedTag:tag,afterStatusRttMs:10});
  assert.equal(r.reason,'sample-binding-or-sequence-invalid');
  r=evaluateQaMotionWindow({before:status(),after:status(1400),beforeAgentId:'same',afterAgentId:'same',ping,
    trajectory:trajectory(),expectedTag:tag,afterStatusRttMs:100});
  assert.equal(r.reason,'sample-stale');
});

test('held QA reader budget comes from framework policy and rejects above-policy timeouts', async () => {
  const policy=resolveAndroidRunPolicy({});
  assert.equal(QA_HELD_FORWARD_TIMEOUT_MS,policy.qa.forward.heldMs);
  const budget=heldReadBudget(policy);
  assert.equal(budget.source,policy.source);
  assert.equal(budget.mode,policy.qa.forward.mode);
  assert.equal(budget.preCalls,1);
  assert.equal(budget.cleanupCalls,1);
  assert.equal(budget.forwardListMs,policy.qa.forward.listMs);
  assert.equal(budget.abortGraceMs,policy.qa.forward.abortGraceMs);
  assert.equal(budget.sampleMs,policy.qa.sample.heldMs);
  await assert.rejects(openQaWalkMotion({adb:'fake',serial:'device',expectedOpenid:'mock',
    verifyUnity:()=>{},heldForwardTimeoutMs:policy.qa.forward.heldMs+1}),/motion-held-forward-timeout-invalid/);
});

test('persistent QA channel feeds motion reads without per-sample adb forwards and verifies only before/after', async () => {
  const openid='mock-motion-account';
  const expectedTag='sha256:'+createHash('sha256').update(openid).digest('hex').slice(0,12);
  const rawHost={ok:true,agents:[{hostKind:'hybrid-scene',agentId:'agent-1',ageMs:12}]};
  const rawStatus=(monoMs)=>({ok:true,monoMs,
    host:{kind:'hybrid-scene',viewport:{cssW:1200,cssH:540,dpr:1},hybrid:{host3dWorldReady:true}},
    connection:{openid,realmId:'intro',realmEpoch:1,realmScene:'prison',podId:'pod-1',serverGeneration:'gen-1',hasServer:true,routeReady:true,
      helloReceived:true,awaitingInit:false,wireEpoch:4,initLoadGen:7,locSeq:9},
    scene:{locId:'prison'},player:{id:12,alive:true,grounded:true,x:25,y:8.4,z:23.5,vx:0.2,vy:0,vz:0,speed2d:0.2}});
  const rawTrajectory={ok:true,droppedBeforeSeq:0,samples:[11,12].map((seq,i)=>({seq,monoMs:1010+i*10,simTime:1+i*.01,locSeq:9,locId:'prison',
    x:25+i*.01,y:8.4,z:23.5,vx:0.2,vy:0,vz:0,speed2d:0.2,grounded:true,camYaw:Math.PI/2,charYaw:0,
    stickActive:false,stickPhase:'idle',stickX:0,stickY:0,stickSprint:false,stickStopped:false,intentMx:0,intentMz:0,intentSprint:false}))};
  const routes=[];let statusCalls=0,verifyCalls=0;
  const qaChannel={async get(route){
    routes.push(route);
    if(route==='/__qa/host')return rawHost;
    if(route==='/__qa/status')return rawStatus(statusCalls++===0?1000:1080);
    if(route==='/__qa/ping')return {ok:true,latestSeq:10};
    if(route.startsWith('/__qa/trajectory?'))return rawTrajectory;
    throw new Error('unexpected route '+route);
  }};
  const result=await readQaMotionWindow({adb:'fake-adb-must-not-run',serial:'device',expectedOpenid:openid,
    verifyUnity:async()=>{verifyCalls++;},sampleCount:2,maxAgeMs:240,pollMs:1,qaChannel});
  assert.equal(result.ready,true);
  assert.equal(result.sampleCount,2);
  assert.equal(result.accountMatch,true);
  assert.equal(verifyCalls,2);
  assert.ok(routes.includes('/__qa/host'));
  assert.ok(routes.some(route=>route.startsWith('/__qa/trajectory?since=10')));
  assert.equal(expectedTag.length,19);
  await assert.rejects(openQaWalkMotion({adb:'fake',serial:'device',expectedOpenid:'x',verifyUnity:()=>{},qaChannel:{}}),/motion-qa-channel-invalid/);
});

test('evaluateQaMotionWindow accepts an explicit motel/tavern scene scope', () => {
  const motel = status(1000);
  motel.scene = {locId:'motel'};
  motel.connection = {...motel.connection, realmScene:'tavern'};
  const traj = trajectory();
  traj.samples = traj.samples.map(s => ({...s, locId:'motel'}));
  const r = evaluateQaMotionWindow({before:motel, after:{...motel, monoMs:1080}, beforeAgentId:'scene-agent-1',
    afterAgentId:'scene-agent-1', ping, trajectory:traj, expectedTag:tag, afterStatusRttMs:10,
    expectedScene:'motel', expectedRealmScene:'tavern'});
  assert.equal(r.ready, true);
  // Default prison scope must still reject the motel window.
  const blocked = evaluateQaMotionWindow({before:motel, after:{...motel, monoMs:1080}, beforeAgentId:'scene-agent-1',
    afterAgentId:'scene-agent-1', ping, trajectory:traj, expectedTag:tag, afterStatusRttMs:10});
  assert.equal(blocked.ready, false);
  assert.equal(blocked.reason, 'unity-not-ready');
});
