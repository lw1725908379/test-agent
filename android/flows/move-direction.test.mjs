/*
 * Offline tests for move-direction.mjs: PC-frame direction metrics, redacted
 * capture checks, fail-closed motion/oracle gates, and watchdog release under
 * stalled reads and journals. Uses synthetic samples and temp PNG files; no
 * real device or game state.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {decodeWalkMotion} from '../device/walk-motion.mjs';
import {directionMetrics,performDirectionMotion} from './move-direction.mjs';
import {closeDirectionTouch} from './move-direction-runtime.mjs';

const action={actorYaw:0,grounded:true,crouched:false,swimming:false,inVehicle:false};
const scene='a'.repeat(32);
// Synthetic live sample in the 'roam' map with aligned yaw; seq drives time.
const sample=(seq,x,z=0,right=0,forward=0,speed=0)=>({scene,map:'roam',actor:1,seq,t:1000+seq*100,
  x,y:3,z,speed,cameraYaw:0,input:{right,forward},action,w:1200,h:540,active:true});

test('PC projection uses actor yaw, measures all axes, and wraps camera angles',()=>{
  const before={...sample(1,0),cameraYaw:179};
  const after={...sample(2,-2),cameraYaw:-179};
  assert.deepEqual(directionMetrics(before,after),{dx:-2,dz:0,dist:2,forward:0,right:2,
    forwardRatio:0,rightRatio:1,leftRatio:-1,backRatio:0,camDelta:0.035,camStable:true});
  assert.equal(directionMetrics({...before,action:{...action,actorYaw:90}},sample(2,0,2)).rightRatio,1);
  assert.equal(directionMetrics(before,{...sample(2,0,2),cameraYaw:179}).forwardRatio,1);
  assert.equal(directionMetrics(before,{...sample(2,0,-2),cameraYaw:179}).backRatio,1);
  assert.throws(()=>directionMetrics({...before,action:null},after),/oracle-invalid/);
});

test('motion diagnostics retain all action fields or fail closed on partial action data',()=>{
  const raw={v:1,scene,proof:'b'.repeat(64),map:'roam',actor:1,w:1200,h:540,seq:1,t:1000,
    x:0,y:3,z:0,vx:0,vz:0,yaw:0,right:0,forward:0,active:true};
  assert.equal(decodeWalkMotion(JSON.stringify(raw)).action,null);
  assert.deepEqual(decodeWalkMotion(JSON.stringify({...raw,...action})).action,action);
  assert.throws(()=>decodeWalkMotion(JSON.stringify({...raw,actorYaw:0})),/motion-action-malformed/);
});

// Mock harness for one right-direction run: queues samples on the motion reader,
// spies on stick/release and evidence writes, and returns a synthetic (non-file)
// redacted capture by default. `frames` and `spotChange` inject failure cases.
function rig({spotChange={},frames}={}) {
  let ticks=0;
  const events=[],captures=[],moves=[];
  const queue=frames??[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),
    ...[6,7,8,9,10,11,12].map((seq,i)=>sample(seq,-(i+1)*0.25,0,1,0,2)),
    sample(13,-1.8,0,0,0,0),sample(14,-1.8,0,0,0,0)];
  const spot={source:'current-scene-grid',scene,map:'roam',actor:1,t:1100,
    x:0,y:3,z:0,clearance:6,ground:true,roofed:false,nearInter:false,overlayClear:true,...spotChange};
  return {events,captures,moves,args:{direction:'right',now:()=>ticks+=100,
    verifyForeground:async()=>{},
    readSpot:async()=>spot,capture:async phase=>{captures.push(phase);return {phase,path:`${phase}.png`,bytes:1200,redaction:'verified'};},record:async event=>events.push(event),
    motion:{readUnitySample:async()=>{const x=queue.shift();if(x instanceof Error)throw x;if(!x)throw Error('mock-empty');return x;}},
    touch:{assertDisplay(){},setStick:async v=>moves.push(v),releaseStick:async()=>moves.push('release')},
  }};
}

// Swap in real temp PNGs (>1000 bytes, valid PNG magic) so requireRedacted's
// on-disk checks pass, and register cleanup with the test; the rig's in-memory
// capture alone would fail those checks.
async function provideSyntheticCapture(h,t) {
  const dir=await mkdtemp(join(tmpdir(),'rn-direction-test-'));
  const names=['before','after'].map(x=>join(dir,`${x}.png`));
  const png=Buffer.alloc(1200);Buffer.from('89504e470d0a1a0a','hex').copy(png);
  await Promise.all(names.map(file=>writeFile(file,png)));
  t.after(async()=>{await Promise.all(names.map(file=>rm(file)));await rmdir(dir);});
  h.args.capture=async phase=>{h.captures.push(phase);return {phase,path:join(dir,`${phase}.png`),bytes:1200,redaction:'verified'};};
}

test('right motion records before, actual joystick samples, release and after',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  const r=await performDirectionMotion(h.args);
  assert.equal(r.inputDelivered,true);
  assert.equal(r.releaseVerified,true);
  assert.equal(r.metrics.rightRatio,1);
  assert.ok(r.metrics.dist>1);
  assert.deepEqual(h.captures,['before','after']);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(r.before.seq,5);
  assert.equal(h.events.find(e=>e.event==='pre-touch').sample.seq,5);
});

test('forward motion uses the calibrated forward axis and the PC forward ratio',async t=>{
  const frames=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),
    ...[6,7,8,9,10,11,12].map((seq,i)=>sample(seq,0,(i+1)*0.25,0,1,2)),
    sample(13,0,1.8),sample(14,0,1.8)];
  const h=rig({frames});h.args.direction='forward';
  await provideSyntheticCapture(h,t);
  const r=await performDirectionMotion(h.args);
  assert.equal(r.metrics.forwardRatio,1);
  assert.deepEqual(h.moves,[{right:0,forward:1},'release']);
});

test('left and back use the matching joystick axes and PC ratios',async t=>{
  for(const row of [
    {direction:'left',vector:{right:-1,forward:0},ratio:'leftRatio'},
    {direction:'back',vector:{right:0,forward:-1},ratio:'backRatio'},
  ]) {
    const frames=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),
      ...[6,7,8,9,10,11,12].map((seq,i)=>{
        const d=(i+1)*0.25;
        return sample(seq,row.direction==='left'?d:0,row.direction==='back'?-d:0,
          row.vector.right,row.vector.forward,2);
      }),sample(13,row.direction==='left'?1.8:0,row.direction==='back'?-1.8:0),
      sample(14,row.direction==='left'?1.8:0,row.direction==='back'?-1.8:0)];
    const h=rig({frames});h.args.direction=row.direction;
    await provideSyntheticCapture(h,t);
    const result=await performDirectionMotion(h.args);
    assert.equal(result.metrics[row.ratio],1);
    assert.deepEqual(h.moves,[row.vector,'release']);
  }
});

test('no finger goes down when open-space proof or redacted capture is missing',async()=>{
  const stale=rig({spotChange:{t:200}});
  await assert.rejects(performDirectionMotion(stale.args),/current-safe-spot-unavailable/);
  assert.deepEqual(stale.moves,[]);
  const image=rig();
  image.args.capture=async()=>{throw Error('redaction-unavailable');};
  await assert.rejects(performDirectionMotion(image.args),/redaction-unavailable/);
  assert.deepEqual(image.moves,[]);
});

test('loss of live motion releases the finger and cannot pass as movement',async t=>{
  const h=rig({frames:[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),new Error('motion-stale'),sample(6,0)]});
  await provideSyntheticCapture(h,t);
  await assert.rejects(performDirectionMotion(h.args),/motion-stale/);
  assert.equal(h.moves.at(-1),'release');
  assert.equal(h.events.at(-1).event,'release-on-failure');
});

test('position changing during screenshot fails before touch',async t=>{
  const h=rig({frames:[sample(1,0),sample(2,0),sample(3,-0.4)]});
  await provideSyntheticCapture(h,t);
  await assert.rejects(performDirectionMotion(h.args),/movement-session-changed/);
  assert.deepEqual(h.moves,[]);
});

test('rechecks scene, pose and fresh clearance after the input-request journal',async t=>{
  for(const changed of [
    {...sample(5,0),scene:'b'.repeat(32)},
    sample(5,-0.2),
    {...sample(5,0),t:1700},
    {...sample(5,0),cameraYaw:15},
  ]) {
    const h=rig({frames:[sample(1,0),sample(2,0),sample(3,0),sample(4,0),changed]});
    await provideSyntheticCapture(h,t);
    await assert.rejects(performDirectionMotion(h.args),/movement-pre-touch-changed/);
    assert.equal(h.events.at(-1).event,'input-down-requested');
    assert.deepEqual(h.moves,[]);
  }
});

test('foreground loss or an abort after the request journal prevents DOWN',async t=>{
  const foreground=rig();
  await provideSyntheticCapture(foreground,t);
  foreground.args.verifyForeground=async()=>{throw Error('walk-unity-not-foreground');};
  await assert.rejects(performDirectionMotion(foreground.args),/env-block: direction-foreground-unverified/);
  assert.deepEqual(foreground.moves,[]);
  const cancelled=rig();
  await provideSyntheticCapture(cancelled,t);
  const controller=new AbortController();
  cancelled.args.signal=controller.signal;
  cancelled.args.verifyForeground=async()=>controller.abort(new Error('cancelled-before-down'));
  await assert.rejects(performDirectionMotion(cancelled.args),/cancelled-before-down/);
  assert.deepEqual(cancelled.moves,[]);
});

test('missing final live sample is oracle-invalid before DOWN',async t=>{
  const h=rig({frames:[sample(1,0),sample(2,0),sample(3,0),sample(4,0),new Error('motion-stale')]});
  await provideSyntheticCapture(h,t);
  await assert.rejects(performDirectionMotion(h.args),/oracle-invalid: movement-pre-touch-unavailable/);
  assert.deepEqual(h.moves,[]);
});

test('a stalled final-sample journal triggers the hold watchdog and release',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  h.args.record=async event=>event.event==='pre-touch'?new Promise(()=>{}):h.events.push(event);
  await assert.rejects(performDirectionMotion(h.args),/direction-hold-timeout/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(h.events.at(-1).releaseVerified,false);
});

test('a nonaligned character and camera stop before a direction test touches the joystick',async()=>{
  const h=rig({frames:[sample(1,0),{...sample(2,0),action:{...action,actorYaw:45}}]});
  await assert.rejects(performDirectionMotion(h.args),/actor-camera-not-aligned/);
  assert.deepEqual(h.moves,[]);
  assert.deepEqual(h.captures,[]);
});

test('records only the safe-area whitelist and never sends input if evidence persistence fails',async t=>{
  const h=rig({spotChange:{untrustedSecret:'never-log-this'}});
  await provideSyntheticCapture(h,t);
  await performDirectionMotion(h.args);
  assert.equal(JSON.stringify(h.events).includes('never-log-this'),false);
  const fail=rig();
  await provideSyntheticCapture(fail,t);
  fail.args.record=async event=>{if(event.event==='input-down-requested')throw Error('disk-write-failed');};
  await assert.rejects(performDirectionMotion(fail.args),/disk-write-failed/);
  assert.deepEqual(fail.moves,[]);
});

test('a stalled motion read forces a real pointer release before the step fails',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  let reads=0;
  const setup=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0)];
  h.args.motion.readUnitySample=async options=>{
    if(reads<setup.length) return setup[reads++];
    if(options?.timeoutMs===300) return sample(6,0);
    return new Promise(()=>{});
  };
  await assert.rejects(performDirectionMotion(h.args),/direction-hold-timeout/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(h.events.at(-1).event,'release-on-failure');
});

test('a stalled UP fails within a bounded time and is not treated as released',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  h.args.touch.releaseStick=async()=>{h.moves.push('release');return new Promise(()=>{});};
  await assert.rejects(performDirectionMotion(h.args),/env-block: direction-release-unverified/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.deepEqual(h.captures,['before']);
  assert.equal(h.events.at(-1).event,'release-on-failure');
  assert.equal(h.events.at(-1).releaseVerified,false);
});

test('a stalled failure sample cannot prevent reporting an unverified release',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  let reads=0;
  const setup=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0)];
  h.args.motion.readUnitySample=async()=>{
    if(reads<setup.length) return setup[reads++];
    if(reads++===setup.length) throw new Error('motion-stale');
    return new Promise(()=>{});
  };
  await assert.rejects(performDirectionMotion(h.args),/motion-stale/);
  assert.equal(h.moves.at(-1),'release');
  assert.equal(h.events.at(-1).releaseVerified,false);
  assert.equal(h.events.at(-1).neutralSampleObserved,false);
});

test('one neutral sample after failure is observation only, not release proof',async t=>{
  const h=rig({frames:[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),new Error('motion-stale'),sample(6,0)]});
  await provideSyntheticCapture(h,t);
  await assert.rejects(performDirectionMotion(h.args),/motion-stale/);
  assert.equal(h.events.at(-1).neutralSampleObserved,true);
  assert.equal(h.events.at(-1).releaseVerified,false);
});

test('a stalled touch cleanup remains unverified instead of blocking the run',async()=>{
  let calls=0;
  await assert.rejects(closeDirectionTouch({close:async()=>{calls++;return new Promise(()=>{});}}),
    /env-block: direction-touch-cleanup-unverified/);
  assert.equal(calls,1);
});

test('a watchdog release that stalls reports the unsafe release only once',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  let reads=0;
  const setup=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0)];
  h.args.motion.readUnitySample=async()=>reads<setup.length?setup[reads++]:new Promise(()=>{});
  h.args.touch.releaseStick=async()=>{h.moves.push('release');return new Promise(()=>{});};
  await assert.rejects(performDirectionMotion(h.args),/env-block: direction-release-unverified/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(h.events.at(-1).releaseVerified,false);
});

test('a stalled failure journal is reported after attempting release',async t=>{
  const h=rig({frames:[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),new Error('motion-stale'),sample(6,0)]});
  await provideSyntheticCapture(h,t);
  h.args.record=async event=>event.event==='release-on-failure'?new Promise(()=>{}):h.events.push(event);
  await assert.rejects(performDirectionMotion(h.args),/env-block: direction-evidence-unavailable/);
  assert.equal(h.moves.at(-1),'release');
});

test('a stalled post-UP sample cannot leave settling stuck',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  let reads=0;
  const frames=[sample(1,0),sample(2,0),sample(3,0),sample(4,0),sample(5,0),
    ...[6,7,8,9,10,11,12].map((seq,i)=>sample(seq,-(i+1)*0.25,0,1,0,2))];
  h.args.motion.readUnitySample=async()=>reads<frames.length?frames[reads++]:new Promise(()=>{});
  await assert.rejects(performDirectionMotion(h.args),/env-block: direction-settle-timeout/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(h.events.at(-1).releaseVerified,false);
});

test('a stalled post-UP journal does not claim release was observed',async t=>{
  const h=rig();
  await provideSyntheticCapture(h,t);
  h.args.record=async event=>event.event==='input-up'?new Promise(()=>{}):h.events.push(event);
  await assert.rejects(performDirectionMotion(h.args),/env-block: direction-settle-timeout/);
  assert.deepEqual(h.moves,[{right:1,forward:0},'release']);
  assert.equal(h.events.at(-1).releaseVerified,false);
});
