/**
 * Purpose: one-run Android intro UI-leave verification script (offline-ready
 * entry; requires RN_ANDROID_LEAVE_UI_CONFIRM=1 before any device input).
 * No Admin write, evict, reset or product/spec modification.
 *
 * Gates (read-only before input): explicit account/device declarations,
 * exactly one authorized device (any unauthorized/offline/extra row fails),
 * forward=0 with command failures fail-closed, local lease, live product UI
 * contract, foreground Unity, QA host/status + current-PID test-origin log +
 * real display/rotation/viewport mapping + PID-scoped scene WebView CDP target,
 * same-account intro seat, journal baseline (scene/session/transition/revision),
 * and clean UI panel state.
 *
 * UI evidence is interface-first: QA `/__qa/ui` supplies panel/text/rect state
 * whenever available; the scene WebView CDP is queried read-only only for the
 * live enabled/confirm/viewport/coordinate facts the interface does not expose
 * (or for action panels the interface cannot list). Local product source is
 * never accepted as a substitute for live control evidence.
 *
 * Forward ownership: this run opens one QA forward and one PID-scoped scene
 * CDP forward after a baseline list. Only ports returned by a successful
 * `tcp:0` create are removed; an indeterminate create records a baseline diff
 * as evidence and never deletes unknown forwards. Cleanup re-reads the forward
 * table and must pass before the run can be reported observed.
 *
 * Then one product path: BACK → ESC menu 退出 → confirm 退出到主菜单 →
 * shell foreground + journal bound to this exit's session/transition with
 * advanced revision (shell ack or product returning lobby) → same-account
 * gm.locate_player seated=false → direct product API sign-out
 * (`POST /api/realm/logout` via the shell) with `/api/realm/me`
 * unauthenticated and local login keys cleared. UI actions, shell recovery,
 * seat release, save proof, sign-out and cleanup are reported separately.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { createRun } from '../framework/run.mjs';
import { acquireLease } from '../framework/lease.mjs';
import { sanitizeError, sanitizeReasonText } from '../framework/error-evidence.mjs';
import { bindWalkDevice } from '../device/walk-motion.mjs';
import { connectShell } from '../device/app.mjs';
import {
  openOwnedForward, createQaClient, createSceneCdpSession,
  sceneDevtoolsSocket, QA_REMOTE_FORWARD,
} from '../device/scene-leave-cdp.mjs';
import {
  evaluateUnityEnvironmentBinding, evaluateSingleAuthorizedDevice,
  evaluateForwardTable, evaluateDisplayMapping, parseHybridJournalEvents,
  decideUiLeaveTerminal, combineUiEvidence,
} from '../device/scene-leave-ui.mjs';
import { androidAdminCredentialsFromSecrets, createAndroidAdminClient } from '../device/admin-api.mjs';
import { readAccountConfig, readIdentity, signOutRealmViaShell, verifyBackend, confirmAccountExitNoticeViaShell } from '../flows/account.mjs';
import { verifySceneLeaveUiContract } from '../flows/scene-leave-ui-contract.mjs';
import { leaveIntroViaUi } from '../flows/scene-leave-ui.mjs';
import { createProductLogAudit, writeProductLogArtifact } from '../device/product-logs.mjs';

const android = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(android);
const runId = process.env.RN_ANDROID_RUN_ID;
const adb = process.env.RN_ANDROID_ADB;
const serial = process.env.RN_ANDROID_SERIAL;
const pkg = process.env.RN_ANDROID_PACKAGE || 'com.lqoasispteltd.redname.hybrid.dev';
const menuKey = process.env.RN_ANDROID_LEAVE_UI_MENU_KEY || 'KEYCODE_BACK';
if (!/^KEYCODE_[A-Z0-9_]+$/.test(menuKey)) throw new Error('menu-key-invalid');
const cdpSocketPrefix = process.env.RN_ANDROID_SCENE_CDP_SOCKET_PREFIX || 'webview_devtools_remote_';
const CDP_TIMEOUT_MS = 5000;
const CDP_TOLERANCE_PX = 12;
const leaseFile = path.join(root, '.secrets', 'android-exclusive.lease');
const REALM = 'intro', EPOCH = 1, EXPECTED_ORIGIN = 'https://rn-test.zaohua.top';
if (!/^[a-z0-9-]{1,80}$/.test(runId ?? '')) throw new Error('run-id-required');

const run = await createRun({ reportsDir: path.join(android, '.reports', 'runs'), runId, kind: 'scene-leave-ui' });
const abortController = new AbortController();
const onSignal = () => abortController.abort();
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
let admin = null, lease = null, leaseReleased = false;
let productLogAudit = null;
let qaForward = null, cdpForward = null, qaClient = null, cdpSession = null;
let lastBinding = null;
let forwardOwnershipFailed = false;
let forwardOwnershipEvidence = null;
let cleanupStarted = false, cleanupStatus = 'not-required';
const summary = {
  runId, realmId: REALM, cycleEpoch: EPOCH, status: 'env-block', reason: 'ui-leave-incomplete',
  temporalTimezone: 'UTC', explicitUiConfirmation: false, menuKey,
  gates: {
    device: 'pending', lease: 'pending', contract: 'pending', foreground: 'pending',
    environment: 'pending', cdp: 'pending', account: 'pending', seatBefore: 'pending',
    signOut: 'pending', productLogs: 'pending',
  },
  adminMode: 'readonly-gm.locate_player', evictRequests: 0, resetRequests: 0,
  contract: null, environment: null, binding: null,
  productLogs: null, productLogsGate: null,
  journal: {
    baselinePhase: null, baselineRevision: null, finalPhase: null, finalRevision: null,
    sessionBound: false, transitionBound: false, revisionAdvanced: false, ackBound: false,
  },
  ui: { backRequests: 0, tapRequests: 0, actions: [], escMenuObserved: false, confirmObserved: false },
  shell: { restored: false, mode: null, foreground: null, journalPhase: null, journalVerified: false, journalBound: false },
  seat: { before: null, after: null, released: false },
  save: { status: 'unverified', reason: 'seat-release-does-not-prove-save' },
  signOut: { status: 'not-run' },
  cdp: {
    socketKind: 'webview-devtools', timeoutMs: CDP_TIMEOUT_MS, tolerancePx: CDP_TOLERANCE_PX,
    verified: false, targetTag: null, origin: null, path: null, package: null,
    reads: 0, lastInterfaceUsed: null, lastDomUsedFor: [],
  },
  qaUi: { ok: null, reason: null },
  forwards: { baselineCount: null, owned: [], events: [], ownershipFailed: false, cleanup: 'not-required' },
  a11yChecks: [], cleanup: 'not-required', leaseReleased: false, forwardsBefore: 0, forwardsAfter: null,
};

const nowIso = () => new Date().toISOString();
const event = (stage, status, extra = {}) => run.event({ stage, status, ...extra }).catch(() => {});
const readForwards = () => {
  try {
    return evaluateForwardTable({
      ok: true,
      raw: execFileSync(adb, ['forward', '--list'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }),
    });
  } catch {
    return evaluateForwardTable({ ok: false, reason: 'forward-list-failed' });
  }
};
const adbText = args => execFileSync(adb, ['-s', serial, ...args], {
  encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
});
const readForeground = () => {
  try {
    const dump = adbText(['shell', 'dumpsys', 'activity', 'activities']);
    const top = dump.split(/\r?\n/).find(line => line.includes('topResumedActivity=')) ?? '';
    if (top.includes(pkg + '/com.forgeax.packager.chromium.MainActivity')) return 'shell';
    if (top.includes(pkg + '/com.forgeax.packager.chromium.HybridUnityActivity')) return 'unity';
    return 'unknown';
  } catch { return 'unknown'; }
};
const readJournal = async () => {
  const raw = adbText(['logcat', '-d', '-v', 'time', '-s', 'RedNameHybrid:I']);
  const parsed = parseHybridJournalEvents(raw);
  if (!parsed.ok || !parsed.events.length) throw new Error('env-block: ui-leave-journal-unavailable');
  return parsed.events.at(-1);
};
const safeRunReason = value => {
  const text = sanitizeReasonText(value);
  return text.replace(/^[a-z-]+:\s*/, '').replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'ui-leave-failed';
};
const persist = () => writeFile(path.join(run.dir, 'leave-ui-result.json'), JSON.stringify(summary, null, 2) + '\n');

