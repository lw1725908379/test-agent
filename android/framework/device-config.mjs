/**
 * Purpose: persisted local Android run configuration for the simple `rn.mjs`
 * CLI. Stores only device/runtime settings (adb path, serial, package, scrcpy
 * server, display/stick calibration) in `.config/android.json` (gitignored),
 * with strict schema validation, secret-key rejection, atomic writes and
 * environment-over-file precedence. Never reads or writes account credentials,
 * tokens, openid or session data; callers must not print the persisted serial.
 * Layer: framework (pure config/IO; no device, network or game state access).
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const CONFIG_SCHEMA_VERSION = 1;
export const DEFAULT_PACKAGE = 'com.lqoasispteltd.redname.hybrid.dev';
export const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_CONFIG_PATH = path.join(WORKSPACE_ROOT, '.config', 'android.json');

const TOP_KEYS = new Set(['schemaVersion', 'adbPath', 'serial', 'packageName', 'scrcpyServer', 'display', 'updatedAt']);
const DISPLAY_KEYS = new Set(['widthPx', 'heightPx', 'stick', 'flatY']);
const STICK_KEYS = new Set(['x', 'y', 'radius']);
const SECRET_KEY_RE = /(password|passwd|pwd|token|openid|secret|credential|cookie|session|authorization)/i;
const SERIAL_RE = /^[A-Za-z0-9._-]{4,64}$/;
const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;

/** Throw a canonical invalid-config error. */
const invalid = detail => { throw new Error(`android-config-invalid: ${detail}`); };

/** Return a fresh config with schema defaults and all optional fields null. */
export function emptyConfig() {
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    adbPath: null,
    serial: null,
    packageName: DEFAULT_PACKAGE,
    scrcpyServer: null,
    display: {widthPx: null, heightPx: null, stick: {x: null, y: null, radius: null}, flatY: null},
  };
}

/** Recursively reject secret-like keys so credentials never enter the config file. */
export function assertNoSecretKeys(value, trail = '') {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretKeys(item, trail);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) invalid(`secret-key-not-allowed:${trail}${key}`);
    assertNoSecretKeys(item, `${trail}${key}.`);
  }
}

/** Validate a nullable non-empty path string (no control characters). */
function nullablePath(value, field) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || /[\r\n\t\0]/.test(value) || !value.trim()) invalid(field);
  return value.trim();
}

/** Validate a nullable positive safe integer bounded by 16-bit display limits. */
function nullablePositiveInt(value, field, max = 65535) {
  if (value === undefined || value === null || value === '') return null;
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) invalid(field);
  return value;
}

/** Validate and normalize a full or partial config object (unknown/secret keys fail closed). */
export function normalizeConfig(input) {
  if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input))
    invalid('not-an-object');
  assertNoSecretKeys(input);
  for (const key of Object.keys(input)) if (!TOP_KEYS.has(key)) invalid(`unknown-key:${key}`);
  const schemaVersion = input.schemaVersion === undefined ? CONFIG_SCHEMA_VERSION : input.schemaVersion;
  if (schemaVersion !== CONFIG_SCHEMA_VERSION) invalid('schema-version');
  const adbPath = nullablePath(input.adbPath, 'adbPath');
  const scrcpyServer = nullablePath(input.scrcpyServer, 'scrcpyServer');
  let serial = null;
  if (input.serial !== undefined && input.serial !== null && input.serial !== '') {
    if (typeof input.serial !== 'string' || !SERIAL_RE.test(input.serial)) invalid('serial');
    serial = input.serial;
  }
  const packageName = input.packageName === undefined || input.packageName === null
    ? DEFAULT_PACKAGE : input.packageName;
  if (typeof packageName !== 'string' || !PACKAGE_RE.test(packageName)) invalid('packageName');
  const rawDisplay = input.display === undefined || input.display === null ? {} : input.display;
  if (typeof rawDisplay !== 'object' || Array.isArray(rawDisplay)) invalid('display');
  for (const key of Object.keys(rawDisplay)) if (!DISPLAY_KEYS.has(key)) invalid(`unknown-display-key:${key}`);
  const widthPx = nullablePositiveInt(rawDisplay.widthPx, 'display.widthPx');
  const heightPx = nullablePositiveInt(rawDisplay.heightPx, 'display.heightPx');
  const rawStick = rawDisplay.stick === undefined || rawDisplay.stick === null ? {} : rawDisplay.stick;
  if (typeof rawStick !== 'object' || Array.isArray(rawStick)) invalid('display.stick');
  for (const key of Object.keys(rawStick)) if (!STICK_KEYS.has(key)) invalid(`unknown-stick-key:${key}`);
  const stick = {
    x: nullablePositiveInt(rawStick.x, 'display.stick.x'),
    y: nullablePositiveInt(rawStick.y, 'display.stick.y'),
    radius: nullablePositiveInt(rawStick.radius, 'display.stick.radius', 1000),
  };
  const stickValues = [stick.x, stick.y, stick.radius];
  if (stickValues.some(value => value !== null) && stickValues.some(value => value === null))
    invalid('display.stick-partial');
  if (stick.radius !== null) {
    if (stick.x - stick.radius < 0 || stick.y - stick.radius < 0) invalid('display.stick-bounds');
    if (widthPx !== null && stick.x + stick.radius >= widthPx) invalid('display.stick-bounds');
    if (heightPx !== null && stick.y + stick.radius >= heightPx) invalid('display.stick-bounds');
  }
  let flatY = null;
  if (rawDisplay.flatY !== undefined && rawDisplay.flatY !== null && rawDisplay.flatY !== '') {
    if (typeof rawDisplay.flatY !== 'number' || !Number.isFinite(rawDisplay.flatY)) invalid('display.flatY');
    flatY = rawDisplay.flatY;
  }
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    adbPath, serial, packageName, scrcpyServer,
    display: {widthPx, heightPx, stick, flatY},
  };
}

