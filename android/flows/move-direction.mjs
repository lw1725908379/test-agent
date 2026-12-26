/*
 * Single-direction joystick test core (flows layer), adapted from PC
 * test/flows/input.mjs. Drives one direction with fail-closed live-sample gates
 * before and after touch, a watchdog-guarded hold, verified release and settling,
 * plus before/after redacted screenshots. Motion, touch and evidence providers
 * are injected: no channel or successful calibration is inferred from the APK.
 * This module owns the finger it presses and the screenshot file handles it
 * opens; device/session lifecycle stays with its caller.
 */
// Adapted from PC test/flows/input.mjs::dirMetrics and move-direction.mjs.
// Metrics use the player's yaw, not the movement camera yaw.
import {performance} from 'node:perf_hooks';
import {open,stat} from 'node:fs/promises';

const directions={forward:{right:0,forward:1},right:{right:1,forward:0},left:{right:-1,forward:0},back:{right:0,forward:-1}};
const magnitude=v=>Math.hypot(v.right,v.forward);
// Rest gate: joystick below 0.05 and ground speed below 0.22 m/s. Used before
// touch and to decide the finger has settled after release.
const neutral=s=>magnitude(s.input)<0.05 && s.speed<0.22;
const round=(value,n)=>Number(value.toFixed(n));
// Shortest angular distance in radians; inputs (yaw) are in degrees.
const angleDiff=(a,b)=>Math.abs(((a-b+180)%360+360)%360-180)*Math.PI/180;
// Precondition: actor and camera yaw agree within ~5.7 degrees (0.1 rad), so a
// direction command has an unambiguous frame; fails closed when state is absent.
const aligned=s=>s.action && Number.isFinite(s.action.actorYaw) && Number.isFinite(s.cameraYaw) &&
  angleDiff(s.action.actorYaw,s.cameraYaw)<=0.1;
const failureDeadlineMs=750;

/**
 * Race `work` against a fixed 750 ms failure deadline and always clear the timer.
 * Returns the work result, or rejects with direction-failure-timeout. Used on
 * failure/cleanup paths so a hung write or read cannot block the run.
 */
export async function boundedFailureOperation(work) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('direction-failure-timeout')),failureDeadlineMs);}),
    ]);
  } finally {clearTimeout(timer);}
}

/**
 * Same bound as boundedFailureOperation for post-UP settling, but remaps a
 * timeout to env-block: direction-settle-timeout; other errors pass through
 * unchanged so callers keep their original classification.
 */
async function boundedSettlingOperation(work) {
  try {return await boundedFailureOperation(work);}
  catch(error) {
    if(error?.message==='direction-failure-timeout') throw new Error('env-block: direction-settle-timeout');
    throw error;
  }
}

/**
 * Capture a screenshot for `phase` and verify it is a real, redacted PNG before
 * it counts as evidence: phase must match, redaction 'verified', path non-empty,
 * bytes a safe integer > 1000, and the file must be that exact size with the PNG
 * magic. Returns a normalized {phase, path, bytes, redaction} descriptor. Any
 * mismatch throws env-block: screenshot-redaction-unverified; the file handle is
 * always closed. Read-only: no screenshot is written here.
 */
async function requireRedacted(capture,phase) {
  const image=await capture(phase);
  if (!image || image.phase!==phase || image.redaction!=='verified' ||
      typeof image.path!=='string' || !image.path || !Number.isSafeInteger(image.bytes) || image.bytes<=1000)
    throw new Error('env-block: screenshot-redaction-unverified');
  let handle;
  try {
    const metadata=await stat(image.path);
    if(!metadata.isFile() || metadata.size!==image.bytes) throw new Error('size');
    handle=await open(image.path,'r');
    const magic=Buffer.alloc(8);
    const got=await handle.read(magic,0,8,0);
    if(got.bytesRead!==8 || magic.toString('hex')!=='89504e470d0a1a0a') throw new Error('png');
  } catch { throw new Error('env-block: screenshot-redaction-unverified'); }
  finally {await handle?.close();}
  return {phase,path:image.path,bytes:image.bytes,redaction:'verified'};
}

