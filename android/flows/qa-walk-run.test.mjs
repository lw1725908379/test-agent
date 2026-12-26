/*
 * Offline tests for qa-walk-run.mjs route building: flat-plane authorization,
 * source endpoint preservation, the bounded first probe and fail-closed binding
 * checks. Pure functions only; no device access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildQaWalkRoute,runQaWalkToTarget,verifyNeutralRecovery} from './qa-walk-run.mjs';

const sceneToken='a'.repeat(32);
// Builds a prison navigation plan with two missing waypoint heights and all
// bindings valid, so tests can exercise the flat-plane authorization boundary.
const plan=()=>({sceneToken,scene:'prison',binding:{accountMatch:true,connectionStable:true,agentGenerationStable:true,statusReady:true},
  blockers:['waypoint-height-missing'],stand:{xyz:[64,8.4,17.95]},path:{pathLength:39.75,
    routePoints:[{x:25,y:8.4,z:23.5},{x:61.75,y:null,z:18.75},{x:64.25,y:null,z:17.75},{x:64,y:8.4,z:17.95}]},
  executionBlockers:['stick-p1-unverified']});

test('requires an explicit flat-plane assumption and preserves source endpoints',()=>{
  assert.throws(()=>buildQaWalkRoute(plan(),{sceneToken}),/walk-waypoint-height-missing/);
  const built=buildQaWalkRoute(plan(),{sceneToken,assumeFlatPlane:true,flatPlaneY:8.4});
  assert.equal(built.yPolicy,'operator-authorized-flat-plane');
  assert.deepEqual(built.route.points[0],[25,8.4,23.5]);
  assert.deepEqual(built.route.points[1],[61.75,8.4,18.75]);
  assert.deepEqual(built.route.points.at(-1),[64,8.4,17.95]);
});

test('uses a bounded, low-amplitude first route probe while P1 remains explicitly unverified',()=>{
  const built=buildQaWalkRoute(plan(),{sceneToken,assumeFlatPlane:true,flatPlaneY:8.4});
  assert.equal(built.route.startupProbeDistance,0.45);
  assert.equal(built.route.startupProbeMagnitude,0.35);
  assert.equal(built.route.inputAckMs,800);
  assert.equal(plan().executionBlockers.includes('stick-p1-unverified'),true);
});

test('rejects non-flat known endpoints and unverified bindings',()=>{
  const sloped=plan();sloped.stand.xyz[1]=8.8;
  assert.throws(()=>buildQaWalkRoute(sloped,{sceneToken,assumeFlatPlane:true,flatPlaneY:8.4}),/walk-flat-plane/);
  const changed=plan();changed.binding.connectionStable=false;
  assert.throws(()=>buildQaWalkRoute(changed,{sceneToken,assumeFlatPlane:true,flatPlaneY:8.4}),/walk-route-binding/);
  assert.throws(()=>buildQaWalkRoute(plan(),{sceneToken:'b'.repeat(32),assumeFlatPlane:true,flatPlaneY:8.4}),/walk-route-binding/);
});

function recoverySample(seq,{x=25,y=8.4,z=23.5,right=0,forward=0,speed=0}={}){
  return {scene:sceneToken,map:'prison',actor:7,seq,t:1000+seq*80,x,y,z,speed,
    input:{right,forward},active:true,w:1200,h:540};
}

function livePlan(start=[25,8.4,23.5],stand=[64,8.4,17.95],
  {target={id:'exit_e',label:'快艇码头',xyz:[64,2,18],radius:2.8},standSource='walkStand',reachable=true}={}){
  return {sceneToken,scene:'prison',binding:{accountMatch:true,connectionStable:true,
    agentGenerationStable:true,statusReady:true},target,blockers:['waypoint-height-missing'],
    stand:{xyz:stand,source:standSource,pathReachableFromPlayer:reachable},
    path:{pathLength:39.75,routePoints:[{x:start[0],y:start[1],z:start[2]},
      {x:61.75,y:null,z:18.75},{x:stand[0],y:null,z:stand[2]},
      {x:stand[0],y:stand[1],z:stand[2]}]}};
}

test('replans at most twice after a verified neutral pair and keeps the same target/session',async()=>{
  let reads=0,planReads=0,walkCalls=0,closed=false;
  const motion={sceneToken,async readUnitySample(){
    reads++;
    return recoverySample(reads);
  },close(){closed=true;}};
  const records=[];
  const result=await runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},
    assumeFlatPlane:true,flatPlaneY:8.4,targetId:'exit_e',record:e=>records.push(e),adapters:{
      async openMotion(){return motion;},
      async readPlan(){planReads++;return livePlan();},
      async openTouch(){return {async close(){}};},
      async walk(){walkCalls++;if(walkCalls<3)throw new Error('walk-stuck');
        return {status:'arrived-at-stand-point',end:recoverySample(reads+1)};},
    }});
  assert.equal(result.replanCount,2);
  assert.equal(walkCalls,3);
  assert.equal(planReads,3);
  assert.equal(reads,5,'one initial calibration sample and two neutral samples per replan');
  assert.equal(records.filter(e=>e.event==='route-replanned').length,2);
  assert.equal(closed,true);
});

test('does not request a new route without two advancing neutral samples',async()=>{
  const motion={sceneToken,reads:[recoverySample(2),recoverySample(2)],
    async readUnitySample(){return this.reads.shift();}};
  await assert.rejects(verifyNeutralRecovery(motion,sceneToken),/walk-recovery-samples-not-advancing/);
  const moving={sceneToken,reads:[recoverySample(3,{right:0.2}),recoverySample(4)],
    async readUnitySample(){return this.reads.shift();}};
  await assert.rejects(verifyNeutralRecovery(moving,sceneToken),/walk-recovery-neutral-unverified/);
});

test('rebinds a refreshed stand within the same target radius after an off-path walk',async()=>{
  let reads=0,planReads=0,walkCalls=0;
  const records=[];
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  const result=await runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',record:e=>records.push(e),adapters:{async openMotion(){return motion;},
      async readPlan(){planReads++;return planReads===1?livePlan():livePlan(undefined,[64.25,8.4,17.75],
        {standSource:'navFallback'});},
      async openTouch(){return {async close(){}};},
      async walk(){walkCalls++;if(walkCalls===1)throw new Error('walk-off-path');
        return {status:'arrived-at-stand-point',end:recoverySample(reads+1)};}}});
  assert.equal(result.replanCount,1);
  assert.equal(result.route.points.at(-1)[0],64.25);
  const replanned=records.find(e=>e.event==='route-replanned');
  assert.equal(replanned.standRebound,true);
  assert.equal(replanned.standSource,'navFallback');
  assert.deepEqual(replanned.refreshedStand,[64.25,8.4,17.75]);
  assert.equal(replanned.targetUnchanged,true);
});

test('refuses a refreshed route when the target identity changes',async()=>{
  let reads=0,planReads=0;
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',adapters:{async openMotion(){return motion;},
      async readPlan(){planReads++;return planReads===1?livePlan():livePlan(undefined,undefined,
        {target:{id:'exit_d',label:'other',xyz:[64,2,18],radius:2.8}});},
      async openTouch(){return {async close(){}};},async walk(){throw new Error('walk-off-path');}}}),
  /walk-replan-target-changed/);
  const movedMotion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  let movedReads=0;
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',adapters:{async openMotion(){return movedMotion;},
      async readPlan(){movedReads++;return movedReads===1?livePlan():livePlan(undefined,undefined,
        {target:{id:'exit_e',label:'快艇码头',xyz:[64.5,2,18],radius:2.8}});},
      async openTouch(){return {async close(){}};},async walk(){throw new Error('walk-off-path');}}}),
  /walk-replan-target-changed/);
});

test('refuses a refreshed route when the stand leaves the target radius or is unreachable',async()=>{
  let reads=0,planReads=0;
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',adapters:{async openMotion(){return motion;},
      async readPlan(){planReads++;return planReads===1?livePlan():livePlan(undefined,[68,8.4,17.95]);},
      async openTouch(){return {async close(){}};},async walk(){throw new Error('walk-off-path');}}}),
  /walk-replan-stand-changed/);
  let reads2=0,planReads2=0;
  const motion2={sceneToken,async readUnitySample(){return recoverySample(++reads2);},close(){}};
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',adapters:{async openMotion(){return motion2;},
      async readPlan(){planReads2++;return planReads2===1?livePlan():livePlan(undefined,undefined,
        {standSource:'navFallback',reachable:false});},
      async openTouch(){return {async close(){}};},async walk(){throw new Error('walk-off-path');}}}),
  /walk-replan-stand-changed/);
});

test('refuses a refreshed route when target identity metadata is missing',async()=>{
  let reads=0,planReads=0;
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',adapters:{async openMotion(){return motion;},
      async readPlan(){planReads++;const p=livePlan();if(planReads>1)delete p.target;return p;},
      async openTouch(){return {async close(){}};},async walk(){throw new Error('walk-off-path');}}}),
  /walk-replan-target-unverified/);
});

test('records replan failure stage and sanitized error chain',async()=>{
  let reads=0,planReads=0;
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){}};
  const records=[];
  const failure=Object.assign(new Error('qa-diag: http-503-unavailable'),{code:'E_QA',cause:new Error('socket closed')});
  let caught;
  try{
    await runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
      device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
      flatPlaneY:8.4,record:e=>records.push(e),adapters:{
        async openMotion(){return motion;},
        async readPlan(){planReads++;if(planReads===1)return livePlan();throw failure;},
        async openTouch(){return {async close(){}};},
        async walk(){throw new Error('walk-off-path');},
      }});
  }catch(error){caught=error;}
  const failed=records.find(e=>e.event==='route-replan-failed');
  assert.equal(failed.attempt,1);
  assert.equal(failed.stage,'read-plan');
  assert.equal(failed.error.code,'E_QA');
  assert.equal(failed.error.message,'qa-diag: http-503-unavailable');
  assert.equal(failed.error.cause.message,'socket closed');
  assert.equal(caught.replanStage,'read-plan');
  assert.equal(caught.replanAttempt,1);
});

test('stops after the configured replan budget instead of looping',async()=>{
  let reads=0,planReads=0,walkCalls=0,closed=false;
  const motion={sceneToken,async readUnitySample(){return recoverySample(++reads);},close(){closed=true;}};
  await assert.rejects(runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,
    flatPlaneY:8.4,targetId:'exit_e',maxRouteReplans:1,adapters:{async openMotion(){return motion;},
      async readPlan(){planReads++;return livePlan();},async openTouch(){return {async close(){}};},
      async walk(){walkCalls++;throw new Error('walk-stuck');}}}),/walk-stuck/);
  assert.equal(walkCalls,2);
  assert.equal(planReads,2);
  assert.equal(closed,true);
});

test('forwards one injected persistent qaChannel to motion and plan readers', async () => {
  const channel={get:async()=>({})};
  let motionOpts=null,planOpts=[];
  const motion={sceneToken,async readUnitySample(){return recoverySample(1);},close(){}};
  const result=await runQaWalkToTarget({adb:'adb',serial:'device',account:{openid:'mock-openid'},
    device:{async verify(){}},serverJar:'mock.jar',calibration:{w:1200,h:540},assumeFlatPlane:true,flatPlaneY:8.4,
    qaChannel:channel,adapters:{
      async openMotion(opts){motionOpts=opts;return motion;},
      async readPlan(opts){planOpts.push(opts);return livePlan();},
      async openTouch(){return {async close(){}};},
      async walk(){return {status:'arrived-at-stand-point',end:recoverySample(2)};},
    }});
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(motionOpts.qaChannel,channel);
  assert.ok(planOpts.length>=1);
  assert.ok(planOpts.every(opts=>opts.qaChannel===channel));
});

test('elevation-authorized route interpolates missing heights for multi-level walk (broker deck -> cove dock)',()=>{
  const sloped=plan();
  sloped.stand.xyz=[64,1.42,17.95];
  sloped.path.routePoints[0].y=8.4;
  sloped.path.routePoints[1].y=null;
  sloped.path.routePoints[2].y=null;
  sloped.path.routePoints[3].y=1.42;
  assert.throws(()=>buildQaWalkRoute(sloped,{sceneToken,assumeFlatPlane:true,flatPlaneY:8.4}),/walk-flat-plane/);
  const built=buildQaWalkRoute(sloped,{sceneToken,allowElevationChange:true});
  assert.equal(built.yPolicy,'operator-authorized-elevation-change');
  assert.equal(built.route.ignoreIntermediateHeight,true);
  assert.ok(built.route.maxMs >= 90_000 && built.route.maxMs <= 90_000);
  assert.equal(built.route.points[0][1],8.4);
  assert.equal(built.route.points.at(-1)[1],1.42);
  for(const point of built.route.points) assert.ok(point.every(Number.isFinite));
  assert.ok(built.route.points[1][1]<8.4&&built.route.points[1][1]>1.42);
  const missingEndpoints=plan();
  missingEndpoints.stand.xyz=null;
  missingEndpoints.path.routePoints[missingEndpoints.path.routePoints.length-1].y=null;
  assert.throws(()=>buildQaWalkRoute(missingEndpoints,{sceneToken,allowElevationChange:true}),/walk-elevation-endpoints-unverified|walk-route-binding/);
});

test('buildQaWalkRoute and verifyNeutralRecovery accept an explicit expected scene (motel)', async () => {
  const motel = plan();
  motel.scene = 'motel';
  motel.stand.xyz = [64, 2.08, 17.95];
  motel.path.routePoints = motel.path.routePoints.map(p => ({...p, y: p.y === null ? null : 2.08}));
  const built = buildQaWalkRoute(motel, {sceneToken, assumeFlatPlane:true, flatPlaneY:2.08, expectedScene:'motel'});
  assert.equal(built.route.map, 'motel');
  assert.equal(built.yPolicy, 'operator-authorized-flat-plane');
  // Still fails closed if the scene does not match the requested one.
  assert.throws(() => buildQaWalkRoute(motel, {sceneToken, assumeFlatPlane:true, flatPlaneY:2.08}), /walk-route-binding/);
  let n = 0;
  const motion = { readUnitySample: async () => ({...recoverySample(++n, {x:111,y:2.08,z:288.8}), map:'motel'}) };
  const ok = await verifyNeutralRecovery(motion, sceneToken, {expectedScene:'motel'});
  assert.equal(ok.map, 'motel');
  await assert.rejects(verifyNeutralRecovery(motion, sceneToken, {}), /walk-recovery-neutral-unverified/);
});
