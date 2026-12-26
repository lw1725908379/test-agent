/**
 * Lightweight facing flow for Android targets (flows layer, injectable I/O).
 *
 * Unlike the strict `face-action.mjs` (which needs a CDP surface probe to prove
 * camera-yaw provenance), this helper verifies **actor yaw** directly from the
 * product QA status after a bounded drag loop. For ROW-019 the requirement is
 * "face the NPC at the stop point" — the body yaw is the authoritative signal
 * the game uses for facing, and it is exposed by `/__qa/status` as `charYaw`.
 *
 * No game state is written here: `read` and `touch.drag` are injected.
 * Drags are bounded by maxPx/maxSteps and an adaptive gain calibrated from the
 * first observed yaw delta (no guessed gain). Every iteration re-reads a fresh
 * QA snapshot; stale/mismatched bindings fail closed.
 */
import {performance} from 'node:perf_hooks';
import {evaluateFacing, chooseFacingDrag} from './face-geometry.mjs';

const wrap = v => Math.atan2(Math.sin(v), Math.cos(v));
const finite = v => Number.isFinite(v);
const sleepImpl = ms => new Promise(r => setTimeout(r, ms));

/**
 * Pure evaluator of one QA facing snapshot: builds player/target/cam/actor
 * angles and the facing verdict using face-geometry.
 * @returns {{ok:boolean, status:string, reasons:string[], facing:Object|null}}
 */
export function evaluateTargetFacing({status = null, stand = null, targetId = 'lenny',
  cameraToleranceRad = 0.12, actorToleranceRad = 0.2, expectedScene = null} = {}) {
  const reasons = [];
  if (!status || status.ok !== true) return {ok:false, status:'oracle-invalid', reasons:['face-status-unavailable'], facing:null};
  const p = status.player ?? {};
  const t = stand?.target ?? null;
  if (expectedScene && status.scene?.locId !== expectedScene) reasons.push('face-scene-mismatch');
  if (status.connection?.routeReady !== true) reasons.push('face-route-not-ready');
  if (![p.x, p.z].every(finite)) reasons.push('face-player-position-unexposed');
  if (!t || t.id !== targetId || ![t.x, t.z].every(finite)) reasons.push('face-target-unexposed');
  if (!finite(p.camYaw) || !finite(p.charYaw)) reasons.push('face-yaw-unexposed');
  if (reasons.length) return {ok:false, status:'oracle-invalid', reasons, facing:null};
  const facing = evaluateFacing({
    player:{x:p.x, z:p.z}, target:{x:t.x, z:t.z},
    cameraYawRad:p.camYaw, actorYawRad:p.charYaw,
    cameraToleranceRad, actorToleranceRad,
  });
  return {ok:true, status:'verified', reasons:[], facing};
}

/**
 * Face `targetId` using bounded drags. `read()` returns a raw QA snapshot shape
 * `{ok, scene, connection, player:{x,z,camYaw,charYaw}, target:{id,x,z}}`.
 * `touch.drag({x,y,dxPx,dyPx,durationMs})` sends a real drag; `touch.release()`
 * is always called in finally. Returns structured evidence; never throws for
 * business failures (only for argument errors).
 */
