/**
 * Story-state diagnostics over the Unity QA logcat overlay (read-only).
 *
 * Decodes and verifies test-only story heartbeat frames emitted by the game,
 * binding the device account to an expected openid via a hash proof without
 * retaining identity or raw log lines. Reads only the attached PID's tagged
 * logcat stream; no forward, process launch, input, private storage, broad log
 * dump or log clear. Used by flows that must confirm live prison/motel story
 * state before interacting.
 */
import {createHash, timingSafeEqual} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {validateStoryState} from '../flows/story-state.mjs';

export const storyTag = 'RnQaStoryV1';
const hexId = /^[0-9a-f]{32}$/;
const token = /^[a-zA-Z0-9_-]{1,48}$/;
const uint = n => Number.isSafeInteger(n) && n >= 0;
const guideKeys = new Set(['prison_talk','prison_spit','prison_escape']);
const targetIds = ['tattooist','prison_spit','exit_e'];
const reachStates = new Set(['reachable','blocked','missing','unavailable']);
/** Raise a uniform `oracle-invalid: <code>` error for rejected evidence. */
const bad = code => { throw new Error(`oracle-invalid: ${code}`); };

// Producer is a test-only, read-only diagnostic in the current Unity overlay.
// Emit times are device elapsedRealtime; youAt is when the private packet arrived.
// A fresh heartbeat can legitimately carry the same private state for minutes.
/**
 * Parse and shape-check one story heartbeat line into a verified-candidate
 * sample. Enforces the test environment, hex ids, proof format, monotonic
 * timestamps, guide keys and a full reach map; delegates story-state
 * completeness to validateStoryState. Throws `oracle-invalid: story-frame-malformed`
 * on any violation. The raw input line is never retained.
 * @param {string} line
 * @returns {Object} sample with overlay/connection/scene/proof/realm/epoch/seq/
 *   youSeq/t/sceneAt/youAt/state/reach
 */
export function decodeStorySample(line) {
  let row;
  try { row=JSON.parse(line); } catch { bad('story-frame-malformed'); }
  if (!row || row.v!==1 || row.environment!=='test' ||
      ![row.overlay,row.connection,row.scene].every(s=>typeof s==='string' && hexId.test(s)) ||
      typeof row.proof!=='string' || !/^[0-9a-f]{64}$/.test(row.proof) ||
      typeof row.realm!=='string' || !token.test(row.realm) || typeof row.loc!=='string' || !token.test(row.loc) ||
      ![row.epoch,row.seq,row.youSeq,row.t,row.sceneAt,row.youAt].every(uint) ||
      row.epoch===0 || row.seq===0 || row.youSeq===0 || row.sceneAt===0 || row.youAt===0 ||
      row.sceneAt>row.t || row.youAt>row.t || row.synced!==true ||
      !Array.isArray(row.guideDone) || row.guideDone.length>guideKeys.size ||
      row.guideDone.some(s=>!guideKeys.has(s)) || new Set(row.guideDone).size!==row.guideDone.length ||
      !row.reach || targetIds.some(id=>!reachStates.has(row.reach[id])))
    bad('story-frame-malformed');
  const {overlay,connection,scene,proof,realm,epoch,seq,youSeq,t,sceneAt,youAt}=row;
  const state=validateStoryState({locId:row.loc,downstream:true,kol:row.kol,spit:row.spit,
    escaped:row.escaped,guideDone:row.guideDone.slice().sort()});
  const reach=Object.fromEntries(targetIds.map(id=>[id,row.reach[id]]));
  return {overlay,connection,scene,proof,realm,epoch,seq,youSeq,t,sceneAt,youAt,state,reach};
}

/** Compare the private story snapshot fields (including guideDone) for change. */
function sameState(a,b) {
  return ['locId','kol','spit','escaped'].every(k=>a[k]===b[k]) && a.guideDone.join(',')===b.guideDone.join(',');
}

/**
 * Verify a decoded sample against its account proof and the previous sample.
 * `deviceMsUpper` is a conservative ceiling on the device clock at read time;
 * `maxAgeMs` caps frame staleness. Requires a timing-safe sha256(overlay+openid)
 * proof, strips the proof from the result, and enforces stream/session/private
 * snapshot continuity. `allowMotelHandoff` is the only sanctioned scene change
 * (prison to motel). Throws `oracle-invalid: ...` on failure.
 * @returns {Object} safe sample plus `ageMsUpper`; never the proof or identity
 */
