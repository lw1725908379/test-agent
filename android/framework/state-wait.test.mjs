/**
 * Offline tests for framework/state-wait.mjs (no device/network; injected clock/sleep).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForState } from './state-wait.mjs';

/** Build a deterministic fake clock/sleep and scripted sample reader. */
function harness(script, { heartbeatMs = 100, stallMs = 1000 } = {}) {
  let clock = 0;
  let index = 0;
  const heartbeats = [];
  const sleep = async (ms) => { clock += ms; };
  const read = async () => {
    const item = script[Math.min(index, script.length - 1)];
    index += 1;
    if (item && item.throw) throw new Error(item.throw);
    return item;
  };
  return { heartbeats, sleep, read, now: () => clock, heartbeatMs, stallMs };
}

test('returns ready once evaluate reports ready, counting heartbeats and recording progress timeline', async () => {
  const h = harness([{ stage: 'shell' }, { stage: 'loading' }, { stage: 'loading2' }, { stage: 'ready' }]);
  const res = await waitForState({
    read: h.read, now: h.now, sleep: h.sleep, heartbeatMs: h.heartbeatMs, stallMs: h.stallMs, label: 'motel',
    evaluate: ({ sample }) => ({ ready: sample.stage === 'ready', progressKey: sample.stage, detail: { stage: sample.stage } }),
    onHeartbeat: (rec) => h.heartbeats.push(rec),
  });
  assert.equal(res.ok, true);
  assert.equal(res.ready, true);
  assert.equal(res.samples, 4);
  assert.equal(res.heartbeats, 4);
  assert.equal(res.elapsedMs, 300);
  assert.equal(res.progressKey, 'ready');
  assert.equal(h.heartbeats.length, 4);
  assert.deepEqual(res.timeline.map((t) => t.progressKey), ['shell', 'loading', 'loading2', 'ready']);
});

test('keeps waiting beyond any fixed window while progressKey keeps changing (no total-time cut)', async () => {
  const script = [];
  for (let i = 0; i < 120; i += 1) script.push({ stage: `s${i}` });
  script.push({ stage: 'ready' });
  const h = harness(script, { heartbeatMs: 1000, stallMs: 5000 });
  const res = await waitForState({
    read: h.read, now: h.now, sleep: h.sleep, heartbeatMs: h.heartbeatMs, stallMs: h.stallMs,
    evaluate: ({ sample }) => ({ ready: sample.stage === 'ready', progressKey: sample.stage }),
  });
  assert.equal(res.ready, true);
  assert.equal(res.elapsedMs, 120_000); // 120s > former 90s fixed window, still passes because state progressed
  assert.equal(res.stalled, false);
});

test('fails as stalled only after state stands still for stallMs (no progress)', async () => {
  const h = harness([{ stage: 'shell' }, { stage: 'shell' }, { stage: 'shell' }, { stage: 'shell' }, { stage: 'shell' }], { heartbeatMs: 100, stallMs: 300 });
  const res = await waitForState({
    read: h.read, now: h.now, sleep: h.sleep, heartbeatMs: h.heartbeatMs, stallMs: h.stallMs,
    evaluate: ({ sample }) => ({ ready: false, progressKey: sample.stage, reasons: ['not-ready'] }),
  });
  assert.equal(res.ok, false);
  assert.equal(res.stalled, true);
  assert.equal(res.elapsedMs, 300);
  assert.equal(res.progressStalledMs, 300);
  assert.equal(res.timeline.at(-1).stalled, true);
  assert.equal(res.timeline.at(-1).reasons.includes('state-stalled'), true);
});

test('read errors are surfaced to evaluate rather than thrown; fatal verdict stops immediately', async () => {
  const h = harness([{ throw: 'qa unavailable' }, { any: 1 }, { any: 2 }], { heartbeatMs: 100, stallMs: 1000 });
  const res = await waitForState({
    read: h.read, now: h.now, sleep: h.sleep, heartbeatMs: h.heartbeatMs, stallMs: h.stallMs,
    evaluate: ({ sample, error, sampleIndex }) => sampleIndex === 0
      ? { ready: false, progressKey: `transition:${Boolean(error)}`, detail: { error } }
      : { ready: false, fatal: true, progressKey: 'failed', reasons: ['fatal-state'] },
  });
  assert.equal(res.ok, false);
  assert.equal(res.fatal, true);
  assert.equal(res.samples, 2);
  assert.equal(res.sampleErrors, 1);
  assert.equal(res.timeline[0].readError, 'qa unavailable');
  assert.equal(res.timeline.at(-1).reasons.includes('fatal-state'), true);
});

test('abort signal stops waiting with AbortError', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(waitForState({
    read: async () => { calls += 1; if (calls === 1) controller.abort(); return { stage: 'shell' }; },
    evaluate: () => ({ ready: false, progressKey: 'shell' }),
    heartbeatMs: 100, stallMs: 1000, signal: controller.signal,
  }), /state-wait-aborted/);
});

test('invalid arguments/config throw immediately', async () => {
  await assert.rejects(waitForState({}), /state-wait-args-invalid/);
  await assert.rejects(waitForState({ read: () => ({}), evaluate: () => ({ ready: false }), heartbeatMs: 0 }), /state-wait-config-invalid/);
  await assert.rejects(waitForState({ read: () => ({}), evaluate: () => ({ ready: false }), stallMs: -1 }), /state-wait-config-invalid/);
});
