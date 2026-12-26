/*
 * RN-029 Android: create an independent fence payout, collect one $15,000
 * cash-zone step, prove a partial hold releases without settlement, then hold
 * again while walking away. Current product source breaks `collect` on the
 * first movement input; the test separately verifies movement reaches >=3m.
 * The two-finger action uses scrcpy pointer 1 for the cash option and pointer
 * 0 for the calibrated joystick. All game actions remain real touch input.
 *
 * Movement & oracle standards (2026-12-24):
 * - Single initial TP to the nearest live `city_fence` (data-first prefilter);
 *   all subsequent fence <-> cash-zone hops use obstacle-avoiding `walkToTarget`
 *   (`/__qa/path` + pedestrian capsule VFH) with TP only as logged fallback.
 * - Baseline-aware delta-only amount assertions: pending payout does not need
 *   to start at 0; sale verifies positive increment (>= 3 steps total), S4
 *   verifies +$15,000 / -$15,000, S5/S6 verify 0 delta.
 * - `fence` is a bare overlay panel (`panels.ts:520-524`), closed via bridge
 *   `close_panel` (`SCENE_OVERLAY_SAFE_DISMISS_PANELS`). Wallet currency-bar
 *   only mounts inside business panels, so `{wallet, pending}` are read
 *   together whenever the same fence panel is opened.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {selectLiveInteractables} from '../flows/live-interact-stage.mjs';
import {readProductItems, resolveUniqueVisibleItem, selectProductValuable} from '../flows/product-items.mjs';
import {
  clearBagAndCash, commitFenceSale, evaluateCashInterrupt, evaluateCashStepClaim,
  findClaimableCashZone, matchesFenceSlotLabel, openFence, parseMoney, readCurrencyAmount,
  stripSlotPriceSuffix, waitTradeView, CASH_REACH_M, CASH_STEP,
} from '../flows/city-fence-cash.mjs';
import {holdInteractUntil, moveAwayDuringCashHold, sampleHeldInteract} from '../flows/city-cash-actions.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {rankInteractCandidates} from '../flows/target-prefilter.mjs';
import {walkToTarget} from '../flows/city-walk.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-029.assert.json'), 'utf8'));
const CASE_ID = 'RN-029';
const SHOTS = [
  '01-city-ready.png', '02-cash-seed-item.png', '03-pending-cash-ready.png',
  '04-first-step-claimed.png', '05-partial-hold-released.png', '06-movement-interrupted.png',
];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', identity: 'verified', saleItemReady: 'verified', fence: 'verified',
  sold: 'verified', pending: 'verified', cashZone: 'verified', firstStep: 'verified',
  partialReleased: 'verified', movementInterrupted: 'verified', movementDistance: 'verified',
  balanceStable: 'verified', cleanup: 'verified', screenshots: 'verified',
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Map gate states into the 5-step Chinese frontendDisplay contract. */
function describeDisplay(result) {
  const g = result.gates || {};
  const bad = String(result.reason || '').slice(0, 100);
  const status = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status, message: `${fail}${bad ? `（${bad}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.identity === 'verified', '已进入迈阿密并确认红名身份', '城内红名前置未验证'),
    step(g.sold === 'verified' && g.pending === 'verified', '已通过销赃成交生成本轮待领货款', '待领货款未验证'),
    step(g.firstStep === 'verified', '按住现金区完成一步并到账 15,000', '首笔 15,000 取现未验证'),
    step(g.partialReleased === 'verified', '半程松开后读条停止且余额不变', '松开中断未验证'),
    step(g.movementInterrupted === 'verified' && g.movementDistance === 'verified' && g.balanceStable === 'verified',
      '移动输入打断取款并移出约 3 米，已领与待领金额保持不变', '移动中断或金额保持未验证'),
  ];
}

/** Wait until QA reports the player's current action is idle. */
async function waitActionIdle(runtime, label) {
  return runtime.waitFor(async () => {
    const ui = await runtime.readUi();
    return {ok: isActionIdle(ui) === true, ui};
  }, {timeoutMs: 2500, pollMs: 80, label});
}

/**
 * Close the bare overlay fence panel via the audited bridge `close_panel`
 * channel (`SCENE_OVERLAY_SAFE_DISMISS_PANELS`).
 */
async function closeFencePanel(runtime) {
  const before = await runtime.readUi().catch(() => null);
  if (before?.topPanel !== 'fence' && before?.panelsOpen !== true) return {ok: true, already: true};
  const dismissed = await runtime.dismissBlockingPanels().catch(() => null);
  const after = await runtime.readUi().catch(() => null);
  const dom = await runtime.readSceneDom().catch(() => null);
  const stillOpen = after?.topPanel === 'fence' || dom?.panelIds?.includes('fence') === true;
  return stillOpen
    ? {ok: false, reason: 'data-precondition: fence-panel-close-unverified', dismissed}
    : {ok: true, dismissed: dismissed?.dismissed ?? null};
}

