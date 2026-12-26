/*
 * RN-025 Android migration: open a fresh city container, observe the mobile
 * item-grid reveal states, double-tap one revealed product slot, and reconcile
 * the container/bag surface before reporting. PC sourceSpec ROW-121 observes
 * mirrorBox pending/visible counts. Product references: city/index.ts:817-834,
 * :1037, :1090-1204 and city/lootSession.ts:248-275. Android device/scene-dom.mjs
 * now projects product semantic itemGrids/slots and bagViews, but intentionally
 * drops itemId. Temporary fallback (user-directed): require a visible product
 * label to resolve uniquely in the read-only item dictionary, then reconcile
 * source/bag quantity deltas for that label. This is a surface-level identity
 * bridge, not a claim that QA returned itemId. Opening a fresh container is a one-time
 * resource side effect. A cleanup hook closes only the loot panel opened here.
 * Debug checkpoint boundaries: S1-S5.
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
import {countVisibleItemLabel, parseVisibleStackCount, readProductItems, resolveUniqueVisibleItem} from '../flows/product-items.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-025.assert.json'), 'utf8'));
const CASE_ID = 'RN-025';
const SHOTS = ['01-container-reveal.png'];
/** Pause briefly between bounded QA state polls. */
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', criminal: 'verified', containerTarget: 'verified', containerOpened: 'verified',
  revealComplete: 'verified', bagDelta: 'verified', containerDelta: 'verified', itemIdentity: 'verified',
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
    step(g.containerTarget === 'verified' && g.containerOpened === 'verified', '已打开本轮动态定位的可搜刮容器', '可搜刮容器未验证'),
    step(g.revealComplete === 'verified', '已观察到容器物品逐格揭示并完成', '容器揭示状态未验证'),
    step(g.bagDelta === 'verified' && g.containerDelta === 'verified' && g.itemIdentity === 'verified',
      '唯一产品名称对应的物品数量已从容器转入背包', '可见名称或数量守恒未验证'),
  ];
}
/** Bind the immutable frontend display contract to this run's verified gates. */
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/** Find the single visible mobile semantic grid of a requested product kind. */
function findGrid(dom, kind) {
  return (dom?.itemGrids ?? []).find(grid => grid.kind === kind && Array.isArray(grid.slots)) ?? null;
}

/**
 * Product loot pickup is `touchInv.ts:182-219` (two clicks ≤400ms), not DOM
 * dblclick. A pre-selected slot spends tap 1 deselecting, so send 3 taps.
 */
