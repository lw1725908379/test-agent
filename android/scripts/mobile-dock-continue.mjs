/**
 * Purpose: continue the current live Android prison session directly to the
 * next map (speedboat dock -> boat -> motel) WITHOUT exit/reset/relogin. It
 * verifies the caller supplied `--confirm` because it sends real touch/taps
 * that change game progression. It reads only QA/CDP/ADB diagnostics, never
 * writes game state or yaw directly. The walk uses the shared walk-orient
 * adapter (mature facing stage toward route lookahead points), then the mature
 * face stage targets `exit_e`, then QA state `ctl.interact` + real tap on the
 * mobile `乘艇离开` button. If the shell returns instead of motel it records a
 * sanitized shell-URL and hybrid-journal diagnosis under the run directory.
 * Layer: standalone CLI (`--confirm` required); owns only its lease/forwards/
 * touch channels and run directory.
 */
import path from 'node:path';
import {appendFile, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {loadEffectiveConfig, configToEnv} from '../framework/device-config.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {openWalkTouch} from '../device/walk-touch.mjs';
import {createQaDiagChannel, projectQaStatus} from '../device/qa-diag.mjs';
import {openOwnedForward, QA_REMOTE_FORWARD, sceneDevtoolsSocket, createSceneCdpSession} from '../device/scene-leave-cdp.mjs';
import {createBrokerUiSession} from '../device/broker-ui.mjs';
import {readQaNavigationPlan} from '../device/qa-navigation.mjs';
import {runQaWalkToTarget} from '../flows/qa-walk-run.mjs';
import {runFaceActionStage} from '../flows/face-action-stage.mjs';
import {createWalkOrientAdapter} from '../flows/face-walk-orient.mjs';
import {evaluateWalkPlan, evaluateWalkStage, summarizeWalkEvents} from '../flows/row-012-014-preflight.mjs';
import {connectShell} from '../device/app.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(androidRoot);
if (!process.argv.includes('--confirm')) {
  console.error('This script drives real touch/taps from the current game state and can advance past the prison dock. Re-run with --confirm.');
  process.exit(2);
}
const env = process.env;
const effective = loadEffectiveConfig({env});
Object.assign(env, configToEnv(effective.config));
const adb = env.RN_ANDROID_ADB || effective.config.adbPath;
const serial = env.RN_ANDROID_SERIAL || effective.config.serial;
const pkg = env.RN_ANDROID_PACKAGE || effective.config.packageName;
const serverJar = env.RN_ANDROID_SCRCPY_SERVER || effective.config.scrcpyServer;
if (!adb || !serial || !pkg || !serverJar) {
  console.error('adb/serial/package/scrcpyServer not configured (.config/android.json or RN_ANDROID_*)');
  process.exit(2);
}
const calibration = {
  w: Number(env.RN_ANDROID_DISPLAY_W), h: Number(env.RN_ANDROID_DISPLAY_H),
  x: Number(env.RN_ANDROID_STICK_X), y: Number(env.RN_ANDROID_STICK_Y),
  radius: Number(env.RN_ANDROID_STICK_RADIUS),
};
if (!Object.values(calibration).every(n => Number.isSafeInteger(n) && n > 0)) {
  console.error('display/stick calibration incomplete');
  process.exit(2);
}
const runId = env.RN_ANDROID_RUN_ID || `mobile-dock-${new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}`;
const reportsDir = path.join(androidRoot, '.reports', 'runs');
const run = await createRun({reportsDir, runId, kind: 'mobile-dock-continue'});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const SENSITIVE = ['openid', 'token', 'password', 'serial', 'account', 'accountTag', 'sceneToken', 'agentId',
  'connectionId', 'sceneInstance', 'generationToken'];
const safeEvent = value => {
  if (Array.isArray(value)) return value.map(safeEvent);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SENSITIVE.includes(key))
    .map(([key, item]) => [key, safeEvent(item)]));
};
const sanitizeLogLine = line => String(line ?? '')
  .replace(/\b(openid|token|session|authorization|bearer)\s*[=:]\s*[^\s,;"&]+/gi, '$1=<redacted>')
  .replace(/\s+/g, ' ').trim().slice(0, 240);

let device = null, lease = null, qaForward = null, cdpForward = null, account = null;
let qaChannel = null, cdpSession = null;
const cleanupFailures = [];
let status = 'failed', reason = 'mobile-dock-incomplete', cleanup = 'passed';
let summary = null, errorInfo = null;
let eventsCount = 0;
const events = [];
const orientStages = [];

const record = async event => {
  const entry = {at: new Date().toISOString(), ...safeEvent(event)};
  events.push(entry);
  try { await appendFile(path.join(run.dir, 'continue-events.jsonl'), JSON.stringify(entry) + '\n'); } catch {}
  eventsCount += 1;
};

let bound = null;
try {
  lease = await acquireLease(path.join(root, '.secrets', 'android-exclusive.lease'), {runId});
  bound = await bindWalkDevice({adb, serial, packageName: pkg});
  device = bound;
  await device.verify();
  account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
  await mkdir(run.dir, {recursive: true});
  const abortController = new AbortController();
  qaForward = await openOwnedForward({adb, serial, remote: QA_REMOTE_FORWARD, name: 'continue-qa', signal: abortController.signal});
  qaChannel = createQaDiagChannel({base: qaForward.base, timeoutMs: 7000, signal: abortController.signal});
  cdpForward = await openOwnedForward({
    adb, serial, remote: `localabstract:${sceneDevtoolsSocket(device.pid)}`, name: 'continue-cdp', signal: abortController.signal,
  });
  cdpSession = createBrokerUiSession({base: cdpForward.base, packageName: pkg, timeoutMs: 5000, signal: abortController.signal});
  const verifyUnity = () => device.verify();
  const observeSurface = async ({expression}) => {
    const session = createSceneCdpSession({
      base: cdpForward.base, packageName: pkg, timeoutMs: 5000,
      signal: abortController.signal, expression,
    });
    return session.observe();
  };
  // Semantic/color-only action reader: no display-text matching. Reads product
  // button semantics (data-rn-kind / data-studio-action / disabled) and computed
  // color from the live scene WebView; callers map CSS rect -> device px.
  const ACTION_BUTTONS_EXPRESSION = `(() => {
    const MAX = 24;
    const rectOf = el => {
      try {
        const r = el.getBoundingClientRect();
        if (!r || !(r.width > 1) || !(r.height > 1)) return null;
        return { x: r.left, y: r.top, w: r.width, h: r.height };
      } catch { return null; }
    };
    const visible = el => {
      if (!el) return false;
      try {
        const st = window.getComputedStyle(el);
        if (!st || st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || Number(st.opacity) === 0) return false;
        return Boolean(rectOf(el));
      } catch { return false; }
    };
    const roots = [...document.querySelectorAll('[data-rn-component="feature-hint-card"], [data-rn-component="prison-escape-dialog"], [data-panel="prisonBreak"], [data-panel="hintCard"]')];
    const out = [];
    const seen = new Set();
    for (const root of roots) {
      if (!visible(root)) continue;
      const comp = root.getAttribute("data-rn-component") || root.getAttribute("data-panel") || null;
      for (const el of root.querySelectorAll("button, [role='button']")) {
        if (seen.has(el) || !visible(el)) continue;
        seen.add(el);
        const r = rectOf(el);
        const st = window.getComputedStyle(el);
        let face = null;
        try { face = window.getComputedStyle(el, "::before"); } catch {}
        const kind = el.getAttribute("data-rn-kind") || el.getAttribute("data-studio-action") || (el.classList.contains("rn-action-primary") ? "primary" : null);
        const ariaDisabled = el.getAttribute("aria-disabled") === "true";
        const disabled = el.disabled === true || el.hasAttribute("disabled") || ariaDisabled ||
          el.classList.contains("rn-action-unavailable") || el.classList.contains("is-locked") || kind === "unavailable";
        out.push({
          component: comp, kind, action: el.getAttribute("data-action") || null,
          studioAction: el.getAttribute("data-studio-action") || null,
          disabled: disabled === true, ariaDisabled,
          bg: st ? st.backgroundColor : null,
          bgFace: face ? face.backgroundColor : null,
          bgVar: st ? st.getPropertyValue("--_btn-bg").trim() || null : null,
          color: st ? st.color : null, rect: r,
        });
        if (out.length >= MAX) break;
      }
      if (out.length >= MAX) break;
    }
    return {
      ok: true,
      origin: typeof location.origin === "string" ? location.origin : "",
      url: typeof location.href === "string" ? location.href.slice(0, 200) : "",
      viewport: {
        cssW: Math.max(0, Math.round(window.innerWidth || 0)),
        cssH: Math.max(0, Math.round(window.innerHeight || 0)),
        dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
      },
      buttons: out,
    };
  })()`;
  const parseRgb = value => {
    const raw = String(value || '').trim().toLowerCase();
    const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(raw);
    if (hex) {
      const n = hex[1];
      return {r: parseInt(n.slice(0, 2), 16), g: parseInt(n.slice(2, 4), 16), b: parseInt(n.slice(4, 6), 16),
        a: hex[2] === undefined ? 1 : parseInt(hex[2], 16) / 255};
    }
    const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(raw);
    if (!m) return null;
    return {r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4])};
  };
  const isSignalRed = value => {
    const c = parseRgb(value);
    return Boolean(c && Math.abs(c.r - 207) <= 3 && c.g <= 3 && Math.abs(c.b - 50) <= 3 && c.a >= 0.99);
  };
  const buttonColor = b => [b.bgFace, b.bgVar, b.bg].find(isSignalRed) ?? b.bgFace ?? b.bgVar ?? b.bg ?? null;
  const toDevicePoint = (rect, viewport) => {
    if (!rect || !viewport) return null;
    const sx = viewport.cssW > 0 ? calibration.w / viewport.cssW : (viewport.dpr || 0);
    const sy = viewport.cssH > 0 ? calibration.h / viewport.cssH : (viewport.dpr || 0);
    if (!(sx > 0) || !(sy > 0)) return null;
    const x = Math.round((rect.x + rect.w / 2) * sx);
    const y = Math.round((rect.y + rect.h / 2) * sy);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > calibration.w || y > calibration.h) return null;
    return {x, y};
  };
  const readActionButtons = async () => {
    try { return await observeSurface({expression: ACTION_BUTTONS_EXPRESSION}); }
    catch { return null; }
  };
  const pickPrimary = (surface, components) => {
    if (!surface || !Array.isArray(surface.buttons)) return null;
    const names = Array.isArray(components) ? components : [components];
    const candidates = surface.buttons.filter(b => b && names.includes(b.component) && b.rect && !b.disabled);
    const primary = candidates.filter(b => b.kind === 'primary' || [b.bgFace, b.bgVar, b.bg].some(isSignalRed));
    const colored = primary.filter(b => [b.bgFace, b.bgVar, b.bg].some(isSignalRed));
    const chosen = (colored.length ? colored : primary)[0] ?? null;
    if (!chosen) return null;
    const dev = toDevicePoint(chosen.rect, surface.viewport);
    return dev ? {...chosen, colorUsed: buttonColor(chosen), devCx: dev.x, devCy: dev.y} : null;
  };
  const orientClock = () => performance.now();
  const orient = createWalkOrientAdapter({
    qaChannel, observeSurface, screen: {widthPx: calibration.w, heightPx: calibration.h},
    expectedOpenid: account.openid, environmentVerified: true, clock: orientClock,
    record: async event => record({phase: 'walk-orient', ...event}),
    onStage: async (stage, meta) => {
      const flow = stage?.flow ?? null;
      orientStages.push({
        call: meta?.call ?? null, ok: stage?.ok === true, reason: stage?.reason ?? null,
        target: meta?.target ? {x: Number(meta.target.x.toFixed(3)), z: Number(meta.target.z.toFixed(3))} : null,
        steps: flow?.steps ?? null, totalDragPx: flow?.totalDragPx ?? null,
        gainRadPerPx: flow?.gainRadPerPx ?? null, cameraErrorRad: flow?.cameraErrorRad ?? null,
        actorErrorRad: flow?.actorErrorRad ?? null,
        finalCameraYawRad: flow?.finalCameraYawRad ?? null, finalActorYawRad: flow?.finalActorYawRad ?? null,
      });
    },
  });

  const rawStatus = await qaChannel.get('/__qa/status');
  const statusBefore = projectQaStatus(rawStatus);
  await record({stage: 'current-state', locId: statusBefore?.scene?.locId ?? null,
    hostKind: statusBefore?.host?.kind ?? null, guideDone: statusBefore?.guide?.done ?? [],
    pos: statusBefore?.player ? {x: statusBefore.player.x, y: statusBefore.player.y, z: statusBefore.player.z} : null});

  const initialPlan = await readQaNavigationPlan({
    adb, serial, targetId: 'exit_e', expectedOpenid: account.openid, verifyUnity,
    motionP0Verified: true, stickP1Verified: false, qaChannel,
  });
  const planGate = evaluateWalkPlan(initialPlan, {expectedTarget: 'exit_e'});
  if (!planGate.ok) throw new Error(`data-precondition: dock-walk-plan-${planGate.reasons[0]}`);
  const stand = initialPlan.stand?.xyz ?? null;
  const cur = initialPlan.current?.xyz ?? null;
  const alreadyAtStand = initialPlan.current?.canInteractNow === true && Array.isArray(stand) && Array.isArray(cur) &&
    Math.hypot(cur[0] - stand[0], cur[2] - stand[2]) <= 1.2 && Math.abs(cur[1] - stand[1]) <= 0.35;

  let dockWalk = null, dockStage = null, livePlan = null, livePlanError = null;
  const dockTouch = {opened: false, closed: true};
  if (alreadyAtStand) {
    dockWalk = {status: 'arrived-at-stand-point', yPolicy: 'already-at-stand-no-move', p0Verified: false,
      route: {scene: initialPlan.sceneToken, points: []}, replanCount: 0};
    livePlan = initialPlan;
    const arrivalDistanceM = Math.round(Math.hypot(cur[0] - stand[0], cur[2] - stand[2]) * 1000) / 1000;
    dockStage = {ok: true, status: 'passed', reasons: [],
      evidence: {walkStatus: 'arrived-at-stand-point', yPolicy: 'already-at-stand-no-move', arrivalDistanceM,
        targetId: 'exit_e', liveReach: 'reachable', sceneTokenBound: true,
        touch: summarizeWalkEvents(events)}};
  } else {
    dockWalk = await runQaWalkToTarget({
      adb, serial, packageName: pkg, account: {openid: account.openid}, device, targetId: 'exit_e',
      serverJar, calibration, assumeFlatPlane: true, allowElevationChange: true, orient, record, qaChannel,
      adapters: {
        openTouch: async (boundDevice, options) => {
          dockTouch.opened = true; dockTouch.closed = false;
          const touch = await openWalkTouch(boundDevice, options);
          return {...touch, close: async () => {
            try { await touch.close(); dockTouch.closed = true; }
            catch (error) { dockTouch.closed = false; throw error; }
          }};
        },
      },
    });
    try {
      livePlan = await readQaNavigationPlan({
        adb, serial, targetId: 'exit_e', expectedOpenid: account.openid, verifyUnity,
        motionP0Verified: true, stickP1Verified: false, qaChannel,
      });
    } catch (error) { livePlanError = sanitizeError(error); }
  }
  if (!alreadyAtStand) {
    dockStage = evaluateWalkStage({
      walk: dockWalk, events, initialPlan, livePlan, expectedTarget: 'exit_e',
      walkSceneToken: dockWalk?.route?.scene ?? null, standToleranceM: 0.3,
    });
  }
  await record({stage: 'dock-walk-result', ok: dockStage.ok, reasons: dockStage.reasons,
    arrivalDistanceM: dockStage.evidence?.arrivalDistanceM ?? null,
    yPolicy: dockWalk?.yPolicy ?? null, routeReplans: dockWalk?.replanCount ?? null,
    orientCalls: orientStages.length, orientStages, touch: {...dockTouch},
    eventsSummary: summarizeWalkEvents(events)});
  if (!dockStage.ok || !dockTouch.closed) throw new Error('data-precondition: dock-walk-stage-unverified');

  // Final interaction facing: mature face stage toward exit_e.
  let faceTouch = null;
  const faceTouchState = {opened: false, closed: true};
  let faceStage = null;
  try {
    faceTouch = await openWalkTouch(device, {serverJar, calibration});
    faceTouchState.opened = true; faceTouchState.closed = false;
    const readFaceRaw = async () => {
      await device.verify();
      const [rawHost, rawStatusNow, rawStand] = await Promise.all([
        qaChannel.get('/__qa/host'), qaChannel.get('/__qa/status'), qaChannel.get('/__qa/stand?id=exit_e'),
      ]);
      return {rawHost, rawStatus: rawStatusNow, rawStand};
    };
    faceStage = await runFaceActionStage({
      readRaw: readFaceRaw, observeSurface,
      touch: {drag: (spec, opts) => faceTouch.drag(spec, opts), release: () => faceTouch.release()},
      clock: orientClock, record: async event => record({phase: 'dock-face', ...event}),
      screen: {widthPx: calibration.w, heightPx: calibration.h},
      expectedOpenid: account.openid, environmentVerified: true, targetId: 'exit_e',
    });
  } catch (error) {
    const message = typeof error?.message === 'string' ? error.message : 'dock-face-failed';
    faceStage = {ok: false, reason: /^[a-z-]+: [a-z0-9-]+$/.test(message) ? message : 'oracle-invalid: dock-face-unverified'};
  } finally {
    if (faceTouch) {
      try { await faceTouch.close(); faceTouchState.closed = true; }
      catch { faceTouchState.closed = false; cleanupFailures.push('dock-face-touch-cleanup-failed'); }
    }
  }
  await record({stage: 'dock-face-result', ok: faceStage?.ok === true, reason: faceStage?.reason ?? null,
    targetId: faceStage?.targetId ?? null,
    flow: faceStage?.flow ? {facingVerified: faceStage.flow.facingVerified,
      cameraAligned: faceStage.flow.cameraAligned, actorAligned: faceStage.flow.actorAligned,
      desiredYawRad: faceStage.flow.desiredYawRad, cameraErrorRad: faceStage.flow.cameraErrorRad,
      actorErrorRad: faceStage.flow.actorErrorRad, finalCameraYawRad: faceStage.flow.finalCameraYawRad,
      finalActorYawRad: faceStage.flow.finalActorYawRad, steps: faceStage.flow.steps,
      totalDragPx: faceStage.flow.totalDragPx, gainRadPerPx: faceStage.flow.gainRadPerPx,
      cleanup: faceStage.flow.cleanup} : null,
    touch: {...faceTouchState}});
  if (faceStage?.ok !== true) throw new Error(faceStage?.reason ?? 'oracle-invalid: dock-face-unverified');
  if (!faceTouchState.closed) throw new Error('input-invalid: dock-face-touch-unverified');

  // State-only interact menu + real tap on mobile 乘艇离开.
  let menuId = null, chosenOption = null, rawUi = null;
  const uiDeadline = Date.now() + 8000;
  do {
    rawUi = await qaChannel.get('/__qa/ui');
    const menu = rawUi?.hudMenu && typeof rawUi.hudMenu === 'object' ? rawUi.hudMenu : null;
    menuId = typeof menu?.id === 'string' ? menu.id : null;
    const options = Array.isArray(menu?.options) ? menu.options : [];
    chosenOption = options.find(option => option?.id && !option.blocked) ?? null;
    if (menuId === 'inter:exit_e' && chosenOption?.id) break;
    if (Date.now() >= uiDeadline) break;
    await sleep(500);
  } while (true);
  if (menuId !== 'inter:exit_e' || !chosenOption?.id) throw new Error('data-precondition: dock-interact-menu-unavailable');
  const interactReceipt = await cdpSession.overlayIngest({
    type: 'act', action: 'ctl.interact', args: {menu: menuId, option: chosenOption.id},
  });
  await record({stage: 'dock-interact-requested', menuId, optionId: chosenOption.id,
    sent: interactReceipt.sent === true, reason: interactReceipt.reason ?? null});
  if (interactReceipt.sent !== true) throw new Error('input-invalid: dock-interact-not-delivered');

  // State + semantic/color-only advance (no display-text matching): dismiss the
  // feature hint card if it covers the HUD, then tap the available primary action
  // of the prison-escape dialog once the top panel is prisonBreak.
  let departButton = null, panel = null, dismissedHintCards = 0;
  const panelDeadline = Date.now() + 12000;
  do {
    rawUi = await qaChannel.get('/__qa/ui');
    const topPanel = rawUi?.topPanel ?? null;
    const panelsOpen = rawUi?.panelsOpen === true;
    const surface = await readActionButtons();
    const hintPrimary = pickPrimary(surface, ['feature-hint-card', 'hintCard']);
    if ((topPanel === 'hintCard' || hintPrimary) && hintPrimary && dismissedHintCards < 3) {
      await verifyUnity();
      await device.run(['shell', 'input', 'touchscreen', 'tap', String(hintPrimary.devCx), String(hintPrimary.devCy)]);
      dismissedHintCards += 1;
      await record({stage: 'hintcard-dismiss-tap', delivered: true, via: 'adb-input-tap',
        component: hintPrimary.component, kind: hintPrimary.kind, color: hintPrimary.colorUsed,
        bgFace: hintPrimary.bgFace, bgVar: hintPrimary.bgVar, disabled: hintPrimary.disabled,
        x: hintPrimary.devCx, y: hintPrimary.devCy});
      await sleep(900);
      continue;
    }
    const departPrimary = pickPrimary(surface, ['prison-escape-dialog', 'prisonBreak']);
    if (topPanel === 'prisonBreak' && departPrimary) {
      panel = {topPanel, panelsOpen,
        buttons: (surface?.buttons ?? []).filter(b => ['prison-escape-dialog', 'prisonBreak'].includes(b?.component))
          .map(b => ({component: b.component, kind: b.kind, action: b.action, disabled: b.disabled,
            bgFace: b.bgFace, bgVar: b.bgVar}))};
      departButton = departPrimary;
      break;
    }
    if (topPanel === 'prisonBreak' || panelsOpen) {
      panel = {topPanel, panelsOpen,
        buttons: (surface?.buttons ?? []).map(b => ({component: b?.component ?? null, kind: b?.kind ?? null,
          disabled: b?.disabled ?? null, bgFace: b?.bgFace ?? null}))};
    }
    if (Date.now() >= panelDeadline) break;
    await sleep(500);
  } while (true);
  if (!departButton) throw new Error('data-precondition: boat-depart-button-unavailable');
  await record({stage: 'dock-depart-panel', panel, hintCardsDismissed: dismissedHintCards});
  await verifyUnity();
  await device.run(['shell', 'input', 'touchscreen', 'tap',
    String(departButton.devCx), String(departButton.devCy)]);
  await record({stage: 'boat-depart-tap', delivered: true, via: 'adb-input-tap',
    x: departButton.devCx, y: departButton.devCy,
    component: departButton.component, kind: departButton.kind, color: departButton.colorUsed,
    bgFace: departButton.bgFace, bgVar: departButton.bgVar, disabled: departButton.disabled});

  // Poll product state while collecting timeline and shell diagnosis.
  const motelStarted = Date.now();
  const motelDeadline = motelStarted + 90_000;
  let motelReady = false, lastStatus = null, guideDone = null;
  const timeline = [], guideSeen = [], uiPanelsSeen = [];
  let shellDiag = null, shellDiagAttempted = false, shellFirstSeenAt = null;
  const shellDiagOnce = async () => {
    if (shellDiagAttempted) return;
    shellDiagAttempted = true;
    let app = null;
    try {
      app = await connectShell({adb, serial, packageName: pkg});
      const page = app.page;
      const urlInfo = await page.evaluate(() => {
        const sp = new URLSearchParams(location.search);
        return {
          pathname: location.pathname,
          searchKeys: [...new Set([...sp.keys()])].sort().slice(0, 40),
          hasResume: sp.has('resume'), resumeValue: sp.get('resume'),
          hasRealmScene: sp.has('realm-scene'), hasMainMenu: sp.has('main-menu'),
          hasBackendRemote: sp.get('backend') === 'remote',
          hybridRequired: window.__REDNAME_HYBRID_REQUIRED__ === true,
          hasHybridBridge: Boolean(window.RedNameHybrid && window.RedNameHybrid.request),
          hasOverlayIngest: typeof window.__rnOverlayIngest === 'function',
          title: document.title,
          visibleButtons: [...document.querySelectorAll('button')].filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 1 && r.height > 1;
          }).length,
        };
      });
      let journal = null;
      try {
        journal = await page.evaluate(async () => {
          const reply = await new Promise(resolve => {
            const timer = setTimeout(() => resolve(null), 1500);
            const onMsg = ev => {
              try {
                const data = typeof ev.data === 'string' ? JSON.parse(ev.data) : ev.data;
                if (data && typeof data.__rednameHybridReply === 'string') {
                  clearTimeout(timer); window.removeEventListener('message', onMsg);
                  resolve(JSON.parse(data.__rednameHybridReply));
                }
              } catch { /* unrelated message */ }
            };
            window.addEventListener('message', onMsg);
            try { window.RedNameHybrid?.request?.(JSON.stringify({id: 'diag-journal', method: 'journal.read', params: {}})); }
            catch { clearTimeout(timer); resolve(null); }
          });
          if (!reply || reply.error) return {error: reply?.error?.message ?? 'timeout'};
          const j = reply.result ?? {};
          const cp = j.checkpoint ?? null;
          let routeKeys = [];
          try { routeKeys = cp && cp.route ? [...new Set([...new URL(cp.route, location.origin).searchParams.keys()])].sort() : []; } catch {}
          return {phase: j.phase ?? null, owner: j.owner ?? null, ready: j.ready === true,
            hasCheckpoint: Boolean(cp), checkpointMode: cp?.mode ?? null,
            checkpointRouteKeys: routeKeys.slice(0, 40),
            checkpointRouteHasResume: routeKeys.includes('resume'),
            checkpointRouteHasRealmScene: routeKeys.includes('realm-scene'),
            lastErrorCode: j.lastError?.code ?? null};
        });
      } catch (error) { journal = {error: String(error?.message ?? error).slice(0, 120)}; }
      shellDiag = {url: urlInfo, journal};
      await record({stage: 'shell-diag', ...shellDiag});
    } catch (error) {
      shellDiag = {error: String(error?.message ?? error).slice(0, 160)};
      await record({stage: 'shell-diag', ...shellDiag});
    } finally {
      if (app) await app.close().catch(() => {});
    }
  };
  do {
    try {
      const raw = await qaChannel.get('/__qa/status');
      const projected = projectQaStatus(raw);
      lastStatus = projected;
      const hostKind = projected?.host?.kind ?? null;
      const locId = projected?.scene?.locId ?? null;
      const done = Array.isArray(projected?.guide?.done) ? projected.guide.done : null;
      if (done) {
        guideDone = done;
        const key = [...done].sort().join(',');
        if (!guideSeen.includes(key)) guideSeen.push(key);
      }
      const panelKey = `${hostKind}|${locId}|${projected?.ui?.topPanel ?? ''}|${projected?.ui?.panelsOpen === true}|${(done ?? []).join(',')}`;
      if (!timeline.length || timeline.at(-1).key !== panelKey) {
        timeline.push({atMs: Date.now() - motelStarted, key: panelKey, hostKind, locId,
          ready: projected?.host?.hybrid?.host3dWorldReady === true && projected?.connection?.hasServer === true,
          panelsOpen: projected?.ui?.panelsOpen === true, topPanel: projected?.ui?.topPanel ?? null,
          guideDone: done ?? []});
      }
      if (panelKey && !uiPanelsSeen.includes(panelKey)) uiPanelsSeen.push(panelKey);
      if (hostKind === 'hybrid-shell' && shellFirstSeenAt === null) shellFirstSeenAt = Date.now();
      if (hostKind === 'hybrid-shell' && !shellDiagAttempted && Date.now() - shellFirstSeenAt > 1500) await shellDiagOnce();
      const ready = hostKind === 'hybrid-scene' &&
        projected?.host?.hybrid?.host3dWorldReady === true &&
        projected?.connection?.hasServer === true && projected?.connection?.routeReady === true &&
        projected?.connection?.helloReceived === true && projected?.connection?.awaitingInit === false &&
        projected?.player?.present === true && projected?.player?.alive === true;
      if (locId === 'motel' && ready && done?.includes('prison_spit') && done?.includes('prison_escape')) {
        motelReady = true; break;
      }
    } catch { /* transient during scene transfer/shell restore */ }
    if (Date.now() >= motelDeadline) break;
    await sleep(600);
  } while (true);
  if (shellDiagAttempted === false && shellFirstSeenAt === null) {
    // Best effort: the shell may already be foreground without QA reporting it.
    try {
      const fg = await device.run(['shell', 'dumpsys', 'activity', 'activities'], 5000);
      if (fg.split(/\r?\n/).some(x => x.includes('topResumedActivity') && x.includes('MainActivity'))) await shellDiagOnce();
    } catch {}
  }

  // Filtered logcat evidence for hybrid journal/shell transitions (sanitized).
  let logcatLines = [];
  try {
    const rawLog = await device.run(['logcat', '-d', '-v', 'threadtime', '-t', '2500'], 10000);
    logcatLines = rawLog.split(/\r?\n/)
      .filter(line => /RedNameHybrid|Launching Chromium shell URL|route-hop|hybrid\]|\[boot\]/.test(line))
      .map(sanitizeLogLine)
      .slice(-80);
  } catch (error) { logcatLines = ['logcat-unavailable: ' + sanitizeLogLine(error?.message)]; }

  const finalLoc = lastStatus?.scene?.locId ?? null;
  const finalReady = lastStatus?.host?.kind === 'hybrid-scene' &&
    lastStatus?.host?.hybrid?.host3dWorldReady === true &&
    lastStatus?.connection?.hasServer === true && lastStatus?.connection?.routeReady === true &&
    lastStatus?.player?.present === true && lastStatus?.player?.alive === true;
  const motelElapsedMs = Date.now() - motelStarted;
  summary = {
    runId, scope: 'continue-current-state-to-next-map', noLogin: true, noReset: true, noExit: true,
    startState: {locId: statusBefore?.scene?.locId ?? null, guideDone: statusBefore?.guide?.done ?? []},
    walk: {status: dockWalk?.status ?? null, yPolicy: dockWalk?.yPolicy ?? null,
      arrivalDistanceM: dockStage?.evidence?.arrivalDistanceM ?? null, ok: dockStage?.ok === true,
      orientCalls: orientStages.length, orientStages},
    dockFace: {ok: faceStage?.ok === true, reason: faceStage?.reason ?? null,
      flow: faceStage?.flow ? {facingVerified: faceStage.flow.facingVerified,
        cameraAligned: faceStage.flow.cameraAligned, actorAligned: faceStage.flow.actorAligned,
        cameraErrorRad: faceStage.flow.cameraErrorRad, actorErrorRad: faceStage.flow.actorErrorRad,
        steps: faceStage.flow.steps, totalDragPx: faceStage.flow.totalDragPx,
        gainRadPerPx: faceStage.flow.gainRadPerPx, cleanup: faceStage.flow.cleanup} : null,
      touch: {...faceTouchState}},
    boat: {panelTop: panel?.topPanel ?? null, departButton: departButton ? {text: departButton.text,
      x: departButton.rect.devCx, y: departButton.rect.devCy} : null, tapDelivered: true},
    motel: {ok: motelReady, elapsedMs: motelElapsedMs, locId: finalLoc, ready: finalReady,
      hostKind: lastStatus?.host?.kind ?? null, guideDone: guideDone ?? [], guideSeen,
      timeline: timeline.slice(0, 40), shellDiag, logcatLines},
    eventsCount,
  };
  status = motelReady ? 'observed' : 'failed';
  reason = motelReady ? 'mobile-boat-reached-motel' : 'mobile-boat-motel-not-observed';
} catch (error) {
  errorInfo = sanitizeError(error);
  reason = String(error?.message ?? 'mobile-dock-failed').replace(/[^a-z0-9:-]/gi, '-').slice(0, 100);
  status = 'failed';
  await record({stage: 'continue-error', error: errorInfo}).catch(() => {});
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
  const finalSummary = {
    ...(summary ?? {runId, scope: 'continue-current-state-to-next-map', error: errorInfo}),
    cleanup: {status: cleanup, failures: cleanupFailures, forwardsAfter},
    eventsCount, status, reason,
  };
  await mkdir(run.dir, {recursive: true}).catch(() => {});
  await writeFile(path.join(run.dir, 'result-summary.json'), JSON.stringify(safeEvent(finalSummary), null, 2) + '\n').catch(() => {});
  const finished = await run.finish({status, reason, cleanup}).catch(error => ({status, reason: String(error?.message ?? error).slice(0, 100), cleanup}));
  console.log(JSON.stringify(safeEvent(finalSummary), null, 1));
  console.error(JSON.stringify({runId, status: finished.status, reason: finished.reason, cleanup: finished.cleanup, cleanupFailures, forwardsAfter}));
  if (status !== 'observed') process.exitCode = 2;
}
