/**
 * Shared Android runtime for RN-018..RN-022 city/identity specs.
 *
 * Owns one serial device+account run: exclusive lease, forward baseline, shell
 * recovery, framework session, Admin client, direct city route + Unity handoff,
 * QA channel, scene WebView DOM session, real touch helpers, GM state baselines/
 * cleanup, result.json persistence and frontendDisplay derivation.
 *
 * Operator logs: `recordEvent` still writes `${caseId}-events.jsonl`; a sanitized
 * `[chain]` line also goes to stdout so Android runner `run.log` shows 步骤/GM/接口/状态
 * (PC ROW `[chain]` alignment). Credentials never enter stdout.
 *
 * Business assertions stay in each spec; this module never fabricates a pass:
 * every gate starts `pending` and must be set to its expected value from a
 * verified observation. GM writes (teleport/identity/self_damage/heal/weapon)
 * are recorded in `result.gmActions`; finalize always attempts state restore:
 * spec cleanup hooks -> remove GM-generated weapons -> restore baseline
 * identity -> restore god-guard baseline -> heal HP -> close forwards/shell/admin/lease.
 * Non-HP city cases enable HEAL god after enterCity (PC god-guard); HP/death specs pass godGuard:false.
 */
import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {appendFile, copyFile, mkdir, readFile, rename, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {acquireLease} from '../framework/lease.mjs';
import {sanitizeError, sanitizeErrorMessage} from '../framework/error-evidence.mjs';
import {compactQaStatus, logChain, logChainFromEvent} from '../framework/chain-log.mjs';
import {waitForState} from '../framework/state-wait.mjs';
import {ensureFrameworkShellSession} from '../framework/session-bootstrap.mjs';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {connectShell, SHELL_ACTIVITY, UNITY_ACTIVITY, resolvePackage} from '../device/app.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {openWalkTouch} from '../device/walk-touch.mjs';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {createQaDiagChannel, projectQaEntities, projectQaStatus, projectQaUi, projectQaHost, readQaSnapshot} from '../device/qa-diag.mjs';
import {
  openOwnedForward, createSceneCdpSession, QA_REMOTE_FORWARD, sceneDevtoolsSocket,
  SCENE_OVERLAY_ALLOWED_ACTIONS, SCENE_OVERLAY_SAFE_DISMISS_PANELS,
} from '../device/scene-leave-cdp.mjs';
import {evaluateForwardTable, evaluateSingleAuthorizedDevice} from '../device/scene-leave-ui.mjs';
import {HUD_DOM_READ_EXPRESSION, HUD_DOM_ALLOWED_ACTIONS, projectHudDom} from '../device/scene-dom.mjs';
import {projectProductState, projectQaWallet} from '../device/product-state.mjs';
import {readAccountConfig, readIdentity, verifyBackend, signOutRealmViaShell, loginViaApi} from '../flows/account.mjs';
import {normalizeRealmFromShell, enterMotelDirectly} from '../flows/direct-motel.mjs';
import {enterCityDirectly, evaluateCityEntry, CITY_REALM_SCENE, CITY_LOC_ID} from '../flows/direct-city.mjs';
import {MOTEL_REALM_SCENE, MOTEL_LOC_ID} from '../flows/lenny-start.mjs';
import {alignTargetFacing} from '../flows/face-lenny.mjs';
import {stickVectorAwayFromTarget} from '../flows/movement-axes.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runResourceTp, selectResourceTargets} from '../flows/resource-tp.mjs';
import {parsePngHeader} from '../flows/row-012-014-preflight.mjs';
import {evaluateSceneLoadGate, waitPendingClear, waitSceneLoadGate} from './tp-gate.mjs';
import {resolveInteractChannel} from './interact-menu.mjs';
import {
  isDetentionReject, waitDetentionRelease, DETENTION_WAIT_CAP_MS,
  evaluateDetentionHud, evaluateDetentionProduct,
} from './detention.mjs';
import {
  DEBUG_RESUME_SCHEMA_VERSION, DEBUG_RESUME_TOLERANCES, resolveDebugResumeMode, isResumableCheckpoint,
  evaluateResumeDrift, syntheticFacingPoint, liveStateFromQaStatus,
} from './debug-resume.mjs';
import {beginGodGuard, restoreGodGuard} from './god-guard.mjs';
import {recordingGatePayload} from './recording-gate.mjs';
import {nearbyHostiles, evaluateExitHoldLeftCity} from './evacuation-guard.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const execFileAsync = promisify(execFile);
const REASON_RE = /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/;
const findInteractRow = (dom, optionId, {menuId = null, targetId = null} = {}) => {
  let items = (dom.interactItems ?? []).filter(i => i.visible !== false && i.rect);
  if (menuId) items = items.filter(i => i.menuId === menuId);
  if (targetId) items = items.filter(i => i.targetId === targetId || i.menuId === 'inter:' + targetId);
  return items.find(i => i.option === optionId)
    ?? items.find(i => i.optionId === optionId)
    ?? items.find(i => String(i.optionId || '').includes(String(optionId)))
    ?? null;
};

/** Classify a thrown stage error into the framework reason vocabulary. */
export function classifyStageError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (REASON_RE.test(message)) return {status: message.split(': ')[0], reason: message};
  if (/^(?:walk-|motion-|qa-|resource-|open-area-)/.test(message)) return {status: 'biz-fail', reason: `biz-fail: ${message}`};
  return {status: 'failed', reason: 'stage-failed'};
}

const DEFAULT_SHOT_SETTLE_MS = 800;
const FACE_OPEN_STEP = /on-foot|场景就绪|city-on-foot|open-area-on-foot|city-entry|restored|state-restored|hud-tourist|redname-in-city|reentered-tourist/;

