/**
 * Read-only QA readiness gate for the Android intro/unity handoff. Layer:
 * flows, driven by specs with an injected QA `read` and a foreground verifier.
 * I/O: samples a QA status snapshot and emits readiness evidence only. The
 * account tag (`expectedTag`) is never returned; the stability `key` does carry
 * generation counters, the player id and scene for internal comparison.
 * No scene or account state is mutated here.
 */
import {performance} from 'node:perf_hooks';

// Only readiness evidence is returned; the account tag stays out of the report,
// but the stability key includes the player id for generation comparison.
/**
 * Classify one QA status snapshot against `expectedTag` for intro readiness.
 * Checks host/scene, server/account binding, connection handshake, player and
 * generation/clock freshness; returns {ready, reasons, key, monoMs}. `key` is
 * null unless every gate passes, and encodes wireEpoch/initLoadGen/locSeq,
 * player id and scene so callers can detect a stale or restarted generation.
 * The account tag itself is used for comparison but not returned. Pure.
 */
export function evaluateIntroReadiness(qa, expectedTag) {
  const s=qa?.status,c=s?.connection??{},h=s?.host??{},p=s?.player??{};
  const reasons=[];
  if(!s?.ok) reasons.push('status-unavailable');
  if(h.kind!=='hybrid-scene') reasons.push('waiting-unity-agent');
  if(h.hybrid?.host3dWorldReady!==true) reasons.push('world-not-ready');
  if(c.accountTag!==expectedTag) reasons.push('account-unverified');
  if(c.hasServer!==true) reasons.push('server-unavailable');
  if(c.routeReady!==true) reasons.push('route-not-ready');
  if(c.helloReceived!==true) reasons.push('hello-pending');
  if(c.awaitingInit!==false) reasons.push('initialization-pending');
  if(c.realmScene!=='prison'||s?.scene?.locId!=='prison') reasons.push('scene-unverified');
  if(p.present!==true||p.alive!==true||!Number.isSafeInteger(p.id)) reasons.push('player-unverified');
  if(!Number.isSafeInteger(c.wireEpoch)||!Number.isSafeInteger(c.initLoadGen)||!Number.isSafeInteger(c.locSeq)||c.locSeq<=0) reasons.push('generation-unverified');
  if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||!Number.isFinite(p.z)) reasons.push('position-unverified');
  if(!Number.isFinite(s?.monoMs)) reasons.push('clock-unverified');
  const key=reasons.length?null:JSON.stringify([c.wireEpoch,c.initLoadGen,c.locSeq,p.id,c.realmScene,s.scene.locId]);
  return {ready:reasons.length===0,reasons,key,monoMs:s?.monoMs};
}

/**
 * Poll the QA status until intro readiness holds stably for `stableMs`, with
 * all timings in milliseconds (default timeoutMs 120000, stableMs 1200,
 * pollMs 1000). `read` supplies snapshots, `verifyForeground` is awaited each
 * cycle before and at successful exit and its errors propagate (fail-closed),
 * `onSample` receives bounded progress evidence with no binding key.
 *
 * A new generation key, a non-increasing mono clock or a failed gate restarts
 * the stability window. Returns {ready:true,attempts,elapsedMs} once ready is
 * stable for >=2 samples, else a `unity-readiness-timeout` result. Injectable
 * `now`/`sleep` exist for offline tests; no state outside the QA bridge.
 */
export async function waitForIntroReady({read,verifyForeground,expectedTag,onSample=async()=>{},timeoutMs=120000,stableMs=1200,pollMs=1000,now=()=>performance.now(),sleep=ms=>new Promise(r=>setTimeout(r,ms))}) {
  if(typeof read!=='function'||typeof verifyForeground!=='function'||typeof expectedTag!=='string'||
      !Number.isFinite(timeoutMs)||timeoutMs<=0||!Number.isFinite(stableMs)||stableMs<0||!Number.isFinite(pollMs)||pollMs<=0)
    throw new Error('intro-readiness-arguments');
  const started=now();let stableSince=null,key=null,lastMono=null,count=0;
  while(now()-started<timeoutMs){
    await verifyForeground();
    let decision;
    try { decision=evaluateIntroReadiness(await read(),expectedTag); }
    catch { decision={ready:false,reasons:['status-unavailable'],key:null,monoMs:null}; }
    const at=now();count++;
    if(decision.ready){
      if(decision.key!==key||lastMono===null||decision.monoMs<=lastMono){stableSince=at;key=decision.key;}
      lastMono=decision.monoMs;
    } else {stableSince=null;key=null;lastMono=null;}
    const stableFor=stableSince===null?0:Math.max(0,at-stableSince);
    await onSample({attempt:count,elapsedMs:Math.round(at-started),reasons:decision.reasons,stableMs:Math.round(stableFor)});
    if(decision.ready&&stableFor>=stableMs&&count>=2){await verifyForeground();return {ready:true,attempts:count,elapsedMs:Math.round(now()-started)};}
    const remaining=timeoutMs-(now()-started);if(remaining>0)await sleep(Math.min(pollMs,remaining));
  }
  return {ready:false,attempts:count,elapsedMs:Math.round(now()-started),reason:'unity-readiness-timeout'};
}

