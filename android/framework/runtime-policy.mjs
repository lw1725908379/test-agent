/**
 * Central Android run policy: named, validated timeouts and timing records.
 *
 * Defaults here are policy defaults, not measured universal limits. Nothing in
 * this module touches a device or network. Device adapters and flows consume
 * the same policy snapshot so a timeout has one source of truth and an explicit
 * legal range. The walk hold safety cap is an absolute gate: it can be tightened
 * by configuration but never raised from a recent measurement.
 */
import { performance } from 'node:perf_hooks';

export const WALK_HOLD_ABSOLUTE_MAX_MS = 3000;
export const WALK_CLEANUP_ABSOLUTE_MAX_MS = 20_000;
export const POLICY_SOURCE = 'android.framework.runtime-policy';

const SPECS = Object.freeze({
  'qa.forward.create': { env: 'RN_ANDROID_QA_FORWARD_CREATE_MS', def: 2000, min: 50, max: 10_000 },
  'qa.forward.remove': { env: 'RN_ANDROID_QA_FORWARD_REMOVE_MS', def: 2000, min: 50, max: 10_000 },
  'qa.forward.list': { env: 'RN_ANDROID_QA_FORWARD_LIST_MS', def: 2000, min: 50, max: 10_000 },
  'qa.forward.held': { env: 'RN_ANDROID_QA_FORWARD_HELD_MS', def: 3000, min: 50, max: 10_000 },
  'qa.forward.abortGrace': { env: 'RN_ANDROID_QA_FORWARD_ABORT_GRACE_MS', def: 250, min: 0, max: 1000 },
  'qa.sample': { env: 'RN_ANDROID_QA_SAMPLE_TIMEOUT_MS', def: 3000, min: 100, max: 10_000 },
  'qa.sample.held': { env: 'RN_ANDROID_QA_SAMPLE_HELD_TIMEOUT_MS', def: 1200, min: 100, max: 5000 },
  'qa.http': { env: 'RN_ANDROID_QA_HTTP_TIMEOUT_MS', def: 8000, min: 100, max: 30_000 },
  'walk.hold.transportMargin': { env: 'RN_ANDROID_WALK_HOLD_TRANSPORT_MARGIN_MS', def: 600, min: 0, max: 2000 },
  'walk.hold.release': { env: 'RN_ANDROID_WALK_RELEASE_TIMEOUT_MS', def: 750, min: 100, max: 2000 },
  'walk.hold.hardLimit': { env: 'RN_ANDROID_WALK_HOLD_HARD_LIMIT_MS', def: 3000, min: 500, max: WALK_HOLD_ABSOLUTE_MAX_MS },
  'walk.hold.minMargin': { env: 'RN_ANDROID_WALK_HOLD_MIN_MARGIN_MS', def: 100, min: 0, max: 1000 },
  'walk.segment.budget': { env: 'RN_ANDROID_WALK_SEGMENT_BUDGET_MS', def: 1700, min: 100, max: 2500 },
  'walk.op.touch': { env: 'RN_ANDROID_WALK_OP_TOUCH_MS', def: 100, min: 20, max: 1000 },
  'walk.touch.downSettle': { env: 'RN_ANDROID_WALK_TOUCH_DOWN_SETTLE_MS', def: 30, min: 0, max: 100 },
  'walk.touch.moveRepeat': { env: 'RN_ANDROID_WALK_TOUCH_MOVE_REPEAT_MS', def: 30, min: 0, max: 100 },
  'walk.follow.horizon': { env: 'RN_ANDROID_WALK_FOLLOW_HORIZON_MS', def: 1500, min: 0, max: 3000 },
  'walk.follow.maxLookahead': { env: 'RN_ANDROID_WALK_FOLLOW_MAX_LOOKAHEAD_M', def: 4, min: 1, max: 6 },
  'walk.op.journal': { env: 'RN_ANDROID_WALK_OP_JOURNAL_MS', def: 100, min: 20, max: 1000 },
  'walk.segment.steps': { env: 'RN_ANDROID_WALK_SEGMENT_MAX_STEPS', def: 10, min: 1, max: 10 },
  'walk.cleanup.settle': { env: 'RN_ANDROID_WALK_CLEANUP_SETTLE_MS', def: 2500, min: 500, max: 10_000 },
  'walk.cleanup.hardLimit': { env: 'RN_ANDROID_WALK_CLEANUP_HARD_LIMIT_MS', def: 8000, min: 1000, max: WALK_CLEANUP_ABSOLUTE_MAX_MS },
});

const MODE_SPEC = Object.freeze({
  env: 'RN_ANDROID_QA_FORWARD_MODE',
  def: 'async',
  allowed: ['async', 'sync'],
});

/**
 * Read one named integer policy value from env and validate its legal range.
 * An absent or empty env value uses the policy default. Any malformed or
 * out-of-range value fails closed instead of silently falling back.
 */
