/**
 * ROW-012-014 preflight/walk gating helpers and screenshot evidence adapter.
 *
 * Layer: flows. Pure evaluators for login/reset/story-start/walk/cleanup
 * contracts plus a bounded, read-only screenshot capture helper. The helper
 * never writes raw screenshots into shared artifacts unless an injected
 * redactor verifies dynamic-watermark redaction; an explicit local-only
 * `rawDir` opt-in may persist unredacted debug frames under the caller's
 * private run directory while keeping status unverified (never gate-pass).
 * Otherwise it records missing/unverified metadata only. No device/session/lease ownership is
 * created here: callers own those resources and pass evidence in.
 */
import {execFileSync} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isPrisonStart} from './story-state.mjs';
import {sanitizeError, sanitizeReasonText} from '../framework/error-evidence.mjs';

const finite3 = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);

/**
 * Check that login used the API path and the shell identity was verified.
 * Returns {ok, reasons}; wrong account/unverified identity fails closed.
 */
export function evaluateSessionReadback({authStatus = null, identityStatus = null} = {}) {
  const reasons = [];
  if (!['reused', 'signed-in-api'].includes(authStatus)) reasons.push('login-not-api');
  if (identityStatus !== 'verified') reasons.push('identity-unverified');
  return {ok: reasons.length === 0, reasons};
}

/**
 * Validate that an Admin RESET_PRISON acknowledgement is followed by a fresh
 * profile/seat readback showing an intro-reset state and released seat.
 * ACK alone cannot pass: profile/seat fields must be present and consistent.
 */
export function evaluateResetReadback({ack = null, profile = null, seat = null} = {}) {
  const reasons = [];
  if (!ack?.ok || ack?.data?.prisonReset !== true) reasons.push('reset-not-acknowledged');
  if (!profile || typeof profile !== 'object') reasons.push('profile-not-read');
  else {
    if (typeof profile.hasName !== 'boolean') reasons.push('profile-name-unread');
    if (profile.aliasLocked === true) reasons.push('alias-locked');
    if (typeof profile.realm !== 'string' || profile.realm !== '') reasons.push('realm-not-empty');
    if (Number(profile.epoch) !== 0) reasons.push('epoch-not-zero');
    if (profile.prisonCleared !== false) reasons.push('prison-cleared-not-false');
  }
  if (!seat?.ok || !seat?.data || typeof seat.data.seated !== 'boolean') reasons.push('seat-not-read');
  else {
    if (seat.data.seated !== false) reasons.push('seat-still-held');
    if (seat.data.accountMatches !== true) reasons.push('seat-account-mismatch');
  }
  return {ok: reasons.length === 0, reasons, profile: profile ? {
    hasName: profile.hasName === true, aliasLocked: profile.aliasLocked ?? null,
    realm: profile.realm ?? null, epoch: Number(profile.epoch), prisonCleared: profile.prisonCleared ?? null,
    hasSentence: profile.hasSentence === true,
  } : null};
}

/**
 * Evaluate a QA story oracle read for the prison start gate. Missing/unusable
 * oracle fields are oracle-invalid (never treated as zero); a usable snapshot
 * that is not the prison start is data-precondition; only usable + prison start
 * verifies. Returns {ok, status, reason, state, reach}.
 */
export function evaluateStoryStart(oracle) {
  if (!oracle || oracle.usable !== true || !oracle.state) {
    return {ok: false, status: 'oracle-invalid', reason: sanitizeReasonText(oracle?.reason ?? 'oracle-invalid: story-oracle-unavailable'), state: null, reach: null};
  }
  let prisonStart;
  try {
    prisonStart = isPrisonStart(oracle.state);
  } catch (error) {
    return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: story-state-incomplete', state: null, reach: null, error: sanitizeError(error)};
  }
  if (!prisonStart) {
    return {ok: false, status: 'data-precondition', reason: 'data-precondition: story-start-not-zero', state: oracle.state, reach: oracle.reach ?? null};
  }
  return {ok: true, status: 'verified', reason: null, state: oracle.state, reach: oracle.reach ?? null};
}

