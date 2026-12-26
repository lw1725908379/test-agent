/** Offline tests for the "PC practice before modification" core gate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  globRe, evaluateSource, evaluateEvidence, evaluatePcPractice, evaluateStatic, loadEvidence,
  CONTROLLED_PREFIXES,
} from './check-pc-practice.mjs';

const evidence = () => ({
  id: 'x', topic: '加载过程禁止 TP',
  appliesTo: ['android/flows/**/*.mjs', 'android/specs/**/*.spec.mjs'],
  sources: [
    {kind: 'pc-flow', path: 'test/flows/start.mjs', line: 106, note: 'sceneReadyReasons'},
    {kind: 'experience', path: 'docs/redname-workflow/经验与迭代.md', line: 1763, note: 'loading 稳态'},
    {kind: 'product', path: '../redname/game/src/render/input.ts', line: 335, note: '输入门禁'},
  ],
});

test('globRe matches flat and nested controlled paths', () => {
  assert.equal(globRe('android/flows/**/*.mjs').test('android/flows/open-area-tp.mjs'), true);
  assert.equal(globRe('android/flows/**/*.mjs').test('android/flows/sub/a.mjs'), true);
  assert.equal(globRe('android/specs/**/*.spec.mjs').test('android/specs/RN-019.spec.mjs'), true);
  assert.equal(globRe('android/flows/**/*.mjs').test('android/specs/RN-019.spec.mjs'), false);
});

test('evaluateSource fails closed on missing file, out-of-range line and bad kind', () => {
  assert.equal(evaluateSource(evidence().sources[0]).ok, true);
  assert.equal(evaluateSource({kind: 'pc-flow', path: 'no/such.mjs', line: 1, note: 'x'}).code, 'pc-practice-source-missing');
  assert.equal(evaluateSource({kind: 'pc-flow', path: 'test/flows/start.mjs', line: 999999, note: 'x'}).code,
    'pc-practice-source-line-invalid');
  assert.equal(evaluateSource({kind: 'guess', path: 'test/flows/start.mjs', line: 1, note: 'x'}).code,
    'pc-practice-source-invalid');
});

test('evaluateEvidence requires pc-flow plus experience/product citations', () => {
  assert.deepEqual(evaluateEvidence(evidence()), []);
  const bad = evidence();
  bad.sources = bad.sources.filter(s => s.kind !== 'pc-flow');
  assert.ok(evaluateEvidence(bad).some(v => v.code === 'pc-practice-source-incomplete'));
  assert.ok(evaluateEvidence({malformed: true, reason: 'bad json'}).some(v => v.code === 'pc-practice-evidence-malformed'));
});

test('evaluatePcPractice blocks a controlled change with no evidence', () => {
  const blocked = evaluatePcPractice({changedFiles: ['android/flows/open-area-tp.mjs'], evidence: []});
  assert.equal(blocked.ok, false);
  assert.equal(blocked.controlled.length, 1);
  assert.equal(blocked.violations[0].code, 'pc-practice-missing');
  assert.equal(evaluatePcPractice({changedFiles: ['README.md'], evidence: []}).ok, true);
  assert.equal(evaluatePcPractice({changedFiles: ['android/specs/RN-019.spec.mjs'], evidence: [evidence()]}).ok, true);
  assert.equal(evaluatePcPractice({changedFiles: ['android/device/qa-diag.mjs'], evidence: [evidence()]}).ok, false);
});

test('static core gate sees the real evidence library and its own wiring', () => {
  const records = loadEvidence();
  assert.ok(records.length >= 1);
  assert.ok(records.some(r => /加载|loading|TP|teleport/i.test(r.topic ?? '')));
  const report = evaluateStatic();
  assert.equal(report.ok, true, JSON.stringify(report.violations));
  assert.ok(CONTROLLED_PREFIXES.includes('android/flows/'));
});