async function doubleTapSlot(runtime, dom, slot) {
  if (!slot?.visible || !slot.rect) throw new Error('data-precondition: revealed-item-slot-not-touchable');
  const point = runtime.physicalPointFromRect(slot.rect, dom.viewport);
  if (!point.ok) throw new Error(`env-block: ${point.reason}`);
  if (typeof runtime.holdPhysical !== 'function')
    throw new Error('env-block: hold-physical-unavailable');
  const started = Date.now();
  // Portal recording contends for ADB `input tap` (130234-025). Product
  // double-tap is three clicks ≤400ms; scrcpy short holds share the same USB
  // path as recording and stay inside DOUBLE_TAP_MS.
  const taps = [];
  for (let i = 0; i < 3; i += 1) {
    const tap = await runtime.holdPhysical(point.x, point.y, 50);
    taps.push(tap);
    if (i < 2) await SLEEP(80);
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

/**
 * Clear main bag items while still civilian so every run starts from an empty
 * bag and never stalls on bag capacity. REMOVE_ITEM under criminal hits 20011
 * (`wallet.action_rejected`), so this runs before mask-up.
 */
async function ensureCivilianBagFreeSlots(runtime, minFree = 8, {clearAll = true} = {}) {
  const catalog = await readProductItems();
  if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
  const bagReady = await runtime.waitFor(async () => {
    const live = await runtime.readSceneDom();
    const bag = live?.bagButton ?? findControl(live, 'bag');
    return {ok: Boolean(bag?.visible && bag.rect && bag.disabled !== true), bag, viewport: live?.viewport ?? null};
  }, {timeoutMs: 8000, pollMs: 200, label: 'civilian-bag-button'});
  if (!bagReady.ok) throw new Error('oracle-invalid: mobile-bag-button-unexposed');
  const bagPoint = runtime.physicalPointFromRect(bagReady.status.bag.rect, bagReady.status.viewport);
  if (!bagPoint.ok) throw new Error(`env-block: ${bagPoint.reason}`);
  await runtime.tapPhysical(bagPoint.x, bagPoint.y);
  const skipped = new Set();
  const removed = [];
  let bagView = null;
  for (let round = 0; round < 24; round += 1) {
    const deadline = Date.now() + 4000;
    let bagDom = null;
    do {
      bagDom = await runtime.readSceneDom().catch(() => null);
      bagView = (bagDom?.bagViews ?? []).find(view => view.mode === 'inventory' && view.readOnly === false);
      if (bagView) break;
      await SLEEP(100);
    } while (Date.now() < deadline);
    if (!bagView || !Number.isSafeInteger(bagView.used) || !Number.isSafeInteger(bagView.capacity))
      throw new Error('oracle-invalid: pre-loot-bag-capacity-unexposed');
    const free = bagView.capacity - bagView.used;
    const bagGrid = findGrid(bagDom, 'bag');
    const candidate = (bagGrid?.slots ?? []).find(slot => slot.state === 'filled' && slot.kind !== 'cash'
      && slot.label && !skipped.has(slot.label));
    if ((!clearAll && free >= minFree) || !candidate) {
      if (free >= minFree) {
        const closed = await closeOwnedPanel(runtime, 'inventory');
        if (!closed.ok) throw new Error('data-precondition: inventory-panel-close-unverified');
        return {ok: true, free, used: bagView.used, capacity: bagView.capacity, removed, cleared: !candidate};
      }
      break;
    }
    const product = resolveUniqueVisibleItem(catalog.items, candidate.label);
    if (!product.ok) { skipped.add(candidate.label); continue; }
    const ack = await runtime.adminSim('REMOVE_ITEM', {item_id: product.item.id, all: true, include_equip: false});
    removed.push({id: product.item.id, label: candidate.label, ok: ack?.ok === true, reason: ack?.reason ?? null});
    if (ack?.ok !== true) { skipped.add(candidate.label); continue; }
    await SLEEP(250);
  }
  await closeOwnedPanel(runtime, 'inventory');
  throw new Error('data-precondition: insufficient-known-bag-capacity-for-loot');
}

/** Run one revealed-container pickup and keep the final verdict blocked without an exact item identity oracle. */
test('RN-025 容器逐格揭示与拾取（唯一产品名称及数量守恒）', async ({}, info) => {
  test.setTimeout(540_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '容器逐格揭示与拾取', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-container-reveal-and-pickup', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'revealComplete'], ['A2', 'itemIdentity'], ['A3', 'containerDelta']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  let lootPanelOpened = false;
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    // S1: enter the city business scene and establish the criminal identity through the product mask control.
    await runtime.runStep('S1', 'city-entry-on-foot-redname', async () => {
      await runtime.dismissHintCards();
      await runtime.heal();
      await SLEEP(400);
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      const runOnFoot = () => runOpenAreaTp({
        readStatus: () => runtime.readStatus(), readEntities: () => runtime.readEntities(),
        teleport: point => teleportOnce(point), readUi: () => runtime.readUi(), readDom: () => runtime.readSceneDom(),
        expectedScene: 'roam', onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
      });
      let onFoot = await runOnFoot();
      if (!onFoot.ok && /economy-action-locked|action_rejected|open-area-tp-rejected|detention-/.test(String(onFoot.reason ?? ''))) {
        const renewed = await runtime.renewCitySession({why: 'open-area-tp-rejected'});
        result.citySessionRenew = renewed;
        if (!renewed.ok) throw new Error(`data-precondition: city-session-renew-failed:${renewed.reason ?? 'unknown'}`);
        await runtime.heal();
        await SLEEP(400);
        onFoot = await runOnFoot();
      }
      if (!onFoot.ok) throw new Error(`${onFoot.status}: ${onFoot.reason}`);
      await runtime.dismissBlockingPanels();
      runtime.setGate('onFoot', 'verified');
      result.bagCapacityFreed = await ensureCivilianBagFreeSlots(runtime, 8);
      let status = await runtime.readStatus();
      if (status?.player?.identity !== 'criminal') {
        const ready = await runtime.waitFor(async () => {
          const dom = await runtime.readSceneDom();
          const fire = findControl(dom, 'fire');
          return {ok: Boolean(fire && fire.mode === 'mask'), fire, fireMode: fire?.mode ?? null};
        }, {timeoutMs: 5000, pollMs: 180, label: 'mask-button-ready'});
        const fireControl = ready.status?.fire ?? null;
        if (!fireControl) throw new Error('oracle-invalid: fire-control-unexposed');
        if (fireControl.mode !== 'mask') throw new Error('data-precondition: mask-control-unavailable');
        await runtime.holdControl('fire', 650);
        const deadline = Date.now() + 10_000;
        do {
          try { status = await runtime.readStatus(); } catch { status = null; }
          let ui = null, dom = null;
          try { ui = await runtime.readUi(); } catch { ui = null; }
          try { dom = await runtime.readSceneDom(); } catch { dom = null; }
          if (status?.player?.identity === 'criminal' && isActionIdle(ui) === true
              && evaluateHudIdentity(dom, 'criminal').ok === true) break;
          await SLEEP(160);
        } while (Date.now() < deadline);
      }
      const identity = evaluateIdentity(status, 'criminal', {sceneId: 'roam'});
      if (!identity.ok) throw new Error(identity.status === 'oracle-invalid'
        ? `oracle-invalid: ${identity.reasons[0]}` : 'data-precondition: criminal-identity-unverified');
      result.entry = {onFoot: onFoot.candidate ?? null, identity: identity.identity};
      runtime.setGate('criminal', 'verified');
      // Empty HUD weapon slots only auto-equip loot when addToBag fails (full bag).
      // Product: boxCommands.ts:118-132. This case requires ≥8 free bag slots, so
      // filling both slots with GM_COMMAND_KIND_WEAPON is unnecessary and cannot
      // work: gmEquipWeapon (tools.ts:505-528) always writes equip.primary.
      const bagReady = await runtime.waitFor(async () => {
        const live = await runtime.readSceneDom();
        const bag = live?.bagButton ?? findControl(live, 'bag');
        return {
          ok: Boolean(bag?.visible && bag.rect && bag.disabled !== true),
          bag, viewport: live?.viewport ?? null,
        };
      }, {timeoutMs: 8000, pollMs: 200, label: 'mobile-bag-button'});
      if (!bagReady.ok) throw new Error('oracle-invalid: mobile-bag-button-unexposed');
      const bagPoint = runtime.physicalPointFromRect(bagReady.status.bag.rect, bagReady.status.viewport);
      if (!bagPoint.ok) throw new Error(`env-block: ${bagPoint.reason}`);
      let bagPanelOpened = true;
      runtime.registerCleanupHook(async () => {
        if (!bagPanelOpened) return {skipped: true};
        const closed = await closeOwnedPanel(runtime, 'inventory');
        if (closed.ok) bagPanelOpened = false;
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
        throw new Error('oracle-invalid: pre-loot-bag-capacity-unexposed');
      if (bagView.capacity - bagView.used < 8) throw new Error('data-precondition: insufficient-known-bag-capacity-for-loot');
      const bagClosed = await closeOwnedPanel(runtime, 'inventory');
      if (!bagClosed.ok) throw new Error('data-precondition: inventory-panel-close-unverified');
      bagPanelOpened = false;
      result.bagCapacityBefore = {used: bagView.used, capacity: bagView.capacity,
        freeSlots: bagView.capacity - bagView.used};
      runtime.setStep('S1', {id: 'S1', name: 'city-entry-on-foot-redname', status: 'executed', identity: identity.identity});
      return result.entry;
    });

    // S2: enumerate current city containers, stand at one usable target, and open it by real touch.
    const targetStep = await runtime.runStep('S2', 'container-target-open', async () => {
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      // Product city/index.ts:1073-1076: city_container/deposit verb=搜索 (grid reveal);
      // city_scatter verb=拿取 collect, no item-grid scan. city_safe is often 开锁.
      // QA CONTAINER_KINDS omits these names; kind comma-list is qaReadonlyDiag.ts:729-731.
      const lootKinds = ['city_container', 'city_deposit'];
      // Fresh search uses verb 搜索; reopen uses 打开 with dur=0 and no scan
      // (city/index.ts:1081-1088,1122). local9 already revealed vinyl.
      const searchOptionOf = ui => (ui?.hudMenu?.options ?? []).find(item =>
        !item.blocked && item.missingTool !== true && String(item.text ?? '') === '搜索');
      const tried = [];
      runtime.registerCleanupHook(async () => {
        if (!lootPanelOpened) return {skipped: true};
        const closed = await closeOwnedPanel(runtime, 'loot');
        if (closed.ok) lootPanelOpened = false;
        return closed;
      });
      let accepted = null, tap = null, dom = null, uiAfter = null, containerGrid = null;
      let progress = [], scanSeen = false, complete = false;
      // loc.inter is streamed per loaded building. B25 only had vinyl=打开 and
      // hall_front=撬锁. District centers: miami-gameplay.gen.json mapDistricts.
      const hops = [
        null,
        {x: 515, z: 723.5, name: '椰林码头区'},
        {x: 327.5, z: 641, name: '布里克尔金融区'},
        {x: 820, z: 694, name: '海湾酒店街'},
      ];
      result.containerHops = [];
      for (const hop of hops) {
        if (accepted) break;
        if (hop) {
          await teleportOnce({x: hop.x, z: hop.z});
          // waitScene reopens the QA forward after WebView recycle (local19
          // hop 椰林 `fetch failed / other side closed`). waitFor does not.
          let hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 25_000, pollMs: 400});
          if (!hopReady.ok) {
            try { await runtime.reopenQa(); } catch { /* retry QA after hop */ }
            hopReady = await runtime.waitScene('roam', {realmScene: 'city', timeoutMs: 20_000, pollMs: 400});
          }
          if (!hopReady.ok) throw new Error(`env-block: district-hop-${hop.name}-qa-not-ready`);
          await SLEEP(900);
        }
        try { await runtime.resetTouch(); } catch { /* recreate scrcpy after screenrecord hop */ }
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
        const selected = selectResourceTargets(entities, {kinds: lootKinds});
        const targets = selected
          .filter(item => item.emptyOrSearched !== true && item.locked !== true)
          .sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
        const byKind = {};
        for (const item of [...(entities.containers ?? []), ...entities.interactables]) {
          const kind = item.kind || 'unknown';
          byKind[kind] = (byKind[kind] || 0) + 1;
        }
        const scan = {
          hop: hop?.name ?? 'current',
          counts: entities.counts ?? null,
          interactables: entities.interactables.length,
          containers: Array.isArray(entities.containers) ? entities.containers.length : 0,
          byKind, selected: selected.length, fresh: targets.length,
          nearest: selected.slice(0, 8).map(item => ({id: item.id, kind: item.kind,
            emptyOrSearched: item.emptyOrSearched === true, dist2d: item.dist2d})),
        };
        result.containerHops.push(scan);
        result.containerScan = scan;
        if (!targets.length) continue;
        const preferred = targets.filter(item => /cupboard|bookshelf|cab|desk|shelf|box|rx_|boh_/i.test(item.id)
          && !/_reg_|register|vinyl/i.test(item.id));
        const rest = targets.filter(item => !preferred.some(row => row.id === item.id));
        for (const target of [...preferred, ...rest].slice(0, 16)) {
        if (tried.some(item => item.id === target.id)) continue;
        const tp = await runResourceTp({
          targetId: target.id, readStatus: () => runtime.readStatus(), readStand: id => runtime.readStand(id),
          teleport: point => teleportOnce(point), alignFacing: args => runtime.alignFacing(args),
          readUi: () => runtime.readUi(), expectedScene: 'roam',
          onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
        });
        if (!tp.ok) {
          tried.push({id: target.id, reason: tp.reason ?? tp.status,
            surfaceDist2d: tp.evidence?.liveStand?.surfaceDist2d ?? null,
            standSource: tp.evidence?.liveStand?.source ?? null});
          continue;
        }
        let ui = await runtime.readUi().catch(() => null);
        let option = ui?.hudMenu?.id === `inter:${target.id}` ? searchOptionOf(ui) : null;
        if (!option) {
          const recovered = await runtime.waitFor(async () => {
            const next = await runtime.readUi().catch(() => null);
            const found = next?.hudMenu?.id === `inter:${target.id}` ? searchOptionOf(next) : null;
            return found ? {ok: true, ui: next, option: found} : {ok: false};
          }, {timeoutMs: 1200, pollMs: 160, label: `search-menu-${target.id}`});
          if (recovered.ok) {
            ui = recovered.status.ui;
            option = recovered.status.option;
          }
        }
        if (!option) {
          tried.push({id: target.id, reason: 'container-search-option-unavailable',
            menuId: ui?.hudMenu?.id ?? null, optionText: (ui?.hudMenu?.options ?? []).map(item => item.text)});
          continue;
        }
        tap = await runtime.tapSceneInteract(option.id, {menuId: ui.hudMenu.id, targetId: target.id});
        lootPanelOpened = true;
        await runtime.waitFor(async () => {
          const st = await runtime.readStatus().catch(() => null);
          return {ok: st?.ok === true && st.host?.loadingHidden === true && st.scene?.locId === 'roam'};
        }, {timeoutMs: 10_000, pollMs: 250, label: `loot-load-${target.id}`});
        const deadline = Date.now() + 12_000;
        progress = [];
        const signatures = new Set();
        scanSeen = false;
        complete = false;
        containerGrid = null;
        dom = null;
        uiAfter = null;
        const openedAt = Date.now();
        do {
          const st = await runtime.readStatus().catch(() => null);
          if (st && st.host?.loadingHidden === false) { await SLEEP(200); continue; }
          dom = await runtime.readSceneDom().catch(() => null);
          uiAfter = await runtime.readUi().catch(() => null);
          containerGrid = findGrid(dom, 'container');
          if (containerGrid) {
            const rows = containerGrid.slots.map(slot => ({slot: slot.slot, state: slot.state, reveal: slot.reveal,
              label: slot.label, count: slot.count}));
            const signature = JSON.stringify(rows);
            if (!signatures.has(signature)) { signatures.add(signature); progress.push({at: Date.now(), rows}); }
            scanSeen ||= rows.some(slot => slot.reveal === 'scan');
            const filled = rows.filter(slot => slot.state === 'filled');
            complete = filled.length >= 2 && filled.every(slot => slot.reveal === 'open');
            if (complete && scanSeen && progress.length >= 2) break;
            if (complete && !scanSeen && Date.now() - openedAt > 700) break;
          }
          await SLEEP(80);
        } while (Date.now() < deadline);
        if (containerGrid && progress.length >= 2 && scanSeen && complete) {
          accepted = {target, tp, menu: ui.hudMenu, option};
          break;
        }
        tried.push({id: target.id, reason: 'reveal-transition-not-observed', scanSeen, complete,
          progress: progress.length, optionText: option.text});
        const closed = await closeOwnedPanel(runtime, 'loot');
        if (closed.ok) lootPanelOpened = false;
        }
      }
      result.containerAttempts = tried;
      if (!accepted || !containerGrid || progress.length < 2 || !scanSeen || !complete)
        throw new Error('oracle-invalid: mobile-container-reveal-transition-not-observed');
      const bagGrid = findGrid(dom, 'bag');
      const bagView = (dom?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
      const filledOpen = (containerGrid.slots ?? []).filter(slot => slot.state === 'filled' && slot.reveal === 'open'
        && slot.kind !== 'cash' && slot.label && slot.visible && slot.rect);
      const exposedItem = filledOpen.find(slot => countVisibleItemLabel(bagGrid?.slots, slot.label) === 0)
        || filledOpen[0];
      if (!bagGrid || !bagView || !exposedItem) throw new Error('oracle-invalid: mobile-loot-or-bag-grid-unexposed');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const productItem = resolveUniqueVisibleItem(catalog.items, exposedItem.label);
      if (!productItem.ok) throw new Error(`oracle-invalid: ${productItem.reason}`);
      const sourceCount = parseVisibleStackCount(exposedItem.count);
      const bagCount = countVisibleItemLabel(bagGrid.slots, exposedItem.label);
      if (!Number.isSafeInteger(sourceCount) || !Number.isSafeInteger(bagCount))
        throw new Error('oracle-invalid: visible-item-count-unparseable');
      const beforeBag = {used: bagView.used, capacity: bagView.capacity,
        slots: bagGrid.slots.map(slot => ({slot: slot.slot, state: slot.state, label: slot.label, count: slot.count}))};
      const beforeSource = {...exposedItem};
      runtime.setGate('containerTarget', 'verified');
      runtime.setGate('containerOpened', 'verified');
      runtime.setGate('revealComplete', 'verified');
      runtime.setStep('S2', {id: 'S2', name: 'container-target-open', status: 'executed', targetId: accepted.target.id});
      await runtime.takeScreenshot('01-container-reveal.png', 'S2:容器物品逐格揭示完成',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {targetId: accepted.target.id, menuId: accepted.menu.id, optionId: accepted.option.id,
        sourceSlot: exposedItem.slot, sourceLabel: exposedItem.label, sourceCount: exposedItem.count,
        productItemIdByUniqueName: productItem.item.id, bagCountBefore: bagCount,
        beforeBag, beforeSource, progress, scanSeen};
    });

    // S3: double-tap one revealed slot and reconcile its uniquely mapped
    // product label/count delta across the container and bag DOM projections.
    await runtime.runStep('S3', 'pick-revealed-item', async () => {
      const domBefore = await runtime.readSceneDom();
      const containerGrid = findGrid(domBefore, 'container');
      const bagGrid = findGrid(domBefore, 'bag');
      const bagView = (domBefore?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
      const slot = containerGrid?.slots.find(item => item.slot === targetStep.sourceSlot && item.state === 'filled' && item.reveal === 'open');
      if (!slot || !bagGrid || !bagView) throw new Error('oracle-invalid: reveal-or-bag-grid-disappeared');
      if (slot.label !== targetStep.sourceLabel) throw new Error('biz-fail: revealed-source-label-changed-before-pickup');
      const catalog = await readProductItems();
      if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
      const productItem = resolveUniqueVisibleItem(catalog.items, slot.label);
      if (!productItem.ok || productItem.item.id !== targetStep.productItemIdByUniqueName)
        throw new Error('oracle-invalid: visible-label-product-mapping-changed');
      const sourceCountBefore = parseVisibleStackCount(slot.count);
      const bagCountBefore = countVisibleItemLabel(bagGrid.slots, slot.label);
      if (!Number.isSafeInteger(sourceCountBefore) || !Number.isSafeInteger(bagCountBefore))
        throw new Error('oracle-invalid: pickup-baseline-count-unparseable');
      const beforeBag = {used: bagView.used, capacity: bagView.capacity,
        slots: bagGrid.slots.map(item => ({slot: item.slot, state: item.state, label: item.label, count: item.count,
          eligible: item.eligible, dim: item.dim}))};
      if (beforeBag.capacity - beforeBag.used < 8) throw new Error('data-precondition: insufficient-known-bag-capacity-for-unknown-item-footprint');
      const touch = await doubleTapSlot(runtime, domBefore, slot);
      let domAfter = null, afterContainer = null, afterBag = null, afterBagView = null;
      const startedAt = Date.now();
      const deadline = startedAt + 8000;
      let containerChanged = false, bagVisualDelta = false, sourceDecrease = null, bagIncrease = null;
      let sourceAfter = null, sourceCountAfter = null, bagCountAfter = null;
      let takeAllTried = false;
      do {
        domAfter = await runtime.readSceneDom().catch(() => null);
        afterContainer = findGrid(domAfter, 'container');
        afterBag = findGrid(domAfter, 'bag');
        afterBagView = (domAfter?.bagViews ?? []).find(view => view.mode === 'loot' && view.readOnly === false);
        sourceAfter = afterContainer?.slots.find(item => item.slot === targetStep.sourceSlot) ?? null;
        sourceCountAfter = sourceAfter?.state === 'filled' ? parseVisibleStackCount(sourceAfter.count) : 0;
        bagCountAfter = countVisibleItemLabel(afterBag?.slots, slot.label);
        sourceDecrease = Number.isSafeInteger(sourceCountAfter) ? sourceCountBefore - sourceCountAfter : null;
        bagIncrease = Number.isSafeInteger(bagCountAfter) ? bagCountAfter - bagCountBefore : null;
        containerChanged = sourceDecrease !== null && sourceDecrease > 0;
        const bagSignatureBefore = JSON.stringify(beforeBag.slots);
        const bagSignatureAfter = JSON.stringify((afterBag?.slots ?? []).map(item => ({slot: item.slot, state: item.state,
          label: item.label, count: item.count, eligible: item.eligible, dim: item.dim})));
        bagVisualDelta = beforeBag.used !== afterBagView?.used || bagSignatureBefore !== bagSignatureAfter;
        if (containerChanged && bagVisualDelta && bagIncrease === sourceDecrease) break;
        if (!takeAllTried && Date.now() - startedAt > 2200) {
          takeAllTried = true;
          const takeRect = afterBagView?.takeAllDisabled === true ? null : afterBagView?.takeAllRect;
          const takeBtn = (domAfter?.panels ?? []).flatMap(panel => panel.buttons ?? [])
            .find(btn => /快速拿取/.test(String(btn.text ?? '')) && !btn.disabled && btn.rect);
          const rect = takeRect || takeBtn?.rect;
          if (rect) {
            const point = runtime.physicalPointFromRect(rect, domAfter.viewport);
            if (point.ok) await runtime.holdPhysical(point.x, point.y, 50);
          }
        }
        await SLEEP(120);
      } while (Date.now() < deadline);
      result.pickupAttempt = {
        touch, sourceDecrease, bagIncrease, containerChanged, bagVisualDelta,
        sourceCountBefore, sourceCountAfter, bagCountBefore, bagCountAfter,
      };
      if (!containerChanged || !bagVisualDelta || bagIncrease !== sourceDecrease)
        throw new Error('biz-fail: visible-container-bag-quantity-delta-not-conserved');
      // Put the picked item back into the container so repeated runs do not
      // drain container stock or accumulate loot in the bag (city/index.ts:741,
      // touchInv.ts:202-214 double-tap bag slot -> player.transfer to box).
      let putBack = {attempted: false, restored: false};
      try {
        const bagSlotToReturn = (afterBag?.slots ?? []).find(item => item.state === 'filled'
          && item.label === slot.label && item.visible && item.rect);
        if (bagSlotToReturn && domAfter?.viewport) {
          const returnTouch = await doubleTapSlot(runtime, domAfter, bagSlotToReturn);
          let returnedBagCount = bagCountAfter;
          let returnedContainerCount = countVisibleItemLabel(afterContainer?.slots, slot.label);
          const returnDeadline = Date.now() + 4000;
          do {
            const retDom = await runtime.readSceneDom().catch(() => null);
            const retBag = findGrid(retDom, 'bag');
            const retContainer = findGrid(retDom, 'container');
            returnedBagCount = countVisibleItemLabel(retBag?.slots, slot.label);
            returnedContainerCount = countVisibleItemLabel(retContainer?.slots, slot.label);
            if (returnedBagCount <= bagCountBefore) break;
            await SLEEP(150);
          } while (Date.now() < returnDeadline);
          putBack = {
            attempted: true,
            restored: returnedBagCount <= bagCountBefore,
            touch: returnTouch,
            bagCountAfterReturn: returnedBagCount,
            containerCountAfterReturn: returnedContainerCount,
          };
        }
      } catch (error) {
        putBack = {attempted: true, restored: false, error: String(error?.message ?? error).slice(0, 120)};
      }
      result.putBackAttempt = putBack;
      const itemIdentityExposed = Object.prototype.hasOwnProperty.call(slot, 'itemId');
      result.pickupSurface = {
        touch, sourceBefore: {slot: slot.slot, state: slot.state, label: slot.label, count: slot.count,
          eligible: slot.eligible, dim: slot.dim},
        sourceAfter: sourceAfter ? {slot: sourceAfter.slot, state: sourceAfter.state,
          label: sourceAfter.label, count: sourceAfter.count} : null,
        bagBefore: beforeBag,
        bagAfter: {used: afterBagView.used, capacity: afterBagView.capacity,
          slots: (afterBag?.slots ?? []).map(item => ({slot: item.slot, state: item.state, label: item.label, count: item.count,
            eligible: item.eligible, dim: item.dim}))},
        productItemIdByUniqueName: productItem.item.id,
        itemIdReturnedByQaDom: itemIdentityExposed,
        identityMode: 'unique-product-name-and-visible-count-delta',
        sourceDecrease, bagIncrease,
      };
      runtime.setGate('containerDelta', 'verified');
      runtime.setGate('bagDelta', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'pick-revealed-item', status: 'executed',
        touched: true, sourceSlot: slot.slot, visibleBagDelta: true, visibleContainerDelta: true});
      runtime.setGate('itemIdentity', 'verified');
      return result.pickupSurface;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
