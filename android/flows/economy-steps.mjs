/**
 * Reusable, injected-I/O step helpers for Android economy cases.
 *
 * Everything here is a thin composition of:
 *  - the authoritative oracle (`economy-case.mjs#readEconomySnapshot`),
 *  - existing movement/normalization flows (`open-area-tp`, `resource-tp`),
 *  - the controlled product-command bridge (`economy-actions.mjs`),
 *  - the shared runtime evidence/gate/cleanup API.
 *
 * No DOM selector, translated text, fixed sleep or hard-coded coordinate is
 * used. Helpers throw `oracle-invalid:*` / `data-precondition:*` / `biz-fail:*`
 * so `runStep`/`finalize` produce attributable evidence instead of green skips.
 */
import {readEconomySnapshot} from './economy-case.mjs';
import {validateEconomyArgs} from './economy-actions.mjs';
import {runOpenAreaTp} from './open-area-tp.mjs';
import {runResourceTp} from './resource-tp.mjs';

/** Require the product wallet oracle before any business verdict. */
export async function requireOracle(io) {
  const snapshot = await readEconomySnapshot(io);
  if (!snapshot.ok) throw new Error(`oracle-invalid: ${snapshot.oracle}`);
  return snapshot;
}

/** Normalize to a safe on-foot point using the existing open-area TP flow. */
export async function normalizeOnFoot({io, runtime, expectedScene = 'roam'}) {
  const tp = await runOpenAreaTp({
    readStatus: () => io.readStatus(), readEntities: () => io.readEntities(),
    teleport: point => io.teleport(point), readUi: () => io.readUi(), readDom: () => io.readSceneDom(),
    expectedScene, onPanelOpen: () => io.dismissBlockingPanels(), record: event => io.recordEvent(event),
  });
  if (!tp.ok) throw new Error(`${tp.status}: ${tp.reason}`);
  io.setGate('onFoot', 'verified');
  io.setStep('S1', {id: 'S1', name: 'economy-on-foot', status: 'executed', candidate: tp.candidate ?? null});
  await runtime.takeScreenshot('01-economy-ready.png', 'S1:经济用例场景就绪',
    {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
  return tp;
}

/** Reach one product interact point via QA stand + GM teleport + real facing. */
export async function gotoInteract({io, targetId, expectedScene = 'roam'}) {
  const tp = await runResourceTp({
    targetId, readStatus: () => io.readStatus(), readStand: id => io.readStand(id),
    teleport: point => io.teleport(point), alignFacing: args => io.alignFacing(args),
    readUi: () => io.readUi(), expectedScene,
    onPanelOpen: () => io.dismissBlockingPanels(), record: event => io.recordEvent(event),
  });
  if (!tp.ok) throw new Error(`${tp.status}: ${tp.reason}`);
  return tp;
}

/** Read a semantic QA menu option without matching its translated label. */
export async function readMenu(io, {menuId = null, optionId = null} = {}) {
  const ui = await io.readUi();
  const menu = ui?.hudMenu ?? null;
  if (menuId && menu?.id !== menuId) throw new Error(`oracle-invalid: menu-${menuId}-unexposed`);
  const options = Array.isArray(menu?.options) ? menu.options : [];
  const option = optionId ? options.find(item => item.id === optionId) ?? null : null;
  return {ui, menu, options, option};
}

/** Send one whitelisted product command through the controlled overlay bridge. */
export async function submitAct(io, action, args = {}) {
  const valid = validateEconomyArgs(action, args);
  if (!valid.ok) throw new Error(`env-block: ${valid.reason}`);
  const res = await io.overlayAct(action, args);
  if (res?.sent !== true) throw new Error(`env-block: overlay-${res?.reason ?? 'not-sent'}`);
  await io.recordEvent({event: 'economy-product-act', action, args});
  return {action, args, sent: true};
}

/** Record a pure verdict as gate + evidence, failing closed on any non-verified status. */
export function assertVerdict(verdict, {io, result, gate, key, label}) {
  const row = {status: verdict?.status ?? 'oracle-invalid', reasons: verdict?.reasons ?? [], ...verdict};
  if (key) result[key] = row;
  if (verdict?.ok !== true) throw new Error(`${verdict?.status ?? 'oracle-invalid'}: ${label}-${(verdict?.reasons ?? []).join(',') || 'unknown'}`);
  if (gate) io.setGate(gate, 'verified');
  return row;
}

/** Take one business screenshot through the shared runtime evidence chain. */
export async function captureShot({io, runtime, name, label, stepId}) {
  await runtime.takeScreenshot(name, `${stepId}:${label}`,
    {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
  await io.recordEvent({event: 'economy-shot', name, label, stepId});
}

/** Restore the identity baseline and verify via QA status readback. */
export async function restoreIdentity({io, result, runtime}) {
  const restored = await io.restoreIdentityBaseline();
  const status = await io.readStatus();
  const expected = runtime.baseline?.identity ?? null;
  if (restored?.ok !== true || !expected || status?.player?.identity !== expected)
    throw new Error('data-precondition: identity-restore-unverified');
  result.restore = {ok: true, identity: expected};
  io.setGate('restore', 'verified');
  return result.restore;
}
