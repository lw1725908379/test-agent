/**
 * Sanitized error evidence for Android walk/run failures.
 *
 * 用途：把异常类别、消息、code、原因链、AggregateError 子项以及 UP/证据/清理
 * 结果投影为可写入脱敏证据的对象。只做字符串脱敏和白名单字段投影，不读取或
 * 修改设备、账号与凭据；调用方仍不得把原始异常对象直接写入证据。
 */

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,48}$/;
const SAFE_CODE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * 把任意文本脱敏并截断到 240 字符：隐藏 URL、凭据键值、长十六进制/长 token，
 * 保留正常错误短语（如 walk-off-path、env-block 等）便于归因。
 * @param {*} value 原始文本
 * @returns {string} 脱敏后的单行文本
 */
export function sanitizeReasonText(value) {
  let text = String(value ?? '').replace(/\s+/g, ' ').trim();
  // Stable categorized error slugs are diagnostic codes, not long tokens.
  if (/^[a-z][a-z0-9-]{0,31}:\s*[a-z0-9-]{1,160}$/i.test(text)) return text;
  text = text.replace(/\b(?:https?:\/\/|wss?:\/\/)[^\s]+/gi, '<url>');
  text = text.replace(/((?:openid|token|password|passwd|authorization|cookie|bearer|serial|session|secret)\s*[:=]\s*)[^\s,;]+/gi, '$1<redacted>');
  text = text.replace(/\b[a-f0-9]{16,}\b/gi, '<redacted>');
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '<redacted>');
  return text.slice(0, 240);
}

/**
 * 投影 UP/证据/清理结果中的可公开字段，避免把完整对象或敏感字段写入证据。
 * @param {*} results walk-coach 异常携带的 results 或清理结果
 * @returns {Object|null} 白名单结果
 */
function sanitizeResults(results) {
  if (!results || typeof results !== 'object') return null;
  const out = {};
  const up = results.up;
  if (up && typeof up === 'object') {
    out.up = {
      verified: up.verified === true,
      gameReleaseVerified: up.gameReleaseVerified === true,
      ...(up.error ? { error: sanitizeReasonText(up.error) } : {}),
    };
  }
  const evidence = results.evidence;
  if (evidence && typeof evidence === 'object') {
    out.evidence = {
      verified: evidence.verified === true,
      ...(typeof evidence.event === 'string' ? { event: sanitizeReasonText(evidence.event) } : {}),
      ...(typeof evidence.status === 'string' ? { status: sanitizeReasonText(evidence.status) } : {}),
      ...(evidence.reason ? { reason: sanitizeReasonText(evidence.reason) } : {}),
      ...(evidence.error ? { error: sanitizeReasonText(evidence.error) } : {}),
    };
  }
  const cleanup = results.cleanup;
  if (cleanup && typeof cleanup === 'object') {
    const records = Array.isArray(cleanup.records) ? cleanup.records : [];
    out.cleanup = {
      verified: cleanup.verified === true,
      settled: cleanup.settled === true,
      ...(typeof cleanup.stage === 'string' ? { stage: sanitizeReasonText(cleanup.stage) } : {}),
      ...(cleanup.reason ? { reason: sanitizeReasonText(cleanup.reason) } : {}),
      records: records.length,
      failed: records.filter(row => row?.status === 'failed' || row?.status === 'pending').length,
    };
  }
  if (results.sampleEvidence && typeof results.sampleEvidence === 'object') {
    out.sampleEvidence = {
      verified: results.sampleEvidence.verified === true,
      ...(typeof results.sampleEvidence.event === 'string' ? { event: sanitizeReasonText(results.sampleEvidence.event) } : {}),
      ...(Number.isSafeInteger(results.sampleEvidence.seq) ? { seq: results.sampleEvidence.seq } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 递归投影一个异常为脱敏证据对象，保留类别、code、消息、stage、原因链和
 * AggregateError 子项。循环引用与过深层级会被截断；不保留原始堆栈。
 * @param {*} error 任意抛出值
 * @param {{depth?:number, maxDepth?:number, seen?:Set<*>}} [opts] 递归控制
 * @returns {Object} 可 JSON 序列化的脱敏异常证据
 */
/**
 * 把任意抛出值收成单行脱敏消息，给 `shell-auth-${…}` 这类模板用。
 * 禁止把 sanitizeError 对象直接拼进字符串（会变成 [object Object]）。
 */
export function sanitizeErrorMessage(error) {
  const ev = sanitizeError(error);
  return ev.message || ev.name || 'unknown';
}

export function sanitizeError(error, { depth = 0, maxDepth = 4, seen = new Set() } = {}) {
  if (error === null || error === undefined || typeof error !== 'object') {
    return { name: 'Error', message: sanitizeReasonText(error) };
  }
  if (seen.has(error)) return { name: 'Circular', message: 'circular-reference' };
  if (depth >= maxDepth) return { name: 'Error', message: 'max-cause-depth' };
  seen.add(error);
  const rawName = typeof error.name === 'string' ? error.name : 'Error';
  const out = { name: SAFE_NAME.test(rawName) ? rawName : 'Error' };
  if (typeof error.code === 'string' || typeof error.code === 'number') {
    const code = String(error.code);
    if (SAFE_CODE.test(code)) out.code = code;
  }
  if (typeof error.message === 'string') out.message = sanitizeReasonText(error.message);
  if (typeof error.stage === 'string') out.stage = sanitizeReasonText(error.stage);
  if (Number.isSafeInteger(error.attempt)) out.attempt = error.attempt;
  if (typeof error.replanStage === 'string') out.replanStage = sanitizeReasonText(error.replanStage);
  if (Number.isSafeInteger(error.replanAttempt)) out.replanAttempt = error.replanAttempt;
  if (error.cause !== undefined) out.cause = sanitizeError(error.cause, { depth: depth + 1, maxDepth, seen });
  if (Array.isArray(error.errors)) {
    out.errors = error.errors.slice(0, 8).map(item => sanitizeError(item, { depth: depth + 1, maxDepth, seen }));
  }
  const results = sanitizeResults(error.results);
  if (results) out.results = results;
  if (error.cleanup && typeof error.cleanup === 'object' && !results) {
    out.cleanup = sanitizeResults({ cleanup: error.cleanup }).cleanup;
  }
  return out;
}
