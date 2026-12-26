/**
 * Android NPC face-action stage (flows layer, dependency-injected).
 *
 * Common interface shared by `android/specs/ROW-012-014.spec.mjs` and the
 * standalone `android/scripts/face-verify.mjs` entry. It owns no device,
 * socket, forward or connection: the caller injects a read-only QA raw reader,
 * a read-only CDP touch-surface observer, a real drag/release touch channel,
 * monotonic clock and evidence recorder under one lease. The stage probes the
 * right-half blank surface, chooses a proven clear drag region, normalizes live
 * QA samples with `device/face-adapter.mjs`, runs `flows/face-action.mjs`, and
 * returns a canonical status/reason plus surface/flow evidence. It never writes
 * game state, clicks UI, guesses coordinates or relaxes tolerances.
 */
import {buildFaceTouchSurfaceExpression, buildFaceRegionCandidates, chooseSafeDragRegion,
  buildFaceReadSample} from '../device/face-adapter.mjs';
import {faceToTarget} from './face-action.mjs';

/** Maximum physical pixels probed on each side of a candidate safe region. */
export const FACE_STAGE_MAX_STEP_PX = 150;
/** Maximum surface candidates per probe (4 hit points each, within the 32-point expression bound). */
export const FACE_STAGE_MAX_CANDIDATES = 8;
/** Default real-device facing policy (tolerances stay at face-action defaults 0.08/0.2 rad). */
export const FACE_STAGE_OPTIONS = Object.freeze({
  maxAgeMs: 2500,
  readTransportUpperMs: 300,
  readTimeoutMs: 2000,
  recordTimeoutMs: 1500,
  dragTimeoutMs: 1500,
  dragDurationMs: 80,
  maxSteps: 8,
  maxTotalDragPx: 1000,
  maxStepPx: FACE_STAGE_MAX_STEP_PX,
  maxDurationMs: 20000,
  releaseTimeoutMs: 1500,
});

const CANONICAL_REASON = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/;
const SURFACE_REASON = Object.freeze({
  'face-surface-unavailable': 'oracle-invalid: face-surface-unavailable',
  'face-surface-viewport-unverified': 'oracle-invalid: face-viewport-unverified',
  'face-safe-region-unavailable': 'oracle-invalid: face-safe-region-unavailable',
});

/** Throw a canonical `<kind>: <code>` error, preserving canonical messages and mapping bare causes. */
export function normalizeFaceStageError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (CANONICAL_REASON.test(message)) return error;
  const mapped = SURFACE_REASON[message];
  return new Error(mapped ?? fallback);
}

/** Extract the reason kind before the colon (`oracle-invalid`, `env-block`, ...), else `failed`. */
export function faceStageStatusFromReason(reason) {
  return CANONICAL_REASON.test(typeof reason === 'string' ? reason : '')
    ? reason.slice(0, reason.indexOf(':')) : 'failed';
}

/**
 * Build bounded surface candidates and their CSS hit-test points (pure).
 * Physical candidate regions come from `buildFaceRegionCandidates`; each probe
 * point is converted to CSS pixels with the viewport DPR so the read-only CDP
 * expression can call `elementFromPoint` without guessing layout.
 * @returns {{ok:boolean, candidates:Array, points:Array, dpr:number, maxStepPx:number}}
 */
export function buildFaceSurfaceProbe({screen, dpr, maxStepPx = FACE_STAGE_MAX_STEP_PX,
  maxCandidates = FACE_STAGE_MAX_CANDIDATES} = {}) {
  if (!screen || !Number.isSafeInteger(screen.widthPx) || !Number.isSafeInteger(screen.heightPx) ||
      screen.widthPx <= 0 || screen.heightPx <= 0 || screen.widthPx <= screen.heightPx ||
      !Number.isFinite(dpr) || dpr <= 0 || !Number.isFinite(maxStepPx) || maxStepPx <= 0 ||
      !Number.isSafeInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > FACE_STAGE_MAX_CANDIDATES)
    throw new Error('env-block: face-stage-arguments-invalid');
  const candidates = buildFaceRegionCandidates({screen, maxStepPx: Math.ceil(maxStepPx)})
    .slice(0, maxCandidates);
  const points = [];
  for (const candidate of candidates) {
    for (const point of candidate.points) {
      points.push({
        label: point.label,
        x: Math.round(point.px / dpr), y: Math.round(point.py / dpr),
        px: point.px, py: point.py,
      });
    }
  }
  return {ok: true, candidates, points, dpr, maxStepPx};
}

/**
 * Evaluate one read-only surface observation and select the first clear
 * right-half region. Viewport physical dimensions must match the calibrated
 * screen; any blocked probe skips that candidate; no clear candidate fails
 * closed as `oracle-invalid: face-safe-region-unavailable`. Pure.
 */