/** Resolve the config file path (RN_ANDROID_CONFIG override, else workspace .config/android.json). */
export function resolveConfigPath({configPath = null, env = process.env} = {}) {
  if (configPath) return path.resolve(configPath);
  if (typeof env.RN_ANDROID_CONFIG === 'string' && env.RN_ANDROID_CONFIG.trim())
    return path.resolve(env.RN_ANDROID_CONFIG.trim());
  return DEFAULT_CONFIG_PATH;
}

/** Read and validate the persisted config; a missing file returns defaults without throwing. */
export function loadConfigFile(configPath = DEFAULT_CONFIG_PATH) {
  let text;
  try { text = fs.readFileSync(configPath, 'utf8'); }
  catch (error) {
    if (error?.code === 'ENOENT') return {exists: false, config: emptyConfig(), path: configPath};
    throw new Error(`android-config-read-failed: ${error?.code ?? 'io'}`);
  }
  let raw;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { invalid('json'); }
  return {exists: true, config: normalizeConfig(raw), path: configPath};
}

/** Validate and atomically write the persisted config (tmp file + rename, best-effort 0600). */
export function writeConfigFile(config, configPath = DEFAULT_CONFIG_PATH) {
  const normalized = normalizeConfig(config);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, {recursive: true});
  const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', {encoding: 'utf8', mode: 0o600});
    fs.renameSync(tmp, configPath);
  } catch (error) {
    try { fs.rmSync(tmp, {force: true}); } catch { /* best effort tmp cleanup */ }
    throw new Error(`android-config-write-failed: ${error?.code ?? 'io'}`);
  }
  try { fs.chmodSync(configPath, 0o600); } catch { /* Windows may not support POSIX mode bits */ }
  return normalized;
}

/** Merge a partial patch over an existing config (nested display/stick), validating the result. */
export function mergeConfig(base, patch = {}) {
  const current = normalizeConfig(base ?? {});
  assertNoSecretKeys(patch ?? {});
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) invalid('patch');
  const next = {...current};
  for (const key of ['adbPath', 'serial', 'packageName', 'scrcpyServer']) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) next[key] = patch[key];
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'display')) {
    const display = patch.display ?? {};
    if (typeof display !== 'object' || Array.isArray(display)) invalid('display');
    next.display = {
      ...current.display,
      ...(Object.prototype.hasOwnProperty.call(display, 'widthPx') ? {widthPx: display.widthPx} : {}),
      ...(Object.prototype.hasOwnProperty.call(display, 'heightPx') ? {heightPx: display.heightPx} : {}),
      ...(Object.prototype.hasOwnProperty.call(display, 'flatY') ? {flatY: display.flatY} : {}),
      ...(Object.prototype.hasOwnProperty.call(display, 'stick')
        ? {stick: {...current.display.stick, ...display.stick}} : {}),
    };
  }
  return normalizeConfig(next);
}

