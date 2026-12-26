/*
 * RN-026 Android migration: require a live full bag ratio, open a current loot
 * source, double-tap a filled revealed slot, then compare the exact visible bag
 * and source slot snapshots plus presence of a new product toast. PC sourceSpec
 * ROW-122-134 covers RN-1127-0129. Product evidence: core/systems/boxCommands.ts
 * :64-153 handles real container-to-bag transfer and `capacityError` at :240;
 * Android scene-dom projects item grids and bagViews from product mobile
 * components, but strips itemId. Temporary fallback (user-directed): resolve the
 * visible source label uniquely in the read-only product dictionary, then use
 * that source slot's unchanged label/count plus unchanged bag snapshot. This
 * does not claim QA returned itemId. If the live bag is not full, GM GIVE of
 * the PC 1×1 filler `watch` occupies remaining slots; empty weapon slots are
 * filled with GM weapons so a full-bag pickup cannot auto-equip. Cleanup
 * removes only this run's filler/weapons and closes panels opened here.
 * Debug checkpoint boundaries: S1-S4.
 * `result.frontendDisplay` is derived from the Chinese steps/shots contract below.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {runResourceTp, selectResourceTargets} from '../flows/resource-tp.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {countVisibleItemLabel, readProductItems, resolveUniqueVisibleItem, selectBagFiller} from '../flows/product-items.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-026.assert.json'), 'utf8'));
const CASE_ID = 'RN-026';
const SHOTS = ['01-full-bag-pickup-attempt.png'];
/** Pause briefly between bounded QA state polls. */
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', criminal: 'verified', containerTarget: 'verified', containerOpened: 'verified',
  bagFull: 'verified', safePickupTarget: 'verified', pickupBlocked: 'verified', itemIdentity: 'verified',
  screenshots: 'verified', cleanup: 'verified',
});

