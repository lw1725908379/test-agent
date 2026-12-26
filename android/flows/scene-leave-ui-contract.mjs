/**
 * Product UI contract for the Android intro UI-leave path (offline, read-only).
 *
 * Reads the current product source and localized labels each time it is called so
 * selector/attribute/label drift fails closed before any device input. It also
 * selects a unique, visible, enabled action from a normalized UI surface while
 * rejecting ambiguity, stale boxes and unexpected panels. No device, network,
 * credential or product write is performed here.
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TEST_REALM_ORIGIN = 'https://rn-test.zaohua.top';

export const SCENE_LEAVE_UI_SOURCE_FILES = Object.freeze([
  'game/src/ui-mobile/panels/escMenu.ts',
  'game/src/ui-mobile/panels/confirmDialog.ts',
  'game/src/ui-mobile/panels.ts',
  'game/src/ui-components/mobile/window/esc-menu-view/index.ts',
  'game/src/ui-components/mobile/business/menu-nav-card/index.ts',
  'game/src/ui-components/mobile/window/confirm-dialog/index.ts',
  'game/src/ui-overlay/originalUiApp.ts',
  'game/src/render/touch/mountPad.ts',
  'game/src/ui-components/mobile/hud/touch-control/index.ts',
  'game/src/backend/remote/session.ts',
  'forgeaxN/app-packager/targets/android-chromium/template/app/src/hybrid/kotlin/com/forgeax/packager/chromium/HybridUnityActivity.kt',
  'unity/Assets/Scripts/Hybrid/RnHybridHost.cs',
]);

/** Default product checkout: sibling `redname` directory next to this test repo. */
export const DEFAULT_PRODUCT_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)), '../../..', 'redname',
);

const normalize = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const sha256 = text => createHash('sha256').update(text).digest('hex');

/**
 * Extract localized labels for a source key from common i18n dictionaries.
 * Missing dictionaries are ignored; the Chinese source key is always included.
 */
async function labelSetForKeys(keys, productRoot, readFileImpl, readdirImpl) {
  const sets = new Map(keys.map(k => [k, new Set([k])]));
  const root = path.join(productRoot, 'game/src/i18n/common');
  let entries = [];
  try { entries = await readdirImpl(root, { withFileTypes: true }); } catch { return sets; }
  for (const entry of entries) {
    if (!entry?.isDirectory?.()) continue;
    let dict;
    try { dict = JSON.parse(await readFileImpl(path.join(root, entry.name, 'ui.json'), 'utf8')); } catch { continue; }
    if (!dict || typeof dict !== 'object') continue;
    for (const key of keys) {
      const translated = dict[key];
      if (typeof translated === 'string' && translated.trim()) sets.get(key).add(normalize(translated));
    }
  }
  for (const [key, set] of sets) set.add(normalize(key));
  return sets;
}

/**
 * Verify current product source anchors and return fail-closed selectors and
 * localized labels for the UI exit menu/confirm dialog. Any unreadable source
 * or missing anchor yields `{ok:false, missing}` without guessing selectors.
 */
