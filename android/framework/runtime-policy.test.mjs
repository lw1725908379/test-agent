import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAndroidRunPolicy,
  createTimingRecorder,
  createTaskTracker,
  boundedSignal,
  WALK_HOLD_ABSOLUTE_MAX_MS,
  WALK_CLEANUP_ABSOLUTE_MAX_MS,
} from './runtime-policy.mjs';

test('runtime policy exposes named defaults with fixed safety caps', () => {
  const policy = resolveAndroidRunPolicy({});
  assert.equal(policy.source, 'android.framework.runtime-policy');
  assert.equal(policy.qa.forward.mode, 'async');
  assert.equal(policy.qa.forward.createMs, 2000);
  assert.equal(policy.qa.forward.removeMs, 2000);
  assert.equal(policy.qa.forward.listMs, 2000);
  assert.equal(policy.qa.forward.heldMs, 3000);
  assert.equal(policy.qa.forward.abortGraceMs, 250);
  assert.equal(policy.qa.sample.heldMs, 1200);
  assert.equal(policy.walk.transportMarginMs, 600);
  assert.equal(policy.walk.releaseMs, 750);
  assert.equal(policy.walk.hardLimitMs, 3000);
  assert.equal(policy.walk.hardLimitMs, WALK_HOLD_ABSOLUTE_MAX_MS);
  assert.equal(policy.walk.minMarginMs, 100);
  assert.equal(policy.walk.segmentBudgetMs, 1700);
  assert.equal(policy.walk.segmentMaxSteps, 10);
  assert.equal(policy.walk.cleanupSettleMs, 2500);
  assert.equal(policy.walk.cleanupHardLimitMs, 8000);
  assert.equal(policy.walk.followHorizonMs, 1500);
  assert.equal(policy.walk.maxLookaheadM, 4);
  assert.equal(policy.walk.touchDownSettleMs, 30);
  assert.equal(policy.walk.touchMoveRepeatMs, 30);
});

test('runtime policy accepts valid env overrides and rejects malformed or out-of-range values', () => {
  const ok = resolveAndroidRunPolicy({
    RN_ANDROID_QA_FORWARD_HELD_MS: '1500',
    RN_ANDROID_QA_FORWARD_ABORT_GRACE_MS: '300',
    RN_ANDROID_WALK_HOLD_HARD_LIMIT_MS: '2500',
    RN_ANDROID_WALK_CLEANUP_SETTLE_MS: '3000',
  });
  assert.equal(ok.qa.forward.heldMs, 1500);
  assert.equal(ok.qa.forward.abortGraceMs, 300);
  assert.equal(ok.walk.hardLimitMs, 2500);
  assert.equal(ok.walk.cleanupSettleMs, 3000);
  for (const env of [
    { RN_ANDROID_QA_FORWARD_HELD_MS: 'abc' },
    { RN_ANDROID_QA_FORWARD_HELD_MS: '-1' },
    { RN_ANDROID_QA_FORWARD_HELD_MS: '99999' },
    { RN_ANDROID_WALK_HOLD_HARD_LIMIT_MS: String(WALK_HOLD_ABSOLUTE_MAX_MS + 1) },
    { RN_ANDROID_WALK_CLEANUP_HARD_LIMIT_MS: String(WALK_CLEANUP_ABSOLUTE_MAX_MS + 1) },
    { RN_ANDROID_QA_FORWARD_MODE: 'sync-block' },
  ]) assert.throws(() => resolveAndroidRunPolicy(env), /run-policy-invalid/);
});

test('timing recorder records status and bounded signal composes cancellation', async () => {
  const timing = createTimingRecorder();
  await timing.time('qa.forward.create', () => new Promise(resolve => setTimeout(resolve, 5)));
  timing.record('qa.forward.cleanup.result', 0, 'verified');
  assert.equal(timing.records().length, 2);
  assert.equal(timing.records()[0].label, 'qa.forward.create');
  assert.ok(timing.records()[0].durationMs >= 0);
  assert.equal(timing.records()[1].status, 'verified');
  assert.equal(timing.drain().length, 2);
  assert.equal(timing.records().length, 0);
  const controller = new AbortController();
  const signal = boundedSignal(1000, controller.signal);
  assert.equal(signal.aborted, false);
  controller.abort();
  assert.equal(signal.aborted, true);
  assert.throws(() => boundedSignal(0), /run-policy-signal-invalid/);
});

test('task tracker waits for terminal state and distinguishes cancellation from failure', async () => {
  const tracker = createTaskTracker();
  const controller = new AbortController();
  const first = tracker.track('done', async () => 'ok');
  const second = tracker.track('cancelled', async () => {
    controller.signal.throwIfAborted();
    await new Promise((_resolve, reject) => controller.signal.addEventListener('abort',
      () => reject(Object.assign(new Error('aborted'), {name:'AbortError'})), {once:true}));
    return 'never';
  });
  const third = tracker.track('failed', async () => { throw new Error('boom'); });
  controller.abort();
  assert.equal(await first, 'ok');
  await assert.rejects(second, /aborted/);
  await assert.rejects(third, /boom/);
  await tracker.settle();
  const rows = Object.fromEntries(tracker.records().map(row => [row.label, row.status]));
  assert.equal(rows.done, 'done');
  assert.equal(rows.cancelled, 'cancelled');
  assert.equal(rows.failed, 'failed');
});