/**
 * Decompose XZ displacement into the player's frame using actor yaw (never the
 * camera yaw). `before`/`after` are live samples with x,z in metres and yaw in
 * degrees; returns rounded dx/dz/dist (m), forward/right (m) plus signed per-axis
 * ratios, and a wrap-safe camera delta (rad) with camStable. Throws
 * oracle-invalid: direction-state-incomplete when required state is missing;
 * pure math with no device or state access.
 */
export function directionMetrics(before,after) {
  if (!before?.action || ![before.x,before.z,before.action.actorYaw,after?.x,after?.z,
    before.cameraYaw,after?.cameraYaw].every(Number.isFinite))
    throw new Error('oracle-invalid: direction-state-incomplete');
  const dx=after.x-before.x,dz=after.z-before.z,yaw=before.action.actorYaw*Math.PI/180;
  const dist=Math.hypot(dx,dz);
  const forward=dx*Math.sin(yaw)+dz*Math.cos(yaw);
  const right=-dx*Math.cos(yaw)+dz*Math.sin(yaw);
  const ratio=v=>dist>0.1?round(v/dist,3):0;
  const camDegrees=((after.cameraYaw-before.cameraYaw+180)%360+360)%360-180;
  const camDelta=Math.abs(camDegrees)*Math.PI/180;
  return {dx:round(dx,2),dz:round(dz,2),dist:round(dist,2),
    forward:round(forward,3),right:round(right,3),forwardRatio:ratio(forward),
    rightRatio:ratio(right),leftRatio:ratio(-right),backRatio:ratio(-forward),
    camDelta:round(camDelta,3),camStable:camDelta<=0.1};
}

// Fail-closed check that `spot` is a current-scene safety sample bound to the
// live sample s: same source/scene/map/actor, sampled within 500 ms and within
// 0.25 m XZ / 0.5 m Y of the player, clearance >= 6 m, and open ground (no roof,
// interaction or overlay). Returns a boolean; no state is written.
function validSpot(s,spot) {
  return spot && spot.source==='current-scene-grid' && spot.scene===s.scene && spot.map===s.map &&
    spot.actor===s.actor && Number.isSafeInteger(spot.t) && spot.t<=s.t && s.t-spot.t<=500 &&
    [spot.x,spot.y,spot.z,spot.clearance].every(Number.isFinite) && spot.clearance>=6 &&
    Math.hypot(spot.x-s.x,spot.z-s.z)<=0.25 && Math.abs(spot.y-s.y)<=0.5 &&
    spot.ground===true && spot.roofed===false && spot.nearInter===false && spot.overlayClear===true;
}

// Whitelist projection: only these reviewed fields may be journaled, so extra
// fields injected by a provider cannot leak into the evidence stream.
function projectSpot(spot) {
  const {source,scene,map,actor,t,x,y,z,clearance,ground,roofed,nearInter,overlayClear}=spot;
  return {source,scene,map,actor,t,x,y,z,clearance,ground,roofed,nearInter,overlayClear};
}

// A caller supplies an independently checked current-scene safety sample and
// already calibrated real touch channel. No provider is available on the
// installed package; no coordinates or successful calibration are invented.
/**
 * Drive one joystick direction end to end with fail-closed gates. Rejects on any
 * stale/unbound sample, missing safe spot or unverified redacted capture before
 * touch; journals the DOWN request first, then re-verifies foreground and live
 * state, holds the stick for durationMs (fixed 700 ms) while observing input,
 * and requires a real release plus two neutral settle samples. `direction` is
 * forward/right/left/back; `now()` and `signal` control hold timing and cancel;
 * motion/touch/readSpot/capture/record/verifyForeground are injected. Returns
 * {before, after, metrics, inputDelivered, releaseVerified, screenshots}; throws
 * direction-*, env-block, oracle-invalid or data-precondition codes on failure.
 * After DOWN any failure attempts exactly one release and records it as
 * unverified: a resolved write is never proof of an actual device UP. Owns the
 * finger and watchdog timer; device/session lifecycle stays with the caller.
 */
