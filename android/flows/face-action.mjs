/*
 * Android NPC facing action flow (flows layer, injectable).
 *
 * Faces one NPC target using bounded camera drags and a final body-yaw check.
 * Every side effect is injected (`read`, `touch`, `clock`, `record`), so this
 * module never reads the game, writes game state, or sends a real touch itself.
 *
 * Remote/device evidence is deliberately strict:
 *  - One session/actor/scene binding and live reach are preconditions.
 *  - Sample sequence, device sample clock and observation clock must be fresh,
 *    monotonic, and within the unified age upper bound. The bound includes the
 *    device-side age, the measured host read window, host scheduling/record
 *    wait, and a configured transport upper bound. If any part is unknowable,
 *    the flow fails closed.
 *  - Camera yaw must be an explicit camera-only source. The current product
 *    `resolveCam` silently falls back to body yaw, so there is no real Android
 *    adapter that can prove this yet. A mocked label is not device evidence and
 *    production wiring stays blocked.
 *  - External cancellation is merged into in-flight drags. A drag that has not
 *    settled after abort/timeout is latched unresolved: release is only a
 *    safety UP and cannot prevent a late DOWN/MOVE.
 *  - Every policy bound is finite and positive/non-negative as appropriate.
 */
import {createHash} from 'node:crypto';
import {evaluateFacing, chooseFacingDrag} from './face-geometry.mjs';

const wrap = value => Math.atan2(Math.sin(value), Math.cos(value));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeInt = value => Number.isSafeInteger(value) && value >= 0;

export const DEFAULT_FACE_OPTIONS = Object.freeze({
  cameraToleranceRad: 0.08,
  actorToleranceRad: 0.2,
  minTargetDistanceM: 0.05,
  maxAgeMs: 1250,
  readTransportUpperMs: 200,
  maxSteps: 6,
  maxTotalDragPx: 320,
  maxDurationMs: 8000,
  calibrationDragPx: 40,
  maxStepPx: 100,
  dragTimeoutMs: 500,
  dragSettleGraceMs: 1000,
  dragDurationMs: 60,
  settleMs: 0,
  readTimeoutMs: 1500,
  recordTimeoutMs: 1500,
  releaseTimeoutMs: 1500,
  targetMoveToleranceM: 0.5,
  minGainYawRad: 0.01,
  minGainRadPerPx: 0.0001,
  directionMinRad: 0.002,
  minRemainingDragPx: 2,
});

const REASON = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z-]+$/;

const OPTION_RULES = Object.freeze({
  cameraToleranceRad: 'positive',
  actorToleranceRad: 'positive',
  minTargetDistanceM: 'positive',
  maxAgeMs: 'positive',
  readTransportUpperMs: 'positive',
  maxSteps: 'positiveInteger',
  maxTotalDragPx: 'positive',
  maxDurationMs: 'positive',
  calibrationDragPx: 'positive',
  maxStepPx: 'positive',
  dragTimeoutMs: 'positive',
  dragSettleGraceMs: 'positive',
  dragDurationMs: 'positive',
  settleMs: 'nonNegative',
  readTimeoutMs: 'positive',
  recordTimeoutMs: 'positive',
  releaseTimeoutMs: 'positive',
  targetMoveToleranceM: 'positive',
  minGainYawRad: 'positive',
  minGainRadPerPx: 'positive',
  directionMinRad: 'positive',
  minRemainingDragPx: 'positive',
});

// Generous upper limits keep every policy finite and prevent an accidental
// unbounded timeout or drag budget from weakening the flow.
const OPTION_UPPER = Object.freeze({
  maxAgeMs: 60000, readTransportUpperMs: 60000, maxSteps: 1000, maxTotalDragPx: 1000000,
  maxDurationMs: 600000, calibrationDragPx: 100000, maxStepPx: 100000,
  dragTimeoutMs: 600000, dragSettleGraceMs: 600000, dragDurationMs: 600000,
  settleMs: 600000, readTimeoutMs: 600000, recordTimeoutMs: 600000, releaseTimeoutMs: 600000,
});

