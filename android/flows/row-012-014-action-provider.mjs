/**
 * ROW-012-014 action-provider adapter (flows layer, dependency-injected).
 *
 * Assembles the fail-closed contract consumed by
 * `android/specs/ROW-012-014.spec.mjs` from capabilities that are already
 * verified elsewhere: the QA read-only story oracle (`device/qa-story.mjs`),
 * the shared fail-closed story-state predicates (`flows/story-state.mjs`) and
 * the scrcpy touch encoder (`device/walk-touch.mjs` `encodeTouch`). This module
 * creates no device, socket, forward or connection, sends no I/O, guesses no
 * coordinate and never produces a business verdict. Every executable
 * capability is injected by the caller under a single lease; a missing
 * capability fails closed with a reason-coded error so the spec can classify
 * it (`oracle-invalid`/`env-block`/`input-invalid`/`needs-human`). It is a
 * wiring layer, not a new executor and never a pass signal.
 */
import {encodeTouch} from '../device/walk-touch.mjs';
import {validateStoryState} from './story-state.mjs';

/** The four ordered prison stages backed by the orchestration skeleton. */
export const ROW012014_STAGES = Object.freeze(['talk','tray-hold','reply','boat-and-motel']);
/** The seven readiness flags the skeleton requires before any action channel opens. */
export const ROW012014_READY_FLAGS = Object.freeze(['motionVerified','touchVerified',
  'screenshotRedactionVerified','sameSessionVerified','gestureTargetsVerified',
  'crossSceneActorVerified','deviceLeaseVerified']);
// Accept both the QA adapter's `oracle-invalid:<code>` form and the skeleton's
// `oracle-invalid: <code>` form; emit the spaced canonical form so the spec's
// status/reason classifiers can record the exact reason code.
const REASON = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): ?([a-z0-9-]+)$/;
/**
 * Throw a reason-coded error, normalising both colon spellings to the canonical
 * `<code>: <detail>` form and any unknown cause to a safe env-block. This keeps
 * the gate's `oracle-invalid` reason classifiable by the spec entry.
 */
const fail = reason => {
  const match = REASON.exec(typeof reason === 'string' ? reason : '');
  throw new Error(match ? `${match[1]}: ${match[2]}` : 'env-block: story-capability-unavailable');
};

/**
 * Build a fail-closed authority gate over an injected QA story-oracle reader.
 * `readOracle` must return the result of `device/qa-story.mjs`
 * `readQaStoryOracle` (`{usable,reason,state,reach,...}`). Any read error,
 * `usable!==true`, or a state that fails the shared shape check is surfaced as
 * `oracle-invalid:<code>`; no field is defaulted to zero/empty and no legacy
 * logcat reader may substitute for this authority. The gate is the single
 * point that makes the current APK (missing `guide.flags.kol`,
 * `player.stats.*`, `guide.authoritative`) fail closed instead of passing.
 * @returns {{requireUsable:Function}}
 */
export function createAuthoritativeOracleGate({readOracle} = {}) {
  if (typeof readOracle !== 'function') fail('env-block: authoritative-oracle-reader-required');
  return {
    /**
     * Require one usable, authoritative, same-session story snapshot.
     * Rejects the canonical `oracle-invalid:<code>` reason unchanged so the
     * spec's classifier records it verbatim; other causes are normalised.
     * @returns {Promise<Object>} the usable oracle result (state already shaped)
     * @throws {Error} oracle-invalid:...
     */
    async requireUsable() {
      let result;
      try { result = await readOracle(); }
      catch (error) {
        const message = typeof error?.message === 'string' ? error.message : '';
        fail(/^oracle-invalid:/.test(message) ? message : 'oracle-invalid:authoritative-oracle-read-failed');
      }
      if (!result || result.usable !== true) {
        const reason = typeof result?.reason === 'string' ? result.reason : '';
        fail(/^oracle-invalid:/.test(reason) ? reason : 'oracle-invalid:authoritative-story-fields-unavailable');
      }
      // Re-check the authoritative state with the shared fail-closed shape; a
      // missing/NaN counter must never be turned into a zero baseline here.
      validateStoryState(result.state);
      return result;
    },
  };
}

