/*
 * RN-030 Android：在动态销赃人处选择背包中的产品可售物并真实触控成交；
 * 对账该物品退出背包、产品销赃面板显示待领货款增量，并步行至关联现金区
 * 读到可取现 hold 选项。交易和新生成的待领现金是本业务的预期持久副作用。
 *
 * 产品源码：game/src/core/systems/city/index.ts:1690-1749 (`fenceQuote` / `completeFenceDeal`：
 * 仅售 stackValue>0 的 bag slot，成交时 `putCash`、`takeItemAt`、cityDeal/toast)；
 * game/src/core/systems/city/cashSettlement.ts:208-236 (buyer.cashZone 关联现金点并写入 lot)、
 * :424-449 (city_cash 只有 cash>0 才显示可领取 hold 菜单)；
 * game/src/ui/panels/fenceView.ts:80-104,129-187,288-350 (sellable/报价/成交按钮与 payout 面板)；
 * game/src/ui/panels/city.ts:28-59 (fence 面板注册与单击 togglePick 选品)；
 * game/src/ui-components/mobile/inventory/item-slot/index.ts:281-337、item-grid/index.ts:80-138
 * (稳定 item-slot/item-grid/label/disabled/rect 语义)；
 * game/src/ui-components/web/economy/fence-trade-view/index.ts:134-141,276-280,340-346
 * (待售物项、主交易按钮和待领 payout 展示)。
 *
 * 执行与移动口径（2026-12-24，复用 RN-029 门户验证底座）：
 * - 确定性 civilian 基线 + 数据先行选最近 city_fence，仅做 1 次开局 TP 到站位后原地戴面具切红名；
 * - 销赃面板反复开关原地复用站位（0 移动、0 TP），去关联 city_cash 走避障步行 `walkToTarget`（TP 仅兜底）；
 * - `fence` 为 bare overlay（`panels.ts:520-524`），关闭统一走 `dismissBlockingPanels()`；
 * - 金额采用基线增量口径（不要求基线为 0），格位匹配兼容价格后缀（`matchesFenceSlotLabel`）；
 * - `finally` 统一调用 `clearBagAndCash` 清理背包物品与现金，恢复身份基线。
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
  clearBagAndCash, commitFenceSale, findClaimableCashZone, matchesFenceSlotLabel,
  openFence, parseMoney, readCurrencyAmount, stripSlotPriceSuffix, waitTradeView, CASH_REACH_M,
} from '../flows/city-fence-cash.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {rankInteractCandidates} from '../flows/target-prefilter.mjs';
import {walkToTarget} from '../flows/city-walk.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-030.assert.json'), 'utf8'));
const CASE_ID = 'RN-030';
const SHOTS = ['01-city-ready.png', '02-fence-item-selected.png', '03-fence-payout-pending.png', '04-cash-zone-claim-ready.png'];
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', identity: 'verified', itemReady: 'verified', fence: 'verified',
  saleReady: 'verified', sold: 'verified', itemRemoved: 'verified', payout: 'verified',
  cashZone: 'verified', cleanup: 'verified', screenshots: 'verified',
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Derive Chinese business frontendDisplay rows from gates, keeping invalid oracles blocked. */
function describeDisplay(result) {
  const g = result.gates || {};
  const missing = String(result.reason || '').slice(0, 100);
  const badState = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: badState, message: `${fail}${missing ? `（${missing}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified' && g.identity === 'verified', '已进入迈阿密并确认红名身份', '城市场景或红名身份未验证'),
    step(g.fence === 'verified' && g.itemReady === 'verified', '已定位销赃人并准备本次可售贵重物', '销赃人或可售物品未验证'),
    step(g.saleReady === 'verified' && g.sold === 'verified' && g.itemRemoved === 'verified', '已真实成交且物品从背包移除', '成交或背包结果未验证'),
    step(g.payout === 'verified' && g.cashZone === 'verified', '成交金额增加为待领货款，旁侧现金区可取', '待领款或现金区菜单未验证'),
  ];
}
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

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
 * RN-027/RN-028/RN-029 QA+HUD parity. Returns `mask-unavailable` inside safe zones.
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

