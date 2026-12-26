/**
 * Injectable gang/territory IO helpers for Android RN-065..RN-069.
 *
 * Oracle: QA `/__qa/status` identity + product-state wallet + scene-dom
 * `gangLand` projection (`data-rn-component` gang-hub-view / clan-edit /
 * pyramid-view / tax-desk / chat). Overlay open_panel opens gang/chat/pyramid
 * (product `originalUiApp.ts` OPEN_PANEL). Amount writes go through
 * `gangs.*` / `party.chat` overlay only after the matching panel is open.
 */

import {GANG_RULES, parseMemberFraction, parseMoney} from './gang-rules.mjs';
import {sanitizeGangActionArgs} from './gang-actions.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Narrow runtime to stubbable IO. */
export function gangIo(runtime) {
  return {
    readProductState: () => runtime.readProductState(),
    readStatus: () => runtime.readStatus(),
    readUi: () => runtime.readUi(),
    readEntities: query => runtime.readEntities(query),
    readStand: id => runtime.readStand(id),
    readSceneDom: () => runtime.readSceneDom(),
    overlayAct: (action, args) => runtime.overlayAct(action, args),
    overlayOpenPanel: panel => runtime.overlayOpenPanel(panel),
    overlayClosePanel: panel => runtime.dismissBlockingPanels(),
    economyGm: (command, options) => runtime.economyGm(command, options),
    setIdentity: to => runtime.setIdentity(to),
    waitIdentity: (to, options) => runtime.waitIdentity(to, options),
    teleport: point => runtime.teleport(point),
    tapPhysical: (x, y) => runtime.tapPhysical(x, y),
    physicalPointFromRect: (rect, viewport) => runtime.physicalPointFromRect(rect, viewport),
    tapSceneInteract: (optionId, options) => runtime.tapSceneInteract(optionId, options),
    dismissBlockingPanels: () => runtime.dismissBlockingPanels(),
    takeScreenshot: (name, label, binding) => runtime.takeScreenshot(name, label, binding),
    setGate: (key, value) => runtime.setGate(key, value),
    recordEvent: event => runtime.recordEvent(event),
    registerCleanupHook: fn => runtime.registerCleanupHook(fn),
    devicePid: runtime.devicePid,
  };
}

function stat(land, id) {
  const row = land?.hub?.stats?.find(s => s.id === id);
  return row ?? land?.hub?.stats?.find(s => s.id == null && s.key === id) ?? null;
}

/** Bounded snapshot used by every gang spec. */
export async function readGangSnapshot(io) {
  let product = null, status = null, ui = null, dom = null;
  try { product = await io.readProductState(); } catch { product = {ok: false, reason: 'product-state-threw'}; }
  try { status = await io.readStatus(); } catch { status = null; }
  try { ui = await io.readUi(); } catch { ui = null; }
  try { dom = await io.readSceneDom(); } catch { dom = {ok: false, reason: 'scene-dom-threw'}; }
  const land = dom?.ok === true ? (dom.gangLand ?? null) : null;
  const membersTile = parseMemberFraction(land?.hub?.membersText || '')
    || (land?.hub?.stats || []).map(s => parseMemberFraction(s.value)).find(Boolean)
    || parseMemberFraction(stat(land, 'members')?.value || '');
  const deposit = Number.isFinite(product?.state?.deposit) ? product.state.deposit : null;
  const cash = Number.isFinite(product?.state?.cash) ? product.state.cash
    : parseMoney(dom?.currencyBalances?.find(b => b.kind === 'cash')?.value);
  return {
    ok: status?.ok === true && dom?.ok === true,
    oracle: status?.ok === true ? 'verified' : 'oracle-invalid',
    product, status, ui, dom, land,
    identity: status?.player?.identity ?? null,
    scene: status?.scene?.locId ?? null,
    deposit, cash,
    bankOpen: product?.state?.bankOpen === true,
    inGang: land?.hub?.mode === 'home' || land?.hub?.mode === 'members'
      || land?.hub?.mode === 'conflicts' || land?.hub?.mode === 'businesses',
    gateOpen: land?.hub?.mode === 'gate',
    members: membersTile?.members ?? null,
    capacity: membersTile?.capacity ?? null,
    leader: land?.hub?.footer?.some(b => b.id === 'edit' || /edit/i.test(String(b.id || ''))) === true,
    frozen: parseMoney(stat(land, 'frozen')?.value),
    pending: parseMoney(stat(land, 'payout')?.value),
    gangBankName: stat(land, 'gang-bank')?.value ?? null,
    currentTierId: land?.pyramid?.currentTierId ?? null,
    tierIds: land?.pyramid?.tierIds ?? [],
    nextStepPresent: land?.pyramid?.nextStepPresent === true,
    chatChannel: land?.chat?.activeTab ?? null,
    chatCount: Number.isSafeInteger(land?.chat?.messageCount) ? land.chat.messageCount : null,
  };
}

