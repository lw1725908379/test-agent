/**
 * Android 序章/场景离场与释席编排（flow 层）。
 *
 * 用途：对已核实账号执行一次服务端安全离场（Admin `player.scene.evict`），
 * 随后用同账号 `gm.locate_player` 轮询确认 intro seated=false，并可选等待
 * Hybrid 壳恢复前台。源码依据：admin.proto EvictPlayerFromSceneRequest/Response
 * 与 services/admin/internal/service/evict_player.go（持席 GameSvr 立即落盘、
 * 断连、SealRoute 释席；未入席走 Lobby 残留路由清理）。
 *
 * 资源所有权：本 flow 不拥有 ADB、Admin 客户端、forward、lease 或 UI；这些由
 * 调用方创建并通过 `cleanup` 释放。flow 只保证：最多一次 evict 写请求、轮询
 * 身份一致性、超时/取消 fail-closed，并在所有返回路径执行一次 `cleanup` 保留
 * 其结果。释席只能证明服务端座位释放，不能单独证明旧场景存档已完成落盘。
 */
import {performance} from 'node:perf_hooks';
import {sanitizeError} from '../framework/error-evidence.mjs';

/** 构造带分类原因和阶段的错误。 */
function leaveError(message, stage, extra = {}) {
  const error = new Error(message);
  error.stage = stage;
  Object.assign(error, extra);
  return error;
}

/** 可取消等待；timer 与 abort listener 在 settle 时清理。 */
function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.reject(leaveError('env-block: leave-cancelled', 'cancel'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, leaveError('env-block: leave-cancelled', 'cancel'));
    const timer = setTimeout(() => finish(resolve), ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

/**
 * 执行一次受控离场并轮询释席。注入 admin/readSeat/evict/readForeground/cleanup
 * 便于离线测试；失败保留阶段与脱敏异常，cleanup 失败单独反映在 cleanup 字段
 * 且使 ok=false。返回结果不包含 openid 或凭据原文。
 */
export async function leaveIntroScene({
  admin,
  openid,
  realmId = 'intro',
  cycleEpoch = 1,
  reason = 'android-prelude-leave',
  now = () => performance.now(),
  sleepImpl = sleepAbortable,
  pollMs = 250,
  evictTimeoutMs = 15000,
  seatTimeoutMs = 15000,
  shellTimeoutMs = 15000,
  signal,
  readSeat,
  evict,
  readForeground,
  cleanup,
} = {}) {
  const result = {
    ok: false, status: 'blocked', reason: 'env-block: leave-incomplete', stage: 'arguments',
    evictRequests: 0, seatBefore: null, seatAfter: null, evictAck: null,
    seatReleased: false, shellRestored: null, cleanup: {status: 'not-required'}, error: null,
  };
  let cleanupRan = false;
  const runCleanup = async () => {
    if (cleanupRan) return;
    cleanupRan = true;
    if (typeof cleanup !== 'function') { result.cleanup = {status: 'not-required'}; return; }
    try { await cleanup(); result.cleanup = {status: 'passed'}; }
    catch (error) { result.cleanup = {status: 'failed', error: sanitizeError(error)}; }
  };
  const checkSeat = (res, stage) => {
    if (!res?.ok || typeof res.data?.seated !== 'boolean')
      throw leaveError('env-block: leave-seat-unavailable', stage);
    if (res.data.accountMatches === false) throw leaveError('env-block: leave-identity-mismatch', stage);
    if (res.data.accountMatches !== true) throw leaveError('env-block: leave-identity-unverified', stage);
    return res.data;
  };
  const readSeatFn = readSeat ?? (opts => admin.locatePlayer(openid, opts));
  const evictFn = evict ?? (opts => admin.evictPlayer(opts));
  const seatOpts = {realmId, cycleEpoch};
  try {
    if (typeof readSeatFn !== 'function' || typeof evictFn !== 'function')
      throw leaveError('env-block: leave-arguments-invalid', 'arguments');
    if (signal?.aborted) throw leaveError('env-block: leave-cancelled', 'cancel');
    result.stage = 'precheck-seat';
    const before = checkSeat(await readSeatFn(seatOpts), 'precheck-seat');
    result.seatBefore = {seated: before.seated, podId: before.podId, podGeneration: before.podGeneration, scene: before.scene};
    if (before.seated === false) {
      result.seatAfter = result.seatBefore;
      result.status = 'not-seated';
      result.reason = null;
      result.stage = 'not-seated';
      await runCleanup();
      result.ok = result.cleanup?.status !== 'failed';
      if (!result.ok) { result.status = 'cleanup-failed'; result.reason = 'env-block: leave-cleanup-failed'; }
      return result;
    }
    result.stage = 'evict';
    const controller = new AbortController();
    const evictSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error('leave-timeout'));
        reject(leaveError('env-block: leave-timeout', 'evict'));
      }, evictTimeoutMs);
    });
    let ack;
    result.evictRequests = 1;
    try {
      ack = await Promise.race([
        Promise.resolve().then(() => evictFn({openid, realmId, cycleEpoch, reason, signal: evictSignal})),
        timeout,
      ]);
    } finally { clearTimeout(timer); }
    if (signal?.aborted) throw leaveError('env-block: leave-cancelled', 'evict');
    if (!ack?.ok) throw leaveError('env-block: leave-evict-failed', 'evict', {http: ack?.status ?? 0, reason: ack?.reason ?? null});
    result.evictAck = ack.data ?? null;
    if (ack.data?.evicted !== true)
      throw leaveError('env-block: leave-release-unconfirmed', 'evict', {mode: ack.data?.mode ?? null});
    result.stage = 'seat-release';
    const deadline = now() + seatTimeoutMs;
    let after = null;
    do {
      if (signal?.aborted) throw leaveError('env-block: leave-cancelled', 'seat-release');
      await sleepImpl(pollMs, signal);
      after = checkSeat(await readSeatFn(seatOpts), 'seat-release');
      result.seatAfter = {seated: after.seated, podId: after.podId, podGeneration: after.podGeneration, scene: after.scene};
      if (after.seated === false) break;
    } while (now() < deadline);
    if (after?.seated !== false) throw leaveError('env-block: leave-seat-unconfirmed', 'seat-release');
    result.seatReleased = true;
    result.stage = 'shell-recovery';
    if (typeof readForeground === 'function') {
      const shellDeadline = now() + shellTimeoutMs;
      let foreground = null;
      while (now() < shellDeadline) {
        if (signal?.aborted) throw leaveError('env-block: leave-cancelled', 'shell-recovery');
        foreground = await readForeground();
        if (foreground === 'shell') { result.shellRestored = true; break; }
        await sleepImpl(pollMs, signal);
      }
      if (result.shellRestored !== true) {
        result.shellRestored = false;
        throw leaveError('env-block: leave-shell-unconfirmed', 'shell-recovery', {foreground});
      }
    } else {
      result.shellRestored = null;
      throw leaveError('env-block: leave-shell-unverified', 'shell-recovery');
    }
    result.status = 'left';
    result.reason = null;
    result.stage = 'done';
    result.ok = true;
  } catch (error) {
    result.status = 'failed';
    result.reason = String(error?.message ?? 'env-block: leave-failed');
    result.stage = error?.stage ?? result.stage;
    result.error = sanitizeError(error);
  } finally {
    await runCleanup();
  }
  if (result.cleanup?.status === 'failed') {
    result.ok = false;
    result.status = 'cleanup-failed';
    if (!result.reason) result.reason = 'env-block: leave-cleanup-failed';
  }
  return result;
}
