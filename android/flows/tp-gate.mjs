/**
 * Shared teleport gate for Android cases (flows layer, injected IO only).
 *
 * Four gates that every later TP must pass, in one contract:
 *  1. water/landing  - `evaluateCityOnFoot` (swimming/grounded/vehicle/speed)
 *  2. capsule/snap   - `evaluateResourceTpLanding` xz/y error vs the requested
 *     point: the product `tools.teleport` either snaps via
 *     `nav.nearestFree(x,z,12)` + `groundAt` (no y) or sets the exact y (with
 *     y) and lets physics settle (`game/src/core/systems/tools.ts:911-938`);
 *     a large drift means capsule collision / wrong surface, never a pass.
 *  3. backstep       - `computeBackstepStand`: product `/__qa/stand`
 *     nearestPoint/stand/yaw, retreated by HALF_STEP_BACK_M (0.5m) and clamped
 *     inside the interaction radius.
 *  4. facing         - `evaluateTargetFacing` (QA camYaw/charYaw vs target),
 *     optionally corrected with the injected `alignFacing` closure.
 *
 * This module never touches adb, a device, an account or the network; all
 * reads/writes are injected by the caller (`economyIo`/runtime-style IO).
 * Verdicts are fail-closed: a missing oracle is `oracle-invalid`, never passed.
 */
import {evaluateCityOnFoot} from './city-start.mjs';
import {computeBackstepStand, evaluateResourceTpLanding, evaluateResourceInteraction,
  normalizeStandSnapshot, HALF_STEP_BACK_M} from './resource-tp.mjs';
import {evaluateTargetFacing} from './face-lenny.mjs';

const finite = v => typeof v === 'number' && Number.isFinite(v);
const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Gate 0: scene-load readiness, the PC `waitSceneReady` practice.
 * `status.host.loadingHidden` is the product's own loading overlay projection
 * (`game/src/platform/qaReadonlyDiag.ts:605-630`); `connection` signals cover
 * the PC `clientLoading/playerReady/route=active/downstream` equivalents.
 * Callers must wait for consecutive stable samples before any GM/TP action;
 * teleporting during loading is rejected by the product input gate
 * (`game/src/render/input.ts:335`) with `wallet.action_rejected`.
 */
export function evaluateSceneLoadGate({status = null, expectedScene = 'roam'} = {}) {
  const reasons = [];
  if (!status || status.ok !== true) return {ok: false, status: 'oracle-invalid',
    reasons: ['load-status-unavailable'], evidence: null};
  const c = status.connection ?? {};
  const p = status.player ?? {};
  if (status.scene?.locId !== expectedScene) reasons.push(`load-scene-${status.scene?.locId ?? 'unknown'}`);
  if (c.routeReady !== true) reasons.push('load-route-not-ready');
  if (c.awaitingInit !== false) reasons.push('load-awaiting-init');
  if (c.helloReceived !== true) reasons.push('load-hello-missing');
  if (p.present !== true || p.alive !== true) reasons.push('load-player-not-ready');
  const loadingHidden = status.host?.loadingHidden ?? null;
  if (loadingHidden !== true) reasons.push(loadingHidden === null ? 'load-loading-hidden-unexposed' : 'load-loading-visible');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? (reasons[0].startsWith('load-loading-hidden-unexposed') ? 'oracle-invalid' : 'data-precondition') : 'verified',
    reasons,
    evidence: {locId: status.scene?.locId ?? null, loadingHidden, routeReady: c.routeReady ?? null,
      awaitingInit: c.awaitingInit ?? null, helloReceived: c.helloReceived ?? null, playerReady: p.present === true && p.alive === true},
  };
}

/**
 * Wait for consecutive stable load-ready samples (PC `stableMs` equivalent).
 * Injected `readStatus`/`sleep`/`record`; never treats a timeout as ready.
 */
export async function waitSceneLoadGate({readStatus, expectedScene = 'roam', stableSamples = 2,
  timeoutMs = 60000, pollMs = 250, sleep = sleepDefault, record = async () => {}} = {}) {
  if (typeof readStatus !== 'function') return {ok: false, status: 'env-block',
    reason: 'load-gate-arguments-invalid', attempts: 0, evidence: null};
  const deadline = Date.now() + timeoutMs;
  let attempts = 0, hits = 0, last = null;
  do {
    attempts += 1;
    let status = null;
    try { status = await readStatus(); } catch { status = null; }
    last = evaluateSceneLoadGate({status, expectedScene});
    hits = last.ok ? hits + 1 : 0;
    if (hits >= Math.max(1, stableSamples)) {
      await record({event: 'scene-load-gate', ok: true, attempts, stableSamples});
      return {ok: true, status: 'verified', reason: null, attempts, evidence: last.evidence};
    }
    await sleep(pollMs);
  } while (Date.now() < deadline);
  await record({event: 'scene-load-gate', ok: false, attempts, reasons: last?.reasons ?? []});
  return {ok: false, status: last?.status ?? 'data-precondition',
    reason: `scene-load-not-ready:${last?.reasons?.[0] ?? 'unknown'}`, attempts, evidence: last?.evidence ?? null};
}

