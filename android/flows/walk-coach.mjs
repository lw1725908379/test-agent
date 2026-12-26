/**
 * Closed-loop walk flow that drives the Unity player to a validated stand point.
 *
 * Layer: flows/ — reusable business flow called by walk-run / qa-walk-run scripts.
 * It consumes live QA motion samples (device monotonic clock, generation-bound),
 * projects them onto a pre-validated XZ route with per-segment floor height, and
 * drives a single-finger stick through the injected touch adapter.
 *
 * I/O ownership: no ADB or Unity-log reading happens here; freshness and identity
 * checks belong to the motion adapter. Touch commands go only through `touch`, and
 * journals go only through `record`. Every DOWN started here is released at most
 * once, on success and on every failure path.
 */

import { performance } from 'node:perf_hooks';
import { createWalkGeometry } from './walk-geometry.mjs';
import { resolveAndroidRunPolicy, WALK_HOLD_ABSOLUTE_MAX_MS, WALK_CLEANUP_ABSOLUTE_MAX_MS } from '../framework/runtime-policy.mjs';
import { heldReadBudget } from '../device/qa-motion.mjs';

// Horizontal XZ distance in metres; floor height is checked separately.
const horizontal = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
// Euclidean magnitude of a stick vector (right/forward components).
const magnitude = p => Math.hypot(p.right, p.forward);
// Stop definition: near-neutral stick input and low reported speed (m/s).
const neutral = s => magnitude(s.input) < 0.05 && s.speed < 0.22;
// stopMargin is in metres; deadlines are milliseconds.
const stopMargin = 0.35;
const DEFAULT_POLICY = resolveAndroidRunPolicy();

/**
 * Derive hold budgets from the reader's declared operations and framework
 * policy. Async mode counts a bounded cancellation grace period; sync mode
 * counts every synchronous ADB call as per-call timeout × declared calls. The
 * safety cap is policy-defined and can never be raised by recent measurements.
 * These are configuration-derived upper bounds, not wall-clock guarantees.
 */
