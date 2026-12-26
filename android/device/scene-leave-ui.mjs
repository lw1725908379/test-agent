/**
 * Pure normalization/evidence helpers for the UI-leave path.
 *
 * Converts product read-only QA UI projections and UIAutomator hierarchies into
 * one bounded surface shape, parses current-process backend origin and Hybrid
 * journal logs, and evaluates whether live evidence supports the test backend
 * and scene ownership. No device or network I/O happens in this module.
 */
export const TEST_REALM_ORIGIN = 'https://rn-test.zaohua.top';
const normalizeLabelText = value => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * Normalize a `projectQaUi` snapshot into the flow surface. QA exposes visible
 * DOM button text and device-pixel centers but no enabled/danger attributes;
 * those stay null so callers must decide whether source-contract evidence is
 * sufficient rather than guessing.
 */
export function surfaceFromQaUi(qaUi) {
  if (!qaUi || qaUi.ok !== true) {
    return { ok: false, source: 'qa-ui', panelsOpen: false, topPanel: null, controls: [], reason: qaUi?.reason ?? 'ui-unavailable' };
  }
  const controls = (Array.isArray(qaUi.controls) ? qaUi.controls : []).map(c => {
    const r = c?.rect;
    const box = r && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(r[k]))
      ? { x: r.x, y: r.y, w: r.w, h: r.h } : null;
    const tap = r && Number.isFinite(r.devCx) && Number.isFinite(r.devCy)
      ? { x: r.devCx, y: r.devCy } : null;
    return {
      index: c?.index ?? null, text: c?.text ?? '', ariaLabel: null,
      box, tap, enabled: null, disabled: null, clickable: null, danger: null,
      id: null, navId: null, dataEsc: null, dataConfirm: null, action: null,
    };
  });
  return {
    ok: true, source: 'qa-ui',
    panelsOpen: qaUi.panelsOpen === true,
    topPanel: qaUi.topPanel ?? null,
    controls,
  };
}

/** Normalize a projected UIAutomator tree into the same bounded surface. */
export function surfaceFromNativeHierarchy(tree, { topPanel = null, panelsOpen = null } = {}) {
  if (!tree || !Array.isArray(tree.nodes)) {
    return { ok: false, source: 'a11y', panelsOpen, topPanel, controls: [], reason: 'a11y-unavailable' };
  }
  const controls = [];
  for (const node of tree.nodes) {
    if (!node?.box) continue;
    const words = Array.isArray(node.values) ? node.values.filter(Boolean) : [];
    if (!words.length) continue;
    controls.push({
      index: node.index ?? null, text: words.join(' '), ariaLabel: null,
      box: { ...node.box },
      tap: { x: Math.round(node.box.x + node.box.w / 2), y: Math.round(node.box.y + node.box.h / 2) },
      enabled: node.enabled === true,
      disabled: node.enabled === false,
      clickable: node.clickable === true,
      danger: null, id: null, navId: null, dataEsc: null,
      dataConfirm: null, action: null, kind: node.kind ?? null,
    });
  }
  return { ok: true, source: 'a11y', panelsOpen, topPanel, controls };
}

/**
 * Find the latest live `startRealmClient ... origin=<url>` line from the
 * current scene WebView log stream. Returns only origin/attempt metadata, never
 * raw log lines.
 */
export function parseSceneTestOriginLog(raw, expectedOrigin = TEST_REALM_ORIGIN) {
  const origins = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const match = /startRealmClient attempt=\d+ origin=([^\s)]+)/.exec(line);
    if (match) origins.push(match[1]);
  }
  const origin = origins.at(-1) ?? null;
  let normalized = null, exact = false;
  try {
    if (origin) {
      const parsed = new URL(origin);
      normalized = parsed.origin;
      exact = origin === parsed.origin;
    }
  } catch { normalized = null; }
  const ok = Boolean(normalized && exact && normalized === expectedOrigin);
  return {
    ok, origin: normalized, expectedOrigin, attempts: origins.length,
    reason: ok ? null : origins.length ? 'origin-mismatch' : 'origin-log-missing',
  };
}

/** Read the latest Hybrid journal event from RedNameHybrid logcat lines. */
export function parseHybridJournalPhase(raw) {
  let last = null;
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.includes('"event":"journal"')) continue;
    const start = line.indexOf('{');
    if (start < 0) continue;
    try {
      const journal = JSON.parse(line.slice(start));
      last = {
        phase: typeof journal.phase === 'string' ? journal.phase : null,
        owner: typeof journal.owner === 'string' ? journal.owner : null,
        revision: Number.isFinite(journal.revision) ? journal.revision : null,
        ready: journal.ready === true,
      };
    } catch { /* ignore malformed line and keep previous journal */ }
  }
  return last ? { ok: true, ...last } : { ok: false, phase: null, owner: null, revision: null, ready: false };
}

/** Parse all valid Hybrid journal events in order, keeping session/transition IDs for binding. */
export function parseHybridJournalEvents(raw) {
  const events = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (!line.includes('"event":"journal"')) continue;
    const start = line.indexOf('{');
    if (start < 0) continue;
    try {
      const journal = JSON.parse(line.slice(start));
      if (!journal || journal.event !== 'journal') continue;
      if (typeof journal.sessionId !== 'string' || !journal.sessionId) continue;
      if (journal.transitionId !== null && (typeof journal.transitionId !== 'string' || !journal.transitionId)) continue;
      if (!Number.isSafeInteger(journal.revision) || journal.revision < 0) continue;
      if (typeof journal.phase !== 'string') continue;
      events.push({
        sessionId: journal.sessionId,
        transitionId: journal.transitionId ?? null,
        revision: journal.revision,
        phase: journal.phase,
        owner: typeof journal.owner === 'string' ? journal.owner : null,
        ready: journal.ready === true,
      });
    } catch { /* ignore malformed line */ }
  }
  return { ok: events.length > 0, events: events.slice(-256) };
}