/**
 * Mask up to criminal via real fire-button hold (up to 3 attempts), matching
 * RN-027/RN-028 QA+HUD parity. Returns `mask-unavailable` inside safe zones.
 */
async function tryMaskUp(runtime) {
  const cur = await runtime.readStatus().catch(() => null);
  if (cur?.player?.identity === 'criminal') {
    const hud = evaluateHudIdentity(await runtime.readSceneDom().catch(() => null), 'criminal');
    if (hud.ok) return {ok: true, already: true};
  }
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const dom = await runtime.readSceneDom().catch(() => null);
    const fire = findControl(dom, 'fire');
    if (!fire?.rect) return {ok: false, reason: 'fire-control-unexposed'};
    if (fire.mode !== 'mask') return {ok: false, reason: 'mask-unavailable', mode: fire.mode ?? null};
    await runtime.holdControl('fire', 650);
    const switched = await runtime.waitFor(async () => {
      const s = await runtime.readStatus().catch(() => null);
      const u = await runtime.readUi().catch(() => null);
      const d = await runtime.readSceneDom().catch(() => null);
      const ok = s?.ok === true && s.player?.identity === 'criminal'
        && isActionIdle(u) === true && evaluateHudIdentity(d, 'criminal').ok;
      return {ok, status: s};
    }, {timeoutMs: 8000, pollMs: 250, label: `mask-up-attempt-${attempt}`});
    if (switched.ok) return {ok: true, attempt};
    await sleep(350);
  }
  return {ok: false, reason: 'mask-up-hold-unverified'};
}

/**
 * Initial one-shot positioning at a fence stand WITHOUT requiring a HUD menu
 * (civilian players see no fence menu before masking).
 */
async function positionAtFenceInitial(runtime, target, teleportOnce) {
  let stand = null;
  try { stand = await runtime.readStand(target.id); } catch { stand = null; }
  if (stand?.ok !== true || stand.found !== true || stand.target?.id !== target.id || !stand.stand)
    return {ok: false, reason: 'stand-target-not-found'};
  const point = {x: stand.stand.x, y: stand.stand.y, z: stand.stand.z};
  if (![point.x, point.y, point.z].every(Number.isFinite)) return {ok: false, reason: 'stand-point-unexposed'};
  const near = stand.target.nearestPoint;
  const face = near && Number.isFinite(near.x) && Number.isFinite(near.z)
    ? {x: near.x, z: near.z} : {x: target.x, z: target.z};
  const tp = await teleportOnce(point);
  if (tp?.ok !== true) return {ok: false, reason: 'stand-teleport-not-acknowledged'};
  const landed = await runtime.waitFor(async () => {
    const s = await runtime.readStatus().catch(() => null);
    const p = s?.player;
    const ok = s?.ok === true && s.scene?.locId === 'roam' && p?.grounded === true
      && p?.swimming === false && p?.inVehicle === false && Number.isFinite(p?.speed) && p.speed <= 0.22
      && Math.hypot(p.x - point.x, p.y - point.y, p.z - point.z) <= 0.7;
    return {ok, status: s};
  }, {timeoutMs: 6000, pollMs: 150, label: 'fence-initial-landing'});
  if (!landed.ok) return {ok: false, reason: 'stand-landing-unverified'};
  const facing = await runtime.alignFacing({
    targetId: target.id, target: {id: target.id, x: face.x, z: face.z},
    facePoint: {x: face.x, z: face.z}, expectedScene: 'roam',
  }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
  if (facing?.ok !== true) return {ok: false, reason: facing?.reason ?? 'target-facing-unverified'};
  return {ok: true, stand: point};
}

/**
 * Open the locked fence trade panel by reusing current position or walking
 * (`walkToTarget` with QA path + capsule VFH); falls back to teleport-based
 * `openFence` only if walking or menu verification fails.
 */
async function openFenceWalkFirst(runtime, fence) {
  const targetId = fence.id;
  const tryOpenInPlace = async () => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const uiNow = await runtime.readUi().catch(() => null);
      const hasMenuNow = uiNow?.hudMenu?.id === `inter:${targetId}`
        && uiNow.hudMenu.options?.some(o => o?.id === 'trade' && !o.blocked);
      if (!hasMenuNow) {
        await runtime.alignFacing({
          targetId, target: {id: targetId, x: fence.x, z: fence.z},
          facePoint: {x: fence.x, z: fence.z}, expectedScene: 'roam',
        }).catch(() => null);
        const menuWait = await runtime.waitFor(async () => {
          const ui = await runtime.readUi().catch(() => null);
          const menu = ui?.hudMenu;
          const ok = menu?.id === `inter:${targetId}`
            && menu.options?.some(o => o?.id === 'trade' && !o.blocked);
          return {ok, ui};
        }, {timeoutMs: 3500, pollMs: 140, label: `fence-trade-menu-${attempt}`});
        if (!menuWait.ok) continue;
      }
      await runtime.tapSceneInteract('trade', {menuId: `inter:${targetId}`, targetId});
      const view = await waitTradeView(runtime, 'fence', () => true, 6000);
      if (view.ok) return view;
      await sleep(250);
    }
    return null;
  };

  // 1. Position reuse: if already near the fence stand, open directly (0 move, 0 TP).
  const standRes = await runtime.readStand(targetId).catch(() => null);
  const standPt = standRes?.stand && [standRes.stand.x, standRes.stand.z].every(Number.isFinite)
    ? {x: standRes.stand.x, y: Number.isFinite(standRes.stand.y) ? standRes.stand.y : null, z: standRes.stand.z}
    : null;
  const st = await runtime.readStatus().catch(() => null);
  const p = st?.player;
  const nearStand = standPt && p && Number.isFinite(p.x) && Number.isFinite(p.z)
    && Math.hypot(p.x - standPt.x, p.z - standPt.z) <= 0.85;
  if (nearStand) {
    const view = await tryOpenInPlace();
    if (view) return {ok: true, target: fence, method: 'reuse', walk: null, ...view};
  }

  // 2. Obstacle-avoiding walk to the fence stand.
  let walked = null;
  if (standPt) {
    walked = await walkToTarget(runtime, standPt, {ignoreObstacleIds: [targetId], arriveTolerance: 0.75})
      .catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
    if (walked.ok) {
      const view = await tryOpenInPlace();
      if (view) return {ok: true, target: fence, method: 'walk', walk: walked, ...view};
    }
  }

  // 3. Logged TP fallback.
  const fb = await openFence(runtime, {targetId, max: 32});
  if (!fb.ok) return {ok: false, reason: fb.reason, walk: walked};
  return {...fb, method: 'tp-fallback', walk: walked};
}