/**
 * Android equivalent of PC `test/flows/pending.mjs#readPending`.
 * PC waits for `.loading-screen` hidden, `downstream.loading=false`, `pendingH=0`,
 * a live scene and no load-failure alert before ANY action. Android QA does not
 * project `pendingH`, so the equivalent signals are `host.loadingHidden`,
 * `connection.awaitingInit/initLoadGen/helloReceived/locSeq/routeReady`,
 * `scene.locId`, and `/__qa/host.journalPhase` (transition/boot state).
 * Reasons use PC's vocabulary so logs compare directly.
 */
export function evaluatePendingClear({status = null, host = null} = {}) {
  const reasons = [];
  if (!status || status.ok !== true) {
    return {ok: false, clear: false, reasons: ['nav'], evidence: null};
  }
  const c = status.connection ?? {};
  const s = status.scene ?? {};
  if (status.host?.loadingHidden !== true) reasons.push('loading-screen');
  if (c.awaitingInit === true || c.routeReady !== true) reasons.push('client-loading');
  if (c.helloReceived !== true || !(Number(c.locSeq) > 0)) reasons.push('pending');
  if (!s.locId) reasons.push('scene-pending');
  const phase = typeof host?.journalPhase === 'string' ? host.journalPhase.toLowerCase() : '';
  if (/error|fail|load-failure/.test(phase)) reasons.push('load-failure');
  return {ok: reasons.length === 0, clear: reasons.length === 0, reasons,
    evidence: {locId: s.locId ?? null, loadingHidden: status.host?.loadingHidden ?? null,
      clientLoading: c.awaitingInit === true || c.routeReady !== true,
      pending: c.helloReceived !== true || !(Number(c.locSeq) > 0),
      journalPhase: host?.journalPhase ?? null}};
}

/**
 * PC `waitPendingClear` equivalent: stable consecutive clear samples plus a
 * minimum stable window (PC `stableMs=1200`), bounded by `timeoutMs=180000`,
 * `pollMs=250`. Load failures return immediately instead of waiting.
 * Injected `readStatus`/`readHost`/`sleep`/`record`; never writes to the game.
 */
export async function waitPendingClear({readStatus, readHost = null, expectedScene = 'roam',
  stableSamples = 3, minStableMs = 1200, timeoutMs = 180000, pollMs = 250,
  sleep = sleepDefault, record = async () => {}} = {}) {
  if (typeof readStatus !== 'function') return {ok: false, reason: 'pending-arguments-invalid', samples: 0, ms: 0};
  const t0 = Date.now();
  let samples = 0, hits = 0, firstClearAt = null, last = null;
  do {
    samples += 1;
    let status = null, host = null;
    try { status = await readStatus(); } catch { status = null; }
    try { host = typeof readHost === 'function' ? await readHost() : null; } catch { host = null; }
    last = evaluatePendingClear({status, host});
    if (expectedScene && status?.scene?.locId && status.scene.locId !== expectedScene)
      last = {...last, ok: false, clear: false, reasons: [...last.reasons, `loc-mismatch:${status.scene.locId}`]};
    hits = last.clear ? hits + 1 : 0;
    if (hits === 1) firstClearAt = Date.now();
    if (last.reasons.includes('load-failure'))
      return {ok: false, reason: 'load-failure', samples, ms: Date.now() - t0, last};
    if (last.clear && hits >= Math.max(1, stableSamples) && Date.now() - firstClearAt >= minStableMs) {
      await record({event: 'pending-clear', samples, ms: Date.now() - t0, reasons: []});
      return {ok: true, reason: null, samples, ms: Date.now() - t0, last};
    }
    if (samples % 20 === 0) await record({event: 'pending-heartbeat', samples, reasons: last.reasons});
    await sleep(pollMs);
  } while (Date.now() - t0 < timeoutMs);
  await record({event: 'pending-heartbeat', samples, reasons: last?.reasons ?? []});
  return {ok: false, reason: `pending-not-clear:${last?.reasons?.[0] ?? 'unknown'}`,
    samples, ms: Date.now() - t0, last};
}

