/**
 * Purpose: reusable live-state heartbeat waiter for Android loading states.
 * Callers provide `read()` (one live state sample) and `evaluate({sample,error})`
 * returning `{ready, progressKey, fatal?, reasons?, detail?}`. The waiter polls
 * at `heartbeatMs`; as long as `progressKey` changes (the loading state is
 * making progress) it keeps waiting without any fixed total timeout. It fails
 * only when the state stands still for `stallMs` (no progress), when evaluate
 * reports `fatal:true`, or when the caller aborts via `signal`. Result carries
 * heartbeat/sample counters and a bounded progress timeline for evidence.
 * Layer: framework primitive; pure orchestration, no device/network access.
 */
export const DEFAULT_HEARTBEAT_MS = 500;
export const DEFAULT_STALL_MS = 180_000;

function abortError() {
  const error = new Error('state-wait-aborted');
  error.name = 'AbortError';
  return error;
}

/** Default sleep that rejects with AbortError when the caller's signal fires. */
function defaultSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    let timer = null;
    const onAbort = () => { if (timer) clearTimeout(timer); reject(abortError()); };
    timer = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function boundedReasons(verdict) {
  return Array.isArray(verdict?.reasons) ? verdict.reasons.filter((x) => typeof x === 'string').slice(0, 8) : [];
}

/**
 * Wait for a live state to reach `ready` based on heartbeats, not a fixed total timeout.
 * @param {Function} read async/sync one sample reader; throws are recorded as sample error.
 * @param {Function} evaluate ({sample,error,elapsedMs,sampleIndex}) => {ready,progressKey,fatal?,reasons?,detail?}.
 * @param {object} [opts] heartbeatMs (poll interval), stallMs (no-progress timeout),
 *   maxSamples (optional sample cap), signal (AbortSignal), now/sleep injectable for tests,
 *   onHeartbeat observer, label for logs/evidence.
 * @returns {Promise<object>} {ok,ready,fatal,stalled,exhausted,label,progressKey,sample,verdict,
 *   readError,heartbeats,samples,sampleErrors,elapsedMs,progressStalledMs,timeline}. Never throws
 *   except AbortError on signal abort or invalid args.
 */
export async function waitForState({
  read, evaluate,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  stallMs = DEFAULT_STALL_MS,
  maxSamples = Infinity,
  signal = null,
  now = () => performance.now(),
  sleep = defaultSleep,
  onHeartbeat = null,
  label = 'state',
} = {}) {
  if (typeof read !== 'function' || typeof evaluate !== 'function') throw new Error('state-wait-args-invalid');
  if (!(Number.isFinite(heartbeatMs) && heartbeatMs > 0) || !(Number.isFinite(stallMs) && stallMs > 0))
    throw new Error('state-wait-config-invalid');
  const startedAt = now();
  let heartbeats = 0;
  let samples = 0;
  let sampleErrors = 0;
  let lastProgressKey = null;
  let lastProgressChangedAt = startedAt;
  let lastVerdict = null;
  let lastSample = null;
  let lastReadError = null;
  const timeline = [];
  const pushTimeline = (record) => {
    timeline.push(record);
    if (timeline.length > 200) timeline.splice(0, timeline.length - 200);
  };
  const finish = (extra) => ({
    ok: extra.ready === true,
    ready: extra.ready === true,
    fatal: extra.fatal === true,
    stalled: extra.stalled === true,
    exhausted: extra.exhausted === true,
    label,
    progressKey: lastProgressKey,
    sample: lastSample,
    verdict: lastVerdict,
    readError: lastReadError,
    heartbeats,
    samples,
    sampleErrors,
    elapsedMs: now() - startedAt,
    progressStalledMs: now() - lastProgressChangedAt,
    timeline: timeline.slice(-40),
    ...extra,
  });
  while (samples < maxSamples) {
    if (signal?.aborted) throw abortError();
    const at = now();
    let sample = null;
    let readError = null;
    try { sample = await read({ sampleIndex: samples, at, elapsedMs: at - startedAt }); }
    catch (error) { readError = String(error?.message || error).slice(0, 160); sampleErrors += 1; }
    let verdict;
    try {
      verdict = evaluate({ sample, error: readError, elapsedMs: at - startedAt, sampleIndex: samples });
    } catch (error) {
      verdict = { ready: false, fatal: true, reasons: [`evaluate-failed:${String(error?.message || error).slice(0, 80)}`], progressKey: lastProgressKey };
    }
    if (!verdict || typeof verdict !== 'object') verdict = { ready: false, progressKey: lastProgressKey };
    samples += 1;
    lastSample = sample;
    lastVerdict = verdict;
    lastReadError = readError;
    const progressKey = verdict.progressKey === undefined ? lastProgressKey : verdict.progressKey;
    const progressChanged = progressKey !== lastProgressKey;
    if (progressChanged) { lastProgressKey = progressKey; lastProgressChangedAt = at; }
    const progressStalledMs = at - lastProgressChangedAt;
    const record = {
      at, elapsedMs: at - startedAt, sampleIndex: samples - 1, ready: verdict.ready === true, fatal: verdict.fatal === true,
      stalled: false, progressKey, progressChanged, progressStalledMs, reasons: boundedReasons(verdict),
      detail: verdict.detail ?? null, readError,
    };
    const emit = (rec) => {
      if (progressChanged || rec.ready || rec.fatal || rec.stalled) pushTimeline(rec);
      if (typeof onHeartbeat === 'function') { try { onHeartbeat(rec); } catch { /* observer only */ } }
    };
    if (verdict.ready === true || verdict.fatal === true) {
      heartbeats += 1;
      const rec = { ...record, ready: verdict.ready === true, fatal: verdict.fatal === true };
      emit(rec);
      return finish({ ready: verdict.ready === true, fatal: verdict.fatal === true });
    }
    if (progressStalledMs >= stallMs) {
      heartbeats += 1;
      const rec = { ...record, stalled: true, reasons: [...record.reasons, 'state-stalled'] };
      emit(rec);
      return finish({ stalled: true });
    }
    heartbeats += 1;
    emit(record);
    if (samples >= maxSamples) break;
    await sleep(heartbeatMs, signal);
  }
  return finish({ exhausted: true });
}
