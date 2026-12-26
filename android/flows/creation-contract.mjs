/**
 * 建角 API（profile.alias）与当前移动端 NICKNAME 表单的合同映射。
 *
 * Layer: flow / pure data + read-only UI probe；用于把「建角色 API 脚本」从
 * prelude/spec/fixtures 中拆出来独立验证，UI 改版时先跑 probe 比对锚点。
 * 不含凭据、openid、token；不写设备或账号状态。
 */
export const CREATION_API_CONTRACT = Object.freeze({
  action: 'profile.alias',
  path: '/api/realm/profile.alias',
  method: 'POST',
  requestType: 'redname.lobby.ProfileSetAliasRequest',
  responseType: 'redname.lobby.RealmProfile',
  body: Object.freeze({
    op_id: 'crypto.randomUUID() 生成，不由 UI 提供',
    alias: 'NICKNAME 输入框的值：3–24 个 ASCII 字母/数字/空格，非纯数字，无首尾或连续空格',
  }),
  headers: Object.freeze({
    'Content-Type': 'application/json',
    Authorization: 'Bearer <壳内 redname.realm.session.token>（不回显）',
    'X-Redname-Client-Version': '由 window.__BUILD_VERSION__ 推导，如 0.1.1000000；缺省 0.1.0',
    'X-Redname-Client-Proto': '83',
    'X-Redname-Client-Platform': 'android（或 ios/web）',
    'X-Redname-Client-Channel': '可选：ForgeaxNative.rednameClientIdentity.channel',
    'X-Redname-App-Build': '可选：ForgeaxNative.rednameClientIdentity.appBuild',
  }),
  ui: Object.freeze({
    form: 'form#rn-ccv-role-form（data-rn-component="character-creator-view"）',
    nicknameInput: 'input[aria-label="NICKNAME"][placeholder="Nickname"]',
    nicknameInputSelector: 'input[aria-label="NICKNAME"][placeholder="Nickname"]',
    nicknameHint: 'Use 3–24 Latin letters, numbers or spaces.',
    submitButton: 'button[data-action="submit-character"]（文案 RUN）',
    submitButtonSelector: 'button[data-action="submit-character"]',
    genderButtons: 'Male / Female 两张选择卡（按钮文本含 Male|Female）',
    appearanceButtons: 'Red Name Prisoner / Masked Robber / Streetwear',
    serverButton: 'button[data-action="profile-servers"]',
  }),
  localOnlyAfterSuccess: Object.freeze([
    'g.profile.sex / sexKey（性别选择，客户端本地）',
    'creationRegion / regionKey（州服选择，客户端本地）',
    'saveArrival(openid, name, "pending", localStore) 与 sessionStore nameKey',
    'profile.alias_locked（来自 RealmProfile 响应）',
  ]),
  verification: 'POST 成功后轮询 /api/realm/profile.view 直到 hasName=true（ensureCharacterViaApi）',
  deviceOracle: Object.freeze({
    forbidden: '仅 profile.view.hasName=true 属于 server-only，不算实机推进',
    required: [
      '前台切到 HybridUnityActivity（readForegroundActivity()==="unity"）',
      'Hybrid journal phase="scene", owner="scene"',
      'HUD overlay [ui] [scene-view] event=render-ready ready=true',
      'NICKNAME/Create Character 表单消失',
    ],
    bypass: 'API-only 建角后须由产品表单/intro handoff 补齐本地态与交接（launchIntroFromShell 或修正后的 ensureCharacter）',
  }),
});

/**
 * 纯门禁：判断建角是否**实机推进**，避免把服务端 alias 写入当成通过。
 * profile 只来自 profile.view；uiProbe 为 null 时（已切 Unity，壳页 parked）
 * 以前台/journal/renderReady 为设备侧证据。
 */
export function evaluateCreationProgress({
  profile, uiProbe = null, foreground = 'unknown', journalPhase = null, renderReady = false,
} = {}) {
  const reasons = [];
  if (profile?.hasName !== true) reasons.push('server-alias-missing');
  if (uiProbe && (uiProbe.creatorVisible === true || uiProbe.nicknameVisible === true)) reasons.push('creation-form-still-visible');
  if (foreground !== 'unity') reasons.push('unity-not-foreground');
  if (journalPhase !== 'scene') reasons.push('journal-scene-missing');
  if (renderReady !== true) reasons.push('render-ready-missing');
  const ok = reasons.length === 0;
  return {ok, stage: ok ? 'device-advanced' : 'server-only', reasons};
}

/** 从交接后新增的 logcat 行提取设备侧证据（纯函数，可离线测试）。 */
export function deviceEvidenceFromLogs(lines = []) {
  const rows = Array.isArray(lines) ? lines : [];
  return {
    renderReady: rows.some(line => /\[ui\] \[scene-view\] event=render-ready/.test(line)),
    journalPhase: rows.some(line => /"phase":"scene"/.test(line)) ? 'scene' : null,
  };
}

/** 只读 UI 探针：给出当前壳页的建角锚点是否仍匹配合同。 */
export async function probeCreationUi(app) {
  if (!app?.page) throw new Error('env-block: shell-page-unavailable');
  return app.page.evaluate((contract) => {
    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
    const input = document.querySelector(contract.ui.nicknameInputSelector);
    const submit = document.querySelector(contract.ui.submitButtonSelector);
    const creator = document.querySelector('[data-rn-component="character-creator-view"]');
    const buttons = [...document.querySelectorAll('button')].map(e => clean(e.innerText || e.textContent)).filter(Boolean);
    return {
      href: location.href.replace(/\?.*$/, ''),
      title: document.title,
      creatorVisible: Boolean(creator),
      nicknameVisible: Boolean(input),
      nicknameAria: input?.getAttribute('aria-label') ?? null,
      nicknamePlaceholder: input?.placeholder ?? null,
      submitVisible: Boolean(submit),
      submitText: submit ? clean(submit.innerText || submit.textContent) : null,
      submitAction: submit?.dataset?.action ?? null,
      hintVisible: /Use 3.24 Latin letters/i.test(document.body?.innerText || ''),
      genderVisible: buttons.some(b => /^Male/.test(b)) && buttons.some(b => /^Female/.test(b)),
      text: clean(document.body?.innerText).slice(0, 240),
    };
  }, CREATION_API_CONTRACT);
}

/** 纯判定：探针结果是否仍符合当前合同的 UI 锚点。 */
export function creationUiMatchesContract(probe) {
  return Boolean(probe?.creatorVisible && probe?.nicknameVisible && probe?.submitVisible &&
    probe?.submitAction === 'submit-character' && probe?.nicknameAria === 'NICKNAME' &&
    probe?.hintVisible && probe?.genderVisible);
}
