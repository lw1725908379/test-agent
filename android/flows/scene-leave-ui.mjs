/**
 * Android intro UI-leave orchestration (offline-testable flow layer).
 *
 * Drives one normal product leave path with injected adapters:
 *   Android BACK → ESC menu → 退出 → confirm dialog → 退出到主菜单 →
 *   wait shell foreground + journal bound to this exit's session/transition/revision
 *   (shell ack or product returning lobby) →
 *   same-account seat false → optional direct-API sign-out verification.
 *
 * All inputs are bounded and single-shot: one back key, one exit tap, one
 * confirm tap. No retry, no coordinate guessing, no direct UI/DOM mutation.
 * Before each tap a live evidence hook may run (e.g. accessibility enabled
 * check); after it completes, the control, window/binding and viewport are
 * re-read fresh and the tap uses only the fresh coordinates. Live surface
 * evidence is required for enabled/dialog semantics; local source contracts are
 * never accepted as substitutes. Journal ack must match this exit's
 * sessionId/transitionId with an advanced revision; an unacknowledged
 * returning lobby (product main-menu wait state before Play) is recorded
 * separately with `ackBound=false`. UI actions, shell restoration, seat
 * release, save completion, sign-out and cleanup are returned as separate
 * evidence fields; seat release is never treated as save proof.
 */
import { performance } from 'node:perf_hooks';
import { sanitizeError, sanitizeReasonText } from '../framework/error-evidence.mjs';
import { resolveUiAction, sameUiControl } from './scene-leave-ui-contract.mjs';
import { isExitJournalBaseline, isReturningLobbyJournal, matchesExitJournal } from '../device/scene-leave-ui.mjs';

function makeError(message, stage, extra = {}) {
  const error = new Error(message);
  error.stage = stage;
  Object.assign(error, extra);
  return error;
}

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.reject(makeError('env-block: ui-leave-cancelled', 'cancel'));
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn(value);
    };
    const onAbort = () => finish(reject, makeError('env-block: ui-leave-cancelled', 'cancel'));
    const timer = setTimeout(() => finish(resolve), Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function abortCheck(signal, stage) {
  if (signal?.aborted) throw makeError('env-block: ui-leave-cancelled', stage);
}

const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();

/** UI surface failures that must stop immediately instead of polling to timeout. */
const STOP_UI_REASONS = new Set([
  'ui-control-ambiguous', 'ui-control-disabled', 'ui-viewport-invalid',
  'ui-confirm-not-destructive', 'ui-confirm-semantics-unverified', 'ui-control-box-invalid',
  'ui-coordinate-mapping-mismatch', 'ui-panel-state-mismatch',
  'ui-cdp-panel-mismatch', 'ui-cdp-root-ambiguous', 'ui-cdp-control-missing',
  'ui-cdp-control-ambiguous', 'ui-cdp-control-box-invalid',
  'ui-cdp-target-ambiguous', 'ui-cdp-target-changed', 'ui-cdp-target-missing',
  'ui-cdp-target-origin-mismatch', 'ui-cdp-package-mismatch', 'cdp-target-ambiguous',
  'cdp-target-changed', 'cdp-target-missing', 'cdp-target-origin-mismatch',
  'cdp-package-mismatch', 'cdp-target-invalid',
]);

const structuredLeaveError = (error, stage) => {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/^(?:env-block|data-precondition): ui-leave-[a-z0-9-]+$/i.test(message))
    return makeError(message, stage, { cause: error });
  return null;
};

function controlEvidence(control, resolution, { source, liveEnabledVerified, dialogLive, surfaceEvidence = null }) {
  return {
    source: source ?? null,
    matchBy: resolution.matchBy,
    text: typeof control?.text === 'string' ? control.text.slice(0, 60) : '',
    box: control?.box ? { ...control.box } : null,
    tap: control?.tap ? { x: control.tap.x, y: control.tap.y } : null,
    enabledVerified: resolution.enabledVerified === true,
    enabledEvidence: resolution.enabledVerified
      ? (control?.enabled === true || control?.clickable === true || control?.disabled === false
          ? 'surface' : (liveEnabledVerified ? 'live-probe' : 'unknown'))
      : 'unverified',
    dangerVerified: resolution.dangerVerified === true,
    dialogSemanticsVerified: dialogLive === true,
    dialogEvidence: dialogLive === true
      ? (resolution.dangerVerified ? 'live-danger-attribute' : 'live-confirm-cancel-pair')
      : 'unverified',
    surfaceInterfaceUsed: surfaceEvidence?.interfaceUsed === true,
    domUsedFor: Array.isArray(surfaceEvidence?.domUsedFor) ? [...surfaceEvidence.domUsedFor] : [],
  };
}