export function evaluateFaceSurface({surface, screen, dpr, maxStepPx = FACE_STAGE_MAX_STEP_PX,
  candidates = null, points = null} = {}) {
  if (!surface || surface.ok !== true)
    return {ok: false, reason: 'oracle-invalid: face-surface-unavailable', region: null, probe: null,
      viewport: null, origin: null, controlCount: 0};
  const probe = candidates && points ? {candidates, points}
    : buildFaceSurfaceProbe({screen, dpr, maxStepPx});
  const vp = surface.viewport ?? {};
  const physicalOk = Math.round((Number(vp.cssW) || 0) * (Number(vp.dpr) || 0)) === screen.widthPx &&
    Math.round((Number(vp.cssH) || 0) * (Number(vp.dpr) || 0)) === screen.heightPx &&
    Number(vp.dpr) === dpr;
  const choose = chooseSafeDragRegion({
    surface, candidates: probe.candidates, screen, maxStepPx: Math.ceil(maxStepPx),
  });
  if (!choose.ok) {
    const reason = SURFACE_REASON[choose.reason] ?? 'oracle-invalid: face-safe-region-unavailable';
    return {ok: false, reason, region: null, probe: null,
      viewport: vp.cssW && vp.cssH && vp.dpr ? {cssW: vp.cssW, cssH: vp.cssH, dpr: vp.dpr} : null,
      origin: typeof surface.origin === 'string' ? surface.origin : null,
      controlCount: Array.isArray(surface.controls) ? surface.controls.length : 0};
  }
  if (!physicalOk) {
    return {ok: false, reason: 'oracle-invalid: face-viewport-unverified', region: null, probe: null,
      viewport: {cssW: vp.cssW, cssH: vp.cssH, dpr: vp.dpr}, origin: typeof surface.origin === 'string' ? surface.origin : null,
      controlCount: Array.isArray(surface.controls) ? surface.controls.length : 0};
  }
  return {
    ok: true, reason: null,
    region: {...choose.region},
    probe: choose.probe,
    viewport: {cssW: vp.cssW, cssH: vp.cssH, dpr: vp.dpr,
      widthPx: screen.widthPx, heightPx: screen.heightPx},
    origin: typeof surface.origin === 'string' ? surface.origin : null,
    controlCount: Array.isArray(surface.controls) ? surface.controls.length : 0,
    controls: Array.isArray(surface.controls) ? surface.controls.slice(0, 40) : [],
  };
}

/**
 * Run the complete real-device facing stage over injected adapters.
 *
 * Required: `readRaw({signal,phase})` returns `{rawHost,rawStatus,rawStand}`;
 * `observeSurface({expression,points,candidates,screen,maxStepPx,signal})`
 * returns the read-only CDP observation; `touch` exposes real `drag(spec,{signal})`
 * and `release()`; `clock()` is monotonic ms; `record(event)` persists sanitized
 * evidence. Optional `onRead(entry)` receives each normalized read for evidence;
 * `onState('face-verified'|'face-failed', context)` fires after the flow.
 * Returns `{ok,status,reason,surface,options,flow,firstSample,reads}`. Surface
 * selection failures return `ok:false` without any touch call; argument/read/
 * observe/hook failures throw canonical errors.
 */