export async function performDirectionMotion({motion,touch,readSpot,capture,record,verifyForeground,direction,
  durationMs=700,now=()=>performance.now(),signal}) {
  if (!directions[direction] || durationMs!==700 || typeof readSpot!=='function' ||
      typeof capture!=='function' || typeof record!=='function' || typeof verifyForeground!=='function')
    throw new Error('direction-config-invalid');
  const vector=directions[direction];
  let held=false,released=false,releaseVerified=false, outcome, watchdogTimer, watchdogRelease,releaseAttempt;
  // One release attempt is shared by the watchdog and cleanup. A resolved write
  // is not proof of an UP on the device; stalled or failed writes remain unsafe.
  const releaseOnce=()=>releaseAttempt ??= boundedFailureOperation(()=>touch.releaseStick()).then(()=>true,()=>false);
  const ready=s=>s.map==='roam' && s.action && s.action.grounded && !s.action.crouched &&
    !s.action.swimming && !s.action.inVehicle && neutral(s);
  const connected=(s,prior)=>s.scene===prior.scene && s.actor===prior.actor && s.map===prior.map &&
    s.w===prior.w && s.h===prior.h && s.t>prior.t && s.seq>prior.seq;
  const continuous=(s,prior)=>Math.hypot(s.x-prior.x,s.z-prior.z)<=10*(s.t-prior.t)/1000+0.4;
  const initial=await motion.readUnitySample({timeoutMs:2500,signal});
  const initialSpot=await readSpot(initial);
  const photographed=await motion.readUnitySample({signal});
  if (!validSpot(photographed,initialSpot)) throw new Error('oracle-invalid: current-safe-spot-unavailable');
  if (!ready(photographed))
    throw new Error('data-precondition: movement-start-not-ready');
  if (!aligned(photographed)) throw new Error('data-precondition: actor-camera-not-aligned');
  if (!connected(photographed,initial) || !continuous(photographed,initial))
    throw new Error('oracle-invalid: movement-session-changed');
  touch.assertDisplay(photographed.w,photographed.h);
  await record({event:'before-capture',sample:photographed,spot:projectSpot(initialSpot)});
  const beforeImage=await requireRedacted(capture,'before');
  await record({event:'redacted-screenshot',screenshot:beforeImage});
  // Screenshot/OCR may take seconds. Re-read the live scene, posture and
  // clearance before a finger can go down; an old sample cannot grant input.
  const afterCapture=await motion.readUnitySample({signal});
  if (!connected(afterCapture,photographed) || !continuous(afterCapture,photographed) ||
      Math.hypot(afterCapture.x-photographed.x,afterCapture.z-photographed.z)>0.1 || !ready(afterCapture) ||
      !aligned(afterCapture) || angleDiff(afterCapture.cameraYaw,photographed.cameraYaw)>0.1)
    throw new Error('oracle-invalid: movement-session-changed');
  const spot=await readSpot(afterCapture);
  let before=await motion.readUnitySample({signal});
  if (!connected(before,afterCapture) || !continuous(before,afterCapture) || !validSpot(before,spot) ||
      !ready(before) || !aligned(before))
    throw new Error('oracle-invalid: current-safe-spot-unavailable');
  touch.assertDisplay(before.w,before.h);
  await record({event:'before',sample:before,spot:projectSpot(spot)});
  let previous=before,last=before,delivered=false;
  try {
    await record({event:'input-down-requested',direction,vector});
    // Journaling can take arbitrarily long. Recheck the foreground and obtain a
    // fresh, bound sample after it completes; do not await anything else
    // between this check and requesting DOWN.
    signal?.throwIfAborted();
    try { await verifyForeground(); }
    catch { throw new Error('env-block: direction-foreground-unverified'); }
    signal?.throwIfAborted();
    let preTouch;
    try { preTouch=await motion.readUnitySample({signal}); }
    catch {
      signal?.throwIfAborted();
      throw new Error('oracle-invalid: movement-pre-touch-unavailable');
    }
    if (!connected(preTouch,before) || !continuous(preTouch,before) ||
        !validSpot(preTouch,spot) || !ready(preTouch) || !aligned(preTouch) ||
        Math.hypot(preTouch.x-before.x,preTouch.z-before.z)>0.1 ||
        angleDiff(preTouch.cameraYaw,before.cameraYaw)>0.1 ||
        angleDiff(preTouch.action.actorYaw,before.action.actorYaw)>0.1)
      throw new Error('oracle-invalid: movement-pre-touch-changed');
    touch.assertDisplay(preTouch.w,preTouch.h);
    signal?.throwIfAborted();
    before=preTouch;previous=preTouch;last=preTouch;
    held=true; // DOWN may have arrived even if the write fails.
    const started=now();
    // If a device read or evidence write stalls while the finger is down, issue
    // UP independently and reject the step. This is a safety timeout, not a pass.
    const watchdog=new Promise((_,reject)=>{
      watchdogTimer=setTimeout(()=>{
        watchdogRelease=releaseOnce();
        reject(new Error('direction-hold-timeout'));
      },durationMs+500);
    });
    watchdog.catch(()=>{});
    // Race every in-flight operation while the finger is down against the
    // watchdog, so a stalled read or journal cannot extend the hold silently.
    const whileHeld=promise=>Promise.race([promise,watchdog]);
    await whileHeld(touch.setStick(vector,before));
    // The request was persisted before DOWN; persist the actual last sample
    // under the hold watchdog so a stalled journal still triggers release.
    await whileHeld(record({event:'pre-touch',sample:before}));
    do {
      signal?.throwIfAborted();
      const next=await whileHeld(motion.readUnitySample({signal}));
      if (!connected(next,previous) || !next.action)
        throw new Error('oracle-invalid: movement-sample-changed');
      if (!continuous(next,previous))
        throw new Error('oracle-invalid: movement-pose-discontinuity');
      touch.assertDisplay(next.w,next.h);
      const mag=magnitude(next.input);
      if (mag>0.1 && next.input.right*vector.right+next.input.forward*vector.forward>0.7*mag) delivered=true;
      await whileHeld(record({event:'input-sample',sample:next}));
      previous=next;last=next;
    } while (now()-started<durationMs);
    if (!delivered) throw new Error('direction-input-unobserved');
    clearTimeout(watchdogTimer);
    if (watchdogRelease) throw new Error('direction-hold-timeout');
    if (!await releaseOnce()) throw new Error('env-block: direction-release-unverified');
    released=true;
    await boundedSettlingOperation(()=>record({event:'input-up',sample:last}));
    const stopBy=now()+3000;
    let settled=0;
    while (now()<stopBy) {
      signal?.throwIfAborted();
      const next=await boundedSettlingOperation(()=>motion.readUnitySample({signal}));
      if (!connected(next,previous) || !next.action)
        throw new Error('oracle-invalid: movement-sample-changed');
      if (!continuous(next,previous)) throw new Error('oracle-invalid: movement-pose-discontinuity');
      touch.assertDisplay(next.w,next.h);
      previous=next;
      settled=neutral(next)?settled+1:0;
      await boundedSettlingOperation(()=>record({event:'release-sample',sample:next}));
      if(settled>=2){releaseVerified=true;last=next;break;}
    }
    if (!releaseVerified) throw new Error('direction-release-unverified');
    const afterImage=await requireRedacted(capture,'after');
    await record({event:'redacted-screenshot',screenshot:afterImage});
    outcome={before,after:last,metrics:directionMetrics(before,last),inputDelivered:delivered,releaseVerified,
      screenshots:[beforeImage,afterImage]};
    await record({event:'after',...outcome});
    return outcome;
  } catch(error) {
    clearTimeout(watchdogTimer);
    if (held&&!released) {
      if (!await releaseOnce()) {
        await boundedFailureOperation(()=>record({event:'release-on-failure',releaseVerified:false})).catch(()=>{});
        throw new Error('env-block: direction-release-unverified');
      }
      released=true;
    }
    if (held&&!releaseVerified) {
      let neutralSampleObserved=false;
      try {
        const lastSample=await boundedFailureOperation(()=>motion.readUnitySample({timeoutMs:300}));
        neutralSampleObserved=connected(lastSample,previous) && neutral(lastSample);
      } catch { /* The failure sample is optional, never release proof. */ }
      try {
        await boundedFailureOperation(()=>record({event:'release-on-failure',releaseVerified:false,neutralSampleObserved}));
      } catch {throw new Error('env-block: direction-evidence-unavailable');}
    }
    throw error;
  } finally {
    clearTimeout(watchdogTimer);
  }
}
