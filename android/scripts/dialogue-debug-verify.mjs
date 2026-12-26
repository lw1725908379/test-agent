/**
 * Purpose: state-only (text-as-info) advancement of the CURRENT live broker
 * dialogue through `flows/prison-broker.mjs` in interface-first mode
 * (`stateOnly: true`). No dialogue text is matched, compared or asserted:
 * entry/options are selected by QA state (menu id/option id, visible+enabled+
 * unlocked answer geometry, index order) and every answer is a real ADB tap on
 * the QA-provided rect. Advancement is verified only by product state:
 * dialogue open/closed, answer structure and `guide.done` task-state delta
 * (captured from read-only QA `/__qa/status`). All speaker/line/answer/button
 * texts are recorded as `textInfo` evidence only. It does not login, reset,
 * TP, walk or call `talk.outcome` directly; because it drives the real UI it
 * can advance the live task state (e.g. guide.done gains the next step).
 * Layer: standalone CLI (`--confirm` required); writes run-owned evidence
 * under .reports/runs/<runId>/ and releases only its own forwards/lease.
 */
import path from 'node:path';
import {appendFile, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {createQaDiagChannel, projectQaStatus} from '../device/qa-diag.mjs';
import {openOwnedForward, QA_REMOTE_FORWARD, sceneDevtoolsSocket} from '../device/scene-leave-cdp.mjs';
import {buildBrokerReadSnapshot, createBrokerUiSession} from '../device/broker-ui.mjs';
import {evaluateDisplayMapping} from '../device/scene-leave-ui.mjs';
import {readQaNavigationPlan} from '../device/qa-navigation.mjs';
import {runBrokerDialogueTurn} from '../flows/prison-broker.mjs';
import {captureScreenshotEvidence} from '../flows/row-012-014-preflight.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(androidRoot);
if (!process.argv.includes('--confirm')) {
  console.error('state-only dialogue advancement taps real QA-rect answers through the live UI and may advance guide.done to the next task state. Re-run with --confirm.');
  process.exit(2);
}
const env = process.env;
const effective = loadEffectiveConfig({env});
const adb = env.RN_ANDROID_ADB || effective.config.adbPath;
const serial = env.RN_ANDROID_SERIAL || effective.config.serial;
const pkg = env.RN_ANDROID_PACKAGE || effective.config.packageName;
if (!adb || !serial) { console.error('adb/serial not configured (.config/android.json or RN_ANDROID_*)'); process.exit(2); }
const runId = env.RN_ANDROID_RUN_ID || `dialogue-debug-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`;
const reportsDir = path.join(androidRoot, '.reports', 'runs');
const run = await createRun({reportsDir, runId, kind: 'npc-dialogue-state-advance'});

const safeEvent = value => {
  if (Array.isArray(value)) return value.map(safeEvent);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['openid', 'token', 'password', 'serial', 'account', 'accountTag', 'sceneToken', 'agentId', 'connectionId', 'sceneInstance', 'generationToken'].includes(key))
    .map(([key, item]) => [key, safeEvent(item)]));
};
const clock = () => performance.now();
let device = null, lease = null, qaForward = null, cdpForward = null;
let status = 'env-block', reason = 'dialogue-state-advance-incomplete', cleanup = 'passed';
let cdpSession = null, qaChannel = null, account = null;
let uiSeq = 0, eventsCount = 0;
const screenshotEntries = [], cleanupFailures = [];

/** Append one sanitized event to dialogue-events.jsonl. */
const record = async event => {
  const safe = {...safeEvent(event), runId};
  await appendFile(path.join(run.dir, 'dialogue-events.jsonl'), JSON.stringify({at: new Date().toISOString(), ...safe}) + '\n');
  eventsCount += 1;
};
/** Capture one raw local-only screenshot into the run dir. */
const takeShot = async (name, step) => {
  const entry = await captureScreenshotEvidence({
    adb, serial, name, step, runId,
    binding: {verified: true, unityPid: Number(device?.pid) ?? null, sceneTokenBound: true},
    capturedAt: new Date().toISOString(), timeoutMs: 10000,
    rawDir: path.join(run.dir, 'raw-screenshots'),
  });
  screenshotEntries.push({name, status: entry.status, bytes: entry.bytes, dimensions: entry.dimensions,
    file: entry.file, redaction: entry.redaction, reason: entry.reason ?? null});
  return entry;
};
/** Minimal abortable timer for state-machine polling. */
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, Math.max(0, ms));
  const onAbort = () => { clearTimeout(timer); reject(new Error('env-block: dialogue-debug-cancelled')); };
  signal?.addEventListener('abort', onAbort, {once: true});
});

