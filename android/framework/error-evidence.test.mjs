import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeError, sanitizeErrorMessage, sanitizeReasonText } from './error-evidence.mjs';

test('sanitizeError keeps category, code, kind chain and replan stage while redacting secrets', () => {
  const root = Object.assign(new Error('walk failed token=secret-value at https://example.invalid/path'), {
    name: 'AggregateError', code: 'E_WALK', replanStage: 'read-plan', replanAttempt: 2,
  });
  const cause = Object.assign(new Error('env-block: openid=abc1234567890abcdef'), { code: 'ENV_BLOCK' });
  root.cause = cause;
  root.errors = [new Error('walk-release-unverified'), new TypeError('walk-resource-cleanup-unverified')];
  root.results = {
    up: { verified: false, gameReleaseVerified: false, error: 'up-timeout' },
    evidence: { verified: false, event: 'hold-closed', reason: 'walk-release-evidence-unavailable' },
    cleanup: { verified: false, settled: false, stage: 'failure', records: [{ status: 'failed' }, { status: 'done' }] },
    sampleEvidence: { verified: true, event: 'motion-observed', seq: 42 },
  };
  const out = sanitizeError(root);
  assert.equal(out.name, 'AggregateError');
  assert.equal(out.code, 'E_WALK');
  assert.equal(out.replanStage, 'read-plan');
  assert.equal(out.replanAttempt, 2);
  assert.equal(out.cause.code, 'ENV_BLOCK');
  assert.equal(out.errors.length, 2);
  assert.equal(out.errors[1].name, 'TypeError');
  assert.equal(out.results.up.verified, false);
  assert.equal(out.results.evidence.verified, false);
  assert.equal(out.results.cleanup.records, 2);
  assert.equal(out.results.cleanup.failed, 1);
  assert.equal(out.results.sampleEvidence.seq, 42);
  const raw = JSON.stringify(out);
  assert.equal(raw.includes('secret-value'), false);
  assert.equal(raw.includes('example.invalid'), false);
  assert.equal(raw.includes('abc1234567890abcdef'), false);
});

test('sanitizeErrorMessage is a single-line slug, not [object Object]', () => {
  assert.equal(sanitizeErrorMessage(new Error('env-block: target changed')), 'env-block: target changed');
  assert.equal(String(sanitizeErrorMessage(new Error('boom'))).includes('[object Object]'), false);
});

test('sanitizeReasonText keeps stable error slugs and truncates long text', () => {
  assert.equal(sanitizeReasonText('walk-replan-generation-changed'), 'walk-replan-generation-changed');
  assert.equal(sanitizeReasonText('password=hunter2 serial=ABCDEF1234567890'), 'password=<redacted> serial=<redacted>');
  assert.equal(sanitizeReasonText('abcdefghij '.repeat(100)).length, 240);
});
