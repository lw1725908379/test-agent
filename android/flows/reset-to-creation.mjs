/**
 * 彻底重置回创角与新手监狱（Admin gm.guide.reset RESET_PRISON）闭环 flow。
 *
 * Layer: flows / test-side only. 与 `prison-reset.mjs` 的业务链不同：本 flow
 * 不自动调用 profile.alias 建角，而是在 Admin 重置后完成产品 UI 的「返回大厅」
 * 步骤，并强制核验壳前台已出现 NICKNAME 建角表单，供诊断/知识库/后续脚本复用。
 *
 * 动作顺序：Admin 席位查询 → gm.guide.reset(RESET_PRISON) → 弹出服务通知后
 * 真实触控「返回大厅」 → Hybrid journal 回壳 → 壳内身份/档案/建角表单回读。
 * 不触碰产品源码、不改断言、不回显凭据/openid/token；设备动作通过可注入 deps
 * 离线测试，返回结构脱敏。
 */
import {RESET_PRISON_MODE} from './prison-reset.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

export const CREATION_RESET_STEPS = Object.freeze([
  'seat-before-reset', 'admin-gm-guide-reset-prison', 'return-to-lobby', 'shell-readback', 'creation-form-verified',
]);

function fail(stage, reason, evidence) {
  return {ok: false, stage, reason, evidence};
}

/**
 * @param {Object} args
 * @param {Object} args.admin Admin 客户端（提供 locatePlayer/guideReset）
 * @param {Object} args.account 专用账号（仅用 openid，不回显）
 * @param {string} [args.realmId='intro'] 重置目标州服（正式包建档态为 intro/1）
 * @param {number} [args.cycleEpoch=1] 周期序号
 * @param {boolean} [args.clearResearchTree=true] 与前端弹窗默认一致
 * @param {Object} [args.deps] 注入依赖：locatePlayer/guideReset/readForeground/tapReturnToLobby/connectShell/verifyBackend/readIdentity/readProfile/readPage/sleep/reloadShell（可选，壳页缓存旧主菜单时重载再回读）
 */
