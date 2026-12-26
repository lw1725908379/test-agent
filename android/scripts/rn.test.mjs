/**
 * Offline tests for scripts/rn.mjs CLI contract: help, config persistence with
 * redacted serial output, secret/unknown option rejection and fail-closed
 * confirmations for real-drag/real-run commands. No device or network is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'rn.mjs');

/** Build a clean environment without inherited RN_ANDROID_* overrides. */
function cleanEnv(extra = {}) {
  const env = {...process.env};
  for (const key of Object.keys(env)) if (key.startsWith('RN_ANDROID_')) delete env[key];
  return {...env, ...extra};
}

/** Run the CLI synchronously and return stdout/stderr/status. */
function runCli(args, env = {}) {
  return spawnSync(process.execPath, [script, ...args], {encoding: 'utf8', timeout: 15000, env: cleanEnv(env)});
}

test('rn --help documents commands, config location, precedence and safety notes', () => {
  const out = runCli(['--help']);
  assert.equal(out.status, 0);
  for (const needle of ['connect', 'config', 'doctor', 'preflight', 'face --confirm-drag',
    'spec --confirm-run', '.config/android.json', 'RN_ANDROID_CONFIG', '串号不会在终端']) {
    assert.ok(out.stdout.includes(needle), `help missing: ${needle}`);
  }
  assert.equal(runCli([]).status, 0);
});

test('rn rejects unknown commands and options without touching device state', () => {
  const unknown = runCli(['nope']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /未知命令/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-cli-'));
  try {
    const configPath = path.join(dir, 'android.json');
    const badOption = runCli(['config', '--password', 'x'], {RN_ANDROID_CONFIG: configPath});
    assert.equal(badOption.status, 2);
    assert.match(badOption.stderr, /未知选项/);
    assert.equal(fs.existsSync(configPath), false);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('rn config persists validated settings and redacts serial in all output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-cli-'));
  try {
    const configPath = path.join(dir, 'android.json');
    const env = {RN_ANDROID_CONFIG: configPath};
    const showMissing = runCli(['config', '--show'], env);
    assert.equal(showMissing.status, 0);
    assert.ok(showMissing.stdout.includes('尚未创建'));
    const update = runCli(['config', '--serial', 'TESTSERIAL1234', '--package', 'com.example.app',
      '--display', '2376x1080', '--stick-x', '327', '--stick-y', '797', '--stick-radius', '96',
      '--flat-y', '8.4'], env);
    assert.equal(update.status, 0, update.stderr);
    assert.equal(update.stdout.includes('TESTSERIAL1234'), false);
    assert.ok(update.stdout.includes('<configured>'));
    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(saved.serial, 'TESTSERIAL1234');
    assert.equal(saved.packageName, 'com.example.app');
    assert.deepEqual(saved.display, {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4});
    assert.equal(JSON.stringify(saved).match(/token|password|openid/i), null);
    const show = runCli(['config', '--show'], env);
    assert.equal(show.status, 0);
    assert.equal(show.stdout.includes('TESTSERIAL1234'), false);
    const badDisplay = runCli(['config', '--display', 'abc'], env);
    assert.equal(badDisplay.status, 2);
    assert.match(badDisplay.stderr, /--display 格式/);
    const partialStick = runCli(['config', '--stick-x', '10'], env);
    assert.equal(partialStick.status, 2);
    assert.match(partialStick.stderr, /同时提供/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('rn face/spec require explicit confirmation and missing config fails closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rn-cli-'));
  try {
    const env = {RN_ANDROID_CONFIG: path.join(dir, 'android.json')};
    const faceNoConfirm = runCli(['face'], env);
    assert.equal(faceNoConfirm.status, 2);
    assert.match(faceNoConfirm.stderr, /--confirm-drag/);
    const faceMissing = runCli(['face', '--confirm-drag'], env);
    assert.equal(faceMissing.status, 2);
    assert.match(faceMissing.stderr, /尚未配置 adb/);
    const specNoConfirm = runCli(['spec'], env);
    assert.equal(specNoConfirm.status, 2);
    assert.match(specNoConfirm.stderr, /--confirm-run/);
    const preflightMissing = runCli(['preflight'], env);
    assert.equal(preflightMissing.status, 2);
    assert.match(preflightMissing.stderr, /尚未配置 adb/);
    const connectMissingAdb = runCli(['connect', '--adb', path.join(dir, 'missing-adb.exe')], env);
    assert.equal(connectMissingAdb.status, 2);
    assert.match(connectMissingAdb.stderr, /adb 不存在/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