export function deriveHoldBudgets(readerBudget, policy = DEFAULT_POLICY) {
  if (!readerBudget || readerBudget.source !== policy.source) throw new Error('walk-motion-budget-invalid');
  const mode = readerBudget.mode;
  if (mode !== 'async' && mode !== 'sync') throw new Error('walk-motion-budget-invalid');
  if (readerBudget.preCalls !== 1 || readerBudget.cleanupCalls !== 1) throw new Error('walk-motion-budget-invalid');
  const nums = [readerBudget.forwardHeldMs, readerBudget.abortGraceMs, readerBudget.forwardRemoveMs,
    policy.qa.sample.heldMs, policy.walk.transportMarginMs, policy.walk.releaseMs,
    policy.walk.hardLimitMs, policy.walk.minMarginMs, policy.walk.segmentBudgetMs, policy.walk.segmentMaxSteps,
    policy.walk.touchOpMs, policy.walk.journalOpMs, policy.walk.followHorizonMs, policy.walk.maxLookaheadM];
  if (!nums.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('walk-motion-budget-invalid');
  if (policy.walk.hardLimitMs > WALK_HOLD_ABSOLUTE_MAX_MS) throw new Error('walk-hold-budget-invalid');
  const holdDeadlineMs = policy.qa.sample.heldMs + policy.walk.transportMarginMs;
  if (policy.walk.segmentBudgetMs > holdDeadlineMs - policy.walk.minMarginMs ||
      policy.walk.segmentBudgetMs < policy.walk.touchOpMs + policy.walk.journalOpMs + policy.qa.sample.heldMs)
    throw new Error('walk-hold-budget-invalid');
  const syncBlockMs = mode === 'sync' ? (readerBudget.preCalls + readerBudget.cleanupCalls) * readerBudget.forwardHeldMs : 0;
  const abortGraceMs = mode === 'async' ? readerBudget.abortGraceMs : 0;
  const worstCaseHoldMs = holdDeadlineMs + syncBlockMs + abortGraceMs + policy.walk.releaseMs;
  return Object.freeze({
    source: policy.source,
    mode,
    holdDeadlineMs,
    segmentBudgetMs: policy.walk.segmentBudgetMs,
    segmentMaxSteps: policy.walk.segmentMaxSteps,
    touchOpMs: policy.walk.touchOpMs,
    journalOpMs: policy.walk.journalOpMs,
    readOpMs: policy.qa.sample.heldMs,
    followHorizonMs: policy.walk.followHorizonMs,
    maxLookaheadM: policy.walk.maxLookaheadM,
    syncBlockMs,
    abortGraceMs,
    releaseDeadlineMs: policy.walk.releaseMs,
    hardLimitMs: policy.walk.hardLimitMs,
    worstCaseHoldMs,
    worstCaseHoldMarginMs: policy.walk.hardLimitMs - worstCaseHoldMs,
    minWorstCaseMarginMs: policy.walk.minMarginMs,
  });
}

/**
 * Derive post-UP resource budgets separately from the hold budget. Normal
 * cleanup removes one owned forward and waits for tracked tasks; the uncertain
 * create path adds one bounded forward-list reconciliation. These steps are
 * sequential, but can run in parallel with neutral settle reads after UP has
 * been issued. The hard limit is a separate invariant and is never auto-raised.
 */
export function deriveResourceBudgets(readerBudget, policy = DEFAULT_POLICY) {
  if (!readerBudget || readerBudget.source !== policy.source) throw new Error('walk-motion-budget-invalid');
  const nums = [readerBudget.cleanupCalls, readerBudget.forwardRemoveMs, readerBudget.forwardListMs,
    policy.walk.cleanupSettleMs, policy.walk.cleanupHardLimitMs, policy.walk.minMarginMs];
  if (!nums.every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('walk-motion-budget-invalid');
  if (readerBudget.cleanupCalls !== 1) throw new Error('walk-motion-budget-invalid');
  if (policy.walk.cleanupHardLimitMs > WALK_CLEANUP_ABSOLUTE_MAX_MS) throw new Error('walk-cleanup-budget-invalid');
  const normalCleanupMs = readerBudget.cleanupCalls * readerBudget.forwardRemoveMs + policy.walk.cleanupSettleMs;
  const uncertainCleanupMs = normalCleanupMs + readerBudget.forwardListMs;
  const uncertainMarginMs = policy.walk.cleanupHardLimitMs - uncertainCleanupMs;
  if (uncertainCleanupMs > policy.walk.cleanupHardLimitMs ||
      uncertainMarginMs < policy.walk.minMarginMs)
    throw new Error('walk-cleanup-budget-invalid');
  return Object.freeze({
    source: policy.source,
    cleanupCalls: readerBudget.cleanupCalls,
    removeMs: readerBudget.forwardRemoveMs,
    listMs: readerBudget.forwardListMs,
    settleMs: policy.walk.cleanupSettleMs,
    normalCleanupMs,
    uncertainCleanupMs,
    hardLimitMs: policy.walk.cleanupHardLimitMs,
    normalMarginMs: policy.walk.cleanupHardLimitMs - normalCleanupMs,
    uncertainMarginMs,
    minMarginMs: policy.walk.minMarginMs,
  });
}

// Compatibility snapshots derived from the same framework policy and reader
// declaration used by a live QA reader; the flow itself uses motion.budget.
export const HOLD_BUDGETS = deriveHoldBudgets(heldReadBudget(DEFAULT_POLICY), DEFAULT_POLICY);
export const RESOURCE_BUDGETS = deriveResourceBudgets(heldReadBudget(DEFAULT_POLICY), DEFAULT_POLICY);
// Post-UP settlement uses the same bounded reader budget plus margin.
const settleDeadlineMs = HOLD_BUDGETS.holdDeadlineMs;

/**
 * Await a release write but cap it at releaseDeadlineMs.
 *
 * Returns true only when `promise` resolves; a rejection or timeout returns false
 * so callers can fail closed instead of assuming the finger is up. The timer is
 * cleared on every path; no retry is attempted here.
 */
async function boundedRelease(promise, deadlineMs = HOLD_BUDGETS.releaseDeadlineMs) {
  let timer;
  try {
    return await Promise.race([
      promise.then(() => true, () => false),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), deadlineMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Run a cleanup read/write with a hard 750 ms deadline.
 *
 * Used only on failure paths to obtain an optional sample or journal entry without
 * hanging teardown. A timeout rejects with 'walk-release-sample-timeout'; the timer
 * is always cleared so the run is not left with a pending handle.
 */
async function boundedFailureSample(read, deadlineMs = HOLD_BUDGETS.releaseDeadlineMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(read),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('walk-release-sample-timeout')), deadlineMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Run post-release reads/journaling with the QA reader's full sample budget plus
 * transport margin. Non-timeout errors pass through unchanged; a read that still
 * exceeds the bound is reported as 'walk-settle-timeout'.
 */
/**
 * Run an evidence write with a hard bound. A journal failure or hang returns
 * false instead of blocking the release path; callers record it as an error.
 */
async function boundedEvidence(work, deadlineMs = HOLD_BUDGETS.releaseDeadlineMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work).then(() => true, () => false),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), deadlineMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function boundedSettling(work, deadlineMs = settleDeadlineMs) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('walk-settle-timeout')), deadlineMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

/**
 * Read one post-UP neutral sample. The stick is already released, so a
 * transiently slow QA read (one window exceeding the hold deadline) is retried
 * with a fresh bounded attempt instead of failing the whole walk. Non-timeout
 * reader errors still propagate immediately.
 */
async function readSettlingSample(read, attempts = 2) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try { return await boundedSettling(read); }
    catch (error) {
      lastError = error;
      if (String(error?.message ?? '') !== 'walk-settle-timeout') throw error;
    }
  }
  throw lastError ?? new Error('walk-settle-timeout');
}

/**
 * Walk to a current stand point on a pre-validated route under closed-loop control.
 *
 * Path and target are bound to this scene before moving. The target is a current
 * stand point, not an NPC center and not permission to issue an interaction command.
 *
 * Args/context: `motion.readUnitySample` supplies live QA samples; `touch` owns the
 * single finger; `route` carries the [x,y,z] points plus radii/tolerances in metres
 * and speeds in m/s; `signal` aborts the run; `record` journals evidence events.
 *
 * Contracts enforced here: samples must match scene/map and display; progress and
 * stuck detection use the device-monotonic sample time `s.t` (ms), never wall time;
 * floor height is interpolated on the matching route segment, not the nearest XZ
 * point on another floor. The first stick command is capped to a low amplitude and
 * must be echoed as aligned input before following continues. Arrival requires an
 * observed release plus two fresh, neutral, in-range samples with increasing seq/t.
 *
 * Returns `{ status, progress, end }` on arrival; throws a stable `walk-*` error on
 * invalid route, binding/freshness loss, off-path, unobserved input, stuck or timeout.
 * `walk-off-path` and `walk-stuck` are recoverable only at the runner layer: this
 * function first releases its finger and never chooses a detour or retries itself.
 *
 * Side effects/cleanup: touch commands and journals are the only writes. On any
 * failure while the finger is down it issues one shared UP attempt and records an
 * unverified-release event; it never claims arrival from a completed write alone.
 */
export async function walkToStandPoint({ motion, touch, route, signal, record = () => {},
  orient = null, policy = DEFAULT_POLICY, now = () => performance.now() }) {
  if (orient !== null && typeof orient !== 'function') throw new Error('walk-orient-adapter-invalid');
  const budgets = deriveHoldBudgets(motion?.budget, policy);
  const resource = deriveResourceBudgets(motion?.budget, policy);
  if (budgets.worstCaseHoldMs > budgets.hardLimitMs ||
      budgets.worstCaseHoldMarginMs < budgets.minWorstCaseMarginMs)
    throw new Error('walk-hold-budget-invalid');
  if (resource.uncertainCleanupMs > resource.hardLimitMs ||
      resource.uncertainMarginMs < resource.minMarginMs)
    throw new Error('walk-cleanup-budget-invalid');
  const { scene, map, points, arrivalRadius, floorTolerance, startRadius, fullStickMps,
    maxMs = 20_000, stuckMs = 1500, inputAckMs = 800,
    startupProbeDistance = 0.45, startupProbeMagnitude = 0.35,
    orientThresholdRad = 0.35, orientMinRemainingM = 1.5,
    holdDeadlineMs = budgets.holdDeadlineMs,
    segmentMaxSteps = budgets.segmentMaxSteps,
    continuousSteps = 1 } = route;
  const segmentBudgetMs = route.segmentBudgetMs ?? Math.max(1, Math.min(budgets.segmentBudgetMs, holdDeadlineMs));
  const budgetScale = Math.min(1, holdDeadlineMs / budgets.holdDeadlineMs);
  const touchBudgetMs = route.touchBudgetMs ?? Math.max(1, Math.floor(budgets.touchOpMs * budgetScale));
  const journalBudgetMs = route.journalBudgetMs ?? Math.max(1, Math.floor(budgets.journalOpMs * budgetScale));
  const readBudgetMs = route.readBudgetMs ?? Math.max(1, Math.floor(budgets.readOpMs * budgetScale));
  const worstCaseWithRouteMs = holdDeadlineMs + budgets.syncBlockMs + budgets.abortGraceMs + budgets.releaseDeadlineMs;
  if (worstCaseWithRouteMs > budgets.hardLimitMs ||
      budgets.hardLimitMs - worstCaseWithRouteMs < budgets.minWorstCaseMarginMs)
    throw new Error('walk-hold-budget-invalid');
  if (!/^[a-f0-9]{32}$/.test(scene ?? '') || typeof map !== 'string' ||
      !Array.isArray(points) || points.length < 2 || points.length > 100 ||
      Array.from(points).some(p => !Array.isArray(p) || p.length !== 3 ||
        ![p[0],p[1],p[2]].every(Number.isFinite)) ||
      ![arrivalRadius, floorTolerance, startRadius, fullStickMps, maxMs, stuckMs,
        inputAckMs, startupProbeDistance, startupProbeMagnitude, holdDeadlineMs,
        segmentBudgetMs, segmentMaxSteps, continuousSteps, touchBudgetMs, journalBudgetMs, readBudgetMs,
        orientThresholdRad, orientMinRemainingM]
        .every(n => Number.isFinite(n) && n > 0) || !Number.isSafeInteger(segmentMaxSteps) ||
      !Number.isSafeInteger(continuousSteps) || continuousSteps < 1 || continuousSteps > segmentMaxSteps ||
      segmentBudgetMs < touchBudgetMs + journalBudgetMs + readBudgetMs ||
      floorTolerance > 1.2 || arrivalRadius > 2 || startRadius > 1.5 || maxMs > 120_000 ||
      stuckMs >= maxMs || inputAckMs > 2000 || startupProbeDistance > 1 || startupProbeMagnitude > 0.6 ||
      segmentMaxSteps > 10 || holdDeadlineMs > budgets.hardLimitMs)
    throw new Error('walk-invalid-route');
  const [first] = points;
  const [tx,ty,tz] = points.at(-1);
  const target = { x:tx, y:ty, z:tz };
  const suggest = createWalkGeometry(points.map(([x,,z]) => [x,z]));
  /**
   * Interpolate expected floor height at route distance `s` (metres along XZ path).
   *
   * Uses the matching route segment rather than the nearest XZ point so a route
   * crossing floors cannot be mistaken for a floor change. Pure vertical segments
   * are allowed only when height is unchanged; otherwise fails with
   * 'walk-vertical-segment'. Returns the final target height past the last point.
   */
  function routeHeight(s) {
    for (let i=1; i<points.length; i++) {
      const [x,y,z] = points[i-1];
      const [bx,by,bz] = points[i];
      const len = Math.hypot(bx-x,bz-z);
      if (len === 0) {
        if (by !== y) throw new Error('walk-vertical-segment');
        continue;
      }
      if (s <= len) return y + (by-y)*s/len;
      s -= len;
    }
    return ty;
  }
  routeHeight(Infinity); // Validate even segments after the starting position.
  const started = now();
  // Bind every sample to this run's scene/map and the touch device's display before use.
  const check = s => {
    if (s.scene !== scene || s.map !== map) throw new Error('walk-route-scene-mismatch');
    touch.assertDisplay(s.w, s.h);
    return s;
  };
  // Fetch one live QA sample and apply binding/display checks; abort via `signal`.
  const read = (readSignal = signal) => motion.readUnitySample({signal: readSignal}).then(check);
  // Arrival requires both XZ proximity and matching floor height (metres).
  const inArrival = s => horizontal(s, target) <= arrivalRadius && Math.abs(s.y - ty) <= floorTolerance;
  let held = false, released = false, releaseVerified = false, best = 0, lastS = 0, lastProgressAt = null;
  let confirmed = false, command, commandAt, commandSeq, commandAligned = false, s, releaseAttempt, hold = null, cleanupSettled = false;
  let segmentSteps = 0, segmentStartedAt = null, segmentStartSample = null, segmentEchoVerified = false;
  const results = { up:null, evidence:null, cleanup:null };
  /** Close the active hold session and return monotonic evidence without awaiting journal I/O. */
  function closeHoldSync(closeReason) {
    if (!hold) return null;
    const active = hold;
    hold = null;
    active.close();
    const meta = { closeReason, holdReason: active.reason() ?? closeReason,
      startedAt: active.startedAt, deadlineAt: active.deadlineAt,
      elapsedMs: Math.round(now() - active.startedAt), holdBudgetMs: active.deadlineMs };
    return meta;
  }
  // The watchdog, normal arrival and failure cleanup share one UP attempt. A
  // completed local write is not evidence that the game released the stick.
  const releaseOnce = () => releaseAttempt ??= (async () => {
    const meta = closeHoldSync('release-requested');
    let upWriteVerified = false;
    try {
      upWriteVerified = await boundedRelease(Promise.resolve().then(() => touch.releaseStick()), budgets.releaseDeadlineMs);
      results.up = { verified:upWriteVerified, meta, gameReleaseVerified:false };
    } catch (error) {
      results.up = { verified:false, meta, gameReleaseVerified:false, error:String(error?.message??error) };
    }
    let evidenceOk = true;
    if (meta) {
      try {
        evidenceOk = await boundedEvidence(() => record({ event:'hold-closed', ...meta,
          upWriteIssued:true, upWriteVerified, gameReleaseVerified:false }), budgets.releaseDeadlineMs);
        results.evidence = { verified:evidenceOk, event:'hold-closed',
          reason:evidenceOk?undefined:'walk-release-evidence-unavailable' };
      } catch (error) {
        evidenceOk = false;
        results.evidence = { verified:false, event:'hold-closed', error:String(error?.message??error) };
      }
    } else results.evidence = { verified:true, status:'not-applicable' };
    return { up:results.up, evidence:results.evidence };
  })();
  /** Require both local UP and hold-closed evidence without throwing out of releaseOnce. */
  async function releaseAndRequire() {
    const outcome = await releaseOnce();
    released = true;
    if (!outcome.up?.verified) throw new Error('walk-release-unverified');
    if (!outcome.evidence?.verified) throw new Error('walk-release-evidence-unavailable');
    return outcome;
  }
  /**
   * Start one continuous hold session at the first DOWN. Its monotonic deadline
   * is never reset by later stick, journal or read operations. The session signal
   * merges the caller's cancellation with the watchdog abort; either path stops
   * new work and starts the same single UP attempt.
   */
  function openHold() {
    if (hold) return hold;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let reason = null, rejectExpired;
    const expired = new Promise((_, reject) => { rejectExpired = reject; });
    expired.catch(() => {}); // It may expire between operations with no active race.
    const expire = next => {
      if (reason) return;
      reason = next;
      controller.abort(new Error(next));
      rejectExpired(new Error(next));
      releaseOnce();
    };
    const onOuterAbort = () => expire('walk-cancelled');
    signal?.addEventListener('abort', onOuterAbort, { once:true });
    const startedAt = now();
    const deadlineAt = startedAt + holdDeadlineMs;
    const timer = setTimeout(() => expire('walk-hold-timeout'), holdDeadlineMs);
    hold = { startedAt, deadlineAt, signal:combined, reason:() => reason, expired,
      close(){ clearTimeout(timer); signal?.removeEventListener('abort', onOuterAbort); } };
    return hold;
  }
  /**
   * Race one operation against the shared hold deadline. A Promise race only
   * stops waiting: the work receives the merged signal so ADB/fetch can cancel,
   * and a late result is never allowed to continue MOVE.
   */
  async function whileHeld(work) {
    const active = hold;
    if (!active) throw new Error('walk-hold-session-missing');
    if (active.signal.aborted) throw new Error(active.reason() ?? 'walk-cancelled');
    try { return await Promise.race([Promise.resolve().then(() => work({signal:active.signal})), active.expired]); }
    catch (error) { if (active.reason()) throw new Error(active.reason()); throw error; }
  }
  /**
   * Wait for tracked reader tasks and record their terminal states before a
   * successful or failed result is returned. Cleanup may run in parallel with
   * post-UP settle reads, but success requires both to be verified.
   */
  async function settleResourceCleanup(stage) {
    if (cleanupSettled) return;
    const tracker = motion.pendingTasks;
    if (!tracker?.settle) { cleanupSettled = true; return {verified:true,status:'not-applicable',records:[]}; }
    const started = now();
    let timer, settled = false;
    try {
      settled = await Promise.race([
        Promise.resolve().then(() => tracker.settle()).then(() => true, () => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), resource.uncertainCleanupMs); }),
      ]);
    } finally { clearTimeout(timer); }
    const records = typeof tracker.records === 'function' ? tracker.records() : [];
    const verified = settled && records.every(row => row.status !== 'pending' && row.status !== 'failed');
    await record({ event:'resource-cleanup', stage, verified, settled, records,
      elapsedMs:Math.round(now()-started), budgetMs:resource.uncertainCleanupMs });
    cleanupSettled = true;
    results.cleanup = { verified, settled, stage, records };
    if (!verified) throw new Error('walk-resource-cleanup-unverified');
    return results.cleanup;
  }
  /**
   * Confirm two fresh, advancing neutral samples after a segment UP. This is
   * not arrival proof: a segment may end anywhere on the route. Failure stops
   * the run before another DOWN is sent.
   */
  /** End the current segment with one UP and two fresh neutral samples. */
  async function endSegment(reason) {
    if (!hold || segmentSteps === 0) return false;
    const startSample = segmentStartSample;
    // Safe UP first, then decide whether this segment is valid. Neutral samples
    // or displacement never substitute for a fresh same-segment input echo.
    await releaseAndRequire();
    if (!segmentEchoVerified) throw new Error('walk-segment-echo-unverified');
    const neutralEnd = await confirmSegmentNeutral(s);
    s = neutralEnd;
    // Segment-neutral waiting is not control progress; restarting the stuck
    // clock here prevents inter-segment reads from being counted as stuck time.
    lastProgressAt = s.t;
    if (!startSample || horizontal(s, startSample) <= 0.05) throw new Error('walk-stuck');
    await record({ event:'segment-continued', reason, sample:s, progress:best, steps:segmentSteps });
    segmentSteps = 0;
    segmentStartedAt = null;
    releaseAttempt = null;
    released = false;
    hold = null;
    return true;
  }
  /**
   * Check the remaining segment time before an operation starts. If the next
   * operation cannot fit, release first and confirm neutral before continuing.
   */
  async function endSegmentIfNeeded(operationMs, label) {
    if (!hold || segmentSteps === 0 || segmentStartedAt === null) return false;
    // Continuous mode (opt-in): allow up to `continuousSteps` stick commands in
    // one DOWN session. `setStick` only sends MOVE while the point is held, so
    // consecutive steps are real continuous input — closer to human play and
    // fewer UP/neutral gaps. Still bounded by the hold deadline: if the next
    // operation cannot fit before the hard deadline, end the segment now.
    if (continuousSteps > 1) {
      if (segmentSteps >= continuousSteps) return endSegment('continuous-steps');
      if (now() - segmentStartedAt + operationMs <= holdDeadlineMs - budgets.minMarginMs) return false;
      return endSegment('budget-'+label);
    }
    if (now() - segmentStartedAt + operationMs <= segmentBudgetMs) return false;
    return endSegment('budget-'+label);
  }
  async function confirmSegmentNeutral(prior) {
    let last = prior, count = 0;
    while (count < 2) {
      const end = await readSettlingSample(read);
      if (![last.actor,last.seq,last.t,end.actor,end.seq,end.t].every(Number.isSafeInteger) ||
          end.actor !== last.actor || end.seq <= last.seq || end.t <= last.t || !neutral(end))
        throw new Error('walk-segment-neutral-unverified');
      await boundedSettling(() => record({ event:'segment-neutral', sample:end }), budgets.holdDeadlineMs);
      last = end; count++;
    }
    return last;
  }
  try {
    s = await read();
    await record({ event:'route', scene, map, points, arrivalRadius, floorTolerance, startRadius,
      fullStickMps, inputAckMs, holdDeadlineMs, budget:budgets, resource,
      policySource:budgets.source, worstCaseWithRouteMs,
      startupProbeDistance, startupProbeMagnitude });
    await record({ event:'start', sample:s });
    if (inArrival(s)) throw new Error('walk-already-at-target');
    if (horizontal(s, {x:first[0],z:first[2]}) > startRadius ||
        Math.abs(s.y-first[1]) > floorTolerance || !neutral(s)) throw new Error('walk-start-mismatch');
    walkLoop: while (now() - started < maxMs) {
      signal?.throwIfAborted();
      const computeStep = sample => {
        const baseStep = suggest(sample, lastS);
        let next = baseStep;
        if (baseStep.ok) {
          const latencyLookahead = Math.min(budgets.maxLookaheadM,
            Math.max(baseStep.lookahead, baseStep.targetSpeed * budgets.followHorizonMs / 1000));
          if (latencyLookahead > baseStep.lookahead + 0.05)
            next = suggest(sample, lastS, { lookaheadM: latencyLookahead });
        }
        return next;
      };
      let step = computeStep(s);
      if (!step.ok || step.distance > startRadius) throw new Error('walk-off-path');
      // Walk-facing: only between holds (finger up) rotate the camera toward the
      // lookahead travel direction when it is misaligned, then continue walking.
      if (orient && !hold && step.remaining >= orientMinRemainingM) {
        const headingErrorRad = Math.atan2(step.direction.right, step.direction.forward);
        if (Math.abs(headingErrorRad) > orientThresholdRad) {
          let oriented;
          try {
            oriented = await orient({ sample: s, target: { x: step.aim.x, z: step.aim.z },
              headingErrorRad, route, touch, record, signal });
          } catch (error) {
            throw error instanceof Error ? error : new Error('walk-orient-failed');
          }
          if (!oriented || oriented.ok !== true) {
            const reason = typeof oriented?.reason === 'string' ? oriented.reason : '';
            throw new Error(/^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/.test(reason)
              ? reason : 'walk-orient-failed');
          }
          const flow = oriented.flow ?? null;
          await record({ event: 'orient-completed', headingErrorRad: Number(headingErrorRad.toFixed(4)),
            target: { x: Number(step.aim.x.toFixed(3)), z: Number(step.aim.z.toFixed(3)) },
            steps: Number.isSafeInteger(flow?.steps) ? flow.steps : null,
            totalDragPx: Number.isFinite(flow?.totalDragPx) ? flow.totalDragPx : null,
            gainRadPerPx: Number.isFinite(flow?.gainRadPerPx) ? flow.gainRadPerPx : null,
            finalCameraYawRad: Number.isFinite(flow?.finalCameraYawRad) ? flow.finalCameraYawRad : null,
            finalActorYawRad: Number.isFinite(flow?.finalActorYawRad) ? flow.finalActorYawRad : null });
          s = await read();
          lastProgressAt = s.t;
          step = computeStep(s);
          if (!step.ok || step.distance > startRadius) throw new Error('walk-off-path');
        }
      }
      if (route.ignoreIntermediateHeight !== true && Math.abs(s.y - routeHeight(step.s)) > floorTolerance) throw new Error('walk-floor-mismatch');
      if (step.s > best + 0.1) { best = step.s; lastProgressAt = s.t; }
      if (lastProgressAt !== null && s.t - lastProgressAt >= stuckMs) throw new Error('walk-stuck');
      lastS = step.s;
      if (inArrival(s) && step.remaining <= arrivalRadius + stopMargin) {
        if (!confirmed || best <= 0.1) throw new Error('walk-no-observed-input-progress');
        await releaseAndRequire();
        await boundedSettling(() => record({ event:'release', sample:s }), budgets.holdDeadlineMs);
        let settled = 0, prior = s;
        while (now() - started < maxMs) {
          const end = await readSettlingSample(read);
          if (![prior.actor,prior.seq,prior.t,end.actor,end.seq,end.t].every(Number.isSafeInteger) ||
              end.actor !== prior.actor || end.seq <= prior.seq || end.t <= prior.t)
            throw new Error('walk-release-unverified');
          prior = end;
          settled = neutral(end) && inArrival(end) ? settled + 1 : 0;
          await boundedSettling(() => record({ event:'settling', sample:end }), budgets.holdDeadlineMs);
          if (settled >= 2) {
            releaseVerified = true;
            await settleResourceCleanup('arrived');
            return { status:'arrived-at-stand-point', progress:best, end };
          }
          if (!inArrival(end)) throw new Error('walk-left-range-after-release');
        }
        throw new Error('walk-release-unverified');
      }
      // Product RH convention: right is -X when camera yaw is zero.
      const probe = best < startupProbeDistance;
      const fraction = Math.min(probe ? startupProbeMagnitude : 1, step.targetSpeed / fullStickMps);
      if (!fraction) throw new Error('walk-route-exhausted-outside-range');
      command = { right:-step.direction.right * fraction, forward:step.direction.forward * fraction };
      commandAt = s.t;
      commandSeq = s.seq;
      commandAligned = false;
      if (await endSegmentIfNeeded(touchBudgetMs + journalBudgetMs + readBudgetMs, 'command')) continue walkLoop;
      // Persist the request before any DOWN; a failed journal stops input.
      if (segmentSteps === 0) await record({ event:'stick-requested', sample:s, command, mode:'bounded-route-lead-in' });
      held = true; // DOWN may be delivered before a write returns an error.
      if (segmentSteps === 0) { openHold(); segmentStartedAt = now(); segmentStartSample = s; segmentEchoVerified = false; }
      if (await endSegmentIfNeeded(touchBudgetMs, 'touch')) continue walkLoop;
      segmentSteps++;
      await whileHeld(() => touch.setStick(command, s));
      if (await endSegmentIfNeeded(journalBudgetMs, 'stick-journal')) continue walkLoop;
      await whileHeld(() => record({ event:'stick', sample:s, progress:step.s,
        remaining:step.remaining, command, mode:probe?'bounded-route-lead-in':'route-follow' }));
      let next;
      do {
        if (await endSegmentIfNeeded(readBudgetMs, 'read')) continue walkLoop;
        next = await whileHeld(({signal:heldSignal}) => read(heldSignal));
        const dt = (next.t - s.t) / 1000;
        if (dt <= 0 || horizontal(next, s) > 10*dt + 0.4) throw new Error('walk-pose-discontinuity');
        const inputMagnitude=magnitude(next.input),commandMagnitude=magnitude(command);
        const freshEcho=Boolean(segmentStartSample && next.seq>segmentStartSample.seq && next.t>segmentStartSample.t &&
          next.seq>commandSeq && next.t>commandAt);
        const inputAligned=Boolean(freshEcho&&inputMagnitude>0.05&&
          next.input.right*command.right+next.input.forward*command.forward>
            0.7*inputMagnitude*commandMagnitude);
        const prior=s;
        if(inputAligned){segmentEchoVerified=true;confirmed=true;commandAligned=true;lastProgressAt??=next.t;}
        s=next;
        await whileHeld(() => record({event:'motion-observed',sample:next,command,
          sampleDeltaMs:Math.round(next.t-prior.t),ackElapsedMs:Math.max(0,Math.round(next.t-commandAt)),
          displacementM:Number(horizontal(next,prior).toFixed(3)),inputAligned,
          inputMagnitude:Number(inputMagnitude.toFixed(3)),timings:next.timings,
          mode:probe?'bounded-route-lead-in':'route-follow'}));
        results.sampleEvidence={verified:true,event:'motion-observed',seq:next.seq};
        if(inputAligned&&await endSegmentIfNeeded(journalBudgetMs,'after-journal')) continue walkLoop;
        if(!inputAligned&&next.t-commandAt>=inputAckMs)throw new Error('walk-segment-echo-unverified');
      } while(!commandAligned);
      if (segmentSteps >= segmentMaxSteps && await endSegment('step-limit')) continue walkLoop;
    }
    throw new Error('walk-timeout');
  } catch (error) {
    const errors = [error];
    let lastCleanupResult = null;
    if (held && !released) {
      let outcome;
      try { outcome = await releaseOnce(); }
      catch (releaseError) {
        outcome = { up:{verified:false,error:String(releaseError?.message??releaseError)},
          evidence:{verified:false,error:String(releaseError?.message??releaseError)} };
      }
      released = true;
      if (!outcome.up?.verified) errors.push(new Error('walk-release-unverified'));
      if (!outcome.evidence?.verified) errors.push(new Error('walk-release-evidence-unavailable'));
    }
    if (held && !releaseVerified) {
      let neutralSampleObserved = false;
      try {
        const end = check(await boundedFailureSample(() => motion.readUnitySample({timeoutMs:300}), budgets.releaseDeadlineMs));
        neutralSampleObserved = end.actor === s.actor && end.seq > s.seq && end.t > s.t && neutral(end);
      } catch { /* One optional sample is never proof of release. */ }
      try {
        await boundedFailureSample(() => record({ event:'release-unverified-on-failure', neutralSampleObserved }), budgets.releaseDeadlineMs);
      } catch { errors.push(new Error('walk-release-evidence-unavailable')); }
    }
    try { lastCleanupResult = await settleResourceCleanup('failure'); }
    catch (cleanupError) {
      errors.push(cleanupError);
      lastCleanupResult = { verified:false, status:'unverified', reason:cleanupError?.message ?? 'cleanup-error' };
    }
    if (errors.length > 1) {
      const aggregate = new AggregateError(errors, errors[1]?.message ?? 'walk-cleanup-failed');
      aggregate.cleanup = lastCleanupResult;
      aggregate.results = results;
      throw aggregate;
    }
    throw error;
  }
}
