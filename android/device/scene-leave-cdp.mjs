/**
 * Scene WebView CDP and owned ADB forward lifecycle for Android UI leave.
 *
 * Interface-first layering: QA HTTP diagnostics are read through a forward owned
 * by this run; CDP is used only for read-only DOM facts the interface does not
 * expose (enabled, confirm semantics, exact viewport/coordinates). Every
 * forward is attributed from the baseline table and only a port returned by a
 * successful `adb forward tcp:0` is ever removed. On an indeterminate create
 * (timeout/no port), a baseline diff is recorded as evidence only and unknown
 * forwards are never deleted. Cleanup is verified by re-reading the forward
 * table; query/ownership/cleanup failures fail closed.
 *
 * No device input, DOM mutation, login or Admin write happens in this module.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolveAndroidRunPolicy, boundedSignal } from '../framework/runtime-policy.mjs';
import { projectQaHost, projectQaStatus, projectQaUi } from './qa-diag.mjs';
import { PRODUCT_STATE_READ_EXPRESSION } from './product-state.mjs';
import {
  SCENE_CDP_ALLOWED_ORIGINS, evaluateCdpVersion, selectSceneCdpTarget,
} from './scene-leave-ui.mjs';

export const QA_REMOTE_FORWARD = 'tcp:18790';
export const SCENE_DEVTOOLS_SOCKET_PREFIX = 'webview_devtools_remote_';
/** Whitelisted product actions allowed through the controlled overlay bridge. */
export const SCENE_OVERLAY_ALLOWED_ACTIONS = Object.freeze([
  'ctl.interact', 'talk.outcome', 'ctl.release', 'tools.vehicle',
]);
/** Panels this run may close through the controlled overlay bridge (only panels it opened). */
export const SCENE_OVERLAY_ALLOWED_PANELS = Object.freeze(['dialogue']);
/**
 * Product host-key bridge codes for continuous driving controls
 * (`ui-overlay/originalUiApp.ts:2136-2140,2185-2240` -> KeyboardEvent keydown/keyup
 * -> `render/inputMobile.ts:1416-1417` held carForward/carBackward/carLeft/carRight).
 * Defaults come from `core/data/controls.ts:88-91`. Only these codes may be held;
 * no game state, yaw or intent is written directly.
 */