/**
 * Open the same fence panel, read both wallet cash (panel top currency-bar)
 * and pending payout together, then close the panel.
 * Retries once after dismissing stray overlays/menus before failing, and
 * records the read source (`panel` | `qa-wallet-fallback`).
 */
async function readFenceWalletAndPending(runtime, fence, fallbackPending = null) {
  let lastReason = 'unknown';
  // Two consecutive identical panel reads are required: under portal screen
  // recording a single post-open DOM snapshot can race the HUD/panel render
  // and surface stale currency values (wallet-delta misreads in
  // android-20261224-162352-029 class failures). Balances cannot change
  // while only reading at the fence, so equality is a safe oracle.
  let previousRead = null;
  for (let round = 1; round <= 4; round += 1) {
    const opened = await openFenceWalkFirst(runtime, fence);
    if (opened.ok) {
      const pending = opened.view?.payoutVisible ? parseMoney(opened.view.payoutAmount) : 0;
      const wallet = readCurrencyAmount(opened.dom, 'cash');
      const closed = await closeFencePanel(runtime);
      if (!closed.ok) { lastReason = closed.reason; previousRead = null; continue; }
      if (!Number.isSafeInteger(pending)) { lastReason = 'fence-payout-unparsed'; previousRead = null; continue; }
      if (!wallet.ok) { lastReason = wallet.reason; previousRead = null; continue; }
      const currentRead = {wallet: wallet.amount, pending};
      if (previousRead && previousRead.wallet === currentRead.wallet && previousRead.pending === currentRead.pending)
        return {ok: true, wallet: currentRead.wallet, pending: currentRead.pending,
          method: opened.method, walk: opened.walk ?? null, source: 'panel', stableReads: 2};
      previousRead = currentRead;
      continue;
    }
    lastReason = `fence-reopen-${opened.reason}`;
    previousRead = null;
    await runtime.dismissBlockingPanels().catch(() => null);
    await sleep(400);
  }
  // Interface fallback: if QA `/__qa/status` publishes authoritative wallet cash,
  // avoid blocking the entire run on a transient panel-reopen hiccup.
  const st = await runtime.readStatus().catch(() => null);
  const qaCash = st?.player?.wallet?.cash ?? st?.player?.cash;
  if (Number.isSafeInteger(qaCash) && Number.isSafeInteger(fallbackPending)) {
    return {ok: true, wallet: qaCash, pending: fallbackPending, method: 'qa-fallback', walk: null, source: 'qa-status'};
  }
  return {ok: false, reason: lastReason};
}

/**
 * Reach a claimable cash zone by obstacle-avoiding walk (`walkToTarget`),
 * falling back to teleport-based `findClaimableCashZone` only when walking
 * or menu verification fails.
 */