/** Baseline must be a live scene journal with session/transition identities. */
export function isExitJournalBaseline(event) {
  return Boolean(event && typeof event.sessionId === 'string' && event.sessionId &&
    typeof event.transitionId === 'string' && event.transitionId &&
    Number.isSafeInteger(event.revision) && event.revision >= 0 &&
    event.phase === 'scene' && event.owner === 'scene');
}

/** A later shell event is bound to this exit only when session, transition and revision all match. */
export function matchesExitJournal(event, baseline) {
  return Boolean(isExitJournalBaseline(baseline) && event &&
    event.sessionId === baseline.sessionId &&
    event.transitionId === baseline.transitionId &&
    Number.isSafeInteger(event.revision) && event.revision > baseline.revision &&
    event.phase === 'shell' && event.owner === 'shell');
}

/**
 * Product online scene exit may restore the shell lobby while the journal is
 * still `returning` (owner null) until the player clicks Play. Accept that
 * same-exit transition as a verified returning-lobby state; ack remains tracked
 * separately and is never implied by this helper.
 */
export function isReturningLobbyJournal(event, baseline) {
  return Boolean(isExitJournalBaseline(baseline) && event &&
    event.sessionId === baseline.sessionId &&
    event.transitionId === baseline.transitionId &&
    Number.isSafeInteger(event.revision) && event.revision > baseline.revision &&
    event.phase === 'returning' && event.owner === null);
}

/** Evaluate all non-header `adb devices` rows; any extra/unauthorized/offline state fails closed. */
export function evaluateSingleAuthorizedDevice(raw, expectedSerial) {
  const lines = String(raw ?? '').split(/\r?\n/).map(x => x.trim()).filter(Boolean)
    .filter(line => !/^List of devices attached$/i.test(line));
  const rows = lines.map(line => {
    const parts = line.split(/\s+/);
    return { serial: parts[0] ?? '', state: parts[1] ?? 'unknown' };
  });
  if (rows.length !== 1) return { ok: false, reason: rows.length === 0 ? 'device-none' : 'device-count-not-one', count: rows.length, states: rows.map(r => r.state) };
  const [row] = rows;
  if (row.state !== 'device') return { ok: false, reason: `device-state-${row.state}`, count: 1, states: [row.state] };
  if (!expectedSerial || row.serial !== expectedSerial) return { ok: false, reason: 'device-ownership', count: 1, states: [row.state] };
  return { ok: true, reason: null, count: 1, state: 'device' };
}

