/*
 * ROW-024 Android 原子 spec：RESET_LENNY → 直达火烈鸟礁起点 → 真实步行到莱尼停点
 * → 面对面 → 莱尼对话 → 黑市领取免费起步手枪 → 到停车终端租车/召唤 → 校验运行时车辆。
 *
 * 流程对齐 PC test/specs/ROW-019-032.spec.mjs：add 6-7 领枪 → add 8-9 终端/租车；
 * 交互站位对齐 PC test/flows/tp.mjs:64 findStandFor(requireMenu:true)，Android 等价
 * 用 /__qa/entities canInteractNow + /__qa/ui hudMenu 语义选项判据，不以实体坐标当到位。
 * （以下为 ROW-021 原注释，S0–S6 为其已通过前置链）
 * → 面对面 → 真实触控完成莱尼对话 → QA 状态优先打开黑市并领取免费起步手枪
 * → 校验 guide.done 含 unlock_pistol、黑市关闭与零副作用。
 *
 * 业务对齐 PC test/specs/ROW-019-032.spec.mjs S4（add 6-7），移动端口径：
 * - S0–S4 复用 ROW-019/ROW-020 已验证的直达/走位/面向/对话前置与状态机。
 * - S5/S6：产品 QA 只读投影为主通道（hudMenu 语义 option id + interactRects、
 *   topPanel/market.cards 的 data-offer/data-offer-state 与设备像素 rect、
 *   panelCloseRect、guide.done）；CDP DOM 只在 QA 无法给出语义 rect 时兜底并记
 *   domFallbacks。显示文案/价格只作 textInfo，不做文本硬校验。
 * - 产品 guide.ts:175-178,218 与 shops.ts:266-267：guide.done 新增 unlock_pistol
 *   是 PC pistol===1 的 QA 等价判据；已持枪分支 claimTaps=0 保证幂等。
 * - finally：清理 lease/QA+CDP forward/shell/touch；按 assert.json 合同派生 result.frontendDisplay。
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {appendFile, mkdir, stat, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {acquireLease} from '../framework/lease.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';
import {waitForState} from '../framework/state-wait.mjs';
import {ensureFrameworkShellSession} from '../framework/session-bootstrap.mjs';
import {connectShell, SHELL_ACTIVITY, UNITY_ACTIVITY} from '../device/app.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {openWalkTouch} from '../device/walk-touch.mjs';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {readQaNavigationPlan, readQaNavigationPlanByPoint, projectQaStand} from '../device/qa-navigation.mjs';
import {
  createQaDiagChannel, projectQaEntities, projectQaStatus, projectQaUi, readQaSnapshot,
} from '../device/qa-diag.mjs';
import {openOwnedForward, QA_REMOTE_FORWARD, sceneDevtoolsSocket, createSceneCdpSession} from '../device/scene-leave-cdp.mjs';
import {createBrokerUiSession, projectBrokerDomObservation,
  createMarketUiSession, projectMarketDomObservation} from '../device/broker-ui.mjs';
import {evaluateForwardTable, evaluateSingleAuthorizedDevice} from '../device/scene-leave-ui.mjs';
import {readAccountConfig, readIdentity, verifyBackend} from '../flows/account.mjs';
import {enterMotelDirectly, normalizeRealmFromShell} from '../flows/direct-motel.mjs';
import {resetLennyViaAdmin, verifyLennyResetReadback} from '../flows/reset-lenny.mjs';
import {evaluateMotelStart} from '../flows/lenny-start.mjs';
import {runQaWalkToTarget} from '../flows/qa-walk-run.mjs';
import {alignLennyFacing, evaluateLennyFacing} from '../flows/face-lenny.mjs';
import {advanceLennyDialogue, evaluateLennyMenu} from '../flows/lenny-dialogue.mjs';
import {runBlackMarketClaim, PISTOL_STEP} from '../flows/black-market.mjs';
import {runParkingTerminalStage} from '../flows/parking-terminal.mjs';
import {runVehicleBoardingStage} from '../flows/vehicle-boarding.mjs';
import {createWalkOrientAdapter} from '../flows/face-walk-orient.mjs';
import {buildVehicleDetour} from '../flows/vehicle-avoid.mjs';
import {CROSS_DEFAULTS, crossHoldCommand, evaluateCrossOutcome} from '../flows/drive-cross.mjs';
import {ON_FOOT_ACTIONS, evaluateOnFootPrecondition} from '../flows/on-foot-precondition.mjs';
import {createWalkRouteGate} from '../flows/walk-avoid.mjs';
import {parsePngHeader, summarizeWalkEvents} from '../flows/row-012-014-preflight.mjs';
import {DRIVE_SURFACE_EXPRESSION, projectDriveSurface, selectDriveControls} from '../device/drive-surface.mjs';
import {runDriveClosedLoop} from '../flows/drive-closed-loop.mjs';
import {createDriveKeyAdapter} from '../flows/drive-keys.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(androidRoot);
const DEFAULT_PACKAGE = 'com.lqoasispteltd.redname.hybrid.dev';
const TARGET_REALM = process.env.RN_ANDROID_REALM || '5';
const LEASE_FILE = path.join(root, '.secrets', 'android-exclusive.lease');
const CONTRACT = JSON.parse(readFileSync(
  path.join(androidRoot, 'specs', 'ROW-024.assert.json'), 'utf8')).frontendDisplay;
const SHOT_NAMES = ['01-start.png', '02b-face-aligned.png', '03-dialogue.png', '04-lenny-menu.png',
  '05-market-claim.png', '06-terminal.png', '07-car.png', '08-in-car.png',
  '09-bridge.png', '10-drive-exit.png', '11-cross.png'];
const LENNY_OPTION_IDS = new Set(['speak', 'talk', 'interact', 'use']);
const FLAT_PLANE_Y = 2.08;
/** PC realm-map pin fallback (read-only DOM); the primary verdict is QA guide state. */
const CROSS_PIN_EXPRESSION = `(() => ({ok:true, pinCount:document.querySelectorAll('button.realm-pin').length, origin:location.origin}))()`;
/** Product-bug terminal: `summon` produces no vehicle here (user verdict: bypass, use the other one). */
const PRODUCT_BUG_TERMINAL_ID = 'motel_parking';
const REASON_RE = /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/;
const DISPLAY_ENV_KEYS = {
  w: 'RN_ANDROID_DISPLAY_W', h: 'RN_ANDROID_DISPLAY_H',
  x: 'RN_ANDROID_STICK_X', y: 'RN_ANDROID_STICK_Y', radius: 'RN_ANDROID_STICK_RADIUS',
};
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', reset: 'verified', entry: 'verified', handoff: 'verified',
  start: 'verified', guide: 'verified', walk: 'verified', face: 'verified', lenny: 'verified',
  dialogue: 'verified', task: 'verified', sideEffects: 'verified',
  market: 'verified', claim: 'verified', marketOutcome: 'verified',
  terminal: 'verified', vehicle: 'verified', terminalOutcome: 'verified',
  boarding: 'verified', inVehicle: 'verified', boardingOutcome: 'verified',
  drive: 'verified', driveOutcome: 'verified', cross: 'verified', inventoryClean: 'verified',
  screenshots: 'verified', cleanup: 'verified',
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Classify a stage error into the framework reason vocabulary; never leak raw device text. */
function classifyStageError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (REASON_RE.test(message)) return {status: message.split(': ')[0], reason: message};
  if (/^(?:walk-|motion-|qa-)[a-z0-9-]+$/.test(message)) return {status: 'biz-fail', reason: `biz-fail: ${message}`};
  return {status: 'failed', reason: 'stage-failed'};
}