const sanitizeForwardEvidence = evidence => {
  if (!evidence || typeof evidence !== 'object') return null;
  const out = {
    kind: typeof evidence.kind === 'string' ? evidence.kind : null,
    remote: typeof evidence.remote === 'string' ? evidence.remote : null,
    ownership: typeof evidence.ownership === 'string' ? evidence.ownership : null,
    cleanup: typeof evidence.cleanup === 'string' ? evidence.cleanup : null,
    ownedPort: Number.isSafeInteger(Number(evidence.ownedPort)) ? Number(evidence.ownedPort) : null,
    baselineCount: Number.isSafeInteger(evidence.baselineCount) ? evidence.baselineCount : null,
    reason: typeof evidence.reason === 'string' ? evidence.reason : null,
  };
  if (typeof evidence.createError === 'string' && evidence.createError)
    out.createError = sanitizeReasonText(evidence.createError).slice(0, 120);
  if (Array.isArray(evidence.diff)) {
    out.diff = evidence.diff
      .filter(row => row && typeof row.local === 'string' && typeof row.remote === 'string')
      .map(row => ({ local: row.local, remote: row.remote }));
  }
  if (evidence.cleanupResult && typeof evidence.cleanupResult === 'object') {
    out.cleanupResult = {
      ok: evidence.cleanupResult.ok === true,
      reason: evidence.cleanupResult.reason ?? null,
      removeOk: evidence.cleanupResult.removeOk === true,
      listOk: evidence.cleanupResult.listOk === true,
      stillPresent: evidence.cleanupResult.stillPresent === true,
    };
  }
  return out;
};

