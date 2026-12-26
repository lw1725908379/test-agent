/**
 * poll：统一轮询（产品状态驱动），替代各 spec / flow 自写的 waitFor / pollX。
 *
 * 成熟做法依据：
 *   - Playwright Best Practices：web-first 断言会自动等待与重试，禁止用「读一次再手动断言」；
 *     固定 sleep 不能当就绪判据（https://playwright.dev/docs/best-practices ）。
 *   - Google Testing Blog：flaky 的主要来源是异步等待（固定 sleep / 缺 await）、顺序依赖、
 *     共享可变状态与资源竞争（https://testing.googleblog.com/2020/12/test-flakiness-one-of-main-challenges.html ）。
 *
 * 约定：
 *   - `read()` 必须是**只读**的产品状态读取（权威副本优先），不得在轮询里发输入或改状态。
 *   - 谓词命中即返回 `{ ok:true, value, ms, samples }`；超时返回 `{ ok:false, reason, last, ms, samples }`，
 *     **不抛异常**，由调用方决定 skip / failed（前置不足 → data-precondition skip，产品不符 → failed）。
 *   - 读取抛错不终止轮询：记录 `lastError` 并继续，直到超时（避免单帧 evaluate 失败把整段轮询挂死）。
 *   - 心跳日志行首 ISO，超过 5s 每 5s 打一次，便于 run.log 归因。
 */
const nowIso = () => new Date().toISOString();

/**
 * @template T
 * @param {() => Promise<T>} read 只读状态读取
 * @param {(value: T) => boolean} predicate 命中判据（必须读原始字段，不要判派生布尔量）
 * @param {{ timeoutMs?: number, pollMs?: number, label?: string, onSample?: (value: T, elapsedMs: number) => void, log?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, value?: T, last?: T, reason?: string, ms: number, samples: number, lastError?: string }>}
 */
export async function pollUntil(read, predicate, {
  timeoutMs = 8_000,
  pollMs = 150,
  label = "poll",
  onSample = null,
  log = true,
} = {}) {
  const started = Date.now();
  let samples = 0;
  let last;
  let lastError;
  let nextHeartbeat = 5_000;
  while (true) {
    const elapsed = Date.now() - started;
    try {
      last = await read();
      samples += 1;
      if (predicate(last)) {
        if (log) console.log(nowIso(), `[poll] ${label} hit`, `ms=${Date.now() - started}`, `samples=${samples}`);
        return { ok: true, value: last, last, ms: Date.now() - started, samples };
      }
      if (onSample) onSample(last, Date.now() - started);
    } catch (err) {
      lastError = String(err?.message ?? err).slice(0, 160);
    }
    const waited = Date.now() - started;
    if (waited >= timeoutMs) {
      const reason = `timeout:${label}`;
      if (log) console.log(nowIso(), `[poll] ${label} timeout`, `ms=${waited}`, `samples=${samples}`, lastError ? `lastError=${lastError}` : "");
      return { ok: false, last, reason, ms: waited, samples, lastError };
    }
    if (log && waited >= nextHeartbeat) {
      console.log(nowIso(), `[poll] ${label} heartbeat`, `ms=${waited}`, `samples=${samples}`, lastError ? `lastError=${lastError}` : "");
      nextHeartbeat += 5_000;
    }
    await new Promise((r) => setTimeout(r, Math.max(1, pollMs)));
  }
}

export default pollUntil;