/**
 * Read-only scene WebView DOM expression for the product mobile HUD menu
 * control (`[data-tctl="settings"]`, label 菜单 → mountPad.onCommand("menu") →
 * panels.open("escMenu")). Returns visibility/geometry/obstruction only; it
 * never clicks, focuses or mutates the DOM.
 */
export const MOBILE_MENU_CONTROL_READ_EXPRESSION = `(() => {
  const clean = v => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, 60);
  const viewport = {
    cssW: Math.max(0, Math.round(window.innerWidth || 0)),
    cssH: Math.max(0, Math.round(window.innerHeight || 0)),
    dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
  };
  const nodes = [];
  try { for (const el of document.querySelectorAll('[data-tctl="settings"]')) nodes.push(el); } catch {}
  const visible = [];
  for (const el of nodes) {
    let st = null, r = null;
    try { st = window.getComputedStyle(el); r = el.getBoundingClientRect(); } catch {}
    if (!st || !r || st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" ||
        Number(st.opacity) === 0 || !(r.width > 1) || !(r.height > 1) || el.closest("[hidden]")) continue;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let hit = null;
    try { hit = document.elementFromPoint(cx, cy); } catch {}
    visible.push({
      tctl: el.getAttribute("data-tctl"),
      text: clean(el.textContent),
      ariaLabel: clean(el.getAttribute("aria-label")),
      boxCss: { x: r.left, y: r.top, w: r.width, h: r.height },
      pointerEvents: st.pointerEvents || "",
      hitInside: Boolean(hit && (hit === el || el.contains(hit))),
    });
  }
  return {
    ok: true,
    url: typeof location.href === "string" ? location.href.slice(0, 512) : "",
    origin: typeof location.origin === "string" ? location.origin : "",
    viewport, count: nodes.length, visible,
  };
})()`;

/**
 * Resolve the single fresh, visible, unobstructed mobile HUD menu control into
 * a device-pixel tap target. Fails closed on ambiguity, label drift, missing
 * geometry, obstruction or offscreen coordinates; never guesses a point.
 */
export function resolveMobileMenuControl(observed, { requiredLabel = '菜单' } = {}) {
  const fail = reason => ({ ok: false, reason, control: null });
  if (!observed || observed.ok !== true) return fail('mobile-menu-observation-invalid');
  if (observed.origin !== 'https://rn-ui.local') return fail('mobile-menu-target-unverified');
  const vp = observed.viewport;
  if (!vp || ![vp.cssW, vp.cssH, vp.dpr].every(Number.isFinite) ||
      vp.cssW <= 0 || vp.cssH <= 0 || vp.dpr <= 0) return fail('mobile-menu-viewport-invalid');
  const visible = Array.isArray(observed.visible) ? observed.visible : [];
  if (visible.length !== 1) return fail(visible.length > 1 ? 'mobile-menu-control-ambiguous' : 'mobile-menu-control-missing');
  const control = visible[0];
  const b = control.boxCss;
  if (!b || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(b[key])) || b.w <= 2 || b.h <= 2)
    return fail('mobile-menu-control-box-invalid');
  const label = String(control.text ?? '').trim(), ariaLabel = String(control.ariaLabel ?? '').trim();
  if (control.tctl !== 'settings' || (label !== requiredLabel && ariaLabel !== requiredLabel))
    return fail('mobile-menu-control-mismatch');
  if (control.pointerEvents === 'none' || control.hitInside !== true)
    return fail('mobile-menu-control-obstructed');
  if (b.x < -2 || b.y < -2 || b.x + b.w > vp.cssW + 2 || b.y + b.h > vp.cssH + 2)
    return fail('mobile-menu-control-offscreen');
  const width = Math.round(vp.cssW * vp.dpr), height = Math.round(vp.cssH * vp.dpr);
  const tap = {
    x: Math.round((b.x + b.w / 2) * vp.dpr),
    y: Math.round((b.y + b.h / 2) * vp.dpr),
  };
  if (!Number.isInteger(tap.x) || !Number.isInteger(tap.y) ||
      tap.x < 0 || tap.y < 0 || tap.x >= width || tap.y >= height)
    return fail('mobile-menu-control-offscreen');
  return {
    ok: true, reason: null,
    control: {
      tctl: control.tctl, text: label || ariaLabel, boxCss: { ...b },
      tap, viewport: { width, height, dpr: vp.dpr }, hitInside: true,
    },
  };
}