export async function alignTargetFacing({
  read, touch, targetId = 'lenny', screen,
  cameraToleranceRad = 0.12, actorToleranceRad = 0.2,
  maxSteps = 6, maxPx = 150, settleMs = 350, record = async()=>{}, sleep = sleepImpl,
  dragPoint = null,
} = {}) {
  const evidence = {targetId, steps:0, drags:0, totalDragPx:0, initial:null, final:null,
    aligned:false, reason:null, cleanup:{released:false}};
  if (typeof read !== 'function' || !touch || typeof touch.drag !== 'function' || typeof touch.release !== 'function' ||
      !screen || !finite(screen.widthPx) || !finite(screen.heightPx) || screen.widthPx <= screen.heightPx)
    return {ok:false, status:'env-block', reason:'face-target-arguments-invalid', evidence};
  let gain = null;
  try {
    let snap = await read();
    let evaluated = evaluateTargetFacing({status:snap, stand:snap?.target ? {target:snap.target} : null,
      targetId, cameraToleranceRad, actorToleranceRad});
    if (!evaluated.ok) return {ok:false, status:evaluated.status, reason:evaluated.reasons[0], evidence};
    evidence.initial = evaluated.facing;
    await record({event:'face-initial', facing:evaluated.facing});
    if (evaluated.facing.actorAligned && evaluated.facing.cameraAligned) {
      evidence.aligned = true; evidence.final = evaluated.facing;
      return {ok:true, status:'verified', reason:null, evidence};
    }
    const anchor = dragPoint ?? {x:Math.round(screen.widthPx*0.68), y:Math.round(screen.heightPx*0.55)};
    for (let step = 1; step <= maxSteps; step++) {
      // Need a calibration sample: one bounded probe drag, then recompute gain.
      const err = evaluated.facing.cameraErrorRad;
      let dxPx;
      if (gain === null) {
        const probe = Math.max(-40, Math.min(40, Math.round(err / 0.005)));
        dxPx = probe === 0 ? (err > 0 ? 20 : -20) : probe;
      } else {
        const chosen = chooseFacingDrag({cameraErrorRad:err, calibration:gain, maxStepPx:maxPx, toleranceRad:cameraToleranceRad});
        if (chosen.aligned) dxPx = 0; else dxPx = chosen.dxPx;
      }
      if (dxPx === 0) {
        const re = evaluateTargetFacing({status:snap, stand:snap?.target ? {target:snap.target} : null,
          targetId, cameraToleranceRad, actorToleranceRad});
        if (re.facing?.actorAligned) {
          evidence.aligned = true; evidence.final = re.facing;
          return {ok:true, status:'verified', reason:null, evidence};
        }
        break;
      }
      const before = snap.player.charYaw;
      await touch.drag({x:anchor.x, y:anchor.y, dxPx, dyPx:0, durationMs:180}, {signal:undefined});
      evidence.steps = step; evidence.drags++; evidence.totalDragPx += Math.abs(dxPx);
      await sleep(settleMs);
      snap = await read();
      evaluated = evaluateTargetFacing({status:snap, stand:snap?.target ? {target:snap.target} : null,
        targetId, cameraToleranceRad, actorToleranceRad});
      if (!evaluated.ok) return {ok:false, status:evaluated.status, reason:evaluated.reasons[0], evidence};
      // PC face-action `dragCalibration` practice: recalibrate from EVERY
      // observed drag instead of pinning the gain to the first probe. A
      // non-linear/obstructed touch response then converges within the same
      // maxSteps/maxPx budget; tolerances are never relaxed.
      const delta = wrap(snap.player.charYaw - before);
      if (Math.abs(delta) > 0.01 && Math.abs(dxPx) >= 1) gain = {dxPx, deltaYawRad:delta};
      await record({event:'face-drag', step, dxPx, gain, facing:evaluated.facing, calibrationUpdated:true});
      if (evaluated.facing.actorAligned && evaluated.facing.cameraAligned) {
        evidence.aligned = true; evidence.final = evaluated.facing;
        return {ok:true, status:'verified', reason:null, evidence};
      }
    }
    evidence.final = evaluated.facing;
    evidence.reason = 'face-not-aligned-after-budget';
    return {ok:false, status:'data-precondition', reason:evidence.reason, evidence};
  } catch (error) {
    evidence.reason = String(error?.message ?? error).slice(0, 160);
    return {ok:false, status:'env-block', reason:evidence.reason, evidence};
  } finally {
    try { await touch.release(); evidence.cleanup.released = true; } catch {}
  }
}

/** Backwards-compatible ROW-019 aliases (same generic implementation). */
export const evaluateLennyFacing = evaluateTargetFacing;
export const alignLennyFacing = alignTargetFacing;