const openRunForward = async (kind, remote) => {
  try {
    const forward = await openOwnedForward({
      adb, serial, remote, name: kind, signal: abortController.signal,
      onEvidence: evidence => {
        const clean = sanitizeForwardEvidence(evidence);
        if (clean) summary.forwards.events.push(clean);
      },
    });
    summary.forwards.owned.push({
      kind, remote, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending',
    });
    return forward;
  } catch (error) {
    forwardOwnershipFailed = true;
    const clean = sanitizeForwardEvidence(error?.forwardEvidence);
    if (clean) {
      forwardOwnershipEvidence = clean;
      summary.forwards[kind] = clean;
    }
    summary.forwards.ownershipFailed = true;
    throw error;
  }
};

const cleanupResources = async () => {
  if (cleanupStarted) return cleanupStatus;
  cleanupStarted = true;
  let failed = forwardOwnershipFailed;
  if (admin) { try { admin.close(); } catch { failed = true; } }
  for (const [kind, forward] of [['cdp', cdpForward], ['qa', qaForward]]) {
    if (!forward) continue;
    let result;
    try { result = await forward.close(); }
    catch (error) { result = { ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error) }; }
    const owned = summary.forwards.owned.find(entry => entry.kind === kind);
    if (owned) owned.cleanup = result?.ok === true ? 'verified' : 'failed';
    summary.forwards[kind] = {
      kind,
      remote: forward.remote,
      ownedPort: Number(forward.port),
      ownership: 'returned-port',
      cleanup: result?.ok === true ? 'verified' : 'failed',
      ...(result?.ok === true ? {} : { cleanupReason: result?.reason ?? 'forward-cleanup-failed', cleanupResult: {
        removeOk: result?.removeOk === true, listOk: result?.listOk === true, stillPresent: result?.stillPresent === true,
        ...(result?.removeError ? { removeError: sanitizeReasonText(result.removeError).slice(0, 120) } : {}),
        ...(result?.listError ? { listError: sanitizeReasonText(result.listError).slice(0, 120) } : {}),
      } }),
    };
    if (result?.ok !== true) failed = true;
  }
  if (lease && !leaseReleased) {
    try { await lease.release(); leaseReleased = true; } catch { failed = true; }
  }
  const after = readForwards();
  summary.forwardsAfter = after.ok ? after.rows.length : null;
  if (!after.ok || after.rows.length !== 0) failed = true;
  summary.forwards = {
    ...summary.forwards,
    afterCount: summary.forwardsAfter,
    afterQuery: after.ok ? 'ok' : after.reason,
    ownershipFailed: forwardOwnershipFailed,
    ...(forwardOwnershipEvidence ? { ownershipEvidence: forwardOwnershipEvidence } : {}),
    cleanup: failed ? 'failed' : 'passed',
  };
  cleanupStatus = failed ? 'failed' : 'passed';
  return cleanupStatus;
};