export const SCENE_DRIVE_KEY_CODES = Object.freeze(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
/**
 * Panel ids safe to dismiss with the product's cancel semantics (`close_panel`
 * -> `panels.close(id)`, `ui-overlay/originalUiApp.ts:2979`). This is the
 * product panel-stack API, not a UI selector: no DOM, class, label or screen
 * coordinate is involved. Ids mirror GM_BLOCKING_PANELS
 * (`game/src/ui-shared/gmInputPolicy.ts`); only audited no-side-effect panels
 * are listed. Closing never confirms a button, so `policeBackup` cannot switch
 * identity to police and `hintCard` cannot open its deferred business panel
 * (`game/src/ui-shared/panelHints.ts` defer/onConfirm).
 */
export const SCENE_OVERLAY_SAFE_DISMISS_PANELS = Object.freeze([
  'dialogue', 'hintCard', 'policeBackup', 'smuggler', 'fence', 'policeEquip',
]);
/**
 * `smuggler` & `fence` audit (RN-028/029): both are registered as bare `overlay`
 * panels (`game/src/ui/panels/city.ts:28-48`); `fence.onClose` only clears
 * local draft picks (`clearFencePicks()`), `smuggler` has no `onClose`. The
 * host renders no close button for bare layouts (`game/src/ui/panels.ts:520-524`),
 * so `close_panel` is the product mobile close channel. Closing never confirms
 * a sale, hence dismiss-safe like the ids above.
 */
/** Panels this run may open through overlay `open_panel` (product OPEN_PANEL). */
export const SCENE_OVERLAY_OPEN_PANELS = Object.freeze([
  'gang', 'chat', 'pyramid', 'escMenu',
]);

/** Build the PID-scoped Android WebView DevTools socket name. */
export function sceneDevtoolsSocket(pid, prefix = SCENE_DEVTOOLS_SOCKET_PREFIX) {
  const value = String(pid ?? '');
  if (!/^[1-9]\d{0,8}$/.test(value)) throw new Error('env-block: unity-pid-invalid');
  const safePrefix = String(prefix ?? SCENE_DEVTOOLS_SOCKET_PREFIX);
  if (!/^[a-z0-9_]{1,48}$/i.test(safePrefix)) throw new Error('env-block: devtools-socket-prefix-invalid');
  return `${safePrefix}${value}`;
}

/** Parse `adb forward --list` into local/remote pairs; malformed lines are ignored. */
export function parseForwardList(raw) {
  const rows = [];
  const seen = new Set();
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const match = /^\S+\s+(tcp:\d+)\s+(tcp:\d+|localabstract:\S+)$/.exec(line.trim());
    if (!match) continue;
    const row = { local: match[1], remote: match[2] };
    const key = `${row.local}|${row.remote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }
  return rows;
}

/** Forwards present after a create attempt but absent from the baseline. */
export function forwardDiff(after, baseline, remote = null) {
  const before = new Set((Array.isArray(baseline) ? baseline : []).map(row => `${row.local}|${row.remote}`));
  return (Array.isArray(after) ? after : [])
    .filter(row => !before.has(`${row.local}|${row.remote}`))
    .filter(row => remote === null || row.remote === remote)
    .map(row => ({ ...row }));
}

/**
 * Decide forward ownership after one create attempt. A returned numeric port
 * is run-owned only when it was not already listed at baseline. A failed or
 * empty create never authorizes deletion: the post-create diff is evidence
 * only, and a failed post-create query leaves ownership unverified.
 */
export function evaluateForwardResolution({
  baselineOk = false, baseline = [], createFailed = false, returnedPort = null,
  afterOk = false, after = [], remote = null,
} = {}) {
  if (!baselineOk) {
    return { ok: false, reason: 'forward-baseline-unavailable', ownedPort: null, ownership: 'unverified', cleanup: 'not-created', diff: null };
  }
  const portText = String(returnedPort ?? '').trim();
  if (!createFailed && /^\d+$/.test(portText)) {
    const local = `tcp:${portText}`;
    if ((Array.isArray(baseline) ? baseline : []).some(row => row.local === local)) {
      return { ok: false, reason: 'forward-port-preexisting', ownedPort: null, ownership: 'unverified', cleanup: 'not-deleted-unverified', diff: [] };
    }
    return { ok: true, reason: null, ownedPort: portText, ownership: 'returned-port', cleanup: 'pending', diff: [] };
  }
  if (!afterOk) {
    return { ok: false, reason: 'forward-ownership-unverified', ownedPort: null, ownership: 'unverified', cleanup: 'not-deleted-unverified', diff: null };
  }
  const diff = forwardDiff(after, baseline, remote);
  return {
    ok: false, reason: 'forward-create-indeterminate', ownedPort: null,
    ownership: 'unverified', cleanup: 'not-deleted-unverified', diff,
  };
}

function defaultAdbRunner(adb, serial, args, { timeout = 10_000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const options = { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true };
    if (signal) options.signal = signal;
    execFile(adb, ['-s', serial, ...args], options, (error, stdout) => {
      if (error) return reject(error);
      resolve(String(stdout ?? '').trim());
    });
  });
}

function forwardError(message, extras = {}) {
  const error = new Error(`env-block: ${message}`);
  Object.assign(error, extras);
  return error;
}

/**
 * Create one run-owned ADB forward after recording the baseline table.
 *
 * Returns `{ port, base, close() }`. `close()` removes only the returned owned
 * port and verifies the removal by listing the forward table again; it never
 * uses the caller's aborted signal for cleanup and never removes unknown
 * forwards. On indeterminate create this function throws with
 * `error.forwardEvidence` describing the baseline diff (never deleted).
 */
export async function openOwnedForward({
  adb, serial, remote, name = 'forward', policy = resolveAndroidRunPolicy(),
  signal = null, adbRunner = defaultAdbRunner, onEvidence = null,
} = {}) {
  if (!adb || !serial) throw forwardError(`${name} adb/serial required`);
  if (typeof remote !== 'string' || !/^(tcp:\d+|localabstract:[\w.-]+)$/.test(remote))
    throw forwardError(`${name} forward remote invalid`);
  if (typeof adbRunner !== 'function') throw forwardError(`${name} forward runner invalid`);
  const listMs = policy.qa.forward.listMs;
  const createMs = policy.qa.forward.createMs;
  const removeMs = policy.qa.forward.removeMs;
  const evidence = {
    kind: name, remote, ownership: 'unverified', cleanup: 'not-created',
    ownedPort: null, baselineCount: null, diff: null,
  };
  const emit = () => { try { onEvidence?.({ ...evidence }); } catch { /* evidence hook must not change control flow */ } };

  let baselineOk = false, baseline = [];
  try {
    const raw = await adbRunner(adb, serial, ['forward', '--list'], {
      timeout: listMs, signal: boundedSignal(listMs, signal),
    });
    baseline = parseForwardList(raw);
    baselineOk = true;
    evidence.baselineCount = baseline.length;
  } catch (error) {
    evidence.reason = 'forward-baseline-unavailable';
    emit();
    throw forwardError(`${name} forward baseline unavailable`, { cause: error, forwardEvidence: { ...evidence } });
  }

  let returnedPort = null, createFailed = false, createError = null;
  try {
    returnedPort = await adbRunner(adb, serial, ['forward', 'tcp:0', remote], {
      timeout: createMs, signal: boundedSignal(createMs, signal),
    });
  } catch (error) {
    createFailed = true;
    createError = error;
  }

  let resolution = evaluateForwardResolution({
    baselineOk, baseline, createFailed, returnedPort: String(returnedPort ?? '').trim(),
    afterOk: false, after: [], remote,
  });
  if (!resolution.ok && resolution.reason !== 'forward-port-preexisting' && resolution.reason !== 'forward-baseline-unavailable') {
    let afterOk = false, after = [];
    try {
      // Independent bounded query so the diff is captured even when the create
      // attempt was cancelled or timed out.
      const rawAfter = await adbRunner(adb, serial, ['forward', '--list'], {
        timeout: listMs, signal: AbortSignal.timeout(listMs),
      });
      after = parseForwardList(rawAfter);
      afterOk = true;
    } catch { afterOk = false; }
    resolution = evaluateForwardResolution({
      baselineOk, baseline, createFailed, returnedPort: String(returnedPort ?? '').trim(),
      afterOk, after, remote,
    });
  }
  evidence.ownership = resolution.ownership;
  evidence.cleanup = resolution.cleanup;
  evidence.ownedPort = resolution.ownedPort;
  evidence.diff = resolution.diff;
  if (createError) evidence.createError = String(createError?.message ?? createError).slice(0, 120);
  if (!resolution.ok) {
    evidence.reason = resolution.reason;
    emit();
    const message = resolution.reason === 'forward-create-indeterminate'
      ? `${name} forward result indeterminate`
      : resolution.reason === 'forward-ownership-unverified'
        ? `${name} forward ownership unverified`
        : resolution.reason === 'forward-port-preexisting'
          ? `${name} forward port preexisting`
          : `${name} forward baseline unavailable`;
    throw forwardError(message, { cause: createError, forwardEvidence: { ...evidence } });
  }

  const ownedPort = resolution.ownedPort;
  evidence.ownedPort = ownedPort;
  emit();

  let closed = false;
  let closeResult = null;
  const close = async () => {
    if (closed) return closeResult;
    closed = true;
    let removeOk = false, removeError = null;
    try {
      await adbRunner(adb, serial, ['forward', '--remove', `tcp:${ownedPort}`], {
        timeout: removeMs, signal: AbortSignal.timeout(removeMs),
      });
      removeOk = true;
    } catch (error) { removeError = error; }
    let listOk = false, stillPresent = null, listError = null;
    try {
      const rawAfter = await adbRunner(adb, serial, ['forward', '--list'], {
        timeout: listMs, signal: AbortSignal.timeout(listMs),
      });
      const rows = parseForwardList(rawAfter);
      stillPresent = rows.some(row => row.local === `tcp:${ownedPort}` && row.remote === remote);
      listOk = true;
    } catch (error) { listError = error; }
    const ok = removeOk && listOk && stillPresent === false;
    closeResult = {
      ok,
      reason: ok ? null
        : !removeOk ? 'forward-remove-failed'
          : !listOk ? 'forward-cleanup-list-unavailable'
            : 'forward-still-present',
      port: ownedPort, remote,
      removeAttempted: true, removeOk, listOk, stillPresent,
      ...(removeError ? { removeError: String(removeError?.message ?? removeError).slice(0, 120) } : {}),
      ...(listError ? { listError: String(listError?.message ?? listError).slice(0, 120) } : {}),
    };
    evidence.cleanup = ok ? 'verified' : 'failed';
    evidence.cleanupResult = { ok, reason: closeResult.reason, removeOk, listOk, stillPresent };
    emit();
    return closeResult;
  };

  return {
    port: ownedPort,
    base: `http://127.0.0.1:${ownedPort}`,
    remote,
    evidence,
    close,
  };
}

