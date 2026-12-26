/**
 * Purpose: one-run real Android facing verification against the current live
 * scene state (no login, reset, TP, walking or dialogue). It binds the existing
 * exclusive test account/device, proves the scene/account/display binding,
 * probes the right-half blank touch surface read-only through CDP, then runs
 * the shared `flows/face-action-stage.mjs` with real scrcpy single-finger drags
 * and QA reads. Layer: standalone CLI script (`--help` prints usage; driven by
 * explicit exclusive test-environment declarations). Writes run-owned evidence
 * under .reports/runs/<runId>/: face-events.jsonl, face-reads.jsonl,
 * face-surface.json, result-summary.json, product-logs.json and contract run
 * metadata. Emits sanitized events only, releases exactly its own lease/
 * forwards/scrcpy child and fails closed when environment, binding, region or
 * cleanup is unverified.
 */
import {appendFile, mkdir, stat, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {openWalkTouch} from '../device/walk-touch.mjs';
import {projectQaHost, projectQaStatus, projectQaUi} from '../device/qa-diag.mjs';
import {
  openOwnedForward, createQaClient, createSceneCdpSession, sceneDevtoolsSocket, QA_REMOTE_FORWARD,
} from '../device/scene-leave-cdp.mjs';
import {evaluateDisplayMapping, evaluateUnityEnvironmentBinding} from '../device/scene-leave-ui.mjs';
import {createProductLogAudit, writeProductLogArtifact} from '../device/product-logs.mjs';
import {summarizeFaceQa, buildFaceReadSample} from '../device/face-adapter.mjs';
import {FACE_STAGE_OPTIONS, runFaceActionStage} from '../flows/face-action-stage.mjs';
import {evaluateFaceRead} from '../flows/face-action.mjs';
import {evaluateFacing} from '../flows/face-geometry.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

/** CLI usage/help text: declares prerequisites, safety boundary, env names and evidence files. */
export const FACE_VERIFY_USAGE = `Usage: node android/scripts/face-verify.mjs [--help]

Purpose:
  One real-device facing run against the CURRENT live scene state.
  No login, reset, TP, walking, dialogue open/answer or game-state write.
  It performs only read-only QA/CDP reads plus bounded real right-half drags
  through scrcpy that rotate the camera toward the tattooist; tolerances stay
  at face-action defaults (camera 0.08 rad, body 0.20 rad).

Required environment (values are secrets/device-specific; never printed):
  RN_ANDROID_RUN_ID=<kebab-run-id>            unique run id under android/.reports/runs/
  RN_ANDROID_ADB=<path-to-adb>                adb binary
  RN_ANDROID_SERIAL=<device-serial>           single authorized device
  RN_ANDROID_PACKAGE=<package>                default com.lqoasispteltd.redname.hybrid.dev
  RN_ANDROID_SCRCPY_SERVER=<server.jar>       scrcpy v3.3.4 server jar
  RN_ANDROID_DISPLAY_W=2376 RN_ANDROID_DISPLAY_H=1080
  RN_ANDROID_STICK_X=<px> RN_ANDROID_STICK_Y=<px> RN_ANDROID_STICK_RADIUS=<px>
  RN_ANDROID_ACCOUNT_EXCLUSIVE=1
  RN_ANDROID_NO_LOCAL_PC_ACCOUNT=1
  RN_ANDROID_ENVIRONMENT_VERIFIED=1
  RN_ANDROID_FACE_DRAG_CONFIRM=1              explicit confirmation for real drag touch

Outputs (run directory):
  face-events.jsonl  face-reads.jsonl  face-surface.json
  result-summary.json  product-logs.json  run.json/result.json/run.jsonl

Exit codes: 0 observed/verified, 2 failed or env-block (see result-summary.json).
Shared interface: android/flows/face-action-stage.mjs (runFaceActionStage).
`;
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(FACE_VERIFY_USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(FACE_VERIFY_USAGE);
  process.exit(2);
}

const android = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(android);
const runId = process.env.RN_ANDROID_RUN_ID;
const adb = process.env.RN_ANDROID_ADB;
const serial = process.env.RN_ANDROID_SERIAL;
const pkg = process.env.RN_ANDROID_PACKAGE || 'com.lqoasispteltd.redname.hybrid.dev';
const serverJar = process.env.RN_ANDROID_SCRCPY_SERVER;
const EXPECTED_ORIGIN = 'https://rn-test.zaohua.top';
const reportsDir = path.join(android, '.reports', 'runs');
if (!/^[a-z0-9-]{1,80}$/.test(runId ?? '')) throw new Error('run-id-required');
const run = await createRun({reportsDir, runId, kind: 'npc-face-action'});

const num = name => {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
};

let device = null, lease = null, productLogAudit = null, touch = null, account = null;
let screen = null, preState = null, faceOptions = FACE_STAGE_OPTIONS;
let status = 'env-block', reason = 'run-incomplete', cleanup = 'passed';
let failureError = null;
let stageResult = null, faceResult = null, safeRegion = null, surfaceEvidence = null;
let displayMapping = null, environmentBinding = null, initialSample = null, postSample = null, postUi = null;
let touchOpened = false, touchClosed = true;
let cdpSessionEvidence = null;
let qaForward = null, cdpForward = null, qaClient = null;
const forwardEvidence = [];
const cleanupFailures = [];

/** Deep-copy for logs with sensitive identifiers removed at every level. */
const safeEvent = value => {
  if (Array.isArray(value)) return value.map(safeEvent);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['scene', 'sceneToken', 'agentId', 'actor', 'account', 'openid', 'token',
      'serial', 'password', 'connectionId', 'sceneInstance', 'generationToken'].includes(key))
    .map(([key, item]) => [key, safeEvent(item)]));
};
const jsonSafe = value => JSON.stringify(safeEvent(value));
/** Append one sanitized face event to face-events.jsonl. */
const recordFaceEvent = async event => {
  await appendFile(path.join(run.dir, 'face-events.jsonl'),
    JSON.stringify({at: new Date().toISOString(), ...safeEvent(event)}) + '\n');
};
/** Append one normalized read record to face-reads.jsonl. */
const recordRead = async entry => {
  await appendFile(path.join(run.dir, 'face-reads.jsonl'),
    JSON.stringify({at: new Date().toISOString(), ...safeEvent(entry)}) + '\n');
};
/** Project a face sample to bounded log-safe fields (drops raw connection ids). */
const sampleForLog = sample => !sample ? null : sample.ok === false ? {ok: false, reason: sample.reason} : {
  ok: sample.ok, reach: sample.reach, player: sample.player, target: sample.target,
  cameraYawRad: sample.cameraYawRad, actorYawRad: sample.actorYawRad,
  cameraPitchRad: sample.cameraPitchRad, cameraYawSource: sample.cameraYawSource,
  cameraSourceProof: sample.cameraSourceProof, inHudMenu: sample.inHudMenu, hudOptions: sample.hudOptions,
  sampleSeq: sample.sampleSeq, sampleMonoMs: sample.sampleMonoMs, observedAtMonoMs: sample.observedAtMonoMs,
  screen: sample.screen, safeDragRegion: sample.safeDragRegion,
  session: sample.session ? {
    environment: sample.session.environment,
    deviceAccountAssociation: sample.session.deviceAccountAssociation,
    sceneOwnership: sample.session.sceneOwnership,
    realmExposed: sample.session.realmExposed, epochExposed: sample.session.epochExposed,
    realmSceneExposed: sample.session.realmSceneExposed, sceneLocId: sample.session.sceneLocId,
    realm: sample.session.realm, epoch: sample.session.epoch, realmScene: sample.session.realmScene,
  } : null,
};
/** Project a face flow result to bounded log-safe summary fields. */
const safeFlowSummary = flow => flow ? {
  ok: flow.ok, reason: flow.reason, primary: flow.primary, cleanup: flow.cleanup,
  facingVerified: flow.facingVerified, cameraAligned: flow.cameraAligned, actorAligned: flow.actorAligned,
  desiredYawRad: flow.desiredYawRad, cameraErrorRad: flow.cameraErrorRad, actorErrorRad: flow.actorErrorRad,
  distanceM: flow.distanceM, finalCameraYawRad: flow.finalCameraYawRad, finalActorYawRad: flow.finalActorYawRad,
  gainRadPerPx: flow.gainRadPerPx, calibration: flow.calibration, steps: flow.steps,
  totalDragPx: flow.totalDragPx, elapsedMs: flow.elapsedMs, touchRequests: flow.touchRequests,
  reach: flow.reach, inHudMenu: flow.inHudMenu, menuId: flow.menuId, hudOptions: flow.hudOptions,
  binding: flow.binding, events: flow.events?.length ?? 0,
} : null;
/** Race a promise with a bounded environment timeout, rejecting with a canonical reason. */
const withTimeout = (promise, ms, code) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(code)), ms);
  Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); },
    error => { clearTimeout(timer); reject(error); });
});

