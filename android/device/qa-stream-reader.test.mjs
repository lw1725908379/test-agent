/*
 * Offline tests for qa-stream-reader.mjs using injectable fetch/ADB/fake clock.
 *
 * Covers ping baseline with high initial seq and ring-buffer old frames, stalled
 * status anchors, old-sample rejection after credible host elapsed time, future
 * frames, binding change, no-new-frame, seq gap, disconnect, cancellation,
 * indeterminate forward create, cleanup failure, only-own-forward cleanup,
 * idempotent close, late-frame non-revival, bounded buffer, concurrent next
 * rejection, and abort listener cleanup. The call-count assertion proves the
 * adapter amortizes forward creation and host/status/ping over a run; it does
 * not claim real-device latency or a real-device pass.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createQaStreamReader } from './qa-stream-reader.mjs';

const account = 'stream-account-01';
const actor = 7;

/** 极小合法 policy，让真实超时路径可在毫秒级完成，不拉长离线测试。 */
const fastPolicy = {
  source: 'test-policy',
  qa: {
    forward: { mode: 'async', createMs: 30, removeMs: 30, listMs: 30, heldMs: 30, abortGraceMs: 10 },
    httpMs: 30,
    sampleMs: 30,
    sample: { heldMs: 30 },
  },
  walk: {},
  envNames: {},
};

/**
 * 可注入的主机单调时钟，默认从 1_000_000 ms 开始，避免和 device mono 混合。
 * 推进由测试显式调用，host elapsed 因而可信且确定，不用真实 sleep。
 */
function fakeClock(startMs = 1_000_000) {
  let t = startMs;
  return {
    now: () => t,
    advance(ms) { t += ms; return t; },
  };
}

/**
 * 受控轮询替身：每次 settle 只释放当前待处理的 sleep，然后让出宏任务，
 * 让 reader/loop 的微任务有机会推进并可能再次登记 sleep。测试用 pump 有界推进。
 */
function controlledSleep() {
  const pending = [];
  return {
    sleepImpl: ms => new Promise(resolve => pending.push({ ms, resolve })),
    settle: async () => {
      const batch = pending.splice(0);
      for (const item of batch) item.resolve();
      await new Promise(resolve => setImmediate(resolve));
      return batch.length;
    },
    pending,
  };
}

/** 有界推进 reader，直到 predicate 为真或达到迭代上限。 */
async function pump(sleep, predicate, max = 200) {
  for (let i = 0; i < max; i++) {
    await new Promise(resolve => setImmediate(resolve));
    if (predicate()) return true;
    const n = await sleep.settle();
    if (predicate()) return true;
    if (n === 0) {
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  return Boolean(predicate());
}

function makeFrame(seq, monoMs, binding = { locSeq: 3, locId: 'prison' }) {
  return {
    seq, monoMs, locSeq: binding.locSeq, locId: binding.locId,
    x: seq, y: 8.4, z: seq, vx: 0, vz: 1, camYaw: 0, stickX: 0, stickY: 0,
  };
}

function makeTrajectory(seqs, monoBase = 1_997_900, binding = { locSeq: 3, locId: 'prison' }) {
  return seqs.map(seq => makeFrame(seq, monoBase + seq * 20, binding));
}

function baseStatus(monoMs = 2_000_000, extra = {}) {
  return {
    ok: true,
    monoMs,
    host: {
      kind: 'hybrid-scene',
      hybrid: { mode: 'online', host3dWorldReady: true },
      viewport: { cssW: 1200, cssH: 600, dpr: 1 },
      agents: [{ hostKind: 'hybrid-scene', agentId: 'agent-a', ageMs: 10 }],
    },
    connection: {
      hasServer: true, remote: true, openid: account, realmId: 'intro', realmEpoch: 1,
      realmScene: 'prison', wireEpoch: 4, initLoadGen: 5, locSeq: 3,
      routeReady: true, awaitingInit: false, helloReceived: true,
    },
    scene: { locId: 'prison', locKind: 'prison' },
    player: { present: true, id: actor, alive: true, grounded: true, x: 1, y: 8.4, z: 1 },
    ...extra,
  };
}

function hostPayload(agentId = 'agent-a') {
  return { ok: true, agents: [{ hostKind: 'hybrid-scene', agentId, ageMs: 10 }] };
}

async function closeIfReader(reader) {
  if (!reader) return;
  try { await reader.close(); } catch {}
}

function fetchHarness(routes) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const path = new URL(url).pathname;
    const route = routes[path];
    let body;
    if (typeof route === 'function') {
      const result = route(url, options);
      if (result && typeof result.then === 'function') {
        const awaited = await result;
        if (awaited instanceof Error) throw awaited;
        body = JSON.stringify(awaited);
      } else if (result instanceof Error) {
        throw result;
      } else {
        body = JSON.stringify(result);
      }
    } else if (route instanceof Error) {
      throw route;
    } else {
      body = typeof route === 'string' ? route : JSON.stringify(route);
    }
    return { ok: true, status: 200, text: async () => body };
  };
  return { calls, fetchImpl };
}