/** Derive PC-same-shape frontendDisplay from the ROW-024 contract + real gates and screenshots. */
function buildRow024FrontendDisplay(contract, result) {
  const gates = result.gates || {};
  const entries = Array.isArray(result.screenshots?.entries) ? result.screenshots.entries : [];
  const contractSteps = Array.isArray(contract?.steps) ? contract.steps : [];
  const reason = String(result.reason || '').slice(0, 160);
  const suffix = reason ? `（${reason}）` : '';
  const hasFile = name => {
    const stem = String(name || '').replace(/\.(?:png|jpe?g|webp)$/i, '');
    return entries.some(entry => String(entry?.name || '').replace(/\.(?:png|jpe?g|webp)$/i, '') === stem
      && Boolean(entry?.file) && Number(entry?.bytes) > 0);
  };
  const step = (index, status, message) => ({
    index: index + 1, name: String(contractSteps[index]?.name || `步骤 ${index + 1}`),
    status, durationMs: null, message,
    evidenceRefs: Array.isArray(contractSteps[index]?.evidenceRefs) ? contractSteps[index].evidenceRefs : [],
  });
  const failureStatus = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const resetOk = gates.reset === 'verified' && gates.entry === 'verified' && gates.start === 'verified';
  const startOk = gates.start === 'verified' && gates.guide === 'verified';
  const walkOk = gates.walk === 'verified' && gates.face === 'verified' && gates.lenny === 'verified';
  const dialogueOk = gates.dialogue === 'verified';
  const outcomeOk = gates.task === 'verified' && gates.sideEffects === 'verified';
  const marketOk = gates.market === 'verified' && gates.claim === 'verified';
  const marketOutcomeOk = marketOk && gates.marketOutcome === 'verified';
  const steps = [
    step(0, resetOk ? 'passed' : failureStatus,
      resetOk ? '重置莱尼进度并直达火烈鸟礁，场景与起点已核验'
        : `剧情前置未完成${suffix}`),
    step(1, walkOk ? 'passed' : (startOk ? failureStatus : 'not-run'),
      walkOk ? '真实步行到莱尼停点并面向莱尼，交互可达已核验'
        : (startOk ? `步行或面向未完成${suffix}` : '起点未就绪，未执行步行')),
    step(2, dialogueOk ? 'passed' : (walkOk ? failureStatus : 'not-run'),
      dialogueOk ? '真实触控打开莱尼对话并逐段推进台词'
        : (walkOk ? `对话未打开或推进失败${suffix}` : '尚未到达莱尼停点，未执行对话')),
    step(3, outcomeOk ? 'passed' : (dialogueOk ? failureStatus : 'not-run'),
      outcomeOk ? '对话关闭、莱尼任务推进且无面板/载具副作用'
        : (dialogueOk ? `任务推进或零副作用校验未通过${suffix}` : '对话未推进，未核验终态')),
    step(4, marketOk ? 'passed' : (outcomeOk ? failureStatus : 'not-run'),
      marketOk ? '通过产品状态打开黑市并领取免费起步手枪'
        : (outcomeOk ? `黑市打开或领枪未完成${suffix}` : '莱尼对话终态未就绪，未执行黑市')),
    step(5, marketOutcomeOk ? 'passed' : (marketOk ? failureStatus : 'not-run'),
      marketOutcomeOk ? '领枪任务推进、黑市关闭且无副作用'
        : (marketOk ? `领枪终态校验未通过${suffix}` : '黑市未执行，未核验领枪终态')),
    step(6, (gates.terminal === 'verified' && gates.vehicle === 'verified') ? 'passed' : (marketOutcomeOk ? failureStatus : 'not-run'),
      (gates.terminal === 'verified' && gates.vehicle === 'verified')
        ? '到停车终端并用产品语义菜单租车/召唤，出现玩家自有车辆'
        : (marketOutcomeOk ? `停车终端或车辆未完成${suffix}` : '领枪终态未就绪，未执行停车终端')),
    step(7, gates.terminalOutcome === 'verified' ? 'passed' : (gates.vehicle === 'verified' ? failureStatus : 'not-run'),
      gates.terminalOutcome === 'verified' ? '运行时车辆与零副作用校验通过'
        : (gates.vehicle === 'verified' ? `车辆终态校验未通过${suffix}` : '车辆未出现，未核验终态')),
    step(8, gates.inVehicle === 'verified' ? 'passed' : (gates.terminalOutcome === 'verified' ? failureStatus : 'not-run'),
      gates.inVehicle === 'verified' ? '按产品门点走位并交互上车'
        : (gates.terminalOutcome === 'verified' ? `车门或上车未完成${suffix}` : '车辆未出现，未执行上车')),
    step(9, gates.boardingOutcome === 'verified' ? 'passed' : (gates.inVehicle === 'verified' ? failureStatus : 'not-run'),
      gates.boardingOutcome === 'verified' ? '上车状态与零副作用校验通过'
        : (gates.inVehicle === 'verified' ? `上车终态校验未通过${suffix}` : '未完成上车，未核验终态')),
    step(10, gates.drive === 'verified' ? 'passed' : (gates.boardingOutcome === 'verified' ? failureStatus : 'not-run'),
      gates.drive === 'verified' ? '按产品持续键态闭环驾驶至桥中段，横track 达标'
        : (gates.boardingOutcome === 'verified' ? `桥中段驾驶未完成${suffix}` : '未完成上车，未执行驾驶')),
    step(11, gates.driveOutcome === 'verified' ? 'passed' : (gates.drive === 'verified' ? failureStatus : 'not-run'),
      gates.driveOutcome === 'verified' ? '闭环驾驶至桥出口，状态与零副作用校验通过'
        : (gates.drive === 'verified' ? `桥出口驾驶或终态校验未通过${suffix}` : '桥中段未完成，未执行桥出口')),
    step(12, gates.cross === 'verified' ? 'passed' : (gates.driveOutcome === 'verified' ? failureStatus : 'not-run'),
      gates.cross === 'verified' ? '按产品持续键态冲过桥线，guide/州地图状态确认离岛'
        : (gates.driveOutcome === 'verified' ? `冲线未获产品状态确认${suffix}` : '桥出口未完成，未执行冲线')),
  ];
  const shots = (Array.isArray(contract?.shots) ? contract.shots : [])
    .filter(shot => {
      const requires = shot?.requires || {};
      const satisfied = Object.entries(requires).every(([key, allowed]) =>
        Array.isArray(allowed) ? allowed.includes(gates[key]) : gates[key] === allowed);
      return shot?.name && shot?.label && satisfied && hasFile(shot.name);
    })
    .map(shot => ({name: String(shot.name), label: String(shot.label), requires: shot.requires || {}}));
  return {schemaVersion: 1, steps, shots};
}