async function prepareCashZoneWalkFirst(runtime, fence, targetId) {
  const tried = [];
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=city_cash')
    .catch(() => null);
  if (entities?.ok === true) {
    const candidates = selectLiveInteractables(entities, {kinds: ['city_cash'], max: 10})
      .filter(target => !targetId || target.id === targetId)
      .sort((a, b) => (fence && Number.isFinite(fence.x)
        ? Math.hypot(a.x - fence.x, a.z - fence.z) - Math.hypot(b.x - fence.x, b.z - fence.z) : 0));
    for (const target of candidates.slice(0, 3)) {
      const standRes = await runtime.readStand(target.id).catch(() => null);
      const point = standRes?.stand && [standRes.stand.x, standRes.stand.z].every(Number.isFinite)
        ? {x: standRes.stand.x, y: Number.isFinite(standRes.stand.y) ? standRes.stand.y : null, z: standRes.stand.z}
        : null;
      if (!point) { tried.push({id: target.id, stage: 'walk', reason: 'cash-stand-unexposed'}); continue; }
      const stBefore = await runtime.readStatus().catch(() => null);
      const pBefore = stBefore?.player;
      const alreadyNear = pBefore && Number.isFinite(pBefore.x) && Number.isFinite(pBefore.z)
        && Math.hypot(pBefore.x - point.x, pBefore.z - point.z) <= 0.85;
      let walked = null;
      if (!alreadyNear) {
        walked = await walkToTarget(runtime, point, {ignoreObstacleIds: [target.id]})
          .catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
        if (!walked.ok) { tried.push({id: target.id, stage: 'walk', reason: walked.reason, walk: walked}); continue; }
      }
      const facing = await runtime.alignFacing({
        targetId: target.id, target: {id: target.id, x: target.x, z: target.z},
        facePoint: {x: target.x, z: target.z}, expectedScene: 'roam',
      }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
      if (facing?.ok !== true) { tried.push({id: target.id, stage: 'face', reason: facing?.reason ?? 'face-unverified'}); continue; }
      const menuWait = await runtime.waitFor(async () => {
        const ui = await runtime.readUi().catch(() => null);
        const menu = ui?.hudMenu;
        const option = menu?.id === `inter:${target.id}`
          ? menu.options?.find(item => item?.hold === true && !item.blocked) : null;
        return {ok: Boolean(option), ui, option};
      }, {timeoutMs: 4000, pollMs: 150, label: 'cash-zone-walk-menu'});
      if (!menuWait.ok) { tried.push({id: target.id, stage: 'menu', reason: 'cash-menu-unavailable-after-walk'}); continue; }
      const st = await runtime.readStatus().catch(() => null);
      const dist = st?.player && [st.player.x, st.player.z].every(Number.isFinite)
        ? Math.hypot(st.player.x - target.x, st.player.z - target.z) : null;
      if (!Number.isFinite(dist) || dist >= CASH_REACH_M) {
        tried.push({id: target.id, stage: 'reach', reason: 'cash-zone-player-not-within-reach', dist});
        continue;
      }
      return {
        ok: true, target, option: menuWait.status.option, prepared: {ui: menuWait.status.ui},
        playerDistance: dist, method: alreadyNear ? 'reuse' : 'walk', walk: walked, tried,
      };
    }
  }
  const fb = await findClaimableCashZone(runtime, {near: fence, targetId});
  if (!fb.ok) throw new Error(`oracle-invalid: ${fb.reason}`);
  const st = await runtime.readStatus();
  const dist = st?.player && [st.player.x, st.player.z].every(Number.isFinite)
    ? Math.hypot(st.player.x - fb.target.x, st.player.z - fb.target.z) : null;
  if (!Number.isFinite(dist) || dist >= CASH_REACH_M)
    throw new Error('data-precondition: cash-zone-player-not-within-reach');
  return {...fb, playerDistance: dist, method: 'tp-fallback', walk: null, tried};
}

test('RN-029 现金区按住取现、松手与移动中断', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '现金区按住取现与中断', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-cash-hold-step-release-and-movement-interrupt', info, contract: DOC,
    gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'firstStep'], ['A2', 'partialReleased'], ['A3', 'movementInterrupted'], ['A4', 'balanceStable']],
    shotNames: SHOTS,
    displayBuilder: (contract, result) => buildContractDisplay(contract, result, describeDisplay),
  });
  const result = runtime.result;
  const gm = {item: null, granted: false, sold: false};
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1: ensure deterministic civilian baseline, query live fences, one-shot
    // TP to nearest fence, mask up in place (safe-zone fallback to open area).
    await runtime.runStep('S1', 'city-redname-ready', async () => {
      await runtime.dismissBlockingPanels();
      const s0 = await runtime.readStatus().catch(() => null);
      if (s0?.player?.identity && s0.player.identity !== 'civilian') {
        await runtime.setIdentity('civilian');
        await runtime.waitIdentity('civilian');
      }
      await runtime.setIdentityBaseline();
      await runtime.heal().catch(() => null);

      const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=128&kind=city_fence');
      if (entities?.ok !== true) throw new Error('oracle-invalid: fence-entities-unavailable');
      const live = selectLiveInteractables(entities, {kinds: ['city_fence'], max: 32});
      if (!live.length) throw new Error('data-precondition: live-fence-unavailable');
      const ranked = rankInteractCandidates(live, {max: 6});

      const teleportOnce = async point => {
        const res = await runtime.teleport(point);
        if (res?.ok === true) await runtime.dismissBlockingPanels().catch(() => null);
        return res;
      };

      let lockedFence = null;
      const attempts = [];
      for (const target of ranked) {
        const pos = await positionAtFenceInitial(runtime, target, teleportOnce);
        if (!pos.ok) { attempts.push({targetId: target.id, stage: 'position', reason: pos.reason}); continue; }
        runtime.setGate('onFoot', 'verified');
        let masked = await tryMaskUp(runtime);
        if (!masked.ok && masked.reason === 'mask-unavailable') {
          const open = await runOpenAreaTp({
            readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
            teleport: point => teleportOnce(point), readUi: () => runtime.readUi(),
            readDom: () => runtime.readSceneDom(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          if (!open.ok) { attempts.push({targetId: target.id, stage: 'mask-fallback-tp', reason: `${open.status}: ${open.reason}`}); continue; }
          masked = await tryMaskUp(runtime);
          if (!masked.ok) { attempts.push({targetId: target.id, stage: 'mask-fallback', reason: masked.reason}); continue; }
          const repos = await positionAtFenceInitial(runtime, target, teleportOnce);
          if (!repos.ok) { attempts.push({targetId: target.id, stage: 'reposition', reason: repos.reason}); continue; }
        }
        if (!masked.ok) { attempts.push({targetId: target.id, stage: 'mask', reason: masked.reason}); continue; }
        const st = await runtime.readStatus();
        if (!evaluateIdentity(st, 'criminal', {sceneId: 'roam'}).ok
            || !evaluateHudIdentity(await runtime.readSceneDom(), 'criminal').ok) {
          attempts.push({targetId: target.id, stage: 'identity', reason: 'criminal-parity-unverified'});
          continue;
        }
        lockedFence = target;
        break;
      }
      result.fenceProbe = {candidateCount: live.length, attempts};
      if (!lockedFence) throw new Error('data-precondition: criminal-fence-setup-unverified');
      result.fence = {id: lockedFence.id, x: lockedFence.x, z: lockedFence.z, payoutBefore: null};
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified'); runtime.setGate('identity', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-redname-ready', status: 'executed', fenceId: lockedFence.id});
      await runtime.takeScreenshot(SHOTS[0], '红名城内场景就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {locId: 'roam', identity: 'criminal', fenceId: lockedFence.id};
    });

    // S2: open the locked fence in place, record baseline payout (delta-only
    // rule: any readable amount is accepted), and ensure a >=45,000 valuable.
    await runtime.runStep('S2', 'prepare-an-independent-cash-payout', async () => {
      const opened = await openFenceWalkFirst(runtime, result.fence);
      if (!opened.ok) throw new Error(`oracle-invalid: fence-open-${opened.reason}`);
      const before = opened.view?.payoutVisible ? parseMoney(opened.view.payoutAmount) : 0;
      if (!Number.isSafeInteger(before)) {
        await closeFencePanel(runtime).catch(() => null);
        throw new Error('oracle-invalid: fence-payout-unparsed');
      }
      result.fence.payoutBefore = before;
      const grid = opened.dom.itemGrids?.find(row => row.kind === 'bag');
      if (!grid) throw new Error('oracle-invalid: bag-grid-unavailable');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const names = grid.slots.filter(slot => slot.state === 'filled').map(slot => stripSlotPriceSuffix(slot.label)).filter(Boolean);
      let item = null;
      for (const slot of grid.slots) {
        if (slot.state !== 'filled' || slot.disabled === true || !slot.label) continue;
        const resolved = resolveUniqueVisibleItem(catalog.items, stripSlotPriceSuffix(slot.label));
        const product = resolved.ok ? catalog.items.find(row => row.id === resolved.item.id) : null;
        if (product?.sell >= 45_000) { item = {...product, source: 'existing-unique-product-item'}; break; }
      }
      if (!item) {
        const candidate = selectProductValuable(catalog.items, {existingNames: names, minSell: 45_000});
        if (!candidate) throw new Error('data-precondition: no-unique-product-valuable-at-least-45000');
        const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: candidate.id, count: 1});
        if (grant?.ok !== true) throw new Error('data-precondition: cash-seed-item-gm-setup-rejected');
        item = {...candidate, source: 'gm-setup'}; gm.item = candidate; gm.granted = true;
        // Reopen fence panel in place so the newly granted item renders in the bag grid.
        await closeFencePanel(runtime).catch(() => null);
        const reopened = await openFenceWalkFirst(runtime, result.fence);
        if (!reopened.ok) throw new Error(`oracle-invalid: fence-reopen-after-gm-${reopened.reason}`);
      }
      const visible = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const grids = (dom.itemGrids ?? []).filter(row => row.kind === 'bag' || row.kind === 'pocket');
        const allSlots = grids.flatMap(g => g.slots ?? []);
        const slot = allSlots.find(row => row.state === 'filled'
          && matchesFenceSlotLabel(row.label, item.name) && row.disabled !== true);
        return {ok: Boolean(slot), dom, slot, allSlots};
      }, {timeoutMs: 10_000, pollMs: 180, label: 'cash-seed-valuable-visible'});
      if (!visible.ok) {
        result.s2BagSlots = (visible.status?.allSlots ?? [])
          .filter(s => s?.state === 'filled')
          .map(s => ({slot: s.slot, label: s.label, eligible: s.eligible}));
        throw new Error('oracle-invalid: cash-seed-valuable-not-visible');
      }
      runtime.setGate('fence', 'verified'); runtime.setGate('saleItemReady', 'verified');
      result.saleItem = {id: item.id, name: item.name, sell: item.sell, source: item.source};
      runtime.setStep('S2', {id: 'S2', name: 'independent-cash-seed-item-ready', status: 'executed', itemName: item.name, sell: item.sell});
      await runtime.takeScreenshot(SHOTS[1], '本轮待售贵重物已就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {fenceId: result.fence.id, itemName: item.name, sell: item.sell, source: item.source, payoutBefore: before};
    });

    // S3: sell in place, reopen in place to read {wallet, pending} together,
    // close panel, then walk to the associated cash zone.
    await runtime.runStep('S3', 'sell-and-prepare-cash-zone', async () => {
      let domCheck = await runtime.readSceneDom();
      if (!domCheck.tradeViews?.some(row => row.kind === 'fence')) {
        const re = await openFenceWalkFirst(runtime, result.fence);
        if (!re.ok) throw new Error(`oracle-invalid: fence-open-s3-${re.reason}`);
        domCheck = re.dom;
      }
      const hasItem = (domCheck.itemGrids ?? []).filter(r => r.kind === 'bag' || r.kind === 'pocket')
        .flatMap(g => g.slots ?? []).some(s => s.state === 'filled' && matchesFenceSlotLabel(s.label, result.saleItem.name));
      if (!hasItem && result.saleItem?.id) {
        const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: result.saleItem.id, count: 1});
        if (grant?.ok !== true) throw new Error('data-precondition: s3-resume-item-grant-rejected');
        gm.item = result.saleItem; gm.granted = true;
        await closeFencePanel(runtime).catch(() => null);
        const re = await openFenceWalkFirst(runtime, result.fence);
        if (!re.ok) throw new Error(`oracle-invalid: fence-reopen-s3-${re.reason}`);
      }
      const sale = await commitFenceSale(runtime, result.saleItem.name);
      if (!sale.ok) throw new Error(sale.reason);
      const post = await openFenceWalkFirst(runtime, result.fence);
      if (!post.ok) throw new Error(`oracle-invalid: fence-reopen-after-cash-seed-${post.reason}`);
      const amount = post.view?.payoutVisible ? parseMoney(post.view.payoutAmount) : null;
      const walletSnap = readCurrencyAmount(post.dom, 'cash');
      const bag = post.dom.itemGrids?.find(row => row.kind === 'bag');
      const itemRemains = (bag?.slots ?? []).some(slot => slot.state === 'filled' && matchesFenceSlotLabel(slot.label, result.saleItem.name));
      if (itemRemains) throw new Error('biz-fail: cash-seed-item-not-removed');
      if (!Number.isSafeInteger(amount) || amount < CASH_STEP * 3)
        throw new Error('data-precondition: cash-seed-payout-below-three-steps');
      if (amount <= result.fence.payoutBefore) throw new Error('biz-fail: cash-seed-payout-not-increased');
      if (!walletSnap.ok) throw new Error(`oracle-invalid: ${walletSnap.reason}`);
      gm.sold = true;
      result.sale = {stagedPrice: sale.stagedPrice, payoutBefore: result.fence.payoutBefore,
        payoutAfter: amount, payoutDelta: amount - result.fence.payoutBefore, itemRemoved: true};
      result.latestSnap = {wallet: walletSnap.amount, pending: amount};
      runtime.setGate('sold', 'verified'); runtime.setGate('pending', 'verified');
      const closed = await closeFencePanel(runtime);
      if (!closed.ok) throw new Error(closed.reason || 'data-precondition: fence-panel-close-unverified');
      const cash = await prepareCashZoneWalkFirst(runtime, result.fence, null);
      runtime.setGate('cashZone', 'verified');
      result.cashZone = {id: cash.target.id, x: cash.target.x, z: cash.target.z,
        playerDistance: cash.playerDistance, menuId: cash.prepared.ui.hudMenu.id,
        optionId: cash.option.id, method: cash.method, walk: cash.walk ?? null};
      runtime.setStep('S3', {id: 'S3', name: 'cash-zone-payout-ready', status: 'executed', pending: amount, cashZoneId: cash.target.id});
      await runtime.takeScreenshot(SHOTS[2], '销赃成交后现金区待领货款已就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {pending: amount, cashZoneId: cash.target.id, distance: cash.playerDistance, method: cash.method};
    });

    // S4: hold one $15,000 collect step (product dur = 0.75s -> release on
    // first cycle completion or ~1.0s so exactly 1 step settles), then walk
    // back to the fence panel to reconcile wallet (+15k) and pending (-15k).
    await runtime.runStep('S4', 'collect-one-fifteen-thousand-step', async () => {
      const walletBefore = result.latestSnap?.wallet;
      const pendingBefore = result.latestSnap?.pending;
      if (!Number.isSafeInteger(walletBefore) || !Number.isSafeInteger(pendingBefore))
        throw new Error('oracle-invalid: pre-claim-snapshot-missing');
      if (pendingBefore < CASH_STEP * 3) throw new Error('data-precondition: pending-below-three-cash-steps');
      const cash = await prepareCashZoneWalkFirst(runtime, result.fence, result.cashZone.id);
      let peakProgress = 0;
      let sawActive = false;
      let activeSince = null;
      const held = await holdInteractUntil(runtime, {
        optionId: cash.option.id, menuId: cash.prepared.ui.hudMenu.id, targetId: cash.target.id,
        timeoutMs: 3500, pollMs: 60,
        probe: async ({ui, elapsedMs}) => {
          const active = ui?.action?.active === true && ui.action.kind === 'collect';
          const prog = Number.isFinite(ui?.action?.progress) ? ui.action.progress : 0;
          if (active && !sawActive) { sawActive = true; activeSince = elapsedMs; }
          if (active && prog > peakProgress) peakProgress = prog;
          // Product chains settled steps while held (0.75s/step,
          // cashSettlement.ts:34), so the first progress wrap is the only
          // reliable one-step signal. Under portal recording, CDP samples
          // are sparse: accept wrap from a lower peak, and only accept the
          // idle transition after progress actually advanced (a transient
          // inactive sample at low progress is a flicker, not settlement).
          const wrapped = sawActive && peakProgress >= 0.45 && prog < peakProgress - 0.25;
          const settledIdle = sawActive && !active && peakProgress >= 0.45;
          const activeElapsed = activeSince !== null ? elapsedMs - activeSince : 0;
          return {done: wrapped || settledIdle, active, prog, peakProgress, wrapped, elapsedMs, activeElapsed};
        },
      });
      if (!held.ok && held.activeObserved !== true) throw new Error(`biz-fail: ${held.reason}`);
      const idle = await waitActionIdle(runtime, 'cash-first-step-idle');
      if (!idle.ok) throw new Error('biz-fail: cash-first-step-action-not-idle');
      const after = await readFenceWalletAndPending(runtime, result.fence);
      if (!after.ok) throw new Error(`oracle-invalid: ${after.reason}`);
      const verdict = evaluateCashStepClaim({
        beforeCash: walletBefore, afterCash: after.wallet,
        pendingBefore, pendingAfter: after.pending, actionIdle: true, step: CASH_STEP,
      });
      result.firstClaimAttempt = {
        walletBefore, walletAfter: after.wallet, walletDelta: after.wallet - walletBefore,
        pendingBefore, pendingAfter: after.pending, pendingDelta: after.pending - pendingBefore,
        holdMs: held.elapsedMs, peakProgress: held.observed?.peakProgress ?? null,
        wrapped: held.observed?.wrapped ?? null, reconcileMethod: after.method,
        verdict: verdict.ok ? 'ok' : verdict.reason,
      };
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason} walletDelta=${after.wallet - walletBefore} pendingDelta=${after.pending - pendingBefore} holdMs=${held.elapsedMs} peak=${held.observed?.peakProgress ?? '?'}`);
      result.latestSnap = {wallet: after.wallet, pending: after.pending};
      result.firstClaim = {
        walletBefore, walletAfter: after.wallet, delta: verdict.delta,
        pendingBefore, pendingAfter: after.pending,
        actionActiveObserved: held.activeObserved, holdMs: held.elapsedMs,
        reconcileMethod: after.method,
      };
      runtime.setGate('firstStep', 'verified');
      const cashNow = await prepareCashZoneWalkFirst(runtime, result.fence, result.cashZone.id);
      runtime.setStep('S4', {id: 'S4', name: 'cash-step-collected', status: 'executed', amount: verdict.delta, pendingAfter: after.pending});
      await runtime.takeScreenshot(SHOTS[3], '现金区一步取现已到账 15000', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {walletDelta: verdict.delta, pendingAfter: after.pending, cashZoneId: cashNow.target.id, method: cashNow.method};
    });

    // S5: partial hold (~360ms) releases without settlement; walk back to fence
    // panel to verify wallet and pending are unchanged.
    await runtime.runStep('S5', 'release-partial-cash-hold', async () => {
      const walletBefore = result.latestSnap?.wallet;
      const pendingBefore = result.latestSnap?.pending;
      const cash = await prepareCashZoneWalkFirst(runtime, result.fence, result.cashZone.id);
      const partial = await sampleHeldInteract(runtime, {
        optionId: cash.option.id, menuId: cash.prepared.ui.hudMenu.id, targetId: cash.target.id,
        durationMs: 220, pollMs: 50,
      });
      if (!partial.ok || !(partial.peak.progress > 0 && partial.peak.progress < 1))
        throw new Error('biz-fail: partial-cash-hold-progress-not-between-zero-and-one');
      const idle = await waitActionIdle(runtime, 'cash-partial-release-idle');
      if (!idle.ok) throw new Error('biz-fail: cash-partial-release-did-not-stop-action');
      const after = await readFenceWalletAndPending(runtime, result.fence);
      if (!after.ok) throw new Error(`oracle-invalid: ${after.reason}`);
      const verdict = evaluateCashInterrupt({
        walletBefore, walletAfter: after.wallet, pendingBefore, pendingAfter: after.pending,
        actionIdle: true, interruptObserved: true,
      });
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason} walletDelta=${after.wallet - walletBefore} pendingDelta=${after.pending - pendingBefore}`);
      result.latestSnap = {wallet: after.wallet, pending: after.pending};
      result.partialRelease = {
        durationMs: partial.elapsedMs, peakProgress: partial.peak.progress,
        walletBefore, walletAfter: after.wallet, pendingBefore, pendingAfter: after.pending,
        reconcileMethod: after.method,
      };
      runtime.setGate('partialReleased', 'verified');
      await prepareCashZoneWalkFirst(runtime, result.fence, result.cashZone.id);
      runtime.setStep('S5', {id: 'S5', name: 'partial-hold-released-without-payment', status: 'executed',
        peakProgress: partial.peak.progress, walletAfter: after.wallet, pendingAfter: after.pending});
      await runtime.takeScreenshot(SHOTS[4], '半程松手后取现已中断且金额未变', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {peakProgress: partial.peak.progress, walletUnchanged: after.wallet === walletBefore,
        pendingUnchanged: after.pending === pendingBefore};
    });

    // S6: movement input interrupts collect and walks >=3m away; walk back to
    // fence panel to verify wallet and pending are unchanged.
    await runtime.runStep('S6', 'movement-interrupts-cash-and-leaves-zone', async () => {
      const walletBefore = result.latestSnap?.wallet;
      const pendingBefore = result.latestSnap?.pending;
      const cash = await prepareCashZoneWalkFirst(runtime, result.fence, result.cashZone.id);
      const movement = await moveAwayDuringCashHold(runtime, {
        optionId: cash.option.id, menuId: cash.prepared.ui.hudMenu.id, targetId: cash.target.id,
        cashTarget: {x: cash.target.x, z: cash.target.z}, minDistance: CASH_REACH_M,
        magnitude: 0.8, maxMs: 5500, pollMs: 100,
      });
      if (!movement.ok) throw new Error(`biz-fail: ${movement.reason}`);
      const finalUi = await runtime.readUi();
      if (isActionIdle(finalUi) !== true) throw new Error('biz-fail: movement-interrupted-cash-action-not-idle');
      const after = await readFenceWalletAndPending(runtime, result.fence);
      if (!after.ok) throw new Error(`oracle-invalid: ${after.reason}`);
      const verdict = evaluateCashInterrupt({
        walletBefore, walletAfter: after.wallet, pendingBefore, pendingAfter: after.pending,
        actionIdle: true, interruptObserved: movement.interrupted === true,
      });
      if (!verdict.ok) throw new Error(`${verdict.status}: ${verdict.reason} walletDelta=${after.wallet - walletBefore} pendingDelta=${after.pending - pendingBefore}`);
      result.movementInterrupt = {
        cause: movement.interruptCause, startedWithinReach: movement.startDistance < CASH_REACH_M,
        startDistance: movement.startDistance, finalDistance: movement.finalDistance,
        movedAwayDistance: movement.finalDistance - movement.startDistance, elapsedMs: movement.elapsedMs,
        walletBefore, walletAfter: after.wallet, pendingBefore, pendingAfter: after.pending,
        action: movement.action, reconcileMethod: after.method,
      };
      runtime.setGate('movementInterrupted', 'verified'); runtime.setGate('movementDistance', 'verified');
      runtime.setGate('balanceStable', 'verified');
      runtime.setStep('S6', {id: 'S6', name: 'movement-interrupted-cash-and-left-zone', status: 'executed',
        interruptCause: movement.interruptCause, distance: movement.finalDistance,
        walletUnchanged: walletBefore === after.wallet, pendingUnchanged: pendingBefore === after.pending});
      await runtime.takeScreenshot(SHOTS[5], '移动输入中断取现并离开现金区至少 3 米', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {interruptCause: movement.interruptCause, distance: movement.finalDistance,
        walletUnchanged: walletBefore === after.wallet, pendingUnchanged: pendingBefore === after.pending};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleanup = await clearBagAndCash(runtime, {knownCash: result.latestSnap?.wallet ?? null});
      result.bagAndCashCleanup = cleanup;
      result.residualPendingCash = result.sale?.payoutAfter != null
        ? Math.max(0, result.sale.payoutAfter - (result.firstClaim?.delta ?? 0)) : null;
      return {ok: cleanup.ok, result: cleanup, residualPendingCash: result.residualPendingCash,
        note: 'Unclaimed pending cash is preserved for interrupt assertions; bag items are cleared via clear_all=true and cash_1 stacks are dropped via player.dropCash.'};
    });
    await runtime.finalize();
  }
});