/** Derive Chinese business display rows only from gates completed in this run. */
function describeDisplay(result) {
  const g = result.gates || {};
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${result.reason ? `（${String(result.reason).slice(0, 90)}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified' && g.criminal === 'verified', '已进入迈阿密并建立红名劫匪身份', '主城或红名身份未验证'),
    step(g.containerTarget === 'verified' && g.containerOpened === 'verified', '已定位并打开可拾取容器', '可拾取容器未验证'),
    step(g.bagFull === 'verified' && g.safePickupTarget === 'verified', '已确认满包且拾取目标不会触发自动装备', '满包或安全拾取目标未验证'),
    step(g.pickupBlocked === 'verified' && g.itemIdentity === 'verified', '满包拒绝拾取，唯一目标名称对应来源格与背包保持不变', '产品拒绝或可见资产守恒未验证'),
  ];
}
/** Bind the immutable frontend display contract to this run's verified gates. */
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/** Return one product-projected grid of the requested semantic kind. */
function findGrid(dom, kind) {
  return (dom?.itemGrids ?? []).find(grid => grid.kind === kind && Array.isArray(grid.slots)) ?? null;
}

/** Serialize visible slot semantics only; this intentionally is not an item-ID signature. */
function slotSnapshot(grid) {
  return (grid?.slots ?? []).map(slot => ({slot: slot.slot, kind: slot.kind, state: slot.state,
    reveal: slot.reveal, label: slot.label, count: slot.count, eligible: slot.eligible, dim: slot.dim}));
}

/**
 * Double-tap one live product item slot via scrcpy short holds (shared USB path
 * with portal screenrecord; three taps within 400ms covers pre-selected slots).
 */
async function doubleTapSlot(runtime, dom, slot) {
  if (!slot?.visible || !slot.rect) throw new Error('data-precondition: revealed-item-slot-not-touchable');
  const point = runtime.physicalPointFromRect(slot.rect, dom.viewport);
  if (!point.ok) throw new Error(`env-block: ${point.reason}`);
  if (typeof runtime.holdPhysical !== 'function')
    throw new Error('env-block: hold-physical-unavailable');
  const started = Date.now();
  const taps = [];
  for (let i = 0; i < 3; i += 1) {
    const tap = await runtime.holdPhysical(point.x, point.y, 40);
    taps.push(tap);
    if (i < 2) await SLEEP(50);
  }
  return {
    x: point.x, y: point.y, first: taps[0]?.delivered !== false, second: taps[1]?.delivered !== false,
    elapsedMs: Date.now() - started, method: 'scrcpy-tap-x3', count: 3,
  };
}

/** Physically close one panel opened by this spec using its product close button. */
async function closeOwnedPanel(runtime, panelId) {
  const ui = await runtime.readUi().catch(() => null);
  const dom = await runtime.readSceneDom().catch(() => null);
  const panel = (dom?.panels ?? []).find(item => item.id === panelId);
  if (!panel && ui?.topPanel !== panelId) return {ok: true, alreadyClosed: true};
  const button = panel?.buttons?.find(item => /rn-close-btn/.test(item.className ?? '') && !item.disabled && item.rect);
  if (!button) return {ok: false, reason: `${panelId}-close-button-unexposed`};
  const point = runtime.physicalPointFromRect(button.rect, dom.viewport);
  if (!point.ok) return {ok: false, reason: point.reason};
  const tap = await runtime.tapPhysical(point.x, point.y);
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    const after = await runtime.readUi().catch(() => null);
    if (after?.topPanel !== panelId) return {ok: tap.delivered === true, closed: true};
    await SLEEP(120);
  }
  return {ok: false, reason: `${panelId}-panel-did-not-close`};
}

/** Exercise one full-bag refusal only when current UI capacity, source slot, and safety guards are observable. */
test('RN-026 背包已满时无法拾取（唯一产品名称及可见资产守恒）', async ({}, info) => {
  test.setTimeout(540_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '背包已满时无法拾取', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-full-inventory-pickup-block', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'bagFull'], ['A2', 'pickupBlocked'], ['A3', 'itemIdentity']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  const gm = {filler: null, fillerGranted: 0, fillerBefore: 0, weapons: []};
  await runtime.persist();
  let lootPanelOpened = false;
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1: enter city, mask up to criminal first, then fill main bag to capacity via GM.
    await runtime.runStep('S1', 'city-entry-on-foot-redname', async () => {
      await runtime.dismissHintCards();
      await runtime.dismissBlockingPanels().catch(() => {});
      await runtime.heal().catch(() => {});
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      const onFoot = await runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => teleportOnce(point), readUi: () => runtime.readUi(), readDom: () => runtime.readSceneDom(),
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      runtime.setGate('onFoot', 'verified');
      await runtime.dismissBlockingPanels().catch(() => {});

      // Mask up to criminal first and wait for QA + HUD fire/crim parity.
      let status = await runtime.readStatus();
      if (status?.player?.identity !== 'criminal') {
        const dom = await runtime.readSceneDom();
        const fire = findControl(dom, 'fire');
        if (!fire) throw new Error('oracle-invalid: fire-control-unexposed');
        if (fire.mode !== 'mask') throw new Error('data-precondition: mask-control-unavailable');
        await runtime.holdControl('fire', 650);
        const deadline = Date.now() + 12_000;
        do {
          status = await runtime.readStatus();
          const ui = await runtime.readUi().catch(() => null);
          const hudDom = await runtime.readSceneDom().catch(() => null);
          const hudId = evaluateHudIdentity(hudDom, 'criminal');
          if (status?.player?.identity === 'criminal' && isActionIdle(ui) === true && hudId.ok) break;
          await SLEEP(180);
        } while (Date.now() < deadline);
      }
      const identity = evaluateIdentity(status, 'criminal', {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'data-precondition: criminal-identity-unverified');
      runtime.setGate('criminal', 'verified');

      // Open bag under criminal identity and fill to capacity with non-stackable GM items.
      const bagReady = await runtime.waitFor(async () => {
        const live = await runtime.readSceneDom();
        const bag = live?.bagButton ?? findControl(live, 'bag');
        return {ok: Boolean(bag?.visible && bag.rect && bag.disabled !== true), bag, viewport: live?.viewport ?? null};
      }, {timeoutMs: 8000, pollMs: 200, label: 'criminal-bag-button'});
      if (!bagReady.ok) throw new Error('oracle-invalid: mobile-bag-button-unexposed');
      const bagPoint = runtime.physicalPointFromRect(bagReady.status.bag.rect, bagReady.status.viewport);
      if (!bagPoint.ok) throw new Error(`env-block: ${bagPoint.reason}`);
      let inventoryPanelOpened = true;
      runtime.registerCleanupHook(async () => {
        if (!inventoryPanelOpened) return {skipped: true};
        const closed = await closeOwnedPanel(runtime, 'inventory');
        if (closed.ok) inventoryPanelOpened = false;
        return closed;
      });
      await runtime.tapPhysical(bagPoint.x, bagPoint.y);
      let bagDom = null, bagView = null;
      const bagDeadline = Date.now() + 5000;
      do {
        bagDom = await runtime.readSceneDom().catch(() => null);
        bagView = (bagDom?.bagViews ?? []).find(view => view.mode === 'inventory' && view.readOnly === false);
        if (bagView) break;
        await SLEEP(100);
      } while (Date.now() < bagDeadline);
      if (!bagView || !Number.isSafeInteger(bagView.used) || !Number.isSafeInteger(bagView.capacity))
        throw new Error('oracle-invalid: pre-container-bag-capacity-unexposed');
      result.bagPrecondition = {used: bagView.used, capacity: bagView.capacity, full: bagView.used === bagView.capacity};
      if (bagView.used !== bagView.capacity) {
        const catalog = await readProductItems();
        if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
        const filler = selectBagFiller(catalog.items);
        if (!filler) throw new Error('oracle-invalid: bag-filler-dictionary-empty');
        const bagGrid = findGrid(bagDom, 'bag');
        gm.filler = filler;
        gm.fillerBefore = countVisibleItemLabel(bagGrid?.slots ?? [], filler.name) ?? 0;
        const need = bagView.capacity - bagView.used;
        if (!Number.isSafeInteger(need) || need <= 0) throw new Error('oracle-invalid: bag-free-slot-count-invalid');
        // room.ts:7275 validateSceneGMItems rejects count > def.stack (watch has stack=1), so grant 1 per slot.
        for (let i = 0; i < need; i += 1) {
          const grant = await runtime.economyGm('GM_COMMAND_KIND_GIVE', {targetId: filler.id, count: 1});
          if (grant?.ok !== true) throw new Error('data-precondition: bag-filler-gm-setup-rejected');
          gm.fillerGranted += 1;
        }
        const filled = await runtime.waitFor(async () => {
          const live = await runtime.readSceneDom();
          const view = (live.bagViews ?? []).find(row => row.mode === 'inventory' && row.readOnly === false);
          return {ok: view && view.used === view.capacity, view};
        }, {timeoutMs: 12_000, pollMs: 250, label: 'bag-filled-to-capacity'});
        if (!filled.ok) throw new Error('oracle-invalid: gm-bag-fill-unverified');
        result.bagPrecondition = {used: filled.status.view.used, capacity: filled.status.view.capacity, full: true,
          fillerId: filler.id, fillerGranted: need};
      }
      const bagClosed = await closeOwnedPanel(runtime, 'inventory');
      if (!bagClosed.ok) throw new Error('data-precondition: inventory-panel-close-unverified');
      inventoryPanelOpened = false;
      runtime.setGate('bagFull', 'verified');
      result.entry = {onFoot: onFoot.candidate ?? null, identity: identity.identity};
      runtime.setStep('S1', {id: 'S1', name: 'city-entry-on-foot-redname', status: 'executed', identity: identity.identity});
      return result.entry;
    });

    // S2: query directly lootable unlocked containers (collision-checked product-stand TP),
    // open one, and pick a revealed non-cash, non-weapon slot.
    const openStep = await runtime.runStep('S2', 'open-container-for-full-bag-check', async () => {
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const lootKinds = ['city_container', 'city_deposit'];
      const lootOptionOf = ui => (ui?.hudMenu?.options ?? []).find(item =>
        !item.blocked && item.missingTool !== true && /^(搜索|打开)$/.test(String(item.text ?? '')));
      const hops = [
        null,
        {x: 515, z: 723.5, name: '椰林码头区'},
        {x: 327.5, z: 641, name: '布里克尔金融区'},
        {x: 820, z: 694, name: '海湾酒店街'},
      ];
      runtime.registerCleanupHook(async () => {
        if (!lootPanelOpened) return {skipped: true};
        const closed = await closeOwnedPanel(runtime, 'loot');
        if (closed.ok) lootPanelOpened = false;
        return closed;
      });
      const tried = [];
      let accepted = null, tap = null, dom = null, container = null, bag = null, bagView = null, source = null;
      for (const hop of hops) {
        if (accepted) break;
        if (hop) {
          await teleportOnce({x: hop.x, z: hop.z});
          let hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 25_000, pollMs: 400});
          if (!hopReady.ok) {
            try { await runtime.reopenQa(); } catch { /* retry QA after hop */ }
            hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 20_000, pollMs: 400});
          }
          if (!hopReady.ok) throw new Error(`env-block: district-hop-${hop.name}-qa-not-ready`);
          await SLEEP(900);
        }
        try { await runtime.resetTouch(); } catch { /* refresh scrcpy after hop */ }
        let entities = null;
        for (let attempt = 0; attempt < 4 && entities?.ok !== true; attempt += 1) {
          try {
            entities = await runtime.readEntities('?includeInteractables=true&includeContainers=true&includeNpcs=false&includeVehicles=false&includeHidden=true&limit=256&kind=' + lootKinds.join(','));
          } catch (error) {
            if (!/fetch failed|other side closed/i.test(String(error?.message ?? error))) throw error;
            try { await runtime.reopenQa(); } catch { /* hop recycle */ }
            await SLEEP(500);
          }
        }
        if (entities?.ok !== true || !Array.isArray(entities.interactables)) throw new Error('oracle-invalid: container-entities-unexposed');
        const targets = selectResourceTargets(entities, {kinds: lootKinds})
          .filter(item => item.locked !== true)
          .sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
        const preferred = targets.filter(item => /cupboard|bookshelf|cab|desk|shelf|box|rx_|boh_/i.test(item.id)
          && !/_reg_|register|vinyl/i.test(item.id));
        const rest = targets.filter(item => !preferred.some(row => row.id === item.id));
        for (const target of [...preferred, ...rest].slice(0, 12)) {
          if (tried.some(item => item.id === target.id)) continue;
          const tp = await runResourceTp({
            targetId: target.id, readStatus: () => runtime.readStatus(), readStand: id => runtime.readStand(id),
            teleport: point => teleportOnce(point), alignFacing: args => runtime.alignFacing(args),
            readUi: () => runtime.readUi(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          if (!tp.ok) { tried.push({id: target.id, reason: tp.reason ?? tp.status}); continue; }
          const ui = await runtime.readUi().catch(() => null);
          const option = ui?.hudMenu?.id === `inter:${target.id}` ? lootOptionOf(ui) : null;
          if (!option) {
            tried.push({id: target.id, reason: 'direct-loot-option-unavailable',
              optionText: (ui?.hudMenu?.options ?? []).map(item => item.text)});
            continue;
          }
          tap = await runtime.tapSceneInteract(option.id, {menuId: ui.hudMenu.id, targetId: target.id});
          lootPanelOpened = true;
          await runtime.waitFor(async () => {
            const st = await runtime.readStatus().catch(() => null);
            return {ok: st?.ok === true && st.host?.loadingHidden === true && st.scene?.locId === 'roam'};
          }, {timeoutMs: 10_000, pollMs: 250, label: `loot-load-${target.id}`});
          const deadline = Date.now() + 12_000;
          dom = null; container = null; bag = null; bagView = null; source = null;
          do {
            dom = await runtime.readSceneDom().catch(() => null);
            container = findGrid(dom, 'container');
            bag = findGrid(dom, 'bag');
            bagView = (dom?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
            const openNonCash = (container?.slots ?? []).filter(slot => slot.state === 'filled' && slot.reveal === 'open'
              && slot.kind !== 'cash' && slot.label && slot.visible && slot.rect);
            source = openNonCash.find(slot => {
              const resolved = resolveUniqueVisibleItem(catalog.items, slot.label);
              return resolved.ok && resolved.item.cat !== 'weapon';
            }) ?? null;
            if (bag && bagView && source) break;
            await SLEEP(120);
          } while (Date.now() < deadline);
          if (bag && bagView && source) {
            accepted = {target, menu: ui.hudMenu, option};
            break;
          }
          tried.push({id: target.id, reason: 'no-non-weapon-item-in-container'});
          const closed = await closeOwnedPanel(runtime, 'loot');
          if (closed.ok) lootPanelOpened = false;
        }
      }
      result.containerAttempts = tried;
      if (!accepted || !bag || !bagView || !source) throw new Error('oracle-invalid: loot-or-bag-grid-unexposed');
      result.target = {id: accepted.target.id, kind: accepted.target.kind, optionId: accepted.option.id,
        sourceSlot: source.slot, sourceLabel: source.label};
      result.open = {tap: {x: tap.x, y: tap.y}, bagUsed: bagView.used, bagCapacity: bagView.capacity,
        source: {slot: source.slot, state: source.state, label: source.label, count: source.count}};
      runtime.setGate('containerTarget', 'verified');
      runtime.setGate('containerOpened', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'open-container-for-full-bag-check', status: 'executed', targetId: accepted.target.id});
      return {targetId: accepted.target.id, sourceSlot: source.slot};
    });

    // S3: require a full bag and resolve the visible non-weapon target name uniquely
    // in the product dictionary (excludes full-bag weapon auto-equip exception).
    await runtime.runStep('S3', 'verify-full-bag-precondition', async () => {
      const dom = await runtime.readSceneDom();
      const bagView = (dom?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
      const bag = findGrid(dom, 'bag');
      const container = findGrid(dom, 'container');
      const source = container?.slots.find(slot => slot.slot === openStep.sourceSlot && slot.state === 'filled' && slot.reveal === 'open');
      if (!bagView || !bag || !source || !Number.isSafeInteger(bagView.used) || !Number.isSafeInteger(bagView.capacity))
        throw new Error('oracle-invalid: bag-capacity-or-target-slot-unexposed');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const productItem = resolveUniqueVisibleItem(catalog.items, source.label);
      if (!productItem.ok) throw new Error(`oracle-invalid: ${productItem.reason}`);
      result.bagPrecondition = {used: bagView.used, capacity: bagView.capacity, full: bagView.used === bagView.capacity,
        sourceCategory: productItem.item.cat ?? null,
        source: {slot: source.slot, kind: source.kind, state: source.state, reveal: source.reveal,
          label: source.label, count: source.count},
        bagSlots: slotSnapshot(bag), productItemIdByUniqueName: productItem.item.id,
        itemIdReturnedByQaDom: Object.prototype.hasOwnProperty.call(source, 'itemId')};
      if (bagView.used !== bagView.capacity) throw new Error('data-precondition: account-bag-is-not-full');
      if (source.kind === 'cash') throw new Error('data-precondition: cash-stack-is-not-a-full-bag-item-target');
      if (!source.label) throw new Error('oracle-invalid: target-item-label-unexposed');
      if (productItem.item.cat === 'weapon') throw new Error('data-precondition: weapon-target-could-auto-equip-when-bag-full');
      runtime.setGate('bagFull', 'verified');
      runtime.setGate('safePickupTarget', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'verify-full-bag-precondition', status: 'executed', full: true,
        used: bagView.used, capacity: bagView.capacity});
      return {full: true, used: bagView.used, capacity: bagView.capacity, sourceSlot: source.slot};
    });

    // S4: perform a real product slot double-tap and reconcile toast plus both visible grids.
    await runtime.runStep('S4', 'attempt-full-bag-pickup', async () => {
      const beforeDom = await runtime.readSceneDom();
      const beforeBag = findGrid(beforeDom, 'bag');
      const beforeContainer = findGrid(beforeDom, 'container');
      const beforeBagView = (beforeDom?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
      const sourceBefore = beforeContainer?.slots.find(slot => slot.slot === openStep.sourceSlot && slot.state === 'filled' && slot.reveal === 'open');
      if (!beforeBag || !beforeContainer || !beforeBagView || !sourceBefore) throw new Error('oracle-invalid: pickup-baseline-snapshot-unavailable');
      if (sourceBefore.label !== result.bagPrecondition?.source?.label)
        throw new Error('biz-fail: full-bag-source-label-changed-before-pickup');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const productItem = resolveUniqueVisibleItem(catalog.items, sourceBefore.label);
      if (!productItem.ok || productItem.item.id !== result.bagPrecondition.productItemIdByUniqueName)
        throw new Error('oracle-invalid: visible-label-product-mapping-changed');
      const baseline = {bag: slotSnapshot(beforeBag), used: beforeBagView.used, capacity: beforeBagView.capacity,
        source: {slot: sourceBefore.slot, kind: sourceBefore.kind, state: sourceBefore.state, label: sourceBefore.label, count: sourceBefore.count},
        toasts: [...(beforeDom.toasts ?? [])]};
      let tap = null, attempts = 0;
      let afterDom = null, afterBag = null, afterContainer = null, afterBagView = null;
      let unchanged = false, newToast = null, sourceAfter = null;
      for (let round = 0; round < 3; round += 1) {
        attempts = round + 1;
        const roundDom = round === 0 ? beforeDom : await runtime.readSceneDom().catch(() => beforeDom);
        const roundSlot = findGrid(roundDom, 'container')?.slots.find(
          slot => slot.slot === sourceBefore.slot && slot.state === 'filled' && slot.reveal === 'open') ?? sourceBefore;
        tap = await doubleTapSlot(runtime, roundDom, roundSlot);
        const roundDeadline = Date.now() + 2400;
        do {
          afterDom = await runtime.readSceneDom().catch(() => null);
          afterBag = findGrid(afterDom, 'bag');
          afterContainer = findGrid(afterDom, 'container');
          afterBagView = (afterDom?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
          sourceAfter = afterContainer?.slots.find(slot => slot.slot === sourceBefore.slot) ?? null;
          unchanged = Boolean(afterBag && afterBagView && sourceAfter
            && beforeBagView.used === afterBagView.used && beforeBagView.capacity === afterBagView.capacity
            && JSON.stringify(baseline.bag) === JSON.stringify(slotSnapshot(afterBag))
            && sourceAfter.state === sourceBefore.state && sourceAfter.label === sourceBefore.label && sourceAfter.count === sourceBefore.count);
          newToast = (afterDom?.toasts ?? []).find(text => !baseline.toasts.includes(text)) ?? null;
          if (unchanged && newToast) break;
          await SLEEP(120);
        } while (Date.now() < roundDeadline);
        if (unchanged && newToast) break;
      }
      result.pickupAttempt = {tap, attempts, unchanged, newToast: Boolean(newToast), toastTextObserved: newToast,
        afterToasts: [...(afterDom?.toasts ?? [])],
        bagBefore: baseline, bagAfter: afterBag && afterBagView ? {used: afterBagView.used, capacity: afterBagView.capacity, slots: slotSnapshot(afterBag)} : null,
        sourceBefore: baseline.source, sourceAfter: sourceAfter ? {slot: sourceAfter.slot, state: sourceAfter.state,
          label: sourceAfter.label, count: sourceAfter.count} : null,
        productItemIdByUniqueName: productItem.item.id,
        itemIdReturnedByQaDom: Object.prototype.hasOwnProperty.call(sourceBefore, 'itemId'),
        identityMode: 'unique-product-name-and-unchanged-visible-snapshot'};
      if (!unchanged || !newToast) throw new Error('biz-fail: full-bag-visible-invariant-or-toast-not-observed');
      runtime.setGate('pickupBlocked', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'attempt-full-bag-pickup', status: 'executed',
        bagUnchanged: true, sourceUnchanged: true, newToast: true});
      await runtime.takeScreenshot('01-full-bag-pickup-attempt.png', 'S4:满包拾取尝试后的界面状态',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      runtime.setGate('itemIdentity', 'verified');
      return result.pickupAttempt;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    runtime.registerCleanupHook(async () => {
      const removed = [];
      // 1. GM clear bag filler items first while still in current identity.
      if (gm.fillerGranted > 0 && gm.filler?.id) {
        const ack = await runtime.adminSim('REMOVE_ITEM', {item_id: gm.filler.id, count: gm.fillerGranted});
        removed.push({id: gm.filler.id, count: gm.fillerGranted, ok: ack?.ok === true, reason: ack?.reason ?? null});
        if (ack?.ok !== true) {
          result.fullBagCleanup = {removed, fillerBefore: gm.fillerBefore, identityRestored: null};
          return {ok: false, reason: ack?.reason ?? 'bag-filler-remove-failed', removed};
        }
      }
      // 2. Switch back to civilian (tourist) to restore account baseline state.
      let identityRestored = {ok: true, already: true};
      try {
        const st = await runtime.readStatus().catch(() => null);
        if (st?.player?.identity === 'criminal') {
          const back = await runtime.setIdentity('civilian');
          const waited = await runtime.waitIdentity('civilian', {timeoutMs: 8000}).catch(() => ({ok: false}));
          identityRestored = {ok: back?.ok === true && waited?.ok === true, already: false,
            reason: back?.reason ?? (waited?.ok ? null : 'civilian-restore-timeout')};
        }
      } catch (err) {
        identityRestored = {ok: false, already: false, reason: String(err?.message ?? err)};
      }
      result.fullBagCleanup = {removed, fillerBefore: gm.fillerBefore, identityRestored};
      return {ok: identityRestored.ok === true, removed, identityRestored};
    });
    await runtime.finalize();
  }
});