function reasonOf(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  return REASON.test(message) ? message : 'oracle-invalid: face-internal-error';
}

function mapGeometryError(error) {
  const message = error?.message;
  const mapped = {
    'face-target-too-close': 'data-precondition: face-target-too-close',
    'face-geometry-invalid': 'oracle-invalid: face-geometry-invalid',
    'face-drag-calibration-unavailable': 'oracle-invalid: face-gain-invalid',
    'face-drag-arguments-invalid': 'env-block: face-drag-arguments-invalid',
  };
  if (message && mapped[message]) return new Error(mapped[message]);
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Validate every policy bound is present, finite, and positive/non-negative as
 * required. Integer-like limits must be safe integers. An invalid policy fails
 * the whole flow closed rather than silently weakening a budget.
 * @param {Object} o resolved options
 */
export function validateFaceOptions(o) {
  const bad = [];
  if (!o || typeof o !== 'object') throw new Error('env-block: face-options-invalid:missing');
  for (const [key, rule] of Object.entries(OPTION_RULES)) {
    if (!Object.prototype.hasOwnProperty.call(o, key)) { bad.push(key + ':missing'); continue; }
    const value = o[key];
    if (rule === 'positiveInteger') {
      if (!Number.isSafeInteger(value) || value <= 0) bad.push(key + ':positive-integer');
    } else if (!Number.isFinite(value) || (rule === 'positive' ? value <= 0 : value < 0)) {
      bad.push(key + ':' + rule);
    }
    const upper = OPTION_UPPER[key];
    if (upper !== undefined && Number.isFinite(value) && value > upper) bad.push(key + ':upper-bound');
  }
  if (bad.length) throw new Error('env-block: face-options-invalid:' + bad.join(';'));
}

/** Bound any promise; the timer is always cleared once the promise settles. */
function bounded(promise, ms, reason) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (fn, value) => { if (finished) return; finished = true; clearTimeout(timer); fn(value); };
    const timer = setTimeout(() => finish(reject, new Error(reason)), ms);
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
  });
}

/** Bound a promise and promptly propagate an external abort without claiming the underlying stopped. */
function boundedAbortable(promise, ms, signal, timeoutReason, abortReason) {
  return new Promise((resolve, reject) => {
    let finished = false;
    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, new Error(abortReason));
    const timer = setTimeout(() => finish(reject, new Error(timeoutReason)), ms);
    if (signal?.aborted) { finish(reject, new Error(abortReason)); return; }
    signal?.addEventListener('abort', onAbort, {once:true});
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
  });
}

function hasSign(value) { return value < 0 ? -1 : value > 0 ? 1 : 0; }

function redactBinding(session) {
  return createHash('sha256').update(JSON.stringify([
    session.connectionId, session.sceneInstance, session.realm, session.epoch,
    session.actorId, session.sceneLocId, session.generationToken,
  ])).digest('hex').slice(0, 16);
}

function validRect(rect, screen) {
  if (!rect || ![rect.x, rect.y, rect.w, rect.h].every(Number.isSafeInteger)) return false;
  if (rect.w <= 0 || rect.h <= 0 || rect.x < 0 || rect.y < 0) return false;
  if (rect.x + rect.w > screen.widthPx || rect.y + rect.h > screen.heightPx) return false;
  if (rect.x < screen.widthPx / 2) return false;
  return true;
}

const BINDING_KEYS = ['connectionId', 'sceneInstance', 'realm', 'epoch', 'realmScene',
  'realmExposed', 'epochExposed', 'realmSceneExposed', 'actorId', 'sceneLocId', 'generationToken'];

function sameFaceBinding(a, b) {
  return BINDING_KEYS.every(key => a[key] === b[key]);
}