/** Summarize raw walk events into bounded touch/input/neutral/cleanup evidence. */
export function summarizeWalkEvents(events = []) {
  const list = Array.isArray(events) ? events : [];
  const holds = list.filter(e => e?.event === 'hold-closed');
  const cleanup = list.filter(e => e?.event === 'resource-cleanup');
  const stickRequests = list.filter(e => e?.event === 'stick-requested').length;
  const stickUpdates = list.filter(e => e?.event === 'stick').length;
  const echoes = list.filter(e => e?.event === 'motion-observed' && e.inputAligned === true).length;
  const neutralSamples = list.filter(e => e?.event === 'segment-neutral' || e?.event === 'settling').length;
  // A failed attempt may leave release-unverified-on-failure before a bounded
  // route replan starts a new hold; only failure releases after the last
  // hold-closed describe the final unresolved touch state.
  let lastHoldIndex = -1;
  for (let i = 0; i < list.length; i++) if (list[i]?.event === 'hold-closed') lastHoldIndex = i;
  const releaseUnverifiedFailures = list.filter((e, i) =>
    e?.event === 'release-unverified-on-failure' && i > lastHoldIndex).length;
  const upWriteVerified = holds.filter(e => e.upWriteVerified === true).length;
  const upWriteUnverified = holds.filter(e => e.upWriteVerified !== true).length;
  const cleanupVerified = cleanup.length > 0 && cleanup.every(e => e.verified === true && e.settled === true);
  const status = releaseUnverifiedFailures > 0 || upWriteUnverified > 0 ? 'unverified'
    : neutralSamples >= 2 && upWriteVerified > 0 ? 'verified-neutral-samples'
    : upWriteVerified > 0 ? 'up-write-only' : 'not-attempted';
  return {
    status, stickRequests, stickUpdates, echoes, neutralSamples,
    holdClosed: holds.length, upWriteVerified, upWriteUnverified, releaseUnverifiedFailures,
    resourceCleanupEvents: cleanup.length, resourceCleanupVerified: cleanupVerified,
  };
}

/**
 * Validate one live QA navigation plan for the walk target: same-account /
 * connection / agent-generation / status binding, prison scene, matching
 * target, finite stand and at least a two-point route; only the documented
 * waypoint-height-missing blocker is tolerated (operator flat-plane mode).
 */
export function evaluateWalkPlan(plan, {expectedTarget = 'tattooist', requirePath = true} = {}) {
  const reasons = [];
  if (!plan || plan.binding?.accountMatch !== true || plan.binding?.connectionStable !== true ||
      plan.binding?.agentGenerationStable !== true || plan.binding?.statusReady !== true)
    reasons.push('binding-unverified');
  if (!plan || plan.scene !== 'prison') reasons.push('scene-unverified');
  if (!plan?.target || plan.target.id !== expectedTarget) reasons.push('target-unavailable');
  if (!finite3(plan?.stand?.xyz) || plan?.stand?.pathReachableFromPlayer !== true) reasons.push('stand-unavailable');
  if (requirePath) {
    const routePoints = plan?.path?.routePoints;
    if (!Array.isArray(routePoints) || routePoints.length < 2 ||
        routePoints.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.z)))
      reasons.push('path-unavailable');
    if (!Number.isFinite(plan?.path?.pathLength) || plan.path.pathLength <= 0) reasons.push('path-length-unverified');
  }
  // Once the player is at the stand point the live plan can legitimately have
  // zero/one waypoint; only the initial route requires a full path.
  const blockers = Array.isArray(plan?.blockers)
    ? plan.blockers.filter(x => x !== 'waypoint-height-missing' &&
        (requirePath || (x !== 'path-unavailable' && x !== 'path-length-unverified')))
    : [];
  if (blockers.length) reasons.push(`plan-${blockers[0]}`);
  if (!plan?.sceneToken) reasons.push('scene-token-unverified');
  return {ok: reasons.length === 0, reasons};
}