/** Parse a forward table result without converting command failure into an empty clean table. */
export function evaluateForwardTable({ ok = true, raw = '', reason = null } = {}) {
  if (ok !== true) return { ok: false, reason: reason || 'forward-list-unavailable', rows: [] };
  const rows = String(raw ?? '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return { ok: true, reason: null, rows };
}

/** Parse `wm size` physical/override dimensions. */
export function parseWmSize(raw) {
  const text = String(raw ?? '');
  const p = /Physical size:\s*(\d+)x(\d+)/i.exec(text);
  const o = /Override size:\s*(\d+)x(\d+)/i.exec(text);
  if (!p) return { ok: false, reason: 'wm-size-missing' };
  const physical = { width: Number(p[1]), height: Number(p[2]) };
  const override = o ? { width: Number(o[1]), height: Number(o[2]) } : null;
  if (![physical.width, physical.height].every(n => Number.isSafeInteger(n) && n > 0))
    return { ok: false, reason: 'wm-size-invalid' };
  if (override && ![override.width, override.height].every(n => Number.isSafeInteger(n) && n > 0))
    return { ok: false, reason: 'wm-override-invalid' };
  return { ok: true, reason: null, physical, override, effective: override ?? physical };
}

/** Parse current display `cur=`/`app=` dimensions and optional rotation token from dumpsys output. */
export function parseWindowDisplays(raw) {
  const text = String(raw ?? '');
  const cur = /\bcur=(\d+)x(\d+)/i.exec(text);
  const app = /\bapp=(\d+)x(\d+)/i.exec(text);
  const rotation = /mCurrentRotation=ROTATION_(0|90|180|270)\b/.exec(text);
  return {
    ok: Boolean(cur || app || rotation),
    cur: cur ? { width: Number(cur[1]), height: Number(cur[2]) } : null,
    app: app ? { width: Number(app[1]), height: Number(app[2]) } : null,
    rotation: rotation ? Number(rotation[1]) / 90 : null,
  };
}

/**
 * Verify the live WebView CSS viewport maps to the current physical display
 * orientation and touch coordinate space. Requires wm size + window display
 * facts + rotation (`dumpsys input` SurfaceOrientation or window rotation) +
 * QA host viewport; missing/mismatched facts fail closed.
 */
export function evaluateDisplayMapping({ wmSizeText, windowDisplaysText, inputText = '', qaViewport } = {}) {
  const wm = parseWmSize(wmSizeText);
  if (!wm.ok) return { ok: false, reason: wm.reason };
  const win = parseWindowDisplays(windowDisplaysText);
  if (!win.ok) return { ok: false, reason: 'window-display-facts-missing' };
  const currentWindowSize = win.cur ?? win.app;
  if (!currentWindowSize && !win.rotation) return { ok: false, reason: 'window-display-size-missing' };
  const vp = qaViewport;
  if (!vp || !Number.isFinite(vp.cssW) || !Number.isFinite(vp.cssH) || !Number.isFinite(vp.dpr) ||
      vp.cssW <= 0 || vp.cssH <= 0 || vp.dpr <= 0)
    return { ok: false, reason: 'viewport-unverified' };
  const viewport = { width: Math.round(vp.cssW * vp.dpr), height: Math.round(vp.cssH * vp.dpr), dpr: vp.dpr };
  const eff = wm.effective;
  const sorted = (a, b) => (a.width === b.width && a.height === b.height) || (a.width === b.height && a.height === b.width);
  if (win.cur && !sorted(eff, win.cur)) return { ok: false, reason: 'wm-window-size-mismatch' };
  if (win.app && !sorted(eff, win.app)) return { ok: false, reason: 'wm-window-app-size-mismatch' };
  let rotation = win.rotation;
  const inputRotation = /SurfaceOrientation:\s*([0-3])\b/.exec(String(inputText ?? ''));
  if (inputRotation) rotation = Number(inputRotation[1]);
  let display;
  if (Number.isSafeInteger(rotation) && rotation >= 0 && rotation <= 3) {
    const oriented = rotation % 2 === 1 ? { width: eff.height, height: eff.width } : { width: eff.width, height: eff.height };
    if (oriented.width !== viewport.width || oriented.height !== viewport.height)
      return { ok: false, reason: 'viewport-display-mismatch' };
    display = oriented;
  } else {
    // `dumpsys window displays` reports `cur=`/`app=` in the current display orientation.
    if (!currentWindowSize) return { ok: false, reason: 'display-rotation-unverified' };
    if (currentWindowSize.width !== viewport.width || currentWindowSize.height !== viewport.height)
      return { ok: false, reason: 'viewport-display-mismatch' };
    display = currentWindowSize;
    rotation = eff.width === currentWindowSize.width && eff.height === currentWindowSize.height ? 0 : 1;
  }
  return {
    ok: true, reason: null,
    display: { width: display.width, height: display.height },
    viewport, rotation,
    rotationSource: Number.isSafeInteger(rotation) && (inputRotation || win.rotation) ? 'reported' : 'current-window-size',
    physical: wm.physical, override: wm.override, windowCur: win.cur, windowApp: win.app,
  };
}

/** Decide terminal run status; cleanup failure or non-passed cleanup can never be observed. */
export function decideUiLeaveTerminal({ ok = false, status = null, cleanup = null, attemptedUi = false } = {}) {
  if (cleanup !== 'passed') return { status: 'failed', reason: 'cleanup-failed' };
  if (ok === true && (String(status ?? '').startsWith('left-') || status === 'not-seated'))
    return { status: 'observed', reason: null };
  return { status: attemptedUi ? 'failed' : 'env-block', reason: null };
}

/**
 * Verify that the live Unity session is bound to the dedicated account, scene
 * and test backend. Requires QA host/status agreement plus a current-PID
 * `startRealmClient origin` log for `expectedOrigin`; configuration files or
 * historical logs alone never satisfy this check.
 */
export function evaluateUnityEnvironmentBinding({
  status, host, logText, expectedAccountTag,
  expectedOrigin = TEST_REALM_ORIGIN,
  displayMapping = null,
  expectedRealmScene = 'prison',
  expectedSceneLocId = 'prison',
} = {}) {
  const reasons = [];
  if (!status?.ok) reasons.push('qa-status-unavailable');
  if (host?.ok !== true) reasons.push('qa-host-unavailable');
  if (status?.host?.kind !== 'hybrid-scene') reasons.push('qa-host-not-scene');
  if (host?.journalPhase !== 'scene' || host?.journalOwner !== 'scene') reasons.push('hybrid-journal-not-scene');
  if (status?.connection?.hasServer !== true || status?.connection?.remote !== true) reasons.push('remote-connection-unverified');
  if (!expectedAccountTag || status?.connection?.accountTag !== expectedAccountTag) reasons.push('account-tag-mismatch');
  if (expectedRealmScene !== null && status?.connection?.realmScene !== expectedRealmScene) reasons.push('realm-scene-mismatch');
  else if (expectedRealmScene === null && (typeof status?.connection?.realmScene !== 'string' || !status.connection.realmScene))
    reasons.push('realm-scene-mismatch');
  if (status?.connection?.routeReady !== true || status?.connection?.helloReceived !== true ||
      status?.connection?.awaitingInit !== false) reasons.push('scene-connection-not-ready');
  if (!Number.isSafeInteger(status?.connection?.wireEpoch) || status.connection.wireEpoch <= 0 ||
      !Number.isSafeInteger(status?.connection?.initLoadGen) || status.connection.initLoadGen <= 0)
    reasons.push('connection-generation-unverified');
  if (expectedSceneLocId !== null && status?.scene?.locId !== expectedSceneLocId) reasons.push('scene-location-mismatch');
  else if (expectedSceneLocId === null && (typeof status?.scene?.locId !== 'string' || !status.scene.locId))
    reasons.push('scene-location-mismatch');
  if (status?.player?.present !== true) reasons.push('player-unverified');
  if (status?.host?.loadingHidden !== true) reasons.push('loading-not-settled');
  const vp = status?.host?.viewport;
  const viewport = vp && Number.isFinite(vp.cssW) && Number.isFinite(vp.cssH) && Number.isFinite(vp.dpr) &&
    vp.cssW > 0 && vp.cssH > 0 && vp.dpr > 0
    ? { width: Math.round(vp.cssW * vp.dpr), height: Math.round(vp.cssH * vp.dpr), dpr: vp.dpr }
    : null;
  if (!viewport) reasons.push('viewport-unverified');
  if (displayMapping !== null) {
    if (displayMapping?.ok !== true) reasons.push(`display-mapping-${displayMapping?.reason ?? 'unverified'}`);
    else if (!viewport || displayMapping.viewport.width !== viewport.width || displayMapping.viewport.height !== viewport.height)
      reasons.push('display-mapping-viewport-mismatch');
  }
  const originLog = parseSceneTestOriginLog(logText, expectedOrigin);
  if (!originLog.ok) reasons.push(`test-origin-${originLog.reason}`);
  const ok = reasons.length === 0;
  const wireEpoch = status?.connection?.wireEpoch;
  const initLoadGen = status?.connection?.initLoadGen;
  const effectiveViewport = displayMapping?.ok === true ? displayMapping.viewport : viewport;
  return {
    ok, reasons,
    evidence: {
      qaHostKind: status?.host?.kind ?? null,
      journalPhase: host?.journalPhase ?? null,
      journalOwner: host?.journalOwner ?? null,
      hasServer: status?.connection?.hasServer === true,
      remote: status?.connection?.remote === true,
      accountTagMatches: status?.connection?.accountTag === expectedAccountTag,
      realmScene: status?.connection?.realmScene ?? null,
      sceneLocId: status?.scene?.locId ?? null,
      wireEpoch: Number.isSafeInteger(wireEpoch) ? wireEpoch : null,
      initLoadGen: Number.isSafeInteger(initLoadGen) ? initLoadGen : null,
      origin: originLog.origin,
      originLogMatches: originLog.ok,
      originLogAttempts: originLog.attempts,
      viewport: effectiveViewport ?? null,
      display: displayMapping?.ok === true ? displayMapping.display : null,
      rotation: displayMapping?.ok === true ? displayMapping.rotation : null,
    },
    limitations: [
      'Current-PID WebView startRealmClient origin log is client-side startup evidence, not TLS peer or server-log proof.',
      'Hybrid journal phase/owner comes from the product read-only host diagnostic; it is not a save receipt.',
    ],
    binding: ok ? {
      environment: {
        verified: true, origin: originLog.origin,
        source: 'qa-host-status+current-pid-startRealmClient-log',
        evidence: {
          qaHostKind: status.host.kind, journalPhase: host.journalPhase, journalOwner: host.journalOwner,
          accountTagMatches: true, originLogMatches: true,
          viewport: effectiveViewport, display: displayMapping?.ok === true ? displayMapping.display : null,
          rotation: displayMapping?.ok === true ? displayMapping.rotation : null,
        },
        limitations: [
          'Client-side startup log plus same-session QA status; server-side log correlation remains recommended.',
        ],
      },
      deviceAccountAssociation: 'verified',
      sceneOwnership: 'verified',
      connectionId: `wire:${wireEpoch}:init:${initLoadGen}`,
      sceneInstance: `${expectedSceneLocId ?? (typeof status?.scene?.locId === 'string' && status.scene.locId ? status.scene.locId : 'prison')}:wire:${wireEpoch}:init:${initLoadGen}`,
      foreground: 'unity',
      scene: expectedSceneLocId ?? (typeof status?.scene?.locId === 'string' && status.scene.locId ? status.scene.locId : 'prison'),
      loadingHidden: true,
      viewport: effectiveViewport,
    } : null,
  };
}

/**
 * @typedef {Object} SceneCdpTarget
 * @property {string} id
 * @property {string} url
 * @property {string} origin
 * @property {string} webSocketDebuggerUrl
 */

/** Default WebView origins accepted for the live scene UI target. */
export const SCENE_CDP_ALLOWED_ORIGINS = Object.freeze([
  'https://rn-ui.local',
  'https://rn-test.zaohua.top',
]);

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function positiveBox(box) {
  return Boolean(box) && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(box[k])) &&
    box.w > 0 && box.h > 0;
}

