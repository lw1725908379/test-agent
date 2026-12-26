/**
 * Android same-session setup teleport orchestration. A caller must supply a
 * current-session reader, a live landing-point validator and a sender capable
 * of enforcing the expected server scene generation at execution time. A raw
 * Admin acknowledgement or old coordinates never count as an arrival.
 * This module owns no credentials, ADB resources, retries or input channels.
 */

const finitePoint = p => Boolean(p && [p.x,p.y,p.z].every(Number.isFinite));

/** Reject incomplete or changed identity, Unity generation, or server seat. */
function sameBinding(a,b) {
  return Boolean(a?.sceneToken && a.sceneToken===b?.sceneToken &&
    a.accountMatches===true && b.accountMatches===true &&
    a.scene==='prison' && b.scene===a.scene &&
    Number.isSafeInteger(a.actor) && a.actor===b.actor &&
    typeof a.serverGeneration==='string' && a.serverGeneration.length>0 &&
    a.serverGeneration===b.serverGeneration && a.seatVerified===true && b.seatVerified===true);
}

/** Confirm the authoritative live player is settled at the verified landing point. */
function landed(s,p) {
  return finitePoint(s?.player) && Math.hypot(s.player.x-p.x,s.player.z-p.z)<=0.5 &&
    Math.abs(s.player.y-p.y)<=0.35 && s.player.grounded===true &&
    s.player.swimming===false && s.player.inVehicle===false &&
    Number.isFinite(s.player.speed) && s.player.speed<0.22;
}

/**
 * Validate and execute one setup-only TP. `readCurrent` supplies fresh bound
 * Unity and server-seat snapshots; `validateLanding` checks live support,
 * water, collision and floor at the exact point; `sendBound` must atomically
 * reject a changed server generation. `readSettled` yields two fresh sequential
 * post-command snapshots. If the binding or required capabilities are absent,
 * throw before sending. Transport errors after send are indeterminate and never
 * retried. Only the caller owns authorization and evidence persistence.
 */
export async function tpToPoint({point,readCurrent,validateLanding,sendBound,readSettled}={}) {
  if(!finitePoint(point)||![readCurrent,validateLanding,sendBound,readSettled].every(x=>typeof x==='function'))
    throw new Error('tp-prerequisite-unavailable');
  const before=await readCurrent();
  if(!sameBinding(before,before))throw new Error('tp-binding-unverified');
  const checked=await validateLanding({point,binding:before});
  if(checked?.ok!==true||checked.support!==true||checked.collisionFree!==true||
      checked.waterFree!==true||checked.floorMatched!==true||!finitePoint(checked.point)||
      Math.hypot(checked.point.x-point.x,checked.point.y-point.y,checked.point.z-point.z)>0.1||
      !sameBinding(before,checked.binding))throw new Error('tp-landing-unverified');
  const immediatelyBefore=await readCurrent();
  if(!sameBinding(before,immediatelyBefore))throw new Error('tp-binding-changed');
  if(landed(immediatelyBefore,checked.point))return {status:'already-at-point',tpRequests:0};
  if(sendBound.supportsExpectedGeneration!==true)throw new Error('tp-generation-guard-unavailable');
  const ack=await sendBound({point:checked.point,serverGeneration:before.serverGeneration});
  if(ack?.ok!==true)throw new Error('tp-command-unconfirmed');
  const first=await readSettled();
  const second=await readSettled();
  if(!sameBinding(before,first)||!sameBinding(before,second)||!landed(first,checked.point)||
      !landed(second,checked.point)||!Number.isSafeInteger(first.seq)||!Number.isSafeInteger(second.seq)||
      !Number.isFinite(first.t)||!Number.isFinite(second.t)||second.seq<=first.seq||second.t<=first.t)
    throw new Error('tp-landing-not-verified');
  return {status:'landed',tpRequests:1};
}
