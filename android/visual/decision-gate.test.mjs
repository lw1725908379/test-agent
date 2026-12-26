/*
 * Offline unit tests for decision-gate.mjs (visual layer, node:test). Uses only
 * an in-memory frame/candidate fixture; no device, screenshot, model or input
 * channel is opened. Each test fixes the run context clock and bindings so the
 * single-use and freshness gates can be asserted deterministically.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createDecisionGate} from './decision-gate.mjs';

const frame={id:'f1',capturedAtMs:1000,width:2376,height:1080,sceneToken:'scene1',
  redactionVerified:true,deviceBinding:'verified',environment:'test',accountBinding:'verified'};
const candidate={id:'broker',frameId:'f1',sceneToken:'scene1',enabled:true,source:'native',box:{x:20,y:30,w:200,h:100}};
// Test helper: build a fresh gate over the fixed fixture, with overrides to
// simulate invalid policy/observation contexts. No factory state is shared.
const gate=(overrides={})=>createDecisionGate({frame,candidates:[candidate],allowedActions:['tap','hold','wait','stop'],budget:3,...overrides});
const context={nowMs:1200,currentSceneToken:'scene1',currentFrameId:'f1',remainingBudget:3,foregroundVerified:true};

test('only a current candidate can produce a bounded tap and cannot replay',()=>{
  const decide=gate();
  assert.deepEqual(decide('{"frameId":"f1","action":"tap","targetId":"broker"}',context),
    {ok:true,action:'tap',targetId:'broker',point:{x:120,y:80}});
  assert.equal(decide('{"frameId":"f1","action":"tap","targetId":"broker"}',context).reason,'frame-already-consumed');
});
test('rejects coordinates, extra commands, unknown target and malformed native action',()=>{
  for (const x of [
    '{"frameId":"f1","action":"tap","targetId":"broker","x":30}',
    '{"frameId":"f1","action":"tap","targetId":"unknown"}',
    '{"frameId":"f1","action":"tap","targetId":"broker","command":"reset"}',
    '<|action_start|>0 0 0<|action_sep|> W<|action_end|>',
  ]) assert.equal(gate()(x,context).ok,false);
});
test('requires fresh same-frame same-scene foreground and a bounded hold',()=>{
  const proposal={frameId:'f1',action:'hold',targetId:'broker',durationMs:500};
  assert.equal(gate()(proposal,{...context,nowMs:5000}).reason,'stale-frame');
  assert.equal(gate()(proposal,{...context,currentSceneToken:'other'}).reason,'context-changed');
  assert.equal(gate()(proposal,{...context,currentFrameId:'f2'}).reason,'context-changed');
  assert.equal(gate()(proposal,{...context,foregroundVerified:false}).reason,'context-changed');
  assert.equal(gate()({...proposal,durationMs:4000},context).reason,'invalid-duration');
  assert.equal(gate()(proposal,{...context,remainingBudget:0}).reason,'budget-exhausted');
});
test('rejects unredacted, unbound, malformed, disabled and stale candidate contexts',()=>{
  assert.throws(()=>gate({frame:{...frame,redactionVerified:false}}),/invalid-frame-context/);
  assert.throws(()=>gate({frame:{...frame,accountBinding:'unverified'}}),/invalid-frame-context/);
  assert.throws(()=>gate({candidates:[{...candidate,enabled:false}]}),/invalid-candidate/);
  assert.throws(()=>gate({candidates:[{...candidate,frameId:'old'}]}),/invalid-candidate/);
  assert.throws(()=>gate({candidates:[candidate,candidate]}),/invalid-candidate/);
  assert.throws(()=>gate({candidates:[{...candidate,box:{x:2300,y:0,w:100,h:100}}]}),/invalid-candidate/);
});
test('a rejected response cannot be retried on the same frame',()=>{
  const decide=gate();assert.equal(decide('bad',context).reason,'invalid-json');
  assert.equal(decide({frameId:'f1',action:'stop'},context).reason,'frame-already-consumed');
});