export const TP_GATE_DEFAULTS = Object.freeze({
  expectedScene: 'roam',
  stepBackM: HALF_STEP_BACK_M,
  cameraToleranceRad: 0.12,
  actorToleranceRad: 0.2,
  landTimeoutMs: 3500,
  pollMs: 150,
  maxAttempts: 3,
});

/**
 * Pure four-gate evaluator of one TP observation.
 * `stand` is the normalized `/__qa/stand` snapshot (target + tpCheck);
 * `requested` is the point passed to `teleport`; `status` is projected QA
 * status. Missing pieces only invalidate their own gate, never fake a pass.
 * @returns {{ok:boolean,status:string,reason:string|null,gates:object,evidence:object}}
 */
export function verifyTpGates({status = null, requested = null, stand = null, targetId = null,
  expectedScene = TP_GATE_DEFAULTS.expectedScene,
  cameraToleranceRad = TP_GATE_DEFAULTS.cameraToleranceRad,
  actorToleranceRad = TP_GATE_DEFAULTS.actorToleranceRad} = {}) {
  const water = evaluateCityOnFoot(status, {expectedScene});
  const capsule = evaluateResourceTpLanding({status, point: requested ?? null, expectedScene});
  const target = stand?.target ?? null;
  const backstep = target ? computeBackstepStand({target, stand: stand.stand ?? null})
    : {ok: false, reason: 'stand-target-unexposed'};
  // Face the product's nearest interaction surface (the backstep facePoint),
  // not the entity center: that is the point the interaction menu is bound to.
  const facingTarget = backstep.ok && backstep.facePoint
    ? {...target, x: backstep.facePoint.x, z: backstep.facePoint.z} : target;
  const facing = targetId && target
    ? evaluateTargetFacing({status, stand: {target: facingTarget}, targetId,
      expectedScene, cameraToleranceRad, actorToleranceRad})
    : {ok: false, status: 'oracle-invalid', reasons: ['face-target-unexposed'], facing: null};
  const gates = {
    water: {ok: water.ok, status: water.status ?? (water.ok ? 'verified' : 'data-precondition'),
      reasons: water.reasons ?? []},
    capsule: {ok: capsule.ok, status: capsule.status, reasons: capsule.reasons},
    backstep: {ok: backstep.ok === true, status: backstep.ok ? 'verified' : 'data-precondition',
      reasons: backstep.ok ? [] : [backstep.reason ?? 'backstep-unverified']},
    facing: {ok: facing.ok === true && (facing.facing?.actorAligned === true || !targetId),
      status: facing.status, reasons: facing.reasons ?? []},
  };
  const required = targetId ? ['water', 'capsule', 'backstep', 'facing'] : ['water', 'capsule'];
  const failed = required.filter(key => !gates[key].ok);
  return {
    ok: failed.length === 0,
    status: failed.length ? (gates[failed[0]].status || 'data-precondition') : 'verified',
    reason: failed.length ? `tp-gate-${failed[0]}:${(gates[failed[0]].reasons[0] ?? 'unverified')}` : null,
    gates,
    evidence: {
      locId: status?.scene?.locId ?? null,
      identity: status?.player?.identity ?? null,
      requested: requested ?? null,
      position: capsule.evidence?.position ?? water.evidence?.position ?? null,
      xzError: capsule.evidence?.xzError ?? null,
      yError: capsule.evidence?.yError ?? null,
      backstepPoint: backstep.ok ? backstep.point : null,
      faceYaw: backstep.ok ? backstep.faceYaw : null,
      facing: facing.facing ?? null,
    },
  };
}

/**
 * Verify an interaction menu after a successful TP (optional fifth check).
 * Kept separate so callers that only need a position do not depend on UI.
 */
export function verifyTpInteraction({stand = null, ui = null, targetId = null} = {}) {
  if (!stand || !targetId) return {ok: false, reasons: ['tp-interaction-oracle-missing']};
  return evaluateResourceInteraction({stand, ui, targetId, menuId: stand.target?.menuId ?? null});
}

/**
 * Orchestrate one verified TP to an interaction point.
 * Injected IO: `readStatus`, `readStand`, `teleport`, `alignFacing`, `readUi`,
 * `record`, `sleep`. `alignFacing` is called only when gate 4 fails and the
 * caller supplied it; its receipt is kept as evidence.
 * @returns {Promise<{ok:boolean,status:string,reason:string|null,plan:object|null,evidence:object}>}
 */