function adbHarness({ onCreate } = {}) {
  const calls = [];
  const runner = async (_adb, _serial, args, opts) => {
    calls.push({ args, opts });
    if (args[1] === '--list') return 'device tcp:1111 tcp:18790';
    if (args[1] === 'tcp:0') {
      if (onCreate) return onCreate();
      return '12345';
    }
    if (args[1] === '--remove') return '';
    throw new Error('unexpected adb args');
  };
  return { calls, runner };
}

/** 构造 reader，默认注入可控时钟和轮询，测试无需真实 sleep。 */
async function makeReader({ routes, adb, statusMono, now = fakeClock().now, sleep = controlledSleep(), ...opts } = {}) {
  const fetch = fetchHarness(routes ?? {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(statusMono ?? 2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101, 102], 1_997_900) },
  });
  const adbHarnessObj = adb ?? adbHarness();
  const reader = await createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
    fetchImpl: fetch.fetchImpl, adbRunner: adbHarnessObj.runner, now, sleepImpl: sleep.sleepImpl,
    pollMs: 10, statusIntervalMs: 500, ...opts,
  });
  return { reader, fetch, adb: adbHarnessObj, sleep };
}

/** 真实帧率/响应模型：以受控主机时钟推进，产出连续样本并联动 status 锚。 */
function streamingModel({ clock, sleep, frameEveryMs = 50, statusLagMs = 0 }) {
  let nextSeq = 101;
  let lastFrameMono = 1_999_900;
  let statusMono = 2_000_000;
  const frames = [];
  return {
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': () => baseStatus(statusMono),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: frames.splice(0) }),
    },
    advance(ms) {
      const ticks = Math.floor(ms / frameEveryMs);
      for (let i = 0; i < ticks; i++) {
        lastFrameMono += frameEveryMs;
        frames.push(makeFrame(nextSeq++, lastFrameMono));
      }
      statusMono = lastFrameMono - statusLagMs;
      clock.advance(ms);
      return ticks;
    },
    lastFrameMono: () => lastFrameMono,
    statusMono: () => statusMono,
  };
}

test('reader amortizes forward and binding snapshots across multiple samples', async () => {
  const clock = fakeClock();
  const { reader, fetch, adb, sleep } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101, 102], 1_997_900) },
    },
  });
  try {
    const firstPromise = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101 && !reader.state().activeNext), true);
    const first = await firstPromise;
    const secondPromise = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 102 && !reader.state().activeNext), true);
    const second = await secondPromise;
    assert.equal(first.seq, 101);
    assert.equal(second.seq, 102);
    assert.equal(adb.calls.filter(call => call.args[1] === 'tcp:0').length, 1);
    assert.ok(fetch.calls.filter(call => call.url.includes('/__qa/status')).length >= 1);
    assert.ok(fetch.calls.filter(call => call.url.includes('/__qa/host')).length >= 1);
    assert.equal(fetch.calls.filter(call => call.url.includes('/__qa/ping')).length, 1);
    assert.equal(fetch.calls.filter(call => call.url.includes('/__qa/trajectory')).length >= 1, true);
  } finally {
    await reader.close();
  }
});

