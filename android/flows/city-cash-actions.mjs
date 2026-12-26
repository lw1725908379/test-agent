import {isActionIdle} from './hud-semantics.mjs';
import {stickVectorAwayFromTarget} from './movement-axes.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Hold a cash-zone option until a caller observes its first settlement. */
export async function holdInteractUntil(runtime, {optionId, menuId, targetId,
  probe, timeoutMs = 6000, pollMs = 80} = {}) {
  if (typeof probe !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 6000
      || !Number.isSafeInteger(pollMs) || pollMs < 30 || pollMs > 300)
    throw new Error('cash-hold-policy-invalid');
  const pressed = await runtime.pressSceneInteract(optionId, {menuId, targetId});
  if (pressed?.delivered !== true) return {ok: false, reason: 'cash-hold-input-not-delivered'};
  const startedAt = Date.now();
  let activeObserved = false, last = null;
  try {
    while (Date.now() - startedAt <= timeoutMs) {
      const ui = await runtime.readUi();
      activeObserved ||= ui?.action?.active === true && ui.action.kind === 'collect';
      last = await probe({ui, elapsedMs: Date.now() - startedAt, activeObserved});
      if (activeObserved && last?.done === true)
        return {ok: true, activeObserved, elapsedMs: Date.now() - startedAt, observed: last};
      await sleep(pollMs);
    }
    return {ok: false, reason: activeObserved ? 'cash-settlement-timeout' : 'cash-collect-action-never-started',
      activeObserved, elapsedMs: Date.now() - startedAt, observed: last};
  } finally {
    await runtime.releaseSceneInteract().catch(() => null);
  }
}

/** Hold for a bounded partial interval and return live product action progress before release. */
export async function sampleHeldInteract(runtime, {optionId, menuId, targetId,
  durationMs = 350, pollMs = 70} = {}) {
  if (!Number.isSafeInteger(durationMs) || durationMs < 100 || durationMs > 6000
      || !Number.isSafeInteger(pollMs) || pollMs < 30 || pollMs > 300)
    throw new Error('cash-sampled-hold-policy-invalid');
  const pressed = await runtime.pressSceneInteract(optionId, {menuId, targetId});
  if (pressed?.delivered !== true) return {ok: false, reason: 'cash-hold-input-not-delivered'};
  const startedAt = Date.now(), samples = [];
  try {
    while (Date.now() - startedAt < durationMs) {
      const ui = await runtime.readUi();
      if (ui?.action?.active === true && ui.action.kind === 'collect')
        samples.push({elapsedMs: Date.now() - startedAt, progress: ui.action.progress,
          t: ui.action.t, dur: ui.action.dur, kind: ui.action.kind});
      await sleep(Math.min(pollMs, Math.max(0, durationMs - (Date.now() - startedAt))));
    }
  } finally {
    await runtime.releaseSceneInteract().catch(() => null);
  }
  const peak = samples.reduce((best, sample) => Number.isFinite(sample.progress)
    && (!best || sample.progress > best.progress) ? sample : best, null);
  return {ok: samples.length > 0 && Number.isFinite(peak?.progress), activeObserved: samples.length > 0,
    samples, peak, elapsedMs: Date.now() - startedAt};
}