/**
 * Evaluate S2 walk evidence: arrived status, real input echo, UP write and
 * neutral samples, confirmed touch/motion cleanup, same-scene/account binding
 * in both plans, a fresh live `canInteractNow=true` reach at the unchanged
 * stand point, and arrival sample within the stand radius. Any missing field,
 * changed scene token, missing reach or failed cleanup fails closed.
 */
export function evaluateWalkStage({walk, events = [], initialPlan = null, livePlan = null, expectedTarget = 'tattooist', walkSceneToken = null, standToleranceM = 0.12, allowDynamicStand = false} = {}) {
  const reasons = [];
  if (typeof allowDynamicStand !== 'boolean') throw new Error('stand-policy-invalid');
  if (!Number.isFinite(standToleranceM) || standToleranceM < 0 || standToleranceM > 0.5) throw new Error('stand-tolerance-invalid');
  const planBinding = plan => Boolean(plan && plan.binding &&
    plan.binding.accountMatch === true && plan.binding.connectionStable === true &&
    plan.binding.agentGenerationStable === true && plan.binding.statusReady === true);
  if (!planBinding(initialPlan)) reasons.push('initial-binding-unverified');
  if (!planBinding(livePlan)) reasons.push('live-binding-unverified');
  const initialCheck = evaluateWalkPlan(initialPlan, {expectedTarget, requirePath: true});
  for (const r of initialCheck.reasons) reasons.push(`initial-${r}`);
  const liveCheck = evaluateWalkPlan(livePlan, {expectedTarget, requirePath: false});
  for (const r of liveCheck.reasons) reasons.push(`live-${r}`);
  if (initialPlan?.sceneToken && livePlan?.sceneToken && initialPlan.sceneToken !== livePlan.sceneToken)
    reasons.push('scene-token-changed');
  if (!initialPlan?.sceneToken || !livePlan?.sceneToken) reasons.push('scene-token-unverified');
  if (walk && (typeof walkSceneToken !== 'string' || !/^[a-f0-9]{32}$/.test(walkSceneToken)))
    reasons.push('walk-scene-token-unverified');
  else if (walkSceneToken && (initialPlan?.sceneToken !== walkSceneToken || livePlan?.sceneToken !== walkSceneToken))
    reasons.push('walk-scene-token-mismatch');
  if (allowDynamicStand) {
    // Multi-level targets (e.g. the boat dock): QA's walkStand / navFallback
    // recomputes a valid stand from the player's current position/component, so
    // the point can move between reads. Require the same target identity and a
    // reachable live stand still inside that target's interact radius.
    const finiteTarget = t => Boolean(t && typeof t.id === 'string' && t.id && finite3(t.xyz) &&
      Number.isFinite(t.radius) && t.radius > 0);
    const a = initialPlan?.target, b = livePlan?.target;
    const identityOk = finiteTarget(a) && finiteTarget(b) && a.id === b.id && a.id === expectedTarget &&
      Math.hypot(a.xyz[0] - b.xyz[0], a.xyz[1] - b.xyz[1], a.xyz[2] - b.xyz[2]) <= 0.1 &&
      Math.abs(a.radius - b.radius) <= 0.1;
    if (!identityOk) reasons.push('target-changed');
    const s = livePlan?.stand?.xyz;
    if (!identityOk || !finite3(s) || livePlan?.stand?.pathReachableFromPlayer !== true ||
        Math.hypot(s[0] - b.xyz[0], s[2] - b.xyz[2]) > b.radius + 0.25)
      reasons.push('stand-changed');
  } else if (Array.isArray(initialPlan?.stand?.xyz) && Array.isArray(livePlan?.stand?.xyz)) {
    const [ax, ay, az] = initialPlan.stand.xyz;
    const [bx, by, bz] = livePlan.stand.xyz;
    if ([ax, ay, az, bx, by, bz].every(Number.isFinite) &&
        Math.hypot(ax - bx, ay - by, az - bz) > standToleranceM) reasons.push('stand-changed');
  }
  if (initialPlan?.current && livePlan?.current &&
      !(initialPlan.current.xyz && livePlan.current.xyz)) reasons.push('current-unverified');

  const touch = summarizeWalkEvents(events);
  if (stickRequestsMissing(touch)) reasons.push('walk-input-missing');
  if (touch.echoes < 1) reasons.push('input-echo-unverified');
  if (touch.holdClosed < 1 || touch.upWriteVerified < 1) reasons.push('up-not-verified');
  if (touch.upWriteUnverified > 0 || touch.releaseUnverifiedFailures > 0) reasons.push('touch-release-unverified');
  if (touch.neutralSamples < 2) reasons.push('neutral-unverified');
  if (!touch.resourceCleanupVerified) reasons.push('walk-resource-cleanup-unverified');
  if (walk?.p0Verified !== true) reasons.push('motion-p0-unverified');
  if (walk?.status !== 'arrived-at-stand-point') reasons.push(`walk-${sanitizeReasonText(walk?.status ?? 'not-arrived')}`);
  if (walk?.yPolicy === 'operator-authorized-flat-plane' && !initialPlan?.blockers?.includes('waypoint-height-missing'))
    reasons.push('flat-plane-not-authorized-by-plan');

  const end = walk?.outcome?.end;
  let arrivalDistanceM = null;
  if (!end || !Number.isFinite(end.x) || !Number.isFinite(end.y) || !Number.isFinite(end.z)) {
    reasons.push('arrival-sample-unverified');
  } else if (finite3(livePlan?.stand?.xyz)) {
    // With a dynamic (multi-level) stand QA may pick a fresh valid stand after
    // arrival; verify arrival against the exact route target when available.
    const routeEnd = allowDynamicStand && Array.isArray(walk?.route?.points) ? walk.route.points.at(-1) : null;
    const stand = finite3(routeEnd) ? routeEnd : livePlan.stand.xyz;
    const dist = Math.hypot(end.x - stand[0], end.z - stand[2]);
    arrivalDistanceM = Number(dist.toFixed(3));
    if (dist > 1.2 || Math.abs(end.y - stand[1]) > 0.35) reasons.push('arrival-stand-mismatch');
  }

  const reachValue = livePlan?.current?.canInteractNow;
  const reach = reachValue === true ? 'reachable' : reachValue === false ? 'blocked' : 'unavailable';
  if (reach !== 'reachable') reasons.push(reach === 'unavailable' ? 'reach-missing' : 'reach-not-reachable');

  const uniqueReasons = [...new Set(reasons)];
  return {
    ok: uniqueReasons.length === 0,
    status: uniqueReasons.length === 0 ? 'passed' : 'failed',
    reasons: uniqueReasons,
    evidence: {
      walkStatus: walk?.status ?? null,
      yPolicy: walk?.yPolicy ?? null,
      p0Verified: walk?.p0Verified === true,
      stickP1Verified: walk?.stickP1Verified === true,
      routeReplans: Number.isSafeInteger(walk?.replanCount) ? walk.replanCount : null,
      targetId: expectedTarget,
      liveReach: reach,
      arrivalDistanceM,
      sceneTokenBound: Boolean(initialPlan?.sceneToken && livePlan?.sceneToken && initialPlan.sceneToken === livePlan.sceneToken &&
        (!walk || walkSceneToken === livePlan.sceneToken)),
      targetBinding: {initial: initialPlan?.target?.id ?? null, live: livePlan?.target?.id ?? null},
      stand: livePlan?.stand ? {xyz: livePlan.stand.xyz, source: livePlan.stand.source ?? null, pathReachableFromPlayer: livePlan.stand.pathReachableFromPlayer === true} : null,
      current: livePlan?.current ? {xyz: livePlan.current.xyz ?? null, canInteractNow: livePlan.current.canInteractNow === true, interactionBlockReason: livePlan.current.interactionBlockReason ?? null} : null,
      touch,
    },
  };
}