/**
 * Validate one injected face read and normalize it fail-closed.
 *
 * Realm/epoch/realmScene keys must be present (`*Exposed===true`); null values
 * are legal for the intro, and `realmEpoch===0` is legal per the QA protocol.
 * Device-side age is derived from monotonic sample/observation times here; the
 * caller adds the measured host window and transport bound before touch.
 * @param {Object} read
 * @param {{maxAgeMs?:number}} [opts]
 */
export function evaluateFaceRead(read, {maxAgeMs = DEFAULT_FACE_OPTIONS.maxAgeMs} = {}) {
  const bad = reason => { throw new Error(reason); };
  if (!read || read.ok !== true) bad('oracle-invalid: face-read-unavailable');
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) bad('env-block: face-arguments-invalid');

  const s = read.session ?? {};
  if (s.environment !== 'test' || s.deviceAccountAssociation !== 'verified' || s.sceneOwnership !== 'verified' ||
      typeof s.connectionId !== 'string' || !s.connectionId ||
      typeof s.sceneInstance !== 'string' || !s.sceneInstance ||
      !safeInt(s.actorId) ||
      typeof s.sceneLocId !== 'string' || !s.sceneLocId)
    bad('oracle-invalid: face-session-unverified');

  if (s.realmExposed !== true || s.epochExposed !== true || s.realmSceneExposed !== true)
    bad('oracle-invalid: face-realm-binding-missing');
  const realmOk = s.realm === null || typeof s.realm === 'string';
  const epochOk = s.epoch === null || (Number.isFinite(s.epoch) && s.epoch >= 0);
  const realmSceneOk = s.realmScene === null || typeof s.realmScene === 'string';
  if (!realmOk || !epochOk || !realmSceneOk) bad('oracle-invalid: face-realm-binding-invalid');

  if (read.reach !== 'reachable') bad('data-precondition: face-target-not-live-reachable');

  const p = read.player ?? {};
  if (!p || p.present !== true || p.alive !== true || ![p.x, p.z].every(Number.isFinite))
    bad('oracle-invalid: face-player-missing');

  const t = read.target ?? {};
  if (!t || t.present !== true || t.alive !== true || typeof t.id !== 'string' || !t.id || ![t.x, t.z].every(Number.isFinite))
    bad('oracle-invalid: face-target-missing');

  if (!Number.isFinite(read.cameraYawRad)) bad('oracle-invalid: face-camera-yaw-unavailable');
  // Camera provenance is accepted only from either (a) an explicit product
  // `camera` source marker, or (b) documented fallback exclusion: the product
  // resolveCam fallback always returns pitch 0, so a finite non-zero camera
  // pitch proves the real camera-angle branch produced this sample. A body yaw
  // must never satisfy this gate by label or value.
  const markedCamera = read.cameraYawSource === 'camera';
  const observedCamera = read.cameraYawSource === 'camera-observed' &&
    read.cameraSourceProof?.verified === true &&
    read.cameraSourceProof.method === 'nonzero-camera-pitch' &&
    Number.isFinite(read.cameraPitchRad) && Math.abs(read.cameraPitchRad) > 1e-4 &&
    read.cameraSourceProof.camPitch === read.cameraPitchRad &&
    read.cameraSourceProof.fallbackPitch === 0;
  if (!markedCamera && !observedCamera) bad('oracle-invalid: face-camera-yaw-source-unverified');

  const screen = read.screen ?? {};
  if (!safeInt(screen.widthPx) || screen.widthPx <= 0 ||
      !safeInt(screen.heightPx) || screen.heightPx <= 0 ||
      screen.widthPx <= screen.heightPx)
    bad('oracle-invalid: face-screen-unverified');

  if (!safeInt(read.sampleSeq) || !safeInt(read.sampleMonoMs) || !safeInt(read.observedAtMonoMs))
    bad('oracle-invalid: face-sample-clock-missing');
  if (read.observedAtMonoMs < read.sampleMonoMs) bad('oracle-invalid: face-sample-clock-backwards');
  const deviceAgeMsUpper = read.observedAtMonoMs - read.sampleMonoMs;
  if (deviceAgeMsUpper > maxAgeMs) bad('oracle-invalid: face-read-stale');

  return {
    ok: true,
    session: {
      connectionId: s.connectionId,
      sceneInstance: s.sceneInstance,
      realm: s.realm,
      epoch: s.epoch,
      realmScene: s.realmScene,
      realmExposed: true,
      epochExposed: true,
      realmSceneExposed: true,
      actorId: s.actorId,
      sceneLocId: s.sceneLocId,
      generationToken: typeof s.generationToken === 'string' && s.generationToken ? s.generationToken : null,
    },
    sampleSeq: read.sampleSeq,
    sampleMonoMs: read.sampleMonoMs,
    observedAtMonoMs: read.observedAtMonoMs,
    deviceAgeMsUpper,
    player: {x: p.x, z: p.z, present: true, alive: true},
    target: {
      id: t.id, x: t.x, z: t.z, present: true, alive: true,
      menuId: typeof t.menuId === 'string' && t.menuId ? t.menuId : null,
    },
    reach: read.reach,
    cameraYawRad: read.cameraYawRad,
    cameraYawSource: read.cameraYawSource,
    cameraPitchRad: Number.isFinite(read.cameraPitchRad) ? read.cameraPitchRad : null,
    cameraSourceProof: observedCamera ? {
      verified: true, method: 'nonzero-camera-pitch',
      camPitch: read.cameraPitchRad, fallbackPitch: 0,
    } : (markedCamera ? {verified: true, method: 'product-marked-camera'} : null),
    actorYawRad: Number.isFinite(read.actorYawRad) ? read.actorYawRad : null,
    screen: {widthPx: screen.widthPx, heightPx: screen.heightPx},
    safeDragRegion: validRect(read.safeDragRegion, screen) ? read.safeDragRegion : null,
    inHudMenu: read.inHudMenu === true,
    hudOptions: Array.isArray(read.hudOptions) ? read.hudOptions : null,
  };
}

