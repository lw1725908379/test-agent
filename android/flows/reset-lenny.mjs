/**
 * RESET_LENNY precondition flow for ROW-019-032 (Android migration).
 *
 * Layer: flows. Admin write + read-only verification, no device/UI/screenshot
 * ownership. Caller owns the lease, shell foreground, account config and the
 * subsequent `enterMotelDirectly` call.
 *
 * 使用前提:
 *  1. caller 持有独占租约；`admin` 是已登录的 Android Admin 客户端。
 *  2. `account` 为 android-exclusive 专用账号（openid 仅入请求，不回显）。
 *  3. `cycleEpoch` 必须是 `world.list.realms[realm].epoch`（当前权威值）。
 *     服务端 `services/admin/internal/service/gm/guide.go` 按传入 realm/epoch 定位
 *     scene_accounts 并 patch；用 sentence.epoch（旧值）会 patch 到旧档，
 *     新档 guide 不重置，表现为"RESET 成功但进 motel 后仍是旧 guide"。
 *  4. RESET_LENNY 保留 prison_escaped/prison_talk 越狱态与州归属，只清 guide
 *     （flag lennyStart=0、背包引导标记）；ACK 的 prisonReset=false、accountUpdated=true，
 *     不能套用 prison reset 的 evaluateResetReadback。
 *  5. 客户端在 scene 中时服务端会 evict；evict 后客户端可能卡在 Unity transition，
 *     所以调用方应在 RESET 前把客户端带回 shell（force-stop + --activity-clear-task），
 *     不要用 KEYCODE_BACK。
 */
import {RESET_LENNY_MODE, evaluateLennyResetAck, evaluateLennyReadback} from './lenny-start.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

export {RESET_LENNY_MODE};

/**
 * Pure evaluator for a RESET_LENNY verdict: ACK gate + QA guide readback.
 * `qaStatus` is the post-re-entry QA projection (guide.done); if the QA package
 * does not expose guide.done the result is `oracle-invalid`, never a silent pass.
 */
export function evaluateLennyResetVerdict({ackEval = null, readbackEval = null} = {}) {
  const reasons = [];
  if (ackEval?.ok !== true) reasons.push('ack-not-verified');
  if (readbackEval?.ok !== true) reasons.push(`readback-${readbackEval?.status ?? 'unavailable'}`);
  return {
    ok: reasons.length === 0,
    status: readbackEval?.status === 'oracle-invalid' ? 'oracle-invalid'
      : (reasons.length ? 'data-precondition' : 'verified'),
    reasons,
  };
}

/**
 * Perform exactly one Admin RESET_LENNY write and verify the ACK against the
 * in-realm contract. Never throws for precondition failures: returns
 * `{ok, stage, reason, evidence}` so the caller can persist partial evidence.
 * Dependencies are injectable for offline tests.
 */
export async function resetLennyViaAdmin({
  admin, account, realmId, cycleEpoch, deps = {},
} = {}) {
  const evidence = {
    mode: RESET_LENNY_MODE, realmId, cycleEpoch,
    seatBefore: null, ack: null, seatAfter: null,
  };
  const fail = (stage, reason) => ({ok:false, stage, reason, evidence});
  if (!admin || typeof admin !== 'object') return fail('admin', 'env-block: admin-unavailable');
  if (!account || typeof account.openid !== 'string' || !account.openid) return fail('account', 'env-block: account-required');
  if (typeof realmId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(realmId)) return fail('realm', 'env-block: target-realm-invalid');
  if (!Number.isInteger(cycleEpoch) || cycleEpoch <= 0) return fail('epoch', 'env-block: cycle-epoch-invalid');

  const locate = deps.locatePlayer ?? (admin.locatePlayer ? admin.locatePlayer.bind(admin) : null);
  const reset = deps.guideReset ?? (admin.guideReset ? admin.guideReset.bind(admin) : null);
  if (typeof locate !== 'function' || typeof reset !== 'function') return fail('deps', 'env-block: admin-deps-unavailable');

  // 1) seat precheck: same-account seat must be readable (seated or released are both
  //    acceptable; a stuck/foreign seat fails closed).
  let seatBefore;
  try { seatBefore = await locate(account.openid, {realmId, cycleEpoch}); }
  catch (error) { evidence.seatBefore = {error:sanitizeError(error)}; return fail('seat-pre', 'env-block: seat-before-reset-unverified'); }
  evidence.seatBefore = seatBefore?.data ? {
    seated:seatBefore.data.seated === true, accountMatches:seatBefore.data.accountMatches === true,
    scene:seatBefore.data.scene ?? null,
  } : null;
  if (seatBefore?.ok !== true || seatBefore.data?.accountMatches !== true)
    return fail('seat-pre', 'env-block: seat-before-reset-unverified');

  // 2) exactly one Admin RESET_LENNY write.
  let ack;
  try {
    ack = await reset(account.openid, {mode:RESET_LENNY_MODE, realmId, cycleEpoch, clearResearchTree:false});
  } catch (error) {
    evidence.ack = {ok:false, error:sanitizeError(error)};
    return fail('ack', 'env-block: reset-not-acknowledged');
  }
  const ackEval = evaluateLennyResetAck(ack, {realmId, cycleEpoch});
  evidence.ack = ackEval.evidence;
  if (!ackEval.ok) return fail('ack', `env-block: reset-lenny-${ackEval.reasons[0]}`);

  // 3) read-only seat readback after the write (evict is server-side; ACK alone
  //    is not proof of the post-reset seat state).
  let seatAfter;
  try { seatAfter = await locate(account.openid, {realmId, cycleEpoch}); }
  catch { seatAfter = null; }
  evidence.seatAfter = seatAfter?.data ? {
    seated:seatAfter.data.seated === true, accountMatches:seatAfter.data.accountMatches === true,
    scene:seatAfter.data.scene ?? null,
  } : null;
  if (seatAfter?.ok !== true || seatAfter.data?.accountMatches !== true)
    return fail('seat-after', 'env-block: seat-after-reset-unverified');

  return {ok:true, stage:'done', reason:null, evidence, ackEval};
}

/**
 * Combine the Admin ACK with a post-re-entry QA guide readback into a verdict.
 * Pure function; `qaStatus` comes from the caller's read-only QA snapshot.
 */
export function verifyLennyResetReadback({resetResult = null, qaStatus = null} = {}) {
  const readbackEval = evaluateLennyReadback({seat:resetResult?.evidence?.seatAfter
    ? {ok:true, data:resetResult.evidence.seatAfter} : null, qaStatus});
  const verdict = evaluateLennyResetVerdict({ackEval:resetResult?.ackEval ?? null, readbackEval});
  return {ok:verdict.ok, status:verdict.status, reasons:verdict.reasons, readbackEval};
}