test('RN-030 销赃成交后物品移除并在现金区生成待领货款', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '销赃成交后货款进入现金区', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-fence-sale-cash-zone-payout', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'itemReady'], ['A2', 'sold'], ['A3', 'itemRemoved'], ['A4', 'payout'], ['A5', 'cashZone']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {item: null, granted: false, sold: false};
  let lastKnownWallet = null;
  await runtime.persist();
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1: deterministic civilian baseline -> data-first nearest city_fence ->
    // single initial TP to stand -> mask up in place (safe-zone fallback only).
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
      result.fence = {id: lockedFence.id, kind: lockedFence.kind, x: lockedFence.x, z: lockedFence.z, payoutBefore: null};
      runtime.setGate('entry', 'verified'); runtime.setGate('onFoot', 'verified'); runtime.setGate('identity', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-redname-ready', status: 'executed', fenceId: lockedFence.id});
      await runtime.takeScreenshot(SHOTS[0], '红名城内场景就绪', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {locId: 'roam', identity: 'criminal', fenceId: lockedFence.id};
    });

    // S2: open the locked fence panel in place, record payout baseline (delta-only),
    // reuse an existing valuable or GM-grant one regular valuable & reopen panel.
    await runtime.runStep('S2', '打开销赃交易并准备可售物品', async () => {
      const opened = await openFenceWalkFirst(runtime, result.fence);
      if (!opened.ok) throw new Error(`oracle-invalid: fence-open-${opened.reason}`);
      const before = opened.view?.payoutVisible ? parseMoney(opened.view.payoutAmount) : 0;
      if (!Number.isSafeInteger(before)) {
        await closeFencePanel(runtime).catch(() => null);
        throw new Error('oracle-invalid: fence-payout-unparsed');
      }
      const w0 = readCurrencyAmount(opened.dom, 'cash');
      if (w0.ok) lastKnownWallet = w0.amount;
      result.fence.payoutBefore = before;
      runtime.setGate('fence', 'verified');

      const bagGrid = opened.dom.itemGrids?.find(grid => grid.kind === 'bag') ?? null;
      if (!bagGrid) throw new Error('oracle-invalid: fence-bag-grid-unavailable');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const currentNames = bagGrid.slots
        .filter(slot => slot.state === 'filled')
        .map(slot => stripSlotPriceSuffix(slot.label))
        .filter(Boolean);
      let item = null;
      for (const slot of bagGrid.slots) {
        if (slot.state !== 'filled' || slot.disabled === true || !slot.label) continue;
        const resolved = resolveUniqueVisibleItem(catalog.items, stripSlotPriceSuffix(slot.label));
        const product = resolved.ok ? catalog.items.find(row => row.id === resolved.item.id) : null;
        if (product?.sell > 0) { item = {...product, source: 'existing-bag'}; break; }
      }
      if (!item) {
        const candidate = selectProductValuable(catalog.items, {existingNames: currentNames, minSell: 10_000});
        if (!candidate) throw new Error('data-precondition: no-unique-product-valuable-fits-bag');
        const ack = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: candidate.id, count: 1});
        if (ack?.ok !== true) throw new Error('data-precondition: saleable-item-gm-setup-rejected');
        item = {...candidate, source: 'gm-setup'};
        gm.item = candidate; gm.granted = true;
        // Reopen fence panel in place so the newly granted item renders in the bag grid.
        await closeFencePanel(runtime).catch(() => null);
        const reopened = await openFenceWalkFirst(runtime, result.fence);
        if (!reopened.ok) throw new Error(`oracle-invalid: fence-reopen-after-gm-${reopened.reason}`);
      }
      const itemWait = await runtime.waitFor(async () => {
        const dom = await runtime.readSceneDom();
        const grids = (dom.itemGrids ?? []).filter(row => row.kind === 'bag' || row.kind === 'pocket');
        const allSlots = grids.flatMap(g => g.slots ?? []);
        const slot = allSlots.find(row => row.state === 'filled'
          && matchesFenceSlotLabel(row.label, item.name) && row.disabled !== true);
        return {ok: Boolean(slot), dom, slot, allSlots};
      }, {timeoutMs: 10_000, pollMs: 180, label: 'saleable-item-visible'});
      if (!itemWait.ok) {
        result.s2BagSlots = (itemWait.status?.allSlots ?? [])
          .filter(s => s?.state === 'filled')
          .map(s => ({slot: s.slot, label: s.label, disabled: s.disabled}));
        throw new Error('oracle-invalid: saleable-item-not-visible-in-bag-grid');
      }
      result.saleItem = {id: item.id, name: item.name, source: item.source, sell: item.sell ?? null,
        visibleSlot: itemWait.status.slot.slot, visibleLabel: itemWait.status.slot.label};
      runtime.setGate('itemReady', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'saleable-valuable-ready', status: 'executed', itemName: item.name, sell: item.sell ?? null});
      await runtime.takeScreenshot(SHOTS[1], '销赃面板可见可售物品', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {fenceId: result.fence.id, itemName: item.name, itemSource: item.source, payoutBefore: before};
    });

    // S3: single-tap select in place and tap primary deal button.
    await runtime.runStep('S3', '选择贵重物并确认销赃成交', async () => {
      const domCheck = await runtime.readSceneDom();
      if (!domCheck.tradeViews?.some(row => row.kind === 'fence')) {
        const re = await openFenceWalkFirst(runtime, result.fence);
        if (!re.ok) throw new Error(`oracle-invalid: fence-open-s3-${re.reason}`);
      }
      const sale = await commitFenceSale(runtime, result.saleItem.name);
      if (!sale.ok) throw new Error(sale.reason);
      result.saleBefore = {payoutAmount: sale.beforePayout ?? result.fence.payoutBefore ?? 0, stagedPrice: sale.stagedPrice};
      result.saleAction = {touchDelivered: sale.touchDelivered === true, panelClosed: true};
      runtime.setGate('saleReady', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'fence-sale-committed', status: 'executed', itemName: result.saleItem.name, stagedPrice: sale.stagedPrice});
      return {itemName: result.saleItem.name, touchDelivered: true, beforePayout: result.saleBefore.payoutAmount, stagedPrice: sale.stagedPrice};
    });

    // S4: reopen the same fence in place to verify item removal & payout increase,
    // close the bare overlay panel, then walk to the associated cash zone.
    await runtime.runStep('S4', '核对物品移除与现金区待领金额', async () => {
      const beforePayout = result.saleBefore?.payoutAmount ?? result.fence.payoutBefore ?? 0;
      let reconciled = null;
      let lastObserved = null;
      for (let round = 1; round <= 3; round += 1) {
        const reopened = await openFenceWalkFirst(runtime, result.fence);
        if (!reopened.ok) {
          lastObserved = {round, reason: `fence-reopen-after-sale-${reopened.reason}`};
          await runtime.dismissBlockingPanels().catch(() => null);
          await sleep(350);
          continue;
        }
        const postDom = reopened.dom ?? await runtime.readSceneDom();
        const wNow = readCurrencyAmount(postDom, 'cash');
        if (wNow.ok) lastKnownWallet = wNow.amount;
        const postGrids = (postDom.itemGrids ?? []).filter(grid => grid.kind === 'bag' || grid.kind === 'pocket');
        const allSlots = postGrids.flatMap(g => g.slots ?? []);
        const itemStillInBag = allSlots.some(slot => slot.state === 'filled'
          && matchesFenceSlotLabel(slot.label, result.saleItem.name));
        const payoutView = postDom.tradeViews?.find(view => view.kind === 'fence');
        const afterPayout = payoutView?.payoutVisible ? parseMoney(payoutView.payoutAmount) : null;
        lastObserved = {
          round, method: reopened.method, itemStillInBag,
          payoutVisible: payoutView?.payoutVisible === true,
          payoutBefore: beforePayout, payoutAfter: afterPayout,
          bagGridAvailable: postGrids.length > 0,
        };
        if (!itemStillInBag && payoutView?.payoutVisible && Number.isSafeInteger(afterPayout) && afterPayout > beforePayout) {
          reconciled = lastObserved;
          break;
        }
        await closeFencePanel(runtime).catch(() => null);
        await sleep(350);
      }
      result.saleReconcile = lastObserved;
      if (!reconciled) {
        if (lastObserved?.reason) throw new Error(`oracle-invalid: ${lastObserved.reason}`);
        if (lastObserved?.itemStillInBag)
          throw new Error(`biz-fail: sold-product-item-still-in-bag item=${result.saleItem.name}`);
        throw new Error(`biz-fail: fence-payout-did-not-increase payoutBefore=${beforePayout} payoutAfter=${lastObserved?.payoutAfter ?? null} stagedPrice=${result.saleBefore?.stagedPrice ?? null}`);
      }

      runtime.setGate('sold', 'verified'); runtime.setGate('itemRemoved', 'verified'); runtime.setGate('payout', 'verified');
      gm.sold = true;
      result.saleAfter = {
        itemPresent: false, bagGridAvailable: reconciled.bagGridAvailable, payoutVisible: true,
        payoutBefore: beforePayout, payoutAmount: reconciled.payoutAfter,
        increase: reconciled.payoutAfter - beforePayout, reconcileMethod: reconciled.method,
      };
      runtime.setStep('S4', {id: 'S4', name: 'item-removed-payout-created', status: 'executed',
        itemPresent: false, payoutIncrease: result.saleAfter.increase});
      await runtime.takeScreenshot(SHOTS[2], '成交后待领货款已生成', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});

      const panelClosed = await closeFencePanel(runtime);
      if (!panelClosed.ok) throw new Error(panelClosed.reason || 'data-precondition: fence-panel-close-unverified');

      const cash = await prepareCashZoneWalkFirst(runtime, result.fence);
      runtime.setGate('cashZone', 'verified');
      result.cashZone = {
        id: cash.target.id, optionId: cash.option.id, hold: cash.option.hold === true,
        menuId: cash.prepared.ui.hudMenu.id, playerDistance: cash.playerDistance,
        method: cash.method, walk: cash.walk ?? null,
      };
      await runtime.takeScreenshot(SHOTS[3], '旁侧现金区可领取', {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {itemPresent: false, payoutIncrease: result.saleAfter.increase, cashZoneId: cash.target.id, cashMethod: cash.method};
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const cleanup = await clearBagAndCash(runtime, {knownCash: lastKnownWallet});
      result.bagAndCashCleanup = cleanup;
      return {
        ok: cleanup.ok, result: cleanup,
        note: 'Bag items cleared via clear_all=true and wallet cash dropped via player.dropCash; pending fence payout remains as expected business output.',
      };
    });
    await runtime.finalize();
  }
});