try {
  if (process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE !== '1' ||
      process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT !== '1' ||
      process.env.RN_ANDROID_ENVIRONMENT_VERIFIED !== '1')
    throw new Error('exclusive-test-environment-not-declared');
  if (process.env.RN_ANDROID_FACE_DRAG_CONFIRM !== '1')
    throw new Error('face-drag-confirmation-required');
  if (!adb || !serial || !serverJar || !await stat(serverJar).then(() => true, () => false))
    throw new Error('face-prerequisites-missing');
  const rows = execFileSync(adb, ['devices'], {encoding: 'utf8', timeout: 8000}).split(/\r?\n/)
    .filter(line => /^\S+\s+\S+/.test(line) && !line.startsWith('List of devices'));
  if (rows.length !== 1 || !/^\S+\s+device\s*$/.test(rows[0]) || rows[0].split(/\s+/)[0] !== serial)
    throw new Error('device-ownership');
  const forwardsBefore = execFileSync(adb, ['forward', '--list'], {encoding: 'utf8', timeout: 8000}).trim();
  if (forwardsBefore) throw new Error('forward-ownership-unknown');
  const calibration = {
    w: num('RN_ANDROID_DISPLAY_W'), h: num('RN_ANDROID_DISPLAY_H'),
    x: num('RN_ANDROID_STICK_X'), y: num('RN_ANDROID_STICK_Y'), radius: num('RN_ANDROID_STICK_RADIUS'),
  };
  if (Object.values(calibration).some(value => value === null)) throw new Error('stick-calibration-incomplete');
  screen = {widthPx: calibration.w, heightPx: calibration.h};

  await mkdir(run.dir, {recursive: true});
  account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  lease = await acquireLease(path.join(root, '.secrets', 'android-exclusive.lease'), {runId});
  productLogAudit = await createProductLogAudit({
    adb, serial, packageName: pkg, runId, expectedOrigin: EXPECTED_ORIGIN,
  });
  await run.event({stage: 'ownership', status: 'local-lease-acquired'});
  device = await bindWalkDevice({adb, serial, packageName: pkg});
  const packageDump = execFileSync(adb, ['-s', serial, 'shell', 'dumpsys', 'package', pkg],
    {encoding: 'utf8', timeout: 8000});
  if (!packageDump.includes('QaDiagMainProvider') || !packageDump.includes('QaDiagUnityProvider'))
    throw new Error('qa-provider-missing');
  await run.event({stage: 'device', status: 'unity-pid-and-providers-verified'});

  // Own run-scoped QA and scene-CDP forwards; used for read-only probes and QA reads.
  qaForward = await openOwnedForward({adb, serial, remote: QA_REMOTE_FORWARD, name: 'face-qa'});
  forwardEvidence.push({kind: 'face-qa', remote: QA_REMOTE_FORWARD, evidence: qaForward.evidence});
  const tunnelRemote = 'localabstract:' + sceneDevtoolsSocket(device.pid);
  cdpForward = await openOwnedForward({adb, serial, remote: tunnelRemote, name: 'face-cdp'});
  forwardEvidence.push({kind: 'face-cdp', remote: tunnelRemote, evidence: cdpForward.evidence});
  qaClient = createQaClient({base: qaForward.base, timeoutMs: 5000});
  /** Read raw same-session QA host/status/stand triple (no projection, no writes). */
  const readRaw = async () => {
    const [rawHost, rawStatus, rawStand] = await Promise.all([
      qaClient.get('/__qa/host'), qaClient.get('/__qa/status'), qaClient.get('/__qa/stand?id=tattooist'),
    ]);
    return {rawHost, rawStatus, rawStand};
  };

  const preQa = await readRaw();
  const rawUi = await qaClient.get('/__qa/ui');
  const qaHost = projectQaHost(preQa.rawHost);
  const qaStatus = projectQaStatus(preQa.rawStatus);
  const qaUi = projectQaUi(rawUi);
  const viewport = qaStatus.host?.viewport ?? preQa.rawStatus?.host?.viewport ?? null;
  if (!viewport || !(viewport.dpr > 0)) throw new Error('face-viewport-unverified');
  const [logText, wmSizeText, windowDisplaysText] = await Promise.all([
    device.run(['logcat', '-d', '-v', 'time', '--pid', String(device.pid), '-s', 'RnWebView:I'], 5000),
    device.run(['shell', 'wm', 'size'], 5000),
    device.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
  ]);
  displayMapping = evaluateDisplayMapping({wmSizeText, windowDisplaysText, inputText: '', qaViewport: viewport});
  if (!displayMapping.ok) throw new Error(`face-display-mapping-${displayMapping.reason}`);
  if (displayMapping.display.width !== screen.widthPx || displayMapping.display.height !== screen.heightPx)
    throw new Error('face-screen-display-mismatch');
  const accountTag = qaStatus.connection?.accountTag ?? null;
  const bindingResult = evaluateUnityEnvironmentBinding({
    status: qaStatus, host: qaHost, logText, expectedAccountTag: accountTag,
    expectedOrigin: EXPECTED_ORIGIN, displayMapping,
  });
  if (!bindingResult.ok || !bindingResult.binding)
    throw new Error(`env-block: face-environment-${bindingResult.reasons?.[0] ?? 'binding-unverified'}`);
  environmentBinding = {
    ok: true, source: 'qa-host-status+current-pid-startRealmClient-log+display-mapping',
    reasons: bindingResult.reasons ?? [], bindingTag: createHash('sha256')
      .update(JSON.stringify({accountTag, connectionId: `${qaStatus.connection?.wireEpoch}:${qaStatus.connection?.initLoadGen}:${qaStatus.connection?.locSeq}`, scene: qaStatus.scene?.locId}))
      .digest('hex').slice(0, 12),
    display: displayMapping.display, viewport: displayMapping.viewport,
    realmScene: qaStatus.connection?.realmScene ?? null,
  };
  await run.event({stage: 'environment', status: 'test-binding-verified'});

  const preStand = preQa.rawStand;
  const preFaceProfile = evaluateFacing({
    player: {x: preQa.rawStatus?.player?.x, z: preQa.rawStatus?.player?.z},
    target: {x: preStand?.target?.x, z: preStand?.target?.z},
    cameraYawRad: preQa.rawStatus?.player?.camYaw,
    actorYawRad: preQa.rawStatus?.player?.charYaw,
  });
  preState = {
    qa: summarizeFaceQa({rawHost: preQa.rawHost, rawStatus: preQa.rawStatus, rawStand: preQa.rawStand}),
    ui: {panelsOpen: qaUi.panelsOpen, topPanel: qaUi.topPanel, dialogue: qaUi.dialogue,
      hudMenu: qaUi.hudMenu, hudTargets: qaUi.hudTargets, touchControls: qaUi.touchControls},
    facing: preFaceProfile,
  };

  // Lazy real drag channel: the scrcpy server is opened only on the first drag.
  /** Open the run's scrcpy touch channel lazily and record its ownership. */
  const ensureTouch = async () => {
    if (touch) return touch;
    try { touch = await openWalkTouch(device, {serverJar, calibration}); }
    catch (error) {
      const message = typeof error?.message === 'string' ? error.message : '';
      throw new Error(/^[a-z][a-z0-9-]{1,80}$/.test(message)
        ? `env-block: ${message}` : 'env-block: face-touch-open-failed');
    }
    touchOpened = true;
    touchClosed = false;
    return touch;
  };
  const touchAdapter = {
    async drag(spec, {signal} = {}) {
      const channel = await ensureTouch();
      return channel.drag(spec, {signal});
    },
    async release() {
      if (!touch) return {released: true, alreadyReleased: true};
      return touch.release();
    },
  };
  const observeSurface = async ({expression}) => {
    const session = createSceneCdpSession({
      base: cdpForward.base, packageName: pkg, timeoutMs: 5000, expression,
    });
    const observed = await session.observe();
    cdpSessionEvidence = session.evidence();
    return observed;
  };

  stageResult = await withTimeout(runFaceActionStage({
    readRaw,
    observeSurface,
    touch: touchAdapter,
    clock: () => performance.now(),
    record: recordFaceEvent,
    onRead: async entry => {
      await recordRead({
        type: 'face-read', sampleSeq: entry.sampleSeq, sampleMonoMs: entry.sampleMonoMs,
        observedAtMonoMs: entry.observedAtMonoMs, readDurationMs: entry.readDurationMs,
        sample: sampleForLog(entry.sample),
      });
    },
    onState: null,
    screen, expectedOpenid: account.openid, environmentVerified: environmentBinding.ok === true,
  }), 30000, 'env-block: face-flow-timeout');
  faceOptions = stageResult.options ?? FACE_STAGE_OPTIONS;
  faceResult = stageResult.flow ?? null;
  initialSample = stageResult.firstSample ?? null;
  if (stageResult.surface) {
    safeRegion = {...stageResult.surface.region};
    surfaceEvidence = {
      origin: stageResult.surface.origin, viewport: stageResult.surface.viewport,
      controls: stageResult.surface.controls ?? [],
      probe: stageResult.surface.probe, region: safeRegion,
      maxStepPx: faceOptions.maxStepPx,
      probePointCount: stageResult.surface.probePointCount,
      controlCount: stageResult.surface.controlCount,
    };
  }
  await writeFile(path.join(run.dir, 'face-surface.json'),
    jsonSafe({surface: surfaceEvidence, surfaceEvaluation: stageResult.surfaceEvaluation ?? null,
      cdp: cdpSessionEvidence}) + '\n', {flag: 'wx'});
  await run.event({stage: 'face-flow', status: stageResult.ok === true ? 'facing-verified' : 'failed',
    reason: stageResult.ok === true ? undefined : 'face-action-not-verified'});
} catch (error) {
  failureError = sanitizeError(error);
  try { await recordFaceEvent({type: 'face-run-error', error: failureError}); } catch { /* best effort */ }
  const message = String(error?.message ?? '');
  reason = /^[a-z0-9-]{1,100}$/.test(message) ? message : 'face-verification-unavailable';
  status = touchOpened || stageResult ? 'failed' : 'env-block';
  await run.event({stage: 'face-run', status: status === 'failed' ? 'failed' : 'blocked', reason}).catch(() => {});
} finally {
  // Close the real touch channel first; release must be verified.
  if (touch) {
    try {
      await touch.close();
      touchClosed = true;
    } catch {
      cleanupFailures.push('touch-cleanup-unverified');
      cleanup = 'failed';
    }
  }
  // Independent post-run read-only QA check (no writes/touch) on the owned forward.
  let postError = null;
  if (qaClient && (touchOpened || stageResult)) {
    try {
      const [rawHost, rawStatus, rawUi, rawStand] = await Promise.all([
        qaClient.get('/__qa/host'), qaClient.get('/__qa/status'),
        qaClient.get('/__qa/ui'), qaClient.get('/__qa/stand?id=tattooist'),
      ]);
      const projectedUi = projectQaUi(rawUi);
      postUi = {panelsOpen: projectedUi.panelsOpen, topPanel: projectedUi.topPanel,
        dialogue: projectedUi.dialogue, hudMenu: projectedUi.hudMenu, hudTargets: projectedUi.hudTargets,
        summary: summarizeFaceQa({rawHost, rawStatus, rawStand})};
      try {
        const rawSample = buildFaceReadSample({
          rawHost, rawStatus, rawStand, expectedOpenid: account.openid,
          environmentVerified: environmentBinding?.ok === true, screen, safeDragRegion: safeRegion,
          sampleSeq: 999001, sampleMonoMs: Math.floor(performance.now()),
          observedAtMonoMs: Math.ceil(performance.now() + 300),
        });
        const postFacing = evaluateFaceRead(rawSample);
        if (postFacing.player && postFacing.target) {
          postSample = {
            sample: sampleForLog(rawSample),
            facing: evaluateFacing({
              player: postFacing.player, target: postFacing.target,
              cameraYawRad: postFacing.cameraYawRad, actorYawRad: postFacing.actorYawRad,
            }),
          };
        }
      } catch (error) {
        postSample = {error: String(error?.message ?? 'post-sample-failed')};
      }
    } catch (error) {
      postError = sanitizeError(error);
    }
  }
  // Close only the owned CDP/QA forwards and verify each removal.
  for (const [kind, forward] of [['face-cdp', cdpForward], ['face-qa', qaForward]]) {
    if (!forward) continue;
    try {
      const closeResult = await forward.close();
      forwardEvidence.push({kind: kind + '-close', ok: closeResult.ok, reason: closeResult.reason});
      if (!closeResult.ok) {
        cleanupFailures.push('forward-cleanup-unverified');
        cleanup = 'failed';
      }
    } catch (error) {
      forwardEvidence.push({kind: kind + '-close', ok: false, error: sanitizeError(error)});
      cleanupFailures.push('forward-cleanup-unverified');
      cleanup = 'failed';
    }
  }
  cdpForward = null; qaForward = null;

  let productLogs = {status: 'unavailable', gate: {ok: false, status: 'unavailable'}};
  if (productLogAudit) {
    try {
      if (device) await device.verify();
    } catch {
      cleanupFailures.push('unity-binding-cleanup-unverified');
      cleanup = 'failed';
    }
    try {
      const artifact = await productLogAudit.finish({
        unityPid: device?.pid,
        evaluationOptions: {expectedOrigin: EXPECTED_ORIGIN, requireOrigin: true,
          requireNoAnomalies: true},
      });
      await writeProductLogArtifact({dir: run.dir, artifact});
      productLogs = {status: artifact.summary?.status ?? 'unknown', gate: artifact.gate ?? {ok: false},
        artifact: 'product-logs.json',
        requirement: 'origin+no-anomalies only; journal lifecycle is not expected during a scene-stationary facing run'};
    } catch {
      productLogs = {status: 'unavailable', gate: {ok: false, status: 'unavailable'}};
    }
  }
  // Product-log gate is required only when the run actually reached a device
  // action/stage; an early env-block before Unity binding keeps its primary reason.
  const productLogRequired = touchOpened || stageResult?.flow != null;
  if (productLogRequired && productLogs.gate?.ok !== true) cleanupFailures.push('product-log-gate-unverified');
  if (lease) {
    try { await lease.release(); } catch { cleanupFailures.push('lease-cleanup-unverified'); }
  }
  let forwardsAfterCount = null;
  try {
    const raw = adb ? execFileSync(adb, ['forward', '--list'], {encoding: 'utf8', timeout: 8000}) : '';
    forwardsAfterCount = raw.split(/\r?\n/).filter(line => line.trim()).length;
  } catch { forwardsAfterCount = null; }
  if (forwardsAfterCount === null) cleanupFailures.push('forward-table-unreadable');
  else if (forwardsAfterCount > 0) cleanupFailures.push('forwards-remaining');
  if (cleanupFailures.length > 0) cleanup = 'failed';

  // Terminal status: verified face action + verified cleanup + product logs.
  if (!failureError) {
    const faceVerified = stageResult?.ok === true && stageResult?.flow?.ok === true &&
      stageResult?.flow?.facingVerified === true;
    if (faceVerified && cleanup !== 'failed' && productLogs.gate?.ok === true) {
      status = 'observed';
      reason = 'face-action-verified';
    } else if (faceVerified) {
      status = 'failed';
      reason = cleanup === 'failed' ? 'cleanup-unverified' : 'product-log-unverified';
    } else {
      status = 'failed';
      reason = 'face-action-failed';
    }
  } else if (cleanup === 'failed' && (status === 'env-block' || status === 'observed' || status === 'passed')) {
    status = 'failed';
    reason = 'cleanup-unverified';
  }

  const summary = {
    runId, scope: 'face-action-current-live-state', targetId: 'tattooist',
    noLogin: true, noReset: true, noTp: true, noWalk: true, noDialogue: true,
    environment: environmentBinding,
    displayMapping: {ok: displayMapping?.ok === true, reason: displayMapping?.reason ?? null,
      display: displayMapping?.display ?? null, viewport: displayMapping?.viewport ?? null,
      rotation: displayMapping?.rotation ?? null},
    surface: surfaceEvidence ? {origin: surfaceEvidence.origin, viewport: surfaceEvidence.viewport,
      region: surfaceEvidence.region, maxStepPx: surfaceEvidence.maxStepPx,
      probe: surfaceEvidence.probe, probePointCount: surfaceEvidence.probePointCount,
      controlCount: surfaceEvidence.controlCount} : null,
    surfaceEvaluation: stageResult?.surfaceEvaluation ?? null,
    cdp: cdpSessionEvidence,
    preState,
    faceStage: stageResult ? {status: stageResult.status, reason: stageResult.reason,
      ok: stageResult.ok === true, reads: stageResult.reads ?? 0} : null,
    faceOptions,
    initialSample: sampleForLog(initialSample),
    faceResult: safeFlowSummary(faceResult),
    postSample, postUi, postError,
    cleanup: {status: cleanup, failures: cleanupFailures, touchOpened, touchClosed,
      forwardsAfterCount, forwardsBefore: 0},
    forwardEvidence: forwardEvidence.map(item => ({kind: item.kind, remote: item.remote,
      ownership: item.evidence?.ownership ?? null, cleanup: item.evidence?.cleanup ?? null,
      ok: item.ok ?? null, reason: item.reason ?? null})),
    productLogs,
    status, reason,
  };
  await writeFile(path.join(run.dir, 'result-summary.json'), jsonSafe(summary) + '\n', {flag: 'w'});
  const result = await run.finish({status, reason, cleanup});
  console.log(JSON.stringify({
    runId, status: result.status, reason: result.reason, cleanup: result.cleanup,
    faceOk: faceResult?.ok ?? null, faceReason: faceResult?.reason ?? (stageResult?.reason ?? null),
    cameraAligned: faceResult?.cameraAligned ?? null, actorAligned: faceResult?.actorAligned ?? null,
    steps: faceResult?.steps ?? null, totalDragPx: faceResult?.totalDragPx ?? null,
    gainRadPerPx: faceResult?.gainRadPerPx ?? null,
    productLogsGate: productLogs.gate?.ok ?? false, forwardAfter: forwardsAfterCount,
  }));
  if (status === 'failed' || status === 'env-block') process.exitCode = 2;
}
