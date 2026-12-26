/**
 * Debug-only breakpoint resume helpers for Android city specs (RN-018..RN-022).
 *
 * 用途：真机 debug 阶段把每条 spec 的“已完成步骤 / 下一步 / 失败现场 / 坐标与朝向 /
 * 截图来源”持久化到 `android/.reports/debug-resume/<caseId>.json`，改代码后重跑时
 * 确认设备是否仍在上一次位置（Unity 前台 + 同一场景），若偏离则 TP 回保存坐标并用
 * 真实触控恢复面向角度，再只执行未完成步骤。
 *
 * 边界（fail-closed）：
 *  - 仅在显式设置 RN_ANDROID_DEBUG_RESUME 且目标包为 debug/dev/qa/test 变体时可用；
 *    正式包直接拒绝，绝不写入 checkpoint。
 *  - 只接受 schemaVersion=1、debugOnly=true、同 caseId/package/账号/州服的 checkpoint；
 *    已通过的 checkpoint 不再续跑。
 *  - 本模块只做纯计算（不读写文件、不访问设备/网络）；I/O 由 city-case-runtime 持有。
 */
export const DEBUG_RESUME_ENV = 'RN_ANDROID_DEBUG_RESUME';
export const DEBUG_RESUME_SCHEMA_VERSION = 1;
export const DEBUG_RESUME_TOLERANCES = Object.freeze({
  positionXZ: 0.6,
  positionY: 1.0,
  cameraYaw: 0.25,
  actorYaw: 0.35,
});

const truthy = value => /^(?:1|true|yes|on)$/i.test(String(value ?? '').trim());
const finite = value => Number.isFinite(value);
const round3 = value => Math.round(value * 1000) / 1000;

/** Wrap a radian angle to [-pi, pi] so yaw deltas take the shortest turn. */
export function wrapRad(value) {
  return Math.atan2(Math.sin(value), Math.cos(value));
}

/** True only for debug/dev/qa/test package variants (never the production id). */
export function isDebugPackageName(name) {
  if (typeof name !== 'string' || !name) return false;
  if (/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(name) === false) return false;
  return /(?:^|[._-])(?:dev|debug|qa|test)(?:[._-]|$)/i.test(name);
}

/**
 * Resolve debug resume mode from env + configured package.
 * A request with a non-debug package is rejected (enabled=false, reason set).
 */
export function resolveDebugResumeMode({env = process.env, packageName} = {}) {
  const requested = truthy(env?.[DEBUG_RESUME_ENV]);
  const debugPackage = isDebugPackageName(packageName);
  if (requested && !debugPackage) {
    return {requested: true, enabled: false, debugPackage, reason: 'debug-resume-requires-debug-package'};
  }
  return {
    requested,
    enabled: requested && debugPackage,
    debugPackage,
    reason: requested ? null : 'debug-resume-not-requested',
  };
}

/**
 * Validate a persisted checkpoint for this case/account/realm.
 * A checkpoint is resumable only when it failed (or was interrupted) mid-step
 * and carries a resume step, saved position state and baseline identity.
 */
export function isResumableCheckpoint(checkpoint, {caseId, packageName, accountTag, realmId} = {}) {
  if (!checkpoint || typeof checkpoint !== 'object') return {ok: false, reasons: ['checkpoint-missing'], target: null};
  const reasons = [];
  if (checkpoint.schemaVersion !== DEBUG_RESUME_SCHEMA_VERSION) reasons.push('schema-version-mismatch');
  if (checkpoint.debugOnly !== true) reasons.push('not-debug-only');
  if (checkpoint.caseId !== caseId) reasons.push('case-mismatch');
  if (checkpoint.packageName !== packageName) reasons.push('package-mismatch');
  if (!accountTag || checkpoint.accountTag !== accountTag) reasons.push('account-mismatch');
  if (String(checkpoint.realmId ?? '') !== String(realmId ?? '')) reasons.push('realm-mismatch');
  if (checkpoint.status === 'passed') reasons.push('already-passed');
  if (!checkpoint.resumeAt || typeof checkpoint.resumeAt.stepId !== 'string' || !checkpoint.resumeAt.stepId
      || typeof checkpoint.resumeAt.stepName !== 'string') reasons.push('resume-step-missing');
  const target = checkpoint.stepStart ?? checkpoint.failureState;
  if (!target || !target.position || ![target.position.x, target.position.z].every(finite)) reasons.push('resume-position-missing');
  if (!target || typeof target.locId !== 'string' || !target.locId) reasons.push('resume-scene-missing');
  if (!checkpoint.baseline || !['civilian', 'criminal', 'police'].includes(checkpoint.baseline.identity)) {
    reasons.push('baseline-missing');
  }
  return {ok: reasons.length === 0, reasons, target: reasons.length === 0 ? target : null};
}

