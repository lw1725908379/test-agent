/**
 * Offline tests for flows/creation-contract.mjs：接口参数/UI 锚点合同与 UI 匹配判定。无设备、无网络、无凭据。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {CREATION_API_CONTRACT, probeCreationUi, creationUiMatchesContract, evaluateCreationProgress, deviceEvidenceFromLogs} from './creation-contract.mjs';

const goodProbe = {
  creatorVisible: true, nicknameVisible: true, nicknameAria: 'NICKNAME', nicknamePlaceholder: 'Nickname',
  submitVisible: true, submitText: 'RUN', submitAction: 'submit-character',
  hintVisible: true, genderVisible: true, text: 'Create Character',
};

test('合同只含 profile.alias 的 op_id/alias，UI 锚点指向 data-action=submit-character', () => {
  const c = CREATION_API_CONTRACT;
  assert.equal(c.path, '/api/realm/profile.alias');
  assert.deepEqual(Object.keys(c.body).sort(), ['alias', 'op_id']);
  assert.equal(c.ui.submitButton.includes('data-action="submit-character"'), true);
  assert.equal(c.ui.submitButtonSelector, 'button[data-action="submit-character"]');
  assert.equal(c.ui.nicknameInputSelector, 'input[aria-label="NICKNAME"][placeholder="Nickname"]');
  assert.equal(c.ui.nicknameInput.includes('aria-label="NICKNAME"'), true);
  assert.equal(c.headers['X-Redname-Client-Proto'], '83');
  assert.ok(c.localOnlyAfterSuccess.some(x => x.includes('sexKey')));
  assert.equal(c.verification.includes('profile.view'), true);
});

test('UI 匹配判定覆盖新旧锚点、缺控件/缺提示/缺性别', () => {
  assert.equal(creationUiMatchesContract(goodProbe), true);
  assert.equal(creationUiMatchesContract({...goodProbe, submitAction: 'run'}), false, '旧 data-role=run 应判不匹配');
  assert.equal(creationUiMatchesContract({...goodProbe, creatorVisible: false}), false);
  assert.equal(creationUiMatchesContract({...goodProbe, nicknameAria: 'Name'}), false);
  assert.equal(creationUiMatchesContract({...goodProbe, hintVisible: false}), false);
  assert.equal(creationUiMatchesContract(null), false);
});

test('设备侧门禁：仅 profile.hasName 必须判 server-only，Unity/journal/render-ready 齐全才 device-advanced', () => {
  const profile = {hasName: true};
  assert.equal(CREATION_API_CONTRACT.deviceOracle.required.length >= 4, true);
  const backend = evaluateCreationProgress({profile});
  assert.equal(backend.ok, false);
  assert.equal(backend.stage, 'server-only');
  assert.deepEqual(backend.reasons, ['unity-not-foreground', 'journal-scene-missing', 'render-ready-missing']);

  const formStillVisible = evaluateCreationProgress({profile, uiProbe: {creatorVisible: true, nicknameVisible: true},
    foreground: 'unity', journalPhase: 'scene', renderReady: true});
  assert.equal(formStillVisible.stage, 'server-only');
  assert.ok(formStillVisible.reasons.includes('creation-form-still-visible'));

  const advanced = evaluateCreationProgress({profile, foreground: 'unity', journalPhase: 'scene', renderReady: true});
  assert.equal(advanced.ok, true);
  assert.equal(advanced.stage, 'device-advanced');
  assert.equal(evaluateCreationProgress({profile: {hasName: false}, foreground: 'unity', journalPhase: 'scene', renderReady: true}).ok, false);
});

test('logcat 证据提取：Unity 先出现也要等到 journal scene + render-ready', () => {
  const early = ['12-22 11:16:06 I RedNameHybrid: {"phase":"preparing"}', '12-22 11:16:06 I RedNameHybrid: {"event":"scene_started"}'];
  assert.deepEqual(deviceEvidenceFromLogs(early), {renderReady: false, journalPhase: null});
  const complete = [...early,
    '12-22 11:16:08 I RedNameHybrid: {"event":"journal","phase":"scene","owner":"scene"}',
    '12-22 11:16:12 I RnWebView: [ui] [scene-view] event=render-ready seq=19 ready=true'];
  assert.deepEqual(deviceEvidenceFromLogs(complete), {renderReady: true, journalPhase: 'scene'});
  assert.equal(evaluateCreationProgress({profile: {hasName: true}, foreground: 'unity', ...deviceEvidenceFromLogs(complete)}).stage, 'device-advanced');
});

test('probeCreationUi 只读：把合同传给壳页并回传探针结果', async () => {
  const app = {page: {evaluate: async (fn, contract) => {
    assert.equal(typeof fn, 'function');
    assert.equal(contract, CREATION_API_CONTRACT);
    return goodProbe;
  }}};
  assert.deepEqual(await probeCreationUi(app), goodProbe);
  await assert.rejects(probeCreationUi({}), /shell-page-unavailable/);
});