async function readJsonResponse(fetchImpl, url, { timeoutMs, signal } = {}) {
  const response = await fetchImpl(url, { signal: boundedSignal(timeoutMs, signal) });
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* reported below */ }
  if (!response.ok || !json || typeof json !== 'object') {
    const error = new Error(`qa-or-cdp: http-${response.status}-${json ? 'ok' : 'invalid-json'}`);
    error.http = response.status;
    throw error;
  }
  return json;
}

/**
 * Read-only QA HTTP client bound to an already-owned loopback forward base.
 * No forward creation/removal happens here; ownership stays with the caller.
 */
export function createQaClient({ base, fetchImpl = globalThis.fetch, timeoutMs = 8000, signal = null } = {}) {
  if (typeof base !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
    throw new Error('env-block: qa base invalid');
  if (typeof fetchImpl !== 'function') throw new Error('env-block: qa fetch unavailable');
  // Only fixed read-only QA routes and the bounded target query are allowed.
  const get = async route => {
    if (typeof route !== 'string' ||
        !/^\/__qa\/(?:(?:host|status|ui|ping)|stand\?id=[a-z0-9_-]{1,32})$/.test(route))
      throw new Error('env-block: qa route invalid');
    return readJsonResponse(fetchImpl, `${base}${route}`, { timeoutMs, signal });
  };
  const snapshot = async () => {
    let host, status;
    try { host = projectQaHost(await get('/__qa/host')); }
    catch (error) { host = { ok: false, reason: String(error?.message ?? 'host-unavailable') }; }
    try { status = projectQaStatus(await get('/__qa/status')); }
    catch (error) { status = { ok: false, reason: String(error?.message ?? 'status-unavailable') }; }
    return { host, status };
  };
  return {
    base,
    get,
    snapshot,
    async ui() { return projectQaUi(await get('/__qa/ui')); },
    async host() {
      try { return projectQaHost(await get('/__qa/host')); }
      catch (error) { return { ok: false, reason: String(error?.message ?? 'host-unavailable') }; }
    },
    async status() {
      try { return projectQaStatus(await get('/__qa/status')); }
      catch (error) { return { ok: false, reason: String(error?.message ?? 'status-unavailable') }; }
    },
  };
}

/** Rewrite a CDP WebSocket URL to the local forwarded host/port, keeping its path. */
export function rewriteWebSocketUrl(wsUrl, base) {
  if (typeof wsUrl !== 'string' || typeof base !== 'string') throw new Error('env-block: cdp websocket url invalid');
  let target, local;
  try { target = new URL(wsUrl); local = new URL(base); } catch { throw new Error('env-block: cdp websocket url invalid'); }
  if (target.protocol !== 'ws:' && target.protocol !== 'wss:') throw new Error('env-block: cdp websocket url invalid');
  if (local.protocol !== 'http:' && local.protocol !== 'https:') throw new Error('env-block: cdp websocket url invalid');
  if (!/^\/(?:devtools\/page\/)?[A-Za-z0-9._-]+$/.test(target.pathname) && !target.pathname.startsWith('/devtools/page/'))
    throw new Error('env-block: cdp websocket path invalid');
  const protocol = local.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${local.host}${target.pathname}${target.search}`;
}

function cdpError(reason, cause = null) {
  const slug = String(reason || 'cdp-error').replace(/^ui-leave-/, '');
  const error = new Error(`env-block: ui-leave-${slug}`);
  if (cause) error.cause = cause;
  return error;
}

/**
 * Read-only scene WebView DOM observation expression. It only queries document
 * state/attributes/geometry and never clicks, focuses, mutates the DOM, reads
 * storage/cookies, or returns full page text.
 */
export const SCENE_UI_READ_EXPRESSION = `(() => {
  const MAX = 32;
  const LIMIT = 60;
  const clean = v => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, LIMIT);
  const viewport = {
    cssW: Math.max(0, Math.round(window.innerWidth || 0)),
    cssH: Math.max(0, Math.round(window.innerHeight || 0)),
    dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
  };
  const rectOf = el => {
    try {
      const r = el.getBoundingClientRect();
      if (!r || !(r.width > 0) || !(r.height > 0)) return null;
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    } catch { return null; }
  };
  const visible = el => {
    if (!el) return false;
    try {
      const st = window.getComputedStyle(el);
      if (!st || st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse") return false;
      return Boolean(rectOf(el));
    } catch { return false; }
  };
  const readControl = el => {
    if (!visible(el)) return null;
    const r = rectOf(el);
    let st = null;
    try { st = window.getComputedStyle(el); } catch {}
    const ariaDisabled = el.getAttribute("aria-disabled") === "true";
    const disabled = el.disabled === true || el.hasAttribute("disabled") || ariaDisabled;
    const pointerEvents = st ? st.pointerEvents : "";
    return {
      text: clean(el.innerText != null ? el.innerText : el.textContent),
      ariaLabel: clean(el.getAttribute("aria-label")),
      id: typeof el.id === "string" ? el.id.slice(0, 48) : "",
      dataEsc: el.getAttribute("data-esc"),
      dataNavId: el.getAttribute("data-nav-id"),
      dataConfirm: el.getAttribute("data-confirm-action"),
      disabled: disabled === true,
      ariaDisabled,
      clickable: !disabled && pointerEvents !== "none",
      boxCss: r,
    };
  };
  const collectControls = root => {
    if (!root) return [];
    const nodes = [];
    try {
      const seen = new Set();
      const add = el => { if (!el || seen.has(el)) return; seen.add(el); nodes.push(el); };
      for (const el of root.querySelectorAll("[data-esc], [data-nav-id], [data-confirm-action], button, [role='button']")) {
        add(el);
        if (nodes.length >= MAX) break;
      }
    } catch {}
    const out = [];
    for (const el of nodes) {
      const c = readControl(el);
      if (c && (c.text || c.ariaLabel || c.dataEsc || c.dataConfirm)) out.push(c);
      if (out.length >= MAX) break;
    }
    return out;
  };
  const rootInfo = sel => {
    let nodes = [];
    try { nodes = Array.from(document.querySelectorAll(sel)); } catch { nodes = []; }
    const visibleNodes = nodes.filter(visible);
    return {
      count: nodes.length, visibleCount: visibleNodes.length,
      visible: visibleNodes.length === 1 && nodes.length === 1,
      root: nodes.length === 1 && visibleNodes.length === 1 ? visibleNodes[0] : null,
    };
  };
  const esc = rootInfo('[data-rn-component="esc-menu-view"]');
  const escControls = esc.root ? collectControls(esc.root) : [];
  const cf = rootInfo('[data-rn-component="confirm-dialog"]');
  const cfRoot = cf.root;
  const variant = cfRoot ? cfRoot.getAttribute("data-rn-variant") : null;
  const dangerAttr = Boolean(cfRoot && cfRoot.hasAttribute("data-danger"));
  const cfControls = cfRoot ? collectControls(cfRoot) : [];
  const readAction = action => {
    if (!cfRoot) return { present: false, multiple: false, text: "", disabled: null, ariaDisabled: null };
    let nodes = [];
    try { nodes = Array.from(cfRoot.querySelectorAll('[data-confirm-action="' + action + '"]')); } catch {}
    if (!nodes.length) {
      const byText = cfControls.find(c => c.dataConfirm === action);
      return byText ? { present: true, multiple: false, text: byText.text, disabled: byText.disabled, ariaDisabled: byText.ariaDisabled }
        : { present: false, multiple: false, text: "", disabled: null, ariaDisabled: null };
    }
    if (nodes.length > 1) return { present: true, multiple: true, text: "", disabled: null, ariaDisabled: null };
    const c = readControl(nodes[0]);
    return c ? { present: true, multiple: false, text: c.text, disabled: c.disabled, ariaDisabled: c.ariaDisabled }
      : { present: true, multiple: false, text: "", disabled: null, ariaDisabled: null };
  };
  const okBtn = readAction("ok");
  const cancelBtn = readAction("cancel");
  return {
    ok: true,
    url: typeof location.href === "string" ? location.href.slice(0, 512) : "",
    origin: typeof location.origin === "string" ? location.origin : "",
    title: clean(document.title),
    readyState: typeof document.readyState === "string" ? document.readyState : "",
    visibilityState: typeof document.visibilityState === "string" ? document.visibilityState : "",
    viewport,
    escMenu: { count: esc.count, visibleCount: esc.visibleCount, visible: esc.visible, controls: escControls },
    confirmDialog: {
      count: cf.count, visibleCount: cf.visibleCount, visible: cf.visible,
      dangerAttr,
      variant: typeof variant === "string" ? variant.slice(0, 32) : null,
      role: cfRoot ? (cfRoot.getAttribute("role") || null) : null,
      okPresent: okBtn.present === true,
      cancelPresent: cancelBtn.present === true,
      ok: okBtn,
      cancel: cancelBtn,
      controls: cfControls,
    },
  };
})()`;

function webSocketEvaluate({ wsUrl, expression, timeoutMs, signal, WebSocketImpl }) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocketImpl !== 'function') { reject(cdpError('cdp-websocket-unavailable')); return; }
    let settled = false;
    let ws = null;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      signal?.removeEventListener('abort', onAbort);
      try { ws?.close(); } catch { /* already closed */ }
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const onAbort = () => finish(reject, cdpError('cancelled'));
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => finish(reject, cdpError('cdp-evaluate-timeout')), timeoutMs);
    try { ws = new WebSocketImpl(wsUrl); }
    catch (error) { finish(reject, cdpError('cdp-connect-failed', error)); return; }
    const add = (name, handler) => {
      if (!ws) return;
      if (typeof ws.addEventListener === 'function') ws.addEventListener(name, handler, { once: true });
      else ws[`on${name}`] = handler;
    };
    add('open', () => {
      if (settled) return;
      try {
        ws.send(JSON.stringify({
          id: 1, method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: false, userGesture: false },
        }));
      } catch (error) { finish(reject, cdpError('cdp-send-failed', error)); }
    });
    add('message', event => {
      if (settled) return;
      let message;
      try { message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); }
      catch { return; }
      if (!message || message.id !== 1) return;
      if (message.error) { finish(reject, cdpError('cdp-evaluate-failed')); return; }
      if (message.result?.exceptionDetails) {
        const details = message.result.exceptionDetails;
        const text = String(details?.exception?.description || details?.text || '')
          .replace(/\s+/g, ' ').trim().slice(0, 140);
        finish(reject, cdpError(text ? `cdp-evaluation-exception:${text}` : 'cdp-evaluation-exception'));
        return;
      }
      const value = message.result?.result?.value;
      if (!value || typeof value !== 'object' || value.ok !== true) {
        finish(reject, cdpError('cdp-observation-invalid')); return;
      }
      finish(resolve, value);
    });
    add('error', () => finish(reject, cdpError('cdp-connect-failed')));
    add('close', () => { if (!settled) finish(reject, cdpError('cdp-connection-closed')); });
  });
}

/**
 * Bind a scene WebView CDP session to one target id/url through an owned
 * forward. `discover()` re-reads `/json/version` + `/json/list` and fails on
 * package mismatch, target ambiguity, or target change. `observe()` performs
 * one read-only DOM evaluate and ignores late replies after timeout/abort.
 */
export function createSceneCdpSession({
  base, packageName, allowedOrigins = SCENE_CDP_ALLOWED_ORIGINS,
  timeoutMs = 5000, signal = null, fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket, expression = SCENE_UI_READ_EXPRESSION,
  allowedOverlayActions = SCENE_OVERLAY_ALLOWED_ACTIONS,
  allowedOverlayPanels = SCENE_OVERLAY_ALLOWED_PANELS,
  allowedOverlayOpenPanels = SCENE_OVERLAY_OPEN_PANELS,
  allowedKeyCodes = SCENE_DRIVE_KEY_CODES,
} = {}) {
  if (typeof base !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base))
    throw new Error('env-block: cdp base invalid');
  if (typeof fetchImpl !== 'function') throw new Error('env-block: cdp fetch unavailable');
  if (!Array.isArray(allowedOverlayActions) || allowedOverlayActions.length === 0 ||
      allowedOverlayActions.some(action => typeof action !== 'string' || !/^[a-z][a-zA-Z0-9_.-]{1,63}$/.test(action)))
    throw new Error('env-block: cdp overlay actions invalid');
  if (!Array.isArray(allowedOverlayPanels) || allowedOverlayPanels.length === 0 ||
      allowedOverlayPanels.some(panel => typeof panel !== 'string' || !/^[a-z][a-zA-Z0-9_-]{1,31}$/.test(panel)))
    throw new Error('env-block: cdp overlay panels invalid');
  if (!Array.isArray(allowedOverlayOpenPanels) ||
      allowedOverlayOpenPanels.some(panel => typeof panel !== 'string' || !/^[a-z][a-zA-Z0-9_-]{1,31}$/.test(panel)))
    throw new Error('env-block: cdp overlay open panels invalid');
  if (!Array.isArray(allowedKeyCodes) || allowedKeyCodes.length === 0 ||
      allowedKeyCodes.some(code => typeof code !== 'string' || !/^Key[A-Z]$/.test(code)))
    throw new Error('env-block: cdp host key codes invalid');
  let bound = null;
  let observationCount = 0;
  let actionCount = 0;
  let panelCloseCount = 0;
  let panelOpenCount = 0;
  let keyStateCount = 0;
  let clickCount = 0;

  const discover = async () => {
    if (signal?.aborted) throw cdpError('cancelled');
    let version, targets;
    try {
      [version, targets] = await Promise.all([
        readJsonResponse(fetchImpl, `${base}/json/version`, { timeoutMs, signal }),
        readJsonResponse(fetchImpl, `${base}/json/list`, { timeoutMs, signal }),
      ]);
    } catch (error) {
      if (signal?.aborted) throw cdpError('cancelled', error);
      throw cdpError('cdp-discovery-unavailable', error);
    }
    const versionResult = evaluateCdpVersion(version, packageName);
    if (!versionResult.ok) throw cdpError(versionResult.reason);
    const selection = selectSceneCdpTarget(targets, { expectedTarget: bound, allowedOrigins });
    if (!selection.ok) throw cdpError(selection.reason);
    const target = selection.target;
    if (!bound) bound = { id: target.id, url: target.url, origin: target.origin };
    const targetTag = `sha256:${createHash('sha256').update(target.id).digest('hex').slice(0, 12)}`;
    return {
      targetId: target.id,
      targetTag,
      origin: target.origin,
      path: target.path,
      title: target.title,
      package: versionResult.package,
      wsUrl: target.webSocketDebuggerUrl,
      url: target.url,
    };
  };

  const observe = async () => {
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const value = await webSocketEvaluate({
      wsUrl, expression, timeoutMs, signal, WebSocketImpl,
    });
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    if (typeof value.url === 'string' && value.url) {
      let observedUrl;
      try { observedUrl = new URL(value.url.slice(0, 512)); } catch { throw cdpError('cdp-target-changed'); }
      if (observedUrl.origin !== discovered.origin || observedUrl.pathname !== discovered.path)
        throw cdpError('cdp-target-changed');
    }
    observationCount += 1;
    return {
      ...value,
      targetId: discovered.targetId,
      targetTag: discovered.targetTag,
      targetOrigin: discovered.origin,
    };
  };

  /**
   * Read the bounded product-state projection (PlayerState wallet fields) with
   * a fixed expression. Unlike `observe()` this contains no DOM/selector/text
   * dependency, so UI redesigns cannot invalidate the economy oracle. The
   * caller still must project the value with `projectProductState()` and fail
   * closed when the build strips the debug global.
   */
  const readProductState = async () => {
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const value = await webSocketEvaluate({
      wsUrl, expression: PRODUCT_STATE_READ_EXPRESSION, timeoutMs, signal, WebSocketImpl,
    });
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    observationCount += 1;
    return {
      ...value,
      targetId: discovered.targetId,
      targetTag: discovered.targetTag,
      targetOrigin: discovered.origin,
    };
  };

  // Controlled product-action bridge over the exposed scene overlay bridge
  // (`window.__rnOverlayIngest` type='act' -> g.act(action,args)). Only
  // whitelisted actions are accepted; the expression is fixed and the payload
  // is JSON-embedded; no DOM mutation or storage access happens here.
  const overlayIngest = async message => {
    if (!message || typeof message !== 'object' || Array.isArray(message))
      throw new Error('env-block: overlay-message-invalid');
    if (message.type !== 'act') throw new Error('env-block: overlay-message-not-allowed');
    if (typeof message.action !== 'string' || !allowedOverlayActions.includes(message.action))
      throw new Error('env-block: overlay-action-not-allowed');
    if (!message.args || typeof message.args !== 'object' || Array.isArray(message.args))
      throw new Error('env-block: overlay-args-invalid');
    const payload = JSON.stringify({type: 'act', action: message.action, args: message.args});
    if (payload.length > 1500) throw new Error('env-block: overlay-args-too-large');
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const expression = `(() => {
      const bridge = window.__rnOverlayIngest;
      if (typeof bridge !== "function") return {ok:true, sent:false, reason:"overlay-bridge-unavailable", origin:location.origin};
      try { bridge(${payload}); return {ok:true, sent:true, origin:location.origin}; }
      catch (error) { return {ok:true, sent:false, reason:String(error && error.message || error).slice(0,120), origin:location.origin}; }
    })()`;
    const value = await webSocketEvaluate({wsUrl, expression, timeoutMs, signal, WebSocketImpl});
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    actionCount += 1;
    return {sent: value.sent === true, reason: typeof value.reason === 'string' ? value.reason : null,
      origin: discovered.origin, targetTag: discovered.targetTag, at: new Date().toISOString()};
  };

  // Controlled panel close via the overlay bridge (whitelisted panel names
  // only; used to close a dialogue this run opened when cleanup runs).
  const closePanel = async (panel = 'dialogue') => {
    if (typeof panel !== 'string' || !allowedOverlayPanels.includes(panel))
      throw new Error('env-block: overlay-panel-not-allowed');
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const payload = JSON.stringify({type: 'close_panel', panel});
    const expression = `(() => {
      const bridge = window.__rnOverlayIngest;
      if (typeof bridge !== "function") return {ok:true, sent:false, reason:"overlay-bridge-unavailable", origin:location.origin};
      try { bridge(${payload}); return {ok:true, sent:true, origin:location.origin}; }
      catch (error) { return {ok:true, sent:false, reason:String(error && error.message || error).slice(0,120), origin:location.origin}; }
    })()`;
    const value = await webSocketEvaluate({wsUrl, expression, timeoutMs, signal, WebSocketImpl});
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    panelCloseCount += 1;
    return {sent: value.sent === true, reason: typeof value.reason === 'string' ? value.reason : null,
      origin: discovered.origin, targetTag: discovered.targetTag, at: new Date().toISOString()};
  };

  const openPanel = async (panel) => {
    if (typeof panel !== 'string' || !allowedOverlayOpenPanels.includes(panel))
      throw new Error('env-block: overlay-open-panel-not-allowed');
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const payload = JSON.stringify({type: 'open_panel', panel});
    const expression = `(() => {
      const bridge = window.__rnOverlayIngest;
      if (typeof bridge !== "function") return {ok:true, sent:false, reason:"overlay-bridge-unavailable", origin:location.origin};
      try { bridge(${payload}); return {ok:true, sent:true, origin:location.origin}; }
      catch (error) { return {ok:true, sent:false, reason:String(error && error.message || error).slice(0,120), origin:location.origin}; }
    })()`;
    const value = await webSocketEvaluate({wsUrl, expression, timeoutMs, signal, WebSocketImpl});
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    panelOpenCount += 1;
    return {sent: value.sent === true, reason: typeof value.reason === 'string' ? value.reason : null,
      origin: discovered.origin, targetTag: discovered.targetTag, at: new Date().toISOString()};
  };

  /**
   * Controlled product host-key bridge: `{type:'host_key_state', code, down}`
   * is ingested by `window.__rnOverlayIngest` (originalUiApp.ts:2536-2540) and
   * turns into real window KeyboardEvent keydown/keyup.
   */
  const keyBridge = async payload => {
    const raw = JSON.stringify(payload);
    if (raw.length > 256) throw new Error('env-block: overlay-key-payload-too-large');
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const expression = `(() => {
      const bridge = window.__rnOverlayIngest;
      if (typeof bridge !== "function") return {ok:true, sent:false, reason:"overlay-bridge-unavailable", origin:location.origin};
      try { bridge(${raw}); return {ok:true, sent:true, origin:location.origin}; }
      catch (error) { return {ok:true, sent:false, reason:String(error && error.message || error).slice(0,120), origin:location.origin}; }
    })()`;
    const value = await webSocketEvaluate({wsUrl, expression, timeoutMs, signal, WebSocketImpl});
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    keyStateCount += 1;
    return {sent: value.sent === true,
      reason: typeof value.reason === 'string' ? value.reason : null,
      origin: discovered.origin, targetTag: discovered.targetTag, at: new Date().toISOString()};
  };
  const keyState = async ({code, down} = {}) => {
    if (typeof code !== 'string' || !allowedKeyCodes.includes(code) || typeof down !== 'boolean')
      throw new Error('env-block: overlay-key-state-invalid');
    return keyBridge({type: 'host_key_state', code, down});
  };
  const clearKeys = async () => keyBridge({type: 'host_keys_clear'});

  /**
   * DOM fallback for a product world-menu option: invoke the product's own
   * `button[data-option-id]` click handler (by semantic menu/option id only).
   */
  const clickTerminalOption = async ({menu, option} = {}) => {
    if (typeof menu !== 'string' || !/^inter:[a-z0-9_]{1,48}$/.test(menu) ||
        typeof option !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(option))
      throw new Error('env-block: overlay-terminal-option-invalid');
    const payload = JSON.stringify({menu, option});
    const discovered = await discover();
    const wsUrl = rewriteWebSocketUrl(discovered.wsUrl, base);
    const expression = `(() => {
      const want = ${payload};
      const hit = [...document.querySelectorAll('button[data-option-id]')].find(el => {
        try { const id = JSON.parse(el.getAttribute('data-option-id'));
          return Array.isArray(id) && id[0] === want.menu && id[1] === want.option; }
        catch { return false; }
      });
      if (!hit) return {ok:true, clicked:false, reason:'terminal-option-unexposed', origin:location.origin};
      if (hit.disabled || hit.getAttribute('data-state') === 'locked')
        return {ok:true, clicked:false, reason:'terminal-option-locked', origin:location.origin};
      try { hit.click(); return {ok:true, clicked:true, origin:location.origin}; }
      catch (error) { return {ok:true, clicked:false, reason:String(error && error.message || error).slice(0,120), origin:location.origin}; }
    })()`;
    const value = await webSocketEvaluate({wsUrl, expression, timeoutMs, signal, WebSocketImpl});
    if (typeof value.origin === 'string' && value.origin && value.origin !== discovered.origin)
      throw cdpError('cdp-target-changed');
    clickCount += 1;
    return {clicked: value.clicked === true,
      reason: typeof value.reason === 'string' ? value.reason : null,
      origin: discovered.origin, targetTag: discovered.targetTag, at: new Date().toISOString()};
  };

  return {
    base,
    discover,
    observe,
    readProductState,
    overlayIngest,
    closePanel,
    openPanel,
    keyState,
    clearKeys,
    clickTerminalOption,
    evidence: () => bound ? {
      targetTag: `sha256:${createHash('sha256').update(bound.id).digest('hex').slice(0, 12)}`,
      origin: bound.origin,
      observations: observationCount,
      actions: actionCount,
      panelCloses: panelCloseCount,
      panelOpens: panelOpenCount,
      keyStates: keyStateCount,
      terminalOptionClicks: clickCount,
    } : null,
  };
}