/**
 * Build a fixed-point long-press DOWN/hold/UP adapter over the already-verified
 * scrcpy touch encoder. `write(packet)` and `readDeviceMonotonicMs()` are
 * injected by the caller that owns the single-lease device; the adapter only
 * encodes via `encodeTouch` (pointer id 0, hence `samePointer` by construction)
 * and meters the hold on the device monotonic clock. The hold duration is a
 * business requirement, not a readiness gate: the injected `sleep` merely
 * yields time and progress is decided only by the device clock. No socket,
 * forward or device handle is created; an write failure propagates and always
 * attempts the UP in `finally`.
 * @returns {{dispatchHold:Function}}
 */
export function createHoldDownUpAdapter({write, readDeviceMonotonicMs, display, sleep} = {}) {
  if (typeof write !== 'function' || typeof readDeviceMonotonicMs !== 'function')
    fail('env-block: hold-adapter-capability-unavailable');
  if (!display || ![display.w, display.h].every(n => Number.isSafeInteger(n) && n >= 2 && n <= 65535))
    fail('env-block: hold-adapter-display-unavailable');
  const wait = typeof sleep === 'function' ? sleep : ms => new Promise(resolve => setTimeout(resolve, ms));
  return {
    /**
     * Send one fixed-point long press and return a delivery/hold receipt.
     * Validates an on-screen point and holdMs >= 1000 (the tray requirement),
     * emits DOWN, waits until the device clock advances by holdMs, then emits
     * UP at the same point. `inputAtDeviceMs` is the DOWN time; `heldMs` is the
     * device-clock delta; `samePointer` holds because `encodeTouch` pins id 0.
     * @returns {Promise<Object>} receipt for the skeleton's `proofOfAction`
     * @throws {Error} input-invalid:... / oracle-invalid:...
     */
    async dispatchHold({x, y, holdMs = 1600} = {}) {
      if (![x, y, holdMs].every(n => Number.isSafeInteger(n) && n >= 0) ||
          x >= display.w || y >= display.h || holdMs < 1000)
        fail('input-invalid: hold-point-invalid');
      const startMs = readDeviceMonotonicMs();
      if (!Number.isSafeInteger(startMs) || startMs < 1) fail('oracle-invalid: hold-clock-unavailable');
      await write(encodeTouch(0, {x, y}, display)); // DOWN (pointer id 0)
      let released = false, heldMs = 0;
      try {
        let nowMs = startMs;
        while (nowMs - startMs < holdMs) {
          await wait(Math.min(50, holdMs - (nowMs - startMs)));
          nowMs = readDeviceMonotonicMs();
          if (!Number.isSafeInteger(nowMs) || nowMs < startMs) fail('oracle-invalid: hold-clock-regressed');
        }
        heldMs = nowMs - startMs;
      } finally {
        await write(encodeTouch(1, {x, y}, display)); // UP at the same pointer/point
        released = true;
      }
      return {inputDelivered:true, released, cancelled:false, method:'android-touch',
        heldMs, samePointer:true, inputAtDeviceMs:startMs, touchRequests:2, tpRequests:0};
    },
  };
}

/**
 * Validate the minimum honest shape of one stage receipt. This mirrors the
 * skeleton's `proofOfAction` gates without duplicating its cross-field binding
 * checks; it blocks an obviously fabricated receipt before forwarding. All
 * evidence values still come from the injected executor, never from here.
 */
function assertReceiptShape(stage, receipt) {
  if (!receipt || receipt.method !== 'android-touch' || receipt.inputDelivered !== true ||
      receipt.released !== true || receipt.cancelled !== false ||
      !Number.isSafeInteger(receipt.inputAtDeviceMs) || receipt.inputAtDeviceMs < 1 ||
      !Number.isSafeInteger(receipt.touchRequests) || receipt.touchRequests < 1 ||
      receipt.tpRequests !== 0) fail('input-invalid: story-touch-receipt-invalid');
  if (stage === 'tray-hold' && (!Number.isFinite(receipt.heldMs) || receipt.heldMs < 1000 ||
      receipt.samePointer !== true)) fail('input-invalid: tray-hold-receipt-invalid');
  if (stage === 'talk' && (receipt.dialogueTransition !== 'closed-to-open' ||
      receipt.firstAnswerDelivered !== true)) fail('input-invalid: broker-talk-receipt-invalid');
  if (stage === 'reply' && receipt.replyAnswerDelivered !== true) fail('input-invalid: broker-reply-receipt-invalid');
  if (stage === 'boat-and-motel' && receipt.realmSelectionVerified !== true)
    fail('input-invalid: realm-selection-receipt-invalid');
  return receipt;
}