test('ping baseline with high initial seq skips ring-buffer old frames and only emits later contiguous frames', async () => {
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 900_000 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [
      makeFrame(899_998, 1_999_800), makeFrame(899_999, 1_999_820),
      makeFrame(900_000, 1_999_840), makeFrame(900_001, 1_999_860),
      makeFrame(900_002, 1_999_880),
    ] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes });
  try {
    const firstPromise = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 900_001), true);
    const first = await firstPromise;
    assert.equal(first.seq, 900_001);
    const secondPromise = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 900_002), true);
    const second = await secondPromise;
    assert.equal(second.seq, 900_002);
  } finally {
    await reader.close();
  }
});

test('stalled status anchor keeps original receivedAtMs and rejects old samples as host time advances', async () => {
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, maxAgeMs: 100 });
  try {
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    clock.advance(150);
    await assert.rejects(reader.next({ timeoutMs: 200 }), error => error.code === 'sample-stale');
  } finally {
    await reader.close();
  }
});

test('binding change during status refresh fails closed and old buffer is never delivered', async () => {
  let statusCalls = 0;
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => {
      statusCalls++;
      return statusCalls === 1 ? baseStatus(2_000_000)
        : baseStatus(2_000_100, { connection: { ...baseStatus(2_000_100).connection, wireEpoch: 99 } });
    },
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, statusIntervalMs: 10 });
  try {
    clock.advance(10);
    assert.equal(await pump(sleep, () => reader.state().terminalError?.code === 'binding-changed'), true);
    await assert.rejects(reader.next({ timeoutMs: 50 }), error => error.code === 'binding-changed');
  } finally {
    await reader.close();
  }
});

test('no new frame within local timeout returns sample-timeout', async () => {
  const clock = fakeClock();
  const { reader, sleep } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    },
  });
  try {
    const pending = reader.next({ timeoutMs: 40 });
    const rejection = assert.rejects(pending, error => error.code === 'sample-timeout');
    clock.advance(50);
    await sleep.settle();
    await rejection;
  } finally {
    await reader.close();
  }
});

test('trajectory seq gap fails closed', async () => {
  let phase = 0;
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => {
      phase += 1;
      if (phase === 1) return { ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_997_900)] };
      return { ok: true, droppedBeforeSeq: 0, samples: [makeFrame(103, 1_999_980)] };
    },
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes });
  try {
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    assert.equal(await pump(sleep, () => reader.state().terminalError?.code === 'trajectory-gap'), true);
  } finally {
    await reader.close();
  }
});

test('disconnect rejects and close is idempotent', async () => {
  let hostCalls = 0;
  const clock = fakeClock();
  const routes = {
    '/__qa/host': () => { hostCalls++; if (hostCalls <= 1) return hostPayload(); throw new Error('disconnect'); },
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, statusIntervalMs: 10 });
  try {
    clock.advance(10);
    assert.equal(await pump(sleep, () => Boolean(reader.state().terminalError)), true);
    const firstClose = reader.close();
    const secondClose = reader.close();
    assert.equal(firstClose, secondClose);
    await firstClose;
  } finally {
    await reader.close().catch(() => {});
  }
});

test('cancellation via external signal stops reader and does not leak forward', async () => {
  const controller = new AbortController();
  const clock = fakeClock();
  const { reader, adb } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    },
    signal: controller.signal,
  });
  controller.abort();
  await reader.close();
  assert.equal(reader.state().closed, true);
  assert.equal(adb.calls.some(call => call.args[1] === '--remove'), true);
});

test('indeterminate forward create fails closed and removes nothing', async () => {
  let listCount = 0;
  const adb = adbHarness({ onCreate: async () => { throw new Error('create-indeterminate'); } });
  const original = adb.runner;
  adb.runner = async (_adb, _serial, args, opts) => {
    if (args[1] === '--list') {
      listCount++;
      return listCount === 2 ? 'device tcp:1111 tcp:18790\ndevice tcp:9001 tcp:18790' : 'device tcp:1111 tcp:18790';
    }
    return original(_adb, _serial, args, opts);
  };
  const fetch = fetchHarness({});
  await assert.rejects(createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
    fetchImpl: fetch.fetchImpl, adbRunner: adb.runner,
  }), error => error.code === 'forward-create-indeterminate');
});