/** True when the walk produced no stick request (movement never started). */
function stickRequestsMissing(touch) {
  return !(touch.stickRequests >= 1 && touch.stickUpdates >= 1);
}

/**
 * Validate required screenshot evidence. A screenshot only passes when capture
 * succeeded (>1KB PNG), run/step/time/binding are recorded, and redaction is
 * explicitly verified. Missing/unverified redaction is never counted as pass.
 */
export function evaluateScreenshotEvidence({entries = [], required = ['00-scene-ready', '01-prison-start', '02-broker-arrival']} = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const reasons = [];
  const checked = [];
  for (const name of required) {
    const entry = list.find(e => e?.name === name) ?? null;
    if (!entry) { reasons.push(`screenshot-${name}-missing`); checked.push({name, status: 'missing', redaction: null}); continue; }
    let failure = null;
    if (entry.status !== 'verified') failure = entry.status === 'missing' ? 'missing' : 'unverified';
    else if (entry.redaction?.status !== 'verified' || entry.redaction?.verified !== true) failure = 'redaction-unverified';
    else if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 1024) failure = 'bytes-too-small';
    else if (typeof entry.runId !== 'string' || !entry.runId ||
        typeof entry.step !== 'string' || !entry.step ||
        typeof entry.capturedAt !== 'string' || !entry.capturedAt) failure = 'metadata-unverified';
    else if (entry.binding?.verified !== true) failure = 'binding-unverified';
    const verified = failure === null;
    if (!verified) reasons.push(`screenshot-${name}-${failure}`);
    checked.push({name, status: verified ? 'verified' : (entry.status === 'verified' ? 'unverified' : (entry.status ?? 'missing')),
      redaction: entry.redaction?.status ?? 'unverified', bytes: entry.bytes ?? null, file: verified ? entry.file ?? null : null});
  }
  const ok = reasons.length === 0;
  return {ok, status: ok ? 'verified' : (reasons.some(r => r.endsWith('-missing')) ? 'missing' : 'unverified'), reasons, entries: checked};
}

