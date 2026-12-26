/*
 * Offline tests for walk-coach.mjs and the walk motion/touch adapters. Covers
 * Unity PID binding, live input observation and settled release, fail-closed
 * behavior on stale samples/journals, sample freshness and account proof, and
 * single-finger stick packet semantics. Uses synthetic samples and mocked device
 * processes; no real device. walk-coach.mjs itself is owned by another maintainer.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { createStick } from '../device/walk-touch.mjs';
import { decodeWalkMotion, assertWalkMotion, openWalkMotion, resolveUnityActivityPid } from '../device/walk-motion.mjs';
import { walkToStandPoint, HOLD_BUDGETS, RESOURCE_BUDGETS, deriveHoldBudgets, deriveResourceBudgets } from './walk-coach.mjs';
import { heldReadBudget } from '../device/qa-motion.mjs';
import { resolveAndroidRunPolicy, createTaskTracker, WALK_HOLD_ABSOLUTE_MAX_MS, WALK_CLEANUP_ABSOLUTE_MAX_MS } from '../framework/runtime-policy.mjs';

const scene = 'a'.repeat(32);
const route = { scene, map:'prison', points:[[0,3,0],[-2,3,0]], startRadius:0.7,
  arrivalRadius:0.3, floorTolerance:0.8, fullStickMps:4 };

test('Unity log binding follows the Activity PID and rejects ambiguous task records', () => {
  const shell = 'qa.hybrid/com.forgeax.packager.chromium.MainActivity';
  const unity = 'qa.hybrid/com.forgeax.packager.chromium.HybridUnityActivity';
  const top = `  ACTIVITY ${shell} abc pid=12 displayId=0\r\n  ACTIVITY ${unity} def pid=34 displayId=0\r\n`;
  assert.equal(resolveUnityActivityPid(top, unity), '34');
  assert.throws(() => resolveUnityActivityPid(top, 'other.hybrid/com.forgeax.packager.chromium.HybridUnityActivity'), /walk-unity-pid/);
  assert.throws(() => resolveUnityActivityPid(top + `  ACTIVITY ${unity} hij pid=56 displayId=0\n`, unity), /walk-unity-pid/);
});
// Synthetic prison-map sample; `right` is the observed input axis, speed in m/s.
function sample(seq, x, right = 0, speed = 0) {
  return { seq, t:1000+seq*75, scene, map:'prison', actor:1, x, y:3, z:0, speed,
    cameraYaw:0, input:{right,forward:0}, active:true, w:1200,h:540 };
}
// Mock walk motion/touch plus a route with a sample queue and stick/release
// spies, so tests can drive walkToStandPoint without a device; queue entries may
// be Errors to simulate stale reads.
function harness(samples) {
  const events = [];
  const motion = {
    budget: heldReadBudget(),
    async readUnitySample() {
      const n = samples.shift();
      if (n instanceof Error) throw n;
      if (!n) throw new Error('mock-samples-exhausted');
      return n;
    },
  };
  const touch = {
    assertDisplay() {},
    async setStick(vector) { events.push(vector); },
    async releaseStick() { events.push('release'); },
  };
  return { events, motion, touch, route };
}

test('walk advances with observed Android right input and waits for a settled release', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
    sample(4,-1.8,0.4,0.8),sample(5,-1.89),sample(6,-1.9)]);
  const observations=[];
  const r = await walkToStandPoint({...h,record:event=>observations.push(event)});
  assert.ok(h.events[0].right > 0, 'camera yaw 0 maps world -X to Android right');
  assert.ok(Math.hypot(h.events[0].right,h.events[0].forward)<=0.35+1e-9,
    'the first on-route probe is deliberately low amplitude');
  assert.equal(observations.find(event=>event.event==='motion-observed')?.inputAligned,true);
  assert.ok(observations.find(event=>event.event==='motion-observed')?.displacementM>0);
  assert.equal(h.events.at(-1), 'release');
  assert.equal(r.status, 'arrived-at-stand-point');
  assert.equal(r.end.seq, 6);
});

test('post-UP settlement accepts a fresh QA sample slower than the old 750 ms bound', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-0.4,0),sample(4,-0.4,0),
    sample(5,-1.1,0.5,2),sample(6,-1.8,0.4,0.8),sample(7,-1.8,0),sample(8,-1.8,0)]);
  const read = h.motion.readUnitySample.bind(h.motion);
  let reads=0;
  h.motion.readUnitySample=async options=>{
    reads++;
    if(reads===7)await new Promise(resolve=>setTimeout(resolve,900));
    return read(options);
  };
  const result=await walkToStandPoint(h);
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(result.end.seq,8);
});

test('hold budget derives from framework policy and reader-declared calls', () => {
  const policy=resolveAndroidRunPolicy({});
  const budgets=deriveHoldBudgets(heldReadBudget(policy),policy);
  assert.equal(budgets.source,policy.source);
  assert.equal(budgets.mode,'async');
  assert.equal(budgets.holdDeadlineMs,policy.qa.sample.heldMs+policy.walk.transportMarginMs);
  assert.equal(budgets.holdDeadlineMs,1800);
  assert.equal(budgets.syncBlockMs,0);
  assert.equal(budgets.abortGraceMs,policy.qa.forward.abortGraceMs);
  assert.equal(budgets.abortGraceMs,250);
  assert.equal(budgets.releaseDeadlineMs,policy.walk.releaseMs);
  assert.equal(budgets.worstCaseHoldMs,1800+250+750);
  assert.equal(budgets.worstCaseHoldMs,2800);
  assert.equal(budgets.worstCaseHoldMarginMs,200);
  assert.ok(budgets.worstCaseHoldMarginMs>=budgets.minWorstCaseMarginMs);
  assert.equal(budgets.segmentBudgetMs,1700);
  assert.equal(budgets.segmentMaxSteps,10);
  assert.equal(budgets.hardLimitMs,WALK_HOLD_ABSOLUTE_MAX_MS);
  assert.deepEqual(HOLD_BUDGETS,budgets);
  const resource=deriveResourceBudgets(heldReadBudget(policy),policy);
  assert.equal(resource.normalCleanupMs,2000+2500);
  assert.equal(resource.uncertainCleanupMs,2000+2500+2000);
  assert.equal(resource.hardLimitMs,8000);
  assert.equal(resource.uncertainMarginMs,1500);
  assert.deepEqual(RESOURCE_BUDGETS,resource);
});

test('resource budget rejects a hard limit that cannot cover uncertain cleanup', () => {
  const policy=resolveAndroidRunPolicy({RN_ANDROID_WALK_CLEANUP_HARD_LIMIT_MS:'5000'});
  assert.equal(WALK_CLEANUP_ABSOLUTE_MAX_MS,20000);
  assert.throws(()=>deriveResourceBudgets(heldReadBudget(policy),policy),/walk-cleanup-budget-invalid/);
});

test('hold deadline is continuous from first DOWN across later held operations', async () => {
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const started=performance.now();
  const h=harness([sample(1,0),sample(2,0)]);
  const baseSet=h.touch.setStick.bind(h.touch);
  h.touch.setStick=async vector=>{await sleep(110);return baseSet(vector);};
  let releases=0;
  const baseRelease=h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick=async()=>{releases++;return baseRelease();};
  await assert.rejects(walkToStandPoint({...h,route:{...route,holdDeadlineMs:220},record:async event=>{
    if(event.event==='stick')await sleep(110);
  }}),/walk-hold-timeout/);
  const elapsed=performance.now()-started;
  assert.ok(elapsed<600,'shared deadline must not reset for each held operation');
  assert.equal(releases,1);
});

test('outer cancellation merges into the hold signal and releases once', async () => {
  const h=harness([sample(1,0),sample(2,0)]);
  const controller=new AbortController();
  let captured,mark;
  const gate=new Promise(resolve=>{mark=resolve;});
  let reads=0;
  h.motion.readUnitySample=async({signal}={})=>{
    if(++reads===1)return sample(1,0);
    if(signal&&!captured){captured=signal;mark();}
    return new Promise(()=>{});
  };
  let releases=0;
  const baseRelease=h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick=async()=>{releases++;return baseRelease();};
  const pending=walkToStandPoint({...h,route:{...route,holdDeadlineMs:1000},signal:controller.signal,record:async()=>{}});
  await gate;
  controller.abort();
  await assert.rejects(pending,/walk-cancelled/);
  assert.equal(captured.aborted,true);
  assert.equal(releases,1);
});

test('resource cleanup waits for in-flight task before arrival is reported', async () => {
  const h=harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
    sample(4,-1.8,0.4,0.8),sample(5,-1.8),sample(6,-1.8)]);
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  tracker.track('cleanup',async()=>{await new Promise(resolve=>setTimeout(resolve,20));});
  const events=[];
  const result=await walkToStandPoint({...h,record:async event=>events.push(event)});
  assert.equal(result.status,'arrived-at-stand-point');
  const cleanup=events.find(event=>event.event==='resource-cleanup');
  assert.equal(cleanup.verified,true);
  assert.deepEqual(cleanup.records.map(row=>row.status),['done']);
});

test('long route segments with fresh neutral confirmation before continuing', async () => {
  const h=harness([sample(1,0),
    sample(2,-0.6,0.5,2),sample(3,-0.6,0),sample(4,-0.6,0),
    sample(5,-1.4,0.5,2),sample(6,-1.4,0),sample(7,-1.4,0),
    sample(8,-2,0.4,0.8),sample(9,-2,0),sample(10,-2,0),sample(11,-2,0),sample(12,-2,0)]);
  const events=[];
  const result=await walkToStandPoint({...h,
    route:{...route,points:[[0,3,0],[-2,3,0]],segmentMaxSteps:1},
    record:async event=>events.push(event)});
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(events.filter(event=>event.event==='segment-continued').length,3);
  assert.equal(events.filter(event=>event.event==='segment-neutral').length,6);
  assert.equal(h.events.filter(x=>x==='release').length,4);
});

test('slow read crossing segment threshold releases before the next DOWN', async () => {
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const h=harness([sample(1,0),sample(2,-0.6,0.5,2),sample(3,-0.6,0),sample(4,-0.6,0),
    sample(5,-1.2,0.5,2),sample(6,-1.2,0),sample(7,-1.2,0),
    sample(8,-1.8,0.5,2),sample(9,-1.8,0),sample(10,-1.8,0),
    sample(11,-2,0.4,0.8),sample(12,-2,0),sample(13,-2,0),sample(14,-2,0),sample(15,-2,0)]);
  const moves=[];
  const baseSet=h.touch.setStick.bind(h.touch);
  h.touch.setStick=async vector=>{moves.push(vector);return baseSet(vector);};
  let reads=0,movesAtSegment=null;
  const read=h.motion.readUnitySample.bind(h.motion);
  h.motion.readUnitySample=async options=>{
    reads++;
    if(reads===2)await sleep(220);
    return read(options);
  };
  const events=[];
  const result=await walkToStandPoint({...h,
    route:{...route,segmentBudgetMs:300,touchBudgetMs:20,journalBudgetMs:20,readBudgetMs:100},
    record:async event=>{
      events.push(event);
      if(event.event==='segment-continued'&&movesAtSegment===null)movesAtSegment=moves.length;
    }});
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(movesAtSegment,1);
  assert.equal(events.filter(event=>event.event==='segment-continued').length,1);
});

test('slow read crossing journal budget uses controlled clock', async () => {
  let clock=0;
  const h=harness([sample(1,0),sample(2,-0.6,0.5,2),sample(3,-0.6,0),sample(4,-0.6,0),
    sample(5,-1.2,0.5,2),sample(6,-1.8,0.5,2),sample(7,-2,0.4,0.8),
    sample(8,-2,0),sample(9,-2,0),sample(10,-2,0),sample(11,-2,0)]);
  const moves=[];
  const baseSet=h.touch.setStick.bind(h.touch);
  h.touch.setStick=async vector=>{moves.push(vector);return baseSet(vector);};
  let reads=0,movesAtSegment=null;
  const read=h.motion.readUnitySample.bind(h.motion);
  h.motion.readUnitySample=async options=>{
    reads++;
    if(reads===2)clock+=1700;
    return read(options);
  };
  const events=[];
  const result=await walkToStandPoint({...h, now:()=>clock,
    route:{...route,segmentBudgetMs:1700,touchBudgetMs:100,journalBudgetMs:100,readBudgetMs:1200},
    record:async event=>{
      events.push(event);
      if(event.event==='segment-continued'&&movesAtSegment===null)movesAtSegment=moves.length;
    }});
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(movesAtSegment,1);
  assert.equal(events.findIndex(event=>event.event==='motion-observed') < events.findIndex(event=>event.event==='segment-continued'),true);
  assert.equal(events.find(event=>event.event==='motion-observed')?.sample.seq,2);
});

test('inter-segment neutral pause does not count as stuck time', async () => {
  const late=value=>({...value,t:value.t+5000});
  const h=harness([sample(1,0),sample(2,-0.6,0.5,2),late(sample(3,-0.6,0)),late(sample(4,-0.6,0)),
    late(sample(5,-1.2,0.5,2)),late(sample(6,-1.2,0)),late(sample(7,-1.2,0)),
    late(sample(8,-1.8,0.5,2)),late(sample(9,-1.8,0)),late(sample(10,-1.8,0)),
    late(sample(11,-2,0.4,0.8)),late(sample(12,-2,0)),late(sample(13,-2,0)),
    late(sample(14,-2,0)),late(sample(15,-2,0))]);
  const result=await walkToStandPoint({...h,
    route:{...route,segmentMaxSteps:1,stuckMs:1000},record:async()=>{}});
  assert.equal(result.status,'arrived-at-stand-point');
});

test('segment neutral failure stops before another DOWN', async () => {
  const h=harness([sample(1,0),sample(2,-0.6,0.5,2),sample(3,-0.6,0.5,2)]);
  const moves=[];
  const baseSet=h.touch.setStick.bind(h.touch);
  h.touch.setStick=async vector=>{moves.push(vector);return baseSet(vector);};
  await assert.rejects(walkToStandPoint({...h,route:{...route,segmentMaxSteps:1},record:async()=>{}}),
    /walk-segment-neutral-unverified/);
  assert.equal(moves.length,1);
  assert.equal(h.events.at(-1),'release');
});

test('UP failure preserves original error and cleanup result', async () => {
  const h=harness([sample(1,0),new Error('motion-stale')]);
  h.touch.releaseStick=async()=>{h.events.push('release');throw new Error('up-failed');};
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  const bad=tracker.track('cleanup',async()=>{throw new Error('cleanup-failed');});
  bad.catch(()=>{});
  let caught;
  try { await walkToStandPoint({...h,record:async()=>{}}); } catch (error) { caught=error; }
  assert.equal(caught.errors[0].message,'motion-stale');
  assert.equal(caught.errors.some(error=>/walk-release-unverified/.test(error.message)),true);
  assert.equal(caught.errors.some(error=>/walk-resource-cleanup-unverified/.test(error.message)),true);
  assert.equal(caught.cleanup.verified,false);
  assert.equal(caught.results.up.verified,false);
  assert.equal(caught.results.evidence.verified,true);
});

test('hold-closed evidence failure still runs cleanup and keeps independent results', async () => {
  const h=harness([sample(1,0),new Error('motion-stale')]);
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  const bad=tracker.track('cleanup',async()=>{throw new Error('cleanup-failed');});
  bad.catch(()=>{});
  let caught;
  try {
    await walkToStandPoint({...h,record:event=>event.event==='hold-closed'
      ?Promise.reject(new Error('hold-evidence-rejected')):Promise.resolve()});
  } catch(error){caught=error;}
  assert.equal(caught.errors[0].message,'motion-stale');
  assert.equal(caught.errors.some(error=>/walk-release-evidence-unavailable/.test(error.message)),true);
  assert.equal(caught.errors.some(error=>/walk-resource-cleanup-unverified/.test(error.message)),true);
  assert.equal(caught.results.up.verified,true);
  assert.equal(caught.results.evidence.verified,false);
  assert.equal(caught.results.cleanup.verified,false);
});

test('journal rejection runs cleanup and preserves original error', async () => {
  const h=harness([sample(1,0),sample(2,0)]);
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  const bad=tracker.track('cleanup',async()=>{throw new Error('cleanup-failed');});
  bad.catch(()=>{});
  let caught;
  try {
    await walkToStandPoint({...h,record:event=>event.event==='stick'?Promise.reject(new Error('journal-rejected')):Promise.resolve()});
  } catch(error){caught=error;}
  assert.equal(caught.errors[0].message,'journal-rejected');
  assert.equal(caught.errors.some(error=>/walk-resource-cleanup-unverified/.test(error.message)),true);
  assert.equal(caught.cleanup.verified,false);
});

test('journal hang preserves original error and cleanup result', async () => {
  const h=harness([sample(1,0),sample(2,0)]);
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  const bad=tracker.track('cleanup',async()=>{throw new Error('cleanup-failed');});
  bad.catch(()=>{});
  let caught;
  try {
    await walkToStandPoint({...h,route:{...route,holdDeadlineMs:150},
      record:event=>event.event==='stick'?new Promise(()=>{}):Promise.resolve()});
  } catch (error) { caught=error; }
  assert.equal(caught.errors[0].message,'walk-hold-timeout');
  assert.equal(caught.errors.some(error=>/walk-resource-cleanup-unverified/.test(error.message)),true);
  assert.equal(caught.cleanup.verified,false);
});

test('resource cleanup failure blocks arrival reporting', async () => {
  const h=harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
    sample(4,-1.8,0.4,0.8),sample(5,-1.8),sample(6,-1.8)]);
  const tracker=createTaskTracker();
  h.motion.pendingTasks=tracker;
  const bad=tracker.track('cleanup',async()=>{throw new Error('cleanup-failed');});
  bad.catch(()=>{});
  const events=[];
  await assert.rejects(walkToStandPoint({...h,record:async event=>events.push(event)}),/walk-resource-cleanup-unverified/);
  assert.equal(events.find(event=>event.event==='resource-cleanup')?.verified,false);
});

test('walk fails closed when the reader does not declare a hold budget', async () => {
  const h=harness([sample(1,0)]);
  delete h.motion.budget;
  await assert.rejects(walkToStandPoint(h),/walk-motion-budget-invalid/);
  assert.deepEqual(h.events,[]);
});

test('sync fallback with the policy default timeout is rejected before touch', async () => {
  const h=harness([sample(1,0)]);
  const policy=resolveAndroidRunPolicy({});
  h.motion.budget={...heldReadBudget(policy),mode:'sync'};
  await assert.rejects(walkToStandPoint(h),/walk-hold-budget-invalid/);
  assert.deepEqual(h.events,[]);
});

test('a hold deadline above the hard cap is rejected before any touch', async () => {
  const h = harness([sample(1,0)]);
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:HOLD_BUDGETS.hardLimitMs+1}}), /walk-hold-budget-invalid/);
  assert.deepEqual(h.events, []);
});

test('a 1400 ms QA read stays inside the default hold budget', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-0.4,0),sample(4,-0.4,0),
    sample(5,-1.1,0.5,2),sample(6,-1.8,0.4,0.8),sample(7,-1.8,0),sample(8,-1.8,0)]);
  const read = h.motion.readUnitySample.bind(h.motion);
  let reads=0;
  h.motion.readUnitySample=async options=>{
    reads++;
    if(reads===2)await new Promise(resolve=>setTimeout(resolve,1400));
    return read(options);
  };
  const result=await walkToStandPoint(h);
  assert.equal(result.status,'arrived-at-stand-point');
  assert.equal(result.end.seq,8);
});

test('slow touch writes and stick journals inside the margin still arrive', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-0.4,0),sample(4,-0.4,0),
    sample(5,-1.1,0.5,2),sample(6,-1.1,0),sample(7,-1.1,0),sample(8,-1.8,0.4,0.8),
    sample(9,-1.8,0),sample(10,-1.8,0)]);
  const setStick = h.touch.setStick.bind(h.touch);
  h.touch.setStick = async vector => {
    await new Promise(resolve=>setTimeout(resolve,250));
    return setStick(vector);
  };
  const observations=[];
  const result=await walkToStandPoint({...h, route:{...route,segmentBudgetMs:1800}, record:async event => {
    if(event.event==='stick')await new Promise(resolve=>setTimeout(resolve,250));
    observations.push(event);
  }});
  assert.equal(result.status,'arrived-at-stand-point');
  assert.ok(observations.some(event=>event.event==='stick'));
});

test('unobserved touch input is released before route following continues', async () => {
  const h = harness(Array.from({length:13},(_,i)=>sample(i+1,0)));
  const observations=[];
  await assert.rejects(walkToStandPoint({...h,record:event=>observations.push(event)}),/walk-segment-echo-unverified/);
  assert.ok(observations.some(event=>event.event==='motion-observed'&&event.inputAligned===false));
  assert.equal(h.events.at(-1),'release');
});

test('state loss while the finger is down releases it and fails closed', async () => {
  const h = harness([sample(1,0), new Error('motion-stale')]);
  await assert.rejects(walkToStandPoint(h), /motion-stale/);
  assert.equal(h.events.at(-1), 'release');
});

test('a stalled live sample forces release and cannot report arrival', async () => {
  const h = harness([sample(1,0)]);
  let reads = 0;
  h.motion.readUnitySample = async () => {
    if (reads++ === 0) return sample(1,0);
    return new Promise(() => {});
  };
  const events = [];
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:150}, record:async event => events.push(event)}), /walk-hold-timeout/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
  assert.equal(events.at(-1).event, 'release-unverified-on-failure');
});

test('an unavailable evidence journal prevents the first touch', async () => {
  const h = harness([sample(1,0)]);
  await assert.rejects(walkToStandPoint({...h, record:async event => {
    if (event.event === 'stick-requested') throw new Error('journal-unavailable');
  }}), /journal-unavailable/);
  assert.deepEqual(h.events, []);
});

test('a stalled DOWN is released and cannot send MOVE after it resumes', async () => {
  const h = harness([sample(1,0),sample(2,0)]);
  const packets = [];
  let finishDown;
  h.touch = createStick({write:p => {
    packets.push(p[1]);
    return p[1] === 0 ? new Promise(resolve => { finishDown = resolve; }) : Promise.resolve();
  }, calibration:{x:130,y:430,w:1200,h:540,radius:50}});
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:150}}), /walk-hold-timeout/);
  assert.deepEqual(packets, [0,1]);
  finishDown();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(packets, [0,1]);
});

test('a stuck evidence write while holding also releases the pointer', async () => {
  const h = harness([sample(1,0),sample(2,0)]);
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:150}, record:event => event.event === 'stick'
    ? new Promise(() => {}) : Promise.resolve()}), /walk-hold-timeout/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
});

test('watchdog timeout sends one UP and never resumes MOVE after a late read', async () => {
  const h = harness([sample(1,0), sample(2,0)]);
  const moveCalls=[];
  const baseSet = h.touch.setStick.bind(h.touch);
  h.touch.setStick = async vector => { moveCalls.push(vector); return baseSet(vector); };
  let releases=0;
  const baseRelease = h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick = async () => { releases++; return baseRelease(); };
  let finishRead;
  const read = h.motion.readUnitySample.bind(h.motion);
  let reads=0;
  h.motion.readUnitySample = async options => {
    reads++;
    if(reads===1)return read(options);
    if(reads>=3)return sample(2,0);
    return new Promise(resolve => { finishRead = resolve; });
  };
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:120}, record:async()=>{}}), /walk-hold-timeout/);
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
  finishRead(sample(2,0));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
});

test('synchronous reader blocking delays the Promise watchdog and reports real hold time', async () => {
  const syncBlockMs = 180;
  const started = performance.now();
  const h = harness([sample(1,0), sample(2,0)]);
  const moveCalls=[];
  const baseSet = h.touch.setStick.bind(h.touch);
  h.touch.setStick = async vector => { moveCalls.push(vector); return baseSet(vector); };
  let releases=0;
  const baseRelease = h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick = async () => { releases++; return baseRelease(); };
  const read = h.motion.readUnitySample.bind(h.motion);
  let reads=0;
  h.motion.readUnitySample = async options => {
    reads++;
    if(reads===1)return read(options);
    if(reads>=3)return sample(2,0);
    const until=performance.now()+syncBlockMs;
    while(performance.now()<until){} // Deliberately synchronous: no timer can fire here.
    return new Promise(()=>{});
  };
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs:80}, record:async()=>{}}), /walk-hold-timeout/);
  const elapsed=performance.now()-started;
  assert.ok(elapsed>=syncBlockMs, `watchdog fired after ${Math.round(elapsed)}ms; sync block cannot be interrupted`);
  assert.ok(elapsed<syncBlockMs+1000, 'blocked watchdog still fails closed promptly after the sync call returns');
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
});

test('watchdog aborts the held signal and late work never resumes MOVE', async () => {
  const h=harness([sample(1,0),sample(2,0)]);
  const moveCalls=[];
  const baseSet=h.touch.setStick.bind(h.touch);
  h.touch.setStick=async vector=>{moveCalls.push(vector);return baseSet(vector);};
  let releases=0;
  const baseRelease=h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick=async()=>{releases++;return baseRelease();};
  const read=h.motion.readUnitySample.bind(h.motion);
  let reads=0,capturedSignal;
  h.motion.readUnitySample=async({signal}={})=>{
    reads++;
    if(reads===1)return read({signal});
    if(signal&&!capturedSignal)capturedSignal=signal;
    return new Promise(resolve=>setTimeout(()=>resolve(sample(2,0)),200));
  };
  await assert.rejects(walkToStandPoint({...h,route:{...route,holdDeadlineMs:80},record:async()=>{}}),/walk-hold-timeout/);
  assert.equal(capturedSignal.aborted,true);
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
  await new Promise(resolve=>setTimeout(resolve,220));
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
});

test('two sync ADB blocks near watchdog expiry fail closed with a single UP', async () => {
  const holdDeadlineMs = 120;
  const syncBlockMs = 40;
  const h = harness([sample(1,0), sample(2,0)]);
  const moveCalls=[];
  const baseSet = h.touch.setStick.bind(h.touch);
  h.touch.setStick = async vector => { moveCalls.push(vector); return baseSet(vector); };
  let releases=0;
  const baseRelease = h.touch.releaseStick.bind(h.touch);
  h.touch.releaseStick = async () => { releases++; return baseRelease(); };
  const read = h.motion.readUnitySample.bind(h.motion);
  let reads=0, holdStart=0;
  const blocks=[];
  const block = label => {
    const start=performance.now(), until=start+syncBlockMs;
    while(performance.now()<until){} // Deliberately synchronous.
    blocks.push({label,start,end:performance.now()});
  };
  h.motion.readUnitySample = async options => {
    reads++;
    if(reads===1)return read(options);
    if(reads>=3)return sample(2,0);
    holdStart=performance.now();
    const waitUntil=holdStart+holdDeadlineMs-2*syncBlockMs;
    while(performance.now()<waitUntil)await new Promise(resolve=>setTimeout(resolve,2));
    block('forward-create');
    block('forward-remove');
    return new Promise(()=>{});
  };
  await assert.rejects(walkToStandPoint({...h, route:{...route,holdDeadlineMs}, record:async()=>{}}), /walk-hold-timeout/);
  assert.deepEqual(blocks.map(b=>b.label),['forward-create','forward-remove']);
  assert.ok(blocks[0].start>=holdStart+holdDeadlineMs-2*syncBlockMs-5,'create block overlaps watchdog tail');
  assert.ok(blocks[1].end>=holdStart+holdDeadlineMs-5,'remove block extends past watchdog tail');
  assert.equal(moveCalls.length,1);
  assert.equal(releases,1);
});

test('one neutral failure sample is only an observation, never release verification', async () => {
  const h = harness([sample(1,0),new Error('motion-stale'),sample(2,0)]);
  const events = [];
  await assert.rejects(walkToStandPoint({...h, record:async event => events.push(event)}), /motion-stale/);
  assert.deepEqual(events.at(-1), {event:'release-unverified-on-failure',neutralSampleObserved:true});
  assert.equal(h.events.filter(x => x === 'release').length, 1);
});

test('a stalled post-UP sample fails instead of hanging or claiming arrival', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),sample(4,-1.8,0.4,0.8)]);
  const next = h.motion.readUnitySample;
  h.motion.readUnitySample = async options => options?.timeoutMs === 300
    ? sample(5,-1.8) : next().catch(() => new Promise(() => {}));
  const events = [];
  await assert.rejects(walkToStandPoint({...h, record:async event => events.push(event)}), /walk-settle-timeout/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
  assert.deepEqual(events.at(-1), {event:'release-unverified-on-failure',neutralSampleObserved:true});
});

test('a stalled post-UP journal fails without claiming a settled release', async () => {
  const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
    sample(4,-1.8,0.4,0.8),sample(5,-1.8)]);
  const events = [];
  await assert.rejects(walkToStandPoint({...h, record:event => event.event === 'release'
    ? new Promise(() => {}) : Promise.resolve(events.push(event))}), /walk-settle-timeout/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
  assert.deepEqual(events.at(-1), {event:'release-unverified-on-failure',neutralSampleObserved:true});
});

test('release settling rejects repeated or other-actor samples', async () => {
  for (const end of [sample(4,-1.8), {...sample(5,-1.8),actor:2}, {...sample(5,-1.8),seq:undefined}]) {
    const h = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
      sample(4,-1.8,0.4,0.8),end]);
    const events = [];
    await assert.rejects(walkToStandPoint({...h, record:async event => events.push(event)}), /walk-release-unverified/);
    assert.equal(h.events.filter(x => x === 'release').length, 1);
    assert.equal(events.at(-1).event, 'release-unverified-on-failure');
  }
});

test('a stalled UP is attempted once and remains unverified', async () => {
  const h = harness([sample(1,0),new Error('motion-stale')]);
  h.touch.releaseStick = async () => { h.events.push('release'); return new Promise(() => {}); };
  const events = [];
  await assert.rejects(walkToStandPoint({...h, record:async event => events.push(event)}), /walk-release-unverified/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
  assert.deepEqual(events.at(-1), {event:'release-unverified-on-failure',neutralSampleObserved:false});
});

test('a stalled failure journal is reported after the release attempt', async () => {
  const h = harness([sample(1,0),new Error('motion-stale'),sample(2,0)]);
  await assert.rejects(walkToStandPoint({...h, record:event => event.event === 'release-unverified-on-failure'
    ? new Promise(() => {}) : Promise.resolve()}), /walk-release-evidence-unavailable/);
  assert.equal(h.events.filter(x => x === 'release').length, 1);
});

test('walk orientation hook aligns before the first stick and fails closed on misaligned hook failure', async () => {
  const h = harness([sample(1,0)]);
  h.route = {...route, points:[[0,3,0],[0,3,-2]]};
  const calls = [];
  await assert.rejects(walkToStandPoint({...h, route:h.route, orient: async context => {
    calls.push({target:context.target, headingErrorRad:context.headingErrorRad,
      hasTouch:context.touch === h.touch, sampleSeq:context.sample.seq});
    return {ok:false, reason:'oracle-invalid: face-step-limit', flow:{steps:0}};
  }}), /oracle-invalid: face-step-limit/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sampleSeq, 1);
  assert.ok(calls[0].hasTouch);
  assert.ok(Math.abs(calls[0].target.x) < 1e-9 && Math.abs(calls[0].target.z - (-1.2)) < 0.05);
  assert.ok(Math.abs(Math.abs(calls[0].headingErrorRad) - Math.PI) < 0.1);
  assert.deepEqual(h.events, []);
});

test('walk orientation hook re-reads the sample after alignment and then continues walking', async () => {
  const camSample = (seq, z, {cameraYaw = 180, forward = 0, speed = 0} = {}) => ({
    seq, t:1000+seq*75, scene, map:'prison', actor:1, x:0, y:3, z, speed, cameraYaw,
    input:{right:0,forward}, active:true, w:1200,h:540,
  });
  const h = harness([camSample(1,0,{cameraYaw:0}), camSample(2,0),
    camSample(3,-0.4,{forward:0.5,speed:2}), camSample(4,-1.2,{forward:0.5,speed:2}),
    camSample(5,-1.75,{forward:0.2,speed:0.8}), camSample(6,-1.75), camSample(7,-1.75)]);
  const events = [];
  let calls = 0;
  const result = await walkToStandPoint({...h, route:{...route, points:[[0,3,0],[0,3,-2]]},
    record:event => events.push(event),
    orient: async ({sample: current}) => {
      calls += 1;
      assert.equal(current.cameraYaw, 0);
      return {ok:true, flow:{steps:1,totalDragPx:40,gainRadPerPx:-0.0025,
        finalCameraYawRad:Math.PI,finalActorYawRad:Math.PI}};
    }});
  assert.equal(calls, 1);
  assert.equal(result.status, 'arrived-at-stand-point');
  assert.ok(events.some(event => event.event === 'orient-completed' && event.steps === 1));
  assert.ok(h.events.length > 0);
});

test('no movement starts when already at the target or on another floor', async () => {
  const atEnd = harness([sample(1,-2)]);
  await assert.rejects(walkToStandPoint(atEnd), /walk-already-at-target/);
  assert.deepEqual(atEnd.events, []);
  const wrong = harness([{...sample(1,0),y:5}]);
  await assert.rejects(walkToStandPoint(wrong), /walk-start-mismatch/);
  assert.deepEqual(wrong.events, []);
});

test('discontinuous position changes cannot count as successful joystick movement', async () => {
  const h = harness([sample(1,0),sample(2,-2,1)]);
  await assert.rejects(walkToStandPoint(h), /walk-pose-discontinuity/);
  assert.equal(h.events.at(-1), 'release');
});

test('device samples enforce freshness, generation and monotonicity', () => {
  const raw = { v:1, seq:2, t:900, scene, map:'prison', actor:1, x:0,y:3,z:0, vx:3,vz:4,
    yaw:0,right:0,forward:0, w:1200,h:540, active:true, proof:'b'.repeat(64), unused:'untrusted' };
  const current = decodeWalkMotion(JSON.stringify(raw));
  assert.equal(current.speed, 5);
  assert.equal(current.unused, undefined);
  const clock = {deviceMsUpper:1000,maxAgeMs:240};
  assert.equal(assertWalkMotion(current, null, clock).ageMsUpper, 100);
  assert.throws(() => assertWalkMotion(current,current,clock), /motion-repeated/);
  assert.throws(() => assertWalkMotion({...current,actor:2}, current,clock), /motion-binding-changed/);
  assert.throws(() => assertWalkMotion(current,null,{...clock,deviceMsUpper:1500}), /motion-stale/);
  assert.throws(() => decodeWalkMotion(JSON.stringify({...raw,yaw:null})), /motion-malformed/);
});

test('ADB reader binds the run to the configured test account before yielding control samples', async () => {
  const base = performance.now();
  let log;
  const device = {
    pid:'1',
    start(args) {
      const child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stdin = new PassThrough();
      child.kill = () => { child.stdout.end(); child.emit('exit'); };
      if (args[0] === 'shell') child.stdin.on('data', () => {
        const up = (10_000+performance.now()-base) / 1000;
        child.stdout.write(up.toFixed(2) + ' 10.00\n');
      });
      else log = child.stdout;
      return child;
    },
  };
  const motion = await openWalkMotion(device, {expectedOpenid:'mock-id'});
  try {
    const proof = createHash('sha256').update(scene+'\nmock-id').digest('hex');
    const packet = {v:1,scene,proof,map:'prison',actor:1,w:1200,h:540,seq:1,t:10_000,
      x:0,y:0,z:0,vx:0,vz:0,yaw:0,right:0,forward:0,active:true};
    log.write(JSON.stringify(packet)+'\n');
    const first = await motion.readUnitySample();
    assert.equal(first.scene,scene);
    assert.equal(first.proof,undefined);
    log.write(JSON.stringify({...packet,seq:2,proof:'b'.repeat(64)})+'\n');
    await assert.rejects(motion.readUnitySample(), /motion-account-mismatch/);
  } finally {
    motion.close();
  }
});

test('initial touch DOWN settles before MOVE and repeats first MOVE', async () => {
  const packets=[],times=[];
  const stick=createStick({write:async p=>{packets.push(p[1]);times.push(performance.now());},
    calibration:{x:130,y:430,w:1200,h:540,radius:50},downSettleMs:20,moveRepeatDelayMs:20});
  await stick.setStick({right:0,forward:1},sample(1,0));
  assert.deepEqual(packets,[0,2,2]);
  assert.ok(times[1]-times[0]>=15);
  assert.ok(times[2]-times[1]>=15);
  await stick.releaseStick();
  assert.deepEqual(packets,[0,2,2,1]);
});

test('stick updates use a single finger until release and check display dimensions', async () => {
  const packets = [];
  const stick = createStick({write:async p => { packets.push(p); },
    calibration:{x:130,y:430,w:1200,h:540,radius:50}});
  const s = sample(1,0);
  await stick.setStick({right:0,forward:1},s);
  await stick.setStick({right:1,forward:0},s);
  await stick.releaseStick();
  await stick.releaseStick();
  assert.deepEqual(packets.map(p => [p[0],p[1],p.readBigUInt64BE(2),p.readUInt32BE(10),p.readUInt32BE(14)]),
    [[2,0,0n,130,430],[2,2,0n,130,380],[2,2,0n,180,430],[2,1,0n,180,430]]);
  await assert.rejects(stick.setStick({right:0,forward:1},{...s,h:600}), /walk-display-changed/);
  assert.equal(packets.length, 4);
});

test('release cancels an in-flight DOWN before it can send a late MOVE', async () => {
  const packets = [];
  let finishDown;
  const stick = createStick({write: p => {
    packets.push(p[1]);
    return p[1] === 0 ? new Promise(resolve => { finishDown = resolve; }) : Promise.resolve();
  }, calibration:{x:130,y:430,w:1200,h:540,radius:50}});
  const pending = stick.setStick({right:1,forward:0},sample(1,0));
  await stick.releaseStick();
  finishDown();
  await assert.rejects(pending, /walk-stick-cancelled/);
  assert.deepEqual(packets, [0,1]);
});

test('a failed UP remains unverified and prevents further movement', async () => {
  const stick = createStick({write:async p => {
    if (p[1] === 1) throw new Error('mock-up-failed');
  }, calibration:{x:130,y:430,w:1200,h:540,radius:50}});
  await stick.setStick({right:1,forward:0},sample(1,0));
  await assert.rejects(stick.releaseStick(), /mock-up-failed/);
  await assert.rejects(stick.releaseStick(), /walk-touch-release-unverified/);
  await assert.rejects(stick.setStick({right:1,forward:0},sample(1,0)), /walk-stick-busy/);
});

test('elevation route skips intermediate floor matching but still requires final arrival height', async () => {
  const sloped={...route, points:[[0,8,0],[-1,4,0],[-2,1,0]], floorTolerance:0.35};
  const slopedSample=(seq,x,y,right=0,speed=0)=>({...sample(seq,x,right,speed),y});
  const ok=harness([slopedSample(1,0,8),slopedSample(2,-0.4,7.6,0.5,2),slopedSample(3,-1.1,4.2,0.5,2),
    slopedSample(4,-1.8,1.2,0.4,0.8),slopedSample(5,-1.89,1.1),slopedSample(6,-1.9,1.1)]);
  ok.route={...sloped, ignoreIntermediateHeight:true};
  const arrived=await walkToStandPoint(ok);
  assert.equal(arrived.status,'arrived-at-stand-point');
  const strict=harness([slopedSample(1,0,8),slopedSample(2,-0.4,7.6,0.5,2)]);
  strict.route=sloped;
  await assert.rejects(walkToStandPoint(strict),/walk-floor-mismatch/);
});


test('continuousSteps is validated and changes the segment-end gate only when >1', async () => {
  // Route validation: continuousSteps must be an integer within [1, segmentMaxSteps].
  await assert.rejects(walkToStandPoint({...harness([sample(1,0)]),
    route:{...route, continuousSteps:0}}), /walk-invalid-route/);
  await assert.rejects(walkToStandPoint({...harness([sample(1,0)]),
    route:{...route, continuousSteps:99}}), /walk-invalid-route/);
  // Default route has continuousSteps=1 and still passes the existing flow.
  const def = harness([sample(1,0),sample(2,-0.4,0.5,2),sample(3,-1.1,0.5,2),
    sample(4,-1.8,0.4,0.8),sample(5,-1.89),sample(6,-1.9)]);
  const r = await walkToStandPoint(def);
  assert.equal(r.status, 'arrived-at-stand-point');
});