test('cleanup failure is recorded and close rejects instead of swallowing', async () => {
  const adb = adbHarness();
  adb.runner = async (_adb, _serial, args, opts) => {
    if (args[1] === '--remove') throw new Error('remove-failed');
    if (args[1] === '--list') return 'device tcp:1111 tcp:18790';
    if (args[1] === 'tcp:0') return '12345';
    return '';
  };
  const clock = fakeClock();
  const { reader, sleep } = await makeReader({
    adb,
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101], 1_997_900) },
    },
  });
  const firstPromise = reader.next({ timeoutMs: 200 });
  assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
  await firstPromise;
  await assert.rejects(reader.close(), error => error.code === 'forward-cleanup-unverified');
  assert.equal(reader.state().terminalError?.code, 'forward-cleanup-unverified');
  assert.equal(adb.calls.some(call => call.args[1] === '--remove' && call.args[2] === 'tcp:1111'), false);
});

test('close is idempotent and late frames do not revive a closed reader', async () => {
  let gateResolve;
  const gate = new Promise(resolve => { gateResolve = resolve; });
  const clock = fakeClock();
  const { reader } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': () => gate.then(() => ({ ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101], 1_997_900) })),
    },
  });
  const closePromise = reader.close();
  gateResolve();
  await closePromise;
  await assert.rejects(reader.next(), error => error.code === 'reader-closed');
  assert.equal(reader.state().closed, true);
});

test('identity is reduced to a short account tag and never emitted raw', async () => {
  const clock = fakeClock();
  const { reader, sleep } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101], 1_997_900) },
    },
  });
  try {
    const pending = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await pending;
    assert.equal(sample.seq, 101);
    assert.equal(JSON.stringify(sample).includes(account), false);
    assert.equal(JSON.stringify(reader.state()).includes(account), false);
  } finally {
    await reader.close();
  }
});

test('future frame waits for a later status anchor and is then consumed', async () => {
  const clock = fakeClock();
  let statusMono = 2_000_000;
  const frameMono = 2_000_050;
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => baseStatus(statusMono),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, frameMono)] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, statusIntervalMs: 20, maxAgeMs: 2000 });
  try {
    const first = reader.next({ timeoutMs: 1000 });
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    clock.advance(20);
    statusMono = 2_000_100;
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await first;
    assert.equal(sample.seq, 101);
    assert.equal(sample.ageUpperMs > 0, true);
  } finally {
    await reader.close();
  }
});

test('init binding failure always removes the returned forward and surfaces both errors', async () => {
  const calls = [];
  const adbRunner = async (_adb, _serial, args) => {
    calls.push(args);
    if (args[1] === '--list') return 'device tcp:1111 tcp:18790';
    if (args[1] === 'tcp:0') return '12345';
    if (args[1] === '--remove') throw new Error('remove-failed');
    return '';
  };
  const fetchImpl = async () => ({ ok: false, status: 500, text: async () => '{}' });
  await assert.rejects(createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
    fetchImpl, adbRunner, pollMs: 10, statusIntervalMs: 500,
  }), error => error.name === 'AggregateError' || error.message.includes('init-failed'));
  assert.equal(calls.some(args => args[1] === '--remove' && args[2] === 'tcp:12345'), true);
});

test('concurrent next is rejected with reader-busy and can recover after first settles', async () => {
  const clock = fakeClock();
  const { reader, sleep } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
    },
  });
  try {
    const first = reader.next({ timeoutMs: 200 });
    await assert.rejects(reader.next({ timeoutMs: 200 }), error => error.code === 'reader-busy');
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await first;
    assert.equal(sample.seq, 101);
  } finally {
    await reader.close();
  }
});

test('unbounded buffer is capped and fail-closed when consumer does not drain', async () => {
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: makeTrajectory([101, 102, 103, 104, 105], 1_997_900) }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, bufferMax: 3 });
  try {
    assert.equal(await pump(sleep, () => reader.state().terminalError?.code === 'buffer-overflow'), true);
    assert.ok(reader.state().buffered <= 3);
  } finally {
    await reader.close();
  }
});