export function verifyStorySample(sample, {expectedOpenid,deviceMsUpper,maxAgeMs=1250,previous,allowMotelHandoff=false}) {
  if (!sample) bad('story-frame-unavailable');
  const ageMsUpper=deviceMsUpper-sample.t;
  if (!Number.isFinite(ageMsUpper) || ageMsUpper<0 || ageMsUpper>maxAgeMs) bad('story-frame-stale');
  const expected=createHash('sha256').update(`${sample.overlay}\n${expectedOpenid}`).digest();
  if (!timingSafeEqual(expected,Buffer.from(sample.proof,'hex'))) bad('story-account-mismatch');
  const {proof:_proof,...safe}=sample;
  if (previous) {
    if (safe.overlay!==previous.overlay || safe.seq<=previous.seq || safe.t<=previous.t) bad('story-stream-changed');
    if (safe.scene!==previous.scene || safe.connection!==previous.connection) {
      if (!allowMotelHandoff || previous.state.locId!=='prison' || safe.state.locId!=='motel' ||
          safe.scene===previous.scene || safe.sceneAt<=previous.sceneAt || safe.youAt<previous.youAt ||
          (safe.youAt===previous.youAt && !sameState(safe.state,previous.state)))
        bad('story-session-changed');
    } else {
      if (safe.sceneAt!==previous.sceneAt || safe.realm!==previous.realm || safe.epoch!==previous.epoch ||
          safe.state.locId!==previous.state.locId || safe.youSeq<previous.youSeq || safe.youAt<previous.youAt ||
          (safe.youSeq===previous.youSeq && (safe.youAt!==previous.youAt || !sameState(safe.state,previous.state))))
        bad('story-private-snapshot-inconsistent');
    }
  }
  return {...safe,ageMsUpper};
}

/**
 * Read /proc/uptime and return a conservative device-clock ceiling in ms.
 * Adds one decimal tick (10ms) because the proc value is coarse. Throws
 * `story-clock-unavailable` when missing or non-finite; uses the device `run`
 * helper and writes no state.
 */
async function readBootClock(device) {
  const uptime=await device.run(['shell','cat','/proc/uptime']);
  const sec=/^(\d+\.\d{2})\s/.exec(uptime)?.[1];
  if (!sec || !Number.isFinite(Number(sec))) bad('story-clock-unavailable');
  return Math.ceil(Number(sec)*1000)+10; // Conservative ceiling for the proc clock's precision.
}

// No forward, process launch, input, private storage, broad log dump or log clear.
/**
 * Create a read-only story-session reader bound to one expected openid.
 * `maxAgeMs` is capped at 2000ms; the returned reader owns no forward or
 * process and re-verifies the device before each logcat read.
 * @param {{pid:number,verify:Function,run:Function}} device
 * @returns {{readCurrentSession:Function}}
 */
export function openStoryDiagnostics(device,{expectedOpenid,maxAgeMs=1250}={}) {
  if (typeof expectedOpenid!=='string' || !expectedOpenid || !uint(maxAgeMs) || maxAgeMs<1 || maxAgeMs>2000)
    bad('story-config-unavailable');
  let previous;
  return {
    /**
     * Poll the attached PID's story logcat until a genuinely fresh frame
     * arrives after the read started. Buffered or unchanged heartbeats are
     * ignored; a changed overlay/account/scene is never ignored. Returns a
     * sanitized session view, or throws `story-fresh-frame-timeout` /
     * `story-diagnostic-not-observed`.
     * @param {number} [opts.timeoutMs=4500] wall budget in ms, 1..15000
     * @param {boolean} [opts.allowMotelHandoff=false] permit prison to motel
     */
    async readCurrentSession({timeoutMs=4500,allowMotelHandoff=false}={}) {
      if (!uint(timeoutMs) || timeoutMs<1 || timeoutMs>15000) bad('story-timeout-invalid');
      const deadline=performance.now()+timeoutMs;
      // Require delivery across a heartbeat boundary after the read started.
      // A recently buffered frame alone cannot prove a still-active session.
      await device.verify();
      const notBefore=await readBootClock(device);
      let sawFrame=false;
      do {
        await device.verify();
        const raw=await device.run(['logcat','-b','main','--pid='+device.pid,'-d','-v','raw','-t','1200','-s',storyTag+':I','*:S'],3000);
        const lines=raw.split(/\r?\n/).filter(s=>s.trim() && !/^-+ (?:beginning of|switch to) /.test(s));
        if (lines.length) {
          sawFrame=true;
          const newest=decodeStorySample(lines.at(-1));
          const readStarted=performance.now();
          const upper=await readBootClock(device);
          // Ignore buffered/unchanged heartbeats until a new one arrives; do
          // not ignore a fresh record from a changed overlay/account/scene.
          if (newest.t>=notBefore && upper>=newest.t && upper-newest.t<=maxAgeMs &&
              (!previous || newest.overlay!==previous.overlay || newest.seq>previous.seq)) {
            await device.verify();
            const s=verifyStorySample(newest,{expectedOpenid,
              deviceMsUpper:upper+Math.ceil(performance.now()-readStarted),maxAgeMs,previous,allowMotelHandoff});
            previous=s;
            return {environment:'test',deviceAccountAssociation:'verified',sceneOwnership:'verified',
              connectionId:s.connection,sceneInstance:s.scene,realm:s.realm,epoch:s.epoch,
              sampledAtDeviceMs:s.t,snapshotSeq:s.youSeq,sceneReceivedAtDeviceMs:s.sceneAt,
              snapshotAtDeviceMs:s.youAt,ageMsUpper:s.ageMsUpper,state:s.state,reach:s.reach};
          }
        }
        if (performance.now()<deadline) await delay(140);
      } while (performance.now()<deadline);
      bad(sawFrame?'story-fresh-frame-timeout':'story-diagnostic-not-observed');
    },
  };
}