export async function runVerifiedTeleport({
  targetId = null, readStatus, readStand, teleport, alignFacing = null, readUi = null,
  record = async () => {}, sleep = sleepDefault,
  expectedScene = TP_GATE_DEFAULTS.expectedScene, stepBackM = TP_GATE_DEFAULTS.stepBackM,
  landTimeoutMs = TP_GATE_DEFAULTS.landTimeoutMs, pollMs = TP_GATE_DEFAULTS.pollMs,
  cameraToleranceRad = TP_GATE_DEFAULTS.cameraToleranceRad,
  actorToleranceRad = TP_GATE_DEFAULTS.actorToleranceRad,
  requireInteraction = false,
} = {}) {
  const fail = (status, reason, extra = {}) => ({ok: false, status, reason, plan: null,
    evidence: {gates: null, attempts: []}, ...extra});
  if (typeof targetId !== 'string' || !targetId || typeof readStatus !== 'function'
      || typeof readStand !== 'function' || typeof teleport !== 'function')
    return fail('env-block', 'tp-gate-arguments-invalid');
  // Gate 0 before any GM/TP: PC loading-readiness practice, stable samples.
  const load = await waitSceneLoadGate({readStatus, expectedScene, stableSamples: 2,
    pollMs, timeoutMs: Math.max(landTimeoutMs * 4, 10000), sleep, record});
  if (!load.ok) return {ok: false, status: load.status, reason: load.reason, plan: null,
    evidence: {gates: {load: {ok: false, reasons: [load.reason]}}, attempts: [], load: load.evidence}};
  let raw = null;
  try { raw = await readStand(targetId); } catch { raw = null; }
  const stand = normalizeStandSnapshot(raw);
  if (!stand?.ok || !stand.target) return fail('oracle-invalid', 'tp-gate-stand-unexposed');
  const plan = computeBackstepStand({target: stand.target, stand: stand.stand ?? null, stepBackM});
  if (!plan.ok) return fail('data-precondition', `tp-gate-backstep-${plan.reason}`);
  await record({event: 'tp-gate-request', targetId, point: plan.point, faceYaw: plan.faceYaw});
  let ack = null;
  try { ack = await teleport(plan.point); } catch (error) {
    return fail('env-block', `tp-gate-teleport-${String(error?.message ?? error).slice(0, 80)}`);
  }
  if (!ack?.ok) return fail('env-block', `tp-gate-teleport-${ack?.reason ?? 'rejected'}`);
  let verdict = null;
  const deadline = Date.now() + landTimeoutMs;
  do {
    let status = null;
    try { status = await readStatus(); } catch { status = null; }
    verdict = verifyTpGates({status, requested: plan.point, stand, targetId,
      expectedScene, cameraToleranceRad, actorToleranceRad});
    if (verdict.gates.water.ok && verdict.gates.capsule.ok) break;
    await sleep(pollMs);
  } while (Date.now() < deadline);
  const evidence = {gates: verdict.gates, attempts: verdict.evidence, plan,
    facing: verdict.evidence.facing, interaction: null};
  if (!verdict.gates.water.ok || !verdict.gates.capsule.ok)
    return {ok: false, status: verdict.status, reason: verdict.reason, plan, evidence};
  if (!verdict.gates.facing.ok && typeof alignFacing === 'function') {
    let aligned = null;
    try {
      aligned = await alignFacing({targetId, target: stand.target, facePoint: plan.facePoint, expectedScene});
    } catch (error) { aligned = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    evidence.facingAlign = aligned ? {ok: aligned.ok === true, reason: aligned.reason ?? null} : null;
    if (!aligned?.ok) return {ok: false, status: 'data-precondition', reason: 'tp-gate-facing-unverified', plan, evidence};
  } else if (!verdict.gates.facing.ok) {
    return {ok: false, status: 'data-precondition', reason: 'tp-gate-facing-unverified', plan, evidence};
  }
  if (requireInteraction) {
    let ui = null;
    try { ui = typeof readUi === 'function' ? await readUi() : null; } catch { ui = null; }
    const interaction = verifyTpInteraction({stand, ui, targetId});
    evidence.interaction = {ok: interaction.ok === true, reasons: interaction.reasons ?? []};
    if (!interaction.ok) return {ok: false, status: 'data-precondition', reason: 'tp-gate-interaction-unverified', plan, evidence};
  }
  await record({event: 'tp-gate-verified', targetId, point: plan.point, gates: verdict.gates});
  return {ok: true, status: 'verified', reason: null, plan, evidence};
}