let flowSummary = null, errorInfo = null, consoleSummary = null;
try {
  lease = await acquireLease(path.join(root, '.secrets', 'android-exclusive.lease'), {runId});
  await run.event({stage: 'ownership', status: 'local-lease-acquired'});
  device = await bindWalkDevice({adb, serial, packageName: pkg});
  await device.verify();
  account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  await mkdir(run.dir, {recursive: true});
  qaForward = await openOwnedForward({adb, serial, remote: QA_REMOTE_FORWARD, name: 'debug-qa'});
  const cdpRemote = `localabstract:${sceneDevtoolsSocket(device.pid)}`;
  cdpForward = await openOwnedForward({adb, serial, remote: cdpRemote, name: 'debug-cdp'});
  qaChannel = createQaDiagChannel({base: qaForward.base, timeoutMs: 7000});
  cdpSession = createBrokerUiSession({base: cdpForward.base, packageName: pkg, timeoutMs: 5000});

  /** Fresh live reach in the shape consumed by the broker state machine. */
  const readReach = async () => {
    const plan = await readQaNavigationPlan({
      adb, serial, targetId: 'tattooist', expectedOpenid: account.openid,
      verifyUnity: () => device.verify(), motionP0Verified: true, stickP1Verified: false, qaChannel,
    });
    const rawStatus = await qaChannel.get('/__qa/status');
    const stick = rawStatus?.player?.stick;
    return {
      ok: plan.binding?.accountMatch === true && plan.binding?.connectionStable === true &&
        plan.binding?.agentGenerationStable === true && plan.binding?.statusReady === true,
      walkStatus: 'arrived-at-stand-point',
      arrivedAtStand: plan.current?.canInteractNow === true,
      liveReach: plan.current?.canInteractNow === true ? 'reachable' : 'blocked',
      targetId: plan.target?.id ?? null,
      inputReleased: stick?.active === false,
      playerStable: plan.current?.grounded === true && Number.isFinite(plan.current?.speed2d) && plan.current.speed2d <= 0.22,
      binding: {
        sceneToken: plan.sceneToken, connectionId: 'qa-plan-binding', sceneInstance: 'prison:qa-plan-binding',
        accountMatch: plan.binding?.accountMatch === true, connectionStable: plan.binding?.connectionStable === true,
        agentGenerationStable: plan.binding?.agentGenerationStable === true, statusReady: plan.binding?.statusReady === true,
      },
    };
  };
  /** QA-only UI snapshot (no DOM observe; interface-first). */
  const readUi = async () => {
    const started = clock();
    await device.verify();
    const [wmSizeText, windowDisplaysText, rawHost, rawStatus, qaUi] = await Promise.all([
      device.run(['shell', 'wm', 'size'], 5000),
      device.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
      qaChannel.get('/__qa/host'), qaChannel.get('/__qa/status'), qaChannel.get('/__qa/ui'),
    ]);
    const qaViewport = rawStatus?.host?.viewport ?? null;
    const displayMapping = evaluateDisplayMapping({wmSizeText, windowDisplaysText, inputText: '', qaViewport});
    uiSeq += 1;
    return buildBrokerReadSnapshot({
      rawHost, rawStatus, qaUi, rawDom: null, displayMapping,
      sampleSeq: uiSeq, startedAtMs: started, nowMs: clock(), transportUpperMs: 200,
    });
  };
  /** Read-only task state exposed by QA (`guide.done` only; no flags.kol/stats). */
  const readTaskState = async () => {
    const raw = await qaChannel.get('/__qa/status');
    if (!raw || raw.ok !== true) return {ok: false, reason: 'oracle-invalid: task-state-unavailable'};
    const projected = projectQaStatus(raw);
    if (!projected.ok || !projected.guide || !Array.isArray(projected.guide.done))
      return {ok: false, reason: 'oracle-invalid: task-state-unavailable'};
    return {
      ok: true,
      guideDone: [...projected.guide.done],
      step: typeof raw?.guide?.step === 'string' ? raw.guide.step : null,
      authority: 'qa-status-guide-done-projection',
    };
  };
  const touch = {
    async tap({x, y, role}) {
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0)
        throw new Error('input-invalid: debug-touch-point-invalid');
      await device.verify();
      await device.run(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)]);
      return {delivered: true, released: true, cancelled: false, touchRequests: 1, atMonoMs: clock(), method: 'adb-input-tap'};
    },
    async release() { return {released: true, alreadyReleased: true}; },
  };
  /** Probe overlay (interface) bridge: open via `ctl.interact`, cleanup via `close_panel`. */
  const overlay = {
    async act(payload) {
      const result = await cdpSession.overlayIngest({type: 'act', action: payload.action, args: payload.args});
      await record({stage: 'interface-action', role: payload.role ?? null, action: payload.action, args: payload.args,
        sent: result.sent === true, reason: result.reason ?? null, origin: result.origin ?? null,
        targetTag: result.targetTag ?? null, uiSeq: payload.uiSeq ?? null});
      return {...result, method: 'cdp-overlay-act'};
    },
    async closePanel(panel = 'dialogue') {
      const result = await cdpSession.closePanel(panel);
      await record({stage: 'interface-close-panel', panel, sent: result.sent === true, reason: result.reason ?? null});
      return {...result, method: 'cdp-overlay-close-panel'};
    },
  };
  /** State-only contract: no answer labels/outcome text; advance until next task state or close. */
  const contract = {
    stage: 'state-advance',
    stateOnly: true,
    answerPolicy: 'first-enabled',
    stopWhen: 'either',
    requireTaskAdvance: false,
  };
  const onState = async (name, context) => {
    if (name === 'entry-ready') await takeShot('entry', 'advance:entry-ready');
    else if (name === 'dialogue-open') await takeShot('open', 'advance:dialogue-open');
    else if (name === 'advance-step') {
      const stepNumber = context?.step?.step ?? screenshotEntries.length;
      await takeShot(`step-${stepNumber}`, `advance:step-${stepNumber}-observed`);
    }
  };
  const flowResult = await runBrokerDialogueTurn({
    contract, readReach, readUi, readTaskState, touch, overlay,
    clock, sleep, record, onState,
    options: {
      pollMs: 120, maxUiAgeMs: 2500, tapTimeoutMs: 5000, releaseTimeoutMs: 1500,
      answerReadyTimeoutMs: 15000, outcomeTimeoutMs: 9000,
      maxDialogueSteps: 6, sameShapeSettleMs: 2200, taskSyncGraceMs: 900,
    },
  });
  await takeShot('final', 'advance:final');

  const taskState = flowResult.taskState ?? null;
  const before = Array.isArray(taskState?.before) ? taskState.before : [];
  const after = Array.isArray(taskState?.after) ? taskState.after : [];
  const added = Array.isArray(taskState?.added) ? taskState.added : [];
  const removed = Array.isArray(taskState?.removed) ? taskState.removed : [];
  const steps = Array.isArray(flowResult.advance?.steps) ? flowResult.advance.steps : [];
  const terminal = flowResult.advance?.terminal ?? null;
  const states = Array.isArray(flowResult.states) ? flowResult.states : [];
  const checks = {
    statusPassed: flowResult.status === 'passed' && flowResult.ok === true,
    entryByQaState: flowResult.entry?.via === 'interface' && flowResult.entry?.source === 'qa-interface' &&
      flowResult.entry?.rect === null && flowResult.entry?.menuId === 'inter:tattooist' && flowResult.entry?.optionId === 'speak',
    openedViaInterface: flowResult.open?.via === 'interface' && flowResult.open?.openedByThisRun === true &&
      flowResult.open?.transition === 'closed-to-open' && flowResult.open?.receipt?.sent === true,
    realTapsOnly: steps.length > 0 && steps.every(step => step.action?.via === 'touch' &&
      step.action?.receipt?.released === true && step.action?.receipt?.touchRequests === 1) &&
      flowResult.touchRequests === steps.length && flowResult.interfaceRequests === 1,
    stateAdvanceTerminal: terminal === 'task-state-advanced' || terminal === 'dialogue-closed',
    taskStateDeltaConsistent: removed.length === 0 && Array.isArray(taskState?.before) && Array.isArray(taskState?.after) &&
      added.every(id => after.includes(id) && !before.includes(id)),
    textOnlyAsInfo: flowResult.advance?.textAsInfoOnly === true &&
      steps.every(step => step.textInfo && step.textInfo.before && step.textInfo.after && step.after?.dialogue),
    cleanupVerified: flowResult.cleanup?.touchRelease === 'verified' && flowResult.cleanup?.dialogueLeftOpen === false,
    statesComplete: ['broker-reachable', 'entry-ready', 'open-requested', 'dialogue-open', 'answer-ready',
      'answer-requested', 'answer-observed'].every(name => states.includes(name)),
  };
  const allPassed = Object.values(checks).every(Boolean);
  status = allPassed ? 'observed' : 'failed';
  reason = allPassed ? 'dialogue-state-advanced-by-product-state' : 'dialogue-state-advance-unverified';

  const stepSummaries = steps.map(step => ({
    step: step.step,
    action: {via: step.action?.via, answerIndex: step.action?.answerIndex, answerId: step.action?.answerId,
      rect: step.action?.rect, released: step.action?.receipt?.released === true,
      touchRequests: step.action?.receipt?.touchRequests ?? null},
    before: {open: step.before?.dialogue?.open === true, answerCount: step.before?.dialogue?.answerCount ?? 0,
      guideDone: step.before?.guideDone ?? []},
    after: {open: step.after?.dialogue?.open === true, answerCount: step.after?.dialogue?.answerCount ?? 0,
      closed: step.after?.closed === true, uiStateChanged: step.after?.uiStateChanged === true,
      guardReason: step.after?.guardReason ?? null, guideDone: step.after?.guideDone ?? [],
      guideDoneAdded: step.after?.guideDoneAdded ?? []},
    textInfo: step.textInfo,
  }));
  flowSummary = {
    runId, scope: 'state-only-dialogue-advance', noLogin: true, noReset: true, noTp: true, noWalk: true,
    noDirectOutcomeCommand: true, textValidation: 'none (text recorded as textInfo only)',
    stateInputs: ['qa.dialogue.open', 'qa.dialogue.optionsVisible', 'qa.dialogue.answers[index,id,disabled,locked,rect]',
      'qa.hudMenu.id/options[id,blocked]', 'qa.guideDone'],
    contract, checks, terminal,
    taskState: {authority: taskState?.authority ?? null, step: taskState?.step ?? null, before, after, added, removed,
      reads: taskState?.reads ?? 0, advanced: added.length > 0},
    steps: stepSummaries,
    flowCleanup: flowResult.cleanup ?? null,
  };
  consoleSummary = {
    runId, status, reason, terminal, checks,
    taskState: {before, after, added, removed, advanced: added.length > 0, reads: taskState?.reads ?? 0},
    steps: stepSummaries.map(step => ({step: step.step, answerIndex: step.action.answerIndex,
      rect: step.action.rect, closed: step.after.closed, uiStateChanged: step.after.uiStateChanged,
      guardReason: step.after.guardReason, guideDoneAdded: step.after.guideDoneAdded,
      textInfo: step.textInfo})),
    flowCleanup: flowResult.cleanup && {touchRelease: flowResult.cleanup.touchRelease,
      panelsClosedByThisFlow: flowResult.cleanup.panelsClosedByThisFlow,
      dialogueLeftOpen: flowResult.cleanup.dialogueLeftOpen,
      interfaceRequests: flowResult.cleanup.interface?.requests},
  };
} catch (error) {
  errorInfo = sanitizeError(error);
  reason = String(error?.message ?? 'dialogue-state-advance-failed').replace(/[^a-z0-9:-]/gi, '-').slice(0, 100);
  status = 'failed';
  await record({stage: 'debug-error', error: errorInfo}).catch(() => {});
} finally {
  for (const [kind, forward] of [['cdp', cdpForward], ['qa', qaForward]]) {
    if (!forward) continue;
    try { const r = await forward.close(); if (r?.ok !== true) { cleanupFailures.push(`${kind}-forward-cleanup-failed`); cleanup = 'failed'; } }
    catch { cleanupFailures.push(`${kind}-forward-cleanup-failed`); cleanup = 'failed'; }
  }
  if (lease) { try { await lease.release(); } catch { cleanupFailures.push('lease-release-failed'); cleanup = 'failed'; } }
  let forwardsAfter = null;
  try { forwardsAfter = (await device?.run(['forward', '--list'], 5000) ?? '').split(/\r?\n/).filter(x => x.includes('tcp:')).length; }
  catch { forwardsAfter = null; }
  if (forwardsAfter !== 0) { cleanupFailures.push('forwards-remaining-or-unreadable'); cleanup = 'failed'; }
  if (cleanup === 'failed' && status === 'observed') { status = 'failed'; reason = 'cleanup-unverified'; }
  const summary = {
    ...(flowSummary ?? {runId, scope: 'state-only-dialogue-advance', error: errorInfo}),
    cleanup: {status: cleanup, failures: cleanupFailures, forwardsAfter},
    screenshots: screenshotEntries, eventsCount, status, reason,
  };
  await mkdir(run.dir, {recursive: true});
  await writeFile(path.join(run.dir, 'result-summary.json'), JSON.stringify(safeEvent(summary), null, 2) + '\n');
  const finished = await run.finish({status, reason, cleanup});
  const shots = summary.screenshots.map(s => ({name: s.name, status: s.status, bytes: s.bytes, file: s.file}));
  if (consoleSummary) {
    console.log(JSON.stringify({...consoleSummary, status: finished.status, reason: finished.reason,
      cleanup: finished.cleanup, cleanupFailures, forwardsAfter, screenshots: shots}));
  } else {
    console.log(JSON.stringify({runId, status: finished.status, reason: finished.reason, cleanup: finished.cleanup,
      cleanupFailures, forwardsAfter, error: errorInfo, screenshots: shots}));
  }
  if (status !== 'observed') process.exitCode = 2;
}