/**
 * Validate final cleanup and mandatory log gate. Requires verified touch
 * release, zero forwards before/after with successful queries, released local
 * lease, and a passing product-log gate. Any unverified item fails closed.
 */
export function evaluateCleanupGate({touchRelease = null, touchOpened = false, touchClosed = true, forwards = {}, leaseReleased = false, leaseRequired = true, productLogsGate = null, shellClosed = true, additionalFailures = []} = {}) {
  const reasons = [];
  if (!touchRelease) reasons.push('touch-release-unverified');
  else if (touchRelease.status === 'not-attempted') {
    if (touchOpened && touchClosed !== true) reasons.push('touch-resource-close-unverified');
  } else if (touchRelease.status !== 'verified-neutral-samples' ||
      touchRelease.upWriteUnverified !== 0 || touchRelease.releaseUnverifiedFailures !== 0 ||
      touchRelease.resourceCleanupVerified !== true) {
    reasons.push('touch-release-unverified');
  }
  if (touchOpened && touchClosed !== true) reasons.push('touch-resource-close-unverified');
  if (forwards?.beforeQueryOk !== true) reasons.push('forward-before-query-failed');
  else if (forwards?.beforeCount !== 0) reasons.push('forward-before-unknown');
  if (forwards?.afterQueryOk !== true) reasons.push('forward-after-query-failed');
  else if (forwards?.afterCount !== 0) reasons.push('forward-after-not-zero');
  if (leaseRequired && leaseReleased !== true) reasons.push('lease-not-released');
  if (!productLogsGate || productLogsGate.ok !== true)
    reasons.push(`product-log-${productLogsGate?.status ?? 'gate-missing'}`);
  if (shellClosed !== true) reasons.push('shell-connection-cleanup-unverified');
  for (const failure of Array.isArray(additionalFailures) ? additionalFailures : []) {
    const safe = String(failure ?? '').replace(/[^a-z0-9-]/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    if (safe) reasons.push(`cleanup-${safe}`);
  }
  const uniqueReasons = [...new Set(reasons)];
  return {ok: uniqueReasons.length === 0, reasons: uniqueReasons};
}

/** Parse PNG signature and IHDR width/height; returns null for invalid buffers. */
export function parsePngHeader(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) return null;
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  return {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20)};
}

