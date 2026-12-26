/**
 * Low-latency QA trajectory reader (independent device adapter, optional).
 *
 * 用途：把一个 run 的 QA forward 独占持有，持续异步读取 `/__qa/trajectory`，
 * 减少现有 `qa-motion.mjs` 每次样本都重建 forward 与串行读取
 * host/status/ping 的固定延迟。本 adapter 暂不接入生产 walk reader，也不修改
 * `qa-motion.mjs`、`walk-coach.mjs` 或任何 product/PC 代码。
 *
 * 资源与门禁：只清理本 run 创建并明确返回 port 的 forward；创建结果不确定时
 * 绝不按 forward diff 认领未知端口，只记录 `unverified` 并失败停止。close 是
 * 幂等的，并且必须等待后台任务与清理到达终态。所有错误 fail-closed，不会把
 * 迟到帧、断线帧或绑定变化帧重新标成有效样本。账号标识只保留 sha256 前 12 位
 * tag；不返回 openid、token、设备串号或原始 QA payload。
 *
 * 时序基线与缓冲：启动时以 QA ping 的 `latestSeq` 建立 cursor 基线，只接收其
 * 后连续的新帧；ring buffer 中不高于 cursor 的旧帧一律忽略。样本缓冲有上界，
 * 消费者不及时取走会 fail-closed（buffer-overflow），不会无限增长。并发 next
 * 明确拒绝（reader-busy）；等待使用的 abort listener 每次都会清理。
 */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { resolveAndroidRunPolicy, createTimingRecorder, createTaskTracker, boundedSignal } from '../framework/runtime-policy.mjs';
import { parseForwardLines, diffForwards } from './qa-diag.mjs';
import { createQaSceneToken } from './qa-motion.mjs';

const QA_TCP_PORT = 18790;
const int = n => Number.isSafeInteger(n) && n >= 0;
const finite = n => Number.isFinite(n);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 账号标签只保留 sha256 前 12 位，避免泄露 openid。 */
function accountTag(openid) {
  if (typeof openid !== 'string' || !openid) throw new Error('stream-reader-account-invalid');
  return `sha256:${createHash('sha256').update(openid).digest('hex').slice(0, 12)}`;
}

/**
 * 从 raw host 中选唯一 fresh hybrid-scene agent。与 `qa-motion` 同口径：
 * hostKind 必须为 hybrid-scene，ageMs 在 [0,25000)。零个或多个都返回 null。
 */
function sceneAgent(host) {
  const agents = Array.isArray(host?.agents) ? host.agents : [];
  const active = agents.filter(a => a?.hostKind === 'hybrid-scene' && typeof a.agentId === 'string' &&
    a.agentId.length > 0 && finite(a.ageMs) && a.ageMs >= 0 && a.ageMs < 25_000);
  return active.length === 1 ? active[0] : null;
}

/** GET JSON；非 2xx、坏 JSON、非对象一律抛错。所有响应均通过注入的 fetch。 */
async function getJson(fetchImpl, url, timeoutMs, signal, unfinished = []) {
  const response = await withDeadline(
    () => fetchImpl(url, { signal: boundedSignal(timeoutMs, signal) }),
    timeoutMs,
    'http-request-timeout',
    () => unfinished.push('fetch-unbounded'),
  );
  const raw = await withDeadline(
    () => Promise.resolve(response).then(res => res.text()),
    timeoutMs,
    'http-read-timeout',
    () => {
      unfinished.push('http-text-unbounded');
      try { response.body?.cancel?.(); } catch { /* 终止流失败时仍 fail-closed */ }
    },
  );
  let json = null;
  try { json = JSON.parse(raw); } catch { /* fail below */ }
  if (!response.ok || !json || typeof json !== 'object') throw new Error(`qa-stream: http-${response.status}-${json ? 'ok' : 'invalid-json'}`);
  return json;
}

/**
 * 有界等待底层异步工作。超时只说明“本轮无法证明已终止”，不是底层终止本身；
 * 调用方仍需通过 AbortSignal / body.cancel 等真实机制终止底层，无法终止的
 * 非协作回调（例如忽略 signal 的 verifyUnity）会通过 onTimeout 记录为未完成。
 */