export async function resetToCharacterCreation({
  admin, account, realmId = 'intro', cycleEpoch = 1, clearResearchTree = true, deps = {},
} = {}) {
  const evidence = {
    mode: RESET_PRISON_MODE, steps: [...CREATION_RESET_STEPS], ack: null,
    seatBefore: null, seatAfter: null, returnToLobby: null, readback: null, creationForm: null,
  };
  if (!admin || !account || typeof account.openid !== 'string' || !account.openid) {
    return fail('account', 'env-block: account-unavailable', evidence);
  }
  const locate = deps.locatePlayer ?? (admin.locatePlayer ? admin.locatePlayer.bind(admin) : null);
  const reset = deps.guideReset ?? (admin.guideReset ? admin.guideReset.bind(admin) : null);
  const readForeground = deps.readForeground;
  const tapReturn = deps.tapReturnToLobby;
  const connect = deps.connectShell;
  const verifyBackend = deps.verifyBackend;
  const readIdentity = deps.readIdentity;
  const readProfile = deps.readProfile;
  const readPage = deps.readPage;
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  if (![locate, reset, readForeground, tapReturn, connect, verifyBackend, readIdentity, readProfile, readPage].every(fn => typeof fn === 'function')) {
    return fail('deps', 'env-block: reset-dependencies-unavailable', evidence);
  }

  // 1) 席位状态：Admin reset 自身会踢出房间，但席位查询失败必须 fail-closed。
  let seatPre;
  try { seatPre = await locate(account.openid, {realmId, cycleEpoch}); }
  catch (error) { return fail('seat-pre', 'env-block: seat-before-reset-unverified', evidence); }
  if (!seatPre?.ok || seatPre.data?.accountMatches !== true) {
    return fail('seat-pre', 'env-block: seat-before-reset-unverified', evidence);
  }
  evidence.seatBefore = {seated: seatPre.data.seated === true, scene: seatPre.data.scene ?? null};

  // 2) 唯一一次 Admin RESET_PRISON 写；ACK 不等于建角闭环，仍需 UI 回大厅 + 回读。
  let ack;
  try {
    ack = await reset(account.openid, {mode: RESET_PRISON_MODE, realmId, cycleEpoch, clearResearchTree: Boolean(clearResearchTree)});
  } catch (error) {
    evidence.ack = {ok: false, reason: sanitizeError(error)};
    return fail('ack', 'env-block: reset-not-acknowledged', evidence);
  }
  evidence.ack = {ok: ack?.ok === true, status: ack?.status ?? null, code: ack?.code ?? null, data: ack?.data ?? null};
  if (!ack?.ok || ack.data?.prisonReset !== true) {
    return fail('ack', 'env-block: reset-not-acknowledged', evidence);
  }

  // 3) 「返回大厅」闭环：服务通知弹窗是客户端 transition(maintenance) 帧触发，
  //    按钮动作是 pageHop(lobbyURL(), 'replace') + Hybrid journal ack，不是 HTTP API。
  const before = String(readForeground() ?? 'unknown');
  let tap = {tapped: false, method: null};
  if (before === 'unity' || before === 'other' || before === 'unknown') {
    try { tap = await tapReturn(); } catch (error) {
      evidence.returnToLobby = {foregroundBefore: before, ...tap, error: sanitizeError(error)};
      return fail('return-to-lobby', 'env-block: return-to-lobby-failed', evidence);
    }
  }
  let foreground = before;
  for (let i = 0; i < 20 && foreground !== 'shell'; i++) {
    await sleep(500);
    foreground = String(readForeground() ?? 'unknown');
  }
  evidence.returnToLobby = {
    foregroundBefore: before, foregroundAfter: foreground,
    tapped: tap.tapped === true, method: tap.method ?? (tap.tapped === true ? 'injected' : null),
  };
  if (foreground !== 'shell') return fail('return-to-lobby', 'data-precondition: shell-not-restored', evidence);
  let seatAfter;
  try { seatAfter = await locate(account.openid, {realmId, cycleEpoch}); } catch { seatAfter = null; }
  evidence.seatAfter = seatAfter?.data ? {seated: seatAfter.data.seated === true, scene: seatAfter.data.scene ?? null} : null;

  // 4) 壳内权威回读 + NICKNAME 表单（建角页面）。
  let app = null;
  try {
    app = await connect();
    await verifyBackend(app);
    const identity = await readIdentity(app, account.openid);
    const profile = await readProfile(app);
    let page = await readPage(app);
    let reloaded = false;
    // 壳停留在主菜单（非 Unity 场景）时，Admin 重置后壳页可能仍缓存旧角色主菜单；
    // 此时由调用方注入 reloadShell 重载壳页再回读建角表单（状态/结构判定，不比对文案）。
    if (page?.hasNicknameInput !== true && page?.modalVisible !== true && typeof deps.reloadShell === 'function') {
      await deps.reloadShell(app);
      reloaded = true;
      page = await readPage(app);
    }
    evidence.readback = {identity: identity?.status ?? null, profile, pageReloaded: reloaded};
    evidence.creationForm = {
      hasNicknameInput: page?.hasNicknameInput === true,
      createCharacterVisible: page?.createCharacterVisible === true,
      modalVisible: page?.modalVisible === true,
    };
    if (identity?.status !== 'verified') return fail('shell-readback', 'env-block: shell-identity-unverified', evidence);
    if (profile?.hasName !== false || profile?.aliasLocked !== false || profile?.realm !== '' ||
        Number(profile?.epoch) !== 0 || profile?.prisonCleared !== false) {
      return fail('shell-readback', 'data-precondition: creation-profile-unverified', evidence);
    }
    if (!evidence.creationForm.hasNicknameInput || evidence.creationForm.modalVisible) {
      return fail('creation-form', 'data-precondition: creation-form-unverified', evidence);
    }
    return {ok: true, stage: 'done', reason: null, evidence};
  } catch (error) {
    evidence.readback = evidence.readback ?? {identity: null, profile: null, error: sanitizeError(error)};
    return fail('shell-readback', 'env-block: shell-readback-unavailable', evidence);
  } finally {
    if (app && typeof app.close === 'function') { try { await app.close(); } catch { /* ignore */ } }
  }
}
