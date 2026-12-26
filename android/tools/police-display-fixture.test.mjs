/**
 * Offline tests for the police display fixture generator and the negative
 * gate: a fixture whose gates are unmet must NOT pass the frontend gate, so a
 * broken contract cannot masquerade as a passing case.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {POLICE_CASES, buildResult, gatesFor, writeFixtures} from './police-display-fixture.mjs';
import {evaluateResult} from './check-frontend-display.mjs';

const specs = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../specs');

test('gatesFor covers every gate referenced by contract shots', () => {
  const contract = JSON.parse(readFileSync(path.join(specs, 'RN-040.assert.json'), 'utf8'));
  const gates = gatesFor(contract);
  for (const shot of contract.frontendDisplay.shots) {
    for (const key of Object.keys(shot.requires ?? {})) assert.equal(gates[key], 'verified');
  }
});

test('every police case fixture passes the frontend gate with real file entries', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'police-fd-'));
  try {
    const written = writeFixtures({out: dir});
    assert.deepEqual(written.map(item => item.caseId), [...POLICE_CASES]);
    for (const item of written) {
      const result = JSON.parse(readFileSync(item.file, 'utf8'));
      const contract = JSON.parse(readFileSync(path.join(specs, `${item.caseId}.assert.json`), 'utf8')).frontendDisplay;
      assert.deepEqual(evaluateResult(result, {contract}), [], `${item.caseId} should be clean`);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('an unmet gate makes the same fixture fail instead of silently passing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'police-fd-neg-'));
  try {
    const contract = JSON.parse(readFileSync(path.join(specs, 'RN-042.assert.json'), 'utf8'));
    const result = buildResult(contract, dir);
    result.gates.chestBlock = 'pending';
    const violations = evaluateResult(result, {contract: contract.frontendDisplay});
    assert.equal(violations.some(v => v.code === 'shot-claim-unverified'), true);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('a missing screenshot file is reported as shot-source-missing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'police-fd-missing-'));
  try {
    const contract = JSON.parse(readFileSync(path.join(specs, 'RN-038.assert.json'), 'utf8'));
    const result = buildResult(contract, dir);
    const name = result.frontendDisplay.shots[0].name;
    writeFileSync(path.join(dir, name), '');
    result.screenshots.entries[0].bytes = 0;
    const violations = evaluateResult(result, {contract: contract.frontendDisplay});
    assert.equal(violations.some(v => v.code === 'shot-source-missing'), true);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