function computeFacing(cur, options) {
  try {
    return evaluateFacing({
      player: cur.player,
      target: cur.target,
      cameraYawRad: cur.cameraYawRad,
      actorYawRad: cur.actorYawRad,
      cameraToleranceRad: options.cameraToleranceRad,
      actorToleranceRad: options.actorToleranceRad,
      minTargetDistanceM: options.minTargetDistanceM,
    });
  } catch (error) {
    throw mapGeometryError(error);
  }
}

function anchorInRegion(region, dxPx) {
  const x = dxPx >= 0 ? region.x : region.x + region.w - 1;
  const y = region.y + Math.floor(region.h / 2);
  return {x, y};
}

/**
 * Run one bounded drag with combined external+timeout abort and terminal-state
 * tracking. A timeout or external abort aborts the underlying operation and
 * waits a bounded grace period for settle. A late settle or still-unsettled
 * drag latches the channel as tainted: late DOWN/MOVE cannot be ruled out.
 */
async function runDrag(cur, dxPx, o, touch, signal) {
  const region = cur.safeDragRegion;
  if (!region || region.w < Math.abs(dxPx) + 2 || region.h < 2)
    return {ok:false, reason:'oracle-invalid: face-safe-region-unavailable', tainted:false};
  const anchor = anchorInRegion(region, dxPx);
  const spec = {x:anchor.x, y:anchor.y, dxPx, dyPx:0, durationMs:o.dragDurationMs};
  if (signal?.aborted) return {ok:false, reason:'input-invalid: face-aborted', tainted:false};

  const controller = new AbortController();
  let settled = false;
  let abortedByExternal = false;
  const onExternalAbort = () => { abortedByExternal = true; controller.abort(); };
  signal?.addEventListener('abort', onExternalAbort, {once:true});

  let promise;
  try {
    promise = Promise.resolve(touch.drag(spec, {signal: controller.signal}));
  } catch (error) {
    signal?.removeEventListener('abort', onExternalAbort);
    return {ok:false, reason:reasonOf(error), tainted:false};
  }
  const tracked = promise.then(value => { settled = true; return value; }, error => { settled = true; throw error; });

  const awaited = new Promise((resolve, reject) => {
    let finished = false;
    const finish = (fn, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, new Error('input-invalid: face-aborted'));
    const timer = setTimeout(() => finish(reject, new Error('input-invalid: face-drag-timeout')), o.dragTimeoutMs);
    if (signal?.aborted) { finish(reject, new Error('input-invalid: face-aborted')); return; }
    signal?.addEventListener('abort', onAbort, {once:true});
    tracked.then(value => finish(resolve, value), error => finish(reject, error));
  });

  try {
    const result = await awaited;
    signal?.removeEventListener('abort', onExternalAbort);
    if (result?.delivered !== true || result?.released !== true)
      return {ok:false, reason:'input-invalid: face-drag-unverified', tainted:false};
    return {ok:true, anchor, tainted:false};
  } catch (error) {
    signal?.removeEventListener('abort', onExternalAbort);
    if (!settled) {
      controller.abort();
      try {
        await bounded(tracked, o.dragSettleGraceMs, 'input-invalid: face-drag-unsettled');
        return {ok:false, reason: abortedByExternal ? 'input-invalid: face-aborted' : 'input-invalid: face-drag-cancelled-late', tainted:true};
      } catch {
        return {ok:false, reason: abortedByExternal ? 'input-invalid: face-aborted' : 'input-invalid: face-drag-unsettled', tainted:true};
      }
    }
    if (abortedByExternal) return {ok:false, reason:'input-invalid: face-aborted', tainted:true};
    return {ok:false, reason:reasonOf(error), tainted:false};
  }
}