/** Parse a positive integer env override; empty/unset returns null, malformed throws. */
function envPositiveInt(env, name, max = 65535) {
  const raw = env[name];
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) invalid(`env-${name}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) invalid(`env-${name}`);
  return value;
}

/** Parse a finite numeric env override; empty/unset returns null, malformed throws. */
function envFinite(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) invalid(`env-${name}`);
  return value;
}

/**
 * Resolve effective config with env-over-file precedence and record each field's
 * source. Invalid env overrides or a bad config file fail closed; no secrets are read.
 */
export function loadEffectiveConfig({configPath = null, env = process.env} = {}) {
  const resolvedPath = resolveConfigPath({configPath, env});
  const file = loadConfigFile(resolvedPath);
  const base = file.config;
  const patch = {};
  const sources = {
    adbPath: file.exists && base.adbPath ? 'config' : 'missing',
    serial: file.exists && base.serial ? 'config' : 'missing',
    packageName: file.exists && base.packageName !== DEFAULT_PACKAGE ? 'config' : 'default',
    scrcpyServer: file.exists && base.scrcpyServer ? 'config' : 'missing',
    widthPx: file.exists && base.display.widthPx !== null ? 'config' : 'missing',
    heightPx: file.exists && base.display.heightPx !== null ? 'config' : 'missing',
    stick: base.display.stick.x !== null ? 'config' : 'missing',
    flatY: base.display.flatY !== null ? 'config' : 'missing',
  };
  if (typeof env.RN_ANDROID_ADB === 'string' && env.RN_ANDROID_ADB.trim()) {
    patch.adbPath = env.RN_ANDROID_ADB.trim(); sources.adbPath = 'env';
  }
  if (typeof env.RN_ANDROID_SERIAL === 'string' && env.RN_ANDROID_SERIAL.trim()) {
    patch.serial = env.RN_ANDROID_SERIAL.trim(); sources.serial = 'env';
  }
  if (typeof env.RN_ANDROID_PACKAGE === 'string' && env.RN_ANDROID_PACKAGE.trim()) {
    patch.packageName = env.RN_ANDROID_PACKAGE.trim(); sources.packageName = 'env';
  }
  if (typeof env.RN_ANDROID_SCRCPY_SERVER === 'string' && env.RN_ANDROID_SCRCPY_SERVER.trim()) {
    patch.scrcpyServer = env.RN_ANDROID_SCRCPY_SERVER.trim(); sources.scrcpyServer = 'env';
  }
  const envWidth = envPositiveInt(env, 'RN_ANDROID_DISPLAY_W');
  const envHeight = envPositiveInt(env, 'RN_ANDROID_DISPLAY_H');
  const envStickX = envPositiveInt(env, 'RN_ANDROID_STICK_X');
  const envStickY = envPositiveInt(env, 'RN_ANDROID_STICK_Y');
  const envStickRadius = envPositiveInt(env, 'RN_ANDROID_STICK_RADIUS', 1000);
  const envFlatY = envFinite(env, 'RN_ANDROID_FLAT_Y');
  const displayPatch = {};
  if (envWidth !== null) { displayPatch.widthPx = envWidth; sources.widthPx = 'env'; }
  if (envHeight !== null) { displayPatch.heightPx = envHeight; sources.heightPx = 'env'; }
  if (envStickX !== null) { displayPatch.stick = {...(displayPatch.stick ?? {}), x: envStickX}; }
  if (envStickY !== null) { displayPatch.stick = {...(displayPatch.stick ?? {}), y: envStickY}; }
  if (envStickRadius !== null) { displayPatch.stick = {...(displayPatch.stick ?? {}), radius: envStickRadius}; }
  if (envStickX !== null || envStickY !== null || envStickRadius !== null) sources.stick = 'env';
  if (envFlatY !== null) { displayPatch.flatY = envFlatY; sources.flatY = 'env'; }
  if (Object.keys(displayPatch).length > 0) patch.display = displayPatch;
  const config = mergeConfig(base, patch);
  return {path: resolvedPath, exists: file.exists, fileConfig: base, config, sources};
}

/** Convert resolved config to the RN_ANDROID_* environment map used by child scripts. */
export function configToEnv(config) {
  const normalized = normalizeConfig(config);
  const env = {};
  if (normalized.adbPath) env.RN_ANDROID_ADB = normalized.adbPath;
  if (normalized.serial) env.RN_ANDROID_SERIAL = normalized.serial;
  if (normalized.packageName) env.RN_ANDROID_PACKAGE = normalized.packageName;
  if (normalized.scrcpyServer) env.RN_ANDROID_SCRCPY_SERVER = normalized.scrcpyServer;
  if (normalized.display.widthPx !== null) env.RN_ANDROID_DISPLAY_W = String(normalized.display.widthPx);
  if (normalized.display.heightPx !== null) env.RN_ANDROID_DISPLAY_H = String(normalized.display.heightPx);
  if (normalized.display.stick.x !== null) env.RN_ANDROID_STICK_X = String(normalized.display.stick.x);
  if (normalized.display.stick.y !== null) env.RN_ANDROID_STICK_Y = String(normalized.display.stick.y);
  if (normalized.display.stick.radius !== null) env.RN_ANDROID_STICK_RADIUS = String(normalized.display.stick.radius);
  if (normalized.display.flatY !== null) env.RN_ANDROID_FLAT_Y = String(normalized.display.flatY);
  return env;
}

/** Return a copy safe for terminal display: the serial is marked configured, never printed. */
export function redactedConfig(config) {
  const normalized = normalizeConfig(config);
  return {...normalized, serial: normalized.serial ? '<configured>' : null};
}

/** Ordered adb path candidates from env, persisted config, Android SDK vars and PATH. */
export function adbPathCandidates({env = process.env, config = null} = {}) {
  const out = [];
  const add = (value, source) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const resolved = source === 'path' ? value.trim() : path.resolve(value.trim());
    if (!out.some(item => item.path.toLowerCase() === resolved.toLowerCase()))
      out.push({path: resolved, source});
  };
  add(env.RN_ANDROID_ADB, 'env');
  add(config?.adbPath, 'config');
  for (const root of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) {
    if (typeof root !== 'string' || !root.trim()) continue;
    add(path.join(root, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'), 'android-sdk');
    add(path.join(root, 'platform-tools', 'adb'), 'android-sdk');
  }
  add(process.platform === 'win32' ? 'adb.exe' : 'adb', 'path');
  return out;
}
