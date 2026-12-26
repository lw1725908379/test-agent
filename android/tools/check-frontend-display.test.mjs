/**
 * 离线测试：Android 前端展示门禁（基于 PC 冒烟业务步骤/截图标签做法）。
 * 覆盖中文业务步骤名与业务状态、截图业务标签、passed 证据门、result.frontendDisplay
 * 与 screenshots.entries/gates/合同 requires 一致性、合同校验与 runner payload。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSteps, evaluateShots, evaluateFrontendRows, evaluateResult,
  evaluateContract, evaluateRunPayload, gateRequiresSatisfied, evaluateMounts,
} from './check-frontend-display.mjs';

const validSteps = [
  {index: 1, name: '剧情前置：重置到起点 + 进入红名号', status: 'passed', durationMs: 1000, message: '重置剧情并进入红名号'},
  {index: 2, name: '到达火烈鸟礁', status: 'failed', durationMs: null, message: '乘艇后未到达火烈鸟礁'},
];
const validShots = [
  {name: '00-scene-ready.png', label: '场景就绪（重置后）'},
  {name: 'video.mp4', label: '过程录像', kind: 'video'},
];

test('PC 同形中文业务步骤与业务截图标签通过门禁', () => {
  assert.deepEqual(evaluateSteps(validSteps), []);
  assert.deepEqual(evaluateShots(validShots, {caseStatus: 'failed'}), []);
  assert.deepEqual(evaluateFrontendRows({steps: validSteps, shots: validShots, caseStatus: 'failed'}), []);
});

test('技术阶段名/技术状态被拒绝', () => {
  const v = evaluateSteps([
    {name: 'S0 environment-account', status: 'executed', message: ''},
    {name: 'S1 story-start-normalization', status: 'oracle-invalid', message: ''},
    {name: 'S3 row012-talk-and-subsequent-story', status: 'talk-executed', message: ''},
    {name: 'S3b mobile-walk-to-dock-and-boat-motel', status: 'failed', message: 'mobile-boat-motel-not-observed'},
  ]);
  const codes = new Set(v.map((x) => x.code));
  for (const code of ['step-name-technical', 'step-status-invalid']) assert.ok(codes.has(code), `应包含 ${code}`);
  assert.ok(v.some((x) => x.code === 'step-status-invalid' && x.detail.includes('executed')));
  assert.ok(v.some((x) => x.code === 'step-status-invalid' && x.detail.includes('oracle-invalid')));
});

test('截图技术文件名/通用标签被拒绝，passed 必须有关键截图', () => {
  const v = evaluateShots([
    {name: '00-scene-ready.png', label: '00-scene-ready'},
    {name: '03-broker-entry.png', label: '截图'},
  ]);
  const codes = v.map((x) => x.code);
  assert.ok(codes.includes('shot-label-technical'));
  assert.ok(codes.includes('shot-label-not-chinese'));
  assert.ok(evaluateSteps([]).some((x) => x.code === 'steps-empty'));
  const passedV = evaluateShots([{name: 'video.mp4', label: '过程录像', kind: 'video'}], {caseStatus: 'passed'});
  assert.ok(passedV.some((x) => x.code === 'shots-empty'));
});

test('result.frontendDisplay 缺失被拒绝', () => {
  const v = evaluateResult({caseId: 'ROW-012-014', status: 'failed', steps: [], shots: []});
  assert.ok(v.some((x) => x.code === 'frontend-display-missing'));
});

test('未验证 motel 时展示到达火烈鸟礁截图被判 shot-claim-unverified', () => {
  const result = {
    caseId: 'ROW-012-014', status: 'failed', gates: {intro: 'verified', motel: 'failed'},
    screenshots: {entries: [{name: '00-scene-ready', file: 'raw-screenshots/00-scene-ready.png', bytes: 1000}]},
    frontendDisplay: {
      schemaVersion: 1, steps: validSteps,
      shots: [
        {name: '00-scene-ready.png', label: '场景就绪（重置后）', requires: {intro: 'verified'}},
        {name: '09-motel-arrived.png', label: '到达火烈鸟礁', requires: {motel: 'verified'}},
      ],
    },
  };
  const v = evaluateResult(result);
  const codes = v.map((x) => x.code);
  assert.ok(codes.includes('shot-claim-unverified'));
  assert.ok(codes.includes('shot-source-missing'));
  assert.equal(gateRequiresSatisfied({motel: 'verified'}, result.gates).ok, false);
});

test('result 与合同一致时通过；缺合同步骤/已满足合同截图缺失会被发现', () => {
  const contract = {
    schemaVersion: 1,
    steps: [{name: '剧情前置：重置到起点 + 进入红名号'}, {name: '到达火烈鸟礁'}],
    shots: [
      {name: '00-scene-ready.png', label: '场景就绪（重置后）', requires: {intro: 'verified'}},
      {name: '09-motel-arrived.png', label: '到达火烈鸟礁', requires: {motel: 'verified'}},
    ],
  };
  const result = {
    caseId: 'ROW-012-014', status: 'failed', gates: {intro: 'verified', motel: 'failed'},
    screenshots: {entries: [{name: '00-scene-ready', file: 'raw-screenshots/00-scene-ready.png', bytes: 1000}]},
    frontendDisplay: {
      schemaVersion: 1,
      steps: validSteps,
      shots: [
        {name: '00-scene-ready.png', label: '场景就绪（重置后）', requires: {intro: 'verified'}},
      ],
    },
  };
  assert.deepEqual(evaluateResult(result, {contract}), []);
  const missingStep = structuredClone(result);
  missingStep.frontendDisplay.steps = missingStep.frontendDisplay.steps.slice(0, 1);
  assert.ok(evaluateResult(missingStep, {contract}).some((x) => x.code === 'contract-step-missing'));
  const satisfiedGate = structuredClone(result);
  satisfiedGate.gates.motel = 'verified';
  assert.ok(evaluateResult(satisfiedGate, {contract}).some((x) => x.code === 'contract-shot-missing'));
});

test('合同校验：缺合同、技术步骤名/截图标签、spec 未接入', () => {
  assert.ok(evaluateContract(undefined, {specSource: 'const a = 1;', where: 'ROW-999'}).some((x) => x.code === 'contract-missing'));
  const bad = evaluateContract({
    schemaVersion: 1,
    steps: [{name: 'S0 environment-account'}],
    shots: [{name: '00-scene-ready.png', label: '00-scene-ready', requires: {intro: 'verified'}}],
  }, {specSource: 'const r = {frontendDisplay};', where: 'ROW-999'});
  const codes = bad.map((x) => x.code);
  assert.ok(codes.includes('contract-step-invalid'));
  assert.ok(codes.includes('contract-shot-invalid'));
  assert.ok(!codes.includes('spec-frontend-display-unwired'));
  const good = evaluateContract({
    schemaVersion: 1,
    steps: [{name: '剧情前置：重置到起点 + 进入红名号'}],
    shots: [{name: '00-scene-ready.png', label: '场景就绪（重置后）', requires: {intro: 'verified'}}],
  }, {specSource: 'const r = {frontendDisplay};', where: 'ROW-999'});
  assert.deepEqual(good, []);
});

test('多平台 agent/skill 挂载覆盖（CodeBuddy/Claude/Codex/.agents/manual-agents）', () => {
  assert.deepEqual(evaluateMounts(), []);
});

test('runner payload：前端实际步骤/截图数据校验', () => {
  const technical = evaluateRunPayload({cases: [{id: 'ROW-012-014', status: 'failed',
    steps: [{name: 'S0 environment-account', status: 'executed'}],
    shots: [{name: '00-scene-ready.png', label: '00-scene-ready'}]}]});
  const codes = technical.map((x) => x.code);
  assert.ok(codes.includes('step-name-technical'));
  assert.ok(codes.includes('step-status-invalid'));
  assert.ok(codes.includes('shot-label-technical'));
  assert.ok(technical.every((x) => x.where.startsWith('case ROW-012-014.')));
  const ok = evaluateRunPayload({run: {cases: [{id: 'ROW-012-014', status: 'failed', steps: validSteps, shots: validShots}]}});
  assert.deepEqual(ok, []);
});

test('展示截图的 requires 用 result.gates 复核，合同截图漏挂会被门抓到', () => {
  const contract = {
    schemaVersion: 1,
    steps: [{name: '进入场景并核对业务状态'}],
    shots: [{name: '01-business.png', label: '业务画面就绪', requires: {onDuty: 'verified'}}],
  };
  const result = {
    caseId: 'RN-038', status: 'passed', gates: {onDuty: 'pending'},
    frontendDisplay: {
      schemaVersion: 1,
      steps: [{index: 1, name: '进入场景并核对业务状态', status: 'passed', message: '业务校验已通过'}],
      shots: [{name: '01-business.png', label: '业务画面就绪', requires: {onDuty: 'verified'}}],
    },
    screenshots: {entries: [{name: '01-business.png', file: '01-business.png', bytes: 2048}]},
  };
  const unmet = evaluateResult(result, {contract}).map(v => v.code);
  assert.ok(unmet.includes('shot-claim-unverified'));
  const verified = {...result, gates: {onDuty: 'verified'}};
  assert.deepEqual(evaluateResult(verified, {contract}), []);
  const omitted = {...verified, frontendDisplay: {...verified.frontendDisplay, shots: []}};
  assert.ok(evaluateResult(omitted, {contract}).some(v => v.code === 'contract-shot-missing'));
});