/** Movement input must interrupt cash collection; movement then continues to the requested distance. */
export async function moveAwayDuringCashHold(runtime, {optionId, menuId, targetId, cashTarget,
  minDistance = 3, magnitude = 0.8, actionStartMs = 1200, maxMs = 6000, pollMs = 100} = {}) {
  if (![cashTarget?.x, cashTarget?.z, minDistance, magnitude].every(Number.isFinite)
      || minDistance <= 0 || minDistance > 10 || magnitude <= 0 || magnitude > 1
      || !Number.isSafeInteger(actionStartMs) || actionStartMs < 100 || actionStartMs > 3000
      || !Number.isSafeInteger(maxMs) || maxMs < 300 || maxMs > 6000
      || !Number.isSafeInteger(pollMs) || pollMs < 30 || pollMs > 300)
    throw new Error('cash-move-policy-invalid');
  const start = await runtime.readStatus();
  if (start?.ok !== true || start.scene?.locId !== 'roam'
      || ![start.player?.x, start.player?.z, start.player?.camYaw].every(Number.isFinite))
    return {ok: false, reason: 'cash-move-start-position-unavailable'};
  let vector;
  try { vector = stickVectorAwayFromTarget({player: start.player, target: cashTarget, cameraYaw: start.player.camYaw, magnitude}); }
  catch (error) { return {ok: false, reason: String(error?.message ?? error)}; }
  if (vector.distance >= minDistance) return {ok: false, reason: 'cash-zone-start-distance-not-near', startDistance: vector.distance};
  const pressed = await runtime.pressSceneInteract(optionId, {menuId, targetId});
  if (pressed?.delivered !== true) return {ok: false, reason: 'cash-hold-input-not-delivered', startDistance: vector.distance};
  const startedAt = Date.now(), deadline = startedAt + maxMs;
  let activeObserved = false, interruptObserved = false, movementStarted = false, interactionReleased = false;
  let latestStatus = start, latestUi = null;
  try {
    const actionDeadline = Math.min(deadline, Date.now() + actionStartMs);
    while (Date.now() <= actionDeadline) {
      latestUi = await runtime.readUi();
      if (latestUi?.action?.active === true && latestUi.action.kind === 'collect') { activeObserved = true; break; }
      await sleep(pollMs);
    }
    if (!activeObserved) return {ok: false, reason: 'cash-collect-action-never-started',
      activeObserved, startDistance: vector.distance};
    await runtime.setWalkStick({right: vector.right, forward: vector.forward});
    movementStarted = true;
    while (Date.now() <= deadline) {
      latestUi = await runtime.readUi();
      latestStatus = await runtime.readStatus();
      if (latestStatus?.ok !== true || ![latestStatus.player?.x, latestStatus.player?.z].every(Number.isFinite))
        return {ok: false, reason: 'cash-move-position-lost', activeObserved, startDistance: vector.distance};
      const distance = Math.hypot(latestStatus.player.x - cashTarget.x, latestStatus.player.z - cashTarget.z);
      if (activeObserved && isActionIdle(latestUi) === true && !interruptObserved) {
        interruptObserved = true;
        await runtime.releaseSceneInteract().catch(() => null);
        interactionReleased = true;
      }
      if (interruptObserved && distance >= minDistance)
        return {ok: true, activeObserved, interrupted: true, interruptCause: 'movement-input',
          startDistance: vector.distance, finalDistance: distance, elapsedMs: Date.now() - startedAt,
          player: {x: latestStatus.player.x, z: latestStatus.player.z}, action: latestUi?.action ?? null};
      await sleep(pollMs);
    }
    const finalDistance = latestStatus?.player && Number.isFinite(latestStatus.player.x) && Number.isFinite(latestStatus.player.z)
      ? Math.hypot(latestStatus.player.x - cashTarget.x, latestStatus.player.z - cashTarget.z) : null;
    return {ok: false, reason: interruptObserved ? 'cash-zone-distance-not-reached' : 'cash-collect-movement-did-not-interrupt',
      activeObserved, interrupted: interruptObserved, interruptCause: interruptObserved ? 'movement-input' : null,
      startDistance: vector.distance, finalDistance, elapsedMs: Date.now() - startedAt,
      action: latestUi?.action ?? null};
  } finally {
    // Release independently and stick-first: a dead interact pointer must never
    // skip the stick UP (that left the character sprinting into a pole in
    // android-20261224-161701-029), and neither release may mask the verdict.
    if (movementStarted) await runtime.releaseWalkStick().catch(() => null);
    if (!interactionReleased) await runtime.releaseSceneInteract().catch(() => null);
  }
}