/** Synthetic point straight ahead of (x,z) along yawRad, used to restore camera/body yaw with real drags. */
export function syntheticFacingPoint({x, z, yawRad, distanceM = 20} = {}) {
  if (![x, z, yawRad, distanceM].every(finite) || distanceM <= 0.5) return null;
  return {x: round3(x + Math.sin(yawRad) * distanceM), z: round3(z + Math.cos(yawRad) * distanceM)};
}

/**
 * Compare live QA status against a saved resume snapshot.
 * Returns whether position/angle/identity/hp need restoration. Pure; a null
 * delta (unexposed oracle) fails closed to "needs restore".
 */
export function evaluateResumeDrift({live, target, tolerances = DEBUG_RESUME_TOLERANCES} = {}) {
  if (!live || !target || !target.position || !target.position.x || !target.position.z) {
    return {ok: false, reason: 'resume-drift-input-invalid'};
  }
  const tol = {...DEBUG_RESUME_TOLERANCES, ...(tolerances ?? {})};
  const p = target.position;
  const posKnown = [live.x, live.z].every(finite);
  const xz = posKnown ? Math.hypot(live.x - p.x, live.z - p.z) : null;
  const y = [live.y, p.y].every(finite) ? Math.abs(live.y - p.y) : null;
  const needsTeleport = !(xz !== null && xz <= tol.positionXZ && (y === null || y <= tol.positionY));

  const targetCam = finite(target.camYaw) ? target.camYaw : null;
  const targetChar = finite(target.charYaw) ? target.charYaw : null;
  const liveCam = finite(live.camYaw) ? live.camYaw : null;
  const liveChar = finite(live.charYaw) ? live.charYaw : null;
  const camDelta = targetCam !== null && liveCam !== null ? wrapRad(liveCam - targetCam) : null;
  const charDelta = targetChar !== null && liveChar !== null ? wrapRad(liveChar - targetChar) : null;
  const targetAnglesAligned = targetCam !== null && targetChar !== null
    ? Math.abs(wrapRad(targetChar - targetCam)) <= tol.actorYaw
    : true;
  const aimYaw = targetCam !== null ? targetCam : targetChar;
  const cameraOk = targetCam === null || (camDelta !== null && Math.abs(camDelta) <= tol.cameraYaw);
  const actorOk = !targetAnglesAligned || targetChar === null || (charDelta !== null && Math.abs(charDelta) <= tol.actorYaw);
  const needsFacing = aimYaw !== null && !(cameraOk && actorOk);

  const identityTarget = typeof target.identity === 'string' && target.identity ? target.identity : null;
  const liveIdentity = typeof live.identity === 'string' ? live.identity : null;
  const needsIdentity = identityTarget !== null && liveIdentity !== identityTarget;

  let hpAction = 'none';
  if (finite(target.hp) && finite(live.hp)) {
    const targetMax = finite(target.maxHp) ? target.maxHp : (finite(live.maxHp) ? live.maxHp : null);
    if (live.hp < target.hp - 0.5) {
      hpAction = targetMax !== null && target.hp >= targetMax - 0.5 ? 'heal' : 'hp-below-target-not-healable';
    } else if (live.hp > target.hp + 0.5) {
      hpAction = 'damage';
    }
  }

  return {
    ok: true,
    sceneMatches: !target.locId || live.locId === target.locId,
    positionDelta: {xz: xz === null ? null : round3(xz), y: y === null ? null : round3(y)},
    needsTeleport,
    yaw: {
      targetCam, targetChar, liveCam, liveChar,
      camDelta: camDelta === null ? null : round3(camDelta),
      charDelta: charDelta === null ? null : round3(charDelta),
      targetAnglesAligned, aimYaw, needsFacing, cameraOk, actorOk,
    },
    identity: {target: identityTarget, live: liveIdentity, needsRestore: needsIdentity},
    hp: {target: finite(target.hp) ? target.hp : null, live: finite(live.hp) ? live.hp : null, action: hpAction},
  };
}

/** Normalize projected QA status into the flat live shape used by evaluateResumeDrift. */
export function liveStateFromQaStatus(status) {
  const p = status?.player ?? {};
  return {
    locId: status?.scene?.locId ?? null,
    x: p.x, y: p.y, z: p.z,
    camYaw: p.camYaw, charYaw: p.charYaw,
    identity: p.identity ?? null,
    hp: p.hp ?? null,
    maxHp: p.maxHp ?? null,
  };
}