/**
 * Face one NPC target with a bounded, calibration-gated camera drag loop and a
 * final body-yaw check. All I/O is injected. `primary` and `cleanup` errors are
 * kept distinct; `ok` is true only when facing is verified, evidence is clean,
 * release completed, and no touch channel is unresolved.
 */
export async function faceToTarget({read, touch, clock, record, options = {}, signal} = {}) {
  if (typeof read !== 'function' || !touch || typeof touch.drag !== 'function' ||
      typeof touch.release !== 'function' || typeof clock !== 'function' || typeof record !== 'function')
    throw new Error('env-block: face-arguments-invalid');

  const o = {...DEFAULT_FACE_OPTIONS, ...options, signal};
  validateFaceOptions(o);

  let lastHostMs = -Infinity;
  const nowHost = () => {
    const value = clock();
    if (!Number.isFinite(value)) throw new Error('oracle-invalid: face-host-clock-invalid');
    if (value < lastHostMs) throw new Error('oracle-invalid: face-host-clock-backwards');
    lastHostMs = value;
    return value;
  };

  const events = [];
  const started = nowHost();
  let steps = 0;
  let totalDragPx = 0;
  let gain = null;
  let calibration = null;
  // Live per-drag calibration used for step control; `calibration` keeps the
  // original calibration evidence for callers/tests.
  let dragCalibration = null;
  let baseSession = null;
  let baseTargetId = null;
  let bindingTag = null;
  let lastTarget = null;
  let cur = null;
  let facing = null;
  let prevRead = null;
  let lastReadHostMs = null;
  let lastReadInFlightMs = null;
  let touchTainted = false;
  let primary = null;
  const cleanup = {released:false, reason:null, evidenceError:null, unresolved:false};

  // Action-phase evidence recording is part of the primary flow: a failure
  // stops all future drags rather than continuing on missing evidence.
  const rec = async event => {
    const tagged = {...event, bindingTag};
    events.push({...tagged});
    await bounded(record(tagged), o.recordTimeoutMs, 'env-block: face-record-timeout');
  };

  // Read is both time-boxed and externally abortable. `inFlightMs` is measured
  // on the same host monotonic domain used for the pre-drag age gate.
  const readSample = async () => {
    if (signal?.aborted) throw new Error('input-invalid: face-aborted');
    const startHostMs = nowHost();
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, {once:true});
    let raw;
    try {
      raw = await boundedAbortable(read({signal: controller.signal}), o.readTimeoutMs, signal,
        'oracle-invalid: face-read-timeout', 'input-invalid: face-aborted');
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    const endHostMs = nowHost();
    return {raw, startHostMs, endHostMs, inFlightMs: endHostMs - startHostMs};
  };

  const assertSampleAge = (r, inFlightMs, endHostMs, staleReason = 'oracle-invalid: face-read-stale') => {
    const hostElapsedMs = nowHost() - endHostMs;
    const ageUpperMs = r.deviceAgeMsUpper + inFlightMs + hostElapsedMs + o.readTransportUpperMs;
    if (hostElapsedMs < 0 || ageUpperMs > o.maxAgeMs)
      throw new Error(staleReason);
    return ageUpperMs;
  };

  const rememberRead = (r, inFlightMs, endHostMs) => {
    prevRead = {sampleSeq:r.sampleSeq, sampleMonoMs:r.sampleMonoMs, observedAtMonoMs:r.observedAtMonoMs};
    lastReadHostMs = endHostMs;
    lastReadInFlightMs = inFlightMs;
  };

  const readFresh = async () => {
    if (signal?.aborted) throw new Error('input-invalid: face-aborted');
    const sample = await readSample();
    const next = evaluateFaceRead(sample.raw, {maxAgeMs:o.maxAgeMs});
    if (!sameFaceBinding(baseSession, next.session)) throw new Error('oracle-invalid: face-binding-changed');
    if (next.target.id !== baseTargetId) throw new Error('oracle-invalid: face-target-changed');
    if (prevRead) {
      if (next.sampleSeq <= prevRead.sampleSeq) throw new Error('oracle-invalid: face-read-seq-not-increasing');
      if (next.sampleMonoMs <= prevRead.sampleMonoMs) throw new Error('oracle-invalid: face-read-clock-not-increasing');
      if (next.observedAtMonoMs < prevRead.observedAtMonoMs) throw new Error('oracle-invalid: face-read-observation-backwards');
    }
    // A post-drag read used for calibration/success must also be fresh in the
    // unified domain, not merely device-age fresh.
    assertSampleAge(next, sample.inFlightMs, sample.endHostMs);
    rememberRead(next, sample.inFlightMs, sample.endHostMs);
    return next;
  };

  // Conservative unified age before any drag: device-side age + measured read
  // in-flight window + host elapsed since read completion + transport upper.
  const assertFreshForDrag = () => {
    if (!cur) throw new Error('oracle-invalid: face-read-unavailable');
    if (!sameFaceBinding(baseSession, cur.session)) throw new Error('oracle-invalid: face-binding-changed');
    if (cur.target.id !== baseTargetId) throw new Error('oracle-invalid: face-target-changed');
    if (cur.reach !== 'reachable') throw new Error('data-precondition: face-target-not-live-reachable');
    if (!cur.player.present || !cur.player.alive) throw new Error('oracle-invalid: face-player-missing');
    if (!cur.target.present || !cur.target.alive) throw new Error('oracle-invalid: face-target-missing');
    if (cur.screen.widthPx <= cur.screen.heightPx) throw new Error('oracle-invalid: face-screen-unverified');
    if (!validRect(cur.safeDragRegion, cur.screen)) throw new Error('oracle-invalid: face-safe-region-unavailable');
    if (!Number.isFinite(lastReadHostMs) || !Number.isFinite(lastReadInFlightMs))
      throw new Error('oracle-invalid: face-sample-clock-missing');
    assertSampleAge(cur, lastReadInFlightMs, lastReadHostMs, 'oracle-invalid: face-read-stale-before-drag');
  };

  try {
    const initial = await readSample();
    cur = evaluateFaceRead(initial.raw, {maxAgeMs:o.maxAgeMs});
    baseSession = cur.session;
    baseTargetId = cur.target.id;
    bindingTag = redactBinding(baseSession);
    assertSampleAge(cur, initial.inFlightMs, initial.endHostMs);
    rememberRead(cur, initial.inFlightMs, initial.endHostMs);
    lastTarget = {x:cur.target.x, z:cur.target.z};
    await rec({type:'face-start', targetId:baseTargetId, actorId:baseSession.actorId});

    while (true) {
      if (signal?.aborted) { primary = 'input-invalid: face-aborted'; break; }
      if (nowHost() - started > o.maxDurationMs) { primary = 'input-invalid: face-timeout'; break; }
      facing = computeFacing(cur, o);
      if (facing.cameraAligned) break;
      if (steps >= o.maxSteps) { primary = 'oracle-invalid: face-step-limit'; break; }

      const remainingPx = o.maxTotalDragPx - totalDragPx;
      if (remainingPx < o.minRemainingDragPx) { primary = 'oracle-invalid: face-total-drag-limit'; break; }

      let dxPx;
      if (!calibration) {
        dxPx = o.calibrationDragPx;
      } else {
        let chosen;
        try {
          chosen = chooseFacingDrag({
            cameraErrorRad:facing.cameraErrorRad,
            calibration:dragCalibration ?? calibration,
            maxStepPx:o.maxStepPx,
            toleranceRad:o.cameraToleranceRad,
          });
        } catch (error) {
          primary = reasonOf(mapGeometryError(error));
          break;
        }
        if (chosen.aligned) break;
        dxPx = chosen.dxPx;
      }
      dxPx = Math.max(-remainingPx, Math.min(remainingPx, dxPx));
      if (Math.abs(dxPx) < 1) { primary = 'oracle-invalid: face-total-drag-limit'; break; }

      try { assertFreshForDrag(); } catch (error) { primary = reasonOf(mapGeometryError(error)); break; }

      const prevCamYaw = cur.cameraYawRad;
      const drag = await runDrag(cur, dxPx, o, touch, signal);
      if (drag.tainted) touchTainted = true;
      if (!drag.ok) { primary = drag.reason; break; }
      steps += 1;
      totalDragPx += Math.abs(dxPx);
      await rec({type:'face-drag', step:steps, dxPx, anchor:drag.anchor});

      if (o.settleMs > 0) await sleep(o.settleMs);

      try { cur = await readFresh(); } catch (error) {
        primary = reasonOf(mapGeometryError(error));
        break;
      }

      if (Math.hypot(cur.target.x - lastTarget.x, cur.target.z - lastTarget.z) > o.targetMoveToleranceM) {
        await rec({type:'face-target-moved', from:{x:lastTarget.x, z:lastTarget.z}, to:{x:cur.target.x, z:cur.target.z}});
      }
      lastTarget = {x:cur.target.x, z:cur.target.z};

      if (!calibration) {
        const deltaYawRad = wrap(cur.cameraYawRad - prevCamYaw);
        if (!Number.isFinite(deltaYawRad) || Math.abs(deltaYawRad) < o.minGainYawRad) {
          primary = 'oracle-invalid: face-gain-invalid'; break;
        }
        const gainRadPerPx = deltaYawRad / dxPx;
        if (!Number.isFinite(gainRadPerPx) || Math.abs(gainRadPerPx) < o.minGainRadPerPx) {
          primary = 'oracle-invalid: face-gain-invalid'; break;
        }
        calibration = {dxPx, deltaYawRad};
        dragCalibration = calibration;
        gain = gainRadPerPx;
        await rec({type:'face-calibrate', dxPx, deltaYawRad, gainRadPerPx});
      } else {
        const observedDeltaYaw = wrap(cur.cameraYawRad - prevCamYaw);
        const predictedDeltaYaw = dxPx * gain;
        if (Math.abs(dxPx) >= 1 && Math.abs(predictedDeltaYaw) >= o.directionMinRad &&
            Math.abs(observedDeltaYaw) >= o.directionMinRad &&
            hasSign(observedDeltaYaw) !== hasSign(predictedDeltaYaw)) {
          await rec({type:'face-direction-reversed', observedDeltaYaw, predictedDeltaYaw, dxPx});
          primary = 'oracle-invalid: face-direction-reversed'; break;
        }
        // Adaptive gain: the small calibration drag can underestimate the live
        // drag gain (deadzone/settling), which makes fixed-gain steps alternate
        // ±maxStepPx and end in face-step-limit. Re-estimate from every
        // significant same-direction drag; chooseFacingDrag reads `calibration`.
        const observedGain = Math.abs(dxPx) >= 1 ? observedDeltaYaw / dxPx : NaN;
        if (Number.isFinite(observedGain) && Math.abs(observedDeltaYaw) >= o.directionMinRad &&
            Math.abs(observedGain) >= o.minGainRadPerPx) {
          dragCalibration = {dxPx, deltaYawRad: observedDeltaYaw};
          gain = observedGain;
          await rec({type:'face-calibrate', dxPx, deltaYawRad: observedDeltaYaw, gainRadPerPx: observedGain, adaptive: true});
        }
      }
    }
  } catch (error) {
    primary = reasonOf(mapGeometryError(error));
  }

  // Cleanup is independent and always attempted once, bounded, and recorded.
  // A tainted channel remains unresolved; release cannot prevent late DOWN/MOVE.
  try {
    const released = await bounded(touch.release(), o.releaseTimeoutMs, 'input-invalid: face-release-timeout');
    cleanup.released = released?.released === true;
    if (!cleanup.released && !cleanup.reason) cleanup.reason = 'input-invalid: face-release-unverified';
  } catch (error) {
    cleanup.released = false;
    cleanup.reason = reasonOf(error);
  }
  cleanup.unresolved = touchTainted;
  try { await rec({type:'face-release', released:cleanup.released, reason:cleanup.reason, unresolved:cleanup.unresolved}); }
  catch (error) { cleanup.evidenceError = reasonOf(error); }

  let reason = primary;
  if (!reason && facing) {
    if (facing.cameraAligned !== true) reason = 'oracle-invalid: face-camera-not-aligned';
    else if (facing.actorAligned === null) reason = 'oracle-invalid: face-actor-yaw-unavailable';
    else if (facing.actorAligned === false) reason = 'oracle-invalid: face-actor-not-aligned';
  }
  if (!reason && !cleanup.released) reason = cleanup.reason ?? 'input-invalid: face-cleanup-unverified';
  if (!reason && cleanup.evidenceError) reason = cleanup.evidenceError;
  if (cleanup.unresolved) reason = reason ?? 'input-invalid: face-touch-unresolved';

  const facingVerified = !primary && !cleanup.evidenceError && cleanup.released && !cleanup.unresolved &&
    facing?.cameraAligned === true && facing?.actorAligned === true;

  return {
    ok: facingVerified,
    reason: reason ?? null,
    primary: {reason: primary},
    cleanup: {released: cleanup.released, reason: cleanup.reason, evidenceError: cleanup.evidenceError, unresolved: cleanup.unresolved},
    facingVerified,
    cameraAligned: facing?.cameraAligned ?? false,
    actorAligned: facing?.actorAligned ?? null,
    desiredYawRad: facing?.desiredYawRad ?? null,
    cameraErrorRad: facing?.cameraErrorRad ?? null,
    actorErrorRad: facing?.actorErrorRad ?? null,
    distanceM: facing?.distanceM ?? null,
    finalCameraYawRad: cur?.cameraYawRad ?? null,
    finalActorYawRad: cur?.actorYawRad ?? null,
    gainRadPerPx: gain,
    calibration,
    adaptiveCalibration: dragCalibration,
    steps,
    totalDragPx,
    elapsedMs: Math.max(0, nowHost() - started),
    touchRequests: steps,
    reach: cur?.reach ?? null,
    inHudMenu: cur?.inHudMenu ?? null,
    menuId: cur?.target?.menuId ?? null,
    hudOptions: cur?.hudOptions ?? null,
    binding: {bindingTag, targetId:baseTargetId, actorId:baseSession?.actorId ?? null},
    events,
  };
}