/**
 * Attempt one read-only screencap and return a bound, sanitized evidence entry.
 * Raw PNG bytes are never written to disk or returned in metadata. Without an
 * approved redactor (default) the entry is status 'unverified' with
 * redaction.status='unverified'; a redactor must verify and persist a redacted
 * file >1KB to produce status 'verified'. Capture failure is 'missing'.
 */
export async function captureScreenshotEvidence({adb, serial, name, step, runId, binding = null, capturedAt = new Date().toISOString(), capture = null, redactor = null, timeoutMs = 10000, rawDir = null} = {}) {
  const base = {
    name, step, runId, capturedAt,
    binding: {verified: binding?.verified === true, unityPid: Number.isSafeInteger(binding?.unityPid) ? binding.unityPid : null,
      sceneTokenBound: binding?.sceneTokenBound === true},
    bytes: 0, dimensions: null, file: null,
    redaction: {status: 'unverified', verified: false, reason: 'no-approved-redactor'},
    status: 'missing', reason: null,
  };
  if (!name || !step || !runId) return {...base, reason: 'arguments-invalid'};
  let buffer;
  try {
    buffer = capture ? await capture(name) : execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
      encoding: 'buffer', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    return {...base, reason: sanitizeError(error).message};
  }
  const png = parsePngHeader(buffer);
  if (!png || png.width < 1 || png.height < 1) return {...base, reason: 'invalid-png'};
  const out = {...base, bytes: Buffer.isBuffer(buffer) ? buffer.length : 0, dimensions: png};
  if (typeof redactor !== 'function') {
    const unverified = {...out, status: 'unverified', reason: 'watermark-redaction-not-verified'};
    if (typeof rawDir === 'string' && rawDir && Buffer.isBuffer(buffer)) {
      try {
        await mkdir(rawDir, {recursive: true});
        const filename = `${String(name).replace(/[^a-z0-9._-]/gi, '_')}.png`;
        const target = path.join(rawDir, filename);
        await writeFile(target, buffer, {flag: 'wx'});
        return {...unverified, file: `${path.basename(rawDir)}/${filename}`,
          redaction: {...unverified.redaction, localOnly: true}};
      } catch (error) {
        return {...unverified, reason: 'raw-local-save-failed', error: sanitizeReasonText(error?.code ?? error?.message ?? 'save-failed')};
      }
    }
    return unverified;
  }
  try {
    const redacted = await redactor({name, step, runId, buffer, dimensions: png, capturedAt});
    if (redacted?.redactionVerified !== true || typeof redacted?.path !== 'string' ||
        !Number.isSafeInteger(redacted?.bytes) || redacted.bytes < 1024)
      return {...out, status: 'unverified', redaction: {status: 'unverified', verified: false, reason: sanitizeReasonText(redacted?.reason ?? 'redactor-unverified')}, reason: 'watermark-redaction-not-verified'};
    return {...out, status: 'verified', bytes: redacted.bytes, file: redacted.path,
      redaction: {status: 'verified', verified: true, method: typeof redacted.method === 'string' ? redacted.method.slice(0, 80) : 'provider-verified'}};
  } catch (error) {
    return {...out, status: 'unverified', redaction: {status: 'unverified', verified: false, reason: 'redactor-failed'},
      reason: sanitizeError(error).message};
  }
}