try {
  summary.startedAt = nowIso();
  if (process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE !== '1' || process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT !== '1')
    throw new Error('exclusive-test-environment-not-declared');
  if (!adb || !serial) throw new Error('adb-serial-required');
  let deviceRows;
  try {
    deviceRows = execFileSync(adb, ['devices'], { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { throw new Error('device-list-unavailable'); }
  const deviceGate = evaluateSingleAuthorizedDevice(deviceRows, serial);
  summary.gates.device = { ok: deviceGate.ok, reason: deviceGate.reason, count: deviceGate.count, states: deviceGate.states ?? [] };
  if (!deviceGate.ok) throw new Error(deviceGate.reason);
  summary.gates.device = 'verified';
  await event('device', 'verified');

  const forwardsBefore = readForwards();
  summary.forwardsBefore = forwardsBefore.ok ? forwardsBefore.rows.length : null;
  summary.forwards = { ...summary.forwards, baselineCount: forwardsBefore.ok ? forwardsBefore.rows.length : null };
  if (!forwardsBefore.ok) throw new Error(forwardsBefore.reason);
  if (forwardsBefore.rows.length !== 0) throw new Error('forward-present');
  lease = await acquireLease(leaseFile, { runId });
  summary.gates.lease = 'acquired';
  await event('lease', 'acquired');
  productLogAudit = await createProductLogAudit({
    adb, serial, packageName: pkg, runId, expectedOrigin: EXPECTED_ORIGIN,
  });

  const contract = await verifySceneLeaveUiContract();
  summary.contract = {
    ok: contract.ok, reason: contract.reason, missing: contract.missing,
    labels: contract.labels, exitEntry: contract.exitEntry, confirmDialog: contract.confirmDialog,
    selectors: contract.selectors, files: contract.files,
  };
  if (!contract.ok) throw new Error('ui-contract-drift');
  summary.gates.contract = 'verified';
  await event('contract', 'verified', { labelsExit: contract.labels.exitMenu.length, labelsConfirm: contract.labels.confirm.length });

  const account = await readAccountConfig({ scope: 'android-exclusive', exclusiveAccount: true });
  summary.accountTag = `sha256:${createHash('sha256').update(account.openid).digest('hex').slice(0, 12)}`;
  summary.gates.account = 'verified';

  if (process.env.RN_ANDROID_LEAVE_UI_CONFIRM !== '1')
    throw new Error('explicit-ui-leave-confirmation-required');
  summary.explicitUiConfirmation = true;

  const initialForeground = readForeground();
  summary.gates.foreground = initialForeground === 'unity' ? 'verified' : initialForeground;
  if (initialForeground !== 'unity') throw new Error('unity-not-foreground');
  const device = await bindWalkDevice({ adb, serial, packageName: pkg });
  await device.verify();
  summary.unityPid = Number(device.pid);

  const creds = await androidAdminCredentialsFromSecrets(root);
  if (!creds) throw new Error('android-admin-readonly-credentials-unavailable');
  admin = createAndroidAdminClient({ base: creds.base, username: creds.username, password: creds.password });
  const adminLogin = await admin.login();
  if (!adminLogin.ok) throw new Error('admin-readonly-login-failed');

  const sceneSocket = sceneDevtoolsSocket(device.pid, cdpSocketPrefix);
  summary.cdp.socket = sceneSocket;
  qaForward = await openRunForward('qa', QA_REMOTE_FORWARD);
  qaClient = createQaClient({
    base: qaForward.base, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
  });

  const expectedAccountTag = summary.accountTag;
  const readBinding = async () => {
    await device.verify();
    const qa = await qaClient.snapshot();
    if (!qa.host?.ok) throw new Error('env-block: ui-leave-qa-host-unavailable');
    if (!qa.status?.ok) throw new Error('env-block: ui-leave-qa-status-unavailable');
    if (!cdpForward) {
      cdpForward = await openRunForward('cdp', `localabstract:${sceneSocket}`);
      cdpSession = createSceneCdpSession({
        base: cdpForward.base, packageName: pkg, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
      });
    }
    const cdpIdentity = await cdpSession.discover();
    const [logText, wmSizeText, windowDisplaysText] = await Promise.all([
      device.run(['logcat', '-d', '-v', 'time', '--pid', String(device.pid), '-s', 'RnWebView:I'], 5000),
      device.run(['shell', 'wm', 'size'], 5000),
      device.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
    ]);
    const displayMapping = evaluateDisplayMapping({
      wmSizeText, windowDisplaysText, inputText: '', qaViewport: qa.status.host?.viewport,
    });
    if (!displayMapping.ok) {
      const error = new Error(`env-block: ui-leave-display-${displayMapping.reason}`);
      error.environment = {
        reasons: [`display-${displayMapping.reason}`],
        evidence: { qaViewport: qa.status.host?.viewport ?? null },
        limitations: ['Live display/rotation/viewport mapping is required before touch input.'],
      };
      throw error;
    }
    const evaluated = evaluateUnityEnvironmentBinding({
      status: qa.status, host: qa.host, logText,
      expectedAccountTag, expectedOrigin: EXPECTED_ORIGIN, displayMapping,
    });
    if (!evaluated.ok || !evaluated.binding) {
      const reason = evaluated.reasons[0] ?? 'binding-unverified';
      const error = new Error(`env-block: ui-leave-${reason}`);
      error.environment = { reasons: evaluated.reasons, evidence: evaluated.evidence, limitations: evaluated.limitations };
      throw error;
    }
    const binding = {
      ...evaluated.binding,
      cdpTargetId: cdpIdentity.targetId,
      cdpTargetTag: cdpIdentity.targetTag,
      cdpOrigin: cdpIdentity.origin,
      cdpPath: cdpIdentity.path,
    };
    binding.environment = {
      ...binding.environment,
      source: 'qa-host-status+current-pid-startRealmClient-log+scene-cdp-target',
      evidence: {
        ...(binding.environment?.evidence ?? {}),
        cdpTargetTag: cdpIdentity.targetTag,
        cdpOrigin: cdpIdentity.origin,
        cdpPath: cdpIdentity.path,
      },
    };
    lastBinding = binding;
    summary.gates.environment = 'verified';
    summary.gates.cdp = 'verified';
    summary.cdp = {
      ...summary.cdp,
      verified: true,
      targetTag: cdpIdentity.targetTag,
      origin: cdpIdentity.origin,
      path: cdpIdentity.path,
      package: cdpIdentity.package,
      socket: sceneSocket,
    };
    summary.environment = {
      verified: true,
      origin: evaluated.evidence.origin,
      source: 'qa-host-status+current-pid-startRealmClient-log+display-mapping+scene-cdp-target',
      evidence: { ...evaluated.evidence, cdpTargetTag: cdpIdentity.targetTag, cdpOrigin: cdpIdentity.origin, cdpPath: cdpIdentity.path },
      limitations: evaluated.limitations,
    };
    return binding;
  };

  const readUi = async ({ kind } = {}) => {
    let qaUi = null, qaUiError = null;
    try { qaUi = await qaClient.ui(); }
    catch (error) {
      qaUi = { ok: false, reason: 'ui-api-read-failed' };
      qaUiError = sanitizeReasonText(error?.message ?? error);
    }
    let qaStatus = null;
    try { qaStatus = await qaClient.status(); } catch { qaStatus = null; }
    let cdpObservation = null, cdpError = null;
    try { cdpObservation = await cdpSession.observe(); }
    catch (error) {
      const message = String(error?.message ?? '');
      if (/^env-block: ui-leave-(?:cdp-target-[a-z0-9-]+|cancelled)$/i.test(message)) throw error;
      cdpError = sanitizeReasonText(message || 'cdp-unavailable');
    }
    const qaStatusViewport = qaStatus?.ok === true ? qaStatus.host?.viewport ?? null : null;
    const surface = combineUiEvidence({
      qaUi, qaUiError, qaStatusViewport, cdpObservation, cdpError,
      expectedViewport: qaStatusViewport ? null : (lastBinding?.viewport ?? null),
      kind: kind ?? null, labels: contract.labels, tolerancePx: CDP_TOLERANCE_PX,
    });
    summary.qaUi = { ok: qaUi?.ok === true, reason: qaUi?.ok === true ? null : (qaUi?.reason ?? qaUiError ?? null) };
    if (surface.evidence) {
      summary.cdp = {
        ...summary.cdp,
        reads: (summary.cdp.reads ?? 0) + 1,
        lastInterfaceUsed: surface.evidence.interfaceUsed === true,
        lastDomUsedFor: Array.isArray(surface.evidence.domUsedFor) ? surface.evidence.domUsedFor : [],
        ...(surface.evidence.viewport ? { viewport: surface.evidence.viewport } : {}),
      };
    }
    return surface;
  };
  const sendBack = async () => {
    await device.verify();
    await device.run(['shell', 'input', 'keyevent', menuKey]);
  };
  const tapControl = async ({ x, y }) => {
    await device.verify();
    await device.run(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)]);
  };
  const readSeat = async ({ realmId, cycleEpoch }) => admin.locatePlayer(account.openid, { realmId, cycleEpoch });
  const signOutViaProduct = async ({ openid }) => {
    if (openid !== account.openid) throw new Error('env-block: ui-leave-sign-out-identity-mismatch');
    let shellApp = null;
    let primaryError = null;
    try {
      shellApp = await connectShell({ adb, serial, packageName: pkg });
      await verifyBackend(shellApp);
      const identity = await readIdentity(shellApp, account.openid);
      if (identity.status !== 'verified')
        throw new Error('env-block: ui-leave-sign-out-identity-unverified');
      const result = await signOutRealmViaShell(shellApp, account, { timeoutMs: 15000 });
      if (result.status !== 'signed-out')
        throw new Error(`env-block: ui-leave-sign-out-${result.reason ?? 'unverified'}`);
      let noticeCleanup = null;
      try {
        noticeCleanup = await confirmAccountExitNoticeViaShell(shellApp, { timeoutMs: 15000, waitMs: 6500 });
      } catch (error) {
        noticeCleanup = { status: 'failed', reason: 'notice-cleanup-error', error: sanitizeError(error) };
      }
      return { ...result, noticeCleanup };
    } catch (error) {
      primaryError = error;
      throw error;
    } finally {
      if (shellApp) {
        try { await shellApp.close(); }
        catch (error) {
          if (!primaryError) {
            const cleanupError = new Error('env-block: ui-leave-sign-out-shell-cleanup-failed');
            cleanupError.cause = error;
            throw cleanupError;
          }
        }
      }
    }
  };

  summary.gates.seatBefore = 'checking';
  const flow = await leaveIntroViaUi({
    openid: account.openid, realmId: REALM, cycleEpoch: EPOCH,
    labels: contract.labels, contract,
    readBinding, readUi, readJournal, readForeground,
    sendBack, tap: tapControl, readSeat, signOut: signOutViaProduct,
    signal: abortController.signal,
    cleanup: async () => {
      const status = await cleanupResources();
      if (status !== 'passed') throw new Error('ui-leave-cleanup-failed');
    },
  });
  if (flow.contract) summary.contract = { ...summary.contract, labels: flow.contract.labels ?? summary.contract.labels };
  summary.ui = flow.ui;
  summary.shell = flow.shell;
  summary.journal = flow.journal ?? summary.journal;
  summary.seat = flow.seat;
  summary.save = flow.save;
  summary.signOut = flow.signOut ?? { status: 'not-required' };
  if (summary.signOut.status === 'signed-out') summary.gates.signOut = 'signed-out';
  else if (summary.signOut.status === 'failed') summary.gates.signOut = 'failed';
  else if (summary.signOut.status === 'not-required') summary.gates.signOut = 'not-required';
  summary.binding = flow.binding ? {
    source: flow.binding.source ?? flow.binding.environment?.source ?? null,
    environmentVerified: flow.binding.environmentVerified === true || flow.binding.environment?.verified === true,
    deviceAccountAssociation: flow.binding.deviceAccountAssociation,
    sceneOwnership: flow.binding.sceneOwnership,
    connectionId: flow.binding.connectionId,
    sceneInstance: flow.binding.sceneInstance,
    scene: flow.binding.scene ?? null,
    viewport: flow.binding.viewport ?? null,
    ...(flow.binding.cdpTargetTag ? { cdpTargetTag: flow.binding.cdpTargetTag } : {}),
    ...(flow.binding.cdpOrigin ? { cdpOrigin: flow.binding.cdpOrigin } : {}),
    ...(flow.binding.cdpPath ? { cdpPath: flow.binding.cdpPath } : {}),
  } : summary.binding;
  summary.environment = flow.environment ?? summary.environment;
  if (summary.environment?.verified) summary.gates.environment = 'verified';
  if (flow.seat.before) summary.gates.seatBefore = flow.seat.before.seated ? 'seated' : 'not-seated';
  if (flow.save.status === 'unverified') summary.saveCompletion = 'unverified';
  summary.status = flow.status;
  summary.reason = flow.reason;
  if (!flow.ok && flow.ui.backRequests === 0 && flow.ui.tapRequests === 0 &&
      /^(env-block|data-precondition):/.test(String(flow.reason ?? ''))) summary.status = 'env-block';
  summary.stage = flow.stage;
  summary.ok = flow.ok;
  summary.cleanup = cleanupStatus === 'passed' && flow.cleanup?.status !== 'failed' ? 'passed' : 'failed';
  if (flow.error) summary.error = flow.error;
  await event('ui-leave', flow.ok && summary.cleanup === 'passed' ? 'observed' : 'failed', { stage: flow.stage, reason: flow.reason ?? undefined });
} catch (error) {
  summary.status = 'env-block';
  summary.reason = error?.message ?? 'ui-leave-failed';
  summary.error = sanitizeError(error);
  if (error?.environment) summary.environment = { verified: false, blockers: error.environment.reasons ?? [], evidence: error.environment.evidence ?? null };
  if (summary.cleanup === 'not-required') summary.cleanup = 'pending';
  await event('ui-leave', 'blocked', { reason: summary.reason });
} finally {
  process.removeListener('SIGINT', onSignal);
  process.removeListener('SIGTERM', onSignal);
  const finalCleanup = await cleanupResources();
  summary.cleanup = finalCleanup === 'passed' ? 'passed' : 'failed';
  summary.leaseReleased = leaseReleased;

  if (productLogAudit) {
    try {
      const artifact = await productLogAudit.finish({
        unityPid: summary.unityPid ?? null,
        expectedOrigin: EXPECTED_ORIGIN,
        evaluationOptions: {
          expectedOrigin: EXPECTED_ORIGIN, requireOrigin: true,
          requireJournalAny: true, requireNoAnomalies: true,
        },
      });
      await writeProductLogArtifact({ dir: run.dir, artifact });
      summary.productLogs = artifact;
      summary.productLogsGate = artifact.gate ?? { ok: false, status: 'unverified', reasons: ['product-log-gate-missing'] };
      summary.gates.productLogs = summary.productLogsGate.ok === true ? 'verified' : (summary.productLogsGate.status ?? 'unverified');
      await event('product-logs', summary.productLogsGate.ok === true ? 'verified' : 'failed');
    } catch (error) {
      summary.productLogs = { schemaVersion: 1, kind: 'android-product-log-audit', status: 'unavailable', error: sanitizeError(error) };
      summary.productLogsGate = { ok: false, status: 'unavailable', reasons: ['product-log-audit-failed'] };
      summary.gates.productLogs = 'unavailable';
      await event('product-logs', 'failed');
    }
  } else {
    summary.productLogsGate = { ok: false, status: 'unavailable', reasons: ['product-log-audit-not-started'] };
    summary.gates.productLogs = 'unavailable';
  }

  const attemptedUi = summary.ui.backRequests > 0 || summary.ui.tapRequests > 0;
  let outcome = decideUiLeaveTerminal({
    ok: summary.ok === true, status: summary.status, cleanup: summary.cleanup, attemptedUi,
  });
  if (outcome.status === 'observed' && summary.productLogsGate?.ok !== true) {
    const productLogStatus = summary.productLogsGate?.status ?? 'unverified';
    summary.ok = false;
    summary.status = 'failed';
    summary.reason = `product-log-${productLogStatus}`;
    outcome = { status: 'failed', reason: summary.reason };
  }
  const finalStatus = outcome.status;
  if (summary.cleanup !== 'passed') {
    summary.ok = false;
    if (summary.status === 'left-save-verified' || summary.status === 'left-save-unverified' || summary.status === 'not-seated')
      summary.status = 'cleanup-failed';
    else if (summary.status === 'env-block' && finalStatus === 'failed')
      summary.status = 'failed';
    if (!summary.reason) summary.reason = 'env-block: ui-leave-cleanup-failed';
  }
  summary.finishedAt = nowIso();
  await persist();

  const safeReason = finalStatus === 'observed' ? undefined : safeRunReason(outcome.reason ?? summary.reason ?? 'ui-leave-failed');
  const result = await run.finish({ status: finalStatus, reason: safeReason, cleanup: summary.cleanup });
  console.log(JSON.stringify({
    runId, status: result.status, reason: result.reason ?? null, cleanup: result.cleanup,
    uiActions: summary.ui.actions.length, backRequests: summary.ui.backRequests, tapRequests: summary.ui.tapRequests,
    escMenuObserved: summary.ui.escMenuObserved, confirmObserved: summary.ui.confirmObserved,
    shell: summary.shell, journal: summary.journal, seatReleased: summary.seat.released, save: summary.save.status,
    signOut: summary.signOut.status,
    cdp: { targetTag: summary.cdp.targetTag, origin: summary.cdp.origin, path: summary.cdp.path, reads: summary.cdp.reads, lastInterfaceUsed: summary.cdp.lastInterfaceUsed },
    productLogs: {
      status: summary.gates.productLogs, reasons: summary.productLogsGate?.reasons ?? [],
      artifact: summary.productLogs?.sources ? 'product-logs.json' : null,
      checks: summary.productLogsGate?.checks ?? null,
    },
    forwards: { owned: summary.forwards.owned, cleanup: summary.forwards.cleanup, after: summary.forwardsAfter },
    blockers: summary.environment?.blockers ?? [], reportPath: path.relative(root, run.dir),
  }));
  if (finalStatus !== 'observed') process.exitCode = 2;
}