/**
 * Assemble the exact actionProvider shape consumed by `orchestrateStory` from
 * injected capabilities. `gate` supplies the authority check; `capabilities`
 * carries the seven readiness flags; `candidateProvider` supplies candidate
 * preparation/verification; `readDeviceMonotonicMs`, `stageExecutors` and
 * `cleanup` are the injected device-side channels. Missing pieces fail closed
 * with reason-coded errors. No capability is created and no receipt is
 * synthesised here — executors own all device evidence.
 * @returns {Object} actionProvider matching the skeleton contract
 */
export function createRow012014ActionProvider({gate, capabilities = {}, candidateProvider = null,
  readDeviceMonotonicMs, stageExecutors = {}, cleanup} = {}) {
  if (!gate || typeof gate.requireUsable !== 'function') fail('env-block: authoritative-gate-required');
  const readiness = Object.fromEntries(ROW012014_READY_FLAGS.map(key => [key, capabilities[key] === true]));

  /** Report the seven readiness flags; the skeleton rejects any non-true value. */
  async function verifyReady() { return {...readiness}; }

  /** Forward candidate preparation to the injected visual provider, or fail closed. */
  async function prepareCandidate(stage, before) {
    if (!candidateProvider || typeof candidateProvider.prepareCandidate !== 'function')
      fail('needs-human: story-candidate-provider-unavailable');
    return candidateProvider.prepareCandidate(stage, before);
  }

  /** Forward candidate verification to the injected visual provider, or fail closed. */
  async function verifyCandidate(rawCandidate, before) {
    if (!candidateProvider || typeof candidateProvider.verifyCandidate !== 'function')
      fail('needs-human: story-candidate-verifier-unavailable');
    return candidateProvider.verifyCandidate(rawCandidate, before);
  }

  /** Read the injected monotonic device clock used by the pre-down time gate. */
  async function readClock() {
    if (typeof readDeviceMonotonicMs !== 'function') fail('env-block: story-device-clock-unavailable');
    const value = readDeviceMonotonicMs();
    if (!Number.isSafeInteger(value) || value < 1) fail('oracle-invalid: story-device-clock-invalid');
    return value;
  }

  /** Forward one candidate-bound DOWN to the injected dispatch channel. */
  async function dispatchDown(touchRequest, preDownPermit) {
    if (typeof stageExecutors.dispatchDown !== 'function') fail('env-block: story-dispatch-channel-unavailable');
    const receipt = await stageExecutors.dispatchDown(touchRequest, preDownPermit);
    if (!receipt || receipt.inputDelivered !== true || receipt.tpRequests !== 0)
      fail('input-invalid: story-down-receipt-invalid');
    return receipt;
  }

  /** Release only what the caller injected; released:true is required by the skeleton. */
  async function cleanupProvider() {
    if (typeof cleanup !== 'function') fail('input-invalid: story-cleanup-unavailable');
    const result = await cleanup();
    if (!result || result.released !== true) fail('input-invalid: story-cleanup-unverified');
    return result;
  }

  const provider = {verifyReady, prepareCandidate, verifyCandidate,
    readDeviceMonotonicMs:readClock, dispatchDown, cleanup:cleanupProvider};
  for (const stage of ROW012014_STAGES) {
    /** Run one injected stage executor and validate its receipt shape before forwarding. */
    provider[stage] = async (context, before) => {
      const exec = stageExecutors[stage];
      if (typeof exec !== 'function') fail(`needs-human: story-stage-${stage}-executor-unavailable`);
      return assertReceiptShape(stage, await exec(context, before));
    };
  }
  return provider;
}