/**
 * Execute one bounded UI leave. Returns a structured result and always runs
 * cleanup once. Callers own device/Admin/lease resources and supply adapters;
 * this flow never performs Admin writes or retries UI input.
 */
export async function leaveIntroViaUi({
  openid,
  realmId = 'intro',
  cycleEpoch = 1,
  expectedSceneLocId = 'prison',
  labels = {},
  contract = null,
  readBinding,
  readUi,
  readJournal,
  readForeground,
  preTapCheck = null,
  sendBack,
  tap,
  readSeat,
  readSaveProof = null,
  signOut = null,
  cleanup,
  now = () => performance.now(),
  sleepImpl = sleepAbortable,
  signal,
  pollMs = 300,
  backMenuTimeoutMs = 5000,
  confirmTimeoutMs = 5000,
  shellTimeoutMs = 30000,
  seatTimeoutMs = 15000,
  stableTolerancePx = 6,
} = {}) {
  const started = now();
  const result = {
    ok: false, status: 'blocked', reason: 'env-block: ui-leave-incomplete', stage: 'arguments',
    elapsedMs: 0,
    environment: null,
    binding: null,
    contract: contract ? {
      ok: contract.ok === true, reason: contract.reason ?? null,
      labels: contract.labels ?? null,
    } : null,
    journal: {
      baselinePhase: null, baselineRevision: null, finalPhase: null, finalRevision: null,
      sessionBound: false, transitionBound: false, revisionAdvanced: false, ackBound: false,
    },
    ui: {
      backRequests: 0, tapRequests: 0,
      escMenuObserved: false, confirmObserved: false,
      actions: [], exitControl: null, confirmControl: null,
    },
    shell: { restored: false, mode: null, foreground: null, journalPhase: null, journalVerified: false, journalBound: false },
    seat: { before: null, after: null, released: false },
    save: { status: 'unverified', reason: 'seat-release-does-not-prove-save' },
    signOut: { status: 'not-required' },
    cleanup: { status: 'not-required' },
    error: null,
  };
  let cleanupRan = false;
  const runCleanup = async () => {
    if (cleanupRan) return;
    cleanupRan = true;
    if (typeof cleanup !== 'function') { result.cleanup = { status: 'not-required' }; return; }
    try { await cleanup(); result.cleanup = { status: 'passed' }; }
    catch (error) { result.cleanup = { status: 'failed', error: sanitizeError(error) }; }
  };
  const checkSeat = (response, stage) => {
    if (!response?.ok || typeof response.data?.seated !== 'boolean')
      throw makeError('env-block: ui-leave-seat-unavailable', stage);
    if (response.data.accountMatches === false) throw makeError('env-block: ui-leave-identity-mismatch', stage);
    if (response.data.accountMatches !== true) throw makeError('env-block: ui-leave-identity-unverified', stage);
    return response.data;
  };
  const validateBinding = async (stage, initial = null) => {
    let b;
    try { b = await readBinding(); }
    catch (error) {
      const preserved = structuredLeaveError(error, stage);
      if (preserved) throw preserved;
      throw makeError('env-block: ui-leave-binding-unavailable', stage, { cause: error });
    }
    const origin = b?.environment?.origin;
    if (b?.environment?.verified !== true || origin !== 'https://rn-test.zaohua.top')
      throw makeError('env-block: ui-leave-environment-unverified', stage);
    if (b.deviceAccountAssociation !== 'verified' || b.sceneOwnership !== 'verified')
      throw makeError('env-block: ui-leave-binding-unverified', stage);
    if (typeof b.connectionId !== 'string' || !b.connectionId ||
        typeof b.sceneInstance !== 'string' || !b.sceneInstance)
      throw makeError('env-block: ui-leave-binding-incomplete', stage);
    if (b.foreground !== 'unity') throw makeError('env-block: ui-leave-unity-not-foreground', stage);
    if (b.scene !== undefined && b.scene !== expectedSceneLocId) throw makeError('env-block: ui-leave-scene-mismatch', stage);
    if (b.loadingHidden !== true) throw makeError('env-block: ui-leave-loading-not-settled', stage);
    if (!b.viewport || !Number.isFinite(b.viewport.width) || !Number.isFinite(b.viewport.height) ||
        b.viewport.width <= 0 || b.viewport.height <= 0)
      throw makeError('env-block: ui-leave-viewport-unverified', stage);
    if (initial && (b.connectionId !== initial.connectionId || b.sceneInstance !== initial.sceneInstance ||
        (initial.cdpTargetId && b.cdpTargetId !== initial.cdpTargetId) ||
        (initial.cdpOrigin && b.cdpOrigin && b.cdpOrigin !== initial.cdpOrigin)))
      throw makeError('env-block: ui-leave-binding-changed', stage);
    if (initial && initial.viewport &&
        (Math.abs(b.viewport.width - initial.viewport.width) > 1 ||
         Math.abs(b.viewport.height - initial.viewport.height) > 1 ||
         (Number.isFinite(initial.viewport.dpr) && Number.isFinite(b.viewport.dpr) &&
          Math.abs(initial.viewport.dpr - b.viewport.dpr) > 0.01)))
      throw makeError('data-precondition: ui-leave-viewport-changed', stage);
    return b;
  };
  const readFreshSurface = async (stage, ctx = {}) => {
    let surface;
    try { surface = await readUi(ctx); }
    catch (error) {
      const preserved = structuredLeaveError(error, stage);
      if (preserved) throw preserved;
      throw makeError('env-block: ui-leave-ui-unavailable', stage, { cause: error });
    }
    if (!surface || surface.ok === false || !Array.isArray(surface.controls))
      throw makeError(`env-block: ui-leave-${surface?.ok === false && typeof surface.reason === 'string' && surface.reason ? surface.reason : 'ui-unavailable'}`, stage);
    return surface;
  };
  const readJournalEvent = async stage => {
    let event;
    try { event = await readJournal(); }
    catch (error) { throw makeError('env-block: ui-leave-journal-unavailable', stage, { cause: error }); }
    if (!event || typeof event !== 'object') throw makeError('env-block: ui-leave-journal-unavailable', stage);
    return event;
  };
  const readStableAction = async ({ stage, kind, timeoutMs }) => {
    const deadline = now() + timeoutMs;
    let previous = null;
    let lastReason = 'ui-not-observed';
    const targetLabels = kind === 'exitMenu' ? labels.exitMenu : labels.confirm;
    const cancelLabels = kinds => kinds === 'confirm' ? (labels.cancel ?? []) : [];
    for (;;) {
      abortCheck(signal, stage);
      let surface = null;
      try {
        surface = await readUi({ kind, stage });
        abortCheck(signal, stage);
        if (!surface || surface.ok === false || !Array.isArray(surface.controls)) {
          lastReason = surface?.reason ?? 'ui-surface-unavailable';
          if (STOP_UI_REASONS.has(lastReason))
            throw makeError(`env-block: ui-leave-${lastReason}`, stage);
          surface = null;
        }
      } catch (error) {
        if (signal?.aborted) throw makeError('env-block: ui-leave-cancelled', stage, { cause: error });
        const preserved = structuredLeaveError(error, stage);
        if (preserved) throw preserved;
        const message = String(error?.message ?? '');
        const match = /^(?:env-block: )?ui-leave-([a-z0-9-]+)$/i.exec(message);
        if (match && STOP_UI_REASONS.has(match[1]))
          throw makeError(`env-block: ui-leave-${match[1]}`, stage, { cause: error });
        lastReason = 'ui-read-failed';
        surface = null;
      }
      if (surface) {
        const resolution = resolveUiAction(surface, {
          kind, labels: targetLabels, cancelLabels: cancelLabels(kind),
          viewport: binding.viewport,
          allowUnverifiedEnabled: true,
        });
        if (resolution.ok) {
          if (previous && sameUiControl(previous.control, resolution.control, stableTolerancePx)) {
            return { surface, resolution };
          }
          previous = { control: resolution.control };
        } else {
          lastReason = resolution.reason;
          previous = null;
          if (STOP_UI_REASONS.has(resolution.reason)) {
            throw makeError(`env-block: ui-leave-${resolution.reason}`, stage);
          }
        }
      } else {
        previous = null;
      }
      const remaining = deadline - now();
      if (remaining <= 0) break;
      await sleepImpl(Math.min(pollMs, remaining), signal);
    }
    throw makeError(
      kind === 'exitMenu'
        ? 'env-block: ui-leave-esc-menu-not-observed'
        : 'env-block: ui-leave-confirm-not-observed',
      stage, { lastUiReason: lastReason },
    );
  };
  const prepareFreshTap = async ({ stage, kind, observed, target }) => {
    const targetLabels = kind === 'exitMenu' ? labels.exitMenu : labels.confirm;
    const cancelLabels = kind === 'confirm' ? (labels.cancel ?? []) : [];
    let pre = null;
    if (typeof preTapCheck === 'function') {
      result.stage = `${stage}-precheck`;
      try {
        pre = await preTapCheck({
          target, kind, control: observed.resolution.control, surface: observed.surface,
          labels: targetLabels, cancelLabels,
        });
      } catch (error) {
        if (error?.stage) throw error;
        throw makeError(String(error?.message ?? 'env-block: ui-leave-precheck-failed').slice(0, 160), `${stage}-precheck`, { cause: error });
      }
      if (pre && pre.ok === false)
        throw makeError(`env-block: ui-leave-${pre.reason ?? 'precheck-failed'}`, `${stage}-precheck`);
    }
    abortCheck(signal, stage);
    const liveEnabledVerified = pre?.enabledVerified === true;
    result.stage = `${stage}-fresh-ui`;
    const freshSurface = await readFreshSurface(`${stage}-fresh-ui`, { kind, stage });
    abortCheck(signal, `${stage}-fresh-ui`);
    result.stage = `${stage}-fresh-binding`;
    const freshBinding = await validateBinding(`${stage}-fresh-binding`, binding);
    abortCheck(signal, `${stage}-fresh-binding`);
    const surfaceViewport = freshSurface.viewport;
    if (surfaceViewport && Number.isFinite(surfaceViewport.width) && Number.isFinite(surfaceViewport.height) &&
        (Math.abs(surfaceViewport.width - freshBinding.viewport.width) > 1 ||
         Math.abs(surfaceViewport.height - freshBinding.viewport.height) > 1 ||
         (Number.isFinite(surfaceViewport.dpr) && Number.isFinite(freshBinding.viewport.dpr) &&
          Math.abs(surfaceViewport.dpr - freshBinding.viewport.dpr) > 0.01)))
      throw makeError('data-precondition: ui-leave-viewport-changed', stage);
    result.stage = stage;
    const freshResolution = resolveUiAction(freshSurface, {
      kind, labels: targetLabels, cancelLabels,
      viewport: freshBinding.viewport,
      allowUnverifiedEnabled: false,
      liveEnabledVerified,
    });
    if (!freshResolution.ok) throw makeError(`env-block: ui-leave-${freshResolution.reason}`, stage);
    if (freshResolution.matchBy !== observed.resolution.matchBy ||
        norm(freshResolution.control.text) !== norm(observed.resolution.control.text))
      throw makeError('data-precondition: ui-leave-control-changed', stage);
    if (!sameUiControl(observed.resolution.control, freshResolution.control, stableTolerancePx))
      throw makeError('data-precondition: ui-leave-control-moved', stage);
    return { surface: freshSurface, resolution: freshResolution, binding: freshBinding, liveEnabledVerified };
  };

  let binding = null;
  let journalBaseline = null;
  try {
    if (typeof openid !== 'string' || !openid) throw makeError('env-block: ui-leave-openid-required', 'arguments');
    for (const [name, fn] of Object.entries({ readBinding, readUi, readJournal, readForeground, sendBack, tap, readSeat }))
      if (typeof fn !== 'function') throw makeError('env-block: ui-leave-adapter-missing', 'arguments', { adapter: name });
    if (!Array.isArray(labels.exitMenu) || !labels.exitMenu.length ||
        !Array.isArray(labels.confirm) || !labels.confirm.length ||
        !Array.isArray(labels.cancel) || !labels.cancel.length)
      throw makeError('env-block: ui-leave-labels-unavailable', 'arguments');
    if (signOut !== null && typeof signOut !== 'function')
      throw makeError('env-block: ui-leave-adapter-missing', 'arguments', { adapter: 'signOut' });
    if (contract && contract.ok !== true)
      throw makeError('env-block: ui-leave-contract-drift', 'contract');

    binding = await validateBinding('precheck-binding');
    result.binding = {
      source: binding.environment?.source ?? null,
      environmentVerified: true,
      deviceAccountAssociation: 'verified',
      sceneOwnership: 'verified',
      connectionId: binding.connectionId,
      sceneInstance: binding.sceneInstance,
      scene: binding.scene ?? null,
      viewport: binding.viewport,
      ...(binding.cdpTargetTag ? { cdpTargetTag: binding.cdpTargetTag } : {}),
      ...(binding.cdpOrigin ? { cdpOrigin: binding.cdpOrigin } : {}),
      ...(binding.cdpPath ? { cdpPath: binding.cdpPath } : {}),
    };
    result.environment = {
      verified: true,
      origin: binding.environment.origin,
      source: binding.environment.source ?? null,
      evidence: binding.environment.evidence ?? null,
      limitations: binding.environment.limitations ?? [],
    };

    result.stage = 'precheck-journal';
    journalBaseline = await readJournalEvent('precheck-journal');
    if (!isExitJournalBaseline(journalBaseline))
      throw makeError('env-block: ui-leave-journal-baseline-unverified', 'precheck-journal');
    result.journal.baselinePhase = journalBaseline.phase;
    result.journal.baselineRevision = journalBaseline.revision;

    abortCheck(signal, 'precheck-seat');
    const before = checkSeat(await readSeat({ realmId, cycleEpoch }), 'precheck-seat');
    abortCheck(signal, 'precheck-seat');
    result.seat.before = {
      seated: before.seated, podId: before.podId ?? null, scene: before.scene ?? null,
      accountMatches: before.accountMatches,
    };
    if (before.seated === false) {
      result.status = 'not-seated';
      result.reason = null;
      result.stage = 'not-seated';
      result.save = { status: 'unverified', reason: 'not-seated-no-leave-performed' };
      result.ok = true;
      return result;
    }

    abortCheck(signal, 'precheck-ui');
    result.stage = 'precheck-ui';
    const clean = await readFreshSurface('precheck-ui', { kind: 'precheck', stage: 'precheck-ui' });
    abortCheck(signal, 'precheck-ui');
    if (clean.panelsOpen !== false)
      throw makeError('data-precondition: ui-leave-panel-open', 'precheck-ui');
    if (clean.topPanel !== null && clean.topPanel !== undefined)
      throw makeError('data-precondition: ui-leave-panel-open', 'precheck-ui');

    abortCheck(signal, 'send-back');
    result.stage = 'send-back';
    result.ui.backRequests = 1;
    await sendBack();
    result.ui.actions.push({ kind: 'back', stage: 'send-back', elapsedMs: Math.round(now() - started) });
    abortCheck(signal, 'send-back');

    result.stage = 'esc-menu-exit';
    const menu = await readStableAction({ stage: 'esc-menu-exit', kind: 'exitMenu', timeoutMs: backMenuTimeoutMs });
    abortCheck(signal, 'esc-menu-exit');
    result.ui.escMenuObserved = true;
    const exitPrepared = await prepareFreshTap({
      stage: 'tap-exit', kind: 'exitMenu', target: 'exit-menu', observed: menu,
    });
    binding = exitPrepared.binding;
    result.ui.exitControl = controlEvidence(exitPrepared.resolution.control, exitPrepared.resolution, {
      source: exitPrepared.surface.source,
      liveEnabledVerified: exitPrepared.liveEnabledVerified,
      dialogLive: false,
      surfaceEvidence: exitPrepared.surface.evidence ?? null,
    });
    abortCheck(signal, 'tap-exit');
    result.stage = 'tap-exit';
    result.ui.tapRequests = 1;
    const exitTap = { ...exitPrepared.resolution.control.tap };
    await tap({
      ...exitTap, target: 'exit-menu', control: exitPrepared.resolution.control,
      surface: exitPrepared.surface, viewport: binding.viewport,
    });
    result.ui.actions.push({
      kind: 'tap', target: 'exit-menu', source: exitPrepared.surface.source,
      matchBy: exitPrepared.resolution.matchBy, tap: exitTap,
      box: { ...exitPrepared.resolution.control.box },
      viewport: binding.viewport, freshRead: true, elapsedMs: Math.round(now() - started),
    });

    result.stage = 'confirm-leave';
    const confirm = await readStableAction({ stage: 'confirm-leave', kind: 'confirm', timeoutMs: confirmTimeoutMs });
    abortCheck(signal, 'confirm-leave');
    result.ui.confirmObserved = true;
    result.stage = 'precheck-exit-journal';
    const preExitJournal = await readJournalEvent('precheck-exit-journal');
    abortCheck(signal, 'precheck-exit-journal');
    if (!isExitJournalBaseline(preExitJournal) ||
        preExitJournal.sessionId !== journalBaseline.sessionId ||
        preExitJournal.transitionId !== journalBaseline.transitionId ||
        preExitJournal.revision < journalBaseline.revision)
      throw makeError('env-block: ui-leave-journal-baseline-changed', 'precheck-exit-journal');
    journalBaseline = preExitJournal;
    result.journal.baselinePhase = journalBaseline.phase;
    result.journal.baselineRevision = journalBaseline.revision;

    const confirmPrepared = await prepareFreshTap({
      stage: 'tap-confirm', kind: 'confirm', target: 'confirm-leave', observed: confirm,
    });
    binding = confirmPrepared.binding;
    result.ui.confirmControl = controlEvidence(confirmPrepared.resolution.control, confirmPrepared.resolution, {
      source: confirmPrepared.surface.source,
      liveEnabledVerified: confirmPrepared.liveEnabledVerified,
      dialogLive: confirmPrepared.resolution.dialogSemanticsVerified === true,
      surfaceEvidence: confirmPrepared.surface.evidence ?? null,
    });
    abortCheck(signal, 'tap-confirm');
    result.stage = 'tap-confirm';
    result.ui.tapRequests = 2;
    const confirmTap = { ...confirmPrepared.resolution.control.tap };
    await tap({
      ...confirmTap, target: 'confirm-leave', control: confirmPrepared.resolution.control,
      surface: confirmPrepared.surface, viewport: binding.viewport,
    });
    result.ui.actions.push({
      kind: 'tap', target: 'confirm-leave', source: confirmPrepared.surface.source,
      matchBy: confirmPrepared.resolution.matchBy, tap: confirmTap,
      box: { ...confirmPrepared.resolution.control.box },
      viewport: binding.viewport, freshRead: true, elapsedMs: Math.round(now() - started),
    });

    result.stage = 'shell-recovery';
    const shellDeadline = now() + shellTimeoutMs;
    let shellObserved = false;
    let shellFailure = 'ui-leave-shell-restore-timeout';
    for (;;) {
      abortCheck(signal, 'shell-recovery');
      let foreground = null;
      let journalEvent = null;
      try { foreground = await readForeground(); } catch { /* bounded poll */ }
      try { journalEvent = await readJournal(); } catch { /* bounded poll */ }
      abortCheck(signal, 'shell-recovery');
      if (typeof foreground === 'string') result.shell.foreground = foreground;
      if (journalEvent && typeof journalEvent === 'object') {
        result.journal.sessionBound = journalEvent.sessionId === journalBaseline.sessionId;
        result.journal.transitionBound = journalEvent.transitionId === journalBaseline.transitionId;
        result.journal.revisionAdvanced = Number.isSafeInteger(journalEvent.revision) &&
          journalEvent.revision > journalBaseline.revision;
        if (Number.isSafeInteger(journalEvent.revision)) result.journal.finalRevision = journalEvent.revision;
        if (typeof journalEvent.phase === 'string') result.journal.finalPhase = journalEvent.phase;
        if (typeof journalEvent.phase === 'string') result.shell.journalPhase = journalEvent.phase;
        if (foreground === 'shell') {
          if (!result.journal.sessionBound || !result.journal.transitionBound) {
            shellFailure = 'ui-leave-journal-not-bound';
          } else if (!result.journal.revisionAdvanced) {
            shellFailure = 'ui-leave-journal-not-advanced';
          } else if (matchesExitJournal(journalEvent, journalBaseline)) {
            result.journal.ackBound = true;
            result.shell.journalVerified = true;
            result.shell.journalBound = true;
            result.shell.restored = true;
            result.shell.mode = 'shell-ack';
            shellObserved = true;
            break;
          } else if (isReturningLobbyJournal(journalEvent, journalBaseline)) {
            result.journal.ackBound = false;
            result.shell.journalVerified = true;
            result.shell.journalBound = true;
            result.shell.restored = true;
            result.shell.mode = 'returning-lobby';
            shellObserved = true;
            break;
          } else {
            shellFailure = 'ui-leave-journal-not-shell';
          }
        }
      } else if (foreground === 'shell') {
        shellFailure = 'ui-leave-journal-unavailable';
      }
      const remaining = shellDeadline - now();
      if (remaining <= 0) break;
      await sleepImpl(Math.min(pollMs, remaining), signal);
    }
    if (!shellObserved) throw makeError(`env-block: ${shellFailure}`, 'shell-recovery');

    result.stage = 'seat-release';
    const seatDeadline = now() + seatTimeoutMs;
    let after = null;
    for (;;) {
      abortCheck(signal, 'seat-release');
      after = checkSeat(await readSeat({ realmId, cycleEpoch }), 'seat-release');
      abortCheck(signal, 'seat-release');
      result.seat.after = {
        seated: after.seated, podId: after.podId ?? null, scene: after.scene ?? null,
        accountMatches: after.accountMatches,
      };
      if (after.seated === false) break;
      const remaining = seatDeadline - now();
      if (remaining <= 0) break;
      await sleepImpl(Math.min(pollMs, remaining), signal);
    }
    if (after?.seated !== false)
      throw makeError('env-block: ui-leave-seat-unconfirmed', 'seat-release');
    result.seat.released = true;

    if (typeof readSaveProof === 'function') {
      abortCheck(signal, 'save-proof');
      result.stage = 'save-proof';
      try {
        const proof = await readSaveProof({ openid, realmId, cycleEpoch, seatBefore: result.seat.before, seatAfter: result.seat.after, signal });
        if (proof?.verified === true) {
          result.save = {
            status: 'verified',
            source: typeof proof.source === 'string' ? proof.source.slice(0, 80) : 'provided-save-proof',
            ...(proof.evidence && typeof proof.evidence === 'object' ? { evidence: proof.evidence } : {}),
          };
        } else {
          result.save = { status: 'unverified', reason: typeof proof?.reason === 'string' ? proof.reason.slice(0, 120) : 'save-proof-not-verified' };
        }
      } catch (error) {
        result.save = { status: 'unverified', reason: 'save-proof-unavailable', error: sanitizeError(error) };
      }
    }
    if (typeof signOut === 'function') {
      abortCheck(signal, 'sign-out');
      result.stage = 'sign-out';
      try {
        const signedOut = await signOut({
          openid, realmId, cycleEpoch,
          seatBefore: result.seat.before, seatAfter: result.seat.after, signal,
        });
        if (signal?.aborted) throw makeError('env-block: ui-leave-cancelled', 'sign-out');
        if (!signedOut || signedOut.status !== 'signed-out') {
          const reason = signedOut?.reason ?? 'unverified';
          result.signOut = {
            status: 'failed', reason,
            ...(signedOut?.logout ? { logout: signedOut.logout } : {}),
            ...(signedOut?.me ? { me: signedOut.me } : {}),
            ...(signedOut?.local ? { local: signedOut.local } : {}),
            ...(signedOut?.noticeCleanup ? { noticeCleanup: signedOut.noticeCleanup } : {}),
          };
          throw makeError(`env-block: ui-leave-sign-out-${reason}`, 'sign-out');
        }
        result.signOut = {
          status: 'signed-out',
          logout: signedOut.logout ?? null,
          me: signedOut.me ?? null,
          local: signedOut.local ?? null,
          ...(signedOut.noticeCleanup ? { noticeCleanup: signedOut.noticeCleanup } : {}),
        };
      } catch (error) {
        if (result.signOut.status !== 'failed')
          result.signOut = { status: 'failed', error: sanitizeError(error) };
        if (signal?.aborted) throw error;
        const preserved = structuredLeaveError(error, 'sign-out');
        if (preserved) throw preserved;
        throw makeError('env-block: ui-leave-sign-out-failed', 'sign-out', { cause: error });
      }
    }
    result.status = result.save.status === 'verified' ? 'left-save-verified' : 'left-save-unverified';
    result.reason = null;
    result.stage = 'done';
    result.ok = true;
  } catch (error) {
    result.status = signal?.aborted ? 'cancelled' : 'failed';
    result.reason = sanitizeReasonText(typeof error?.message === 'string' ? error.message : 'env-block: ui-leave-failed').slice(0, 160);
    result.stage = typeof error?.stage === 'string' ? error.stage : result.stage;
    if (error && typeof error === 'object' && error.lastUiReason) result.ui.lastUiReason = error.lastUiReason;
    result.error = sanitizeError(error);
  } finally {
    await runCleanup();
    if (result.cleanup?.status === 'failed') {
      result.ok = false;
      if (result.status === 'left-save-verified' || result.status === 'left-save-unverified' ||
          result.status === 'not-seated' || result.status === 'blocked') {
        result.status = 'cleanup-failed';
        result.reason = 'env-block: ui-leave-cleanup-failed';
      }
    }
    result.elapsedMs = Math.max(0, Math.round(now() - started));
  }
  return result;
}