export async function verifySceneLeaveUiContract({
  productRoot = process.env.RN_PRODUCT_ROOT || DEFAULT_PRODUCT_ROOT,
  readFileImpl = readFile,
  readdirImpl = readdir,
} = {}) {
  const sources = {};
  const missing = [];
  const fileHashes = {};
  for (const rel of SCENE_LEAVE_UI_SOURCE_FILES) {
    try {
      const text = await readFileImpl(path.join(productRoot, rel), 'utf8');
      sources[rel] = text.replace(/\r\n/g, '\n');
      fileHashes[rel] = sha256(sources[rel]);
    } catch {
      missing.push({ file: rel, anchor: 'source-unreadable' });
    }
  }
  const has = (rel, anchor, test) => {
    const src = sources[rel];
    if (src === undefined) return false;
    const ok = typeof test === 'function' ? Boolean(test(src)) : test.test(src);
    if (!ok) missing.push({ file: rel, anchor });
    return ok;
  };
  const regex = pattern => new RegExp(pattern.source, pattern.flags);

  const escMenuFile = 'game/src/ui-mobile/panels/escMenu.ts';
  const escMenu = sources[escMenuFile] ?? '';
  let exitKey = null, exitAlwaysEnabled = false;
  if (escMenu) {
    const exitLine = escMenu.split('\n').find(line => /\bid:\s*["']exit["']/.test(line)) ?? '';
    exitKey = /tr\(["']([^"']+)["']\)/.exec(exitLine)?.[1] ?? null;
    const panelNull = /panel:\s*null/.test(exitLine);
    const online = /online:\s*true/.test(exitLine);
    const offline = /offline:\s*true/.test(exitLine);
    const noGrey = !/greyWhenArrested/.test(exitLine);
    if (!exitLine) missing.push({ file: escMenuFile, anchor: 'exit-entry-line' });
    if (!exitKey) missing.push({ file: escMenuFile, anchor: 'exit-entry-label' });
    if (!panelNull) missing.push({ file: escMenuFile, anchor: 'exit-entry-panel-null' });
    if (!online || !offline) missing.push({ file: escMenuFile, anchor: 'exit-entry-online-offline-true' });
    if (!noGrey) missing.push({ file: escMenuFile, anchor: 'exit-entry-no-greyWhenArrested' });
    exitAlwaysEnabled = Boolean(exitKey && panelNull && online && offline && noGrey);
  }
  const leaveStart = escMenu.indexOf('export function leaveGameDialog');
  const leaveRest = leaveStart >= 0 ? escMenu.slice(leaveStart) : '';
  const leaveEnd = leaveRest ? leaveRest.indexOf('\nexport ', 10) : -1;
  const leaveBlock = leaveEnd > 0 ? leaveRest.slice(0, leaveEnd) : leaveRest.slice(0, 1600);
  const confirmKey = /confirm:\s*tr\(["']([^"']+)["']\)/.exec(leaveBlock)?.[1] ?? null;
  const titleKey = /title:\s*tr\(["']([^"']+)["']\)/.exec(leaveBlock)?.[1] ?? null;
  const cancelKey = /cancel:\s*tr\(["']([^"']+)["']\)/.exec(leaveBlock)?.[1] ?? null;
  const leaveDanger = /danger:\s*true/.test(leaveBlock);
  const leaveVariant = /variant:\s*["']exit["']/.test(leaveBlock);
  const leaveHideClose = /hideClose:\s*true/.test(leaveBlock);
  has(escMenuFile, 'leave-dialog-confirm-label', () => Boolean(confirmKey));
  has(escMenuFile, 'leave-dialog-danger', () => leaveDanger);
  has(escMenuFile, 'leave-dialog-exit-variant', () => leaveVariant);
  has(escMenuFile, 'leave-dialog-hide-close', () => leaveHideClose);
  has(escMenuFile, 'exit-opens-confirm-dialog', /panel:\s*["']confirmDialog["']/);
  has(escMenuFile, 'exit-uses-leaveGameDialog', /leaveGameDialog\(/);
  has(escMenuFile, 'exit-calls-confirmSceneExit', /confirmSceneExit\(/);

  const escViewFile = 'game/src/ui-components/mobile/window/esc-menu-view/index.ts';
  has(escViewFile, 'esc-root-component', regex(/"data-rn-component"\s*:\s*"esc-menu-view"/));
  has(escViewFile, 'esc-footer-class', regex(/\brn-emv-actions\b/));
  has(escViewFile, 'esc-footer-action-ids', regex(/\bnavId:\s*action\.id/));
  has(escViewFile, 'esc-footer-action-data', regex(/\bescId:\s*action\.id/));

  const navCardFile = 'game/src/ui-components/mobile/business/menu-nav-card/index.ts';
  has(navCardFile, 'nav-card-data-nav-id', regex(/patchAttr\(button,\s*["']data-nav-id["']/));
  has(navCardFile, 'nav-card-data-esc', regex(/patchAttr\(button,\s*["']data-esc["']/));
  has(navCardFile, 'nav-card-disabled', regex(/button\.disabled\s*=\s*disabled/));
  has(navCardFile, 'nav-card-aria-disabled', regex(/["']aria-disabled["']/));

  const confirmComponentFile = 'game/src/ui-components/mobile/window/confirm-dialog/index.ts';
  has(confirmComponentFile, 'confirm-root-component', regex(/setAttribute\(["']data-rn-component["'],\s*["']confirm-dialog["']\)/));
  has(confirmComponentFile, 'confirm-variant-attr', regex(/setAttribute\(["']data-rn-variant["'],\s*variant\)/));
  has(confirmComponentFile, 'confirm-danger-attr', regex(/toggleAttribute\(["']data-danger["'],\s*isDanger\)/));
  has(confirmComponentFile, 'confirm-ok-action', regex(/dataset\.confirmAction\s*=\s*["']ok["']/));
  has(confirmComponentFile, 'confirm-cancel-action', regex(/dataset\.confirmAction\s*=\s*["']cancel["']/));
  has(confirmComponentFile, 'confirm-danger-kind', regex(/isDanger\s*=\s*state\.danger\s*===\s*true/));

  const confirmPanelFile = 'game/src/ui-mobile/panels/confirmDialog.ts';
  has(confirmPanelFile, 'confirm-panel-registration', regex(/registerPanel\(["']confirmDialog["']/));
  has(confirmPanelFile, 'confirm-panel-body', regex(/mountConfirmDialogBody\(/));

  const mobilePanelsFile = 'game/src/ui-mobile/panels.ts';
  has(mobilePanelsFile, 'native-back-event', regex(/NATIVE_BACK_EVENT\s*=\s*["']robrun:back["']/));
  has(mobilePanelsFile, 'back-opens-esc-menu', regex(/this\.open\(["']escMenu["']\)/));

  const originalUiFile = 'game/src/ui-overlay/originalUiApp.ts';
  has(originalUiFile, 'hybrid-exit-message', regex(/type\s*===\s*["']hybrid_exit_requested["']/));
  has(originalUiFile, 'hybrid-exit-opens-esc-menu', regex(/hybrid_exit_requested[\s\S]{0,400}panels\.open\(["']escMenu["']\)/));

  const mountPadFile = 'game/src/render/touch/mountPad.ts';
  has(mountPadFile, 'mobile-menu-command-opens-esc-menu',
    regex(/if\s*\(\s*name\s*===\s*["']menu["']\s*\)[\s\S]{0,160}panels\.open\(["']escMenu["']\)/));
  const touchControlFile = 'game/src/ui-components/mobile/hud/touch-control/index.ts';
  has(touchControlFile, 'touch-control-data-tctl', regex(/["']data-tctl["']\s*:\s*id/));
  has(touchControlFile, 'touch-control-component', regex(/["']data-rn-component["']\s*:\s*["']touch-control["']/));

  const remoteSessionFile = 'game/src/backend/remote/session.ts';
  has(remoteSessionFile, 'leave-to-main-menu', regex(/async leaveToMainMenu\(/));
  has(remoteSessionFile, 'leave-sends-scene-quit', regex(/realmCommand\(["']scene\.quit["']\)/));

  const unityActivityFile = 'forgeaxN/app-packager/targets/android-chromium/template/app/src/hybrid/kotlin/com/forgeax/packager/chromium/HybridUnityActivity.kt';
  has(unityActivityFile, 'android-onBackPressed', regex(/override fun onBackPressed\(\)/));
  has(unityActivityFile, 'android-back-RequestExit', regex(/"RequestExit"\s*,\s*"back"/));

  const hybridHostFile = 'unity/Assets/Scripts/Hybrid/RnHybridHost.cs';
  has(hybridHostFile, 'unity-RequestExit', regex(/public void RequestExit\(string reason\)/));
  has(hybridHostFile, 'unity-hybrid-exit-json', regex(/"type\\":\\"hybrid_exit_requested\\"/));

  const keys = [exitKey, confirmKey, titleKey, cancelKey].filter(Boolean);
  const labels = await labelSetForKeys(keys, productRoot, readFileImpl, readdirImpl);
  return {
    ok: missing.length === 0,
    reason: missing.length ? 'ui-contract-drift' : null,
    productRoot,
    missing,
    labels: {
      exitMenu: [...(labels.get(exitKey) ?? new Set())],
      confirm: [...(labels.get(confirmKey) ?? new Set())],
      cancel: [...(labels.get(cancelKey) ?? new Set())],
    },
    labelKeys: { exitMenu: exitKey, confirm: confirmKey, cancel: cancelKey },
    exitEntry: { labelKey: exitKey, alwaysEnabled: exitAlwaysEnabled },
    confirmDialog: { dangerBySource: Boolean(leaveDanger && leaveVariant) },
    runtimeAllowances: {
      exitEnabledBySource: exitAlwaysEnabled,
      confirmDangerBySource: Boolean(leaveDanger && leaveVariant),
    },
    selectors: {
      escRoot: '[data-rn-component="esc-menu-view"]',
      escExit: '[data-rn-component="esc-menu-view"] [data-esc="exit"]',
      mobileMenuControl: '[data-tctl="settings"]',
      confirmRoot: '[data-rn-component="confirm-dialog"]',
      confirmOk: '[data-rn-component="confirm-dialog"] [data-confirm-action="ok"]',
      confirmDanger: '[data-rn-component="confirm-dialog"][data-danger], [data-rn-component="confirm-dialog"][data-rn-variant="destructive"]',
    },
    files: Object.fromEntries(SCENE_LEAVE_UI_SOURCE_FILES.map(rel => [rel, fileHashes[rel] ?? null])),
  };
}

function validBox(control) {
  const b = control?.box, t = control?.tap;
  return Boolean(b && t) &&
    ['x', 'y', 'w', 'h'].every(k => Number.isFinite(b[k])) &&
    b.x >= 0 && b.y >= 0 && b.w > 2 && b.h > 2 &&
    Number.isFinite(t.x) && Number.isFinite(t.y) && t.x >= 0 && t.y >= 0;
}

function insideViewport(control, viewport) {
  const b = control.box, t = control.tap;
  return b.x >= 0 && b.y >= 0 && b.x + b.w <= viewport.width + 1 && b.y + b.h <= viewport.height + 1 &&
    t.x >= 0 && t.y >= 0 && t.x <= viewport.width && t.y <= viewport.height;
}

function controlMatchesText(control, labels) {
  const words = [control?.text, control?.ariaLabel].map(normalize).filter(Boolean);
  return words.some(word => labels.some(label => normalize(label) === word));
}

/**
 * Resolve exactly one actionable control for `exitMenu` or `confirm` from a
 * normalized surface. Semantic IDs win; exact localized label matching is the
 * fallback for read-only endpoints that do not expose DOM attributes. Any
 * ambiguity, disabled state, invalid/moved box or wrong panel fails closed.
 */
export function resolveUiAction(surface, {
  kind,
  labels = [],
  cancelLabels = [],
  viewport = null,
  allowUnverifiedEnabled = false,
  liveEnabledVerified = false,
} = {}) {
  const fail = reason => ({ ok: false, reason, control: null, matchBy: null, enabledVerified: false, dangerVerified: false, dialogSemanticsVerified: false });
  if (kind !== 'exitMenu' && kind !== 'confirm') return fail('ui-action-kind-invalid');
  if (!surface || surface.ok === false || !Array.isArray(surface.controls)) return fail('ui-surface-unavailable');
  if (!Array.isArray(labels) || labels.length === 0) return fail('ui-labels-unavailable');
  if (!viewport || !Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) ||
      viewport.width <= 0 || viewport.height <= 0) return fail('ui-viewport-invalid');
  if (surface.panelsOpen !== true) return fail('ui-panel-not-open');
  if (kind === 'exitMenu' && surface.topPanel !== 'escMenu') return fail('ui-esc-menu-not-open');
  if (kind === 'confirm' && surface.topPanel !== 'confirmDialog') return fail('ui-confirm-not-open');
  const controls = surface.controls.filter(c => c && typeof c === 'object');
  const semantic = controls.filter(c => kind === 'exitMenu'
    ? (c.dataEsc === 'exit' || c.navId === 'exit' || c.id === 'exit')
    : (c.dataConfirm === 'ok' || c.id === 'confirm' || c.action === 'confirm'));
  const text = controls.filter(c => controlMatchesText(c, labels));
  const chosen = semantic.length ? semantic : text;
  const matchBy = semantic.length ? 'semantic' : 'text';
  if (chosen.length === 0) return fail('ui-control-missing');
  if (chosen.length > 1) return fail('ui-control-ambiguous');
  const control = chosen[0];
  if (!validBox(control)) return fail('ui-control-box-invalid');
  if (!insideViewport(control, viewport)) return fail('ui-control-offscreen');
  const disabled = control.disabled === true || control.enabled === false || control.clickable === false;
  if (disabled) return fail('ui-control-disabled');
  let enabledVerified = control.enabled === true || control.disabled === false || control.clickable === true ||
    (control.enabled === undefined && control.disabled === undefined && control.clickable === undefined && matchBy === 'semantic');
  if (!enabledVerified && liveEnabledVerified === true) enabledVerified = true;
  if (!enabledVerified && !allowUnverifiedEnabled) return fail('ui-control-enabled-unverified');
  let dangerVerified = false;
  let dialogSemanticsVerified = false;
  if (kind === 'confirm') {
    if (surface.danger === false || control.danger === false) return fail('ui-confirm-not-destructive');
    dangerVerified = surface.danger === true || control.danger === true;
    const cancelObserved = surface.cancelPresent === true || (Array.isArray(cancelLabels) && cancelLabels.length > 0 &&
      controls.some(c => c !== control && controlMatchesText(c, cancelLabels)));
    dialogSemanticsVerified = dangerVerified || cancelObserved;
    if (!dialogSemanticsVerified) return fail('ui-confirm-semantics-unverified');
  }
  return { ok: true, reason: null, control, matchBy, enabledVerified, dangerVerified, dialogSemanticsVerified };
}

/** True when two resolved controls describe the same physical hit target. */
export function sameUiControl(a, b, tolerancePx = 6) {
  if (!a || !b || !validBox(a) || !validBox(b)) return false;
  const t = Number.isFinite(tolerancePx) && tolerancePx >= 0 ? tolerancePx : 6;
  return Math.hypot(a.tap.x - b.tap.x, a.tap.y - b.tap.y) <= t &&
    Math.abs(a.box.w - b.box.w) <= t && Math.abs(a.box.h - b.box.h) <= t;
}
