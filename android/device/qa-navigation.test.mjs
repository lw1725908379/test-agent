/**
 * Offline contract tests for qa-navigation.mjs plan projection.
 *
 * The fixtures build one bound prison route (status/stand/path); each test
 * breaks a single binding or geometry rule to confirm the plan fails closed
 * and never grants movement without P0/P1 authorization. No device or QA
 * endpoint is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateQaNavigationPlan, readQaNavigationPlan} from './qa-navigation.mjs';
import {createHash} from 'node:crypto';

/** Build a projected ready prison status fixture with a fixed expected tag. */
const status=()=>({ok:true,host:{kind:'hybrid-scene',hybrid:{host3dWorldReady:true}},
  connection:{accountTag:'expected',realmScene:'prison',podId:'pod-1',serverGeneration:'generation-1',hasServer:true,routeReady:true,helloReceived:true,
    awaitingInit:false,wireEpoch:4,initLoadGen:7,locSeq:9},
  scene:{locId:'prison'},player:{present:true,alive:true,id:12,x:25,y:8.4,z:23,grounded:true,speed2d:0}});
/** Build a stand fixture: target found and a reachable point with finite height. */
const stand=()=>({ok:true,found:true,target:{id:'tattooist',label:'Broker',x:64,y:8.5,z:17,radius:2.8},
  stand:{x:64,y:8.4,z:17.95,faceYaw:1.2,source:'walkStand',pathReachableFromPlayer:true,pathLength:39.75},
  tpCheck:{canInteract:false,blockReason:'too-far'}});
/** Build a two-point path fixture whose endpoints match the stand and player. */
const path=()=>({ok:true,from:{x:25,y:8.4,z:23},to:{x:64,y:8.4,z:17.95},pathLength:39.75,
  waypoints:[{x:25,y:8.4,z:23},{x:64,y:8.4,z:17.95}]});

test('builds a bound 3D route candidate but keeps movement gated by P0 and P1',()=>{
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:stand(),path:path(),expectedTag:'expected'});
  assert.equal(plan.status,'route-candidate');
  assert.equal(plan.routeValid,true);
  assert.equal(plan.movementReady,false);
  assert.deepEqual(plan.executionBlockers,['motion-p0-unverified','stick-p1-unverified']);
  assert.equal(plan.path.pathLength,39.75);
  assert.match(plan.sceneToken,/^[a-f0-9]{32}$/);
  assert.deepEqual(plan.path.routePoints[0],{x:25,y:8.4,z:23});
  assert.equal(plan.path.routePoints.length,3);
});

test('rejects any route waypoint whose floor height is missing',()=>{
  const route=path();route.waypoints[1].y=null;
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:stand(),path:route,expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('waypoint-height-missing'));
});

test('rejects a path calculated from a different live player start',()=>{
  const route=path();route.from={x:80,y:8.4,z:80};
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),stand:stand(),path:route,expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('path-start-mismatch'));
});

test('rejects an account or connection change between target and path reads',()=>{
  const changed=status();changed.connection.wireEpoch++;
  const plan=evaluateQaNavigationPlan({before:status(),after:changed,beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:stand(),path:path(),expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('connection-changed'));
  const wrong=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:stand(),path:path(),expectedTag:'other'});
  assert.ok(wrong.blockers.includes('account-mismatch'));
});

test('rejects a changed QA document agent even when the realm connection is stable',()=>{
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-old',afterAgentId:'agent-new',stand:stand(),path:path(),expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('document-generation-unverified'));
});

test('requires and pins the server pod generation across stand/path reads',()=>{
  const missing=status();missing.connection.serverGeneration=null;
  const blocked=evaluateQaNavigationPlan({before:missing,after:missing,beforeAgentId:'agent-1',afterAgentId:'agent-1',
    stand:stand(),path:path(),expectedTag:'expected'});
  assert.ok(blocked.blockers.includes('server-generation-unverified'));
  const changed=status();changed.connection.serverGeneration='generation-2';
  const switched=evaluateQaNavigationPlan({before:status(),after:changed,beforeAgentId:'agent-1',afterAgentId:'agent-1',
    stand:stand(),path:path(),expectedTag:'expected'});
  assert.ok(switched.blockers.includes('connection-changed'));
});

test('legacy APK without generation fields still routes via session bindings (no atomic bind)',()=>{
  // Old deployed APK does not expose podId/serverGeneration at all (both null).
  // Route must still be usable via wire/init/locSeq/realm/actor/agent bindings,
  // but the binding must report generationBinding=unavailable — no fabricated value.
  const legacy=status();legacy.connection.podId=null;legacy.connection.serverGeneration=null;
  const plan=evaluateQaNavigationPlan({before:legacy,after:legacy,beforeAgentId:'agent-1',afterAgentId:'agent-1',
    stand:stand(),path:path(),expectedTag:'expected'});
  assert.equal(plan.routeValid,true);
  assert.ok(!plan.blockers.includes('server-generation-unverified'));
  assert.equal(plan.binding.generationBinding,'unavailable');
  assert.equal(plan.binding.connectionStable,true);
});

