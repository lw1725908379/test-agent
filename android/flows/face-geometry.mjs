/*
 * Angle-only geometry for Android NPC facing (flows layer). Computes target yaw
 * and camera/body alignment verdicts, and converts a yaw error into a bounded
 * screen drag from an observed calibration gain. Pure calculations: no game state
 * is read or written and no touch is sent. The caller owns live player/target
 * reads, real touch execution and result verification.
 */
// Angle-only part of Android NPC facing. All angles use radians.
// +Z is zero, positive yaw turns toward +X. No game state is written here.
// Wrap a radian angle to [-pi, pi] so yaw errors take the shortest signed turn.
const wrap = value => Math.atan2(Math.sin(value),Math.cos(value));

/**
 * Compute target yaw and separate camera/body alignment verdicts for NPC facing.
 * `player`/`target` carry x,z in metres; all angles and tolerances are radians
 * (+Z=0, positive toward +X). Returns desiredYawRad, signed camera/actor errors,
 * distanceM and boolean verdicts; actorAligned is null when actorYawRad is not
 * supplied. Throws face-geometry-invalid on bad input, or face-target-too-close
 * when the player is within minTargetDistanceM of the target. Pure: no state
 * write and no touch.
 */
export function evaluateFacing({player,target,cameraYawRad,actorYawRad,cameraToleranceRad=0.08,
  actorToleranceRad=0.2,minTargetDistanceM=0.05}={}) {
  if(!player || !target || ![player.x,player.z,target.x,target.z,cameraYawRad,
      cameraToleranceRad,actorToleranceRad,minTargetDistanceM].every(Number.isFinite) ||
      cameraToleranceRad<=0 || actorToleranceRad<=0 || minTargetDistanceM<=0)
    throw new Error('face-geometry-invalid');
  const dx=target.x-player.x,dz=target.z-player.z,distanceM=Math.hypot(dx,dz);
  if(distanceM<minTargetDistanceM)throw new Error('face-target-too-close');
  const desiredYawRad=Math.atan2(dx,dz);
  const cameraErrorRad=wrap(desiredYawRad-cameraYawRad);
  const actorErrorRad=Number.isFinite(actorYawRad)?wrap(desiredYawRad-actorYawRad):null;
  return {desiredYawRad,cameraErrorRad,actorErrorRad,distanceM,
    cameraAligned:Math.abs(cameraErrorRad)<=cameraToleranceRad,
    actorAligned:actorErrorRad===null?null:Math.abs(actorErrorRad)<=actorToleranceRad};
}

// Convert an observed calibration delta into a bounded next screen drag. The
// observed gain includes device geometry, settings and touch acceleration.
// A missing/degenerate calibration is never replaced by a guessed gain.
/**
 * Turn a signed camera yaw error (radians) into a bounded screen drag using an
 * observed calibration {dxPx, deltaYawRad}; maxStepPx caps pixels and
 * toleranceRad is the deadzone. Returns {aligned:true, dxPx:0} inside tolerance,
 * else {aligned:false, dxPx, observedGainRadPerPx}. Throws
 * face-drag-arguments-invalid for bad limits and face-drag-calibration-unavailable
 * when calibration is missing/degenerate; a gain is never guessed.
 */
export function chooseFacingDrag({cameraErrorRad,calibration,maxStepPx=100,toleranceRad=0.08}={}) {
  if(!Number.isFinite(cameraErrorRad)||!Number.isFinite(maxStepPx)||maxStepPx<=0||
      !Number.isFinite(toleranceRad)||toleranceRad<=0)
    throw new Error('face-drag-arguments-invalid');
  if(Math.abs(cameraErrorRad)<=toleranceRad)return {aligned:true,dxPx:0};
  const {dxPx,deltaYawRad}=calibration??{};
  if(!Number.isFinite(dxPx)||Math.abs(dxPx)<1||!Number.isFinite(deltaYawRad)||Math.abs(deltaYawRad)<0.01)
    throw new Error('face-drag-calibration-unavailable');
  const gain=deltaYawRad/dxPx;
  const requested=Math.max(-maxStepPx,Math.min(maxStepPx,cameraErrorRad/gain));
  return {aligned:false,dxPx:Math.round(requested),observedGainRadPerPx:gain};
}