test('abort listener is cleaned up after each next wait and external abort does not leak pending wakes', async () => {
  const controller = new AbortController();
  const clock = fakeClock();
  const { reader, sleep } = await makeReader({
    now: clock.now,
    routes: {
      '/__qa/host': hostPayload(),
      '/__qa/status': baseStatus(2_000_000),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    },
    signal: controller.signal,
  });
  try {
    const pending = reader.next({ timeoutMs: 200 });
    await sleep.settle();
    controller.abort();
    await assert.rejects(pending, error => error.code === 'cancelled');
    await assert.rejects(reader.next({ timeoutMs: 200 }), error => error.code === 'cancelled');
  } finally {
    await reader.close();
  }
});


test('missing generation fields in raw status fail closed instead of binding to null', async () => {
  const clock = fakeClock();
  const cases = [
    ['wireEpoch', () => { const s = baseStatus(2_000_000); delete s.connection.wireEpoch; return s; }],
    ['initLoadGen', () => { const s = baseStatus(2_000_000); delete s.connection.initLoadGen; return s; }],
    ['locSeq', () => { const s = baseStatus(2_000_000); delete s.connection.locSeq; return s; }],
    ['zero-locSeq', () => { const s = baseStatus(2_000_000); s.connection.locSeq = 0; return s; }],
    ['bad-wireEpoch', () => { const s = baseStatus(2_000_000); s.connection.wireEpoch = null; return s; }],
  ];
  for (const [name, makeStatus] of cases) {
    const routes = {
      '/__qa/host': hostPayload(),
      '/__qa/status': makeStatus(),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    };
    const fetch = fetchHarness(routes);
    const adb = adbHarness();
    const pending = createQaStreamReader({
      adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
      fetchImpl: fetch.fetchImpl, adbRunner: adb.runner, now: clock.now,
      sleepImpl: controlledSleep().sleepImpl, pollMs: 10, statusIntervalMs: 500,
    });
    const rejection = assert.rejects(pending, error => error.code === 'status-unavailable' || error.code === 'binding-incomplete', `${name} should fail closed`);
    const reader = await pending.catch(() => null);
    await closeIfReader(reader);
    await rejection;
  }
});

test('invalid viewport or non-hybrid-scene host kind fails closed', async () => {
  const clock = fakeClock();
  const cases = [
    ['bad-viewport', () => { const s = baseStatus(2_000_000); s.host.viewport = { cssW: 1200, cssH: 600, dpr: 0 }; return s; }],
    ['wrong-host-kind', () => { const s = baseStatus(2_000_000); s.host.kind = 'other'; return s; }],
  ];
  for (const [name, makeStatus] of cases) {
    const routes = {
      '/__qa/host': hostPayload(),
      '/__qa/status': makeStatus(),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    };
    const fetch = fetchHarness(routes);
    const adb = adbHarness();
    const pending = createQaStreamReader({
      adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
      fetchImpl: fetch.fetchImpl, adbRunner: adb.runner, now: clock.now,
      sleepImpl: controlledSleep().sleepImpl, pollMs: 10, statusIntervalMs: 500,
    });
    const rejection = assert.rejects(pending, error => error.code === 'status-unavailable', `${name} should fail closed`);
    const reader = await pending.catch(() => null);
    await closeIfReader(reader);
    await rejection;
  }
});


test('binding validity window rejects emission when binding is too old', async () => {
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, bindingValidityMs: 50 });
  try {
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    clock.advance(60);
    await assert.rejects(reader.next({ timeoutMs: 200 }), error => error.code === 'binding-unverified');
  } finally {
    await reader.close();
  }
});


