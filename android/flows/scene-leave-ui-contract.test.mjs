/**
 * Offline tests for the current-source UI-leave contract and control resolver.
 * Uses temporary source fixtures; no device, network, or product checkout write.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  verifySceneLeaveUiContract, resolveUiAction, sameUiControl,
} from './scene-leave-ui-contract.mjs';

const fixtureFiles = {
  'game/src/ui-mobile/panels/escMenu.ts': `
export const ESC_ENTRIES = [
  { id: "exit", get label() { return tr("退出"); }, icon: "icons:Icon_Exit", panel: null, online: true, offline: true },
];
export function leaveGameDialog(onConfirm) {
  return { title: tr("离开游戏？"), body: tr("你将离开当前场景并返回主菜单。"), confirm: tr("退出到主菜单"), cancel: tr("取消"), variant: "exit", hideClose: true, danger: true, onConfirm };
}
g.bus.emit("openPanel", { panel: "confirmDialog", args: leaveGameDialog(() => { void confirmSceneExit(g, () => {}); }) });
`,
  'game/src/ui-mobile/panels/confirmDialog.ts': 'registerPanel("confirmDialog", { mount() { mountConfirmDialogBody(); } });',
  'game/src/ui-mobile/panels.ts': 'export const NATIVE_BACK_EVENT = "robrun:back"; function back(){ this.open("escMenu"); }',
  'game/src/ui-components/mobile/window/esc-menu-view/index.ts': `
const root = h("div", { attrs: { "data-rn-component": "esc-menu-view" } });
const footer = h("footer", { class: "rn-emv-actions" });
const opts = { navId: action.id, escId: action.id };
`,
  'game/src/ui-components/mobile/business/menu-nav-card/index.ts': `
patchAttr(button, "data-nav-id", state.navId ?? null);
patchAttr(button, "data-esc", state.escId ?? null);
button.disabled = disabled;
button.setAttribute("aria-disabled", off ? "true" : null);
`,
  'game/src/ui-components/mobile/window/confirm-dialog/index.ts': `
const isDanger = state.danger === true;
section.setAttribute("data-rn-component", "confirm-dialog");
section.setAttribute("data-rn-variant", variant);
section.toggleAttribute("data-danger", isDanger);
cancelBtn.dataset.confirmAction = "cancel";
confirmBtn.dataset.confirmAction = "ok";
`,
  'game/src/ui-overlay/originalUiApp.ts': 'else if (type === "hybrid_exit_requested") { if (g.loc) panels.open("escMenu"); }',
  'game/src/render/touch/mountPad.ts': 'pad.onCommand = name => { if (name === "chat") { openPublicChat(g); return; } if (name === "menu") { if (g.loc) panels.open("escMenu"); return; } };',
  'game/src/ui-components/mobile/hud/touch-control/index.ts': 'const el = h("button", { attrs: { type: "button", "data-tctl": id, "data-rn-component": "touch-control" } }, face);',
  'game/src/backend/remote/session.ts': 'async leaveToMainMenu(){ const error = await this.transport.realmCommand("scene.quit"); return error; }',
  'forgeaxN/app-packager/targets/android-chromium/template/app/src/hybrid/kotlin/com/forgeax/packager/chromium/HybridUnityActivity.kt': 'override fun onBackPressed() { UnityPlayer.UnitySendMessage("RnHybridHost", "RequestExit", "back") }',
  'unity/Assets/Scripts/Hybrid/RnHybridHost.cs': 'public void RequestExit(string reason) { _exitRequested = true; } void Update(){ overlay.PushRawJson("{\\"type\\":\\"hybrid_exit_requested\\"}"); }',
  'game/src/i18n/common/en/ui.json': JSON.stringify({ '退出': 'Exit', '退出到主菜单': 'Quit to Main Menu', '离开游戏？': 'Leave Game?' }),
  'game/src/i18n/common/th/ui.json': JSON.stringify({ '退出': 'ออก', '退出到主菜单': 'กลับสู่เมนูหลัก' }),
};

async function makeFixture(overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'rn-ui-leave-contract-'));
  const files = { ...fixtureFiles, ...overrides };
  for (const [rel, content] of Object.entries(files)) {
    if (content === null) continue;
    const target = path.join(root, rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  return root;
}

test('contract reads current source anchors and localized labels', async () => {
  const root = await makeFixture();
  try {
    const contract = await verifySceneLeaveUiContract({ productRoot: root });
    assert.equal(contract.ok, true);
    assert.deepEqual(contract.missing, []);
    assert.ok(contract.labels.exitMenu.includes('退出'));
    assert.ok(contract.labels.exitMenu.includes('Exit'));
    assert.ok(contract.labels.exitMenu.includes('ออก'));
    assert.ok(contract.labels.confirm.includes('退出到主菜单'));
    assert.ok(contract.labels.confirm.includes('Quit to Main Menu'));
    assert.equal(contract.exitEntry.alwaysEnabled, true);
    assert.equal(contract.confirmDialog.dangerBySource, true);
    assert.equal(contract.runtimeAllowances.exitEnabledBySource, true);
    assert.equal(contract.selectors.escExit.includes('data-esc="exit"'), true);
    assert.equal(contract.selectors.confirmOk.includes('data-confirm-action="ok"'), true);
    assert.equal(typeof contract.files['game/src/ui-mobile/panels/escMenu.ts'], 'string');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('contract fails closed on UI/source drift without guessing selectors', async () => {
  const root = await makeFixture({
    'game/src/ui-components/mobile/business/menu-nav-card/index.ts': 'patchAttr(button, "data-nav-id", state.navId);',
    'game/src/ui-overlay/originalUiApp.ts': 'else if (type === "hybrid_exit_requested") { doNothing(); }',
  });
  try {
    const contract = await verifySceneLeaveUiContract({ productRoot: root });
    assert.equal(contract.ok, false);
    assert.equal(contract.reason, 'ui-contract-drift');
    assert.ok(contract.missing.some(m => m.anchor === 'nav-card-data-esc'));
    assert.ok(contract.missing.some(m => m.anchor === 'hybrid-exit-opens-esc-menu'));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('contract marks missing exit enablement/danger semantics as drift', async () => {
  const root = await makeFixture({
    'game/src/ui-mobile/panels/escMenu.ts': `
export const ESC_ENTRIES = [
  { id: "exit", get label() { return tr("退出"); }, panel: null, online: true, offline: true, greyWhenArrested: true },
];
export function leaveGameDialog(onConfirm) { return { title: tr("离开游戏？"), confirm: tr("退出到主菜单"), cancel: tr("取消"), variant: "exit", hideClose: true, onConfirm }; }
g.bus.emit("openPanel", { panel: "confirmDialog", args: leaveGameDialog(() => confirmSceneExit()); });
`,
  });
  try {
    const contract = await verifySceneLeaveUiContract({ productRoot: root });
    assert.equal(contract.ok, false);
    assert.equal(contract.exitEntry.alwaysEnabled, false);
    assert.equal(contract.missing.some(m => m.anchor === 'exit-entry-no-greyWhenArrested'), true);
    assert.equal(contract.missing.some(m => m.anchor === 'leave-dialog-danger'), true);
    assert.equal(contract.confirmDialog.dangerBySource, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

const box = (x = 100, y = 100, w = 120, h = 44) => ({ x, y, w, h });
const control = (text, extra = {}) => ({ text, box: box(), tap: { x: 160, y: 122 }, enabled: null, disabled: null, clickable: null, danger: null, ...extra });
const exitSurface = (controls, extra = {}) => ({ ok: true, panelsOpen: true, topPanel: 'escMenu', controls, ...extra });

test('selector prefers semantic ids, supports exact localized labels, and rejects ambiguity/disabled/viewport-missing', () => {
  const labels = { exitMenu: ['退出', 'Exit'], confirm: ['退出到主菜单', 'Quit to Main Menu'] };
  const semantic = resolveUiAction(exitSurface([
    control('Exit', { text: 'Exit', id: 'exit' }),
    control('退出'),
  ]), { kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true });
  assert.equal(semantic.ok, true);
  assert.equal(semantic.matchBy, 'semantic');

  const byText = resolveUiAction(exitSurface([control('Exit')]), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true,
  });
  assert.equal(byText.ok, true);
  assert.equal(byText.matchBy, 'text');

  assert.equal(resolveUiAction(exitSurface([control('退出'), control('Exit')]), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true,
  }).reason, 'ui-control-ambiguous');
  assert.equal(resolveUiAction(exitSurface([control('退出', { disabled: true })]), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true,
  }).reason, 'ui-control-disabled');
  assert.equal(resolveUiAction(exitSurface([control('退出')]), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 },
  }).reason, 'ui-control-enabled-unverified');
  assert.equal(resolveUiAction(exitSurface([control('退出')]), {
    kind: 'exitMenu', labels: labels.exitMenu, allowUnverifiedEnabled: true,
  }).reason, 'ui-viewport-invalid');
  assert.equal(resolveUiAction(exitSurface([control('退出')], { topPanel: 'settings' }), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true,
  }).reason, 'ui-esc-menu-not-open');
  assert.equal(resolveUiAction(exitSurface([control('退出', { box: box(980, 100, 120, 44), tap: { x: 1040, y: 122 } })]), {
    kind: 'exitMenu', labels: labels.exitMenu, viewport: { width: 1000, height: 500 }, allowUnverifiedEnabled: true,
  }).reason, 'ui-control-offscreen');
});

test('confirm selector requires live confirm+cancel/destructive evidence and stable geometry helper works', () => {
  const confirmLabels = ['退出到主菜单', 'Quit to Main Menu'];
  const cancelLabels = ['取消', 'Cancel'];
  const cancelControl = control('Cancel', { box: box(380, 300, 120, 44), tap: { x: 440, y: 322 } });
  const surface = {
    ok: true, panelsOpen: true, topPanel: 'confirmDialog', danger: null,
    controls: [control('Quit to Main Menu', { box: box(200, 300, 160, 44), tap: { x: 280, y: 322 } }), cancelControl],
  };
  const viewport = { width: 1000, height: 500 };
  const ok = resolveUiAction(surface, {
    kind: 'confirm', labels: confirmLabels, cancelLabels, viewport, liveEnabledVerified: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.enabledVerified, true);
  assert.equal(ok.dangerVerified, false);
  assert.equal(ok.dialogSemanticsVerified, true);

  const danger = resolveUiAction({ ...surface, danger: true }, {
    kind: 'confirm', labels: confirmLabels, cancelLabels, viewport, liveEnabledVerified: true,
  });
  assert.equal(danger.ok, true);
  assert.equal(danger.dangerVerified, true);

  const noCancel = resolveUiAction({ ...surface, controls: [surface.controls[0]] }, {
    kind: 'confirm', labels: confirmLabels, cancelLabels, viewport, liveEnabledVerified: true,
  });
  assert.equal(noCancel.reason, 'ui-confirm-semantics-unverified');

  assert.equal(resolveUiAction({ ...surface, danger: false }, {
    kind: 'confirm', labels: confirmLabels, cancelLabels, viewport, liveEnabledVerified: true,
  }).reason, 'ui-confirm-not-destructive');

  const noLiveEnabled = resolveUiAction(surface, {
    kind: 'confirm', labels: confirmLabels, cancelLabels, viewport,
  });
  assert.equal(noLiveEnabled.reason, 'ui-control-enabled-unverified');

  assert.equal(sameUiControl(ok.control, { ...ok.control, tap: { x: 283, y: 325 } }, 6), true);
  assert.equal(sameUiControl(ok.control, { ...ok.control, tap: { x: 300, y: 322 } }, 6), false);
});
