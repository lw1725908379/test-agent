#!/usr/bin/env node
/**
 * 独立的「建角色 API」CLI：复用 ensureCharacterViaApi（POST profile.alias），
 * 并支持 --probe 只读比对当前 NICKNAME 表单锚点与接口参数合同（UI 改版验证）。
 *
 *   node scripts/create-character.mjs --probe [--json] [--package <id>]
 *   node scripts/create-character.mjs --confirm-run --nickname <3-24 ASCII> [--json] [--package <id>]
 *   node scripts/create-character.mjs --confirm-run --backend-only --nickname <...>（仅服务端别名写，明确不算实机通过）
 *
 * --confirm-run 默认走完整闭环：profile.alias 写 + launchIntroFromShell 交接，
 *   并以设备侧 oracle（Unity 前台 / journal phase=scene / render-ready）判通过；
 *   仅服务端档案变化而设备没推进时返回 stage=server-only 且 exit 1。
 * --probe 不写账号状态。凭据/openid/token 不打印、不入库；包名默认
 *   com.lqoasispteltd.redname，可用 --package 或 RN_ANDROID_RESET_PACKAGE 覆盖
 *   （.config/android.json 仍指向旧 QA dev 包）。
 */
import {execFileSync} from 'node:child_process';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {readForegroundActivity} from '../framework/session-bootstrap.mjs';
import {connectShell} from '../device/app.mjs';
import {readAccountConfig, verifyBackend, readIdentity, readProfile, ensureCharacterViaApi} from '../flows/account.mjs';
import {launchIntroFromShell} from '../flows/intro-entry.mjs';
import {CREATION_API_CONTRACT, probeCreationUi, creationUiMatchesContract, evaluateCreationProgress, deviceEvidenceFromLogs} from '../flows/creation-contract.mjs';

const args = process.argv.slice(2);
const get = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : (args.find(a => a.startsWith(name + '='))?.slice(name.length + 1));
};
const probeOnly = args.includes('--probe');
const confirm = args.includes('--confirm-run');
const backendOnly = args.includes('--backend-only');
const jsonOut = args.includes('--json');
if (!probeOnly && !confirm) {
  console.error('需要 --probe（只读）或 --confirm-run（真实建角写）');
  process.exit(2);
}
const cfg = loadEffectiveConfig().config;
const packageName = get('--package') || process.env.RN_ANDROID_RESET_PACKAGE || 'com.lqoasispteltd.redname';
const nickname = get('--nickname') || process.env.RN_ANDROID_NICKNAME || 'AndroidQA021';

const adbCall = (argv) => execFileSync(cfg.adbPath, ['-s', cfg.serial, ...argv], {encoding: 'utf8', timeout: 15000, windowsHide: true});
const recentLogs = () => {
  try { return adbCall(['logcat', '-d', '-t', '3500']).split(/\r?\n/).filter(Boolean); } catch { return []; }
};
/** 交接后轮询前台 + 新增 logcat 证据；Unity 先于 journal/render-ready 出现，必须等齐再判定。 */
async function verifyDeviceAdvance(beforeLogs) {
  const before = new Set(beforeLogs);
  let foreground = 'unknown';
  let renderReady = false;
  let journalPhase = null;
  let freshLines = 0;
  for (let i = 0; i < 60; i++) {
    foreground = readForegroundActivity({adb: cfg.adbPath, serial: cfg.serial, packageName});
    const fresh = recentLogs().filter(line => !before.has(line));
    ({renderReady, journalPhase} = deviceEvidenceFromLogs(fresh));
    freshLines = fresh.length;
    if (foreground === 'unity' && renderReady && journalPhase === 'scene') break;
    await new Promise(r => setTimeout(r, 500));
  }
  return {foreground, journalPhase, renderReady, freshLines};
}

let result;
let app = null;
try {
  const account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  const foreground = readForegroundActivity({adb: cfg.adbPath, serial: cfg.serial, packageName});
  if (foreground !== 'shell') throw new Error('env-block: shell-not-foreground');
  app = await connectShell({adb: cfg.adbPath, serial: cfg.serial, packageName});
  await verifyBackend(app);
  const identity = await readIdentity(app, account.openid);
  if (identity.status !== 'verified') throw new Error('env-block: shell-identity-unverified');
  const profileBefore = await readProfile(app);
  const ui = await probeCreationUi(app);
  const uiMatches = creationUiMatchesContract(ui);
  if (probeOnly) {
    result = {ok: true, stage: 'probe', identity: identity.status, profile: profileBefore, ui: {...ui, matchesContract: uiMatches}, contract: CREATION_API_CONTRACT};
  } else {
    const beforeLogs = recentLogs();
    const character = await ensureCharacterViaApi(app, account, {nickname});
    const profileAfter = await readProfile(app);
    const common = {status: character.status, aliasAttempts: character.aliasAttempts,
      profileBefore, profileAfter, ui: {...ui, matchesContract: uiMatches}, contract: CREATION_API_CONTRACT};
    if (backendOnly) {
      result = {ok: true, stage: 'backend-only', ...common, note: '仅服务端别名写；实机推进需去掉 --backend-only'};
    } else {
      const launch = await launchIntroFromShell({app, account});
      const device = await verifyDeviceAdvance(beforeLogs);
      const gate = evaluateCreationProgress({profile: profileAfter, foreground: device.foreground,
        journalPhase: device.journalPhase, renderReady: device.renderReady});
      result = {ok: gate.ok, stage: gate.stage, reasons: gate.reasons, launch: {route: launch.route, receipt: launch.receipt},
        device, ...common};
      if (!gate.ok) result.reason = 'server-only: 设备未推进（需产品表单/intro handoff 与设备侧 oracle）';
    }
  }
} catch (error) {
  result = {ok: false, stage: probeOnly ? 'probe' : 'create', reason: String(error?.message || error).slice(0, 160)};
} finally {
  if (app) try { await app.close(); } catch { /* ignore */ }
}
if (jsonOut) console.log(JSON.stringify(result, null, 2));
else if (result.ok && probeOnly) console.log(`create-character probe: ok（UI 合同匹配=${result.ui.matchesContract}，接口=${result.contract.path}）`);
else if (result.ok) console.log(`create-character: ${result.stage}，aliasAttempts=${result.aliasAttempts || 0}，hasName=${result.profileAfter?.hasName}`);
else console.error(`create-character: failed ${result.stage} ${result.reason ?? ''}${result.reasons?.length ? ' [' + result.reasons.join(',') + ']' : ''}`);
process.exitCode = result.ok ? 0 : 1;