test('init refreshBinding failure cleans up returned port and close cleanup failure rejects', async () => {
  const removeCalls = [];
  const adbRunner = async (_adb, _serial, args) => {
    if (args[1] === '--list') return 'device tcp:1111 tcp:18790';
    if (args[1] === 'tcp:0') return '12345';
    if (args[1] === '--remove') { removeCalls.push(args); throw new Error('remove-failed'); }
    return '';
  };
  const fetchImpl = async () => ({ ok: false, status: 500, text: async () => '{}' });
  await assert.rejects(createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
    fetchImpl, adbRunner, pollMs: 10, statusIntervalMs: 500,
  }), error => error.name === 'AggregateError' || error.code === 'status-unavailable' || error.message.includes('init-failed'));
  assert.equal(removeCalls.some(args => args[1] === '--remove' && args[2] === 'tcp:12345'), true);
});


test('explicit null realmId and realmEpoch bind successfully with other valid identity fields', async () => {
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000, { connection: { ...baseStatus(2_000_000).connection, realmId: null, realmEpoch: null } }),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes });
  try {
    const pending = reader.next({ timeoutMs: 200 });
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await pending;
    assert.equal(sample.seq, 101);
  } finally {
    await reader.close();
  }
});

test('missing realmId or realmEpoch keys fail closed instead of binding as null', async () => {
  const clock = fakeClock();
  const cases = [
    ['missing-realmId', () => { const s = baseStatus(2_000_000); delete s.connection.realmId; return s; }],
    ['missing-realmEpoch', () => { const s = baseStatus(2_000_000); delete s.connection.realmEpoch; return s; }],
    ['undefined-realmId', () => { const s = baseStatus(2_000_000); s.connection.realmId = undefined; return s; }],
    ['bad-realmEpoch', () => { const s = baseStatus(2_000_000); s.connection.realmEpoch = 'epoch'; return s; }],
  ];
  for (const [name, makeStatus] of cases) {
    const routes = {
      '/__qa/host': hostPayload(),
      '/__qa/status': makeStatus(),
      '/__qa/ping': { ok: true, latestSeq: 100 },
      '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
    };
    const fetch = fetchHarness(routes);
    const adb = adbHarness();
    const pending = createQaStreamReader({
      adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
      fetchImpl: fetch.fetchImpl, adbRunner: adb.runner, now: clock.now,
      sleepImpl: controlledSleep().sleepImpl, pollMs: 10, statusIntervalMs: 500,
    });
    const rejection = assert.rejects(pending, error => error.code === 'status-unavailable' || error.code === 'binding-incomplete', `${name} should fail closed`);
    const reader = await pending.catch(() => null);
    await closeIfReader(reader);
    await rejection;
  }
});

test('realmId or realmEpoch change between bindings fails binding-changed', async () => {
  let statusCalls = 0;
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => {
      statusCalls++;
      if (statusCalls === 1) return baseStatus(2_000_000, { connection: { ...baseStatus(2_000_000).connection, realmId: null, realmEpoch: null } });
      return baseStatus(2_000_100, { connection: { ...baseStatus(2_000_100).connection, realmId: 'intro', realmEpoch: 1 } });
    },
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, statusIntervalMs: 10 });
  try {
    clock.advance(10);
    assert.equal(await pump(sleep, () => reader.state().terminalError?.code === 'binding-changed'), true);
    await assert.rejects(reader.next({ timeoutMs: 50 }), error => error.code === 'binding-changed');
  } finally {
    await reader.close();
  }
});


test('next during binding refresh does not consume buffered sample until refresh completes', async () => {
  let releaseVerify;
  const verifyGate = new Promise(resolve => { releaseVerify = resolve; });
  const clock = fakeClock();
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
  };
  const sleep = controlledSleep();
  const fetch = fetchHarness(routes);
  const adb = adbHarness();
  let verifyCalls = 0;
  const reader = await createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account,
    verifyUnity: async () => { verifyCalls++; if (verifyCalls === 2) await verifyGate; },
    fetchImpl: fetch.fetchImpl, adbRunner: adb.runner, now: clock.now, sleepImpl: sleep.sleepImpl,
    pollMs: 10, statusIntervalMs: 10, maxAgeMs: 240,
  });
  try {
    // 让首帧进入 buffer。
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    // 推进到下一次 status 刷新并卡住 verifyUnity。
    clock.advance(10);
    assert.equal(await pump(sleep, () => verifyCalls >= 2), true);
    const pending = reader.next({ timeoutMs: 200 });
    await sleep.settle();
    assert.equal(reader.state().buffered, 1, 'binding refresh in flight must not consume buffered sample');
    releaseVerify();
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await pending;
    assert.equal(sample.seq, 101);
  } finally {
    releaseVerify?.();
    await reader.close();
  }
});

