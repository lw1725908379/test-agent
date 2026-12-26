/**
 * 离线测试：ROW-012-014 前端展示合同派生（业务步骤状态 + 业务截图标签/门控）。
 * 用 assert.json.frontendDisplay 合同 + 合成的真实 gates/screenshots.entries 验证
 * 展示层与 android/tools/check-frontend-display.mjs 门禁一致；不接触设备/网络。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildFrontendDisplay, buildContractDisplay} from './frontend-display.mjs';
import {evaluateResult, evaluateSteps, evaluateShots} from '../tools/check-frontend-display.mjs';

const assertPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'specs', 'ROW-012-014.assert.json');
const contract = JSON.parse(readFileSync(assertPath, 'utf8')).frontendDisplay;

const entries = contract.shots.map((shot) => ({
  name: shot.name.replace(/\.(?:png|jpe?g|webp)$/i, ''),
  file: `raw-screenshots/${shot.name}`,
  bytes: 1500000,
  status: 'unverified',
}));

function result(gates) {
  return {caseId: 'ROW-012-014', status: 'failed', reason: null, gates,
    steps: [], screenshots: {entries}};
}

test('失败/判据无效分支：业务步骤真实状态与业务截图门控', () => {
  const r = result({environment: 'verified', session: 'verified', intro: 'verified', walk: 'verified', face: 'verified',
    row012: 'dialogue-action-observed', dock: 'verified', dockFace: 'verified', boat: 'failed', motel: 'failed'});
  const display = buildFrontendDisplay(contract, r);
  assert.deepEqual(display.steps.map((s) => s.status), ['passed', 'blocked', 'skipped', 'not-run', 'failed', 'failed']);
  assert.equal(display.shots.length, 5);
  assert.ok(!display.shots.some((s) => s.name === '09-motel-arrived.png'));
  assert.equal(display.shots[0].label, '场景就绪（重置后）');
  r.frontendDisplay = display;
  assert.deepEqual(evaluateResult(r, {contract}), []);
  assert.deepEqual(evaluateSteps(display.steps), []);
  assert.deepEqual(evaluateShots(display.shots, {caseStatus: 'failed'}), []);
});

test('全部业务状态 verified 时才展示到达火烈鸟礁截图', () => {
  const r = result({environment: 'verified', session: 'verified', intro: 'verified', walk: 'verified', face: 'verified',
    row012: 'passed', dock: 'verified', dockFace: 'verified', boat: 'verified', motel: 'verified'});
  const display = buildFrontendDisplay(contract, r);
  assert.deepEqual(display.steps.map((s) => s.status), ['passed', 'passed', 'skipped', 'not-run', 'passed', 'passed']);
  assert.equal(display.shots.length, 6);
  assert.ok(display.shots.some((s) => s.name === '09-motel-arrived.png' && s.label === '到达火烈鸟礁'));
  r.frontendDisplay = display;
  assert.deepEqual(evaluateResult(r, {contract}), []);
});

test('环境阻塞分支不展示未验证截图，也不伪造通过', () => {
  const r = result({environment: 'blocked', session: 'not-run', intro: 'not-run', walk: 'not-run', face: 'not-run',
    row012: 'not-run', dock: 'not-run', dockFace: 'not-run', boat: 'not-run', motel: 'not-run'});
  r.steps = [{id: 'S0', name: 'environment-account', status: 'blocked'}];
  const display = buildFrontendDisplay(contract, r);
  assert.equal(display.steps[0].status, 'blocked');
  assert.equal(display.steps[1].status, 'not-run');
  assert.equal(display.steps[4].status, 'not-run');
  assert.equal(display.shots.length, 0);
  r.frontendDisplay = display;
  assert.deepEqual(evaluateResult(r, {contract}), []);
});

test('RN-018~RN-022 合同在全部 gates verified + 真实截图条目时可通过展示门禁', () => {
  for (const id of ['RN-018', 'RN-019', 'RN-020', 'RN-021', 'RN-022']) {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'specs', id + '.assert.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const displayContract = doc.frontendDisplay;
    const reqKeys = [...new Set(displayContract.shots.flatMap(sh => Object.keys(sh.requires || {})))];
    const gates = Object.fromEntries([...reqKeys, 'cleanup', 'screenshots'].map(k => [k, 'verified']));
    const shotEntries = displayContract.shots.map(sh => ({name: sh.name, file: sh.name, bytes: 2_000_000, status: 'captured'}));
    const result = {caseId: id, status: 'passed', reason: null, gates, screenshots: {entries: shotEntries}};
    result.frontendDisplay = buildContractDisplay(displayContract, result,
      () => displayContract.steps.map(() => ({status: 'passed', message: '业务校验已通过'})));
    assert.deepEqual(evaluateResult(result, {contract: displayContract}), [], id + ' display result violations');
    assert.deepEqual(evaluateSteps(result.frontendDisplay.steps), [], id + ' step violations');
    assert.deepEqual(evaluateShots(result.frontendDisplay.shots, {caseStatus: 'passed'}), [], id + ' shot violations');
    assert.equal(result.frontendDisplay.shots.length, displayContract.shots.length, id + ' shot count');
  }
});

test('RN-051~RN-058 经济用例展示合同在 gates verified + 真实截图时可通过门禁', () => {
  for (const id of ['RN-051', 'RN-052', 'RN-053', 'RN-054', 'RN-055', 'RN-056', 'RN-057', 'RN-058']) {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'specs', id + '.assert.json');
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const displayContract = doc.frontendDisplay;
    const reqKeys = [...new Set(displayContract.shots.flatMap(sh => Object.keys(sh.requires || {})))];
    const gates = Object.fromEntries([...reqKeys, 'cleanup', 'screenshots'].map(k => [k, 'verified']));
    const shotEntries = displayContract.shots.map(sh => ({name: sh.name, file: sh.name, bytes: 2_000_000, status: 'captured'}));
    const result = {caseId: id, status: 'passed', reason: null, gates, screenshots: {entries: shotEntries}};
    result.frontendDisplay = buildContractDisplay(displayContract, result,
      () => displayContract.steps.map(() => ({status: 'passed', message: '业务校验已通过'})));
    assert.deepEqual(evaluateResult(result, {contract: displayContract}), [], id + ' display result violations');
    assert.deepEqual(evaluateSteps(result.frontendDisplay.steps), [], id + ' step violations');
    assert.deepEqual(evaluateShots(result.frontendDisplay.shots, {caseStatus: 'passed'}), [], id + ' shot violations');
    assert.equal(result.frontendDisplay.shots.length, displayContract.shots.length, id + ' shot count');
  }
});
