/** Offline tests for the 35-contract cross-case gate. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateCaseContract, evaluateAllContracts, KNOWN_EXCEPTIONS} from './check-case-contracts.mjs';

const doc = (over = {}) => ({
  schemaVersion: 1, caseId: 'RN-999', spec: 'RN-999.spec.mjs',
  sourceSpec: 'test/specs/ROW-216.spec.mjs', expected: ['中文预期'],
  assertions: [{id: 'A1', expected: '中文', kind: 'hard', oracle: 'QA /__qa/status', op: 'verified', evidence: 'police/index.ts:1'}],
  frontendDisplay: {schemaVersion: 1, basis: '测试', steps: [{name: '进入场景并核对'}],
    shots: [{name: '01.png', label: '业务画面', requires: {entry: 'verified'}}]},
  ...over,
});

test('a well-formed contract passes with matching catalog and spec source', () => {
  const spec = 'const GATE_EXPECTATIONS = {entry: "verified"};\n// frontendDisplay';
  const out = evaluateCaseContract({doc: doc(), specSource: spec,
    catalogRow: {spec: 'android/specs/RN-999.spec.mjs', sourceSpec: 'test/specs/ROW-216.spec.mjs'}});
  assert.deepEqual(out, []);
});

test('broken assertions, display labels and gate drift are reported', () => {
  const bad = doc({assertions: [{id: 'A1', kind: 'soft'}],
    frontendDisplay: {schemaVersion: 1, steps: [{name: 'S1 tech'}],
      shots: [{name: '01.png', label: '01.png', requires: {unknownGate: 'verified'}}]}});
  const codes = evaluateCaseContract({doc: bad, specSource: 'const GATE_EXPECTATIONS = {entry: "verified"}; frontendDisplay',
    catalogRow: {spec: 'wrong', sourceSpec: 'wrong'}}).map(v => v.code);
  for (const code of ['assertion-kind', 'assertion-oracle', 'assertion-evidence', 'display-step-name',
    'display-shot-label', 'display-shot-label-equals-name', 'display-requires-unknown-gate',
    'catalog-spec-mismatch']) assert.ok(codes.includes(code), code);
});

test('all 40 real contracts are checked, with only source-verified known exceptions', () => {
  const r = evaluateAllContracts();
  assert.equal(r.contracts, 40);
  assert.equal(r.catalog, 34);
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  assert.equal(r.violations.length, 0);
  assert.ok(r.knownExceptions.length <= KNOWN_EXCEPTIONS.length);
  assert.ok(r.knownExceptions.every(v => KNOWN_EXCEPTIONS.some(k => k.code === v.code && k.where === v.where)));
});
