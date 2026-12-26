/**
 * Offline contract tests for story-diagnostics.mjs decoding and verification.
 *
 * `decode()` builds a synthetic, authenticated test-environment heartbeat and
 * `check()` wraps it with a fixed device clock ceiling; tests mutate one field
 * to pin the fail-closed proof, freshness and session-continuity rules. Device
 * adapters are mocked with in-memory `run`/`verify`; no real device is touched.
 */
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeStorySample,openStoryDiagnostics,verifyStorySample} from './story-diagnostics.mjs';

const openid='synthetic-dedicated-test-player';
const overlay='a'.repeat(32), connection='b'.repeat(32), scene='c'.repeat(32);
const proof=createHash('sha256').update(`${overlay}\n${openid}`).digest('hex');
const baseline={v:1,environment:'test',overlay,connection,scene,proof,realm:'intro',epoch:1,
  seq:1,youSeq:1,loc:'prison',t:7000,sceneAt:3500,youAt:3600,synced:true,kol:0,spit:0,escaped:0,guideDone:[],
  reach:{tattooist:'reachable',prison_spit:'blocked',exit_e:'missing'}};
/** Build a decoded sample from a synthetic story frame with field overrides. */
const decode=fields=>decodeStorySample(JSON.stringify({...baseline,...fields}));
/** Verify a sample with a fixed device clock ceiling, plus optional overrides. */
const check=(sample,extra)=>verifyStorySample(sample,{expectedOpenid:openid,deviceMsUpper:8000,...extra});

test('a fresh heartbeat can repeat the previous private packet without refreshing its timestamp',()=>{
  const previous=check(decode({unapprovedField:'not retained'}));
  const next=check(decode({seq:2,t:7400}),{previous});
  assert.equal(next.youAt,3600);
  assert.equal(next.youSeq,previous.youSeq);
  assert.equal(Object.hasOwn(next,'proof'),false);
  assert.equal(Object.hasOwn(previous,'unapprovedField'),false);
  assert.throws(()=>check(decode({seq:2,t:7400,kol:1}),{previous}),/snapshot-inconsistent/);
  assert.throws(()=>check(decode(),{previous}),/stream-changed/);
});

test('reject stale samples, account mismatch, unauthenticated inputs, and missing state',()=>{
  assert.throws(()=>check(decode({t:5300})),/frame-stale/);
  assert.throws(()=>check(decode(),{expectedOpenid:'someone-else'}),/account-mismatch/);
  assert.throws(()=>decode({youAt:0}),/frame-malformed/);
  assert.throws(()=>decode({environment:'other'}),/frame-malformed/);
  assert.throws(()=>decode({spit:undefined}),/story state is incomplete/);
  assert.throws(()=>decode({reach:{tattooist:'reachable'}}),/frame-malformed/);
});

test('a planned arrival only accepts a fresh motel scene in the same authenticated overlay',()=>{
  const previous=check(decode());
  const arrival={seq:2,t:7600,youSeq:1,loc:'motel',realm:'5',epoch:4,sceneAt:7500,youAt:7550,
    connection:'d'.repeat(32),scene:'e'.repeat(32),escaped:1,guideDone:['prison_escape']};
  assert.throws(()=>check(decode(arrival),{previous}),/session-changed/);
  assert.equal(check(decode(arrival),{previous,allowMotelHandoff:true}).state.locId,'motel');
  assert.throws(()=>check(decode({...arrival,loc:'roam'}),{previous,allowMotelHandoff:true}),/session-changed/);
  assert.throws(()=>check(decode({...arrival,sceneAt:3500,youAt:3600}),
    {previous,allowMotelHandoff:true}),/session-changed/);
});

test('device adapter reads only the attached PID tag and never returns proof or identity',async()=>{
  const commands=[];
  const device={pid:2,verify:async()=>{},run:async args=>{
    commands.push(args);
    if (args[0]==='logcat') return `--------- beginning of main\n${JSON.stringify(baseline)}`;
    return commands.length===1?'6.70 5.00':'7.30 5.00';
  }};
  const s=await openStoryDiagnostics(device,{expectedOpenid:openid}).readCurrentSession();
  assert.equal(s.deviceAccountAssociation,'verified');
  assert.equal(s.state.kol,0);
  assert.equal(s.reach.tattooist,'reachable');
  const log=commands.find(args=>args[0]==='logcat');
  assert.ok(log.includes('--pid=2'));
  assert.ok(log.includes('RnQaStoryV1:I'));
  assert.equal(JSON.stringify(s).includes(proof),false);
  assert.equal(JSON.stringify(s).includes(openid),false);
});

test('a fresh-enough ring-buffer entry still cannot prove activity after sampling starts',async()=>{
  let clocks=0, reads=0;
  const device={pid:2,verify:async()=>{},run:async args=>{
    if (args[0]!=='logcat') return ++clocks===1?'7.10 5.00':'7.70 5.00';
    return JSON.stringify(++reads===1?baseline:{...baseline,t:7500,seq:2});
  }};
  const s=await openStoryDiagnostics(device,{expectedOpenid:openid}).readCurrentSession();
  assert.equal(reads,2);
  assert.equal(s.sampledAtDeviceMs,7500);
  assert.equal(s.snapshotAtDeviceMs,3600);
});