test('generation appearing on only one side fails closed (no silent downgrade)',()=>{
  const b=status();b.connection.podId=null;b.connection.serverGeneration=null;
  const a=status(); // has pod-1 / generation-1
  const plan=evaluateQaNavigationPlan({before:b,after:a,beforeAgentId:'agent-1',afterAgentId:'agent-1',
    stand:stand(),path:path(),expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('server-generation-unverified'));
  assert.equal(plan.binding.generationBinding,'unverified');
});

test('accepts a QA-simplified single-waypoint straight path for replanning',()=>{
  const route=path();
  route.waypoints=[{x:64,y:8.4,z:17.95}];
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:stand(),path:route,expectedTag:'expected'});
  assert.equal(plan.routeValid,true);
  assert.equal(plan.status,'route-candidate');
  assert.equal(plan.path.waypointCount,1);
  assert.equal(plan.path.routePoints.length,2);
  assert.deepEqual(plan.path.routePoints[0],{x:25,y:8.4,z:23});
  assert.deepEqual(plan.path.routePoints[1],{x:64,y:8.4,z:17.95});
});

test('rejects missing targets and paths rather than fabricating a route',()=>{
  const plan=evaluateQaNavigationPlan({before:status(),after:status(),beforeAgentId:'agent-1',afterAgentId:'agent-1',stand:{ok:false,found:false},path:null,expectedTag:'expected'});
  assert.equal(plan.routeValid,false);
  assert.ok(plan.blockers.includes('target-unavailable'));
  assert.ok(plan.blockers.includes('path-unavailable'));
});

test('persistent QA channel feeds navigation plan reads with one pre/post Unity verify', async () => {
  const openid='mock-nav-account';
  const rawHost={ok:true,agents:[{hostKind:'hybrid-scene',agentId:'agent-1',ageMs:12}]};
  const rawStatus=()=>({ok:true,host:{kind:'hybrid-scene',viewport:{cssW:1200,cssH:540,dpr:1},hybrid:{host3dWorldReady:true}},
    connection:{openid,realmId:'intro',realmEpoch:1,realmScene:'prison',podId:'pod-1',serverGeneration:'gen-1',hasServer:true,routeReady:true,
      helloReceived:true,awaitingInit:false,wireEpoch:4,initLoadGen:7,locSeq:9},
    scene:{locId:'prison'},player:{id:12,alive:true,grounded:true,x:25,y:8.4,z:23,vx:0,vy:0,vz:0,speed2d:0}});
  const routes=[];let verifyCalls=0;
  const qaChannel={async get(route){
    routes.push(route);
    if(route==='/__qa/host')return rawHost;
    if(route==='/__qa/status')return rawStatus();
    if(route==='/__qa/stand?id=tattooist')return stand();
    if(route.startsWith('/__qa/path?'))return path();
    throw new Error('unexpected route '+route);
  }};
  const plan=await readQaNavigationPlan({adb:'fake-adb-must-not-run',serial:'device',targetId:'tattooist',
    expectedOpenid:openid,verifyUnity:async()=>{verifyCalls++;},motionP0Verified:true,stickP1Verified:true,qaChannel});
  assert.equal(plan.status,'route-candidate',JSON.stringify(plan.blockers));
  assert.equal(plan.routeValid,true);
  assert.equal(plan.movementReady,true);
  assert.equal(verifyCalls,2);
  assert.equal(routes.filter(route=>route==='/__qa/status').length,2);
  assert.ok(routes.includes('/__qa/stand?id=tattooist'));
  assert.ok(routes.some(route=>route.startsWith('/__qa/path?')));
  await assert.rejects(readQaNavigationPlan({adb:'fake',serial:'device',expectedOpenid:openid,
    verifyUnity:async()=>{},qaChannel:{}}),/qa navigation arguments invalid/);
  assert.equal(createHash('sha256').update(openid).digest('hex').length,64);
});

test('evaluateQaNavigationPlan accepts explicit expected scene/realmScene (motel/tavern)', () => {
  const motel = status();
  motel.scene = {locId:'motel'};
  motel.connection = {...motel.connection, realmScene:'tavern'};
  const plan = evaluateQaNavigationPlan({before:motel, after:motel, beforeAgentId:'agent-1', afterAgentId:'agent-1',
    stand:stand(), path:path(), expectedTag:'expected', expectedScene:'motel', expectedRealmScene:'tavern'});
  assert.equal(plan.status, 'route-candidate');
  assert.equal(plan.scene, 'motel');
  // Default prison scope must still reject a motel snapshot.
  const blocked = evaluateQaNavigationPlan({before:motel, after:motel, beforeAgentId:'agent-1', afterAgentId:'agent-1',
    stand:stand(), path:path(), expectedTag:'expected'});
  assert.ok(blocked.blockers.includes('scene-unverified'));
});