function normalizeControlWords(control) {
  return [control?.text, control?.ariaLabel].map(normalizeLabelText).filter(Boolean);
}

/**
 * Validate the CDP `/json/version` payload against the expected Android package.
 * Missing payloads and package mismatches fail closed.
 */
export function evaluateCdpVersion(version, expectedPackage) {
  if (!version || typeof version !== 'object') return { ok: false, reason: 'cdp-version-unavailable' };
  if (typeof expectedPackage === 'string' && expectedPackage &&
      version['Android-Package'] !== expectedPackage) {
    return { ok: false, reason: 'cdp-package-mismatch' };
  }
  return {
    ok: true, reason: null,
    package: typeof version['Android-Package'] === 'string' ? version['Android-Package'] : null,
    browser: typeof version.Browser === 'string' ? version.Browser.slice(0, 80) : null,
  };
}

/**
 * Select exactly one live page target from CDP `/json/list`. Multiple page
 * targets, a missing debugger URL, an unexpected origin, or a target changed
 * from the bound id/url all fail closed.
 */
export function selectSceneCdpTarget(targets, {
  expectedTarget = null,
  allowedOrigins = SCENE_CDP_ALLOWED_ORIGINS,
} = {}) {
  if (!Array.isArray(targets)) return { ok: false, reason: 'cdp-target-list-unavailable', target: null };
  const candidates = [];
  for (const candidate of targets) {
    if (!candidate || typeof candidate !== 'object' || candidate.type !== 'page') continue;
    if (typeof candidate.webSocketDebuggerUrl !== 'string' ||
        !/^wss?:\/\//i.test(candidate.webSocketDebuggerUrl)) continue;
    if (typeof candidate.url !== 'string' || !/^https?:\/\//i.test(candidate.url)) continue;
    let parsed;
    try { parsed = new URL(candidate.url); } catch { continue; }
    candidates.push({
      id: typeof candidate.id === 'string' ? candidate.id : '',
      url: candidate.url,
      origin: parsed.origin,
      path: parsed.pathname,
      title: typeof candidate.title === 'string' ? candidate.title.slice(0, 80) : '',
      webSocketDebuggerUrl: candidate.webSocketDebuggerUrl,
    });
  }
  if (candidates.length === 0) return { ok: false, reason: 'cdp-target-missing', target: null };
  if (candidates.length > 1) {
    return { ok: false, reason: 'cdp-target-ambiguous', target: null, count: candidates.length };
  }
  const target = candidates[0];
  if (!target.id) return { ok: false, reason: 'cdp-target-invalid', target: null };
  if (Array.isArray(allowedOrigins) && allowedOrigins.length &&
      !allowedOrigins.includes(target.origin)) {
    return { ok: false, reason: 'cdp-target-origin-mismatch', target: null, count: 1 };
  }
  if (expectedTarget) {
    if ((expectedTarget.id && target.id !== expectedTarget.id) ||
        (expectedTarget.url && target.url !== expectedTarget.url) ||
        (expectedTarget.origin && target.origin !== expectedTarget.origin)) {
      return { ok: false, reason: 'cdp-target-changed', target: null, count: 1 };
    }
  }
  return { ok: true, reason: null, target, count: 1 };
}

/**
 * Verify the current CDP page viewport maps to the physically verified display
 * viewport (`cssW*dpr`/`cssH*dpr`). Missing or mismatched viewport facts fail
 * closed instead of allowing pixel taps with stale geometry.
 */
export function evaluateCdpViewport(cdpViewport, expectedViewport = null) {
  if (!cdpViewport || typeof cdpViewport !== 'object')
    return { ok: false, reason: 'viewport-unverified', viewport: null };
  const { cssW, cssH, dpr } = cdpViewport;
  if (!finitePositive(cssW) || !finitePositive(cssH) || !finitePositive(dpr))
    return { ok: false, reason: 'viewport-unverified', viewport: null };
  const viewport = {
    width: Math.round(cssW * dpr),
    height: Math.round(cssH * dpr),
    dpr,
  };
  if (!expectedViewport || !finitePositive(expectedViewport.width) || !finitePositive(expectedViewport.height))
    return { ok: false, reason: 'viewport-unverified', viewport };
  if (Math.abs(viewport.width - expectedViewport.width) > 1 ||
      Math.abs(viewport.height - expectedViewport.height) > 1 ||
      (finitePositive(expectedViewport.dpr) && Math.abs(viewport.dpr - expectedViewport.dpr) > 0.01)) {
    return { ok: false, reason: 'coordinate-mapping-mismatch', viewport };
  }
  return { ok: true, reason: null, viewport, cssW, cssH };
}

function normalizeCdpControl(raw, index, dpr, danger = null) {
  if (!raw || typeof raw !== 'object') return null;
  const text = normalizeLabelText(raw.text).slice(0, 60);
  const ariaLabel = normalizeLabelText(raw.ariaLabel).slice(0, 60) || null;
  const dataEsc = typeof raw.dataEsc === 'string' ? raw.dataEsc.slice(0, 40) : null;
  const dataConfirm = typeof raw.dataConfirm === 'string' ? raw.dataConfirm.slice(0, 24) : null;
  const navId = typeof raw.dataNavId === 'string' ? raw.dataNavId.slice(0, 40)
    : (typeof raw.navId === 'string' ? raw.navId.slice(0, 40) : null);
  const id = typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 48) : null;
  if (!text && !ariaLabel && !dataEsc && !dataConfirm) return null;
  const css = raw.boxCss;
  if (!positiveBox(css)) return null;
  const box = {
    x: Math.round(css.x * dpr),
    y: Math.round(css.y * dpr),
    w: Math.round(css.w * dpr),
    h: Math.round(css.h * dpr),
  };
  const tap = {
    x: Math.round((css.x + css.w / 2) * dpr),
    y: Math.round((css.y + css.h / 2) * dpr),
  };
  const disabledFlag = raw.disabled === true || raw.ariaDisabled === true || raw.enabled === false;
  const enabled = !disabledFlag;
  return {
    index,
    text,
    ariaLabel,
    box,
    tap,
    enabled,
    disabled: !enabled,
    clickable: raw.clickable === true && enabled,
    danger: typeof raw.danger === 'boolean' ? raw.danger : danger,
    id,
    navId,
    dataEsc,
    dataConfirm,
    action: null,
    dataConfirmedAction: dataConfirm,
  };
}

/**
 * Normalize a live, read-only CDP DOM observation into bounded panel/control
 * evidence. Coordinates are converted from CSS pixels to physical device
 * pixels using the same DPR as the verified viewport.
 */
export function normalizeCdpObservation(observation, { expectedViewport = null } = {}) {
  const fail = reason => ({ ok: false, reason, source: 'scene-cdp', viewport: null, controls: [], panels: null });
  if (!observation || typeof observation !== 'object' || observation.ok === false) {
    return fail(observation?.reason ?? 'cdp-observation-unavailable');
  }
  const viewportResult = evaluateCdpViewport(observation.viewport, expectedViewport);
  if (!viewportResult.ok) return fail(viewportResult.reason);
  const dpr = viewportResult.viewport.dpr;
  const escRaw = observation.escMenu && typeof observation.escMenu === 'object' ? observation.escMenu : {};
  const cfRaw = observation.confirmDialog && typeof observation.confirmDialog === 'object' ? observation.confirmDialog : {};
  const escCount = Number.isSafeInteger(escRaw.count) && escRaw.count >= 0 ? escRaw.count : 0;
  const cfCount = Number.isSafeInteger(cfRaw.count) && cfRaw.count >= 0 ? cfRaw.count : 0;
  const escVisible = escRaw.visible === true && Number.isSafeInteger(escRaw.visibleCount) && escRaw.visibleCount === 1 && escCount === 1;
  const cfVisible = cfRaw.visible === true && Number.isSafeInteger(cfRaw.visibleCount) && cfRaw.visibleCount === 1 && cfCount === 1;
  let cfDanger = null;
  if (cfCount > 0) {
    const variant = typeof cfRaw.variant === 'string' ? cfRaw.variant : null;
    cfDanger = cfRaw.dangerAttr === true || variant === 'destructive' || variant === 'exit';
  }
  const escControls = (Array.isArray(escRaw.controls) ? escRaw.controls : [])
    .map((c, i) => normalizeCdpControl(c, i, dpr, null))
    .filter(Boolean)
    .slice(0, 32);
  const cfControls = (Array.isArray(cfRaw.controls) ? cfRaw.controls : [])
    .map((c, i) => normalizeCdpControl(c, i, dpr, cfDanger))
    .filter(Boolean)
    .slice(0, 32);
  const cfCancelPresent = cfRaw.cancelPresent === true ||
    cfControls.some(c => c.dataConfirm === 'cancel' || c.dataConfirmedAction === 'cancel');
  const cfOkPresent = cfRaw.okPresent === true ||
    cfControls.some(c => c.dataConfirm === 'ok' || c.dataConfirmedAction === 'ok');
  return {
    ok: true,
    reason: null,
    source: 'scene-cdp',
    viewport: viewportResult.viewport,
    cssViewport: { cssW: viewportResult.cssW, cssH: viewportResult.cssH, dpr },
    origin: typeof observation.origin === 'string' ? observation.origin : null,
    url: typeof observation.url === 'string' ? observation.url.slice(0, 256) : null,
    panels: {
      escMenu: { count: escCount, visible: escVisible, controls: escControls },
      confirmDialog: {
        count: cfCount, visible: cfVisible, controls: cfControls, danger: cfDanger,
        dangerAttr: cfRaw.dangerAttr === true,
        variant: typeof cfRaw.variant === 'string' ? cfRaw.variant.slice(0, 32) : null,
        role: typeof cfRaw.role === 'string' ? cfRaw.role.slice(0, 32) : null,
        cancelPresent: cfCancelPresent, okPresent: cfOkPresent,
      },
    },
  };
}

/**
 * Cross-check interface-provided controls (QA `/__qa/ui`) against the live CDP
 * controls for the same labels. Missing/ambiguous DOM controls or a device
 * coordinate difference beyond tolerance stop the run; interface controls
 * without geometry are reported as unchecked so the caller can use DOM
 * coordinates without claiming interface verification.
 */
export function crossCheckInterfaceControls({
  qaControls = [],
  cdpControls = [],
  dpr = null,
  labels = [],
  tolerancePx = 12,
} = {}) {
  const wanted = new Set((Array.isArray(labels) ? labels : []).map(normalizeLabelText).filter(Boolean));
  if (!wanted.size) return { ok: true, reason: null, checked: 0, skipped: 0 };
  const qaSource = Array.isArray(qaControls) ? qaControls : [];
  const cdpSource = Array.isArray(cdpControls) ? cdpControls : [];
  const qaHits = qaSource.filter(c => normalizeControlWords(c).some(w => wanted.has(w)));
  if (!qaHits.length) return { ok: true, reason: null, checked: 0, skipped: 0 };
  const tolerance = Number.isFinite(tolerancePx) && tolerancePx >= 0 ? tolerancePx : 12;
  let checked = 0, skipped = 0;
  const usedCdp = new Set();
  for (const qa of qaHits) {
    const qaWords = new Set(normalizeControlWords(qa));
    const matches = cdpSource.filter(c => normalizeControlWords(c).some(w => qaWords.has(w)));
    if (matches.length === 0) {
      return { ok: false, reason: 'ui-cdp-control-missing', checked, skipped, detail: { label: qa.text || qa.ariaLabel || '' } };
    }
    if (matches.length > 1) {
      return { ok: false, reason: 'ui-cdp-control-ambiguous', checked, skipped, detail: { label: qa.text || qa.ariaLabel || '', count: matches.length } };
    }
    const cdp = matches[0];
    if (usedCdp.has(cdp)) {
      return { ok: false, reason: 'ui-cdp-control-ambiguous', checked, skipped, detail: { label: qa.text || qa.ariaLabel || '', duplicateInterface: true } };
    }
    usedCdp.add(cdp);
    if (!qa.box || !qa.tap || !finitePositive(dpr)) { skipped += 1; continue; }
    if (!cdp.box || !cdp.tap) {
      return { ok: false, reason: 'ui-cdp-control-box-invalid', checked, skipped };
    }
    const qaTap = qa.tap;
    const distance = Math.hypot(qaTap.x - cdp.tap.x, qaTap.y - cdp.tap.y);
    if (!Number.isFinite(distance) || distance > tolerance) {
      return {
        ok: false, reason: 'ui-coordinate-mismatch', checked, skipped,
        detail: { label: qa.text || qa.ariaLabel || '', deltaPx: Number.isFinite(distance) ? Math.round(distance) : null },
      };
    }
    const qaBox = {
      x: qa.box.x * dpr, y: qa.box.y * dpr, w: qa.box.w * dpr, h: qa.box.h * dpr,
    };
    const boxMismatch = ['x', 'y', 'w', 'h'].some(k => Math.abs(qaBox[k] - cdp.box[k]) > tolerance);
    if (boxMismatch) {
      return {
        ok: false, reason: 'ui-coordinate-mismatch', checked, skipped,
        detail: { label: qa.text || qa.ariaLabel || '', edge: true },
      };
    }
    checked += 1;
  }
  return { ok: true, reason: null, checked, skipped };
}

function derivedStatusViewport(viewport) {
  if (!viewport || !finitePositive(viewport.cssW) || !finitePositive(viewport.cssH) || !finitePositive(viewport.dpr))
    return null;
  return {
    width: Math.round(viewport.cssW * viewport.dpr),
    height: Math.round(viewport.cssH * viewport.dpr),
    dpr: viewport.dpr,
  };
}

function preferInterfaceGeometry(cdpControls, qaControls, dpr) {
  const qaSource = Array.isArray(qaControls) ? qaControls : [];
  let interfaceGeometry = 0, domGeometry = 0;
  const controls = (Array.isArray(cdpControls) ? cdpControls : []).map(cdp => {
    const cdpWords = new Set(normalizeControlWords(cdp));
    const matches = qaSource.filter(qa => normalizeControlWords(qa).some(word => cdpWords.has(word)));
    if (matches.length === 1 && matches[0].box && matches[0].tap && finitePositive(dpr)) {
      const qa = matches[0];
      interfaceGeometry += 1;
      return {
        ...cdp,
        box: {
          x: Math.round(qa.box.x * dpr), y: Math.round(qa.box.y * dpr),
          w: Math.round(qa.box.w * dpr), h: Math.round(qa.box.h * dpr),
        },
        tap: { x: qa.tap.x, y: qa.tap.y },
        geometrySource: 'qa-ui',
      };
    }
    domGeometry += 1;
    return { ...cdp, geometrySource: 'scene-cdp' };
  });
  return { controls, interfaceGeometry, domGeometry };
}

/**
 * Combine the interface-first QA `/__qa/ui` projection with live read-only CDP
 * DOM attributes. Interface state is used whenever available; DOM supplies the
 * live enabled/danger/confirm semantics and validates QA coordinates. When the
 * two sources agree, interface geometry is kept as the primary coordinate;
 * DOM geometry is used only for controls the interface cannot expose or when
 * the interface is unavailable. Clean-state prechecks always require the
 * interface.
 */
export function combineUiEvidence({
  qaUi = null,
  qaUiError = null,
  qaStatusViewport = null,
  cdpObservation = null,
  cdpError = null,
  expectedViewport = null,
  kind = null,
  labels = {},
  tolerancePx = 12,
} = {}) {
  const fail = (reason, extra = {}) => ({
    ok: false, reason, source: 'ui-evidence', viewport: null, controls: [],
    panelsOpen: false, topPanel: null, danger: null, cancelPresent: false,
    evidence: { interfaceUsed: extra.interfaceUsed === true || extra.qaUiUsed === true, domUsedFor: [], qaUiError: qaUiError ?? null, cdpError: cdpError ?? null, ...extra },
  });
  const qaViewport = derivedStatusViewport(qaStatusViewport);
  if (expectedViewport && qaViewport &&
      (Math.abs(expectedViewport.width - qaViewport.width) > 1 ||
       Math.abs(expectedViewport.height - qaViewport.height) > 1 ||
       (finitePositive(expectedViewport.dpr) && Math.abs(expectedViewport.dpr - qaViewport.dpr) > 0.01))) {
    return fail('coordinate-mapping-mismatch', { viewportChecked: false });
  }
  const expected = expectedViewport ?? qaViewport;
  if (!expected) return fail('viewport-unverified');
  if (!cdpObservation || cdpObservation.ok === false) {
    return fail('ui-live-dom-unavailable', { cdpReason: cdpObservation?.reason ?? cdpError ?? null });
  }
  const normalized = normalizeCdpObservation(cdpObservation, { expectedViewport: expected });
  if (!normalized.ok) return fail(normalized.reason, { cdpReason: normalized.reason });
  const surfaces = normalized.panels;
  const qaOk = qaUi && qaUi.ok === true && Array.isArray(qaUi.controls);
  const qaSurface = qaOk ? surfaceFromQaUi(qaUi) : null;
  const qaControls = qaSurface?.ok ? qaSurface.controls : [];
  const dpr = normalized.viewport.dpr;
  const exitLabels = Array.isArray(labels.exitMenu) ? labels.exitMenu : [];
  const confirmLabels = Array.isArray(labels.confirm) ? labels.confirm : [];
  const cancelLabels = Array.isArray(labels.cancel) ? labels.cancel : [];
  const baseEvidence = {
    qaUiUsed: qaOk,
    qaUiError: qaUiError ?? (qaUi && qaUi.ok !== true ? (qaUi.reason ?? null) : null),
    cdpError: cdpError ?? null,
    viewport: normalized.viewport,
    coordinateTolerancePx: Number.isFinite(tolerancePx) && tolerancePx >= 0 ? tolerancePx : 12,
  };

  if (!qaOk) {
    // Clean-state precheck must be proven by the interface; DOM alone cannot
    // prove that no unknown product panel is open.
    if (!kind || kind === 'precheck') return fail('ui-qa-ui-unavailable', baseEvidence);
    if (kind === 'exitMenu') {
      if (surfaces.escMenu.count > 1) return fail('ui-cdp-root-ambiguous', baseEvidence);
      if (surfaces.confirmDialog.visible) return fail('ui-panel-state-mismatch', baseEvidence);
      if (!surfaces.escMenu.visible) {
        return {
          ok: true, source: 'scene-cdp', panelsOpen: false, topPanel: null, controls: [],
          danger: null, cancelPresent: false, viewport: normalized.viewport,
          evidence: { ...baseEvidence, interfaceUsed: false, domUsedFor: ['panel-state', 'controls', 'enabled', 'semantics', 'coordinates'] },
        };
      }
      return {
        ok: true, source: 'scene-cdp', panelsOpen: true, topPanel: 'escMenu',
        controls: surfaces.escMenu.controls, danger: null, cancelPresent: false,
        viewport: normalized.viewport,
        evidence: { ...baseEvidence, interfaceUsed: false, domUsedFor: ['panel-state', 'controls', 'enabled', 'semantics', 'coordinates'] },
      };
    }
    if (kind === 'confirm') {
      if (surfaces.confirmDialog.count > 1) return fail('ui-cdp-root-ambiguous', baseEvidence);
      if (surfaces.escMenu.visible) return fail('ui-panel-state-mismatch', baseEvidence);
      if (!surfaces.confirmDialog.visible) {
        return {
          ok: true, source: 'scene-cdp', panelsOpen: false, topPanel: null, controls: [],
          danger: null, cancelPresent: false, viewport: normalized.viewport,
          evidence: { ...baseEvidence, interfaceUsed: false, domUsedFor: ['panel-state', 'controls', 'enabled', 'semantics', 'coordinates'] },
        };
      }
      return {
        ok: true, source: 'scene-cdp', panelsOpen: true, topPanel: 'confirmDialog',
        controls: surfaces.confirmDialog.controls, danger: surfaces.confirmDialog.danger,
        cancelPresent: surfaces.confirmDialog.cancelPresent, viewport: normalized.viewport,
        evidence: { ...baseEvidence, interfaceUsed: false, domUsedFor: ['panel-state', 'controls', 'enabled', 'confirm-semantics', 'coordinates'] },
      };
    }
    return fail('ui-qa-ui-unavailable', baseEvidence);
  }

  const qaPanelsOpen = qaUi.panelsOpen === true;
  const qaTopPanel = typeof qaUi.topPanel === 'string' ? qaUi.topPanel : null;
  const domUsedFor = ['enabled', 'clickable', 'control-attributes', 'confirm-semantics', 'coordinates-verification'];
  if (!qaPanelsOpen && qaTopPanel === null) {
    if (surfaces.escMenu.visible || surfaces.confirmDialog.visible) {
      return fail('ui-panel-state-mismatch', baseEvidence);
    }
    return {
      ok: true, source: 'qa-ui+cdp', panelsOpen: false, topPanel: null, controls: [],
      danger: null, cancelPresent: false, viewport: normalized.viewport,
      evidence: { ...baseEvidence, interfaceUsed: true, domUsedFor },
    };
  }
  if (qaTopPanel === 'escMenu') {
    if (surfaces.escMenu.count > 1) return fail('ui-cdp-root-ambiguous', baseEvidence);
    if (!surfaces.escMenu.visible) return fail('ui-cdp-panel-mismatch', baseEvidence);
    const check = crossCheckInterfaceControls({
      qaControls, cdpControls: surfaces.escMenu.controls, dpr, labels: exitLabels, tolerancePx,
    });
    if (!check.ok) return fail(check.reason, { ...baseEvidence, check: check.detail ?? null });
    if (check.checked === 0 && qaControls.some(c => normalizeControlWords(c).some(w => new Set(exitLabels.map(normalizeLabelText)).has(w)))) domUsedFor.push('controls-fallback');
    const merged = preferInterfaceGeometry(surfaces.escMenu.controls, qaControls, dpr);
    return {
      ok: true, source: 'qa-ui+cdp', panelsOpen: true, topPanel: 'escMenu',
      controls: merged.controls, danger: null, cancelPresent: false,
      viewport: normalized.viewport,
      evidence: {
        ...baseEvidence, interfaceUsed: true, domUsedFor,
        coordinateChecked: check.checked, coordinateSkipped: check.skipped,
        interfaceGeometryCount: merged.interfaceGeometry, domGeometryCount: merged.domGeometry,
      },
    };
  }
  if (qaTopPanel === 'confirmDialog') {
    if (surfaces.confirmDialog.count > 1) return fail('ui-cdp-root-ambiguous', baseEvidence);
    if (!surfaces.confirmDialog.visible) return fail('ui-cdp-panel-mismatch', baseEvidence);
    const checkOk = crossCheckInterfaceControls({
      qaControls, cdpControls: surfaces.confirmDialog.controls, dpr, labels: confirmLabels, tolerancePx,
    });
    if (!checkOk.ok) return fail(checkOk.reason, { ...baseEvidence, check: checkOk.detail ?? null });
    const checkCancel = crossCheckInterfaceControls({
      qaControls, cdpControls: surfaces.confirmDialog.controls, dpr, labels: cancelLabels, tolerancePx,
    });
    if (!checkCancel.ok) return fail(checkCancel.reason, { ...baseEvidence, check: checkCancel.detail ?? null });
    const confirmSet = new Set(confirmLabels.map(normalizeLabelText).filter(Boolean));
    const cancelSet = new Set(cancelLabels.map(normalizeLabelText).filter(Boolean));
    const qaHasConfirmLabel = qaControls.some(c => normalizeControlWords(c).some(w => confirmSet.has(w)));
    const qaHasCancelLabel = qaControls.some(c => normalizeControlWords(c).some(w => cancelSet.has(w)));
    if (!qaHasConfirmLabel || !qaHasCancelLabel) domUsedFor.push('controls-fallback');
    const merged = preferInterfaceGeometry(surfaces.confirmDialog.controls, qaControls, dpr);
    return {
      ok: true, source: 'qa-ui+cdp', panelsOpen: true, topPanel: 'confirmDialog',
      controls: merged.controls, danger: surfaces.confirmDialog.danger,
      cancelPresent: surfaces.confirmDialog.cancelPresent, viewport: normalized.viewport,
      evidence: {
        ...baseEvidence, interfaceUsed: true, domUsedFor,
        coordinateChecked: checkOk.checked + checkCancel.checked,
        coordinateSkipped: checkOk.skipped + checkCancel.skipped,
        interfaceGeometryCount: merged.interfaceGeometry, domGeometryCount: merged.domGeometry,
      },
    };
  }
  if (qaPanelsOpen) {
    return {
      ok: true, source: 'qa-ui+cdp', panelsOpen: true, topPanel: qaTopPanel, controls: [],
      danger: null, cancelPresent: false, viewport: normalized.viewport,
      evidence: { ...baseEvidence, interfaceUsed: true, domUsedFor },
    };
  }
  return fail('ui-panel-state-mismatch', baseEvidence);
}

/**
 * Cross-check a resolved control against UIAutomator nodes when the scene
 * WebView exposes them. `not-exposed` is a limitation, while `disabled`,
 * `ambiguous` or `moved` require the caller to stop before tapping.
 */
export function evaluateA11yCrossCheck(tree, { labels = [], expectedTap = null, tolerancePx = 12 } = {}) {
  if (!tree || !Array.isArray(tree.nodes)) return { status: 'unavailable', count: 0 };
  if (!Array.isArray(labels) || !labels.length) return { status: 'labels-unavailable', count: 0 };
  const wanted = new Set(labels.map(normalizeLabelText).filter(Boolean));
  const matches = tree.nodes.filter(node => node?.box &&
    Array.isArray(node.values) && node.values.some(v => wanted.has(normalizeLabelText(v))));
  if (!matches.length) return { status: 'not-exposed', count: 0 };
  const actionable = matches.filter(node => node.enabled === true && node.clickable === true);
  if (!actionable.length) return { status: 'disabled', count: matches.length };
  if (actionable.length > 1) return { status: 'ambiguous', count: actionable.length };
  const node = actionable[0];
  const tap = { x: Math.round(node.box.x + node.box.w / 2), y: Math.round(node.box.y + node.box.h / 2) };
  if (expectedTap && Number.isFinite(expectedTap.x) && Number.isFinite(expectedTap.y) &&
      Math.hypot(tap.x - expectedTap.x, tap.y - expectedTap.y) > tolerancePx) {
    return { status: 'moved', count: 1, tap, box: { ...node.box } };
  }
  return { status: 'verified', count: 1, tap, box: { ...node.box } };
}