/** Poll until predicate(snapshot) is ok or timeout. */
export async function waitGangState(io, predicate, {timeoutMs = 12000, pollMs = 250, wait = sleep, now = Date.now} = {}) {
  const deadline = now() + timeoutMs;
  let attempts = 0, snapshot = null;
  do {
    attempts += 1;
    snapshot = await readGangSnapshot(io);
    const verdict = predicate(snapshot);
    if (verdict === true || verdict?.ok === true) return {ok: true, attempts, snapshot, verdict};
    if (verdict?.failFast) return {ok: false, reason: verdict.reason ?? 'fail-fast', attempts, snapshot};
    await wait(pollMs);
  } while (now() < deadline);
  return {ok: false, reason: 'gang-state-timeout', attempts, snapshot};
}

/** Open a product panel through the overlay OPEN_PANEL path, then poll DOM. */
export async function openGangPanel(io, panel, {timeoutMs = 8000, wait = sleep, now = Date.now} = {}) {
  if (!['gang', 'chat', 'pyramid', 'escMenu'].includes(panel))
    return {ok: false, reason: 'panel-not-allowed'};
  await io.dismissBlockingPanels?.();
  const sent = await io.overlayOpenPanel(panel);
  if (sent?.sent !== true) return {ok: false, reason: sent?.reason ?? 'open-panel-not-sent', panel};
  const ready = await waitGangState(io, snap => {
    if (panel === 'gang') return Boolean(snap.land?.hub?.present);
    if (panel === 'pyramid') return Boolean(snap.land?.pyramid?.present);
    if (panel === 'chat') return Boolean(snap.land?.chat?.present);
    return true;
  }, {timeoutMs, wait, now});
  return {ok: ready.ok, reason: ready.reason ?? null, panel, snapshot: ready.snapshot};
}

/** GM setup: bank open + deposit enough for foundCost + extra working cash. */
export async function prepareGangWallet(io, {foundCost = GANG_RULES.foundCost, extra = 20000} = {}) {
  const applied = [];
  const snap0 = await readGangSnapshot(io);
  // Cursor/PC alignment: the economy amount oracle is QA wallet only. Without
  // the product `getStatus().player.wallet` patch, `deposit` is null forever;
  // fail fast with an explicit oracle reason instead of a 12s state timeout.
  if (snap0.product?.ok !== true)
    return {ok: false, reason: 'oracle-invalid: wallet-projection-unavailable',
      applied, snapshot: snap0};
  const need = foundCost + extra;
  const have = Number.isFinite(snap0.deposit) ? snap0.deposit : 0;
  if (snap0.bankOpen !== true || have < need) {
    const r = await io.economyGm('GM_COMMAND_KIND_DEPOSIT');
    applied.push({command: 'GM_COMMAND_KIND_DEPOSIT', ok: r?.ok === true});
    if (r?.ok !== true) return {ok: false, reason: 'gm-deposit-rejected', applied};
  }
  const settled = await waitGangState(io, s => Number(s.deposit) >= foundCost);
  return {ok: settled.ok, reason: settled.ok ? null : settled.reason, applied, snapshot: settled.snapshot};
}

/** Unique 4–16 name + 4-char tag for foundGang; irreversible, so only when not in a gang. */
export function uniqueClanIdentity(now = Date.now) {
  const n = Number(now()).toString(36).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const tag = (`RN${n}`).slice(-4).padStart(4, '0');
  const name = `QaClan${n.slice(-6)}`.slice(0, 16);
  return {name, tag};
}

/** Send a sanitized overlay gang action. */
export async function gangOverlay(io, action, args) {
  const clean = sanitizeGangActionArgs(action, args);
  if (!clean.ok) return {ok: false, reason: clean.reason, sent: false};
  const res = await io.overlayAct(action, clean.args);
  return {ok: res?.sent === true, reason: res?.reason ?? null, sent: res?.sent === true, args: clean.args};
}

/** Tap a projected gang footer/tab rect, converting CSS → display pixels. */
export async function tapGangRect(io, rect, viewport) {
  const point = typeof io.physicalPointFromRect === 'function'
    ? io.physicalPointFromRect(rect, viewport)
    : (rect && Number.isFinite(rect.x) ? {ok: true, x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2)} : {ok: false, reason: 'rect-missing'});
  if (!point?.ok) return {ok: false, reason: point?.reason ?? 'rect-missing'};
  await io.tapPhysical(point.x, point.y);
  return {ok: true, x: point.x, y: point.y};
}

/** Select the clan chat tab by id, not by translated label. */
export async function selectClanChatTab(io) {
  const snap = await readGangSnapshot(io);
  const tab = snap.land?.chat?.tabs?.find(t => t.id === 'clan' || t.id === 'gang');
  if (!tab) return {ok: false, reason: 'clan-tab-missing', snapshot: snap};
  if (tab.selected !== true) {
    const tapped = await tapGangRect(io, tab.rect, snap.dom?.viewport);
    if (!tapped.ok) return tapped;
  }
  const ready = await waitGangState(io, s => s.chatChannel === 'clan' || s.chatChannel === 'gang');
  return {ok: ready.ok, reason: ready.reason ?? null, channel: ready.snapshot?.chatChannel ?? tab.id, snapshot: ready.snapshot};
}