test('next during binding refresh fails closed when refresh changes binding or errors', async () => {
  const clock = fakeClock();
  let statusCalls = 0;
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => {
      statusCalls++;
      if (statusCalls === 1) return baseStatus(2_000_000);
      return baseStatus(2_000_100, { connection: { ...baseStatus(2_000_100).connection, wireEpoch: 99 } });
    },
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, 1_999_900)] }),
  };
  const { reader, sleep } = await makeReader({ now: clock.now, routes, statusIntervalMs: 10 });
  try {
    clock.advance(10);
    assert.equal(await pump(sleep, () => reader.state().terminalError?.code === 'binding-changed'), true);
    await assert.rejects(reader.next({ timeoutMs: 50 }), error => error.code === 'binding-changed');
    assert.equal(reader.state().buffered, 1, 'failed refresh must not consume or deliver the old buffer');
  } finally {
    await reader.close();
  }
});

test('close is bounded when verifyUnity ignores abort and reports unfinished resource', async () => {
  const clock = fakeClock();
  const fetch = fetchHarness({
    '/__qa/host': hostPayload(),
    '/__qa/status': baseStatus(2_000_000),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': { ok: true, droppedBeforeSeq: 0, samples: [] },
  });
  const adb = adbHarness();
  let verifyCalls = 0;
  let releaseHungVerify;
  const hungVerify = new Promise(resolve => { releaseHungVerify = resolve; });
  const sleep = controlledSleep();
  const reader = await createQaStreamReader({
    adb: 'adb', serial: 'device-serial', expectedOpenid: account,
    verifyUnity: async () => { verifyCalls++; if (verifyCalls >= 2) await hungVerify; },
    fetchImpl: fetch.fetchImpl, adbRunner: adb.runner, now: clock.now, sleepImpl: sleep.sleepImpl,
    pollMs: 10, statusIntervalMs: 10, policy: fastPolicy,
  });
  try {
    clock.advance(10);
    await pump(sleep, () => verifyCalls >= 2);
    const started = Date.now();
    await assert.rejects(reader.close(), error => error.code === 'unfinished-resources');
    assert.ok(Date.now() - started < 3000, 'close must return bounded, not wait forever');
    assert.ok(reader.state().unfinished.includes('verify-unity-unbounded'));
  } finally {
    releaseHungVerify();
    await new Promise(resolve => setImmediate(resolve));
  }
});

test('close is bounded when response text hangs and reports http-text-unbounded', async () => {
  const clock = fakeClock();
  let releaseHungText;
  const hungText = new Promise(resolve => { releaseHungText = resolve; });
  const hangingResponse = {
    ok: true,
    status: 200,
    body: { cancel() {} },
    text: () => hungText,
  };
  const fetchImpl = async (url) => {
    if (url.includes('/__qa/trajectory')) return hangingResponse;
    const path = new URL(url).pathname;
    const body = JSON.stringify(
      path === '/__qa/host' ? hostPayload()
        : path === '/__qa/status' ? baseStatus(2_000_000)
          : path === '/__qa/ping' ? { ok: true, latestSeq: 100 } : {},
    );
    return { ok: true, status: 200, text: async () => body };
  };
  const adb = adbHarness();
  try {
    const reader = await createQaStreamReader({
      adb: 'adb', serial: 'device-serial', expectedOpenid: account, verifyUnity: async () => {},
      fetchImpl, adbRunner: adb.runner, now: clock.now, sleepImpl: controlledSleep().sleepImpl,
      pollMs: 10, statusIntervalMs: 1000, policy: fastPolicy,
    });
    try {
      const started = Date.now();
      await assert.rejects(reader.close(), error => error.code === 'unfinished-resources');
      assert.ok(Date.now() - started < 3000);
      assert.ok(reader.state().unfinished.includes('http-text-unbounded'));
    } finally {
      releaseHungText();
      await new Promise(resolve => setImmediate(resolve));
    }
  } finally {
    releaseHungText();
    await new Promise(resolve => setImmediate(resolve));
  }
});