export async function runFaceActionStage({
  readRaw, observeSurface, touch, clock, record, onRead = null, onState = null,
  screen, expectedOpenid, environmentVerified = false, signal,
  options = {}, maxStepPx = FACE_STAGE_MAX_STEP_PX,
  transportUpperMs = FACE_STAGE_OPTIONS.readTransportUpperMs,
  targetId = 'tattooist',
} = {}) {
  if (typeof readRaw !== 'function' || typeof observeSurface !== 'function' ||
      !touch || typeof touch.drag !== 'function' || typeof touch.release !== 'function' ||
      typeof clock !== 'function' || typeof record !== 'function' ||
      typeof expectedOpenid !== 'string' || !expectedOpenid ||
      typeof targetId !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(targetId) ||
      !screen || !Number.isSafeInteger(screen.widthPx) || !Number.isSafeInteger(screen.heightPx) ||
      screen.widthPx <= 0 || screen.heightPx <= 0 || screen.widthPx <= screen.heightPx ||
      !Number.isFinite(transportUpperMs) || transportUpperMs <= 0)
    throw new Error('env-block: face-stage-arguments-invalid');
  if (onRead !== null && typeof onRead !== 'function')
    throw new Error('env-block: face-stage-arguments-invalid');
  if (onState !== null && typeof onState !== 'function')
    throw new Error('env-block: face-stage-arguments-invalid');
  const stepPx = Number.isFinite(options?.maxStepPx) ? options.maxStepPx : maxStepPx;
  if (!Number.isFinite(stepPx) || stepPx <= 0)
    throw new Error('env-block: face-stage-arguments-invalid');
  const resolvedOptions = {...FACE_STAGE_OPTIONS, ...options, maxStepPx: Math.ceil(stepPx)};

  let initialRaw;
  try { initialRaw = await readRaw({signal, phase: 'surface', targetId}); }
  catch (error) { throw normalizeFaceStageError(error, 'oracle-invalid: face-read-unavailable'); }
  const rawVp = initialRaw?.rawStatus?.host?.viewport;
  if (!rawVp || !Number.isFinite(rawVp.cssW) || !Number.isFinite(rawVp.cssH) || !Number.isFinite(rawVp.dpr) ||
      rawVp.cssW <= 0 || rawVp.cssH <= 0 || rawVp.dpr <= 0)
    throw new Error('oracle-invalid: face-viewport-unverified');
  let probe;
  try { probe = buildFaceSurfaceProbe({screen, dpr: rawVp.dpr, maxStepPx: stepPx}); }
  catch (error) { throw normalizeFaceStageError(error, 'env-block: face-stage-arguments-invalid'); }
  let surface;
  try {
    surface = await observeSurface({
      expression: buildFaceTouchSurfaceExpression(probe.points),
      points: probe.points, candidates: probe.candidates, screen, maxStepPx: probe.maxStepPx, signal,
    });
  } catch (error) {
    throw normalizeFaceStageError(error, 'env-block: face-surface-observe-failed');
  }
  const evaluated = evaluateFaceSurface({
    surface, screen, dpr: rawVp.dpr, maxStepPx: probe.maxStepPx,
    candidates: probe.candidates, points: probe.points,
  });
  if (!evaluated.ok) {
    return {ok: false, status: faceStageStatusFromReason(evaluated.reason),
      reason: evaluated.reason, surface: null,
      surfaceEvaluation: {reason: evaluated.reason, viewport: evaluated.viewport,
        origin: evaluated.origin, controlCount: evaluated.controlCount},
      options: resolvedOptions, flow: null, firstSample: null, reads: 0};
  }
  const surfaceEvidence = {
    ok: true, origin: evaluated.origin, viewport: evaluated.viewport,
    region: evaluated.region, probe: evaluated.probe,
    probePointCount: probe.points.length, controlCount: evaluated.controlCount,
    controls: evaluated.controls,
  };
  try {
    await record({type: 'face-stage-surface', status: 'selected', origin: evaluated.origin,
      viewport: evaluated.viewport, region: evaluated.region,
      probePointCount: probe.points.length, controlCount: evaluated.controlCount});
  } catch (error) { throw normalizeFaceStageError(error, 'env-block: face-stage-record-failed'); }

  let seq = 0, lastSampleMono = 0, firstSample = null;
  const read = async () => {
    const started = clock();
    if (!Number.isFinite(started)) throw new Error('oracle-invalid: face-host-clock-invalid');
    let raw;
    try { raw = await readRaw({signal, phase: 'sample', targetId}); }
    catch (error) { throw normalizeFaceStageError(error, 'oracle-invalid: face-read-unavailable'); }
    const ended = clock();
    if (!Number.isFinite(ended)) throw new Error('oracle-invalid: face-host-clock-invalid');
    seq += 1;
    let sampleMonoMs = Math.floor(started);
    if (sampleMonoMs <= lastSampleMono) sampleMonoMs = lastSampleMono + 1;
    lastSampleMono = sampleMonoMs;
    const observedAtMonoMs = Math.max(sampleMonoMs, Math.ceil(ended + transportUpperMs));
    const sample = buildFaceReadSample({
      rawHost: raw?.rawHost ?? null, rawStatus: raw?.rawStatus ?? null, rawStand: raw?.rawStand ?? null,
      expectedOpenid, environmentVerified: environmentVerified === true,
      screen, safeDragRegion: evaluated.region,
      sampleSeq: seq, sampleMonoMs, observedAtMonoMs,
      targetId,
    });
    if (!firstSample) firstSample = sample;
    if (typeof onRead === 'function') {
      try {
        await onRead({sampleSeq: seq, sampleMonoMs, observedAtMonoMs,
          readDurationMs: Math.round((ended - started) * 1000) / 1000, sample});
      } catch (error) { throw normalizeFaceStageError(error, 'env-block: face-stage-read-log-failed'); }
    }
    return sample;
  };
  const flow = await faceToTarget({
    read, touch, clock, record, options: resolvedOptions, signal,
  });
  if (typeof onState === 'function') {
    try { await onState(flow.ok === true ? 'face-verified' : 'face-failed', {surface: surfaceEvidence, flow}); }
    catch (error) { throw normalizeFaceStageError(error, 'env-block: face-stage-hook-failed'); }
  }
  return {
    ok: flow.ok === true,
    status: flow.ok === true ? 'facing-verified' : 'failed',
    reason: flow.ok === true ? null : (flow.reason ?? 'oracle-invalid: face-action-unverified'),
    targetId,
    surface: surfaceEvidence,
    options: resolvedOptions,
    flow,
    firstSample,
    reads: seq,
  };
}
