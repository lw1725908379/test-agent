/**
 * Offline tests for scripts/face-verify.mjs CLI contract: --help prints the
 * declared environment/output/safety contract without touching any device or
 * creating a run directory, and unknown arguments fail with usage on stderr.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'face-verify.mjs');

test('face-verify --help documents env, outputs, safety boundary and shared interface', () => {
  const out = spawnSync(process.execPath, [script, '--help'], {encoding: 'utf8', timeout: 15000});
  assert.equal(out.status, 0);
  for (const needle of [
    'Usage: node android/scripts/face-verify.mjs [--help]',
    'No login, reset, TP, walking, dialogue open/answer',
    'RN_ANDROID_RUN_ID', 'RN_ANDROID_SERIAL', 'RN_ANDROID_FACE_DRAG_CONFIRM',
    'face-events.jsonl', 'face-reads.jsonl', 'face-surface.json', 'product-logs.json',
    'flows/face-action-stage.mjs',
  ]) assert.ok(out.stdout.includes(needle), `help missing: ${needle}`);
  assert.equal(out.stdout.includes('\n  RN_ANDROID_SERIAL=10'), false);
  assert.equal(existsSync(path.join(path.dirname(path.dirname(script)), '.reports', 'runs', 'undefined')), false);
});

test('face-verify rejects unknown arguments with usage and exit code 2', () => {
  const out = spawnSync(process.execPath, [script, '--unknown-flag'], {encoding: 'utf8', timeout: 15000});
  assert.equal(out.status, 2);
  assert.match(out.stderr, /Usage: node android\/scripts\/face-verify.mjs/);
});