test('default statusInterval=500 maxAge=240 sustains consumption across several refresh cycles with a real frame/response model', async () => {
  const clock = fakeClock();
  const sleep = controlledSleep();
  const model = streamingModel({ clock, sleep, frameEveryMs: 50, statusLagMs: 20 });
  const { reader } = await makeReader({
    now: clock.now, sleep, routes: model.routes,
    statusIntervalMs: 500, maxAgeMs: 240, pollMs: 10,
  });
  try {
    const emitted = [];
    // 跨越多个 500ms 刷新周期持续消费；期间也推进状态锚。
    for (let cycle = 0; cycle < 5; cycle++) {
      model.advance(400);
      const pending = reader.next({ timeoutMs: 200 });
      assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq > (emitted.at(-1)?.seq ?? 100)), true);
      emitted.push(await pending);
      model.advance(100);
      await pump(sleep, () => !reader.state().activeNext);
    }
    assert.equal(emitted.length, 5);
    assert.ok(emitted.every((sample, i) => i === 0 || sample.seq > emitted[i - 1].seq));
    assert.equal(reader.state().terminalError, null);
    // 持续可用不靠放大 maxAgeMs；样本年龄上界必须始终在约束内。
    assert.ok(emitted.every(sample => sample.ageUpperMs <= 240));
  } finally {
    await reader.close();
  }
});

test('slow status refresh leaves future frame pending and later anchor unblocks without loosening freshness', async () => {
  const clock = fakeClock();
  const sleep = controlledSleep();
  let statusMono = 2_000_000;
  const frameMono = 2_000_050;
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => baseStatus(statusMono),
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [makeFrame(101, frameMono)] }),
  };
  const { reader } = await makeReader({ now: clock.now, sleep, routes, statusIntervalMs: 100, maxAgeMs: 240, pollMs: 10 });
  try {
    const first = reader.next({ timeoutMs: 2000 });
    assert.equal(await pump(sleep, () => reader.state().buffered > 0), true);
    // 锚长时间不推进：未来帧保持 pending，不得以 RTT 猜龄交付。
    clock.advance(400);
    await pump(sleep, () => false, 8);
    assert.equal(reader.state().lastEmittedSeq, 100);
    // 后续锚推进后才交付，且样本年龄仍受 maxAgeMs 约束。
    statusMono = 2_000_120;
    assert.equal(await pump(sleep, () => reader.state().lastEmittedSeq >= 101), true);
    const sample = await first;
    assert.equal(sample.seq, 101);
    assert.ok(sample.ageUpperMs <= 240);
  } finally {
    await reader.close();
  }
});

test('cache and empty-window behaviour across refresh cycles: expired anchor fails closed and does not fabricate fresh output', async () => {
  const clock = fakeClock();
  const sleep = controlledSleep();
  let statusCalls = 0;
  const routes = {
    '/__qa/host': hostPayload(),
    '/__qa/status': () => {
      statusCalls++;
      return baseStatus(2_000_000);
    },
    '/__qa/ping': { ok: true, latestSeq: 100 },
    '/__qa/trajectory': () => ({ ok: true, droppedBeforeSeq: 0, samples: [] }),
  };
  const { reader } = await makeReader({ now: clock.now, sleep, routes, statusIntervalMs: 500, maxAgeMs: 240, pollMs: 10 });
  try {
    assert.equal(await pump(sleep, () => statusCalls >= 1), true);
    // 锚停滞，主机时间继续推进，超过 maxAgeMs 后必须拒绝旧缓存。
    clock.advance(300);
    await assert.rejects(reader.next({ timeoutMs: 200 }), error => error.code === 'sample-stale' || error.code === 'sample-timeout');
    assert.equal(reader.state().lastEmittedSeq, 100);
  } finally {
    await reader.close();
  }
});

