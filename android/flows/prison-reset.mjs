/**
 * Reusable prison-story reset precondition (ROW-012-014 and later story specs).
 *
 * Layer: flows. Mirrors the PC mature `preparePrisonStory` reset core while
 * staying test-side and account-explicit: requires that the current scene has
 * already been left (seat released), performs exactly one Admin
 * `gm.guide.reset(ADMIN_GM_GUIDE_MODE_RESET_PRISON)` with an explicit op id,
 * verifies the authoritative profile/seat readback (ACK alone never passes),
 * then ensures the character alias via the product API before the caller
 * launches the Hybrid intro prison route.
 *
 * I/O & side effects: Admin write (`gm.guide.reset`), read-only profile/seat
 * reads, and an API character creation when the reset cleared the nickname.
 * Credentials/tokens never enter returned evidence. Injectable dependencies
 * allow deterministic offline tests.
 */
import {readProfile, ensureCharacterViaApi} from './account.mjs';
import {evaluateResetReadback} from './row-012-014-preflight.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

/** Reset mode that restores the prison prologue start (clears nickname). */
export const RESET_PRISON_MODE = 'ADMIN_GM_GUIDE_MODE_RESET_PRISON';

/** Ordered steps this flow owns; the caller appends leave (before) and enter/ready (after). */
export const PRISON_RESET_STEPS = Object.freeze([
  'admin-gm-guide-reset-prison',
  'readback-profile-and-seat',
  'ensure-character',
]);

/** Safe seat projection for evidence (no identifiers). */
function seatSummary(response) {
  return response?.data ? {
    seated: response.data.seated === true,
    accountMatches: response.data.accountMatches === true,
    scene: response.data.scene ?? null,
  } : null;
}

/**
 * Reset the dedicated account back to the prison prologue start via Admin
 * `gm.guide.reset(RESET_PRISON)`. Requires `shellApp` (authenticated shell),
 * `account.openid`, a same-account Admin client and the `nickname` used to
 * recreate the character after RESET_PRISON clears it. Never throws for
 * precondition failures: returns `{ok, stage, reason, evidence, ...}` so the
 * caller can persist partial evidence. `deps` injects readProfile /
 * ensureCharacterViaApi / locatePlayer / guideReset for offline tests.
 */
// seatRealmId/cycleEpoch 默认为新船 intro/1 范围；已完成序章/已入正式州的账号（profile.aliasLocked=true、
// realm 非空）由调用方传入档案当前 realm/epoch（对齐 PC preparePrisonStory 的 gmResetStory 取当前会话
// realm/epoch）。reset 后仍由 evaluateResetReadback 校验 aliasLocked=false/realm=''/epoch=0/prisonCleared=false。
export async function resetPrisonProfile({
  admin, shellApp, account, nickname,
  mode = RESET_PRISON_MODE, seatRealmId = 'intro', cycleEpoch = 1, clearResearchTree = false,
  deps = {},
} = {}) {
  const evidence = {
    executed: false,
    mode,
    steps: [...PRISON_RESET_STEPS],
    ack: null,
    seatBefore: null,
    readback: null,
    character: null,
  };
  if (!shellApp) return {ok: false, stage: 'shell', reason: 'env-block: shell-session-required', evidence};
  if (!account || typeof account.openid !== 'string' || !account.openid)
    return {ok: false, stage: 'account', reason: 'env-block: account-unavailable', evidence};
  const locate = deps.locatePlayer ?? (admin ? admin.locatePlayer?.bind(admin) : null);
  const reset = deps.guideReset ?? (admin ? admin.guideReset?.bind(admin) : null);
  if (typeof locate !== 'function' || typeof reset !== 'function')
    return {ok: false, stage: 'admin', reason: 'env-block: admin-unavailable', evidence};
  const readProf = deps.readProfile ?? readProfile;
  const ensureChar = deps.ensureCharacterViaApi ?? ensureCharacterViaApi;

  // 1) The scene must already be left: old room saves would overwrite the reset.
  let seatPre;
  try { seatPre = await locate(account.openid, {realmId: seatRealmId, cycleEpoch}); }
  catch { return {ok: false, stage: 'seat-pre', reason: 'env-block: seat-before-reset-unverified', evidence}; }
  if (!seatPre?.ok || !seatPre.data || typeof seatPre.data.seated !== 'boolean' || seatPre.data.accountMatches !== true)
    return {ok: false, stage: 'seat-pre', reason: 'env-block: seat-before-reset-unverified', evidence};
  evidence.seatBefore = seatSummary(seatPre);
  if (seatPre.data.seated !== false)
    return {ok: false, stage: 'seat-pre', reason: 'data-precondition: seat-not-released-before-reset', evidence};

  // 2) Exactly one Admin RESET_PRISON write.
  evidence.executed = true;
  let ack;
  try {
    ack = await reset(account.openid, {
      mode, realmId: seatRealmId, cycleEpoch, clearResearchTree: Boolean(clearResearchTree),
    });
  } catch (error) {
    evidence.ack = {ok: false, status: 0, code: null, reason: sanitizeError(error), data: null};
    return {ok: false, stage: 'ack', reason: 'env-block: reset-not-acknowledged', evidence};
  }
  evidence.ack = {ok: ack?.ok === true, status: ack?.status ?? null, code: ack?.code ?? null,
    reason: ack?.reason ?? null, data: ack?.data ? {...ack.data} : null};
  if (!ack?.ok || ack?.data?.prisonReset !== true)
    return {ok: false, stage: 'ack', reason: 'env-block: reset-not-acknowledged', evidence};

  // 3) Fresh profile + seat readback (ACK alone never proves the reset state).
  let profileAfter;
  try { profileAfter = await readProf(shellApp); }
  catch (error) {
    evidence.readback = {ok: false, reasons: ['profile-not-read'], error: sanitizeError(error)};
    return {ok: false, stage: 'readback', reason: 'data-precondition: reset-profile-unreadable', evidence};
  }
  let seatAfter;
  try { seatAfter = await locate(account.openid, {realmId: seatRealmId, cycleEpoch}); }
  catch { seatAfter = {ok: false, data: null}; }
  const gate = evaluateResetReadback({ack, profile: profileAfter, seat: seatAfter});
  evidence.readback = {ok: gate.ok, reasons: gate.reasons, profile: gate.profile, seat: seatSummary(seatAfter)};
  if (!gate.ok) {
    return {ok: false, stage: 'readback', reason: `data-precondition: reset-${gate.reasons[0] ?? 'unverified'}`,
      evidence, profile: profileAfter};
  }

  // 4) RESET_PRISON clears the nickname; recreate the character through the API.
  let character;
  try {
    character = await ensureChar(shellApp, account, {nickname});
  } catch (error) {
    evidence.character = {status: 'failed', error: sanitizeError(error)};
    return {ok: false, stage: 'character', reason: String(error?.message ?? 'env-block: character-alias-not-confirmed'),
      evidence, profile: profileAfter};
  }
  const characterEvidence = {
    status: character.status,
    hasName: character.profile?.hasName === true,
    aliasAttempts: character.aliasAttempts ?? 0,
    aliasLocked: character.profile?.aliasLocked ?? null,
  };
  evidence.character = characterEvidence;
  if (!characterEvidence.hasName)
    return {ok: false, stage: 'character', reason: 'env-block: character-alias-not-confirmed',
      evidence, profile: profileAfter};
  return {
    ok: true, stage: 'done', reason: null, evidence,
    profile: character.profile,
    profileAfterReset: profileAfter,
    characterEvidence,
    aliasAttempts: character.aliasAttempts ?? 0,
  };
}