async function withDeadline(work, timeoutMs, code, onTimeout) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    const cleanupTimer = () => {
      if (timer) { clearTimeout(timer); timer = null; }
    };
    const settle = fn => value => {
      if (done) return;
      done = true;
      cleanupTimer();
      fn(value);
    };
    const fireTimeout = () => {
      if (done) return;
      done = true;
      timer = null;
      try { onTimeout?.(); } catch { /* 记录失败不改变错误码 */ }
      reject(streamError(code));
    };
    timer = setTimeout(fireTimeout, timeoutMs);
    Promise.resolve().then(work).then(settle(resolve), settle(reject));
  });
}

/** 异步 ADB runner；AbortSignal 传给 execFile，取消能终止子进程。 */
function defaultAdbRunner(adb, serial, args, { timeout = 2000, signal, ignoreFailure = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(adb, ['-s', serial, ...args], { encoding: 'utf8', timeout, signal, stdio: ['ignore', 'pipe', 'pipe'] },
      (error, stdout) => {
        if (error) return ignoreFailure ? resolve('') : reject(error);
        resolve(String(stdout).trim());
      });
  });
}

/** 失败状态统一为带 code 的错误；不携带原始 payload。 */
function streamError(code, cause) {
  const error = new Error(`qa-stream: ${code}`);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

/**
 * 打开一个低延迟 QA 流式 reader。此处只做参数校验和 forward/绑定初始化；
 * 成功返回带 `next/close/state` 的 reader。`fetchImpl` 与 `adbRunner` 可注入，
 * 便于离线 mock 真实调用链；默认不触碰真机。
 *
 * @param {Object} opts
 * @param {string} opts.adb adb 可执行文件路径
 * @param {string} opts.serial 唯一设备序列（仅传给 adb，不回显/记录）
 * @param {string} opts.expectedOpenid 期望账号 openid（只派生 sha256 tag）
 * @param {Function} opts.verifyUnity 每次绑定校验前调用；返回 Promise 或抛错
 * @param {Function} [opts.fetchImpl] 可注入 fetch，默认 global fetch
 * @param {Function} [opts.adbRunner] 可注入异步 ADB runner
 * @param {Object} [opts.policy] framework policy 快照
 * @param {number} [opts.pollMs=50] trajectory 轮询间隔
 * @param {number} [opts.statusIntervalMs=500] 周期性 status/host 校验间隔
 * @param {number} [opts.maxAgeMs=240] 样本年龄上界
 * @param {number} [opts.sampleTimeoutMs] next 等待新鲜样本的局部超时
 * @param {number} [opts.bufferMax=64] 未消费样本缓冲上界，超过 fail-closed
 * @param {number} [opts.bindingValidityMs] 绑定验证有效窗口，默认 max(statusIntervalMs,maxAgeMs)+pollMs*2
 * @param {Function} [opts.now] 可注入主机单调时钟，默认 performance.now
 * @param {Function} [opts.sleepImpl] 可注入轮询延迟，默认 setTimeout
 * @param {AbortSignal} [opts.signal] 外部取消信号
 * @returns {Promise<Object>} reader
 */
export async function createQaStreamReader({
  adb,
  serial,
  expectedOpenid,
  verifyUnity,
  fetchImpl = globalThis.fetch,
  adbRunner = defaultAdbRunner,
  policy = resolveAndroidRunPolicy(),
  pollMs = 50,
  statusIntervalMs = 500,
  maxAgeMs = 240,
  sampleTimeoutMs = policy.qa.sampleMs,
  bufferMax = 64,
  bindingValidityMs = Math.min(60_000, Math.max(statusIntervalMs, maxAgeMs) + pollMs * 2),
  anchorRefreshMarginMs = Math.max(pollMs, 1),
  now = () => performance.now(),
  sleepImpl = sleep,
  signal,
  timing = createTimingRecorder(),
  tracker = createTaskTracker(),
} = {}) {
  if (!adb || !serial || !expectedOpenid || typeof verifyUnity !== 'function') throw streamError('arguments-invalid');
  if (typeof fetchImpl !== 'function' || typeof adbRunner !== 'function' || typeof now !== 'function' ||
      typeof sleepImpl !== 'function') throw streamError('runner-invalid');
  if (![pollMs, statusIntervalMs, maxAgeMs, sampleTimeoutMs, bindingValidityMs, anchorRefreshMarginMs].every(n => finite(n) && n > 0))
    throw streamError('timing-invalid');
  if (!int(bufferMax) || bufferMax === 0 || bufferMax > 1024) throw streamError('timing-invalid');
  if (pollMs > 500 || statusIntervalMs > 20_000 || maxAgeMs > 2000 || sampleTimeoutMs > policy.qa.httpMs)
    throw streamError('timing-invalid');
  if (bindingValidityMs > 60_000) throw streamError('timing-invalid');
  if (maxAgeMs <= anchorRefreshMarginMs) throw streamError('timing-invalid');

  const expectedTag = accountTag(expectedOpenid);
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const onOuterAbort = () => controller.abort(streamError('cancelled'));
  signal?.addEventListener('abort', onOuterAbort, { once: true });

  let hostPort = null;
  let closed = false;
  let closePromise = null;
  let terminalError = null;
  let lastEmittedSeq = -1;
  let cursor = 0;
  let wakeNext = null;
  let activeNext = false;
  let binding = null;
  let statusAnchor = null;
  let lastAnchorMonoMs = -1;
  let lastSampleMonoMs = -1;
  const buffer = [];
  const unfinished = [];
  let bindingVerifiedAtMs = -1;
  let bindingRefreshInFlight = false;
  let lastStatusAt = now();
  let refreshChain = Promise.resolve();

  /** 终止后台循环并只记录第一个 fail-closed 错误；不吞 cleanup 失败。 */
  const failTerminal = error => {
    if (!terminalError) terminalError = error;
    controller.abort(error);
  };

  /** 唤醒正在等待 next 的读者；唤醒前清空句柄，避免重复唤醒。 */
  const notifyNext = () => {
    if (wakeNext) { const wake = wakeNext; wakeNext = null; wake(); }
  };

  /** 串行化状态锚刷新；成功时更新锚调度基线，失败向调用者传播。 */
  const requestAnchorRefresh = base => {
    const run = refreshChain.then(async () => {
      await refreshBinding(base);
      lastStatusAt = now();
    });
    refreshChain = run.catch(() => {});
    return run;
  };

  /** 计算当前锚的年龄上界；无锚或锚已过期返回 Infinity。 */
  const anchorAgeUpperMs = () => statusAnchor
    ? statusAnchor.rttMs + Math.max(0, now() - statusAnchor.receivedAtMs) : Infinity;

  /** 建立一次独占 forward 并返回 base。创建不确定时不认领 diff 端口。 */
  const acquireForward = () => tracker.track('qa.stream.forward.acquire', () => (async () => {
    const baseline = await timing.time('qa.stream.forward.baseline', () =>
      adbRunner(adb, serial, ['forward', '--list'], { timeout: policy.qa.forward.listMs, signal: combined }));
    const before = parseForwardLines(String(baseline).split(/\r?\n/));
    let allocated;
    try {
      allocated = await timing.time('qa.stream.forward.create', () =>
        adbRunner(adb, serial, ['forward', 'tcp:0', `tcp:${QA_TCP_PORT}`],
          { timeout: policy.qa.forward.createMs, signal: combined }));
    } catch (createError) {
      let after;
      try {
        after = await timing.time('qa.stream.forward.reconcile', () =>
          adbRunner(adb, serial, ['forward', '--list'], { timeout: policy.qa.forward.listMs,
            signal: AbortSignal.timeout(policy.qa.forward.listMs) }));
      } catch {
        timing.record('qa.stream.forward.ownership', 0, 'unverified');
        throw streamError('forward-create-indeterminate', createError);
      }
      const candidates = diffForwards(parseForwardLines(String(after).split(/\r?\n/)), before)
        .filter(row => row.remote === `tcp:${QA_TCP_PORT}` && /^tcp:\d+$/.test(row.local));
      timing.record('qa.stream.forward.ownership.diff', 0, String(candidates.length));
      timing.record('qa.stream.forward.ownership', 0, 'unverified');
      throw streamError('forward-create-indeterminate', createError);
    }
    if (!/^\d+$/.test(String(allocated))) throw streamError('forward-create-unavailable');
    hostPort = String(allocated);
    timing.record('qa.stream.forward.ownership', 0, 'returned-port');
    return `http://127.0.0.1:${hostPort}`;
  })());

  /** 低频绑定快照：host + status + 单次 status RTT。 */
  const refreshBinding = base => tracker.track('qa.stream.binding.refresh', () => (async () => {
    bindingRefreshInFlight = true;
    try {
    await withDeadline(
      () => verifyUnity(),
      policy.qa.httpMs,
      'verify-unity-timeout',
      () => unfinished.push('verify-unity-unbounded'),
    );
    const host = await getJson(fetchImpl, `${base}/__qa/host`, policy.qa.httpMs, combined, unfinished);
    const agent = sceneAgent(host);
    if (!agent) throw streamError('scene-agent-ambiguous');
    const started = now();
    const statusRaw = await getJson(fetchImpl, `${base}/__qa/status`, policy.qa.httpMs, combined, unfinished);
    const receivedAtMs = now();
    const rttMs = Math.max(0, receivedAtMs - started);
    const status = projectStreamStatus(statusRaw, expectedTag);
    if (!status.ok) throw streamError('status-unavailable');
    if (!finite(status.monoMs) || (lastAnchorMonoMs >= 0 && status.monoMs < lastAnchorMonoMs))
      throw streamError('status-clock-invalid');
    const token = createQaSceneToken({ agentId: agent.agentId, connection: status.connection, actor: status.player.id, map: status.scene.locId });
    if (!token) throw streamError('binding-incomplete');
    const nextBinding = {
      agentId: agent.agentId,
      accountTag: status.connection.accountTag,
      wireEpoch: status.connection.wireEpoch,
      initLoadGen: status.connection.initLoadGen,
      locSeq: status.connection.locSeq,
      realmId: status.connection.realmId,
      realmEpoch: status.connection.realmEpoch,
      realmScene: status.connection.realmScene,
      actor: status.player.id,
      map: status.scene.locId,
      monoMs: status.monoMs,
      width: status.width,
      height: status.height,
    };
    if (binding && Object.keys(nextBinding).some(key => nextBinding[key] !== binding[key] &&
        key !== 'monoMs')) {
      throw streamError('binding-changed');
    }
    binding = nextBinding;
    // 停滞锚 fail-closed 的等价安全语义：status mono 未前进时保留原锚的
    // receivedAtMs，主机流逝时间继续累积，长期刷新不能把旧样本重新洗成新鲜。
    if (status.monoMs > lastAnchorMonoMs) {
      statusAnchor = { monoMs: status.monoMs, receivedAtMs, rttMs };
      lastAnchorMonoMs = status.monoMs;
    }
    bindingVerifiedAtMs = now();
    } catch (error) {
      // 绑定刷新失败必须立即落地为终态，避免 finally 唤醒 next 后、
      // loop rejection 尚未把 terminalError 落地时，next 读到旧缓存。
      failTerminal(error);
      throw error;
    } finally {
      bindingRefreshInFlight = false;
      notifyNext();
    }
  })());

  /** 启动基线：ping latestSeq 建立 cursor，只接收之后连续新帧。 */
  const readPingBaseline = base => tracker.track('qa.stream.ping.baseline', () => (async () => {
    const ping = await getJson(fetchImpl, `${base}/__qa/ping`, policy.qa.httpMs, combined, unfinished);
    if (ping?.ok !== true || !int(ping.latestSeq)) throw streamError('ping-baseline-unavailable');
    cursor = ping.latestSeq;
    lastEmittedSeq = cursor;
  })());

  /** 后台轨迹循环：按 seq 连续消费，缺帧/缓冲溢出立即 fail-closed。 */
  const loop = base => tracker.track('qa.stream.loop', () => (async () => {
    while (!combined.aborted) {
      // 锚按“剩余预算”动态触发：距离 maxAgeMs 的预算不足 margin 时提前刷新；
      // 周期上限仍由 statusIntervalMs 控制。这不是静态性能保证，而是运行时把
      // 旧锚拒之门外，避免把逼近上限的样本当作新鲜交付。
      const anchorRefreshDue = now() - lastStatusAt >= statusIntervalMs ||
        (statusAnchor && maxAgeMs - anchorAgeUpperMs() < anchorRefreshMarginMs);
      if (anchorRefreshDue) {
        await requestAnchorRefresh(base);
      }
      const q = new URLSearchParams({ since: String(cursor), limit: '64' });
      const payload = await getJson(fetchImpl, `${base}/__qa/trajectory?${q}`, policy.qa.httpMs, combined, unfinished);
      if (payload.ok !== true || !Array.isArray(payload.samples)) throw streamError('trajectory-unavailable');
      if (payload.droppedBeforeSeq !== 0) throw streamError('trajectory-gap');
      const fresh = payload.samples.filter(s => int(s?.seq) && s.seq > cursor);
      if (fresh.length) {
        if (fresh[0].seq !== cursor + 1 || fresh.some((s, i) => i > 0 && s.seq !== fresh[i - 1].seq + 1))
          throw streamError('trajectory-gap');
        for (const raw of fresh) {
          if (buffer.length >= bufferMax) throw streamError('buffer-overflow');
          if (lastSampleMonoMs >= 0 && raw.monoMs <= lastSampleMonoMs)
            throw streamError('sample-clock-invalid');
          const sample = projectStreamSample(raw, binding);
          if (!sample.ok) throw streamError(sample.reason);
          buffer.push(sample.value);
          cursor = raw.seq;
          lastSampleMonoMs = raw.monoMs;
        }
        notifyNext();
      }
      if (!combined.aborted) {
        await new Promise(resolve => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            combined.removeEventListener('abort', onAbort);
            resolve();
          };
          const onAbort = () => finish();
          combined.addEventListener('abort', onAbort, { once: true });
          sleepImpl(pollMs).then(finish, finish);
        });
      }
    }
  })());

  /** 移除本 run 明确拥有的 forward；失败只标记 unverified，不误删未知端口。 */
  const removeOwnedForward = () => tracker.track('qa.stream.forward.remove', () => (async () => {
    if (!hostPort) return;
    const port = hostPort;
    hostPort = null;
    timing.record('qa.stream.forward.cleanup', 0, 'normal');
    try {
      await timing.time('qa.stream.forward.remove', () =>
        adbRunner(adb, serial, ['forward', '--remove', `tcp:${port}`],
          { timeout: policy.qa.forward.removeMs, signal: AbortSignal.timeout(policy.qa.forward.removeMs) }));
      timing.record('qa.stream.forward.cleanup.result', 0, 'verified');
    } catch {
      timing.record('qa.stream.forward.cleanup.result', 0, 'unverified');
      throw streamError('forward-cleanup-unverified');
    }
  })());

  const base = await acquireForward();
  if (!base) throw streamError('forward-acquire-failed');
  try {
    await refreshBinding(base);
    await readPingBaseline(base);
  } catch (initError) {
    let initFailure = initError;
    if (unfinished.length) {
      const parts = unfinished.map(code => streamError(code));
      parts.unshift(initError);
      initFailure = parts.length === 1 ? parts[0] : new AggregateError(parts,
        `qa-stream: init-failed-with-unfinished-resources:${unfinished.join(',')}`);
      initFailure.code = initFailure.name === 'AggregateError' ? 'init-unfinished-resources' : initFailure.code;
    }
    try {
      await removeOwnedForward();
    } catch (cleanupError) {
      throw new AggregateError([initFailure, cleanupError], 'stream-init-failed-with-cleanup-failure');
    }
    throw initFailure;
  }
  bindingVerifiedAtMs = now();
  const loopPromise = loop(base);
  loopPromise.then(
    () => {},
    error => failTerminal(error),
  );

  /** 从缓冲中取首个 seq 严格大于上次已发序号的新鲜样本。 */
  const takeFresh = () => {
    const index = buffer.findIndex(sample => sample.seq > lastEmittedSeq);
    if (index < 0) return { sample: null, reason: 'no-sample' };
    const sample = buffer[index];
    if (!finite(sample.monoMs) || !statusAnchor || !finite(statusAnchor.monoMs)) return { sample: null, reason: 'no-anchor' };
    // 未来帧：设备 mono 晚于当前 status 锚，当前锚无法证明其新鲜度，必须等待
    // 后续 status 锚推进到至少该样本时间，不能猜龄。
    if (sample.monoMs > statusAnchor.monoMs) return { sample: null, reason: 'future-frame' };
    // 锚即将超过新鲜度预算（含 host 流逝）时，本轮不把旧样本交付为“新鲜”；
    // 要求消费者等待后台状态锚刷新，避免用逼近 maxAgeMs 的旧锚发样。
    const hostElapsedSinceAnchorMs = Math.max(0, now() - statusAnchor.receivedAtMs);
    const anchorAge = statusAnchor.rttMs + hostElapsedSinceAnchorMs;
    const anchorBudget = maxAgeMs - anchorAge;
    if (anchorBudget < anchorRefreshMarginMs) {
      if (anchorBudget <= 0) {
        const error = streamError('sample-stale');
        failTerminal(error);
        throw error;
      }
      return { sample: null, reason: 'anchor-expiring' };
    }
    const deviceAgeMs = Math.max(0, statusAnchor.monoMs - sample.monoMs);
    const ageUpperMs = deviceAgeMs + statusAnchor.rttMs + hostElapsedSinceAnchorMs;
    if (ageUpperMs > maxAgeMs) {
      const error = streamError('sample-stale');
      failTerminal(error);
      throw error;
    }
    buffer.splice(0, index + 1);
    lastEmittedSeq = sample.seq;
    return { sample: { ...sample, ageUpperMs: Math.ceil(ageUpperMs), timings: timing.drain() }, reason: 'fresh' };
  };

  return {
    /** 等待下一条未消费且新鲜的新样本；局部超时/取消都 fail-closed。 */
    async next({ timeoutMs = sampleTimeoutMs, signal: nextSignal } = {}) {
      if (activeNext) throw streamError('reader-busy');
      activeNext = true;
      try {
        if (closed) throw streamError('reader-closed');
        if (terminalError) throw terminalError;
        nextSignal?.throwIfAborted();
        const deadline = now() + timeoutMs;
        const externalAbort = nextSignal
          ? AbortSignal.any([nextSignal, combined])
          : combined;
        while (now() < deadline) {
          // 每次取缓冲前先检查终态/取消，绑定变化后的旧缓存绝不交付。
          if (terminalError) throw terminalError;
          if (closed) throw streamError('reader-closed');
          if (externalAbort.aborted) throw streamError('cancelled');
          // 绑定刷新中或绑定验证已过期时，不得消费缓冲；旧缓存/旧锚绝不交付。
          if (bindingRefreshInFlight) {
            // 等待刷新完成后再复核，不取走样本，也不使用旧锚发样。
            await new Promise(resolve => {
              let settled = false;
              const cleanup = () => {
                if (settled) return;
                settled = true;
                externalAbort.removeEventListener('abort', onAbort);
                if (wakeNext === finish) wakeNext = null;
              };
              const finish = () => { cleanup(); resolve(); };
              const onAbort = () => finish();
              wakeNext = finish;
              externalAbort.addEventListener('abort', onAbort, { once: true });
              sleepImpl(Math.min(pollMs, Math.max(1, deadline - now()))).then(finish, finish);
            });
            continue;
          } else if (bindingVerifiedAtMs < 0 || now() - bindingVerifiedAtMs > bindingValidityMs) {
            throw streamError('binding-unverified');
          }
          const taken = takeFresh();
          if (taken.reason !== 'no-sample') {
            if (taken.sample) return taken.sample;
            // future-frame / no-anchor / anchor-expiring：
            // 旧锚无法证明新鲜度或即将过期，不交付；等待后续状态锚推进。
            if (taken.reason === 'anchor-expiring') {
              requestAnchorRefresh(base).catch(() => {});
            }
          }
          if (now() >= deadline) break;
          await new Promise(resolve => {
            let settled = false;
            const cleanup = () => {
              if (settled) return;
              settled = true;
              externalAbort.removeEventListener('abort', onAbort);
              if (wakeNext === finish) wakeNext = null;
            };
            const finish = () => { cleanup(); resolve(); };
            const onAbort = () => finish();
            wakeNext = finish;
            externalAbort.addEventListener('abort', onAbort, { once: true });
            sleepImpl(Math.min(pollMs, Math.max(1, deadline - now()))).then(finish, finish);
          });
        }
        throw streamError('sample-timeout');
      } finally {
        activeNext = false;
      }
    },
    /** 幂等 close：先取消 loop/在途读取，再等待全部 tracked 任务与清理。 */
    close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        if (!closed) {
          closed = true;
          controller.abort(streamError('reader-closed'));
          signal?.removeEventListener('abort', onOuterAbort);
        }
        const closeErrors = [];
        await withDeadline(
          () => loopPromise.catch(() => {}),
          policy.qa.httpMs,
          'loop-close-timeout',
          () => unfinished.push('loop-close-unbounded'),
        ).catch(error => {
          if (error?.code === 'loop-close-timeout') return;
          closeErrors.push(error);
        });
        await withDeadline(
          () => tracker.settle(),
          policy.qa.httpMs,
          'tracker-close-timeout',
          () => unfinished.push('tracker-close-unbounded'),
        ).catch(error => {
          if (error?.code === 'tracker-close-timeout') return;
          closeErrors.push(error);
        });
        try {
          await withDeadline(
            () => removeOwnedForward(),
            policy.qa.forward.removeMs,
            'forward-close-timeout',
            () => unfinished.push('forward-close-unbounded'),
          );
        } catch (cleanupError) {
          if (cleanupError?.code === 'forward-close-timeout') {
            // 已通过 onTimeout 记录 unfinished，继续聚合其他资源。
          } else {
            closeErrors.push(cleanupError);
          }
        }
        if (unfinished.length) {
          const parts = unfinished.map(code => streamError(code)).concat(closeErrors);
          const pending = parts.length === 1 ? parts[0] : new AggregateError(parts,
            `qa-stream: unfinished-resources:${unfinished.join(',')}`);
          pending.code = 'unfinished-resources';
          failTerminal(pending);
          throw pending;
        }
        if (closeErrors.length) {
          if (closeErrors.length === 1) {
            failTerminal(closeErrors[0]);
            throw closeErrors[0];
          }
          const pending = new AggregateError(closeErrors, 'qa-stream: close-cleanup-failed');
          pending.code = 'unfinished-resources';
          failTerminal(pending);
          throw pending;
        }
      })();
      return closePromise;
    },
    /** 只读脱敏状态，不含账号/串号/openid。 */
    state() {
      return {
        closed,
        terminalError: terminalError ? { code: terminalError.code, message: terminalError.message } : null,
        cursor,
        buffered: buffer.length,
        lastEmittedSeq,
        activeNext,
        unfinished: [...unfinished],
        anchorAgeUpperMs: Number.isFinite(anchorAgeUpperMs()) ? Math.ceil(anchorAgeUpperMs()) : null,
        timing: timing.records(),
      };
    },
  };
}