test('ROW-024 Android 黑市领枪、终端召唤、上车、闭环驾驶并冲线离岛', async ({}, info) => {
  test.setTimeout(700_000);
  const runId = process.env.RN_ANDROID_RUN_ID || 'local';
  const adb = process.env.RN_ANDROID_ADB;
  const serial = process.env.RN_ANDROID_SERIAL;
  const packageName = process.env.RN_ANDROID_PACKAGE || DEFAULT_PACKAGE;
  const resultPath = info.outputPath('result.json');
  const artifactDir = path.dirname(resultPath);
  const runDir = path.resolve(artifactDir, '../..');
  const result = {
    schemaVersion: 2,
    runId,
    caseId: 'ROW-024',
    scope: 'reset-lenny-motel-start-walk-face-dialogue-market-parking-door-boarding-drive',
    status: 'env-block',
    reason: 'stage-not-completed',
    stageResult: {name: 'reset-lenny-lenny-dialogue-market-parking-boarding-drive-verified', status: 'not-run', observed: false, reason: null, gates: {}},
    touchRequests: 0,
    startedAt: new Date().toISOString(),
    account: {tag: null, configuredScope: 'android-exclusive', expectedIdentityMatch: 'pending'},
    admin: null,
    realm: {realmId: TARGET_REALM, epoch: null},
    foregroundBefore: null,
    shellRecovery: null,
    session: null,
    reset: null,
    entry: null,
    handoff: null,
    start: null,
    guide: null,
    walk: null,
    face: null,
    prompt: null,
    dialogue: null,
    sideEffects: null,
    market: null,
    marketOutcome: null,
    terminal: null,
    terminalOutcome: null,
    boarding: null,
    boardingOutcome: null,
    drivePlan: null,
    driveMid: null,
    driveExit: null,
    driveOutcome: null,
    crossOutcome: null,
    steps: [
      {id: 'S0', name: 'environment-account', status: 'pending'},
      {id: 'S1', name: 'motel-start-normalization', status: 'pending'},
      {id: 'S2', name: 'walk-to-lenny', status: 'pending'},
      {id: 'S2b', name: 'face-lenny', status: 'pending'},
      {id: 'S3', name: 'lenny-dialogue-advance', status: 'pending'},
      {id: 'S4', name: 'dialogue-outcome-and-side-effects', status: 'pending'},
      {id: 'S5', name: 'black-market-open-and-claim', status: 'pending'},
      {id: 'S6', name: 'market-outcome-and-side-effects', status: 'pending'},
      {id: 'S7', name: 'parking-terminal-rent-or-summon', status: 'pending'},
      {id: 'S8', name: 'runtime-vehicle-and-side-effects', status: 'pending'},
      {id: 'S9', name: 'vehicle-door-and-board', status: 'pending'},
      {id: 'S10', name: 'boarded-state-and-side-effects', status: 'pending'},
      {id: 'S11', name: 'drive-to-bridge-mid', status: 'pending'},
      {id: 'S12', name: 'drive-to-bridge-exit', status: 'pending'},
      {id: 'S13', name: 'bridge-crossing-verified', status: 'pending'},
    ],
    assertions: [
      {id: 'A1', expected: 'RESET_LENNY 后 motel 起点归一且 guide 无 lenny_talk', status: 'not-run'},
      {id: 'A2', expected: '真实触控步行并面向莱尼，交互可达', status: 'not-run'},
      {id: 'A3', expected: '真实触控打开莱尼对话并逐段推进', status: 'not-run'},
      {id: 'A4', expected: 'QA 状态优先打开黑市并领取免费起步手枪（或已持枪幂等）', status: 'not-run'},
      {id: 'A5', expected: 'guide.done 含 unlock_pistol、黑市关闭且无副作用', status: 'not-run'},
      {id: 'A6', expected: '到停车终端并用产品语义菜单租车/召唤，出现运行时玩家车辆', status: 'not-run'},
      {id: 'A7', expected: '运行时车辆、零副作用与清理证据齐备', status: 'not-run'},
      {id: 'A8', expected: '按产品门点走位并交互上车，inVehicle=true', status: 'not-run'},
      {id: 'A9', expected: '上车状态、零副作用与清理证据齐备', status: 'not-run'},
      {id: 'A10', expected: '按 PC 分层算法与产品键态桥闭环驾驶至桥中段', status: 'not-run'},
      {id: 'A11', expected: '闭环驾驶至桥出口，状态、横track 与零副作用达标', status: 'not-run'},
      {id: 'A12', expected: '持续键态冲过桥线，以 guide.done/州地图 pin 产品状态确认 enter_miami', status: 'not-run'},
    ],
    screenshots: {
      status: 'missing',
      policy: 'local-only unredacted game captures (>1KB PNG) for same-run frontend evidence; no external sharing',
      gate: {ok: false, status: 'missing', reasons: ['screenshots-not-attempted']},
      entries: [],
    },
    gates: {
      device: 'pending', package: 'pending', forward: 'pending', lease: 'pending', account: 'pending',
      admin: 'pending', environment: 'pending', session: 'pending', shell: 'pending', reset: 'pending',
      entry: 'pending', handoff: 'pending', start: 'pending', guide: 'pending', walk: 'pending',
      face: 'pending', lenny: 'pending', dialogue: 'pending', task: 'pending',
      sideEffects: 'pending', market: 'pending', claim: 'pending', marketOutcome: 'pending',
      terminal: 'pending', vehicle: 'pending', terminalOutcome: 'pending',
      boarding: 'pending', inVehicle: 'pending', boardingOutcome: 'pending',
      screenshots: 'pending', cleanup: 'pending',
    },
    cleanup: {status: 'pending'},
    finishedAt: null,
  };
  const persist = async () => {
    const json = JSON.stringify(result, null, 2) + '\n';
    await mkdir(artifactDir, {recursive: true});
    await writeFile(resultPath, json);
    await mkdir(runDir, {recursive: true});
    await writeFile(path.join(runDir, 'result.json'), json);
  };
  await mkdir(runDir, {recursive: true});

  let lease = null, leaseReleased = false, shellApp = null, shellClosed = true;
  let admin = null, account = null, device = null, qaForward = null, cdpForward = null, driveAdapter = null;
  let cdpClosed = true;
  let forwardsBefore = {ok: false, rows: []}, stageError = null;
  const cleanupFailures = [];
  const walkEvents = [];

  const adbText = (args, timeout = 10000) => execFileSync(adb, ['-s', serial, ...args], {
    encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const readForwards = () => {
    if (!adb) return evaluateForwardTable({ok: false, reason: 'adb-not-configured'});
    try {
      return evaluateForwardTable({ok: true, raw: execFileSync(adb, ['forward', '--list'], {
        encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
      })});
    } catch { return evaluateForwardTable({ok: false, reason: 'forward-list-failed'}); }
  };
  const readForeground = () => {
    if (!adb || !serial) return 'unknown';
    try {
      const dump = adbText(['shell', 'dumpsys', 'activity', 'activities'], 8000);
      const top = dump.split(/\r?\n/).find(line => line.includes('topResumedActivity=')) ?? '';
      if (top.includes(`${packageName}/${SHELL_ACTIVITY}`)) return 'shell';
      if (top.includes(`${packageName}/${UNITY_ACTIVITY}`)) return 'unity';
      return 'unknown';
    } catch { return 'unknown'; }
  };
  const takeScreenshot = async (name, stepName, binding) => {
    const entry = {
      name, step: stepName, runId, capturedAt: new Date().toISOString(),
      binding: {verified: binding?.verified === true, unityPid: binding?.unityPid ?? null,
        sceneTokenBound: binding?.sceneTokenBound === true},
      bytes: 0, dimensions: null, file: null, status: 'missing', reason: 'not-attempted',
    };
    try {
      const buffer = execFileSync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
        encoding: 'buffer', timeout: 12000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
      });
      const png = parsePngHeader(buffer);
      if (!png || buffer.length < 1024) {
        entry.reason = 'invalid-png-or-too-small';
      } else {
        await writeFile(path.join(runDir, name), buffer);
        entry.bytes = buffer.length;
        entry.dimensions = png;
        entry.file = name;
        entry.status = 'captured';
        entry.reason = null;
      }
    } catch (error) {
      entry.reason = sanitizeError(error).message.slice(0, 80);
    }
    const index = result.screenshots.entries.findIndex(item => item.name === name);
    if (index >= 0) result.screenshots.entries[index] = entry;
    else result.screenshots.entries.push(entry);
    await persist();
    if (entry.status !== 'captured') throw new Error('env-block: screenshot-capture-failed');
    return entry;
  };
  const openQaForward = async () => {
    qaForward = await openOwnedForward({
      adb, serial, remote: QA_REMOTE_FORWARD, name: 'row020-qa',
    });
    return createQaDiagChannel({base: qaForward.base, timeoutMs: 7000});
  };
  /** Open one run-owned PID-scoped scene WebView CDP forward for read-only DOM rects. */
  const openSceneCdp = async () => {
    cdpForward = await openOwnedForward({
      adb, serial, remote: `localabstract:${sceneDevtoolsSocket(device.pid)}`, name: 'row020-cdp',
    });
    cdpClosed = false;
    return createBrokerUiSession({base: cdpForward.base, packageName, timeoutMs: 5000});
  };
  const waitMotelQaReady = async qaChannel => {
    const deadline = Date.now() + 90_000;
    let attempts = 0, last = null;
    while (Date.now() < deadline) {
      attempts++;
      try {
        const qa = await readQaSnapshot({adb, serial, qaChannel});
        last = qa.status;
        if (qa.status?.ok === true && qa.status.scene?.locId === 'motel' && qa.status.connection?.routeReady === true) {
          return {qa: qa.status, attempts, elapsedMs: 90_000 - (deadline - Date.now())};
        }
      } catch { /* transient QA read failure: retry until deadline */ }
      await sleep(500);
    }
    const loc = last?.scene?.locId ? `-${String(last.scene.locId).replace(/[^a-z0-9]/gi, '-').toLowerCase()}` : '';
    throw new Error(`data-precondition: motel-qa-not-ready${loc}`);
  };
  const recordWalk = async event => {
    const safe = JSON.parse(JSON.stringify(event));
    safe.at = new Date().toISOString();
    walkEvents.push(safe);
    try { await appendFile(path.join(runDir, 'walk-events.jsonl'), JSON.stringify(safe) + '\n'); } catch {}
  };

  try {
    // S0：设备/forward 基线/租约/包/账号/Admin/框架会话 + 恢复 shell 前台。
    if (!adb || !serial) throw new Error('env-block: device-not-configured');
    const deviceRows = adbText(['devices']);
    const deviceGate = evaluateSingleAuthorizedDevice(deviceRows, serial);
    if (!deviceGate.ok) throw new Error(`env-block: ${deviceGate.reason}`);
    result.gates.device = 'verified';
    forwardsBefore = readForwards();
    if (!forwardsBefore.ok) throw new Error(`env-block: ${forwardsBefore.reason}`);
    if (forwardsBefore.rows.length !== 0) throw new Error('env-block: forward-present');
    result.gates.forward = 'baseline-zero';

    try { lease = await acquireLease(LEASE_FILE, {runId}); }
    catch (error) {
      const occupied = /lease-occupied/.test(String(error?.message ?? '')) || error?.code === 'EEXIST';
      throw new Error(`env-block: ${occupied ? 'lease-occupied' : 'lease-acquire-failed'}`);
    }
    result.gates.lease = 'acquired';

    const packageDump = adbText(['shell', 'dumpsys', 'package', packageName], 10000);
    if (!packageDump.includes('versionName=')) throw new Error('env-block: package-not-installed');
    if (!packageDump.includes('QaDiagMainProvider') || !packageDump.includes('QaDiagUnityProvider'))
      throw new Error('env-block: qa-provider-missing');
    result.gates.package = 'verified';

    account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
    result.account = {
      tag: 'sha256:' + createHash('sha256').update(account.openid).digest('hex').slice(0, 12),
      configuredScope: 'android-exclusive', expectedIdentityMatch: 'pending',
    };
    const creds = await androidAdminCredentialsFromSecrets(root);
    if (!creds) throw new Error('env-block: admin-credentials-unavailable');
    admin = createAndroidAdminClient({base: creds.base, username: creds.username, password: creds.password});
    const adminLogin = await admin.login();
    if (!adminLogin.ok) throw new Error('env-block: admin-login-unverified');
    const adminMe = await admin.me();
    if (!adminMe.ok) throw new Error('env-block: admin-permission-unverified');
    result.admin = {login: 'verified', me: 'verified', permissionsCount: adminMe.permissions.length};
    result.gates.admin = 'verified';
    result.gates.account = 'verified';

    const foregroundBefore = readForeground();
    result.foregroundBefore = foregroundBefore;
    if (foregroundBefore !== 'shell') {
      try {
        adbText(['shell', 'am', 'force-stop', packageName], 12000);
        adbText(['shell', 'am', 'start', '--activity-clear-task', `${packageName}/${SHELL_ACTIVITY}`], 12000);
      } catch { throw new Error('env-block: shell-recovery-adb-failed'); }
      let foregroundAfter = readForeground(), attempts = 1;
      const deadline = Date.now() + 30_000;
      while (foregroundAfter !== 'shell' && Date.now() < deadline) {
        await sleep(500); attempts++;
        foregroundAfter = readForeground();
      }
      result.shellRecovery = {needed: true, method: 'force-stop+am-start--activity-clear-task',
        foregroundBefore, foregroundAfter, attempts};
      if (foregroundAfter !== 'shell') throw new Error('env-block: shell-foreground-recovery-failed');
    } else {
      result.shellRecovery = {needed: false, method: 'already-shell', foregroundBefore, foregroundAfter: 'shell', attempts: 0};
    }
    result.gates.shell = 'verified';

    // After force-stop + clear-task the shell Activity is foreground before its
    // Chromium page is discoverable over CDP. Retry a bounded number of times
    // instead of failing on the first empty /json/list.
    let shellConnectError = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try {
        shellApp = await connectShell({adb, serial, packageName});
        shellConnectError = null;
        break;
      } catch (error) {
        shellConnectError = error;
        if (!/shell page absent|cdp discovery|shell is not foreground/.test(String(error?.message ?? ''))) break;
        if (attempt === 12) break;
        await sleep(750);
      }
    }
    if (!shellApp) throw shellConnectError ?? new Error('env-block: shell-connect-failed');
    shellClosed = false;
    await verifyBackend(shellApp);
    result.gates.environment = 'verified';
    const auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
    if (!auth.ok || !['reused', 'signed-in-api'].includes(auth.status))
      throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    const identity = await readIdentity(shellApp, account.openid);
    if (identity.status !== 'verified') throw new Error(`env-block: session-${identity.status}`);
    result.session = {source: 'framework-precondition', status: auth.status,
      loginRequests: auth.loginRequests ?? 0, identityStatus: identity.status, loginExecutedBySpec: false};
    result.account.expectedIdentityMatch = 'verified';
    result.gates.session = 'verified';
    result.steps[0] = {id: 'S0', name: 'environment-account', status: 'executed',
      authorizedDevices: 1, forwardsBefore: 0, lease: 'acquired', admin: 'verified',
      shellRecovery: result.shellRecovery, session: result.session.status};
    await persist();

    // S1：权威 epoch → RESET_LENNY → 直达 motel → Unity handoff + QA ready + 起点回读。
    const preReset = await normalizeRealmFromShell(shellApp, account, {targetRealm: TARGET_REALM});
    const preEpoch = Number(preReset?.epoch) || 0;
    if (!preReset?.ok || !preEpoch) throw new Error('env-block: authoritative-epoch-unavailable-before-reset');
    result.realm = {realmId: TARGET_REALM, epoch: preEpoch, how: preReset.how};
    const resetResult = await resetLennyViaAdmin({
      admin, account, realmId: TARGET_REALM, cycleEpoch: preEpoch,
    });
    result.reset = resetResult;
    if (!resetResult.ok) throw new Error(resetResult.reason);
    result.gates.reset = 'verified';

    const entry = await enterMotelDirectly({app: shellApp, account, targetRealm: TARGET_REALM});
    result.entry = entry;
    if (!entry.ok) throw new Error(entry.reason);
    result.realm.epoch = entry.epoch;
    result.gates.entry = 'verified';
    await shellApp.close(); shellApp = null; shellClosed = true;

    const handoff = await waitForState({
      label: 'unity-handoff', heartbeatMs: 500, stallMs: 90_000,
      read: () => ({foreground: readForeground()}),
      evaluate: ({sample}) => {
        const foreground = sample?.foreground ?? 'unknown';
        return {ready: foreground === 'unity', progressKey: foreground, detail: {foreground}};
      },
    });
    result.handoff = {ok: handoff.ok, ready: handoff.ready, stalled: handoff.stalled,
      heartbeats: handoff.heartbeats, elapsedMs: Math.round(handoff.elapsedMs)};
    if (!handoff.ready) throw new Error('env-block: unity-handoff-not-observed');
    result.gates.handoff = 'verified';
    device = await bindWalkDevice({adb, serial, packageName});

    const qaChannel = await openQaForward();
    const ready = await waitMotelQaReady(qaChannel);
    // PC `test/flows/env-init.mjs ensureOnFoot` 等价：RESET_LENNY 只清 guide，
    // 联机 resume 会把玩家放回驾驶位（实测两次在 S1 报 player-in-vehicle）。
    // 用产品 HUD「长按下车」真实触控归一，不用 GM、不改 evaluateMotelStart 判据。
    let onFootRecovery = null;
    if (evaluateOnFootPrecondition(ready.qa).action !== ON_FOOT_ACTIONS.NOOP) {
      const leaveForward = await openOwnedForward({adb, serial,
        remote: `localabstract:${sceneDevtoolsSocket(device.pid)}`, name: 'row024-onfoot-leave'});
      try {
        const leaveExpr = `(() => {
          const el=document.querySelector('[data-tctl="leave"]');
          if(!el)return {ok:true,found:false,origin:location.origin};
          const r=el.getBoundingClientRect();
          return {ok:true,found:true,origin:location.origin,
            cxDev:Math.round((r.left+r.width/2)*devicePixelRatio),
            cyDev:Math.round((r.top+r.height/2)*devicePixelRatio)};
        })()`;
        const cdp = createSceneCdpSession({base: leaveForward.base, packageName,
          timeoutMs: 5000, expression: leaveExpr});
        // HUD 可晚于 loc.player.vehicle 一两帧；先等 leave 按钮稳定可见。
        let obs = null;
        for (let poll = 0; poll < 12; poll++) {
          obs = await cdp.observe().catch(() => null);
          if (obs?.found && Number.isFinite(obs.cxDev) && Number.isFinite(obs.cyDev)) break;
          await sleep(250);
        }
        if (!obs?.found || !Number.isFinite(obs.cxDev) || !Number.isFinite(obs.cyDev))
          throw new Error('data-precondition: onfoot-recovery-unavailable');
        // 产品 `LEAVE_BLOCK_AFTER_ENTER_SEC=0.3s`：resume 上车后首次长按会被
        // 忽略（PC vehicle-case.mjs:255-260 要求调用方保证间隔），故冷却后重试。
        let onFoot = false, readbacks = 0, holds = 0;
        for (let attempt = 0; attempt < 3 && !onFoot; attempt++) {
          execFileSync(adb, ['-s', serial, 'shell', 'input', 'touchscreen', 'swipe',
            String(obs.cxDev), String(obs.cyDev), String(obs.cxDev), String(obs.cyDev), '1050'],
            {stdio: ['ignore', 'pipe', 'ignore']});
          holds += 1;
          for (let poll = 0; poll < 8; poll++) {
            const after = await qaChannel.get('/__qa/status');
            readbacks += 1;
            if (after?.player?.inVehicle === false) { onFoot = true; break; }
            await sleep(300);
          }
          if (!onFoot) await sleep(400);
        }
        if (!onFoot) throw new Error('data-precondition: onfoot-recovery-unverified');
        onFootRecovery = {method: 'product-hud-leave-hold', holdMs: 1050,
          cxDev: obs.cxDev, cyDev: obs.cyDev, inVehicleAfter: false, readbacks, holds};
      } finally { await leaveForward.close().catch(() => {}); }
    }
    const startEval = evaluateMotelStart(onFootRecovery ? await qaChannel.get('/__qa/status') : ready.qa,
      {realmId: TARGET_REALM, cycleEpoch: entry.epoch});
    const guideEval = verifyLennyResetReadback({resetResult, qaStatus: ready.qa});
    result.start = {attempts: ready.attempts, elapsedMs: ready.elapsedMs, ...startEval, onFootRecovery};
    result.guide = guideEval;
    result.gates.guide = guideEval.ok ? 'verified' : guideEval.status;
    if (!guideEval.ok) throw new Error(`oracle-invalid: guide-readback-${guideEval.reasons[0]}`);
    if (!startEval.ok) throw new Error(`data-precondition: motel-start-${startEval.reasons[0]}`);
    const beforeGuideDone = startEval.evidence.guideDone;
    await takeScreenshot('01-start.png', 'S1:motel-start-verified',
      {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
    result.gates.start = 'verified';
    result.gates.motel = 'verified';
    result.steps[1] = {id: 'S1', name: 'motel-start-normalization', status: 'executed',
      locId: startEval.evidence.locId, realmScene: startEval.evidence.realmScene,
      player: startEval.evidence.player, dist2d: startEval.evidence.dist2d,
      guideDone: beforeGuideDone, attempts: ready.attempts};
    await persist();

    // S2：真实触控步行到莱尼停点（默认触控适配器 + 平坦平面假设 y=2.08）。
    const serverJar = process.env.RN_ANDROID_SCRCPY_SERVER;
    const jarReady = typeof serverJar === 'string' && serverJar
      && await stat(serverJar).then(info => info.isFile(), () => false);
    if (!jarReady) throw new Error('env-block: walk-touch-prerequisite-missing');
    const calibration = {};
    for (const [key, envName] of Object.entries(DISPLAY_ENV_KEYS)) {
      const value = Number(process.env[envName]);
      calibration[key] = Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (Object.values(calibration).some(value => value === null)) throw new Error('env-block: stick-calibration-incomplete');
    // PC 罗盘朝向闭环的 Android 等价：每段 hold 之间把相机+角色转向路线 aim，
    // 避免摇杆按相机相对方向推进时出现「倒着走」。复用已通过的
    // ROW-012-014.spec.mjs:1935-1972 的成熟适配方式。
    const cdp = await openSceneCdp();
    const observeWalkSurface = async ({expression}) => {
      const session = createSceneCdpSession({base: cdpForward.base, packageName,
        timeoutMs: 5000, expression});
      return session.observe();
    };
    // 开头归一：上次跑测黑市领取的枪/装备会污染下一次数据。产品 GM
    // `SIM_COMMAND_KIND_REMOVE_ITEM`（backend/remote/gm.ts:349 /
    // core/systems/tools.ts:680-700）用 clearAll+includeEquip 清背包与主副武器；
    // Admin ACK 只代表投递，必须用产品运行时状态回读确认，不能用 ACK 当结论。
    const INVENTORY_EXPR = `(() => {
      const g=window.__game, p=g?.p;
      const slots=Array.isArray(p?.inv?.slots)?p.inv.slots:[];
      return {ok:true, origin:location.origin,
        items:slots.filter(Boolean).map(x=>({id:x?.id??x?.itemId??null,n:x?.n??null})),
        equip:{primary:p?.equip?.primary?.id??null,secondary:p?.equip?.secondary?.id??null}};
    })()`;
    const invBefore = await observeWalkSurface({expression: INVENTORY_EXPR}).catch(() => null);
    const hasCarryOver = !invBefore || (invBefore.items?.length ?? 0) > 0 ||
      Boolean(invBefore.equip?.primary) || Boolean(invBefore.equip?.secondary);
    let inventoryAck = null, invAfter = invBefore;
    if (hasCarryOver) {
      inventoryAck = await admin.sceneSimApplyPlain({openid: account.openid, realmId: String(TARGET_REALM),
        command: 'SIM_COMMAND_KIND_REMOVE_ITEM',
        params: {clearAll: true, includeEquip: true}, cycleEpoch: entry.epoch});
      if (!inventoryAck?.ok) throw new Error('env-block: inventory-cleanup-unverified');
      for (let poll = 0; poll < 8; poll++) {
        invAfter = await observeWalkSurface({expression: INVENTORY_EXPR}).catch(() => null);
        if (invAfter && (invAfter.items?.length ?? 0) === 0 &&
            !invAfter.equip?.primary && !invAfter.equip?.secondary) break;
        await sleep(300);
      }
    }
    if (!invAfter || (invAfter.items?.length ?? 0) > 0 ||
        Boolean(invAfter.equip?.primary) || Boolean(invAfter.equip?.secondary))
      throw new Error('data-precondition: carryover-equipment-present');
    result.start = {...(result.start ?? {}), carryOverCleanup: {
      command: 'SIM_COMMAND_KIND_REMOVE_ITEM', params: {clearAll: true, includeEquip: true},
      applied: hasCarryOver, beforeCount: invBefore?.items?.length ?? null,
      beforeEquip: invBefore?.equip ?? null, afterCount: invAfter.items.length,
      afterEquip: invAfter.equip, ackDelivered: inventoryAck?.data?.delivered ?? null}};
    result.gates.inventoryClean = 'verified';
    await persist();
    const walkOrient = createWalkOrientAdapter({
      qaChannel, observeSurface: observeWalkSurface,
      screen: {widthPx: calibration.w, heightPx: calibration.h},
      expectedOpenid: account.openid, environmentVerified: result.gates.environment === 'verified',
      clock: () => performance.now(),
      record: async event => recordWalk({phase: 'walk-orient', ...event}),
    });
    // Surface 不可用时（如车门段右半屏拖拽区未渲染）降级为不校朝向并留证据，
    // 不因 face-* 缺判据中断整段走位；其余朝向错误仍 fail-closed。
    const resilientOrient = async args => {
      const stage = await walkOrient(args).catch(error => ({ok: false, reason: String(error?.message ?? error)}));
      if (stage?.ok === true) return stage;
      const reason = typeof stage?.reason === 'string' ? stage.reason : 'walk-orient-failed';
      if (!/^(oracle-invalid|data-precondition|input-invalid|env-block): face-/.test(reason))
        throw new Error(/^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(reason) ? reason : 'walk-orient-failed');
      await recordWalk({phase: 'walk-orient', type: 'orient-degraded', reason, at: new Date().toISOString()});
      return {ok: true, degraded: true, flow: null, reason: null};
    };
    let touchOpened = false, touchClosed = true;
    const walk = await runQaWalkToTarget({
      adb, serial, packageName, account: {openid: account.openid}, device, targetId: 'lenny',
      // PC computeStand/findStandFor 允许 yStep=0.35 的微地形高差；motel 斜坡
      // replan 时起点 y 可达 2.43（stand=2.08），固定平坦平面假设会误判。
      serverJar, calibration, allowElevationChange: true,
      expectedScene: 'motel', expectedRealmScene: 'tavern', record: recordWalk, qaChannel, orient: resilientOrient,
      adapters: {
        openTouch: async (boundDevice, options) => {
          touchOpened = true; touchClosed = false;
          const touch = await openWalkTouch(boundDevice, options);
          return {...touch, close: async () => {
            try { await touch.close(); touchClosed = true; }
            catch (error) { touchClosed = false; throw error; }
          }};
        },
      },
    });
    const livePlan = await readQaNavigationPlan({
      adb, serial, targetId: 'lenny', expectedOpenid: account.openid,
      verifyUnity: () => device.verify(), motionP0Verified: true, stickP1Verified: false,
      qaChannel, expectedScene: 'motel', expectedRealmScene: 'tavern',
    });
    const walkOk = walk.status === 'arrived-at-stand-point'
      && livePlan.target?.id === 'lenny' && livePlan.current?.canInteractNow === true
      && livePlan.current?.grounded === true && touchClosed;
    result.walk = {
      status: walk.status, yPolicy: walk.yPolicy, p0Verified: walk.p0Verified,
      replanCount: walk.replanCount, outcomeEnd: walk.outcome?.end ?? null,
      routePoints: walk.route?.points?.length ?? 0,
      livePlan: {
        targetId: livePlan.target?.id ?? null, stand: livePlan.stand?.xyz ?? null,
        current: livePlan.current?.xyz ?? null, canInteractNow: livePlan.current?.canInteractNow === true,
        pathLength: livePlan.path?.pathLength ?? null, routeValid: livePlan.routeValid === true,
        blockers: livePlan.blockers ?? [],
      },
      touch: {...summarizeWalkEvents(walkEvents), touchOpened, touchClosed},
      eventsFile: walkEvents.length ? 'walk-events.jsonl' : null, eventsCount: walkEvents.length,
    };
    result.touchRequests = result.walk.touch.stickRequests;
    if (!walkOk) throw new Error('data-precondition: walk-to-lenny-unverified');
    result.gates.walk = 'verified';
    result.steps[2] = {id: 'S2', name: 'walk-to-lenny', status: 'executed',
      walkStatus: walk.status, outcomeEnd: result.walk.outcomeEnd, touchRequests: result.touchRequests,
      eventsCount: result.walk.eventsCount};
    await persist();

    // S2b：真实拖拽把角色/镜头面向莱尼（用户口径：交互前必须面对面）。
    // 复用 face-lenny 轻量 flow：QA 状态读 yaw，openWalkTouch 真实 drag，
    // 只用 actorYaw/cameraYaw 判据，不比对显示文案。
    const lennyTarget = {id:'lenny', x:livePlan.target?.xyz?.[0] ?? 110.8, z:livePlan.target?.xyz?.[2] ?? 279.4};
    let faceTouchOpened = false, faceTouchClosed = true, faceTouch = null;
    const faceEvents = [];
    try {
      faceTouch = await openWalkTouch(device, {serverJar, calibration});
      faceTouchOpened = true; faceTouchClosed = false;
      const face = await alignLennyFacing({
        read: async () => {
          const raw = await qaChannel.get('/__qa/status');
          return {
            ok: raw?.ok === true,
            scene: {locId: raw?.scene?.locId ?? null},
            connection: {routeReady: raw?.connection?.routeReady === true},
            player: {x:raw?.player?.x, z:raw?.player?.z, camYaw:raw?.player?.camYaw, charYaw:raw?.player?.charYaw},
            target: lennyTarget,
          };
        },
        touch: {
          drag: async (spec, opts) => { faceEvents.push({event:'face-drag-request', spec}); return faceTouch.drag(spec, opts); },
          release: async () => { const r = await faceTouch.release(); faceTouchClosed = true; return r; },
        },
        targetId: 'lenny', screen: {widthPx:calibration.w, heightPx:calibration.h},
        dragPoint: {x:Math.round(calibration.w*0.68), y:Math.round(calibration.h*0.55)},
        record: async e => faceEvents.push(e),
      });
      faceTouch.release().catch(()=>{}); faceTouchClosed = true;
      result.face = {...face, target:lennyTarget, events:faceEvents,
        cleanup:{opened:faceTouchOpened, closed:faceTouchClosed}};
      if (!face.ok) throw new Error(`${face.status}: ${face.reason}`);
      // Independent post-drag verification from a fresh QA read.
      const rawFace = await qaChannel.get('/__qa/status');
      const faceCheck = evaluateLennyFacing({
        status: {ok:rawFace?.ok === true, scene:{locId:rawFace?.scene?.locId},
          connection:{routeReady:rawFace?.connection?.routeReady === true},
          player:{x:rawFace?.player?.x, z:rawFace?.player?.z, camYaw:rawFace?.player?.camYaw, charYaw:rawFace?.player?.charYaw}},
        stand: {target:lennyTarget}, targetId:'lenny', expectedScene:'motel'});
      if (!faceCheck.ok || faceCheck.facing.actorAligned !== true)
        throw new Error('data-precondition: face-lenny-actor-not-aligned');
      result.face.verification = faceCheck;
      await takeScreenshot('02b-face-aligned.png', 'S2b:face-aligned',
        {verified:true, unityPid:Number(device.pid), sceneTokenBound:true});
      result.gates.face = 'verified';
      result.steps[3] = {id:'S2b', name:'face-lenny', status:'executed',
        actorAligned:faceCheck.facing.actorAligned, actorErrorRad:faceCheck.facing.actorErrorRad,
        drags:face.evidence.drags, totalDragPx:face.evidence.totalDragPx};
      await persist();
    } finally {
      if (faceTouchOpened && faceTouch) {
        // `release()` only sends the safety UP; `close()` removes the scrcpy
        // forward + child process owned by openWalkTouch. Both are required.
        try { await faceTouch.release(); } catch {}
        try { await faceTouch.close(); } catch {}
        faceTouchClosed = true;
      }
    }

    // S3：实体/交互菜单语义判据 + 真实触控打开莱尼对话并逐段推进。
    const entities = projectQaEntities(await qaChannel.get('/__qa/entities?includeInteractables=true&limit=64'));
    if (entities.ok !== true) throw new Error('oracle-invalid: qa-entities-unexposed');
    const lennyEntity = [...entities.interactables, ...entities.containers].find(item => item.id === 'lenny') || null;
    if (!lennyEntity || lennyEntity.canInteractNow !== true)
      throw new Error('data-precondition: lenny-not-interactable');
    const ui = projectQaUi(await qaChannel.get('/__qa/ui'));
    const menu = evaluateLennyMenu(ui);
    if (!menu.ok) throw new Error(menu.reason);
    result.prompt = {
      entity: {id: lennyEntity.id, kind: lennyEntity.kind, canInteractNow: lennyEntity.canInteractNow,
        xyz: [lennyEntity.x, lennyEntity.y, lennyEntity.z], dist2d: lennyEntity.dist2d,
        blockReason: lennyEntity.blockReason},
      hudMenuId: menu.menuId, optionId: menu.optionId, optionCount: menu.optionCount,
    };
    result.gates.lenny = 'verified';
    result.steps[4] = {id: 'S3', name: 'lenny-dialogue-advance', status: 'in-progress'};
    await persist();

    const dialogueEvents = [];
    const dialogueFlow = await advanceLennyDialogue({
      readUi: async () => projectQaUi(await qaChannel.get('/__qa/ui')),
      readStatus: async () => projectQaStatus(await qaChannel.get('/__qa/status')),
      readDom: async () => {
        try { return projectBrokerDomObservation(await cdp.observe()); }
        catch { return null; }
      },
      tap: async ({x, y}) => {
        adbText(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)], 5000);
        return {delivered: true, released: true};
      },
      record: async event => {
        const entry = {...event, at: new Date().toISOString()};
        dialogueEvents.push(entry);
        await appendFile(path.join(runDir, 'dialogue-events.jsonl'), JSON.stringify(entry) + '\n');
      },
      sleep,
      onState: async name => {
        if (name === 'dialogue-open') {
          try { await takeScreenshot('03-dialogue.png', 'S3:dialogue-open',
            {verified: true, unityPid: Number(device.pid), sceneTokenBound: true}); }
          catch { /* screenshot gate reports the missing evidence */ }
        }
      },
      options: {maxDialogueSteps: 6, pollMs: 150, maxPolls: 40, answerPolls: 40},
    });
    result.dialogue = {...dialogueFlow, eventsCount: dialogueEvents.length,
      eventsFile: dialogueEvents.length ? 'dialogue-events.jsonl' : null};
    result.touchRequests += Array.isArray(dialogueFlow.steps) ? dialogueFlow.steps.length + 1 : 0;
    if (!dialogueFlow.ok) throw new Error(dialogueFlow.reason ?? 'biz-fail: lenny-dialogue-failed');
    result.gates.dialogue = 'verified';
    result.gates.task = 'verified';
    result.steps[4] = {id: 'S3', name: 'lenny-dialogue-advance', status: 'executed',
      terminal: dialogueFlow.terminal, steps: dialogueFlow.steps.length,
      textInfoOnly: true, lennyStartOracle: dialogueFlow.taskState.lennyStartOracle};
    await persist();

    // S4：对话终态回读（对话关闭/无面板/无载具副作用）+ 莱尼菜单截图。
    const ev = dialogueFlow.evidence;
    const sideEffects = {
      guideDoneBefore: ev.guideBefore, guideDoneAfter: ev.guideAfter,
      lennyTalk: ev.lennyTalk, lennyStartOracle: ev.lennyStartOracle,
      dialogueOpen: ev.dialogueOpen, panelsOpen: ev.panelsOpen, inVehicle: ev.inVehicle,
      hudMenuId: ev.hudMenuId, optionCount: ev.optionCount,
    };
    sideEffects.ok = ev.lennyTalk === true && ev.dialogueOpen === false
      && ev.panelsOpen === false && ev.inVehicle === false && ev.optionCount > 0;
    result.sideEffects = sideEffects;
    if (!sideEffects.ok) throw new Error('biz-fail: unexpected-side-effects');
    result.gates.sideEffects = 'verified';
    await takeScreenshot('04-lenny-menu.png', 'S4:lenny-menu-verified',
      {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
    result.steps[5] = {id: 'S4', name: 'dialogue-outcome-and-side-effects', status: 'executed', ...sideEffects};
    await persist();

    // S5/S6：产品 QA 只读投影为黑市主通道，CDP DOM 仅在 QA 无语义 rect 时兜底。
    const marketCdp = createMarketUiSession({base: cdpForward.base, packageName, timeoutMs: 5000});
    const marketEvents = [];
    const marketFlow = await runBlackMarketClaim({
      readUi: async () => projectQaUi(await qaChannel.get('/__qa/ui')),
      readStatus: async () => projectQaStatus(await qaChannel.get('/__qa/status')),
      readDom: async () => {
        try {
          const marketDom = projectMarketDomObservation(await marketCdp.observe());
          const brokerDom = projectBrokerDomObservation(await cdp.observe());
          return marketDom ? {...marketDom, interact: brokerDom?.interact ?? null} : null;
        } catch { return null; }
      },
      overlay: {act: async ({action, args}) => {
        const receipt = await cdp.overlayIngest({type: 'act', action, args});
        return {sent: receipt.sent === true, reason: receipt.reason ?? null};
      }},
      tap: async ({x, y}) => {
        adbText(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)], 5000);
        return {delivered: true, released: true};
      },
      record: async event => {
        const entry = {...event, at: new Date().toISOString()};
        marketEvents.push(entry);
        await appendFile(path.join(runDir, 'market-events.jsonl'), JSON.stringify(entry) + '\n');
      },
      sleep,
      options: {maxPolls: 40, pollMs: 150, settleMs: 300, maxClaimTaps: 4},
    });
    result.market = {...marketFlow, eventsCount: marketEvents.length,
      eventsFile: marketEvents.length ? 'market-events.jsonl' : null};
    result.touchRequests += Array.isArray(marketFlow.steps) ? marketFlow.steps.length : 0;
    if (!marketFlow.ok) throw new Error(marketFlow.reason ?? 'biz-fail: black-market-failed');
    result.gates.market = 'verified';
    result.gates.claim = 'verified';
    result.steps[6] = {id: 'S5', name: 'black-market-open-and-claim', status: 'executed',
      terminal: marketFlow.terminal, steps: marketFlow.steps.length,
      domFallbacks: marketFlow.evidence?.domFallbacks ?? 0,
      pistolOracle: marketFlow.taskState.pistolOracle};
    await persist();

    const mev = marketFlow.evidence;
    result.marketOutcome = {
      guideDoneBefore: mev.guideBefore, guideDoneAfter: mev.guideAfter,
      hadPistol: mev.hadPistol, pistolStepGained: mev.pistolStepGained,
      claimTaps: mev.claimTaps, domFallbacks: mev.domFallbacks,
      panelsOpen: mev.panelsOpen, marketOpen: mev.marketOpen,
      dialogueOpen: mev.dialogueOpen, inVehicle: mev.inVehicle, hudMenuId: mev.hudMenuId,
    };
    if (mev.panelsOpen !== false || mev.marketOpen !== false || mev.dialogueOpen !== false
        || mev.inVehicle !== false || !mev.hudMenuId || !mev.guideAfter.includes(PISTOL_STEP)
        || (mev.hadPistol ? mev.claimTaps > 0 : mev.pistolStepGained !== true))
      throw new Error('biz-fail: unexpected-market-side-effects');
    result.gates.marketOutcome = 'verified';
    await takeScreenshot('05-market-claim.png', 'S6:market-claim-verified',
      {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
    result.steps[7] = {id: 'S6', name: 'market-outcome-and-side-effects', status: 'executed', ...result.marketOutcome};
    await persist();

    // S7/S8：PC add 8-9 顺序——领枪后到停车终端租车/召唤，再校验运行时车辆。
    // 交互站位对齐 PC findStandFor(requireMenu:true)：以 /__qa/entities canInteractNow
    // 与 /__qa/ui hudMenu 语义选项为到位判据，不以实体坐标当"已到位"。
    const terminalEvents = [];
    const walkToTerminal = async target => {
      try {
        const walked = await runQaWalkToTarget({
          adb, serial, packageName, account: {openid: account.openid}, device,
          targetId: String(target.id).replace(/[^a-z0-9_]/g, '_'), serverJar, calibration,
          allowElevationChange: true,
          expectedScene: 'motel', expectedRealmScene: 'tavern',
          record: recordWalk, qaChannel, orient: resilientOrient,
          adapters: {readPlan: async args => readQaNavigationPlanByPoint({...args,
            x: target.x, y: Number.isFinite(target.y) ? target.y : FLAT_PLANE_Y, z: target.z,
            targetId: String(target.id),
            radius: Number.isFinite(target.radius) && target.radius > 0 ? target.radius : 1.2,
            expectedScene: 'motel', expectedRealmScene: 'tavern'}),
            assertRouteClear: createWalkRouteGate({readEntities: async () => qaChannel.get('/__qa/entities')})},
        });
        return walked?.status === 'arrived-at-stand-point'
          ? {ok: true, via: 'qa-coordinate-walk', walk: walked}
          : {ok: false, reason: 'data-precondition: parking-terminal-unreachable'};
      } catch (error) {
        await appendFile(path.join(runDir, 'terminal-events.jsonl'),
          JSON.stringify({stage: 'parking-terminal-walk-error',
            reason: String(error?.message ?? error).slice(0, 160), at: new Date().toISOString()}) + '\n');
        return {ok: false, reason: 'data-precondition: parking-terminal-unreachable'};
      }
    };
    const terminalFlow = await runParkingTerminalStage({
      readUi: async () => projectQaUi(await qaChannel.get('/__qa/ui')),
      readStatus: async () => projectQaStatus(await qaChannel.get('/__qa/status')),
      readEntities: async () => projectQaEntities(await qaChannel.get('/__qa/entities')),
      overlay: {act: async ({action, args}) => {
        const receipt = await cdp.overlayIngest({type: 'act', action, args});
        return {sent: receipt.sent === true, reason: receipt.reason ?? null};
      }},
      // PC 口径：产品交互桥优先，未推进时才点按产品自己的世界菜单按钮（DOM 兜底）。
      fallbackClick: ({menu, option}) => cdp.clickTerminalOption({menu, option}),
      // 产品 bug 点绕过：只用 `/__qa/stand` 的实时产品站位走另一个停车终端。
      standResolver: async terminal => {
        if (!terminal || terminal.id === PRODUCT_BUG_TERMINAL_ID || terminal.kind !== 'parking') return [];
        const raw = await qaChannel.get('/__qa/stand?id=' + encodeURIComponent(terminal.id));
        const projected = projectQaStand(raw);
        if (!projected.ok) return [];
        await appendFile(path.join(runDir, 'terminal-events.jsonl'), JSON.stringify({
          stage: 'terminal-bypass', bypassed: PRODUCT_BUG_TERMINAL_ID, targetId: terminal.id,
          stand: projected.stand, at: new Date().toISOString()}) + '\n');
        return [{x: projected.stand.x, y: projected.stand.y, z: projected.stand.z,
          d: +Math.hypot(projected.stand.x - terminal.x, projected.stand.z - terminal.z).toFixed(2),
          score: 0, turn: 0, faceYaw: projected.stand.faceYaw, source: 'qa-stand'}];
      },
      walkToTerminal,
      record: async event => {
        const entry = {...event, at: new Date().toISOString()};
        terminalEvents.push(entry);
        await appendFile(path.join(runDir, 'terminal-events.jsonl'), JSON.stringify(entry) + '\n');
      },
      sleep,
      onState: async name => {
        if (name === 'terminal-reached') {
          await takeScreenshot('06-terminal.png', 'S7:terminal-reached',
            {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
        }
      },
      options: {maxPolls: 40, pollMs: 150, settleMs: 300},
    });
    result.terminal = {...terminalFlow, eventsCount: terminalEvents.length,
      eventsFile: terminalEvents.length ? 'terminal-events.jsonl' : null};
    if (!terminalFlow.ok) throw new Error(terminalFlow.reason ?? 'biz-fail: parking-terminal-failed');
    result.gates.terminal = 'verified';
    result.gates.vehicle = 'verified';
    result.steps[8] = {id: 'S7', name: 'parking-terminal-rent-or-summon', status: 'executed',
      terminal: terminalFlow.terminal, steps: terminalFlow.steps.length,
      action: terminalFlow.evidence?.action ?? null};
    await persist();

    const tev = terminalFlow.evidence;
    result.terminalOutcome = {
      terminalReached: tev.terminalReached, menuObserved: tev.menuObserved,
      action: tev.action, vehicleDefId: tev.vehicleDefId,
      vehicleAdded: tev.vehicleAdded, vehicleId: tev.vehicleId, vehicleUid: tev.vehicleUid,
      panelsOpen: tev.panelsOpen, dialogueOpen: tev.dialogueOpen,
      inVehicle: tev.inVehicle, hudMenuId: tev.hudMenuId,
    };
    if (!tev.vehicleDefId || tev.panelsOpen !== false || tev.dialogueOpen !== false || tev.inVehicle !== false)
      throw new Error('biz-fail: unexpected-parking-side-effects');
    result.gates.terminalOutcome = 'verified';
    await takeScreenshot('07-car.png', 'S8:runtime-vehicle-verified',
      {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
    result.steps[9] = {id: 'S8', name: 'runtime-vehicle-and-side-effects', status: 'executed', ...result.terminalOutcome};
    await persist();

    // S9/S10：PC add 10-11——按产品门点外扩 1m approach 走位到车门并交互上车。
    const boardingEvents = [];
    const walkToDoor = async ({car, approach, entry, player}) => {
      // QA `/__qa/path` only avoids static nav solids; insert live-body detour
      // points and finish at the product door (`entry`), not the inward stand.
      const detour = buildVehicleDetour({car, player, approach, entry});
      if (!detour.ok) return {ok: false, reason: detour.reason};
      await appendFile(path.join(runDir, 'boarding-events.jsonl'), JSON.stringify({
        stage: 'vehicle-detour-planned', points: detour.points,
        hw: detour.box?.hw ?? null, hl: detour.box?.hl ?? null,
        clearance: detour.box?.clearance ?? null, at: new Date().toISOString()}) + '\n');
      const y = Number.isFinite(approach?.y) ? approach.y : (Number.isFinite(entry?.y) ? entry.y : FLAT_PLANE_Y);
      // Final product-door step uses a tighter arrival radius so the landing
      // point stays inside `boardReach=2m` (observed 2.038m with 0.6m radius).
      const points = [...detour.points.map(p => ({...p, y, arrivalRadius: 0.6})),
        {...approach, y, arrivalRadius: 0.6}, {...entry, y, arrivalRadius: 0.35}];
      for (const point of points) {
        let walked;
        try {
          walked = await runQaWalkToTarget({
          adb, serial, packageName, account: {openid: account.openid}, device,
          targetId: 'car_door', serverJar, calibration, allowElevationChange: true, arrivalRadius: point.arrivalRadius ?? 0.6,
          expectedScene: 'motel', expectedRealmScene: 'tavern',
          record: recordWalk, qaChannel, orient: resilientOrient,
          adapters: {readPlan: async args => readQaNavigationPlanByPoint({...args,
            x: point.x, y: Number.isFinite(point.y) ? point.y : FLAT_PLANE_Y, z: point.z,
            targetId: 'car_door', radius: 1.2,
            expectedScene: 'motel', expectedRealmScene: 'tavern'})},
          });
        } catch (error) {
          if (/walk-already-at-target/.test(String(error?.message ?? ''))) continue;
          throw error;
        }
        if (walked?.status !== 'arrived-at-stand-point') return {ok: false,
          reason: 'data-precondition: vehicle-door-unreachable'};
      }
      return {ok: true, via: 'qa-coordinate-walk'};
    };
    const boardingFlow = await runVehicleBoardingStage({
      readUi: async () => projectQaUi(await qaChannel.get('/__qa/ui')),
      readStatus: async () => projectQaStatus(await qaChannel.get('/__qa/status')),
      readEntities: async () => projectQaEntities(await qaChannel.get('/__qa/entities')),
      overlay: {act: async ({action, args}) => {
        const receipt = await cdp.overlayIngest({type: 'act', action, args});
        return {sent: receipt.sent === true, reason: receipt.reason ?? null};
      }},
      walkToDoor,
      // PC 成熟判据：先面向门锚点/车心，菜单按车心 2m reach 与 own menu enter 判定。
      faceDoor: async ({car}) => {
        const cur = projectQaUi(await qaChannel.get('/__qa/ui'));
        const st = projectQaStatus(await qaChannel.get('/__qa/status'));
        const dist = Math.hypot((st.player?.x ?? NaN) - car.x, (st.player?.z ?? NaN) - car.z);
        const own = String(cur?.hudMenu?.id ?? '').startsWith(`veh:${car.id}:door`);
        if (!Number.isFinite(dist) || dist > 2 || !own) {
          // `createWalkOrientAdapter` needs its own bound touch channel; the
          // walk stage has already closed its adapter (PC faceTarget step).
          let faceTouch = null;
          try {
            faceTouch = await openWalkTouch(device, {serverJar, calibration});
            await resilientOrient({target: {x: car.x, z: car.z}, touch: faceTouch});
          } catch (error) {
            await appendFile(path.join(runDir, 'boarding-events.jsonl'), JSON.stringify({phase: 'door-face',
              type: 'orient-degraded', reason: String(error?.message ?? error).slice(0, 120),
              at: new Date().toISOString()}) + '\n');
          } finally {
            if (faceTouch) await faceTouch.close().catch(() => {});
          }
        }
        return {ok: true, boardDist: +dist.toFixed(3), ownMenu: own};
      },
      record: async event => {
        const entry = {...event, at: new Date().toISOString()};
        boardingEvents.push(entry);
        await appendFile(path.join(runDir, 'boarding-events.jsonl'), JSON.stringify(entry) + '\n');
      },
      sleep,
      onState: async name => {
        if (name === 'door-reached') {
          await takeScreenshot('08-in-car.png', 'S9:door-reached',
            {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
        }
      },
      options: {maxPolls: 40, pollMs: 150, settleMs: 300, minSettleSamples: 2},
    });
    result.boarding = {...boardingFlow, eventsCount: boardingEvents.length,
      eventsFile: boardingEvents.length ? 'boarding-events.jsonl' : null};
    if (!boardingFlow.ok) throw new Error(boardingFlow.reason ?? 'biz-fail: vehicle-boarding-failed');
    result.gates.boarding = 'verified';
    result.gates.inVehicle = 'verified';
    result.steps[10] = {id: 'S9', name: 'vehicle-door-and-board', status: 'executed',
      terminal: boardingFlow.terminal, steps: boardingFlow.steps.length,
      enterAction: boardingFlow.evidence?.enterAction ?? null};
    await persist();

    const bev = boardingFlow.evidence;
    result.boardingOutcome = {
      carReached: bev.carReached, enterAction: bev.enterAction, carUid: bev.carUid,
      vehicleId: bev.vehicleId, inVehicle: bev.inVehicle,
      panelsOpen: bev.panelsOpen, dialogueOpen: bev.dialogueOpen, hudMenuId: bev.hudMenuId,
    };
    if (bev.inVehicle !== true || bev.panelsOpen !== false || bev.dialogueOpen !== false)
      throw new Error('biz-fail: unexpected-boarding-side-effects');
    result.gates.boardingOutcome = 'verified';
    result.steps[11] = {id: 'S10', name: 'boarded-state-and-side-effects', status: 'executed', ...result.boardingOutcome};
    await persist();

    // S11/S12：驾驶闭环。PC drive-planner/drive-coach 分层（低频 QA 途径点分段
    // + Pure Pursuit + 曲率限速 + 移动端 sedanWheelLimit），产品 host_key_state
    // 持续键态桥作动作通道，QA (x,z,yaw,speed) 作状态 oracle，CDP 只读 HUD rect。
    const driveRecord = async event => {
      const entry = {...event, at: new Date().toISOString()};
      await appendFile(path.join(runDir, 'drive-events.jsonl'), JSON.stringify(entry) + '\n');
    };
    const driveQaGet = async route => {
      try { return await qaChannel.get(route); }
      catch (error) {
        const chain = `${String(error?.message ?? '')} ${String(error?.cause?.message ?? '')} ${String(error?.cause?.code ?? '')}`;
        if (!/fetch failed|UND_ERR_SOCKET|other side closed|ECONNRESET|socket hang up/i.test(chain)) throw error;
        await driveRecord({stage: 'drive-qa-retry', route});
        return qaChannel.get(route);
      }
    };
    const driveSurface = projectDriveSurface(await observeWalkSurface({expression: DRIVE_SURFACE_EXPRESSION}));
    const driveControls = selectDriveControls(driveSurface);
    if (!driveControls.ok) throw new Error(driveControls.reason);
    result.drivePlan = {
      surfaceSlots: ['steerLeft', 'steerRight', 'throttle', 'brake'].filter(key => Boolean(driveControls[key]?.rect)).length,
      actionChannel: 'product-host-key-state',
      oracle: 'QA /__qa/entities {x,z,yaw,speed} + /__qa/path waypoints',
    };
    driveAdapter = createDriveKeyAdapter({
      keyState: change => cdp.keyState(change),
      clearKeys: () => cdp.clearKeys(),
      record: driveRecord,
    });
    const driveTo = async (tx, tz, stepIndex, stepId, shotName, gate) => {
      const out = await runDriveClosedLoop({
        readStatus: async () => projectQaStatus(await driveQaGet('/__qa/status')),
        readEntities: async () => projectQaEntities(await driveQaGet('/__qa/entities')),
        readSurface: async () => projectQaUi(await driveQaGet('/__qa/ui')),
        readWaypoints: async car => {
          const q = new URLSearchParams({x: String(tx),
            y: Number.isFinite(car?.y) ? String(car.y) : '2.08', z: String(tz)});
          const p = await driveQaGet('/__qa/path?' + q.toString());
          return [...(Array.isArray(p?.waypoints) ? p.waypoints : []), p?.to]
            .filter(v => v && Number.isFinite(v.x) && Number.isFinite(v.z))
            .map(v => ({x: v.x, z: v.z}));
        },
        drive: driveAdapter.drive,
        record: driveRecord, sleep,
        // PC driveTo 桥中段 maxMs=180_000；120 步预算只跑 141m/246m（真机证据）。
        options: {maxSteps: 1200, maxSegmentM: 24, pollMs: 70, maxMs: 180000},
      });
      const summary = {terminal: out.terminal, steps: out.steps,
        maxCrossTrack: out.evidence?.maxCrossTrack ?? null, driveMs: out.evidence?.driveMs ?? null,
        to: [tx, tz], status: out.status, reason: out.reason};
      if (stepId === 'S11') result.driveMid = summary;
      else result.driveExit = summary;
      await driveRecord({stage: 'drive-stage', stepId, ...summary});
      if (!out.ok) throw new Error(out.reason ?? 'biz-fail: drive-loop-failed');
      result.gates[gate] = 'verified';
      result.steps[stepIndex] = {id: stepId, status: 'executed', ...summary};
      await takeScreenshot(shotName, `${stepId}:drive-verified`,
        {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
      await persist();
      return summary;
    };
    await driveTo(138, 40, 12, 'S11', '09-bridge.png', 'drive');
    const driveExit = await driveTo(138, 30, 13, 'S12', '10-drive-exit.png', 'driveOutcome');
    const finalUi = projectQaUi(await driveQaGet('/__qa/ui'));
    const finalStatus = projectQaStatus(await driveQaGet('/__qa/status'));
    result.driveOutcome = {
      terminal: driveExit.terminal, maxCrossTrack: driveExit.maxCrossTrack,
      inVehicle: finalStatus?.player?.inVehicle === true,
      panelsOpen: finalUi?.panelsOpen === false, dialogueOpen: finalUi?.dialogue?.open === false,
    };
    if (!result.driveOutcome.inVehicle || !result.driveOutcome.panelsOpen || !result.driveOutcome.dialogueOpen)
      throw new Error('biz-fail: unexpected-drive-side-effects');
    await persist();

    // S13：冲线（PC holdKeyUntil("w") 等价）。产品 `borderExitAt` 要求 p.z<=28 且
    // x∈[131.3,145.7]，越线后 `bridgeExitStop` 会驻车等换房，故判据必须是产品
    // 状态（guide.done/州地图 pin），不能用"到 [138,30]"或 remaining 冒充通过。
    let cross = null;
    for (let poll = 0; poll <= CROSS_DEFAULTS.maxPolls; poll++) {
      const receipt = await driveAdapter.drive(crossHoldCommand());
      if (!receipt?.ok) throw new Error('input-invalid: cross-input-unverified');
      // PC `holdKeyUntil` 口径：冲线会触发页面导航/换房加载，QA 可能 504 或
      // 读不到 loc；把探针异常当"未成立"继续轮询，不能当业务失败也不能当通过。
      let crossStatus = null, crossUi = null, hostKind = null, transport = null;
      try {
        const [rawStatus, rawUi] = await Promise.all([
          driveQaGet('/__qa/status'), driveQaGet('/__qa/ui'),
        ]);
        hostKind = rawStatus?.host?.kind ?? null;
        crossStatus = projectQaStatus(rawStatus);
        crossUi = projectQaUi(rawUi);
      } catch (error) {
        transport = String(error?.message ?? error).slice(0, 120);
      }
      let pinCount = 0;
      try {
        const pinSession = createSceneCdpSession({base: cdpForward.base, packageName,
          timeoutMs: 5000, expression: CROSS_PIN_EXPRESSION});
        const observed = await pinSession.observe();
        pinCount = Number.isFinite(observed?.pinCount) ? observed.pinCount : 0;
      } catch { pinCount = 0; }
      const verdict = evaluateCrossOutcome({status: crossStatus, ui: crossUi, pinCount, hostKind});
      await driveRecord({stage: 'cross-poll', poll, ok: verdict.ok, terminal: verdict.terminal,
        guideStep: verdict.evidence.guideStep, guideDone: verdict.evidence.guideDone,
        pinCount: verdict.evidence.pinCount, panelsOpen: verdict.evidence.panelsOpen, transport});
      if (verdict.ok) { cross = verdict; break; }
      if (poll === CROSS_DEFAULTS.maxPolls) break;
      await sleep(CROSS_DEFAULTS.pollMs);
    }
    if (!cross?.ok) throw new Error('biz-fail: crossing-not-observed');
    result.crossOutcome = {terminal: cross.terminal, ...cross.evidence};
    result.gates.cross = 'verified';
    result.steps[14] = {id: 'S13', status: 'executed', ...result.crossOutcome};
    await takeScreenshot('11-cross.png', 'S13:cross-verified',
      {verified: true, unityPid: Number(device.pid), sceneTokenBound: true});
    await persist();
  } catch (error) {
    stageError = error;
    const classified = classifyStageError(error);
    result.status = classified.status;
    result.reason = classified.reason;
  } finally {
    if (driveAdapter) {
      try { const released = await driveAdapter.release();
        if (!released.ok) cleanupFailures.push('drive-key-release-unverified'); }
      catch { cleanupFailures.push('drive-key-release-failed'); }
    }
    if (qaForward) {
      try { await qaForward.close(); }
      catch { cleanupFailures.push('qa-forward-close-failed'); }
      qaForward = null;
    }
    if (cdpForward) {
      try { const closed = await cdpForward.close(); cdpClosed = closed?.ok === true; }
      catch { cleanupFailures.push('cdp-forward-close-failed'); }
      if (!cdpClosed) cleanupFailures.push('cdp-forward-not-verified');
      cdpForward = null;
    }
    if (shellApp) {
      try { await shellApp.close(); shellApp = null; shellClosed = true; }
      catch { cleanupFailures.push('shell-close-failed'); }
    }
    if (admin) { try { await admin.close(); } catch {} admin = null; }
    if (lease) {
      try { await lease.release(); leaseReleased = true; }
      catch { cleanupFailures.push('lease-release-failed'); }
      lease = null;
    }
    const forwardsAfter = readForwards();
    const cleanupOk = forwardsAfter.ok && forwardsAfter.rows.length === 0
      && shellClosed && leaseReleased && cdpClosed && cleanupFailures.length === 0;
    result.gates.cleanup = cleanupOk ? 'verified' : 'failed';
    result.cleanup = {status: cleanupOk ? 'passed' : 'failed', failures: cleanupFailures,
      forwardsBefore: forwardsBefore.rows.length, forwardsAfter: forwardsAfter.rows.length,
      leaseReleased, shellClosed, cdpClosed};

    const shotsOk = SHOT_NAMES.every(name => result.screenshots.entries.some(entry =>
      entry.name === name && entry.status === 'captured' && Boolean(entry.file) && entry.bytes >= 1024));
    result.screenshots.gate = {
      ok: shotsOk, status: shotsOk ? 'verified' : 'missing',
      reasons: shotsOk ? [] : SHOT_NAMES.filter(name =>
        !result.screenshots.entries.some(entry => entry.name === name && entry.status === 'captured')),
    };
    result.screenshots.status = shotsOk ? 'captured' : 'missing';
    result.gates.screenshots = shotsOk ? 'verified' : 'failed';

    const missingGate = Object.entries(GATE_EXPECTATIONS).find(([key, expected]) => result.gates[key] !== expected)?.[0] || null;
    if (!stageError && missingGate) stageError = new Error(`data-precondition: gate-${missingGate}-unverified`);
    if (!stageError) {
      result.status = 'passed';
      result.reason = null;
    } else {
      const classified = classifyStageError(stageError);
      result.status = classified.status;
      result.reason = classified.reason;
    }
    for (const entry of result.steps) if (entry.status === 'pending') entry.status = 'not-run';
    result.stageResult = {
      name: Object.values(result.gates).every(v => v === 'verified')
        ? 'reset-lenny-lenny-dialogue-market-parking-boarding-verified' : 'stage-unverified',
      status: result.status === 'passed' ? 'observed' : result.status,
      observed: result.status === 'passed', reason: result.reason, gates: {...result.gates},
      detail: {start: result.start?.status ?? null, walk: result.walk?.status ?? null,
        dialogue: result.dialogue?.terminal ?? null, lennyTalk: result.sideEffects?.lennyTalk === true,
        market: result.market?.terminal ?? null, pistolStepGained: result.marketOutcome?.pistolStepGained === true,
        terminal: result.terminal?.terminal ?? null, vehicleDefId: result.terminalOutcome?.vehicleDefId ?? null,
        boarding: result.boarding?.terminal ?? null, inVehicle: result.boardingOutcome?.inVehicle ?? null,
        driveMid: result.driveMid?.terminal ?? null, driveExit: result.driveExit?.terminal ?? null,
        cross: result.crossOutcome?.terminal ?? null},
    };
    const assertionGates = [['A1', 'guide'], ['A2', 'walk'], ['A3', 'dialogue'],
      ['A4', 'claim'], ['A5', 'marketOutcome'], ['A6', 'vehicle'], ['A7', 'terminalOutcome'],
      ['A8', 'inVehicle'], ['A9', 'boardingOutcome'],
      ['A10', 'drive'], ['A11', 'driveOutcome'], ['A12', 'cross']];
    for (const [id, gate] of assertionGates) result.assertions.find(item => item.id === id).status =
      result.gates[gate] === 'verified' ? 'passed' : 'failed';
    result.frontendDisplay = buildRow024FrontendDisplay(CONTRACT, result);
    result.finishedAt = new Date().toISOString();
    await persist().catch(() => {});
    if (stageError) throw stageError;
  }
});