/** Optional `providers.qaChannel` / `mode:'sim'` replace ADB forward with a host SIL channel. Specs omit them. */
export function createCityCaseRuntime({
  caseId, name, module, scope, info, contract, gateExpectations, assertionGates = [], shotNames = [],
  displayBuilder = null, providers = null, mode = null, godGuard = true,
} = {}) {
  if (typeof caseId !== 'string' || !/^(?:ROW|RN)-[\d-]+$/.test(caseId)) throw new Error('city-runtime-case-id-invalid');
  if (!contract || typeof contract !== 'object') throw new Error('city-runtime-contract-required');
  const displayContract = contract.frontendDisplay || contract;
  if (!gateExpectations || typeof gateExpectations !== 'object') throw new Error('city-runtime-gates-required');
  const runId = process.env.RN_ANDROID_RUN_ID || 'local';
  const resultPath = info.outputPath('result.json');
  const artifactDir = path.dirname(resultPath);
  const runDir = path.resolve(artifactDir, '../..');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const leaseFile = path.join(root, '.secrets', 'android-exclusive.lease');

  const result = {
    schemaVersion: 2,
    runId,
    caseId,
    name,
    module,
    scope: scope || 'android-city-identity',
    status: 'env-block',
    reason: 'stage-not-completed',
    stageResult: {name: `${caseId}-stage`, status: 'not-run', observed: false, reason: null, gates: {}},
    touchRequests: 0,
    startedAt: new Date().toISOString(),
    account: {tag: null, configuredScope: 'android-exclusive', expectedIdentityMatch: 'pending'},
    admin: null,
    realm: {realmId: null, epoch: null},
    foregroundBefore: null,
    shellRecovery: null,
    session: null,
    entry: null,
    handoff: null,
    start: null,
    steps: [
      {id: 'S0', name: 'environment-account', status: 'pending'},
      {id: 'S1', name: 'city-entry', status: 'pending'},
    ],
    assertions: (Array.isArray(contract.assertions) ? contract.assertions : []).map(a => ({
      id: String(a.id), expected: String(a.expected ?? a.oracle ?? a.id), status: 'not-run',
    })),
    screenshots: {
      status: 'missing',
      policy: 'local-only game captures (>1KB PNG) for same-run frontend evidence; no external sharing',
      gate: {ok: false, status: 'missing', reasons: ['screenshots-not-attempted']},
      entries: [],
    },
    gates: Object.fromEntries(Object.keys(gateExpectations).map(key => [key, 'pending'])),
    gmActions: [],
    gmCleanup: null,
    events: [],
    cleanup: {status: 'pending'},
    finishedAt: null,
  };

  const config = (() => {
    try {
      const effective = loadEffectiveConfig();
      return {adb: effective.config.adbPath || process.env.RN_ANDROID_ADB,
        serial: effective.config.serial || process.env.RN_ANDROID_SERIAL,
        packageName: effective.config.packageName || process.env.RN_ANDROID_PACKAGE,
        scrcpyServer: effective.config.scrcpyServer || process.env.RN_ANDROID_SCRCPY_SERVER,
        display: {w: effective.config.display.widthPx, h: effective.config.display.heightPx},
        stick: effective.config.display.stick};
    } catch {
      return {adb: process.env.RN_ANDROID_ADB, serial: process.env.RN_ANDROID_SERIAL,
        packageName: process.env.RN_ANDROID_PACKAGE || 'com.lqoasispteltd.redname.hybrid.dev',
        scrcpyServer: process.env.RN_ANDROID_SCRCPY_SERVER,
        display: {w: Number(process.env.RN_ANDROID_DISPLAY_W) || null, h: Number(process.env.RN_ANDROID_DISPLAY_H) || null},
        stick: {x: Number(process.env.RN_ANDROID_STICK_X) || null, y: Number(process.env.RN_ANDROID_STICK_Y) || null,
          radius: Number(process.env.RN_ANDROID_STICK_RADIUS) || null}};
    }
  })();
  const adb = config.adb, serial = config.serial;
  const packageName = resolvePackage(config.packageName || undefined);
  const TARGET_REALM = process.env.RN_ANDROID_REALM || '5';
  result.realm.realmId = TARGET_REALM;

  // Debug-only breakpoint resume: explicit env opt-in AND debug/dev package variant.
  // Production/hybrid packages fail closed before any checkpoint is read or written.
  const resumeMode = resolveDebugResumeMode({packageName});
  if (resumeMode.requested && !resumeMode.enabled) throw new Error('env-block: debug-resume-requires-debug-package');
  const debugResumeEnabled = resumeMode.enabled;
  const checkpointDir = path.join(root, 'android', '.reports', 'debug-resume');
  const checkpointPath = path.join(checkpointDir, `${caseId}.json`);
  const checkpointRel = path.relative(root, checkpointPath).replace(/\\/g, '/');
  result.debugResume = {
    schemaVersion: 1, requested: resumeMode.requested, enabled: debugResumeEnabled, debugOnly: true,
    packageName, checkpointFile: debugResumeEnabled ? checkpointRel : null,
    used: false, resumedAt: null, resumedFromRunId: null, checkpointUpdatedAt: null,
    skippedSteps: [], inheritedGates: [], carriedShots: [], missingShots: [], restored: null,
    attempt: null, liveCheck: null, liveBeforeRestore: null, checkpointError: null,
    note: debugResumeEnabled
      ? 'debug-only breakpoint resume enabled via RN_ANDROID_DEBUG_RESUME; evidence requires a clean run without resume'
      : 'debug-only breakpoint resume disabled',
  };
  const debugResumeInfo = result.debugResume;

  let lease = null, leaseReleased = true, shellApp = null, shellClosed = true;
  let admin = null, account = null, device = null, qaForward = null, qaChannel = null;
  let sceneDomForward = null, sceneDomSession = null, touch = null, pressedInteract = null;
  let forwardsBefore = {ok: false, rows: []};
  let stageError = null;
  const cleanupFailures = [];
  const cleanupHooks = [];
  const baseline = {identity: null, hp: null, maxHp: null, at: null};
  const gmState = {weapons: [], hpDirty: false};
  const godGuardEnabled = godGuard !== false;
  let godGuardState = null;
  let persistedDirReady = false;
  let checkpoint = null, resumeActive = false, resumeRestored = false;
  let candidateCheckpoint = null, candidateTarget = null, pendingResumeCheckpoint = null;
  const RESUME_MANAGED_KEYS = new Set([
    'schemaVersion', 'runId', 'caseId', 'name', 'module', 'scope', 'status', 'reason', 'stageResult',
    'touchRequests', 'startedAt', 'finishedAt', 'account', 'admin', 'realm', 'foregroundBefore',
    'shellRecovery', 'session', 'entry', 'handoff', 'start', 'steps', 'assertions', 'screenshots',
    'gates', 'gmActions', 'gmCleanup', 'events', 'cleanup', 'frontendDisplay', 'debugResume',
  ]);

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

  /**
   * Tell the platform recorder whether the current QA frame is game footage.
   * Best-effort; missing file means runner falls back to Activity-only.
   */
  const writeRecordingGate = async (status = null, extra = {}) => {
    try {
      await mkdir(runDir, {recursive: true});
      const dest = path.join(runDir, 'recording-gate.json');
      const tmp = dest + '.tmp';
      await writeFile(tmp, JSON.stringify(recordingGatePayload(status, extra)) + '\n');
      await rename(tmp, dest);
    } catch { /* runner keeps activity-only polling */ }
  };

  const persist = async () => {
    const json = JSON.stringify(result, null, 2) + '\n';
    if (!persistedDirReady) {
      await mkdir(artifactDir, {recursive: true});
      await mkdir(runDir, {recursive: true});
      persistedDirReady = true;
    }
    await writeFile(resultPath, json);
    await writeFile(path.join(runDir, 'result.json'), json);
  };
  const recordEvent = async event => {
    const safe = {...event, at: new Date().toISOString()};
    if (result.events.length < 300) result.events.push(safe);
    try { await appendFile(path.join(runDir, `${caseId}-events.jsonl`), JSON.stringify(safe) + '\n'); } catch { /* evidence file best-effort */ }
    try { logChainFromEvent(safe); } catch { /* run.log mirror is best-effort */ }
    return safe;
  };
  const setGate = (key, value) => {
    if (key in result.gates) result.gates[key] = value;
    else result.gates[key] = value;
  };
  const setStep = (id, data = {}) => {
    const index = result.steps.findIndex(s => s.id === id);
    if (index >= 0) result.steps[index] = {...result.steps[index], ...data};
    else result.steps.push({id, status: 'executed', ...data});
  };
  const addStep = (id, stepName) => {
    if (!result.steps.some(s => s.id === id)) result.steps.push({id, name: stepName, status: 'pending'});
  };

  // ── Debug-only breakpoint resume (checkpoint persistence + step runner) ──
  const safeJson = value => {
    try { const text = JSON.stringify(value); return typeof text === 'string' ? text : 'null'; } catch { return null; }
  };
  const cloneJson = value => {
    try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
  };
  const snapshotStepMap = () => new Map(result.steps.map(entry => [entry.id, safeJson(entry)]));
  const collectStepEntries = beforeMap => result.steps
    .filter(entry => beforeMap.get(entry.id) !== safeJson(entry))
    .map(entry => cloneJson(entry));
  const snapshotExtrasMap = () => {
    const map = new Map();
    for (const key of Object.keys(result)) {
      if (RESUME_MANAGED_KEYS.has(key)) continue;
      map.set(key, safeJson(result[key]));
    }
    return map;
  };
  const collectExtras = beforeMap => {
    const out = {};
    for (const key of Object.keys(result)) {
      if (RESUME_MANAGED_KEYS.has(key)) continue;
      const json = safeJson(result[key]);
      if (beforeMap.get(key) !== json) out[key] = cloneJson(result[key]);
    }
    return out;
  };
  const snapshotShotMap = () => new Map(result.screenshots.entries.map(entry => [entry.name, safeJson(entry)]));
  const collectStepShots = beforeMap => {
    const out = [];
    for (const entry of result.screenshots.entries) {
      if (entry.status !== 'captured' || !entry.file) continue;
      if (beforeMap.get(entry.name) === safeJson(entry)) continue;
      const stored = cloneJson(entry);
      if (stored) out.push({...stored, dir: runDir});
    }
    return out;
  };

  async function captureSnapshot() {
    const snap = {
      at: new Date().toISOString(), locId: null, realmId: null, realmEpoch: null, realmScene: null,
      routeReady: null, position: null, camYaw: null, charYaw: null, identity: null, hp: null, maxHp: null,
      alive: null, grounded: null, swimming: null, inVehicle: null, speed: null,
      hudMenuId: null, topPanel: null, panelsOpen: null, uiAction: null, fireMode: null, weaponSlots: null,
    };
    try {
      const status = await readStatus();
      if (status?.ok === true) {
        const p = status.player ?? {};
        snap.locId = status.scene?.locId ?? null;
        snap.realmId = status.connection?.realmId ?? null;
        snap.realmEpoch = Number.isFinite(status.connection?.realmEpoch) ? status.connection.realmEpoch : null;
        snap.realmScene = status.connection?.realmScene ?? null;
        snap.routeReady = status.connection?.routeReady === true;
        if ([p.x, p.y, p.z].every(Number.isFinite)) snap.position = {x: p.x, y: p.y, z: p.z};
        snap.camYaw = Number.isFinite(p.camYaw) ? p.camYaw : null;
        snap.charYaw = Number.isFinite(p.charYaw) ? p.charYaw : null;
        snap.identity = typeof p.identity === 'string' ? p.identity : null;
        snap.hp = Number.isFinite(p.hp) ? p.hp : null;
        snap.maxHp = Number.isFinite(p.maxHp) ? p.maxHp : null;
        snap.alive = p.alive === true;
        snap.grounded = p.grounded === true;
        snap.swimming = typeof p.swimming === 'boolean' ? p.swimming : null;
        snap.inVehicle = typeof p.inVehicle === 'boolean' ? p.inVehicle : null;
        snap.speed = Number.isFinite(p.speed) ? p.speed : null;
      }
    } catch (error) {
      snap.statusError = sanitizeError(error).message.slice(0, 80);
    }
    try {
      const ui = await readUi();
      if (ui?.ok === true) {
        snap.hudMenuId = ui.hudMenu?.id ?? null;
        snap.topPanel = ui.topPanel ?? null;
        snap.panelsOpen = ui.panelsOpen === true;
        snap.uiAction = ui.action ? {active: ui.action.active === true, kind: ui.action.kind ?? null, t: ui.action.t ?? null} : null;
      }
    } catch { /* snapshot is best-effort evidence */ }
    try {
      const dom = await readSceneDom();
      if (dom?.ok === true) {
        snap.fireMode = (dom.controls ?? []).find(c => c.id === 'fire')?.mode ?? null;
        snap.weaponSlots = (dom.weaponSlots ?? []).map(s => ({
          slot: s.slot ?? null, locked: s.locked === true, empty: s.empty === true, selected: s.selected === true,
        }));
      }
    } catch { /* scene DOM may be unavailable before first attach */ }
    return snap;
  }

  function freshCheckpoint() {
    return {
      schemaVersion: DEBUG_RESUME_SCHEMA_VERSION, debugOnly: true, caseId, packageName, runId,
      accountTag: result.account?.tag ?? null, realmId: TARGET_REALM,
      epoch: Number.isInteger(result.realm.epoch) ? result.realm.epoch : null,
      status: 'in-progress', createdAt: new Date().toISOString(), updatedAt: null,
      resumeAt: null, stepStart: null, failureState: null, entryGates: null,
      steps: {}, shots: {}, baseline: baseline.identity ? {...baseline} : null,
      gm: {weapons: [], hpDirty: false},
    };
  }

  async function loadCheckpointFile() {
    if (!debugResumeEnabled) return {ok: false, reason: 'debug-resume-disabled'};
    try {
      const parsed = JSON.parse(await readFile(checkpointPath, 'utf8'));
      return {ok: true, checkpoint: parsed};
    } catch (error) {
      return {ok: false, reason: error?.code === 'ENOENT' ? 'checkpoint-absent' : 'checkpoint-unreadable'};
    }
  }

  async function saveCheckpoint() {
    if (!debugResumeEnabled || !checkpoint) return;
    checkpoint.updatedAt = new Date().toISOString();
    checkpoint.runId = runId;
    checkpoint.packageName = packageName;
    checkpoint.accountTag = result.account?.tag ?? checkpoint.accountTag ?? null;
    checkpoint.realmId = TARGET_REALM;
    checkpoint.baseline = baseline.identity
      ? {identity: baseline.identity, hp: baseline.hp, maxHp: baseline.maxHp, at: baseline.at}
      : (checkpoint.baseline ?? null);
    checkpoint.epoch = Number.isInteger(result.realm.epoch) ? result.realm.epoch : (checkpoint.epoch ?? null);
    checkpoint.gm = {
      weapons: gmState.weapons.map(item => ({
        weaponId: item.weaponId ?? null, granted: item.granted === true,
        visible: item.visible === true, cleaned: item.cleaned === true,
      })),
      hpDirty: gmState.hpDirty === true,
    };
    try {
      await mkdir(checkpointDir, {recursive: true});
      const tmp = `${checkpointPath}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(checkpoint, null, 2) + '\n');
      await rename(tmp, checkpointPath);
    } catch (error) {
      result.debugResume.checkpointError = sanitizeError(error).message.slice(0, 100);
    }
  }

  function evaluateResumeLiveStatus(status, target) {
    const reasons = [];
    if (!status || status.ok !== true) return {ok: false, reasons: ['qa-status-unavailable'], epoch: null, evidence: null};
    const conn = status.connection ?? {};
    const scene = status.scene ?? {};
    const player = status.player ?? {};
    if (!target) return {ok: false, reasons: ['resume-target-missing'], epoch: null, evidence: null};
    if (scene.locId !== target.locId) reasons.push('scene-mismatch');
    if (target.realmScene && conn.realmScene !== target.realmScene) reasons.push('realm-scene-mismatch');
    if (conn.routeReady !== true) reasons.push('route-not-ready');
    if (conn.realmId !== TARGET_REALM) reasons.push('realm-mismatch');
    if (conn.accountTag !== result.account?.tag) reasons.push('account-mismatch');
    if (player.present !== true || player.alive !== true) reasons.push('player-not-ready');
    if (![player.x, player.y, player.z].every(Number.isFinite)) reasons.push('position-unexposed');
    const epoch = Number.isFinite(conn.realmEpoch) && conn.realmEpoch > 0 ? conn.realmEpoch
      : (Number.isFinite(conn.wireEpoch) && conn.wireEpoch > 0 ? conn.wireEpoch : null);
    if (!epoch) reasons.push('epoch-unavailable');
    return {
      ok: reasons.length === 0,
      reasons,
      epoch,
      evidence: {
        locId: scene.locId ?? null, realmScene: conn.realmScene ?? null, realmId: conn.realmId ?? null,
        realmEpoch: conn.realmEpoch ?? null, wireEpoch: conn.wireEpoch ?? null,
        routeReady: conn.routeReady === true, accountMatches: conn.accountTag === result.account?.tag,
        player: player.present === true ? {
          x: player.x, y: player.y, z: player.z, identity: player.identity ?? null, alive: player.alive === true,
        } : null,
      },
    };
  }

  async function applySkippedStep(stepId, record) {
    for (const [key, value] of Object.entries(record.gates ?? {})) setGate(key, value);
    for (const entry of record.steps ?? []) {
      if (entry && typeof entry.id === 'string') setStep(entry.id, cloneJson(entry) ?? {});
    }
    for (const [key, value] of Object.entries(record.extras ?? {})) result[key] = cloneJson(value);
    const carried = [];
    for (const shot of record.shots ?? []) {
      const source = typeof shot.dir === 'string' && shot.file ? path.join(shot.dir, shot.file) : null;
      const target = shot.file ? path.join(runDir, shot.file) : null;
      let copied = false;
      if (source && target) {
        try {
          const info = await stat(source);
          if (info.isFile() && info.size >= 1024) {
            await mkdir(runDir, {recursive: true});
            await copyFile(source, target);
            copied = true;
          }
        } catch { copied = false; }
      }
      const entry = {
        ...(cloneJson(shot) ?? {}), file: copied ? shot.file : null, status: copied ? 'captured' : 'missing',
        reason: copied ? null : 'resumed-shot-source-missing',
        resumedFrom: {runId: shot.runId ?? null, capturedAt: shot.capturedAt ?? null, copied},
      };
      delete entry.dir;
      const index = result.screenshots.entries.findIndex(item => item.name === shot.name);
      if (index >= 0) result.screenshots.entries[index] = entry;
      else result.screenshots.entries.push(entry);
      if (copied) {
        carried.push(shot.name);
        result.debugResume.carriedShots.push({name: shot.name, fromRunId: shot.runId ?? null, capturedAt: shot.capturedAt ?? null});
      } else {
        result.debugResume.missingShots.push({name: shot.name, fromRunId: shot.runId ?? null, reason: 'resumed-shot-source-missing'});
      }
    }
    const summary = {
      stepId, stepName: record.stepName ?? null, at: record.at ?? null,
      gates: Object.keys(record.gates ?? {}), shots: (record.shots ?? []).map(shot => shot.name),
    };
    result.debugResume.skippedSteps.push(summary);
    await recordEvent({event: 'debug-resume-skip-step', ...summary, carried});
    await persist();
  }

  async function restoreResumeState() {
    const target = checkpoint?.stepStart ?? checkpoint?.failureState;
    const info = {
      at: new Date().toISOString(), stepId: checkpoint?.resumeAt?.stepId ?? null,
      stepName: checkpoint?.resumeAt?.stepName ?? null,
      targetSource: checkpoint?.stepStart ? 'stepStart' : 'failureState',
      target: target ? {
        locId: target.locId ?? null, realmScene: target.realmScene ?? null, position: target.position ?? null,
        camYaw: target.camYaw ?? null, charYaw: target.charYaw ?? null, identity: target.identity ?? null,
        hp: target.hp ?? null, maxHp: target.maxHp ?? null, hudMenuId: target.hudMenuId ?? null,
        fireMode: target.fireMode ?? null, at: target.at ?? null,
      } : null,
      liveBefore: null, drift: null, position: null, identity: null, hp: null, facing: null, menu: null,
      ok: false, reason: null,
    };
    result.debugResume.restored = info;
    const fail = reason => {
      info.ok = false;
      info.reason = reason;
      throw new Error(`data-precondition: ${reason}`);
    };
    if (!target || !target.position || !target.locId) fail('debug-resume-target-missing');
    let live = null;
    try { live = await readStatus(); } catch { live = null; }
    if (!live?.ok) fail('debug-resume-status-unavailable');
    const liveFlat = liveStateFromQaStatus(live);
    const drift = evaluateResumeDrift({live: liveFlat, target});
    if (!drift.ok) fail('debug-resume-drift-invalid');
    info.liveBefore = {
      locId: liveFlat.locId, position: [liveFlat.x, liveFlat.y, liveFlat.z].every(Number.isFinite)
        ? {x: liveFlat.x, y: liveFlat.y, z: liveFlat.z} : null,
      camYaw: liveFlat.camYaw ?? null, charYaw: liveFlat.charYaw ?? null,
      identity: liveFlat.identity ?? null, hp: liveFlat.hp ?? null, maxHp: liveFlat.maxHp ?? null,
    };
    info.drift = drift;
    if (!drift.sceneMatches) fail('debug-resume-scene-mismatch');

    if (drift.identity.needsRestore) {
      const ack = await setIdentity(drift.identity.target);
      const waited = await waitIdentity(drift.identity.target);
      info.identity = {
        restored: true, from: drift.identity.live, to: drift.identity.target,
        ack: {ok: ack?.ok === true, status: ack?.status ?? null, reason: ack?.reason ?? null},
        verified: waited.ok === true,
      };
      if (!waited.ok) fail('debug-resume-identity-unverified');
    } else {
      info.identity = {restored: false, already: true, value: drift.identity.live};
    }

    if (drift.hp.action === 'heal') {
      const ack = await heal();
      gmState.hpDirty = true;
      let hpAfter = null;
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        try {
          const st = await readStatus();
          hpAfter = st?.player?.hp ?? null;
          if (Number.isFinite(hpAfter) && hpAfter >= target.hp - 0.5) break;
        } catch { /* retry */ }
        await sleep(150);
      }
      info.hp = {
        restored: true, action: 'heal', from: drift.hp.live, to: hpAfter,
        ack: {ok: ack?.ok === true, status: ack?.status ?? null, reason: ack?.reason ?? null},
        verified: Number.isFinite(hpAfter) && hpAfter >= target.hp - 0.5,
      };
      if (!info.hp.verified) fail('debug-resume-hp-unverified');
    } else if (drift.hp.action === 'damage') {
      const amount = Math.round((drift.hp.live - drift.hp.target) * 100) / 100;
      const ack = await selfDamage(amount);
      let hpAfter = null;
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        try {
          const st = await readStatus();
          hpAfter = st?.player?.hp ?? null;
          if (Number.isFinite(hpAfter) && hpAfter <= target.hp + 0.5) break;
        } catch { /* retry */ }
        await sleep(150);
      }
      info.hp = {
        restored: true, action: 'self-damage', amount, from: drift.hp.live, to: hpAfter,
        ack: {ok: ack?.ok === true, status: ack?.status ?? null, reason: ack?.reason ?? null},
        verified: Number.isFinite(hpAfter) && hpAfter <= target.hp + 0.5,
      };
      if (!info.hp.verified) fail('debug-resume-hp-unverified');
    } else {
      info.hp = {restored: false, action: drift.hp.action, value: drift.hp.live};
    }

    if (drift.needsTeleport) {
      const p = target.position;
      const point = Number.isFinite(p.y) ? {x: p.x, y: p.y, z: p.z} : {x: p.x, z: p.z};
      const ack = await teleport(point);
      let landed = null;
      const deadline = Date.now() + 4500;
      do {
        let last = null;
        try { last = await readStatus(); } catch { last = null; }
        if (last?.ok) {
          const lp = last.player ?? {};
          const xz = [lp.x, lp.z].every(Number.isFinite) ? Math.hypot(lp.x - p.x, lp.z - p.z) : null;
          const y = Number.isFinite(p.y) && Number.isFinite(lp.y) ? Math.abs(lp.y - p.y) : null;
          const onFootTarget = target.inVehicle !== true && target.swimming !== true;
          // Product tools.teleport with exact XYZ can still be collision-snapped a
          // couple of metres out of a vehicle/obstacle footprint, so verify nearby landing.
          const settled = (!onFootTarget || (lp.grounded === true && lp.swimming === false && lp.inVehicle === false))
            && (xz !== null && xz <= 2.5)
            && (y === null || y <= 1.5)
            && (!Number.isFinite(lp.speed) || lp.speed < 0.25);
          if (settled) {
            landed = {
              x: lp.x, y: lp.y, z: lp.z,
              xz: Math.round(xz * 1000) / 1000, y: y === null ? null : Math.round(y * 1000) / 1000,
            };
            break;
          }
        }
        await sleep(150);
      } while (Date.now() < deadline);
      info.position = {
        already: false,
        tp: {
          ack: {ok: ack?.ok === true, status: ack?.status ?? null, reason: ack?.reason ?? null},
          point, landed,
        },
        verified: Boolean(landed) && ack?.ok === true,
      };
      if (!info.position.verified) fail('debug-resume-tp-unverified');
    } else {
      info.position = {already: true, delta: drift.positionDelta, verified: true};
    }

    let statusAfterTp = null;
    try { statusAfterTp = await readStatus(); } catch { statusAfterTp = null; }
    if (!statusAfterTp?.ok) fail('debug-resume-status-unavailable');
    const driftAfter = evaluateResumeDrift({live: liveStateFromQaStatus(statusAfterTp), target});
    const aimYaw = driftAfter.ok ? driftAfter.yaw.aimYaw : null;
    if (aimYaw === null) {
      info.facing = {needed: false, reason: 'target-yaw-unexposed', verified: true};
    } else if (!driftAfter.yaw.needsFacing) {
      info.facing = {
        needed: false, already: true, camDelta: driftAfter.yaw.camDelta,
        charDelta: driftAfter.yaw.charDelta, verified: true,
      };
    } else {
      const livePos = {x: statusAfterTp.player?.x, z: statusAfterTp.player?.z};
      const facePoint = syntheticFacingPoint({x: livePos.x, z: livePos.z, yawRad: aimYaw});
      const face = await alignFacing({
        targetId: 'debug-resume-facing', expectedScene: target.locId,
        target: {id: 'debug-resume-facing', x: facePoint?.x, z: facePoint?.z}, facePoint,
      });
      let after = null;
      try { after = await readStatus(); } catch { after = null; }
      const driftFinal = after?.ok === true ? evaluateResumeDrift({live: liveStateFromQaStatus(after), target}) : null;
      const verified = face?.ok === true && driftFinal?.ok === true && !driftFinal.yaw.needsFacing;
      info.facing = {
        needed: true, aimYaw, facePoint,
        align: {
          ok: face?.ok === true, status: face?.status ?? null, reason: face?.reason ?? null,
          steps: face?.evidence?.steps ?? null, drags: face?.evidence?.drags ?? null,
        },
        after: after?.ok ? {
          camYaw: after.player?.camYaw ?? null, charYaw: after.player?.charYaw ?? null,
          camDelta: driftFinal?.yaw?.camDelta ?? null, charDelta: driftFinal?.yaw?.charDelta ?? null,
        } : null,
        verified,
      };
      // Yaw restore is setup-only. S4/S5 immediately TP; PC tpToPoint does not fail on camYaw.
      if (!verified) {
        info.facing.bestEffort = true;
        await recordEvent({
          event: 'debug-resume-facing-skipped', stepId: info.stepId, stepName: info.stepName,
          reason: face?.reason ?? 'yaw-not-settled', camDelta: driftFinal?.yaw?.camDelta ?? null,
        });
      }
    }

    if (typeof target.hudMenuId === 'string' && target.hudMenuId) {
      let menuId = null;
      const deadline = Date.now() + 4000;
      do {
        try {
          const ui = await readUi();
          menuId = ui?.ok ? (ui.hudMenu?.id ?? null) : null;
        } catch { menuId = null; }
        if (menuId === target.hudMenuId) break;
        await sleep(200);
      } while (Date.now() < deadline);
      info.menu = {expected: target.hudMenuId, observed: menuId, verified: menuId === target.hudMenuId};
      if (menuId !== target.hudMenuId) fail('debug-resume-menu-unverified');
    } else {
      info.menu = {expected: null, skipped: true, verified: true};
    }

    info.ok = true;
    info.finishedAt = new Date().toISOString();
    await recordEvent({
      event: 'debug-resume-restore', stepId: info.stepId, stepName: info.stepName, ok: true,
      positionAlready: info.position.already === true, tp: info.position.tp?.ack ?? null,
      identityRestored: info.identity.restored === true, facingNeeded: info.facing.needed === true,
      menuVerified: info.menu.verified === true,
    });
    await persist();
    return info;
  }

  /**
   * Execute one business step with optional debug-resume support.
   * Normal runs: simply runs `fn()`. Debug resume runs: completed steps whose
   * checkpoint record is `done` are replayed from the persisted checkpoint
   * (gates/steps/extras/copied screenshots with provenance); the failed step
   * restores saved position/angle/identity/hp first, then re-executes `fn()`.
   * Every step result must be JSON-serializable for later steps to consume.
   */
  async function runStep(stepId, stepName, fn) {
    if (typeof stepId !== 'string' || !stepId || typeof stepName !== 'string' || typeof fn !== 'function')
      throw new Error('env-block: run-step-arguments-invalid');
    const record = checkpoint?.steps?.[stepId];
    if (debugResumeEnabled && resumeActive && record?.status === 'done') {
      await applySkippedStep(stepId, record);
      const value = cloneJson(record.value);
      return value === null ? undefined : value;
    }
    const beforeSteps = debugResumeEnabled ? snapshotStepMap() : null;
    const beforeGates = debugResumeEnabled ? {...result.gates} : null;
    const beforeExtras = debugResumeEnabled ? snapshotExtrasMap() : null;
    const beforeShots = debugResumeEnabled ? snapshotShotMap() : null;
    if (debugResumeEnabled && checkpoint) {
      const isResumeTarget = resumeActive && !resumeRestored && checkpoint.resumeAt?.stepId === stepId;
      const selfEnteringTarget = isResumeTarget && checkpoint.resumeAt?.stepName === 'city-reentry';
      if (isResumeTarget) {
        // Keep the persisted stepStart as the restore reference; record live state before restore only as evidence.
        if (!selfEnteringTarget) result.debugResume.liveBeforeRestore = await captureSnapshot();
      } else {
        const snapshotBefore = await captureSnapshot();
        checkpoint.resumeAt = {stepId, stepName};
        checkpoint.stepStart = snapshotBefore;
        checkpoint.failureState = null;
        checkpoint.status = 'in-progress';
        await saveCheckpoint();
      }
    }
    const stepStarted = Date.now();
    try { logChain({layer: 'step', message: `开始 ${stepId} ${stepName}`}); } catch { /* run.log */ }
    try {
      if (debugResumeEnabled && resumeActive && !resumeRestored && checkpoint?.resumeAt?.stepId === stepId) {
        if (checkpoint.resumeAt?.stepName === 'city-reentry') {
          const target = checkpoint.stepStart ?? checkpoint.failureState ?? null;
          result.debugResume.restored = {
            at: new Date().toISOString(), stepId, stepName: checkpoint.resumeAt.stepName,
            ok: true, skipped: true, reason: 'step-restarts-shell-and-reenters-city',
            target: target ? {locId: target.locId ?? null, position: target.position ?? null,
              identity: target.identity ?? null} : null,
          };
          await recordEvent({event: 'debug-resume-restore', stepId, stepName: checkpoint.resumeAt.stepName,
            ok: true, skipped: true, reason: 'step-restarts-shell-and-reenters-city'});
        } else {
          await restoreResumeState();
        }
        resumeRestored = true;
      }
      const value = await fn();
      if (debugResumeEnabled && checkpoint) {
        const snapshotAfter = await captureSnapshot();
        const stepRecord = {
          status: 'done', stepId, stepName, at: new Date().toISOString(),
          value: value === undefined ? null : cloneJson(value),
          gates: collectGateChanges(beforeGates),
          steps: collectStepEntries(beforeSteps),
          extras: collectExtras(beforeExtras),
          shots: collectStepShots(beforeShots),
          snapshotBefore: checkpoint.stepStart ?? null,
          snapshotAfter,
        };
        checkpoint.steps[stepId] = stepRecord;
        for (const shot of stepRecord.shots) checkpoint.shots[shot.name] = shot;
        checkpoint.resumeAt = null;
        checkpoint.stepStart = null;
        checkpoint.failureState = null;
        checkpoint.status = 'in-progress';
        await saveCheckpoint();
        await recordEvent({
          event: 'debug-resume-step-done', stepId, stepName,
          gates: Object.keys(stepRecord.gates), shots: stepRecord.shots.map(shot => shot.name),
        });
      }
      let qa = null;
      try { qa = compactQaStatus(await readStatus()); } catch { qa = {qa: 'unavailable'}; }
      try {
        logChain({layer: 'step', message: `完成 ${stepId} ${stepName}`,
          fields: {ms: Date.now() - stepStarted, ...qa}});
      } catch { /* run.log */ }
      return value;
    } catch (error) {
      try {
        logChain({layer: 'step', message: `失败 ${stepId} ${stepName}`,
          fields: {ms: Date.now() - stepStarted, error: sanitizeErrorMessage(error)}});
      } catch { /* run.log */ }
      if (debugResumeEnabled && checkpoint) {
        const failureState = await captureSnapshot().catch(() => null);
        if (checkpoint.resumeAt?.stepId === stepId) {
          checkpoint.status = 'failed';
          checkpoint.failureState = failureState;
          checkpoint.reason = classifyStageError(error).reason;
        }
        await saveCheckpoint();
      }
      throw error;
    }
  }

  const collectGateChanges = before => {
    const out = {};
    for (const [key, value] of Object.entries(result.gates)) if (before?.[key] !== value) out[key] = value;
    return out;
  };

  async function faceOpenView() {
    const st = await readStatus();
    const yaw = Number(st?.player?.camYaw ?? st?.player?.charYaw);
    const x = Number(st?.player?.x), z = Number(st?.player?.z);
    if (![yaw, x, z].every(Number.isFinite)) return {ok: false, reason: 'yaw-unexposed'};
    const target = {x: x - Math.sin(yaw) * 28, z: z - Math.cos(yaw) * 28};
    const face = await alignFacing({target, expectedScene: st?.scene?.locId || 'roam'});
    return {ok: face?.ok === true, target, yaw};
  }

  async function takeScreenshot(shotName, stepName, binding = {}) {
    const wantFace = binding.faceOpen === true
      || (binding.faceOpen !== false && FACE_OPEN_STEP.test(String(stepName ?? '')));
    if (wantFace) {
      try { await faceOpenView(); } catch { /* evidence-only; capture still proceeds */ }
    }
    const settleMs = binding.settleMs === 0 ? 0
      : (Number.isFinite(binding.settleMs) ? Math.max(0, Number(binding.settleMs)) : DEFAULT_SHOT_SETTLE_MS);
    if (settleMs > 0) await sleep(settleMs);
    const entry = {
      name: shotName, step: stepName, runId, capturedAt: new Date().toISOString(),
      binding: {verified: binding?.verified === true, unityPid: binding?.unityPid ?? null,
        sceneTokenBound: binding?.sceneTokenBound === true, faceOpen: wantFace === true, settleMs},
      bytes: 0, dimensions: null, file: null, status: 'missing', reason: 'not-attempted',
    };
    try {
      const {stdout: buffer} = await execFileAsync(adb, ['-s', serial, 'exec-out', 'screencap', '-p'], {
        encoding: null, timeout: 12000, maxBuffer: 32 * 1024 * 1024,
      });
      const png = parsePngHeader(buffer);
      if (!png || buffer.length < 1024) {
        entry.reason = 'invalid-png-or-too-small';
      } else {
        await writeFile(path.join(runDir, shotName), buffer);
        entry.bytes = buffer.length;
        entry.dimensions = png;
        entry.file = shotName;
        entry.status = 'captured';
        entry.reason = null;
      }
    } catch (error) {
      entry.reason = sanitizeError(error).message.slice(0, 80);
    }
    const index = result.screenshots.entries.findIndex(item => item.name === shotName);
    if (index >= 0) result.screenshots.entries[index] = entry;
    else result.screenshots.entries.push(entry);
    await persist();
    if (entry.status !== 'captured') throw new Error('env-block: screenshot-capture-failed');
    try {
      logChain({layer: 'shot', message: shotName,
        fields: {step: stepName, bytes: entry.bytes, w: entry.dimensions?.width, h: entry.dimensions?.height}});
    } catch { /* run.log */ }
    return entry;
  }

  async function openQaForward() {
    if (providers?.qaChannel) {
      qaChannel = providers.qaChannel;
      return qaChannel;
    }
    if (qaForward) { try { await qaForward.close(); } catch { /* replaced */ } qaForward = null; qaChannel = null; }
    qaForward = await openOwnedForward({adb, serial, remote: QA_REMOTE_FORWARD, name: `${caseId.toLowerCase()}-qa`});
    qaChannel = createQaDiagChannel({base: qaForward.base, timeoutMs: 7000});
    return qaChannel;
  }
  async function waitCityQaReady(channel, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, last = null, motelReadyHits = 0, mapReadyHits = 0, loadReadyHits = 0;
    let loadReasons = [];
    while (Date.now() < deadline) {
      attempts += 1;
      try {
        const qa = await readQaSnapshot({adb, serial, qaChannel: channel});
        last = qa.status;
        await writeRecordingGate(qa.status, {reason: 'city-qa-wait'});
        // PC `waitSceneReady` practice: require loadingHidden + connection
        // steady state for two consecutive samples before ANY GM/TP action.
        const load = evaluateSceneLoadGate({status: qa.status, expectedScene: CITY_LOC_ID});
        loadReasons = load.reasons;
        const baseReady = qa.status?.ok === true && qa.status.scene?.locId === CITY_LOC_ID
          && qa.status.connection?.routeReady === true
          && qa.status.connection?.realmScene === CITY_REALM_SCENE;
        loadReadyHits = baseReady && load.ok ? loadReadyHits + 1 : 0;
        if (loadReadyHits >= 2) {
          return {qa: qa.status, attempts, loadGate: load.evidence,
            elapsedMs: timeoutMs - (deadline - Date.now())};
        }
        // Hybrid city resume URL can still land the last motel pod. Fail fast and let
        // enterCity take the product motel->city travel instead of waiting 120s.
        if (qa.status?.ok === true && qa.status.scene?.locId === MOTEL_LOC_ID
            && qa.status.connection?.routeReady === true) {
          motelReadyHits += 1;
          if (motelReadyHits >= 4) {
            throw new Error('data-precondition: city-qa-landed-motel');
          }
        } else motelReadyHits = 0;
        // Force-stop + resume=1 can restore a stale checkpoint onto the state map
        // (loc=null, realmScene=map). Fail fast; enterCity retries without resume.
        if (qa.status?.ok === true && qa.status.connection?.realmScene === 'map'
            && !qa.status.scene?.locId && qa.status.host?.loadingHidden === true) {
          mapReadyHits += 1;
          if (mapReadyHits >= 6) {
            throw new Error('data-precondition: city-qa-landed-map');
          }
        } else mapReadyHits = 0;
      } catch (error) {
        if (/city-qa-landed-motel|city-qa-landed-map/.test(String(error?.message ?? ''))) throw error;
      }
      if (attempts === 1 || attempts % 10 === 0) {
        await recordEvent({
          event: 'city-qa-wait', attempts,
          locId: last?.scene?.locId ?? null,
          realmScene: last?.connection?.realmScene ?? null,
          routeReady: last?.connection?.routeReady === true,
          loadingHidden: last?.host?.loadingHidden ?? null,
          loadReasons,
        }).catch(() => {});
      }
      await sleep(500);
    }
    const loc = last?.scene?.locId ? `-${String(last.scene.locId).replace(/[^a-z0-9]/gi, '-').toLowerCase()}` : '';
    throw new Error(`data-precondition: city-qa-not-ready${loc}`);
  }

  /**
   * Motel arrival must wait loadingHidden (PC waitSceneReady), not just locId=motel.
   * Evacuation pageHop can report motel/tavern while "Warming Motel shaders" is still up.
   */
  async function waitMotelQaReady({timeoutMs = 60_000} = {}) {
    return waitSceneLoadGate({
      readStatus,
      expectedScene: MOTEL_LOC_ID,
      stableSamples: 2,
      timeoutMs,
      pollMs: 250,
      sleep,
      record: event => recordEvent(event),
    });
  }

  async function readStatus() {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    const status = projectQaStatus(await qaChannel.get('/__qa/status'));
    await writeRecordingGate(status);
    return status;
  }
  async function readUi() {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    return projectQaUi(await qaChannel.get('/__qa/ui'));
  }
  async function readEntities(query = '?includeInteractables=true&includeContainers=true&limit=64') {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    return projectQaEntities(await qaChannel.get('/__qa/entities' + query));
  }
  async function readStand(targetId) {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    // Door interactables use ids like `door:miami_door_B51_0`; allow ':' (URL-encoded below).
    if (typeof targetId !== 'string' || !/^[A-Za-z0-9_.:-]{1,80}$/.test(targetId))
      throw new Error('env-block: stand-target-id-invalid');
    return qaChannel.get('/__qa/stand?id=' + encodeURIComponent(targetId));
  }
  /** Query product navmesh/grid obstacle-avoiding walk waypoints from player to (x, z, y?). */
  async function readPath(x, z, y = null) {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    if (!Number.isFinite(x) || !Number.isFinite(z))
      throw new Error('env-block: path-target-invalid');
    const q = new URLSearchParams({x: String(x), z: String(z)});
    if (Number.isFinite(y)) q.set('y', String(y));
    return qaChannel.get('/__qa/path?' + q.toString());
  }

  async function ensureSceneDom() {
    if (sceneDomSession) return sceneDomSession;
    if (!device?.pid) throw new Error('env-block: unity-pid-unavailable');
    if (!sceneDomForward) {
      const cdpSocketPrefix = process.env.RN_ANDROID_SCENE_CDP_SOCKET_PREFIX || 'webview_devtools_remote_';
      const remote = `localabstract:${sceneDevtoolsSocket(Number(device.pid), cdpSocketPrefix)}`;
      sceneDomForward = await openOwnedForward({adb, serial, remote, name: `${caseId.toLowerCase()}-scene-dom`});
    }
    sceneDomSession = createSceneCdpSession({
      base: sceneDomForward.base, packageName, timeoutMs: 6000,
      expression: HUD_DOM_READ_EXPRESSION,
      allowedOverlayActions: [...new Set([...SCENE_OVERLAY_ALLOWED_ACTIONS, ...HUD_DOM_ALLOWED_ACTIONS])],
      allowedOverlayPanels: SCENE_OVERLAY_SAFE_DISMISS_PANELS,
      allowedOverlayOpenPanels: ['gang', 'chat', 'pyramid', 'escMenu'],
    });
    return sceneDomSession;
  }
  async function readSceneDom() {
    let lastError = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        if (attempt > 0) sceneDomSession = null;
        const cdp = await ensureSceneDom();
        const raw = await cdp.observe();
        const projected = projectHudDom(raw);
        if (projected.ok !== true) throw new Error(`scene-dom-invalid:${projected.reason ?? 'unknown'}`);
        return projected;
      } catch (error) {
        lastError = error;
        await sleep(attempt === 0 ? 180 : 400);
      }
    }
    const detail = lastError ? sanitizeError(lastError).message.slice(0, 80) : 'unknown';
    throw new Error(`env-block: scene-dom-unavailable:${detail}`);
  }
  /**
   * Economy amount oracle: consume the bounded `/__qa/status.player.wallet`
   * snapshot (product patch to qaReadonlyDiag.ts). Fail-closed until then;
   * the overlay CDP projection is NOT used for wallet amounts.
   */
  async function readProductState() {
    return projectQaWallet(await readStatus());
  }
  /** Detention-only CDP projection; never used as an amount verdict. */
  async function readDetentionProduct() {
    const cdp = await ensureSceneDom();
    return projectProductState(await cdp.readProductState());
  }

  async function overlayAct(action, args = {}) {
    if (!HUD_DOM_ALLOWED_ACTIONS.includes(action))
      throw new Error('env-block: overlay-action-not-allowed');
    const cdp = await ensureSceneDom();
    const res = await cdp.overlayIngest({type: 'act', action, args});
    await recordEvent({event: 'overlay-act', action, args, sent: res.sent === true, reason: res.reason ?? null});
    return res;
  }

  /** Open a whitelisted product panel via overlay OPEN_PANEL (not a DOM click). */
  async function overlayOpenPanel(panel) {
    const cdp = await ensureSceneDom();
    const res = await cdp.openPanel(panel);
    await recordEvent({event: 'overlay-open-panel', panel, sent: res.sent === true, reason: res.reason ?? null});
    return res;
  }

  function requireDisplay() {
    const w = Number(config.display?.w), h = Number(config.display?.h);
    if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w <= 0 || h <= 0 || w <= h)
      throw new Error('env-block: display-calibration-incomplete');
    return {w, h};
  }
  function requireStickCalibration() {
    const display = requireDisplay();
    const x = Number(config.stick?.x), y = Number(config.stick?.y), radius = Number(config.stick?.radius);
    if (![x, y, radius].every(n => Number.isSafeInteger(n) && n > 0))
      throw new Error('env-block: stick-calibration-incomplete');
    return {w: display.w, h: display.h, x, y, radius};
  }
  /** Convert a CSS rect center from a DOM snapshot to physical display pixels. */
  function physicalPointFromRect(rect, viewport) {
    if (!rect || !viewport) return {ok: false, reason: 'rect-or-viewport-missing'};
    const display = requireDisplay();
    const {cssW, cssH} = viewport;
    if (!(cssW > 0) || !(cssH > 0)) return {ok: false, reason: 'viewport-invalid'};
    if (Math.abs((display.w / cssW) - (display.h / cssH)) > 0.08)
      return {ok: false, reason: 'viewport-aspect-mismatch'};
    const x = Math.round((rect.x + rect.w / 2) * (display.w / cssW));
    const y = Math.round((rect.y + rect.h / 2) * (display.h / cssH));
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= display.w || y >= display.h)
      return {ok: false, reason: 'point-out-of-display'};
    return {ok: true, x, y, display};
  }

  /** Transport-level walk-touch failures where rebuilding the touch session can recover. */
  function isTouchTransportError(error) {
    return /walk-touch-disconnected|walk-touch-write-timeout|walk-touch-write-failed|walk-touch-pointer-release-unverified|walk-touch-release-unverified|walk-touch-closed/.test(String(error?.message ?? error));
  }
  /** Drop the cached touch handle (killing its scrcpy session) and open a fresh one. */
  async function rebuildTouch() {
    const old = touch;
    touch = null;
    if (old) await old.close?.().catch(() => null);
    return ensureTouch();
  }

  async function ensureTouch() {
    if (touch) return touch;
    if (typeof config.scrcpyServer !== 'string' || !config.scrcpyServer)
      throw new Error('env-block: walk-touch-prerequisite-missing');
    const jarOk = await stat(config.scrcpyServer).then(info => info.isFile(), () => false);
    if (!jarOk) throw new Error('env-block: walk-touch-prerequisite-missing');
    const calibration = requireStickCalibration();
    if (!device) throw new Error('env-block: device-not-bound');
    touch = await openWalkTouch(device, {serverJar: config.scrcpyServer, calibration});
    return touch;
  }
  async function closeTouch() {
    if (!touch) return;
    const current = touch;
    touch = null;
    pressedInteract = null;
    try { await current.secondaryPointer?.release(); } catch { /* safety release best-effort */ }
    try { await current.releaseStick(); } catch { /* safety release best-effort */ }
    try { await current.release(); } catch { /* safety release best-effort */ }
    try { await current.close(); } catch { cleanupFailures.push('touch-close-failed'); }
  }
  async function tapPhysical(x, y) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0)
      throw new Error('input-invalid: tap-point-invalid');
    if (!device) throw new Error('env-block: device-not-bound');
    await device.verify();
    await device.run(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)], 6000);
    result.touchRequests += 1;
    return {delivered: true, x, y, method: 'adb-input-tap'};
  }
  /**
   * N `input tap`s in one adb shell. Product loot pickup is not DOM dblclick:
   * `touchInv.ts:182-219` pairs two click timestamps ≤ DOUBLE_TAP_MS=400, but a
   * pre-selected slot (local15 办公桌首格已高亮) spends the first tap
   * deselecting. Three taps at 180ms covers both start states.
   */
  async function tapPhysicalRepeat(x, y, count = 2, gapSec = 0.18) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0)
      throw new Error('input-invalid: tap-point-invalid');
    if (!Number.isInteger(count) || count < 2 || count > 4)
      throw new Error('input-invalid: tap-repeat-count-invalid');
    if (!Number.isFinite(gapSec) || gapSec < 0.05 || gapSec > 0.35)
      throw new Error('input-invalid: tap-repeat-gap-invalid');
    if (!device) throw new Error('env-block: device-not-bound');
    await device.verify();
    const taps = Array.from({length: count}, () => `input touchscreen tap ${x} ${y}`);
    const script = taps.join(`; sleep ${gapSec}; `);
    await device.run(['shell', 'sh', '-c', script], 8000);
    result.touchRequests += count;
    return {delivered: true, x, y, count, gapSec, method: `adb-input-tap-x${count}`};
  }
  async function tapPhysicalDouble(x, y) {
    return tapPhysicalRepeat(x, y, 2, 0.22);
  }
  async function holdPhysical(x, y, durationMs) {
    const display = requireDisplay();
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x + 1 >= display.w || y >= display.h)
      throw new Error('input-invalid: hold-point-invalid');
    if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 6000)
      throw new Error('input-invalid: hold-duration-invalid');
    const touchHandle = await ensureTouch();
    const res = await touchHandle.drag({x, y, dxPx: 1, dyPx: 0, durationMs});
    result.touchRequests += 1;
    return {...res, x, y, durationMs, method: 'scrcpy-hold'};
  }
  /** Tap one visible DOM control by `data-tctl` id. */
  async function tapControl(id) {
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    const dom = await readSceneDom();
    if (dom.ok !== true) throw new Error('oracle-invalid: scene-dom-unavailable');
    const control = (dom.controls ?? []).find(c => c.id === id && c.visible !== false && c.rect);
    if (!control) throw new Error(`data-precondition: control-${id}-unexposed`);
    const point = physicalPointFromRect(control.rect, dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    const res = await tapPhysical(point.x, point.y);
    await recordEvent({event: 'tap-control', id, x: point.x, y: point.y, mode: control.mode ?? null});
    return {...res, control};
  }
  /** Long-press one visible DOM control by `data-tctl` id (e.g. fire mask hold). */
  async function holdControl(id, durationMs) {
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    const dom = await readSceneDom();
    const control = (dom.controls ?? []).find(c => c.id === id && c.visible !== false && c.rect);
    if (!control) throw new Error(`data-precondition: control-${id}-unexposed`);
    const point = physicalPointFromRect(control.rect, dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    const res = await holdPhysical(point.x, point.y, durationMs);
    await recordEvent({event: 'hold-control', id, x: point.x, y: point.y, durationMs, mode: control.mode ?? null});
    return {...res, control};
  }
  /**
   * Interact with one product menu option. Decision comes from the QA menu
   * model (`/__qa/ui hudMenu`, PC `loc.menuOf` practice), not from a DOM class:
   * a matched semantic row still gets real touch, but a UI redesign degrades to
   * the whitelisted product command `ctl.interact` instead of blocking the case.
   */
  async function interactChannel(optionId, opts = {}) {
    let ui = null, dom = null;
    try { ui = await readUi(); } catch { ui = null; }
    try { dom = await readSceneDom(); } catch { dom = null; }
    const verdict = resolveInteractChannel({ui, dom, optionId,
      menuId: opts.menuId ?? null, targetId: opts.targetId ?? null, preferTouch: true});
    if (!verdict.ok) {
      await recordEvent({event: 'interact-menu-unexposed', optionId, reasons: verdict.reasons,
        drift: verdict.drift});
      throw new Error(`oracle-invalid: interact-menu-${verdict.reasons[0] ?? 'unexposed'}`);
    }
    await recordEvent({event: 'interact-channel', optionId, channel: verdict.channel,
      menuId: verdict.menuId, hold: verdict.hold, drift: verdict.drift});
    return {...verdict, dom};
  }
  /** Tap one product menu option (real touch when a semantic row exists). */
  async function tapSceneInteract(optionId, opts = {}) {
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    const v = await interactChannel(optionId, opts);
    if (v.channel === 'product-command') {
      const sent = await overlayAct('ctl.interact', {menu: v.menuId, option: v.option.id});
      if (sent?.sent !== true) throw new Error(`env-block: interact-command-${sent?.reason ?? 'not-sent'}`);
      await recordEvent({event: 'tap-interact-command', optionId, menuId: v.menuId});
      return {...sent, item: null, channel: v.channel};
    }
    const point = physicalPointFromRect(v.item.rect, v.dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    const res = await tapPhysical(point.x, point.y);
    await recordEvent({event: 'tap-interact', optionId, x: point.x, y: point.y, channel: v.channel});
    return {...res, item: v.item, channel: v.channel};
  }
  /** Long-press one product menu option; hold needs a real touch row (no command equivalent). */
  async function holdSceneInteract(optionId, durationMs, opts = {}) {
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    const v = await interactChannel(optionId, opts);
    if (v.channel !== 'scene-touch' || !v.item?.rect) {
      await recordEvent({event: 'interact-hold-row-unexposed', optionId, drift: v.drift});
      throw new Error(`oracle-invalid: interact-hold-row-${optionId}-unexposed`);
    }
    const point = physicalPointFromRect(v.item.rect, v.dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    const res = await holdPhysical(point.x, point.y, durationMs);
    await recordEvent({event: 'hold-interact', optionId, x: point.x, y: point.y,
      durationMs, channel: v.channel});
    return {...res, item: v.item, channel: v.channel};
  }

  /**
   * Clear nearby city bots before an exit hold. God does not stop INTERRUPT.Damage
   * on the 1.5s 撤离 read (`combat.ts interruptOnHit`). PC analogue: clearBots +
   * setMiamiPopulation('bots', false). Restore bots in finalize if this flipped them.
   */
  async function quietCityCombatants({why = 'evacuation', radiusM = 40} = {}) {
    let entities = null;
    try { entities = await readEntities('?includeNpcs=true&limit=64'); } catch { entities = null; }
    const nearby = nearbyHostiles(entities, {radiusM});
    let clear = null, population = null;
    try { clear = await adminSim('SPAWN_ENEMY', {clear: true}); }
    catch (error) { clear = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    try { population = await adminSim('MIAMI_POPULATION', {group: 'bots', enabled: false}); }
    catch (error) { population = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    if (population?.ok === true) result.miamiBotsDisabled = true;
    const out = {
      why, nearby: {ok: nearby.ok, count: nearby.count ?? 0, reason: nearby.reason ?? null,
        hostiles: nearby.hostiles ?? []},
      clear: {ok: clear?.ok === true, reason: clear?.reason ?? null, message: clear?.message ?? null},
      population: {ok: population?.ok === true, reason: population?.reason ?? null, message: population?.message ?? null},
    };
    result.combatQuiet = [...(result.combatQuiet ?? []), out];
    await recordEvent({event: 'city-combat-quiet', why, hostileCount: out.nearby.count,
      clearOk: out.clear.ok, populationOk: out.population.ok});
    return out;
  }

  async function restoreMiamiBotsPopulation() {
    if (result.miamiBotsDisabled !== true) return {ok: true, skipped: true, reason: 'bots-not-disabled'};
    let locId = null;
    try { locId = (await readStatus())?.scene?.locId ?? null; } catch { locId = null; }
    if (locId !== CITY_LOC_ID)
      return {ok: true, skipped: true, reason: 'not-in-city', locId};
    let ack = null;
    try { ack = await adminSim('MIAMI_POPULATION', {group: 'bots', enabled: true}); }
    catch (error) { ack = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    const ok = ack?.ok === true;
    if (ok) result.miamiBotsDisabled = false;
    await recordEvent({event: 'city-combat-quiet-restore', ok, reason: ack?.reason ?? null,
      message: ack?.message ?? null});
    return {ok, skipped: false, reason: ack?.reason ?? null, message: ack?.message ?? null};
  }

  /**
   * Hold the city exit row; if Damage/cuff keeps the player in roam, quiet bots
   * and retry a bounded number of times. Does not skip the real hold.
   */
  async function holdCityExitUntilDeparted({
    optionId, menuId = null, durationMs = 3000, maxAttempts = 3,
  } = {}) {
    const attempts = [];
    for (let i = 1; i <= maxAttempts; i += 1) {
      if (i > 1) await quietCityCombatants({why: `exit-hold-retry-${i}`});
      let holdRes = null, holdError = null;
      try { holdRes = await holdSceneInteract(optionId, durationMs, {menuId}); }
      catch (error) { holdError = String(error?.message ?? error).slice(0, 120); }
      try { await closeTouch(); } catch { /* next attempt reopens */ }
      await sleep(400);
      let status = null;
      try { status = await readStatus(); } catch { status = null; }
      const left = evaluateExitHoldLeftCity(status);
      const row = {
        attempt: i,
        hold: holdRes ? {delivered: holdRes.delivered === true, released: holdRes.released === true,
          durationMs: holdRes.durationMs ?? null} : null,
        holdError, locId: status?.scene?.locId ?? null, alive: status?.player?.alive === true,
        cuffed: status?.player?.cuffed === true, left: left.left === true, reason: left.reason ?? null,
      };
      attempts.push(row);
      await recordEvent({event: 'city-exit-hold-attempt', ...row});
      if (left.left === true) return {ok: true, attempts, departed: true, locId: left.locId};
      // Hold delivered but QA dropped: pageHop in flight; do not retry on a hopping scene.
      if (holdRes?.delivered === true && !status)
        return {ok: true, attempts, departed: true, locId: null, reason: 'qa-unavailable-after-hold'};
    }
    return {ok: false, attempts, departed: false, reason: attempts.at(-1)?.reason ?? 'exit-hold-not-departed'};
  }

  /**
   * Press a scene-interact row and keep the secondary pointer down so the
   * primary stick can still walk. Caller must `releaseSceneInteract`.
   */
  async function pressSceneInteract(optionId, opts = {}) {
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    if (pressedInteract) throw new Error('input-invalid: interact-pointer-already-down');
    const dom = await readSceneDom();
    const item = findInteractRow(dom, optionId, opts);
    if (!item) throw new Error(`data-precondition: interact-row-${optionId}-unexposed`);
    const point = physicalPointFromRect(item.rect, dom.viewport);
    if (!point.ok) throw new Error(`env-block: ${point.reason}`);
    let touchHandle = await ensureTouch();
    if (!touchHandle.secondaryPointer) throw new Error('env-block: secondary-touch-pointer-unavailable');
    try {
      await touchHandle.secondaryPointer.press({x: point.x, y: point.y});
    } catch (error) {
      if (!isTouchTransportError(error)) throw error;
      touchHandle = await rebuildTouch();
      await touchHandle.secondaryPointer.press({x: point.x, y: point.y});
    }
    pressedInteract = {optionId: item.optionId, x: point.x, y: point.y};
    result.touchRequests += 1;
    await recordEvent({event: 'press-interact', optionId: item.optionId, x: point.x, y: point.y});
    return {delivered: true, item, x: point.x, y: point.y};
  }
  /**
   * Release a pointer held by `pressSceneInteract`; already-up is success.
   * Transport failures (dead scrcpy socket / latched release failure) rebuild
   * the touch session and report `transportFailed` instead of throwing, so a
   * dead control channel can never mask the caller's business verdict or skip
   * the paired stick release. Non-transport errors still throw.
   */
  async function releaseSceneInteract() {
    if (!pressedInteract) return {released: true, alreadyReleased: true};
    const held = pressedInteract;
    let res;
    try {
      const touchHandle = await ensureTouch();
      res = await touchHandle.secondaryPointer.release();
    } catch (error) {
      if (!isTouchTransportError(error)) throw error;
      pressedInteract = null;
      await rebuildTouch().catch(() => null);
      const reason = String(error?.message ?? error).slice(0, 100);
      await recordEvent({event: 'release-interact', ...held, released: false, transportFailed: true, reason}).catch(() => null);
      return {released: false, alreadyReleased: false, transportFailed: true, reconnected: true, reason};
    }
    await recordEvent({event: 'release-interact', ...held, released: res?.released === true});
    pressedInteract = null;
    return {...res, alreadyReleased: false};
  }
  /** Drive the calibrated walk stick; auto-reconnects once on transient scrcpy disconnect. */
  async function setWalkStick({right = 0, forward = 0} = {}) {
    let touchHandle = await ensureTouch();
    let res;
    try {
      res = await touchHandle.setStick({right, forward}, requireDisplay());
    } catch (error) {
      if (!isTouchTransportError(error)) throw error;
      touchHandle = await rebuildTouch();
      res = await touchHandle.setStick({right, forward}, requireDisplay());
    }
    result.touchRequests += 1;
    await recordEvent({event: 'walk-stick', right, forward});
    return res;
  }
  /**
   * Lift the walk stick after a bounded leave/move sample. Transport failures
   * rebuild the touch session and report `transportFailed` instead of
   * throwing (same rationale as `releaseSceneInteract`): a stuck stick must
   * never abort the caller before its other releases/verdicts run.
   */
  async function releaseWalkStick() {
    if (!touch) return {released: true, skipped: true};
    try {
      const res = await touch.releaseStick();
      result.touchRequests += 1;
      await recordEvent({event: 'walk-stick-release', released: true});
      return res;
    } catch (error) {
      if (!isTouchTransportError(error)) throw error;
      await rebuildTouch().catch(() => null);
      const reason = String(error?.message ?? error).slice(0, 100);
      result.touchRequests += 1;
      await recordEvent({event: 'walk-stick-release', released: false, transportFailed: true, reason}).catch(() => null);
      return {released: false, transportFailed: true, reconnected: true, reason};
    }
  }

  /**
   * Dismiss in-game blocking panels through product semantics only — no DOM,
   * class, label, button kind or screen coordinate is consulted.
   *
   *  - Observe: `/__qa/ui` panelsOpen/topPanel (product panel-stack ids from
   *    `game/src/platform/qaReadonlyDiag.ts`) and `/__qa/status`
   *    player.identity as the identity oracle.
   *  - Act: `__rnOverlayIngest` type='close_panel' -> `panels.close(id)`
   *    (`game/src/ui-overlay/originalUiApp.ts:2979`). Closing is the cancel
   *    path: it never confirms a button, so `policeBackup` cannot accept the
   *    recruit invite (identity switch) and `hintCard` cannot run
   *    `PanelHints.onConfirm` -> open the deferred business panel.
   *  - Guard: identity before/after must match; unknown panels are never
   *    touched and are reported as stuck instead of being guessed.
   */
  async function dismissBlockingPanels({maxSteps = 24, pollMs = 380} = {}) {
    const safePanels = new Set(SCENE_OVERLAY_SAFE_DISMISS_PANELS);
    const readState = async () => {
      let ui = null, status = null;
      try { ui = await readUi(); } catch { ui = null; }
      try { status = await readStatus(); } catch { status = null; }
      return {ui, status, identity: status?.player?.identity ?? null};
    };
    const baseline = await readState();
    const identityBefore = baseline.identity;
    let dismissed = 0;
    const stepsDone = [];
    const seen = {};
    let stuckReason = null;
    let last = null;
    for (let i = 0; i < maxSteps; i += 1) {
      const {ui, identity} = await readState();
      const panelId = ui?.topPanel ?? null;
      last = {panelsOpen: ui?.panelsOpen ?? null, topPanel: panelId, identity};
      if (identityBefore && identity && identity !== identityBefore) {
        stuckReason = 'dismiss-panel-identity-changed';
        await recordEvent({event: 'dismiss-panel-identity-guard', identityBefore, identityAfter: identity, panel: panelId});
        break;
      }
      if (ui?.ok === true && ui.panelsOpen !== true && !panelId) break;
      if (ui?.ok !== true) { stuckReason = 'qa-ui-unavailable'; break; }
      if (!panelId) { stuckReason = 'top-panel-unexposed'; break; }
      if (!safePanels.has(panelId)) { stuckReason = `unsupported-panel-${panelId}`; break; }
      seen[panelId] = (seen[panelId] ?? 0) + 1;
      if (seen[panelId] > 4) { stuckReason = `panel-reappearing-${panelId}`; break; }
      const cdp = await ensureSceneDom();
      const res = await cdp.closePanel(panelId);
      if (res.sent !== true) { stuckReason = `panel-close-not-sent-${res.reason ?? 'unknown'}`; break; }
      dismissed += 1;
      stepsDone.push({panel: panelId, channel: 'close_panel'});
      await recordEvent({event: 'dismiss-panel', panel: panelId, channel: 'close_panel',
        identityBefore, identityAfter: identity});
      await sleep(pollMs);
    }
    const after = await readState();
    if (!stuckReason && identityBefore && after.identity && after.identity !== identityBefore)
      stuckReason = 'dismiss-panel-identity-changed';
    const remaining = after.ui?.topPanel ? [after.ui.topPanel] : [];
    const panelsAfter = {panelsOpen: after.ui?.panelsOpen ?? null, topPanel: after.ui?.topPanel ?? null,
      visiblePanels: remaining, identity: after.identity};
    return {ok: true, dismissed, done: !stuckReason && panelsAfter.panelsOpen !== true && remaining.length === 0,
      stuckReason, steps: stepsDone, remaining, state: {...(last || {}), identityBefore, panelsAfter}};
  }

  async function dismissHintCards({max = 24, pollMs = 380} = {}) {
    const out = await dismissBlockingPanels({maxSteps: max, pollMs});
    return {ok: out.ok, dismissed: out.dismissed, done: out.done, stuckReason: out.stuckReason,
      steps: out.steps, state: out.state};
  }

  async function adminSim(command, params = {}) {
    if (!admin || !account) throw new Error('env-block: admin-unavailable');
    if (!Number.isInteger(result.realm.epoch) || result.realm.epoch <= 0)
      throw new Error('env-block: realm-epoch-unavailable');
    const payload = {openid: account.openid, realmId: TARGET_REALM, cycleEpoch: result.realm.epoch,
      command: `SIM_COMMAND_KIND_${command}`, params};
    const r = await admin.sceneSimApplyPlain(payload);
    const safeParams = command === 'TELEPORT' ? {x: params.x ?? null, y: params.y ?? null, z: params.z ?? null}
      : command === 'SELF_DAMAGE' ? {amount: params.amount ?? null}
        : command === 'IDENTITY' ? {to: params.to ?? null}
          : command === 'HEAL' ? (params.god === true || params.god === false ? {god: params.god} : {})
            : command === 'REMOVE_ITEM' ? {item_id: params.item_id ?? null, clear_all: params.clear_all === true, all: params.all === true, include_equip: params.include_equip === true, count: params.count ?? null}
              : command === 'SPAWN_ENEMY' ? {role: params.role ?? null, count: params.count ?? null, clear: params.clear === true}
                : command === 'MIAMI_POPULATION' ? {group: params.group ?? null, enabled: params.enabled === true}
                : command === 'AI_CONTROL' ? {action: params.action ?? null, id: params.id ?? null, on: params.on ?? null}
                  : command === 'PLAYER_STATE' ? {state: params.state ?? null}
                    : command === 'NOCLIP' ? {on: params.on === true, lease_seconds: params.lease_seconds ?? null}
                    : {};
    const entry = {command: `SIM_COMMAND_KIND_${command}`, params: safeParams, ok: r.ok === true,
      status: r.status ?? null, reason: r.reason ?? null,
      message: typeof r.message === 'string' ? r.message.slice(0, 160)
        : (typeof r.data?.message === 'string' ? r.data.message.slice(0, 160) : null),
      at: new Date().toISOString()};
    result.gmActions.push(entry);
    try {
      logChain({layer: 'gm', message: command, fields: {ok: entry.ok, status: entry.status,
        reason: entry.reason, message: entry.message, ...safeParams}});
    } catch { /* run.log */ }
    return {...r, message: entry.message};
  }
  async function sampleDetention() {
    let hud = null, product = null;
    try { hud = await readSceneDom(); } catch { hud = null; }
    try { product = await readDetentionProduct(); } catch { product = null; }
    return {hud, product};
  }
  let detentionBlock = null;
  async function waitIfDetained({why = 'gm'} = {}) {
    const snap = await sampleDetention();
    const hud = evaluateDetentionHud(snap.hud);
    const product = evaluateDetentionProduct(snap.product);
    result.detentionSample = {
      why, at: new Date().toISOString(),
      hud: {ok: hud.ok === true, held: hud.held === true, seconds: hud.seconds ?? null, phase: hud.phase ?? null},
      product: {ok: product.ok === true, held: product.held === true, points: product.points ?? null,
        decayIn: product.decayIn ?? null, releaseIn: product.releaseIn ?? null, reason: product.reason ?? null},
    };
    await recordEvent({event: 'detention-sample', why, ...result.detentionSample.hud,
      points: product.points ?? null, releaseIn: product.releaseIn ?? null});
    if (hud.held !== true && product.held !== true)
      return {ok: true, reason: null, held: false, samples: [{hud, product, held: false}]};
    const wait = await waitDetentionRelease({
      readHud: async () => (await sampleDetention()).hud,
      readProduct: async () => (await sampleDetention()).product,
      sleep, record: event => recordEvent(event),
      timeoutMs: DETENTION_WAIT_CAP_MS, pollMs: 500,
    });
    result.detentionWait = {why, ok: wait.ok === true, reason: wait.reason ?? null,
      held: wait.held === true, samples: (wait.samples ?? []).slice(-8)};
    await recordEvent({event: 'detention-wait', why, ok: wait.ok === true, reason: wait.reason ?? null, held: wait.held === true});
    if (!wait.ok) detentionBlock = `detention-unreleased:${wait.reason ?? 'held'}`;
    return wait;
  }
  async function teleport({x, y = null, z} = {}) {
    if (![x, z].every(Number.isFinite)) return {ok: false, status: 0, reason: 'teleport-args-invalid'};
    if (detentionBlock) return {ok: false, status: 0, reason: detentionBlock};
    const params = Number.isFinite(y) ? {x, y, z} : {x, z};
    const pre = await waitIfDetained({why: 'pre-teleport'});
    if (!pre.ok) return {ok: false, status: 0, reason: detentionBlock ?? `detention-unreleased:${pre.reason}`};
    let ack = await adminSim('TELEPORT', params);
    // TP can recreate the overlay WebView; the next HUD observe must re-bind CDP.
    sceneDomSession = null;
    if (!ack?.ok && isDetentionReject(ack)) {
      const waited = await waitIfDetained({why: 'teleport-rejected'});
      if (waited.ok && waited.held === false) {
        detentionBlock = `detention-unobserved:${ack.message ?? ack.reason ?? '临时拘留中'}`;
        return {...ack, ok: false, reason: detentionBlock};
      }
      if (waited.ok) {
        ack = await adminSim('TELEPORT', params);
        sceneDomSession = null;
      } else {
        detentionBlock = `detention-unreleased:${waited.reason ?? ack.reason ?? 'action_rejected'}`;
        return {...ack, ok: false, reason: detentionBlock};
      }
    }
    // Do not latch 20011 / wallet.action_rejected onto later candidates.
    // Admin maps every Node `action_rejected` (including tools.teleport
    // 「那里附近没有能站人的地方」, tools.ts:926) to that HTTP code
    // (admin.go:606-615). A bad water cell must not poison the next street ring.
    return ack;
  }
  async function selfDamage(amount) {
    gmState.hpDirty = true;
    return adminSim('SELF_DAMAGE', {amount});
  }
  async function heal() {
    return adminSim('HEAL', {});
  }
  async function setIdentity(to) {
    if (!['civilian', 'criminal', 'police'].includes(to)) throw new Error('env-block: identity-target-invalid');
    const ack = await adminSim('IDENTITY', {to});
    sceneDomSession = null;
    return ack;
  }

  /** Admin economy.gm.apply (GM setup only; recorded in gmActions and must be restored/cleaned). */
  async function economyGm(command, {targetId = null, count = null} = {}) {
    if (!admin || !account) throw new Error('env-block: admin-unavailable');
    if (typeof command !== 'string' || !/^GM_COMMAND_KIND_[A-Z_]{2,60}$/.test(command))
      throw new Error('env-block: gm-command-invalid');
    const cycleEpoch = Number.isInteger(result.realm.epoch) && result.realm.epoch > 0 ? result.realm.epoch : 1;
    const r = await admin.economyGmApply({openid: account.openid, realmId: TARGET_REALM,
      cycleEpoch, command, targetId, count});
    result.gmActions.push({command, params: {target_id: targetId ?? null, count: count ?? null},
      ok: r.ok === true, status: r.status ?? null, reason: r.reason ?? null,
      message: typeof r.data?.message === 'string' ? r.data.message.slice(0, 160) : null,
      at: new Date().toISOString()});
    return r;
  }

  async function setIdentityBaseline() {
    const status = await readStatus();
    if (!status?.ok || !status.player?.identity) throw new Error('oracle-invalid: identity-unexposed');
    baseline.identity = status.player.identity;
    baseline.hp = Number.isFinite(status.player.hp) ? status.player.hp : null;
    baseline.maxHp = Number.isFinite(status.player.maxHp) ? status.player.maxHp : null;
    baseline.at = new Date().toISOString();
    return {...baseline};
  }
  async function waitIdentity(expected, {timeoutMs = 6000, pollMs = 200} = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      try { last = await readStatus(); } catch { last = null; }
      if (last?.ok && last.player?.identity === expected) return {ok: true, status: last};
      await sleep(pollMs);
    }
    return {ok: false, status: last};
  }

  /**
   * PC waitPendingClear after a GM write (identity/heal). Economy rejects TELEPORT
   * with wallet.action_rejected while the transition is still being prepared.
   */
  async function waitEconomyUnlocked({why = 'after-gm'} = {}) {
    if (!qaChannel) throw new Error('env-block: qa-channel-unavailable');
    const pending = await waitPendingClear({
      readStatus: () => readStatus(),
      readHost: async () => projectQaHost(await qaChannel.get('/__qa/host')),
      expectedScene: CITY_LOC_ID,
      record: event => recordEvent(event),
    });
    await recordEvent({event: 'economy-unlocked', why, ok: pending.ok === true,
      reason: pending.reason ?? null, ms: pending.ms ?? null});
    return pending;
  }

  async function restoreIdentityBaseline() {
    if (!baseline.identity || !admin || !qaChannel) return {ok: true, skipped: true, reason: 'no-baseline-or-channel'};
    let current = null;
    try { current = await readStatus(); } catch { current = null; }
    if (current?.ok && current.player?.identity === baseline.identity)
      return {ok: true, already: true, identity: baseline.identity};
    const r = await setIdentity(baseline.identity);
    const waited = await waitIdentity(baseline.identity);
    return {ok: r.ok !== false && waited.ok, identity: waited.status?.player?.identity ?? null, ack: {ok: r.ok, status: r.status, reason: r.reason}};
  }
  async function grantGmWeapon(weaponId = 'dp9_mk1', {timeoutMs = 8000, pollMs = 300} = {}) {
    if (!admin || !account) throw new Error('env-block: admin-unavailable');
    let domBefore = null;
    try { domBefore = await readSceneDom(); } catch { domBefore = null; }
    const slotsBefore = domBefore?.ok ? domBefore.weaponSlots : [];
    if (!slotsBefore.length) return {ok: false, granted: false, reason: 'weapon-slots-unexposed'};
    if (slotsBefore.some(s => !s.empty)) {
      return {ok: true, granted: false, weaponId, reason: 'weapon-already-present',
        slotsBefore: slotsBefore.map(s => ({slot: s.slot, empty: s.empty, locked: s.locked, selected: s.selected}))};
    }
    const ack = await admin.economyGmApply({openid: account.openid, realmId: TARGET_REALM,
      cycleEpoch: result.realm.epoch, command: 'GM_COMMAND_KIND_WEAPON', targetId: weaponId});
    result.gmActions.push({command: 'GM_COMMAND_KIND_WEAPON', params: {target_id: weaponId},
      ok: ack.ok === true, status: ack.status ?? null, reason: ack.reason ?? null, at: new Date().toISOString()});
    if (!ack.ok) return {ok: false, granted: false, weaponId, reason: ack.reason ?? 'gm-weapon-rejected'};
    // ACK is not success: wait for the live DOM weapon slot to become non-empty.
    let visible = false, slotsAfter = [];
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const dom = await readSceneDom();
        slotsAfter = dom.weaponSlots ?? [];
        if (slotsAfter.some(s => !s.empty)) { visible = true; break; }
      } catch { /* transient UI refresh */ }
      await sleep(pollMs);
    }
    const record = {weaponId, granted: true, visible, slotsBefore: slotsBefore.map(s => ({empty: s.empty, locked: s.locked})),
      slotsAfter: slotsAfter.map(s => ({slot: s.slot, empty: s.empty, locked: s.locked, selected: s.selected})),
      ammoNote: 'gmEquipWeapon may top up class ammo (e.g. pistol_ammo_1); matching PC gmRemoveWeapon practice only the GM weapon item is removed (include_equip) to avoid deleting pre-existing ammo'};
    gmState.weapons.push(record);
    await recordEvent({event: 'gm-weapon-grant', weaponId, visible});
    return {ok: visible, ...record, reason: visible ? null : 'gm-weapon-not-visible'};
  }
  async function cleanupGmWeapons() {
    const out = [];
    for (const item of gmState.weapons) {
      if (!item.granted || item.cleaned) continue;
      const ack = await adminSim('REMOVE_ITEM', {item_id: item.weaponId, all: true, include_equip: true});
      let restored = false, slotsAfter = [];
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline) {
        try {
          const dom = await readSceneDom();
          slotsAfter = dom.weaponSlots ?? [];
          if (slotsAfter.length > 0 && slotsAfter.every(s => s.empty === true)) { restored = true; break; }
        } catch { /* retry DOM read */ }
        await sleep(300);
      }
      item.cleaned = true;
      const res = {weaponId: item.weaponId, ack: {ok: ack.ok === true, status: ack.status ?? null, reason: ack.reason ?? null},
        removedVerified: ack.ok === true && restored,
        slotsAfter: slotsAfter.map(s => ({slot: s.slot, empty: s.empty, locked: s.locked}))};
      out.push(res);
      await recordEvent({event: 'gm-weapon-remove', ...res});
      if (!res.removedVerified) cleanupFailures.push(`gm-weapon-remove-unverified:${item.weaponId}`);
    }
    return out;
  }
  async function ensureHealRestored() {
    if (!gmState.hpDirty || !admin) return {ok: true, skipped: true};
    const r = await heal();
    let hpAfter = null;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        const st = await readStatus();
        hpAfter = st?.player?.hp ?? null;
        if (Number.isFinite(hpAfter) && (baseline.maxHp === null || hpAfter >= baseline.maxHp - 0.01)) break;
      } catch { /* retry */ }
      await sleep(200);
    }
    gmState.hpDirty = false;
    return {ok: r.ok !== false && (baseline.maxHp === null || (Number.isFinite(hpAfter) && hpAfter >= baseline.maxHp - 0.01)),
      ack: {ok: r.ok === true, status: r.status ?? null, reason: r.reason ?? null}, hpAfter};
  }

  async function applyGodGuard({why = caseId} = {}) {
    if (!godGuardEnabled) return {ok: true, skipped: true, action: 'hp-exempt'};
    const guard = await beginGodGuard({
      adminSim, readStatus, sleep, why: String(why).slice(0, 40),
    });
    godGuardState = guard;
    result.godGuard = {...(result.godGuard ?? {}), begin: {
      ok: guard.ok === true, action: guard.action ?? null, reason: guard.reason ?? null,
      before: guard.before ?? null, after: guard.after ?? null,
    }};
    await recordEvent({event: 'god-guard-begin', ok: guard.ok === true, action: guard.action ?? null,
      reason: guard.reason ?? null});
    if (!guard.ok) throw new Error(`data-precondition: god-guard-unverified`);
    return guard;
  }

  async function restoreGodGuardIfNeeded() {
    if (!godGuardEnabled || !godGuardState) return {ok: true, skipped: true};
    const restored = await restoreGodGuard({
      adminSim, readStatus, guard: godGuardState, sleep,
    });
    result.godGuard = {...(result.godGuard ?? {}), restore: {
      ok: restored.ok === true, skipped: restored.skipped === true,
      action: restored.action ?? null, reason: restored.reason ?? null, target: restored.target ?? null,
    }};
    await recordEvent({event: 'god-guard-restore', ok: restored.ok === true,
      skipped: restored.skipped === true, reason: restored.reason ?? null});
    if (restored.ok === false && restored.skipped !== true) cleanupFailures.push('god-guard-restore-unverified');
    godGuardState = null;
    return restored;
  }

  /**
   * Evict the current city session via Admin player.scene.evict and close the QA/touch/DOM
   * channels. Used only after all business restore checks have passed, to drop scene-local
   * dynamic leftovers (e.g. a GM-given cargo dropped on the ground) with a fresh pod next entry.
   */
  async function evictCitySession({reason = 'android-test-cleanup'} = {}) {
    if (!admin || !account) return {ok: false, reason: 'admin-unavailable'};
    const cycleEpoch = Number.isInteger(result.realm.epoch) && result.realm.epoch > 0 ? result.realm.epoch : 1;
    const ev = await admin.evictPlayer({openid: account.openid, realmId: TARGET_REALM, cycleEpoch, reason});
    result.gmActions.push({command: 'ADMIN_PLAYER_SCENE_EVICT', params: {reason: String(reason).slice(0, 80)},
      ok: ev.ok === true, status: ev.status ?? null, reason: ev.reason ?? null,
      data: ev.data ?? null, at: new Date().toISOString()});
    let locate = null;
    try { locate = await admin.locatePlayer(account.openid, {realmId: TARGET_REALM, cycleEpoch}); } catch { locate = null; }
    const seated = locate?.ok ? (locate.data?.seated === true) : null;
    await closeTouch();
    await closeSceneDom();
    await closeQa();
    const out = {ok: ev.ok === true && seated === false, evicted: ev.data?.evicted === true,
      mode: ev.data?.mode ?? null, scene: ev.data?.scene ?? null,
      locateOk: locate?.ok === true, seated, reason: ev.reason ?? null};
    result.sessionEviction = out;
    await recordEvent({event: 'admin-evict-session', ...out});
    return out;
  }

  async function closeSceneDom() {
    if (sceneDomSession) { sceneDomSession = null; }
    if (sceneDomForward) {
      try { await sceneDomForward.close(); }
      catch { cleanupFailures.push('scene-dom-forward-close-failed'); }
      sceneDomForward = null;
    }
  }
  async function closeQa() {
    if (qaForward) {
      try { await qaForward.close(); }
      catch { cleanupFailures.push('qa-forward-close-failed'); }
      qaForward = null;
    }
    qaChannel = null;
  }

  async function reopenQa() {
    await closeQa();
    return openQaForward();
  }
  async function waitScene(locId, {realmScene = null, timeoutMs = 90_000, pollMs = 500} = {}) {
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, last = null, lastError = null;
    while (Date.now() < deadline) {
      attempts += 1;
      try {
        last = await readStatus();
        lastError = null;
        if (last?.ok === true && last.scene?.locId === locId
            && (!realmScene || last.connection?.realmScene === realmScene)) {
          return {ok: true, status: last, attempts};
        }
      } catch (error) {
        lastError = String(error?.message ?? error).slice(0, 80);
      }
      if (attempts > 1 && attempts % 8 === 0) {
        try { await reopenQa(); } catch { /* retry QA forward after page hop */ }
      }
      await sleep(pollMs);
    }
    return {ok: false, status: last, attempts, error: lastError};
  }

  async function bindUnityAfterRoute() {
    const handoff = await waitForState({
      label: 'unity-handoff', heartbeatMs: 500, stallMs: 90_000,
      read: async () => ({foreground: readForeground()}),
      evaluate: ({sample}) => {
        const foreground = sample?.foreground ?? 'unknown';
        return {ready: foreground === 'unity', progressKey: foreground, detail: {foreground}};
      },
    });
    result.handoff = {ok: handoff.ok, ready: handoff.ready, stalled: handoff.stalled,
      heartbeats: handoff.heartbeats, elapsedMs: Math.round(handoff.elapsedMs)};
    if (!handoff.ready) throw new Error('env-block: unity-handoff-not-observed');
    setGate('handoff', 'verified');
    device = await bindWalkDevice({adb, serial, packageName});
  }

  async function bootstrap() {
    await writeRecordingGate(null, {loadingHidden: false, host3dWorldReady: false, reason: 'bootstrap'});
    if (!adb || !serial) throw new Error('env-block: device-not-configured');
    const deviceRows = adbText(['devices']);
    const deviceGate = evaluateSingleAuthorizedDevice(deviceRows, serial);
    if (!deviceGate.ok) throw new Error(`env-block: ${deviceGate.reason}`);
    setGate('device', 'verified');
    forwardsBefore = readForwards();
    if (!forwardsBefore.ok) throw new Error(`env-block: ${forwardsBefore.reason}`);
    if (forwardsBefore.rows.length !== 0) throw new Error('env-block: forward-present');
    setGate('forward', 'baseline-zero');
    try { lease = await acquireLease(leaseFile, {runId}); }
    catch (error) {
      const occupied = /lease-occupied/.test(String(error?.message ?? '')) || error?.code === 'EEXIST';
      throw new Error(`env-block: ${occupied ? 'lease-occupied' : 'lease-acquire-failed'}`);
    }
    leaseReleased = false;
    setGate('lease', 'acquired');
    const packageDump = adbText(['shell', 'dumpsys', 'package', packageName], 10000);
    if (!packageDump.includes('versionName=')) throw new Error('env-block: package-not-installed');
    if (!packageDump.includes('QaDiagMainProvider') || !packageDump.includes('QaDiagUnityProvider'))
      throw new Error('env-block: qa-provider-missing');
    setGate('package', 'verified');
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
    if (!adminMe.ok || !adminMe.permissions.includes('scene.sim.apply'))
      throw new Error('env-block: admin-permission-unverified');
    result.admin = {login: 'verified', me: 'verified', permissionsCount: adminMe.permissions.length,
      hasSceneSimApply: true, hasEconomyGmApply: adminMe.permissions.includes('economy.gm.apply')};
    setGate('admin', 'verified');
    setGate('account', 'verified');

    // Debug-only breakpoint resume: if a failed checkpoint exists for this case and the
    // device is still live in Unity at the saved scene, re-attach instead of restarting the
    // shell/direct-city chain. Position/angle restoration happens lazily at the failed step.
    if (debugResumeEnabled) {
      const loaded = await loadCheckpointFile();
      if (loaded.ok) {
        const check = isResumableCheckpoint(loaded.checkpoint, {
          caseId, packageName, accountTag: result.account.tag, realmId: TARGET_REALM,
        });
        if (check.ok) {
          candidateCheckpoint = loaded.checkpoint;
          candidateTarget = check.target;
          const fg = readForeground();
          const attempt = {
            foreground: fg, resumeAt: loaded.checkpoint.resumeAt,
            checkpointUpdatedAt: loaded.checkpoint.updatedAt ?? null,
            resumedFromRunId: loaded.checkpoint.runId ?? null, ok: false, reason: null,
          };
          result.debugResume.attempt = attempt;
          if (fg === 'unity') {
            try {
              await openQaForward();
              let live = null;
              const deadline = Date.now() + 8000;
              do {
                try { live = await readStatus(); } catch { live = null; }
                if (live?.ok === true && live.scene?.locId === check.target.locId && live.connection?.routeReady === true) break;
                await sleep(400);
              } while (Date.now() < deadline);
              const verdict = evaluateResumeLiveStatus(live, check.target);
              let effective = verdict;
              // Debug resume after a completed motel->city product travel: if the step is the
              // self-entering `city-reentry` and live QA already shows city roam with baseline
              // identity, attach in place (the previous attempt already performed the travel).
              if (!verdict.ok && loaded.checkpoint.resumeAt?.stepName === 'city-reentry'
                  && live?.ok === true && live?.scene?.locId === CITY_LOC_ID
                  && live?.connection?.realmScene === CITY_REALM_SCENE
                  && live?.connection?.routeReady === true
                  && live?.connection?.realmId === TARGET_REALM
                  && live?.connection?.accountTag === result.account.tag
                  && live?.player?.present === true && live?.player?.alive === true
                  && live?.player?.identity === loaded.checkpoint.baseline?.identity) {
                const epochLive = Number.isFinite(live.connection.realmEpoch) && live.connection.realmEpoch > 0
                  ? live.connection.realmEpoch
                  : (Number.isFinite(live.connection.wireEpoch) && live.connection.wireEpoch > 0 ? live.connection.wireEpoch : null);
                effective = {ok: epochLive !== null, reasons: epochLive !== null ? [] : ['epoch-unavailable'], epoch: epochLive,
                  evidence: {locId: live.scene.locId, realmScene: live.connection.realmScene, realmId: live.connection.realmId,
                    realmEpoch: live.connection.realmEpoch ?? null, wireEpoch: live.connection.wireEpoch ?? null,
                    routeReady: true, accountMatches: true, resumedAfterTravel: true,
                    player: {x: live.player.x, y: live.player.y, z: live.player.z, identity: live.player.identity, alive: true}}};
                attempt.mode = 'unity-already-in-city-after-travel';
              }
              attempt.liveCheck = effective.evidence;
              if (effective.ok) {
                device = await bindWalkDevice({adb, serial, packageName});
                result.foregroundBefore = 'unity';
                result.shellRecovery = {needed: false, method: 'debug-resume-unity-foreground',
                  foregroundBefore: 'unity', foregroundAfter: 'unity', attempts: 0};
                result.session = {source: 'debug-resume-inherited', status: 'reused', loginRequests: 0,
                  identityStatus: 'verified', loginExecutedBySpec: false, inheritedFromRunId: loaded.checkpoint.runId ?? null};
                result.realm = {realmId: TARGET_REALM, epoch: effective.epoch, how: 'qa-resume',
                  previousEpoch: loaded.checkpoint.epoch ?? null};
                const liveIsCity = live.scene?.locId === CITY_LOC_ID && live.connection?.realmScene === CITY_REALM_SCENE;
                const evalEntry = liveIsCity ? evaluateCityEntry(live, {realmId: TARGET_REALM, cycleEpoch: effective.epoch}) : null;
                result.start = liveIsCity && evalEntry?.ok
                  ? {resumed: true, attempts: 0, elapsedMs: 0, ...evalEntry,
                     baselineIdentity: loaded.checkpoint.baseline?.identity ?? null,
                     inVehicle: live.player?.inVehicle === true}
                  : {resumed: true, locId: live.scene?.locId ?? null, realmScene: live.connection?.realmScene ?? null,
                     realmId: live.connection?.realmId ?? null, realmEpoch: effective.epoch, routeReady: true,
                     player: effective.evidence.player, baselineIdentity: loaded.checkpoint.baseline?.identity ?? null};
                result.entry = {ok: true, stage: 'resumed', reason: null,
                  evidence: {resumed: true, fromRunId: loaded.checkpoint.runId ?? null, route: null,
                    locId: live.scene?.locId ?? null, realmScene: live.connection?.realmScene ?? null}};
                result.handoff = {ok: true, ready: true, resumed: true, elapsedMs: 0};
                result.account.expectedIdentityMatch = 'verified';
                baseline.identity = loaded.checkpoint.baseline.identity;
                baseline.hp = Number.isFinite(loaded.checkpoint.baseline.hp) ? loaded.checkpoint.baseline.hp : null;
                baseline.maxHp = Number.isFinite(loaded.checkpoint.baseline.maxHp) ? loaded.checkpoint.baseline.maxHp : null;
                baseline.at = typeof loaded.checkpoint.baseline.at === 'string' ? loaded.checkpoint.baseline.at : null;
                if (Array.isArray(loaded.checkpoint.gm?.weapons)) {
                  gmState.weapons.push(...loaded.checkpoint.gm.weapons
                    .filter(item => item && item.granted === true && item.cleaned !== true)
                    .map(item => ({...item, cleaned: false})));
                }
                gmState.hpDirty = loaded.checkpoint.gm?.hpDirty === true;
                checkpoint = loaded.checkpoint;
                setGate('device', 'verified'); setGate('forward', 'baseline-zero'); setGate('lease', 'acquired');
                setGate('package', 'verified'); setGate('account', 'verified'); setGate('admin', 'verified');
                setGate('handoff', 'verified');
                const inherited = [];
                for (const gateKey of ['shell', 'environment', 'session']) {
                  if (loaded.checkpoint.entryGates?.[gateKey] === 'verified') {
                    setGate(gateKey, 'verified');
                    inherited.push(gateKey);
                  }
                }
                if (liveIsCity && evalEntry?.ok) {
                  setGate('entry', 'verified');
                  setGate('start', 'verified');
                  for (const gateKey of ['entry', 'start']) {
                    if (loaded.checkpoint.entryGates?.[gateKey] === 'verified') inherited.push(gateKey);
                  }
                } else {
                  for (const gateKey of ['entry', 'start']) {
                    if (loaded.checkpoint.entryGates?.[gateKey] === 'verified') {
                      setGate(gateKey, 'verified');
                      inherited.push(gateKey);
                    }
                  }
                }
                attempt.ok = true;
                debugResumeInfo.used = true;
                debugResumeInfo.resumedAt = loaded.checkpoint.resumeAt;
                debugResumeInfo.resumedFromRunId = loaded.checkpoint.runId ?? null;
                debugResumeInfo.checkpointUpdatedAt = loaded.checkpoint.updatedAt ?? null;
                debugResumeInfo.inheritedGates = [...new Set(inherited)];
                debugResumeInfo.liveCheck = effective.evidence;
                debugResumeInfo.note = attempt.mode === 'unity-already-in-city-after-travel'
                  ? 'debug-only resume attached to live Unity city scene (motel->city travel completed in previous attempt); completed steps and screenshots are carried from the checkpoint with provenance'
                  : 'debug-only resume attached to live Unity scene; completed steps and screenshots are carried from the checkpoint with provenance';
                resumeActive = true;
                setStep('S0', {status: 'executed', resumed: true, authorizedDevices: 1, forwardsBefore: 0,
                  lease: 'acquired', admin: 'verified', shellRecovery: result.shellRecovery, session: result.session.status});
                await recordEvent({
                  event: 'debug-resume-attach', mode: attempt.mode ?? 'unity-foreground', resumedFromRunId: debugResumeInfo.resumedFromRunId,
                  resumeAt: loaded.checkpoint.resumeAt, liveCheck: effective.evidence,
                  inheritedGates: debugResumeInfo.inheritedGates,
                });
                await persist();
                return;
              }
              attempt.reason = verdict.reasons.join(',') || 'live-status-mismatch';
            } catch (error) {
              attempt.reason = sanitizeError(error).message.slice(0, 100);
            }
            await closeQa();
          } else {
            attempt.reason = `foreground-${fg}`;
          }
        } else {
          result.debugResume.attempt = {ok: false, reason: check.reasons.join(',')};
        }
      } else {
        result.debugResume.attempt = {ok: false, reason: loaded.reason};
      }
    }

    const foregroundBefore = readForeground();
    result.foregroundBefore = foregroundBefore;
    if (foregroundBefore !== 'shell') {
      try {
        adbText(['shell', 'am', 'force-stop', packageName], 12000);
        adbText(['shell', 'am', 'start', '--activity-clear-task', `${packageName}/${SHELL_ACTIVITY}`], 12000);
      } catch { throw new Error('env-block: shell-recovery-adb-failed'); }
      let foregroundAfter = readForeground(), attempts = 1;
      const deadline = Date.now() + 30_000;
      while (foregroundAfter !== 'shell' && Date.now() < deadline) { await sleep(500); attempts++; foregroundAfter = readForeground(); }
      result.shellRecovery = {needed: true, method: 'force-stop+am-start--activity-clear-task',
        foregroundBefore, foregroundAfter, attempts};
      if (foregroundAfter !== 'shell') throw new Error('env-block: shell-foreground-recovery-failed');
    } else {
      result.shellRecovery = {needed: false, method: 'already-shell', foregroundBefore, foregroundAfter: 'shell', attempts: 0};
    }
    setGate('shell', 'verified');
    let shellConnectError = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try { shellApp = await connectShell({adb, serial, packageName}); shellConnectError = null; break; }
      catch (error) {
        shellConnectError = error;
        if (!/shell page absent|cdp discovery|shell is not foreground|fetch failed|other side closed|ECONNRESET|ECONNREFUSED/i.test(String(error?.message ?? ''))) break;
        if (attempt === 12) break;
        await sleep(750);
      }
    }
    if (!shellApp) throw shellConnectError ?? new Error('env-block: shell-connect-failed');
    shellClosed = false;
    await verifyBackend(shellApp);
    setGate('environment', 'verified');
    const auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
    if (!auth.ok || !['reused', 'signed-in-api'].includes(auth.status))
      throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    const identity = await readIdentity(shellApp, account.openid);
    if (identity.status !== 'verified') throw new Error(`env-block: session-${identity.status}`);
    result.session = {source: 'framework-precondition', status: auth.status,
      loginRequests: auth.loginRequests ?? 0, identityStatus: identity.status, loginExecutedBySpec: false};
    result.account.expectedIdentityMatch = 'verified';
    setGate('session', 'verified');
    setStep('S0', {status: 'executed', authorizedDevices: 1, forwardsBefore: 0, lease: 'acquired',
      admin: 'verified', shellRecovery: result.shellRecovery, session: result.session.status});
    if (debugResumeEnabled) {
      if (candidateCheckpoint) {
        const cp = candidateCheckpoint;
        const target = candidateTarget;
        const isCity = target.locId === CITY_LOC_ID && target.realmScene === CITY_REALM_SCENE;
        const isMotel = target.locId === MOTEL_LOC_ID && (!target.realmScene || target.realmScene === MOTEL_REALM_SCENE);
        // A step like `city-reentry` restarts the app into the shell and re-enters the city itself,
        // so it does not depend on the previous motel/city scene being live right now.
        const selfEntering = cp.resumeAt?.stepName === 'city-reentry';
        if (selfEntering && !isCity) {
          baseline.identity = cp.baseline.identity;
          baseline.hp = Number.isFinite(cp.baseline.hp) ? cp.baseline.hp : null;
          baseline.maxHp = Number.isFinite(cp.baseline.maxHp) ? cp.baseline.maxHp : null;
          baseline.at = typeof cp.baseline.at === 'string' ? cp.baseline.at : null;
          if (Array.isArray(cp.gm?.weapons)) {
            gmState.weapons.push(...cp.gm.weapons
              .filter(item => item && item.granted === true && item.cleaned !== true)
              .map(item => ({...item, cleaned: false})));
          }
          gmState.hpDirty = cp.gm?.hpDirty === true;
          checkpoint = cp;
          result.realm = {realmId: TARGET_REALM,
            epoch: Number.isInteger(cp.epoch) && cp.epoch > 0 ? cp.epoch : null, how: 'debug-resume-checkpoint'};
          result.entry = {ok: true, stage: 'resumed', reason: null,
            evidence: {resumed: true, fromRunId: cp.runId ?? null, route: null}};
          result.start = {resumed: true, locId: null, realmScene: null, realmId: TARGET_REALM,
            realmEpoch: result.realm.epoch, routeReady: null, player: null,
            baselineIdentity: cp.baseline?.identity ?? null};
          result.handoff = {ok: true, ready: true, resumed: true, elapsedMs: 0};
          const inherited = [];
          for (const gateKey of ['handoff', 'entry', 'start']) {
            if (cp.entryGates?.[gateKey] === 'verified') {
              setGate(gateKey, 'verified');
              inherited.push(gateKey);
            }
          }
          result.debugResume.attempt = {ok: true, mode: 'shell-self-entering-step', foreground: readForeground(),
            resumeAt: cp.resumeAt, checkpointUpdatedAt: cp.updatedAt ?? null, resumedFromRunId: cp.runId ?? null, reason: null};
          debugResumeInfo.used = true;
          debugResumeInfo.resumedAt = cp.resumeAt;
          debugResumeInfo.resumedFromRunId = cp.runId ?? null;
          debugResumeInfo.checkpointUpdatedAt = cp.updatedAt ?? null;
          debugResumeInfo.inheritedGates = inherited;
          debugResumeInfo.liveCheck = {mode: 'shell-self-entering-step', locId: null, note: 'step restarts shell and re-enters city'};
          debugResumeInfo.note = 'debug-only resume activated for self-entering step (city-reentry); completed steps and screenshots are carried from the checkpoint with provenance';
          resumeActive = true;
          await recordEvent({event: 'debug-resume-attach', mode: 'shell-self-entering-step',
            resumedFromRunId: cp.runId ?? null, resumeAt: cp.resumeAt, inheritedGates: inherited});
          await persist();
          return;
        }
        if (isCity) {
          // Shell+session are freshly verified: let enterCity() re-enter the city and then activate
          // the checkpoint so completed steps are skipped and the failed step restores saved state.
          pendingResumeCheckpoint = cp;
          result.debugResume.attempt = {ok: true, mode: 'shell-reentry-city', foreground: readForeground(),
            resumeAt: cp.resumeAt, checkpointUpdatedAt: cp.updatedAt ?? null, resumedFromRunId: cp.runId ?? null, reason: null};
        } else if (isMotel) {
          let entered = null;
          try {
            if (shellApp) {
              try { await shellApp.close(); } catch { cleanupFailures.push('shell-close-failed'); }
              shellApp = null;
              shellClosed = true;
            }
            entered = await enterMotelFromShell();
          } catch (error) {
            result.debugResume.attempt = {ok: false, mode: 'shell-reentry-motel', reason: sanitizeError(error).message.slice(0, 120)};
            throw error;
          }
          const live = entered.status;
          const verdict = evaluateResumeLiveStatus(live, target);
          if (!verdict.ok) throw new Error(`data-precondition: debug-resume-motel-${verdict.reasons[0] ?? 'mismatch'}`);
          device = await bindWalkDevice({adb, serial, packageName});
          baseline.identity = cp.baseline.identity;
          baseline.hp = Number.isFinite(cp.baseline.hp) ? cp.baseline.hp : null;
          baseline.maxHp = Number.isFinite(cp.baseline.maxHp) ? cp.baseline.maxHp : null;
          baseline.at = typeof cp.baseline.at === 'string' ? cp.baseline.at : null;
          if (Array.isArray(cp.gm?.weapons)) {
            gmState.weapons.push(...cp.gm.weapons
              .filter(item => item && item.granted === true && item.cleaned !== true)
              .map(item => ({...item, cleaned: false})));
          }
          gmState.hpDirty = cp.gm?.hpDirty === true;
          checkpoint = cp;
          result.start = {resumed: true, locId: live.scene?.locId ?? null, realmScene: live.connection?.realmScene ?? null,
            realmId: live.connection?.realmId ?? null, realmEpoch: verdict.epoch, routeReady: true,
            player: verdict.evidence.player, baselineIdentity: cp.baseline?.identity ?? null};
          result.entry = {ok: true, stage: 'resumed', reason: null,
            evidence: {resumed: true, fromRunId: cp.runId ?? null, route: null,
              locId: live.scene?.locId ?? null, realmScene: live.connection?.realmScene ?? null}};
          result.debugResume.attempt = {ok: true, mode: 'shell-reentry-motel', foreground: 'shell',
            resumeAt: cp.resumeAt, checkpointUpdatedAt: cp.updatedAt ?? null, resumedFromRunId: cp.runId ?? null,
            reason: null, liveCheck: verdict.evidence};
          debugResumeInfo.used = true;
          debugResumeInfo.resumedAt = cp.resumeAt;
          debugResumeInfo.resumedFromRunId = cp.runId ?? null;
          debugResumeInfo.checkpointUpdatedAt = cp.updatedAt ?? null;
          debugResumeInfo.liveCheck = verdict.evidence;
          debugResumeInfo.inheritedGates = [];
          debugResumeInfo.note = 'debug-only resume re-entered motel from shell; completed steps and screenshots are carried from the checkpoint with provenance';
          resumeActive = true;
          await recordEvent({event: 'debug-resume-attach', mode: 'shell-reentry-motel',
            resumedFromRunId: cp.runId ?? null, resumeAt: cp.resumeAt, liveCheck: verdict.evidence});
          await persist();
          return;
        }
      }
      if (!pendingResumeCheckpoint) {
        checkpoint = freshCheckpoint();
        await saveCheckpoint();
      }
    }
    await persist();
  }

  async function enterCity({stepId = 'S1', stepName = 'city-entry'} = {}) {
    if (resumeActive) {
      await recordEvent({event: 'debug-resume-skip-entry', resumeAt: debugResumeInfo.resumedAt,
        locId: result.start?.locId ?? result.start?.evidence?.locId ?? null});
      return {resumed: true, epoch: result.realm.epoch, evalEntry: null, ready: null};
    }
    if (!shellApp) throw new Error('env-block: shell-app-unavailable');
    const pre = await normalizeRealmFromShell(shellApp, account, {targetRealm: TARGET_REALM});
    const epoch = Number(pre?.epoch) || 0;
    if (!pre?.ok || !epoch) throw new Error('env-block: authoritative-epoch-unavailable');
    result.realm = {realmId: TARGET_REALM, epoch, how: pre.how};
    const resumeHop = result.shellRecovery?.needed === true ? false : true;
    const entry = await enterCityDirectly({app: shellApp, account, targetRealm: TARGET_REALM, resume: resumeHop});
    result.entry = entry;
    if (!entry.ok) throw new Error(entry.reason);
    result.realm.epoch = entry.epoch;
    setGate('entry', 'verified');
    try { await shellApp.close(); } catch { cleanupFailures.push('shell-close-failed'); }
    shellApp = null; shellClosed = true;
    await bindUnityAfterRoute();
    let channel = await openQaForward();
    let ready;
    try {
      ready = await waitCityQaReady(channel);
    } catch (error) {
      const msg = String(error?.message ?? '');
      if (/city-qa-landed-motel|city-qa-not-ready-motel/.test(msg)) {
        await recordEvent({event: 'city-entry-motel-fallback', reason: msg.slice(0, 80)});
        const travel = await travelMotelToCity({stepName: 'city-entry-from-motel'});
        if (!travel?.ok) throw new Error('data-precondition: motel-to-city-unverified');
        ready = {qa: travel.status, attempts: travel.attempts ?? 0, elapsedMs: 0, via: travel.mode ?? 'motel-travel'};
        channel = await openQaForward();
      } else if (/city-qa-landed-map/.test(msg)) {
        await recordEvent({event: 'city-entry-map-fallback', reason: msg.slice(0, 80)});
        const recovered = await reenterCity({stepName: 'city-entry-from-map', freshLogin: false, resume: false});
        ready = recovered.ready;
        channel = await openQaForward();
      } else {
        throw error;
      }
    }
    // PC three-stage entry: travel/enterCity -> waitSceneReady -> waitPendingClear,
    // then business actions. Economy rejects GM/TP while the transition is
    // still being prepared (err_20011 wallet.action_rejected).
    const pending = await waitPendingClear({
      readStatus: () => readStatus(),
      readHost: async () => projectQaHost(await channel.get('/__qa/host')),
      expectedScene: CITY_LOC_ID,
      record: event => recordEvent(event),
    });
    if (!pending.ok) throw new Error(`data-precondition: economy-action-locked:${pending.reason}`);
    const detained = await waitIfDetained({why: 'city-entry'});
    if (!detained.ok) throw new Error(`data-precondition:${detentionBlock ?? detained.reason}`);
    const evalEntry = evaluateCityEntry(ready.qa, {realmId: TARGET_REALM, cycleEpoch: entry.epoch});
    result.start = {attempts: ready.attempts, elapsedMs: ready.elapsedMs, ...evalEntry,
      baselineIdentity: ready.qa.player?.identity ?? null, inVehicle: ready.qa.player?.inVehicle === true};
    if (!evalEntry.ok) throw new Error(`data-precondition: city-start-${evalEntry.reasons[0]}`);
    setGate('start', 'verified');
    if (!baseline.identity) await setIdentityBaseline();
    await applyGodGuard({why: `${caseId}-enter-city`});
    setStep(stepId, {id: stepId, name: stepName, status: 'executed',
      locId: evalEntry.evidence.locId, realmScene: evalEntry.evidence.realmScene,
      player: evalEntry.evidence.player, attempts: ready.attempts});
    if (pendingResumeCheckpoint) {
      const cp = pendingResumeCheckpoint;
      pendingResumeCheckpoint = null;
      baseline.identity = cp.baseline.identity;
      baseline.hp = Number.isFinite(cp.baseline.hp) ? cp.baseline.hp : null;
      baseline.maxHp = Number.isFinite(cp.baseline.maxHp) ? cp.baseline.maxHp : null;
      baseline.at = typeof cp.baseline.at === 'string' ? cp.baseline.at : null;
      if (Array.isArray(cp.gm?.weapons)) {
        gmState.weapons.push(...cp.gm.weapons
          .filter(item => item && item.granted === true && item.cleaned !== true)
          .map(item => ({...item, cleaned: false})));
      }
      gmState.hpDirty = cp.gm?.hpDirty === true;
      checkpoint = cp;
      checkpoint.entryGates = {...result.gates};
      resumeActive = true;
      debugResumeInfo.used = true;
      debugResumeInfo.resumedAt = cp.resumeAt;
      debugResumeInfo.resumedFromRunId = cp.runId ?? null;
      debugResumeInfo.checkpointUpdatedAt = cp.updatedAt ?? null;
      debugResumeInfo.liveCheck = {mode: 'shell-reentry-city', locId: evalEntry.evidence.locId,
        realmScene: evalEntry.evidence.realmScene, routeReady: evalEntry.evidence.routeReady,
        player: evalEntry.evidence.player};
      debugResumeInfo.inheritedGates = [];
      debugResumeInfo.note = 'debug-only resume re-entered city from shell; completed steps and screenshots are carried from the checkpoint with provenance';
      result.debugResume.attempt = {...(result.debugResume.attempt ?? {}), ok: true, mode: 'shell-reentry-city'};
      await recordEvent({event: 'debug-resume-activate', mode: 'shell-reentry-city',
        resumedFromRunId: cp.runId ?? null, resumeAt: cp.resumeAt});
    }
    if (debugResumeEnabled && checkpoint) {
      checkpoint.entryGates = {...result.gates};
      await saveCheckpoint();
    }
    await persist();
    return {evalEntry, ready, epoch: entry.epoch};
  }

  /** Restart from Unity back to shell and direct-enter Miami again (next-city check). */
  async function reenterCity({stepId = null, stepName = 'city-reentry', freshLogin = false, resume = false} = {}) {
    await closeSceneDom();
    await closeTouch();
    await closeQa();
    try {
      adbText(['shell', 'am', 'force-stop', packageName], 12000);
      adbText(['shell', 'am', 'start', '--activity-clear-task', `${packageName}/${SHELL_ACTIVITY}`], 12000);
    } catch { throw new Error('env-block: shell-recovery-adb-failed'); }
    let foregroundAfter = readForeground();
    const fgDeadline = Date.now() + 30_000;
    while (foregroundAfter !== 'shell' && Date.now() < fgDeadline) { await sleep(500); foregroundAfter = readForeground(); }
    if (foregroundAfter !== 'shell') throw new Error('env-block: shell-foreground-recovery-failed');
    let app = null, connectError = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try { app = await connectShell({adb, serial, packageName}); connectError = null; break; }
      catch (error) {
        connectError = error;
        if (!/shell page absent|cdp discovery|shell is not foreground|fetch failed|other side closed|ECONNRESET|ECONNREFUSED/i.test(String(error?.message ?? ''))) break;
        await sleep(750);
      }
    }
    if (!app) throw connectError ?? new Error('env-block: shell-connect-failed');
    shellApp = app; shellClosed = false;
    await verifyBackend(shellApp);
    let auth;
    if (freshLogin) {
      const signedOut = await signOutRealmViaShell(shellApp, account).catch(error => (
        {status: 'failed', reason: String(error?.message ?? error).slice(0, 80)}));
      await recordEvent({event: 'city-session-sign-out', status: signedOut.status ?? null,
        reason: signedOut.reason ?? null});
      if (result.citySessionRenew) result.citySessionRenew.signOut = {status: signedOut.status, reason: signedOut.reason ?? null};
      auth = await loginViaApi(shellApp, account);
      if (auth.status !== 'signed-in-api')
        throw new Error(`env-block: fresh-login-${auth.status ?? 'unverified'}`);
      if (result.citySessionRenew) result.citySessionRenew.login = {status: auth.status};
    } else {
      auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
      if (!auth.ok) throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    }
    const identity = await readIdentity(shellApp, account.openid);
    if (identity.status !== 'verified') throw new Error('env-block: session-unverified');
    const pre = await normalizeRealmFromShell(shellApp, account, {targetRealm: TARGET_REALM});
    const epoch = Number(pre?.epoch) || 0;
    if (!pre?.ok || !epoch) throw new Error('env-block: authoritative-epoch-unavailable');
    const entry = await enterCityDirectly({app: shellApp, account, targetRealm: TARGET_REALM, resume});
    if (!entry.ok) throw new Error(entry.reason);
    result.reentry = {entry, epoch: entry.epoch};
    result.realm.epoch = entry.epoch;
    try { await shellApp.close(); } catch { cleanupFailures.push('shell-close-failed'); }
    shellApp = null; shellClosed = true;
    await bindUnityAfterRoute();
    const channel = await openQaForward();
    let ready;
    try {
      ready = await waitCityQaReady(channel);
    } catch (error) {
      if (!/city-qa-landed-motel|city-qa-not-ready-motel/.test(String(error?.message ?? ''))) throw error;
      await recordEvent({event: 'city-reentry-motel-fallback', reason: String(error.message).slice(0, 80)});
      const travel = await travelMotelToCity({stepName: 'city-reentry-from-motel'});
      if (!travel?.ok) throw new Error('data-precondition: motel-to-city-unverified');
      ready = {qa: travel.status, attempts: travel.attempts ?? 0, elapsedMs: 0};
    }
    // PC three-stage entry: travel/enterCity -> waitSceneReady -> waitPendingClear,
    // then business actions. Economy rejects GM/TP while the transition is
    // still being prepared (err_20011 wallet.action_rejected).
    const pending = await waitPendingClear({
      readStatus: () => readStatus(),
      readHost: async () => projectQaHost(await channel.get('/__qa/host')),
      expectedScene: CITY_LOC_ID,
      record: event => recordEvent(event),
    });
    if (!pending.ok) throw new Error(`data-precondition: economy-action-locked:${pending.reason}`);
    const detained = await waitIfDetained({why: 'city-reentry'});
    if (!detained.ok) throw new Error(`data-precondition:${detentionBlock ?? detained.reason}`);
    const evalEntry = evaluateCityEntry(ready.qa, {realmId: TARGET_REALM, cycleEpoch: entry.epoch});
    if (!evalEntry.ok) throw new Error(`data-precondition: city-reentry-${evalEntry.reasons[0]}`);
    result.reentry.eval = evalEntry;
    await applyGodGuard({why: `${caseId}-reenter-city`});
    if (stepId) setStep(stepId, {id: stepId, name: stepName, status: 'executed',
      locId: evalEntry.evidence.locId, player: evalEntry.evidence.player});
    detentionBlock = null;
    await persist();
    return {evalEntry, ready, epoch: entry.epoch};
  }

  /**
   * One-shot Admin evict + shell direct-enter Miami (new hosted seat).
   * Authorized recovery when scene.sim TELEPORT is rejected on the current seat;
   * does not loop. PC analogue: leaveScene + travel.go (`reenterSceneForClaim`).
   */
  async function renewCitySession({why = 'sim-reject'} = {}) {
    if (result.citySessionRenew?.attempted === true)
      return {ok: false, reason: 'city-session-renew-already-used', ...result.citySessionRenew};
    result.citySessionRenew = {attempted: true, why: String(why).slice(0, 80), at: new Date().toISOString()};
    detentionBlock = null;
    await recordEvent({event: 'city-session-renew', why: result.citySessionRenew.why});
    // Android Admin 账号对本环境 `player.scene.evict` 为 permission_denied（run i 实测）。
    // 离场改走产品路径：force-stop 回壳 + enterCityDirectly 新席，对齐 PC leave+travel.go。
    result.citySessionRenew.evict = {ok: false, skipped: true, reason: 'evict-permission-unavailable'};
    const back = await reenterCity({stepName: 'city-session-renew', freshLogin: true});
    result.citySessionRenew.ok = true;
    result.citySessionRenew.epoch = back.epoch ?? result.realm.epoch;
    await persist();
    return {ok: true, epoch: result.citySessionRenew.epoch, evict: result.citySessionRenew.evict};
  }

  /**
   * From a foreground shell (e.g. after city evacuation returns to the global map)
   * navigate the tavern resume route (realm-scene=tavern -> motel) and wait for the
   * motel QA oracle. Closes the shell and binds the new Unity process.
   */
  async function enterMotelFromShell({timeoutMs = 120000} = {}) {
    await closeSceneDom();
    await closeTouch();
    await closeQa();
    let fg = readForeground();
    const fgDeadline = Date.now() + 30_000;
    while (fg !== 'shell' && Date.now() < fgDeadline) { await sleep(500); fg = readForeground(); }
    if (fg !== 'shell') throw new Error('env-block: shell-foreground-recovery-failed');
    let app = null, connectError = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try { app = await connectShell({adb, serial, packageName}); connectError = null; break; }
      catch (error) {
        connectError = error;
        if (!/shell page absent|cdp discovery|shell is not foreground|fetch failed|other side closed|ECONNRESET|ECONNREFUSED/i.test(String(error?.message ?? ''))) break;
        await sleep(750);
      }
    }
    if (!app) throw connectError ?? new Error('env-block: shell-connect-failed');
    shellApp = app;
    shellClosed = false;
    await verifyBackend(shellApp);
    const auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
    if (!auth.ok) throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    const identity = await readIdentity(shellApp, account.openid);
    if (identity.status !== 'verified') throw new Error('env-block: session-unverified');
    // Player hop: keep the live session (no logout). Cross-scene must not carry
    // city `resume=1`; tavern route with resume:false is the product map tap.
    const entry = await enterMotelDirectly({app: shellApp, account, targetRealm: TARGET_REALM,
      resume: false, freshLogin: false});
    result.motelEntry = entry;
    await recordEvent({
      event: 'motel-shell-entry', ok: entry.ok === true, stage: entry.stage ?? null,
      auth: entry.evidence?.auth ?? null, signOut: entry.evidence?.signOut ?? 'none',
      resume: false, how: entry.evidence?.realm?.how ?? null, epoch: entry.epoch ?? null,
    });
    if (!entry.ok) throw new Error(entry.reason);
    result.realm = {realmId: TARGET_REALM, epoch: entry.epoch, how: 'shell-tavern-route'};
    try { await shellApp.close(); } catch { cleanupFailures.push('shell-close-failed'); }
    shellApp = null;
    shellClosed = true;
    await bindUnityAfterRoute();
    await openQaForward();
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, last = null, cityHits = 0;
    while (Date.now() < deadline) {
      attempts += 1;
      try {
        last = await readStatus();
        if (last?.ok === true && last.scene?.locId === MOTEL_LOC_ID
            && last.connection?.routeReady === true
            && last.connection?.realmScene === MOTEL_REALM_SCENE) {
          const load = await waitMotelQaReady({timeoutMs: Math.max(2000, deadline - Date.now())});
          if (load.ok) {
            const ready = await readStatus().catch(() => last);
            return {ok: true, status: ready, attempts, entry, epoch: entry.epoch, loadGate: load.evidence};
          }
          if (Date.now() >= deadline) throw new Error('data-precondition: motel-qa-not-ready');
        }
        // Still on the old city seat: fail fast instead of waiting 120s.
        cityHits = last?.ok === true && last.scene?.locId === CITY_LOC_ID
          && last.connection?.realmScene === CITY_REALM_SCENE ? cityHits + 1 : 0;
        if (cityHits >= 3) throw new Error('data-precondition: motel-seated-elsewhere');
      } catch (error) {
        if (/motel-seated-elsewhere/.test(String(error?.message ?? ''))) throw error;
      }
      if (attempts > 1 && attempts % 8 === 0) {
        try { await reopenQa(); } catch { /* retry QA forward after page hop */ }
      }
      await sleep(500);
    }
    throw new Error('data-precondition: motel-qa-not-ready');
  }

  /**
   * Wait for city evacuation arrival: either the product transitions directly to
   * the motel QA scene, or Unity hands back to the foreground shell (global map),
   * in which case the tavern resume route is used to enter Flamingo Cay (motel).
   */
  async function waitEvacuationArrival({timeoutMs = 120000} = {}) {
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, lastStatus = null, lastForeground = null, lastError = null, shellSeen = 0;
    while (Date.now() < deadline) {
      attempts += 1;
      try { lastStatus = await readStatus(); lastError = null; } catch (error) {
        lastStatus = null;
        lastError = sanitizeError(error).message.slice(0, 100);
        await writeRecordingGate(null, {loadingHidden: false, host3dWorldReady: false, reason: 'evacuation-qa-unavailable'});
      }
      if (lastStatus?.ok === true && lastStatus.scene?.locId === MOTEL_LOC_ID
          && lastStatus.connection?.routeReady === true
          && lastStatus.connection?.realmScene === MOTEL_REALM_SCENE) {
        const load = await waitMotelQaReady({timeoutMs: Math.max(2000, deadline - Date.now())});
        if (load.ok) {
          const ready = await readStatus().catch(() => lastStatus);
          return {ok: true, mode: 'qa-direct', status: ready, attempts,
            foreground: lastForeground ?? readForeground(), loadGate: load.evidence};
        }
        return {ok: false, mode: 'qa-direct-loading', status: lastStatus, attempts,
          foreground: lastForeground ?? readForeground(), error: load.reason ?? 'scene-load-not-ready'};
      }
      lastForeground = readForeground();
      shellSeen = lastForeground === 'shell' ? shellSeen + 1 : 0;
      if (shellSeen >= 2) {
        try {
          const entered = await enterMotelFromShell({timeoutMs: Math.max(15000, deadline - Date.now())});
          return {ok: true, mode: 'shell-tavern-route', status: entered.status,
            attempts: attempts + entered.attempts, entry: entered.entry, foreground: 'unity'};
        } catch (error) {
          return {ok: false, mode: 'shell-tavern-route', status: lastStatus, attempts,
            foreground: lastForeground, error: sanitizeError(error).message.slice(0, 120)};
        }
      }
      await sleep(500);
    }
    return {ok: false, mode: 'timeout', status: lastStatus, attempts, foreground: lastForeground, error: lastError};
  }

  /**
   * From a foreground shell (after a product pageHop returns to the global map),
   * direct-enter the city via the hybrid city resume route and wait for city QA.
   */
  async function enterCityFromShell({timeoutMs = 120000} = {}) {
    await closeSceneDom();
    await closeTouch();
    await closeQa();
    let fg = readForeground();
    const fgDeadline = Date.now() + 30000;
    while (fg !== 'shell' && Date.now() < fgDeadline) { await sleep(500); fg = readForeground(); }
    if (fg !== 'shell') throw new Error('env-block: shell-foreground-recovery-failed');
    let app = null, connectError = null;
    for (let attempt = 1; attempt <= 12; attempt++) {
      try { app = await connectShell({adb, serial, packageName}); connectError = null; break; }
      catch (error) {
        connectError = error;
        if (!/shell page absent|cdp discovery|shell is not foreground|fetch failed|other side closed|ECONNRESET|ECONNREFUSED/i.test(String(error?.message ?? ''))) break;
        await sleep(750);
      }
    }
    if (!app) throw connectError ?? new Error('env-block: shell-connect-failed');
    shellApp = app;
    shellClosed = false;
    await verifyBackend(shellApp);
    const auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
    if (!auth.ok) throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    const identity = await readIdentity(shellApp, account.openid);
    if (identity.status !== 'verified') throw new Error('env-block: session-unverified');
    const pre = await normalizeRealmFromShell(shellApp, account, {targetRealm: TARGET_REALM});
    const epochPre = Number(pre?.epoch) || 0;
    if (!pre?.ok || !epochPre) throw new Error('env-block: authoritative-epoch-unavailable');
    const entry = await enterCityDirectly({app: shellApp, account, targetRealm: TARGET_REALM});
    if (!entry.ok) throw new Error(entry.reason);
    result.reentry = {...(result.reentry ?? {}), entry, epoch: entry.epoch};
    result.realm.epoch = entry.epoch;
    try { await shellApp.close(); } catch { cleanupFailures.push('shell-close-failed'); }
    shellApp = null;
    shellClosed = true;
    await bindUnityAfterRoute();
    await openQaForward();
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, last = null;
    while (Date.now() < deadline) {
      attempts += 1;
      try {
        last = await readStatus();
        if (last?.ok === true && last.scene?.locId === CITY_LOC_ID
            && last.connection?.routeReady === true
            && last.connection?.realmScene === CITY_REALM_SCENE) break;
      } catch { /* transient while Unity scene loads */ }
      if (attempts > 1 && attempts % 8 === 0) {
        try { await reopenQa(); } catch { /* retry QA forward after page hop */ }
      }
      await sleep(500);
    }
    const evalEntry = last?.ok === true ? evaluateCityEntry(last, {realmId: TARGET_REALM, cycleEpoch: entry.epoch}) : null;
    if (!evalEntry?.ok) {
      const loc = last?.scene?.locId ? `-${String(last.scene.locId).replace(/[^a-z0-9]/gi, '-').toLowerCase()}` : '';
      throw new Error(`data-precondition: city-reentry-qa-not-ready${loc}`);
    }
    await applyGodGuard({why: `${caseId}-enter-city-from-shell`});
    return {ok: true, status: last, evalEntry, entry, attempts, epoch: entry.epoch};
  }

  /** Wait for tavern->city arrival: product pageHop may land directly in city QA or return to shell first. */
  async function waitCityArrivalAfterTravel({timeoutMs = 120000} = {}) {
    const deadline = Date.now() + timeoutMs;
    let attempts = 0, lastStatus = null, lastForeground = null, lastError = null, shellSeen = 0;
    while (Date.now() < deadline) {
      attempts += 1;
      try { lastStatus = await readStatus(); lastError = null; } catch (error) {
        lastStatus = null;
        lastError = sanitizeError(error).message.slice(0, 100);
      }
      if (lastStatus?.ok === true && lastStatus.scene?.locId === CITY_LOC_ID
          && lastStatus.connection?.routeReady === true
          && lastStatus.connection?.realmScene === CITY_REALM_SCENE) {
        return {ok: true, mode: 'qa-direct', status: lastStatus, attempts,
          foreground: lastForeground ?? readForeground()};
      }
      lastForeground = readForeground();
      shellSeen = lastForeground === 'shell' ? shellSeen + 1 : 0;
      if (shellSeen >= 2) {
        try {
          const entered = await enterCityFromShell({timeoutMs: Math.max(15000, deadline - Date.now())});
          return {ok: true, mode: 'shell-city-route', status: entered.status,
            attempts: attempts + entered.attempts, entry: entered.entry, foreground: 'unity'};
        } catch (error) {
          return {ok: false, mode: 'shell-city-route', status: lastStatus, attempts,
            foreground: lastForeground, error: sanitizeError(error).message.slice(0, 120)};
        }
      }
      await sleep(500);
    }
    return {ok: false, mode: 'timeout', status: lastStatus, attempts, foreground: lastForeground, error: lastError};
  }

  /**
   * Travel from Flamingo Cay (motel) back to Miami city using the product exit menu:
   * exit_w -> option `roam` (前往迈阿密海滨特区) hold 1.5s -> travel.go -> pageHop city.
   * If the device is not live in motel Unity (e.g. debug resume from shell), enters motel
   * via the tavern resume route first.
   */
  async function travelMotelToCity({stepId = null, stepName = 'city-reentry'} = {}) {
    let status = null;
    try { status = await readStatus(); } catch { status = null; }
    // Debug-resume shortcut: the previous attempt already completed the real motel->city
    // travel (hold exit_w/roam -> pageHop); live QA confirms city roam + baseline identity.
    if (resumeActive && status?.ok === true && status.scene?.locId === CITY_LOC_ID
        && status.connection?.realmScene === CITY_REALM_SCENE && status.connection?.routeReady === true
        && status.player?.identity === baseline.identity) {
      result.reentry = {
        ...(result.reentry ?? {}),
        arrival: {ok: true, mode: 'already-in-city-after-travel', locId: CITY_LOC_ID,
          realmScene: status.connection.realmScene, epoch: status.connection.realmEpoch ?? null,
          note: 'debug-resume: real motel->city travel completed in previous attempt; live QA confirms city roam with baseline identity'},
      };
      if (stepId) setStep(stepId, {id: stepId, name: stepName, status: 'executed',
        locId: CITY_LOC_ID, arrival: 'already-in-city-after-travel', resumed: true});
      await recordEvent({event: 'debug-resume-already-in-city', stepId, stepName,
        locId: CITY_LOC_ID, identity: status.player?.identity ?? null});
      await persist();
      return {ok: true, mode: 'already-in-city-after-travel', status, attempts: 0, foreground: 'unity'};
    }
    if (!(status?.ok === true && status.scene?.locId === MOTEL_LOC_ID)) {
      const fg = readForeground();
      if (fg === 'unity') {
        throw new Error(`data-precondition: motel-not-current-scene-${String(status?.scene?.locId ?? 'unknown').replace(/[^a-z0-9]/gi, '-').toLowerCase()}`);
      }
      await enterMotelFromShell();
      status = await readStatus();
      if (!(status?.ok === true && status.scene?.locId === MOTEL_LOC_ID))
        throw new Error('data-precondition: motel-entry-not-live');
    }
    const entities = await readEntities('?includeInteractables=true&includeContainers=true&limit=16&kind=exit');
    if (entities.ok !== true) throw new Error('oracle-invalid: qa-entities-unexposed');
    const exits = selectResourceTargets(entities, {kinds: ['exit']});
    const exit = exits.find(item => item.id === 'exit_w') ?? exits[0] ?? null;
    if (!exit) throw new Error('data-precondition: motel-exit-resource-unavailable');
    const tp = await runResourceTp({
      targetId: exit.id,
      readStatus: () => readStatus(),
      readStand: id => readStand(id),
      teleport: point => teleport(point),
      alignFacing: args => alignFacing(args),
      readUi: () => readUi(),
      expectedScene: MOTEL_LOC_ID,
      onPanelOpen: () => dismissBlockingPanels(),
      record: event => recordEvent(event),
    });
    if (!tp.ok) throw new Error(`data-precondition: motel-exit-${tp.reason}`);
    const ui = await readUi();
    const menu = ui?.hudMenu ?? null;
    const option = (menu?.options ?? []).find(o => o.id === 'roam' && !o.blocked && o.missingTool !== true) ?? null;
    if (!menu || menu.id !== `inter:${exit.id}` || !option)
      throw new Error('data-precondition: motel-roam-option-unavailable');
    const holdRes = await holdSceneInteract('roam', 3000, {menuId: menu.id});
    await closeTouch();
    await closeSceneDom();
    const arrival = await waitCityArrivalAfterTravel({timeoutMs: 120000});
    result.reentry = {
      ...(result.reentry ?? {}),
      motelExit: {id: exit.id, menuId: menu.id, optionId: option.id, hold: option.hold === true,
        plan: tp.plan ?? null, landing: tp.landing?.evidence ?? null,
        face: tp.face?.evidence?.final ?? null},
      hold: {x: holdRes.x, y: holdRes.y, durationMs: holdRes.durationMs,
        delivered: holdRes.delivered === true, released: holdRes.released === true},
      arrival: arrival.ok
        ? {ok: true, mode: arrival.mode, attempts: arrival.attempts,
           locId: arrival.status?.scene?.locId ?? null,
           realmScene: arrival.status?.connection?.realmScene ?? null,
           epoch: arrival.status?.connection?.realmEpoch ?? null}
        : {ok: false, mode: arrival.mode, attempts: arrival.attempts,
           error: arrival.error ?? null, foreground: arrival.foreground ?? null},
    };
    if (!arrival.ok) throw new Error('data-precondition: city-reentry-arrival-unverified');
    if (Number.isFinite(arrival.status?.connection?.realmEpoch) && arrival.status.connection.realmEpoch > 0)
      result.realm.epoch = arrival.status.connection.realmEpoch;
    if (stepId) setStep(stepId, {id: stepId, name: stepName, status: 'executed',
      locId: arrival.status?.scene?.locId ?? null, arrival: result.reentry.arrival.mode, exitId: exit.id});
    await persist();
    return arrival;
  }

  async function alignFacing({targetId, target, facePoint = null, expectedScene = 'roam'} = {}) {
    if (!target || ![target.x, target.z].every(Number.isFinite)) return {ok: false, status: 'env-block', reason: 'face-target-invalid'};
    try { await dismissBlockingPanels(); } catch { /* best-effort unblock */ }
    const touchHandle = await ensureTouch();
    const display = requireDisplay();
    const events = [];
    try {
      const face = await alignTargetFacing({
        read: async () => {
          const s = await readStatus();
          return {
            ok: s?.ok === true && s.scene?.locId === expectedScene,
            scene: {locId: s?.scene?.locId ?? null},
            connection: {routeReady: s?.connection?.routeReady === true},
            player: {x: s?.player?.x, z: s?.player?.z, camYaw: s?.player?.camYaw, charYaw: s?.player?.charYaw},
            target: {id: targetId, x: target.x, z: target.z},
          };
        },
        touch: {
          drag: async (spec, opts) => {
            events.push({event: 'face-drag-request', spec});
            result.touchRequests += 1;
            return touchHandle.drag(spec, opts);
          },
          release: async () => touchHandle.release(),
        },
        targetId, screen: {widthPx: display.w, heightPx: display.h},
        // Center-upper screen stays clear of touch controls and scene-interact rows (e.g. exit row at 0.61W..0.68W).
        dragPoint: {x: Math.round(display.w * 0.5), y: Math.round(display.h * 0.45)},
        record: async e => events.push(e),
      });
      return {...face, events, facePoint: facePoint ?? {x: target.x, z: target.z}};
    } catch (error) {
      return {ok: false, status: 'data-precondition', reason: String(error?.message ?? error).slice(0, 120), evidence: {events}};
    }
  }

  async function waitFor(check, {timeoutMs = 5000, pollMs = 150, label = 'wait'} = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = null, samples = 0, lastError = null;
    do {
      samples += 1;
      try { last = await check(); lastError = null; }
      catch (error) { last = null; lastError = String(error?.message ?? error).slice(0, 100); }
      if (last && last.ok === true) return {ok: true, status: last, samples, label};
      await sleep(pollMs);
    } while (Date.now() < deadline);
    return {ok: false, status: last, samples, label, error: lastError};
  }

  function registerCleanupHook(fn) {
    if (typeof fn === 'function') cleanupHooks.push(fn);
  }
  function setStageError(error) {
    stageError = error;
    const classified = classifyStageError(error);
    result.status = classified.status;
    result.reason = classified.reason;
  }

  async function runBusinessCleanup() {
    const out = {hooks: [], weapons: null, identity: null, heal: null};
    for (const hook of cleanupHooks.reverse()) {
      try {
        const res = await hook();
        const ok = !(res && typeof res === 'object' && res.ok === false);
        out.hooks.push({ok, result: res ?? null});
        if (!ok) cleanupFailures.push('cleanup-hook-unverified');
      } catch (error) {
        out.hooks.push({ok: false, error: String(error?.message ?? error).slice(0, 120)});
        cleanupFailures.push('cleanup-hook-failed');
      }
    }
    try { out.weapons = await cleanupGmWeapons(); }
    catch (error) { out.weapons = [{error: String(error?.message ?? error).slice(0, 100)}]; cleanupFailures.push('gm-weapon-cleanup-error'); }
    try { out.identity = await restoreIdentityBaseline(); }
    catch (error) { out.identity = {ok: false, error: String(error?.message ?? error).slice(0, 100)}; }
    if (out.identity && out.identity.ok === false && !out.identity.skipped) cleanupFailures.push('identity-restore-unverified');
    try { out.miamiBots = await restoreMiamiBotsPopulation(); }
    catch (error) { out.miamiBots = {ok: false, error: String(error?.message ?? error).slice(0, 100)}; }
    try { out.god = await restoreGodGuardIfNeeded(); }
    catch (error) { out.god = {ok: false, error: String(error?.message ?? error).slice(0, 100)}; cleanupFailures.push('god-guard-restore-error'); }
    try { out.heal = await ensureHealRestored(); }
    catch (error) { out.heal = {ok: false, error: String(error?.message ?? error).slice(0, 100)}; }
    if (out.heal && out.heal.ok === false && !out.heal.skipped) cleanupFailures.push('hp-heal-unverified');
    result.gmCleanup = out;
    return out;
  }

  async function finalize() {
    try {
      if (admin && qaChannel) await runBusinessCleanup();
    } finally {
      await closeTouch();
      await closeSceneDom();
      await closeQa();
      if (shellApp) {
        try { await shellApp.close(); shellApp = null; shellClosed = true; }
        catch { cleanupFailures.push('shell-close-failed'); }
      }
      if (admin) { try { await admin.close(); } catch { /* ignore */ } admin = null; }
      if (lease) {
        try { await lease.release(); leaseReleased = true; }
        catch { cleanupFailures.push('lease-release-failed'); }
        lease = null;
      }
      const forwardsAfter = readForwards();
      const cleanupOk = forwardsAfter.ok && forwardsAfter.rows.length === 0
        && shellClosed && leaseReleased && cleanupFailures.length === 0;
      setGate('cleanup', cleanupOk ? 'verified' : 'failed');
      result.cleanup = {status: cleanupOk ? 'passed' : 'failed', failures: cleanupFailures,
        forwardsBefore: forwardsBefore.rows.length, forwardsAfter: forwardsAfter.rows.length,
        leaseReleased, shellClosed};
      const shotsOk = shotNames.length > 0 && shotNames.every(name => result.screenshots.entries.some(entry =>
        entry.name === name && entry.status === 'captured' && Boolean(entry.file) && entry.bytes >= 1024));
      result.screenshots.gate = {ok: shotsOk, status: shotsOk ? 'verified' : 'missing',
        reasons: shotsOk ? [] : shotNames.filter(name =>
          !result.screenshots.entries.some(entry => entry.name === name && entry.status === 'captured'))};
      result.screenshots.status = shotsOk ? 'captured' : 'missing';
      setGate('screenshots', shotsOk ? 'verified' : 'failed');
      const missingGate = Object.entries(gateExpectations).find(([key, expected]) => result.gates[key] !== expected)?.[0] || null;
      if (!stageError && missingGate) stageError = new Error(`data-precondition: gate-${missingGate}-unverified`);
      if (!stageError) { result.status = 'passed'; result.reason = null; }
      else {
        const classified = classifyStageError(stageError);
        result.status = classified.status;
        result.reason = classified.reason;
      }
      for (const entry of result.steps) if (entry.status === 'pending') entry.status = 'not-run';
      result.stageResult = {
        name: Object.entries(gateExpectations).every(([key, expected]) => result.gates[key] === expected)
          ? `${caseId.toLowerCase()}-verified` : 'stage-unverified',
        status: result.status === 'passed' ? 'observed' : result.status,
        observed: result.status === 'passed', reason: result.reason, gates: {...result.gates},
      };
      for (const [id, gate] of assertionGates) {
        const item = result.assertions.find(a => a.id === id);
        if (item) item.status = result.gates[gate] === 'verified' ? 'passed' : 'failed';
      }
      try {
        result.frontendDisplay = typeof displayBuilder === 'function'
          ? displayBuilder(displayContract, result)
          : buildContractDisplay(displayContract, result, () => []);
      } catch (error) {
        result.frontendDisplay = {schemaVersion: 1,
          steps: (displayContract.steps ?? []).map((s, i) => ({index: i + 1, name: s.name, status: 'blocked',
            durationMs: null, message: `展示派生失败（${String(error?.message ?? error).slice(0, 120)}）`, evidenceRefs: s.evidenceRefs ?? []})),
          shots: []};
      }
      result.finishedAt = new Date().toISOString();
      if (debugResumeEnabled && checkpoint) {
        if (result.status === 'passed') {
          checkpoint.status = 'passed';
          checkpoint.resumeAt = null;
          checkpoint.stepStart = null;
          checkpoint.failureState = null;
          checkpoint.steps = {};
          checkpoint.shots = {};
        } else {
          checkpoint.status = 'failed';
          if (checkpoint.resumeAt) checkpoint.reason = result.reason ?? checkpoint.reason ?? null;
        }
        checkpoint.lastResult = {status: result.status, reason: result.reason ?? null, runId, finishedAt: result.finishedAt};
        await saveCheckpoint();
      }
      await persist().catch(() => {});
    }
    if (stageError) throw stageError;
    return result;
  }

  return {
    result, persist, recordEvent, setGate, setStep, addStep, takeScreenshot,
    bootstrap, enterCity, reenterCity, runStep, enterMotelFromShell, waitEvacuationArrival,
    enterCityFromShell, travelMotelToCity, waitCityArrivalAfterTravel,
    readStatus, readUi, readEntities, readStand, readPath, readSceneDom, readProductState, overlayAct, overlayOpenPanel,
    teleport, selfDamage, heal, setIdentity, adminSim, economyGm, evictCitySession, reenterCity, renewCitySession,
    setIdentityBaseline, restoreIdentityBaseline, waitIdentity, waitEconomyUnlocked, grantGmWeapon, cleanupGmWeapons, ensureHealRestored,
    alignFacing, waitFor, waitScene, reopenQa, resetSceneDom: closeSceneDom, resetTouch: closeTouch, dismissHintCards,
    dismissBlockingPanels,
    tapControl, holdControl, tapSceneInteract, holdSceneInteract, pressSceneInteract, releaseSceneInteract,
    quietCityCombatants, holdCityExitUntilDeparted, restoreMiamiBotsPopulation,
    setWalkStick, releaseWalkStick, tapPhysical, tapPhysicalDouble, tapPhysicalRepeat, holdPhysical,
    physicalPointFromRect, registerCleanupHook, setStageError, finalize,
    get baseline() { return {...baseline}; },
    get devicePid() { return Number(device?.pid) || null; },
    get gmActions() { return result.gmActions; },
    get simMode() { return mode || providers?.mode || null; },
  };
}