/**
 * 投影 stream status 为绑定所需脱敏快照。仅保留已知字段，openid 只存 tag。
 * 与 `projectQaStatus` 对齐，但对绑定必需字段更严格：缺字段、非正整数
 * seq/epoch、非法 viewport、host kind 不一致或任一绑定字段缺失都返回
 * `{ok:false}`，避免把缺字段当作稳定 null 绑进 scene token。
 */
function projectStreamStatus(json, expectedTag) {
  if (!json || json.ok !== true) return { ok: false };
  const host = json.host ?? {};
  const connection = json.connection ?? {};
  const scene = json.scene ?? {};
  const player = json.player ?? {};
  const hybrid = host.hybrid ?? {};

  const openid = typeof connection.openid === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(connection.openid)
    ? connection.openid : null;
  const tag = openid ? accountTag(openid) : null;

  // realmId/realmEpoch 在产品源码中允许显式 null（intro 无州）；但 key 缺失
  // 是 schema 不可证，必须 fail-closed。绝不能把缺失 key 当成稳定 null 绑定。
  const hasRealmId = Object.prototype.hasOwnProperty.call(connection, 'realmId');
  const hasRealmEpoch = Object.prototype.hasOwnProperty.call(connection, 'realmEpoch');
  const realmIdOk = hasRealmId && (typeof connection.realmId === 'string' || connection.realmId === null);
  const realmEpochOk = hasRealmEpoch && (int(connection.realmEpoch) || connection.realmEpoch === null);

  const hostOk = typeof host.kind === 'string' && host.kind === 'hybrid-scene' &&
    hybrid.host3dWorldReady === true;
  const connectionOk = connection.hasServer === true && connection.routeReady === true &&
    connection.helloReceived === true && connection.awaitingInit === false &&
    realmIdOk && realmEpochOk &&
    connection.realmScene === 'prison' &&
    int(connection.wireEpoch) &&
    int(connection.initLoadGen) && int(connection.locSeq) && connection.locSeq > 0;
  const sceneOk = typeof scene.locId === 'string' && scene.locId === 'prison';
  const playerOk = player.present === true && player.alive === true &&
    int(player.id) && player.id > 0 &&
    [player.x, player.y, player.z].every(finite);
  const viewport = host.viewport ?? {};
  const viewportOk = finite(viewport.cssW) && finite(viewport.cssH) && finite(viewport.dpr) &&
    viewport.cssW > 0 && viewport.cssH > 0 && viewport.dpr > 0;
  const width = viewportOk ? Math.round(viewport.cssW * viewport.dpr) : null;
  const height = viewportOk ? Math.round(viewport.cssH * viewport.dpr) : null;

  const ok = Boolean(tag === expectedTag && hostOk && connectionOk && sceneOk &&
    playerOk && viewportOk && int(width) && int(height) && finite(json.monoMs));
  return {
    ok,
    monoMs: finite(json.monoMs) ? json.monoMs : null,
    width,
    height,
    scene: { locId: sceneOk ? scene.locId : null },
    player: { id: int(player.id) ? player.id : null, x: player.x, y: player.y, z: player.z },
    connection: {
      accountTag: tag,
      realmId: realmIdOk ? connection.realmId : null,
      realmEpoch: realmEpochOk ? connection.realmEpoch : null,
      realmScene: typeof connection.realmScene === 'string' ? connection.realmScene : null,
      wireEpoch: int(connection.wireEpoch) ? connection.wireEpoch : null,
      initLoadGen: int(connection.initLoadGen) ? connection.initLoadGen : null,
      locSeq: int(connection.locSeq) && connection.locSeq > 0 ? connection.locSeq : null,
    },
  };
}

