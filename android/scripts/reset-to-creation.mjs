#!/usr/bin/env node
/**
 * 彻底重置回创角与新手监狱（闭环）CLI：Admin gm.guide.reset(RESET_PRISON) +
 * 产品服务通知「返回大厅」真实触控 + 壳内 NICKNAME 建角表单核验。
 *
 * 用法（会改账号/设备状态，必须显式确认）：
 *   node scripts/reset-to-creation.mjs --confirm-run [--json] [--package <id>]
 *        [--realm-id intro] [--cycle-epoch 1] [--no-clear-research-tree]
 * 环境变量：RN_ANDROID_RESET_PACKAGE（默认 com.lqoasispteltd.redname）、
 *   RN_ANDROID_RETURN_TAP_X/Y（覆盖「返回大厅」触控坐标）。
 */
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {readForegroundActivity} from '../framework/session-bootstrap.mjs';
import {connectShell} from '../device/app.mjs';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {readAccountConfig, verifyBackend, readIdentity, readProfile} from '../flows/account.mjs';
import {resetToCharacterCreation} from '../flows/reset-to-creation.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..', '..');
const args = process.argv.slice(2);
const get = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : (args.find(a => a.startsWith(name + '='))?.slice(name.length + 1));
};
const confirm = args.includes('--confirm-run');
const jsonOut = args.includes('--json');
if (!confirm) {
  console.error('需要显式 --confirm-run（会执行 Admin RESET_PRISON 写与真实触控「返回大厅」）');
  process.exit(2);
}
const cfg = loadEffectiveConfig().config;
const packageName = get('--package') || process.env.RN_ANDROID_RESET_PACKAGE || 'com.lqoasispteltd.redname';
const realmId = get('--realm-id') || 'intro';
const cycleEpoch = Number(get('--cycle-epoch') || 1);
const clearResearchTree = !args.includes('--no-clear-research-tree');
const adb = cfg.adbPath;
const serial = cfg.serial;
const displayW = Number(cfg.display?.widthPx) || 2376;
const displayH = Number(cfg.display?.heightPx) || 1080;
const runAdb = (argv, opts = {}) => execFileSync(adb, ['-s', serial, ...argv], {encoding: 'utf8', timeout: 15000, windowsHide: true, ...opts});

/** 用 UI 层级定位「返回大厅」，不可用时回退到截图校准坐标（2376×1080 中心偏下）。 */
async function tapReturnToLobby() {
  let center = null;
  try {
    runAdb(['shell', 'uiautomator', 'dump', '/sdcard/rn-reset-ui.xml'], {stdio: 'ignore'});
    const xml = runAdb(['exec-out', 'cat', '/sdcard/rn-reset-ui.xml']);
    const m = /text="[^"]*返回大厅[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(xml);
    if (m) center = {x: (Number(m[1]) + Number(m[3])) / 2, y: (Number(m[2]) + Number(m[4])) / 2};
  } catch { /* fallback below */ }
  const envX = Number(process.env.RN_ANDROID_RETURN_TAP_X);
  const envY = Number(process.env.RN_ANDROID_RETURN_TAP_Y);
  const x = Math.round(center?.x ?? (Number.isFinite(envX) && envX > 0 ? envX : displayW / 2));
  const y = Math.round(center?.y ?? (Number.isFinite(envY) && envY > 0 ? envY : displayH * 0.687));
  runAdb(['shell', 'input', 'tap', String(x), String(y)], {stdio: 'ignore'});
  try { runAdb(['shell', 'rm', '-f', '/sdcard/rn-reset-ui.xml'], {stdio: 'ignore'}); } catch { /* ignore */ }
  return {tapped: true, method: center ? 'uiautomator' : 'calibrated'};
}

/** 已在建角页时直接返回，避免重复 Admin 写（幂等闭环）。 */
async function alreadyAtCreation(account) {
  if (readForegroundActivity({adb, serial, packageName}) !== 'shell') return null;
  let app = null;
  try {
    app = await connectShell({adb, serial, packageName});
    await verifyBackend(app);
    if ((await readIdentity(app, account.openid)).status !== 'verified') return null;
    const profile = await readProfile(app);
    const form = await app.page.evaluate(() => ({
      hasNicknameInput: Boolean(document.querySelector('input[placeholder="Nickname"]')),
      modalVisible: Boolean(document.querySelector('[data-rn-component="service-notice-modal"], .rn-msnm')),
    }));
    if (profile?.hasName !== false || profile?.aliasLocked !== false || profile?.realm !== '' ||
        Number(profile?.epoch) !== 0 || profile?.prisonCleared !== false || !form.hasNicknameInput || form.modalVisible) return null;
    return {ok: true, stage: 'already', reason: null, evidence: {alreadyAtCreation: true, profile, creationForm: form}};
  } catch { return null; }
  finally { if (app) try { await app.close(); } catch { /* ignore */ } }
}

let result;
try {
  const account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  const precheck = await alreadyAtCreation(account);
  if (precheck) {
    result = precheck;
  } else {
  const creds = await androidAdminCredentialsFromSecrets(root);
  if (!creds) throw new Error('env-block: android-admin-credentials-unavailable');
  const admin = createAndroidAdminClient({base: creds.base, username: creds.username, password: creds.password});
  const login = await admin.login();
  if (!login.ok) throw new Error('env-block: admin-login-unverified');
  result = await resetToCharacterCreation({
    admin, account, realmId, cycleEpoch, clearResearchTree,
    deps: {
      readForeground: () => readForegroundActivity({adb, serial, packageName}),
      tapReturnToLobby,
      connectShell: () => connectShell({adb, serial, packageName}),
      verifyBackend, readIdentity, readProfile,
      readPage: async (app) => app.page.evaluate(() => ({
        hasNicknameInput: Boolean(document.querySelector('input[aria-label="NICKNAME"][placeholder="Nickname"], input[placeholder="Nickname"]')),
        createCharacterVisible: Boolean(document.querySelector('[data-rn-component="character-creator-view"], form#rn-ccv-role-form')),
        modalVisible: Boolean(document.querySelector('[data-rn-component="service-notice-modal"], .rn-msnm')),
      })),
      reloadShell: async (app) => {
        await app.page.reload({waitUntil: 'domcontentloaded', timeout: 20000});
        if (typeof app.rebindDocument === 'function') await app.rebindDocument();
        await app.page.waitForTimeout(1500).catch(() => {});
      },
    },
  });
  }
} catch (error) {
  result = {ok: false, stage: 'cli', reason: String(error?.message || error).slice(0, 160), evidence: null};
}
if (jsonOut) console.log(JSON.stringify(result, null, 2));
else if (result.ok) console.log('reset-to-creation: ok（RESET_PRISON → 返回大厅 → NICKNAME 建角表单已核验）');
else console.error(`reset-to-creation: failed ${result.stage} ${result.reason ?? ''}`);
process.exitCode = result.ok ? 0 : 1;
