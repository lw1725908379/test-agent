/** Offline TP safety-contract tests; never contacts a device or an Admin API. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {tpToPoint} from './tp-to-point.mjs';

const point={x:25,y:8.4,z:23.5};
const state=(seq=1,player={x:60,y:8.4,z:19,grounded:true,swimming:false,inVehicle:false,speed:0})=>
  ({sceneToken:'a'.repeat(32),accountMatches:true,scene:'prison',actor:1,
    serverGeneration:'generation',seatVerified:true,seq,t:seq*100,player});
const fixture=()=>{
  let sent=0,seq=0;
  const args={point,readCurrent:async()=>state(),validateLanding:async()=>({ok:true,support:true,
    collisionFree:true,waterFree:true,floorMatched:true,point,binding:state()}),
    sendBound:async()=>{sent++;return {ok:true};},readSettled:async()=>state(++seq,{...point,
      grounded:true,swimming:false,inVehicle:false,speed:0})};
  args.sendBound.supportsExpectedGeneration=true;
  return {args,count:()=>sent};
};

test('executes one generation-bound TP only after live landing validation',async()=>{
  const f=fixture();assert.deepEqual(await tpToPoint(f.args),{status:'landed',tpRequests:1});assert.equal(f.count(),1);
});
test('refuses missing generation enforcement before sending',async()=>{
  const f=fixture();f.args.sendBound.supportsExpectedGeneration=false;
  await assert.rejects(tpToPoint(f.args),/tp-generation-guard-unavailable/);assert.equal(f.count(),0);
});
test('refuses invalid support or changed connection before sending',async()=>{
  const f=fixture();f.args.validateLanding=async()=>({ok:true,support:false});
  await assert.rejects(tpToPoint(f.args),/tp-landing-unverified/);assert.equal(f.count(),0);
  const g=fixture();let n=0;g.args.readCurrent=async()=>({...state(),sceneToken:++n===1?'a'.repeat(32):'b'.repeat(32)});
  await assert.rejects(tpToPoint(g.args),/tp-binding-changed/);assert.equal(g.count(),0);
});
test('does not equate an acknowledgement with a verified landing',async()=>{
  const f=fixture();f.args.readSettled=async()=>state();
  await assert.rejects(tpToPoint(f.args),/tp-landing-not-verified/);assert.equal(f.count(),1);
});