/** 校验并投影单条 trajectory 样本；绑定变化/坏字段/非连续都会返回 ok:false。 */
function projectStreamSample(raw, binding) {
  if (!binding) return { ok: false, reason: 'binding-unavailable' };
  const fields = ['seq', 'monoMs', 'locSeq', 'x', 'y', 'z', 'vx', 'vz', 'camYaw', 'stickX', 'stickY'];
  if (!fields.every(key => key === 'locSeq' ? int(raw[key]) : finite(raw[key])))
    return { ok: false, reason: 'sample-invalid' };
  if (raw.locSeq !== binding.locSeq || raw.locId !== binding.map)
    return { ok: false, reason: 'sample-binding-changed' };
  return {
    ok: true,
    value: {
      seq: raw.seq,
      t: Math.round(raw.monoMs),
      monoMs: raw.monoMs,
      scene: createQaSceneToken({ agentId: binding.agentId, connection: binding, actor: binding.actor, map: binding.map }),
      map: binding.map,
      actor: binding.actor,
      x: raw.x,
      y: raw.y,
      z: raw.z,
      vx: raw.vx,
      vz: raw.vz,
      speed: Math.hypot(raw.vx, raw.vz),
      cameraYaw: raw.camYaw * 180 / Math.PI,
      input: { right: raw.stickX, forward: raw.stickY },
      active: true,
      w: binding.width,
      h: binding.height,
    },
  };
}