function integerPolicy(name, env) {
  const spec = SPECS[name];
  const raw = env[spec.env];
  if (raw === undefined || raw === '') return spec.def;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) throw new Error(`run-policy-invalid:${name}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max)
    throw new Error(`run-policy-invalid:${name}`);
  return value;
}

/** Read and validate the forward mode enum. */
function modePolicy(env) {
  const raw = env[MODE_SPEC.env];
  if (raw === undefined || raw === '') return MODE_SPEC.def;
  if (!MODE_SPEC.allowed.includes(raw)) throw new Error(`run-policy-invalid:qa.forward.mode`);
  return raw;
}

/**
 * Resolve one immutable policy snapshot. `env` is injectable for tests; the
 * defaults are policy defaults from this module, not runtime measurements.
 * @returns {Object} frozen policy with named fields and source metadata
 */
export function resolveAndroidRunPolicy(env = process.env) {
  const value = name => integerPolicy(name, env);
  const policy = {
    source: POLICY_SOURCE,
    qa: {
      forward: {
        mode: modePolicy(env),
        createMs: value('qa.forward.create'),
        removeMs: value('qa.forward.remove'),
        listMs: value('qa.forward.list'),
        heldMs: value('qa.forward.held'),
        abortGraceMs: value('qa.forward.abortGrace'),
      },
      httpMs: value('qa.http'),
      sampleMs: value('qa.sample'),
      sample: { heldMs: value('qa.sample.held') },
    },
    walk: {
      transportMarginMs: value('walk.hold.transportMargin'),
      releaseMs: value('walk.hold.release'),
      hardLimitMs: value('walk.hold.hardLimit'),
      minMarginMs: value('walk.hold.minMargin'),
      segmentBudgetMs: value('walk.segment.budget'),
      segmentMaxSteps: value('walk.segment.steps'),
      touchOpMs: value('walk.op.touch'),
      touchDownSettleMs: value('walk.touch.downSettle'),
      touchMoveRepeatMs: value('walk.touch.moveRepeat'),
      journalOpMs: value('walk.op.journal'),
      followHorizonMs: value('walk.follow.horizon'),
      maxLookaheadM: value('walk.follow.maxLookahead'),
      cleanupSettleMs: value('walk.cleanup.settle'),
      cleanupHardLimitMs: value('walk.cleanup.hardLimit'),
    },
    envNames: Object.freeze({
      ...Object.fromEntries(Object.entries(SPECS).map(([name, spec]) => [name, spec.env])),
      'qa.forward.mode': MODE_SPEC.env,
    }),
  };
  return Object.freeze(policy);
}

/**
 * Combine an external cancellation signal with a timeout. AbortSignal.any is
 * available on the Node versions this package targets; passing undefined keeps
 * the timeout-only behaviour for callers without an external signal.
 */
export function boundedSignal(timeoutMs, signal) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error('run-policy-signal-invalid');
  const timed = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timed]) : timed;
}

/**
 * Create a small timing recorder for one operation. `time` measures both async
 * and sync work. `status` records observable outcomes such as cleanup verified
 * or ownership unverified without retaining device or account data.
 */
export function createTimingRecorder() {
  const rows = [];
  const record = (label, durationMs, status) => {
    if (typeof label !== 'string' || !label || !Number.isFinite(durationMs) || durationMs < 0) return;
    const row = { label, durationMs: Math.round(durationMs) };
    if (typeof status === 'string' && status) row.status = status;
    rows.push(row);
  };
  return {
    async time(label, work, status) {
      const started = performance.now();
      try { return await work(); }
      finally { record(label, performance.now() - started, status); }
    },
    record,
    records: () => rows.map(row => ({ ...row })),
    drain: () => rows.splice(0).map(row => ({ ...row })),
  };
}

/**
 * Track in-flight async tasks so a watchdog can stop waiting without abandoning
 * cleanup. `track` preserves the original promise result; `settle` waits until
 * every tracked task reaches a terminal state. Cancelled work is distinct from
 * an unexpected failure so an intentional watchdog abort is not mistaken for a
 * cleanup failure.
 */
export function createTaskTracker() {
  const rows = [];
  let idle = Promise.resolve();
  const track = async (label, work) => {
    const row = { label, status: 'pending' };
    rows.push(row);
    let openGate;
    const gate = new Promise(resolve => { openGate = resolve; });
    idle = idle.then(() => gate);
    try {
      const result = await work();
      row.status = 'done';
      return result;
    } catch (error) {
      row.status = String(error?.name ?? '') === 'AbortError' ? 'cancelled' : 'failed';
      row.reason = String(error?.message ?? error).slice(0, 120);
      throw error;
    } finally {
      openGate();
    }
  };
  return {
    track,
    settle: async () => { await idle; },
    records: () => rows.map(row => ({ ...row })),
  };
}
