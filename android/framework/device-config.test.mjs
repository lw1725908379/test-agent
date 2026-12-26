/**
 * Offline tests for framework/device-config.mjs: schema validation, secret-key
 * rejection, atomic config persistence, env-over-file precedence, redaction
 * and adb path candidate ordering. No device or network is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CONFIG_SCHEMA_VERSION, DEFAULT_PACKAGE, adbPathCandidates, configToEnv, emptyConfig,
  loadConfigFile, loadEffectiveConfig, mergeConfig, normalizeConfig, redactedConfig,
  resolveConfigPath, writeConfigFile,
} from './device-config.mjs';

/** Create a temporary directory removed at test end. */
function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rn-device-config-'));
}

test('empty and partial configs normalize with schema defaults', () => {
  const empty = emptyConfig();
  assert.equal(empty.schemaVersion, CONFIG_SCHEMA_VERSION);
  assert.equal(empty.packageName, DEFAULT_PACKAGE);
  assert.deepEqual(empty.display.stick, {x: null, y: null, radius: null});
  assert.deepEqual(normalizeConfig({}), empty);
  const partial = normalizeConfig({adbPath: 'C:/tools/adb.exe', serial: 'DEV-1234',
    display: {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4}});
  assert.equal(partial.adbPath, 'C:/tools/adb.exe');
  assert.equal(partial.display.stick.radius, 96);
  assert.equal(partial.display.flatY, 8.4);
  assert.equal(JSON.stringify(partial).includes('password'), false);
});

test('validation rejects unknown keys, secrets, bad schema and invalid bounds', () => {
  assert.throws(() => normalizeConfig({unknown: 1}), /android-config-invalid: unknown-key/);
  assert.throws(() => normalizeConfig({password: 'x'}), /secret-key-not-allowed/);
  assert.throws(() => normalizeConfig({display: {token: 'x'}}), /secret-key-not-allowed/);
  assert.throws(() => normalizeConfig({display: {stick: {openid: 'x'}}}), /secret-key-not-allowed/);
  assert.throws(() => normalizeConfig({schemaVersion: 2}), /schema-version/);
  assert.throws(() => normalizeConfig({serial: 'bad serial!'}), /serial/);
  assert.throws(() => normalizeConfig({packageName: 'bad'}), /packageName/);
  assert.throws(() => normalizeConfig({display: {widthPx: 0}}), /display\.widthPx/);
  assert.throws(() => normalizeConfig({display: {stick: {x: 327, y: 797}}}), /display\.stick-partial/);
  assert.throws(() => normalizeConfig({display: {widthPx: 100, heightPx: 100, stick: {x: 50, y: 50, radius: 60}}}),
    /display\.stick-bounds/);
  assert.throws(() => normalizeConfig({display: {flatY: 'x'}}), /display\.flatY/);
});

test('config file round-trips atomically and missing file returns defaults', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'nested', 'android.json');
    const missing = loadConfigFile(file);
    assert.equal(missing.exists, false);
    assert.equal(missing.config.packageName, DEFAULT_PACKAGE);
    const written = writeConfigFile({adbPath: 'C:/platform-tools/adb.exe', serial: 'DEV-1234',
      scrcpyServer: 'C:/tools/server.jar',
      display: {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4}}, file);
    assert.equal(written.serial, 'DEV-1234');
    const loaded = loadConfigFile(file);
    assert.equal(loaded.exists, true);
    assert.deepEqual(loaded.config, written);
    const leftovers = fs.readdirSync(path.dirname(file)).filter(name => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
    fs.writeFileSync(file, '{bad json', 'utf8');
    assert.throws(() => loadConfigFile(file), /android-config-invalid: json/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('mergeConfig merges nested display/stick and rejects secret patches', () => {
  const base = {display: {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4}};
  const next = mergeConfig(base, {serial: 'DEV-1234', display: {flatY: 9.1, stick: {x: 300}}});
  assert.equal(next.serial, 'DEV-1234');
  assert.equal(next.display.flatY, 9.1);
  assert.deepEqual(next.display.stick, {x: 300, y: 797, radius: 96});
  assert.throws(() => mergeConfig(base, {token: 'x'}), /secret-key-not-allowed/);
});

test('effective config applies env over file/detect precedence and validates env numbers', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'android.json');
    writeConfigFile({adbPath: 'C:/config/adb.exe', serial: 'DEV-1234', scrcpyServer: 'C:/config/server.jar',
      display: {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4}}, file);
    const plain = loadEffectiveConfig({configPath: file, env: {}});
    assert.equal(plain.config.adbPath, 'C:/config/adb.exe');
    assert.equal(plain.sources.adbPath, 'config');
    assert.equal(plain.sources.packageName, 'default');
    const overridden = loadEffectiveConfig({configPath: file, env: {
      RN_ANDROID_ADB: 'C:/env/adb.exe', RN_ANDROID_PACKAGE: 'com.example.pkg',
      RN_ANDROID_DISPLAY_W: '2400', RN_ANDROID_STICK_RADIUS: '90', RN_ANDROID_FLAT_Y: '9.5',
    }});
    assert.equal(overridden.config.adbPath, 'C:/env/adb.exe');
    assert.equal(overridden.sources.adbPath, 'env');
    assert.equal(overridden.config.packageName, 'com.example.pkg');
    assert.equal(overridden.config.display.widthPx, 2400);
    assert.equal(overridden.config.display.stick.radius, 90);
    assert.equal(overridden.config.display.flatY, 9.5);
    assert.throws(() => loadEffectiveConfig({configPath: file, env: {RN_ANDROID_DISPLAY_W: 'abc'}}),
      /android-config-invalid: env-RN_ANDROID_DISPLAY_W/);
    assert.throws(() => loadEffectiveConfig({configPath: file, env: {RN_ANDROID_STICK_RADIUS: '0'}}),
      /android-config-invalid: env-RN_ANDROID_STICK_RADIUS/);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('configToEnv maps all RN_ANDROID values, redaction hides serial, candidates are ordered', () => {
  const config = {adbPath: 'C:/tools/adb.exe', serial: 'DEV-1234', packageName: 'com.example.app',
    scrcpyServer: 'C:/tools/scrcpy.jar',
    display: {widthPx: 2376, heightPx: 1080, stick: {x: 327, y: 797, radius: 96}, flatY: 8.4}};
  const env = configToEnv(config);
  assert.equal(env.RN_ANDROID_ADB, 'C:/tools/adb.exe');
  assert.equal(env.RN_ANDROID_SERIAL, 'DEV-1234');
  assert.equal(env.RN_ANDROID_DISPLAY_W, '2376');
  assert.equal(env.RN_ANDROID_STICK_RADIUS, '96');
  assert.equal(env.RN_ANDROID_FLAT_Y, '8.4');
  const redacted = redactedConfig(config);
  assert.equal(redacted.serial, '<configured>');
  assert.equal(JSON.stringify(redacted).includes('DEV-1234'), false);
  const candidates = adbPathCandidates({env: {RN_ANDROID_ADB: 'C:/env/adb.exe', ANDROID_HOME: 'C:/sdk'},
    config});
  assert.equal(candidates[0].path, path.resolve('C:/env/adb.exe'));
  assert.equal(candidates.some(item => item.source === 'config'), true);
  assert.equal(candidates.some(item => item.source === 'android-sdk'), true);
  assert.equal(candidates.at(-1).source, 'path');
  assert.equal(resolveConfigPath({env: {RN_ANDROID_CONFIG: 'C:/tmp/custom.json'}}), path.resolve('C:/tmp/custom.json'));
});
