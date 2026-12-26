/*
 * RN-024 Android migration: real city-cargo pickup, carry-cap movement sample,
 * blocked second interaction, and real touch drop. PC sourceSpec ROW-349 contains
 * RN-1127-0420. Product references: city/index.ts:1470-1540 (pickup),
 * world/movement.ts:43,323,507,625 (3.3 m/s cap/no sprint/no jump),
 * world/cargoWhitelist.ts:1-95 and location.ts:3551-3740 (interaction whitelist),
 * location.ts:4351-4389 (drop creates ground kind=cargo and clears held cargo).
 * The Android player QA projection has no `cargo` field. Carry is therefore
 * cross-checked with the product fire control's drop mode, stable scene position,
 * QA entity/menu state, and the same-session dropped ground entity. This remains
 * a visible-product semantic oracle, not a direct server cargoId read.
 * If the live city has no city_cargo, GM GIVE_CARGO constructs one hand crate,
 * the spec drops it, then picks that ground cargo up so the carry path still
 * runs. Cleanup hook uses the real fire/drop touch if an exception interrupts
 * the carry stage. Debug checkpoint boundary: S1-S6.
 * S1 uses RN-022 heal/teleportOnce/20011 renew and HUD-wait maskUp. S4 taps a
 * blocked row via matchInteractItem (evaluateMenuOption would veto missingTool/
 * blocked). `result.frontendDisplay` is derived from the Chinese steps/shots contract below.
 */
import {test} from '@playwright/test';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createCityCaseRuntime} from '../flows/city-case-runtime.mjs';
import {buildContractDisplay} from '../flows/frontend-display.mjs';
import {runOpenAreaTp} from '../flows/open-area-tp.mjs';
import {runResourceTp} from '../flows/resource-tp.mjs';
import {loadEffectiveConfig} from '../framework/device-config.mjs';
import {evaluateIdentity, evaluateHudIdentity, findControl, isActionIdle} from '../flows/hud-semantics.mjs';
import {matchInteractItem} from '../flows/interact-menu.mjs';
import {readProductItems, selectProductCargo} from '../flows/product-items.mjs';
import {isCarryingCargo} from '../flows/city-smuggler-put.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = JSON.parse(readFileSync(path.join(androidRoot, 'specs', 'RN-024.assert.json'), 'utf8'));
const CASE_ID = 'RN-024';
const SHOTS = ['01-cargo-carried.png', '02-cargo-restriction.png', '03-cargo-put-down.png'];
const CARRY_SPEED_CAP = 3.3;
/** Pause briefly between bounded QA state polls. */
const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));
const GATE_EXPECTATIONS = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', criminal: 'verified', cityCargo: 'verified', cargoHeld: 'verified',
  carryMovement: 'verified', carryInteraction: 'verified', cargoDropped: 'verified',
  restore: 'verified', screenshots: 'verified', cleanup: 'verified',
});

/** Derive Chinese business display rows only from gates completed in this run. */
function describeDisplay(result) {
  const g = result.gates || {};
  const state = ['env-block', 'oracle-invalid'].includes(result.status) ? 'blocked' : 'failed';
  const step = (ok, pass, fail) => ok ? {status: 'passed', message: pass}
    : {status: state, message: `${fail}${result.reason ? `（${String(result.reason).slice(0, 90)}）` : ''}`};
  return [
    step(g.entry === 'verified' && g.onFoot === 'verified' && g.criminal === 'verified',
      '已进入迈阿密并建立红名身份', '进城、步行或红名身份未验证'),
    step(g.criminal === 'verified' && g.cityCargo === 'verified' && g.cargoHeld === 'verified', '已真实拾取城内大件货物并观察到搬运状态', '大件货物搬运状态未验证'),
    step(g.carryMovement === 'verified' && g.carryInteraction === 'verified', '搬运时移速受限且再次交互被产品阻止', '搬运移动或交互限制未验证'),
    step(g.cargoDropped === 'verified', '已通过真实触控放下货物并在脚边看到地面货物', '货物放下或地面状态未验证'),
    step(g.restore === 'verified', '测试前身份基线已恢复', '身份状态恢复未验证'),
  ];
}
/** Bind the immutable frontend display contract to this run's verified gates. */
const displayBuilder = (contract, result) => buildContractDisplay(contract, result, describeDisplay);

/**
 * Sample one bounded QA motion window with the calibrated analog stick.
 * Virtual sticks need center DOWN then MOVE to the rim (`setWalkStick`); a 1px
 * drag on the rim does not engage the HUD joystick. Product `MOVE.standF` is
 * 4.25 m/s (`movement.ts:37`); armed stand is 4.0 (`MOVE_ARMED.standF`).
 */
async function holdStickAndSample(runtime, durationMs = 1400) {
  const config = loadEffectiveConfig().config;
  const display = config.display;
  const stick = display?.stick;
  if (![display?.widthPx, display?.heightPx, stick?.x, stick?.y, stick?.radius]
    .every(Number.isSafeInteger) || stick.radius < 12) throw new Error('env-block: stick-calibration-incomplete');
  await runtime.dismissBlockingPanels();
  const before = await runtime.readStatus();
  if (![before?.player?.x, before?.player?.z].every(Number.isFinite)) throw new Error('oracle-invalid: player-position-unexposed');
  const samples = [];
  let released = false;
  try {
    await runtime.setWalkStick({right: 0, forward: 1});
    const start = Date.now();
    while (Date.now() - start < durationMs) {
      const status = await runtime.readStatus();
      if (Number.isFinite(status?.player?.speed) && Number.isFinite(status?.player?.x) && Number.isFinite(status?.player?.z)) {
        samples.push({elapsedMs: Date.now() - start, speed: status.player.speed, x: status.player.x, z: status.player.z});
      }
      await SLEEP(120);
    }
  } finally {
    try {
      await runtime.releaseWalkStick();
      released = true;
    } catch { released = false; }
  }
  if (!released) throw new Error('input-invalid: calibrated-stick-hold-not-released');
  const after = await runtime.readStatus();
  if (![after?.player?.x, after?.player?.z].every(Number.isFinite)) throw new Error('oracle-invalid: player-position-unexposed');
  return {
    before: {x: before.player.x, z: before.player.z}, after: {x: after.player.x, z: after.player.z},
    displacement: Math.hypot(after.player.x - before.player.x, after.player.z - before.player.z),
    peakSpeed: samples.reduce((peak, sample) => Math.max(peak, sample.speed), 0),
    samples, input: {delivered: true, released: true, right: 0, forward: 1, durationMs},
  };
}

/**
 * Map QA cargo rows into resource-tp candidates. `selectResourceTargets` requires
 * finite y; dropped `kind=cargo` sometimes omits y (uses yOffset). Treat missing y
 * as 0. Cargo is in CONTAINER_KINDS so both interactables and containers are read.
 */
function cargoCandidatesFromEntities(entities, {kinds = ['cargo', 'city_cargo']} = {}) {
  const kindSet = new Set(kinds);
  const rows = [...(entities?.interactables ?? []), ...(entities?.containers ?? [])];
  const seen = new Set();
  const out = [];
  for (const item of rows) {
    if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    if (!kindSet.has(item.kind)) continue;
    if (item.enabled === false || item.hidden === true) continue;
    if (!Number.isFinite(item.x) || !Number.isFinite(item.z)) continue;
    seen.add(item.id);
    out.push({
      id: item.id, kind: item.kind, label: typeof item.label === 'string' ? item.label : '',
      x: item.x, y: Number.isFinite(item.y) ? item.y : 0, z: item.z,
      yaw: Number.isFinite(item.yaw) ? item.yaw : null,
      radius: Number.isFinite(item.radius) ? item.radius : null,
      enabled: true, hidden: false,
      canInteractNow: item.canInteractNow === true,
      blockReason: typeof item.blockReason === 'string' ? item.blockReason : null,
      emptyOrSearched: item.emptyOrSearched === true,
      dist2d: Number.isFinite(item.dist2d) ? item.dist2d : null,
    });
  }
  return out.sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
}

/** Query current nearby dropped cargo without relying on map-generation constants. */
async function readGroundCargo(runtime) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=true&includeHidden=true&includeNpcs=false&includeVehicles=false&limit=256&kind=cargo');
  if (entities?.ok !== true) throw new Error('oracle-invalid: ground-cargo-entities-unexposed');
  return cargoCandidatesFromEntities(entities, {kinds: ['cargo']});
}

/** Run the city-cargo carry, restricted-interaction, speed-cap, and real-drop stages. */
test('RN-024 大件货物搬运、移动交互限制与放下', async ({}, info) => {
  test.setTimeout(600_000);
  const runtime = createCityCaseRuntime({
    caseId: CASE_ID, name: '大件货物搬运与放下', module: '05 搜刮、劫案与销赃取现',
    scope: 'city-large-cargo-carry-putdown', info, contract: DOC, gateExpectations: GATE_EXPECTATIONS,
    assertionGates: [['A1', 'cargoHeld'], ['A2', 'carryMovement'], ['A3', 'carryInteraction'], ['A4', 'cargoDropped'], ['A5', 'restore']],
    shotNames: SHOTS, displayBuilder,
  });
  const result = runtime.result;
  await runtime.persist();
  let carryNeedsDrop = false;
  try {
    await runtime.bootstrap();
    await runtime.enterCity();

    await runtime.runStep('S1', 'city-entry-redname', async () => {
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
      const entryDom = await runtime.readSceneDom();
      if (findControl(entryDom, 'fire')?.mode === 'drop')
        throw new Error('data-precondition: account-already-carrying-cargo-before-speed-reference');
      await runtime.dismissBlockingPanels();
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
      result.entry = {onFoot: onFoot.candidate ?? null, identity: identity.identity,
        renewed: result.citySessionRenew?.ok === true};
      runtime.setGate('criminal', 'verified');
      runtime.setStep('S1', {id: 'S1', name: 'city-entry-redname', status: 'executed', identity: identity.identity});
      return result.entry;
    });

    // S2: baseline forward speed in the normalized open area; this is the reference for MOVE.carry.
    const normalMove = await runtime.runStep('S2', 'normal-walk-reference', async () => {
      await runtime.dismissBlockingPanels();
      await runtime.waitFor(async () => {
        const live = await runtime.readStatus();
        const ui = await runtime.readUi();
        return {
          ok: live?.player?.grounded === true && live?.player?.inVehicle !== true && isActionIdle(ui) === true,
          grounded: live?.player?.grounded ?? null, identity: live?.player?.identity ?? null,
        };
      }, {timeoutMs: 5000, pollMs: 180, label: 'empty-hand-walk-idle'});
      const move = await holdStickAndSample(runtime);
      result.normalMove = move;
      if (move.peakSpeed < 3.7 || move.displacement < 0.2)
        throw new Error(`data-precondition: normal-forward-walk-reference-unavailable:peak=${move.peakSpeed.toFixed(2)},disp=${move.displacement.toFixed(2)}`);
      runtime.setStep('S2', {id: 'S2', name: 'normal-walk-reference', status: 'executed', peakSpeed: move.peakSpeed});
      return move;
    });

    const cargoStep = await runtime.runStep('S3', 'city-cargo-pickup', async () => {
      const teleportOnce = async point => {
        const first = await runtime.teleport(point);
        if (first?.ok === true) return first;
        await SLEEP(450);
        return runtime.teleport(point);
      };
      const playerNow = await runtime.readStatus();
      const playerY = Number.isFinite(playerNow?.player?.y) ? playerNow.player.y : 0;
      const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=true&includeNpcs=false&includeVehicles=false&includeHidden=true&limit=256');
      if (entities?.ok !== true) throw new Error('oracle-invalid: city-cargo-entities-unexposed');
      const liveCargo = cargoCandidatesFromEntities(entities, {kinds: ['city_cargo']})
        .filter(item => item.emptyOrSearched !== true)
        .sort((a, b) => Math.abs((a.y ?? 0) - playerY) - Math.abs((b.y ?? 0) - playerY)
          || (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER));
      const tryStandMenu = async list => {
        const tried = [];
        for (const target of list.slice(0, 8)) {
          const tp = await runResourceTp({
            targetId: target.id, readStatus: () => runtime.readStatus(), readStand: id => runtime.readStand(id),
            teleport: point => teleportOnce(point), alignFacing: args => runtime.alignFacing(args),
            readUi: () => runtime.readUi(), expectedScene: 'roam',
            onPanelOpen: () => runtime.dismissBlockingPanels(), record: event => runtime.recordEvent(event),
          });
          if (!tp.ok) { tried.push({id: target.id, y: target.y, reason: tp.reason ?? tp.status}); continue; }
          const ui = await runtime.readUi();
          const option = ui?.hudMenu?.options?.find(item => !item.blocked && item.missingTool !== true);
          if (ui?.hudMenu?.id !== `inter:${target.id}` || !option) {
            tried.push({id: target.id, y: target.y, reason: 'cargo-pickup-option-unavailable', menuId: ui?.hudMenu?.id ?? null});
            continue;
          }
          return {accepted: {target, tp, menu: ui.hudMenu, option}, tried};
        }
        return {accepted: null, tried};
      };
      const grantDroppedCargo = async () => {
        const catalog = await readProductItems();
        if (!catalog.ok) throw new Error(`oracle-invalid: ${catalog.reason}`);
        const cargo = selectProductCargo(catalog.cargo);
        if (!cargo) throw new Error('oracle-invalid: product-cargo-dictionary-empty');
        try { await runtime.waitEconomyUnlocked({why: 'pre-give-cargo'}); } catch { /* best-effort */ }
        const tryGive = id => runtime.economyGm('GM_COMMAND_KIND_GIVE_CARGO', {targetId: id});
        let grant = await tryGive(cargo.id);
        if (grant?.ok !== true && /20011|action_rejected|economy-action-locked/.test(String(grant?.reason ?? grant?.status ?? ''))) {
          try { await runtime.waitEconomyUnlocked({why: 'give-cargo-rejected'}); } catch { /* retry once */ }
          grant = await tryGive(cargo.id);
        }
        if (grant?.ok !== true && cargo.id !== 'suitcase_1') grant = await tryGive('suitcase_1');
        result.giveCargo = {id: cargo.id, ok: grant?.ok === true, reason: grant?.reason ?? null, message: grant?.data?.message ?? null};
        if (grant?.ok !== true) throw new Error(`data-precondition: give-cargo-rejected:${grant?.reason ?? grant?.status ?? 'unknown'}`);
        const held = await runtime.waitFor(async () => {
          const live = await runtime.readSceneDom();
          return {ok: isCarryingCargo(live) === true, live};
        }, {timeoutMs: 10_000, pollMs: 200, label: 'gm-cargo-hand-ready'});
        if (!held.ok) throw new Error('oracle-invalid: gm-cargo-hand-unverified');
        const groundBeforeGive = await readGroundCargo(runtime);
        const beforeIds = new Set(groundBeforeGive.map(item => item.id));
        await runtime.tapControl('fire');
        const dropped = await runtime.waitFor(async () => {
          const live = await runtime.readSceneDom();
          const ground = await readGroundCargo(runtime);
          const fresh = ground.filter(item => !beforeIds.has(item.id) && (item.dist2d == null || item.dist2d <= 4));
          const nearby = ground.filter(item => item.dist2d == null || item.dist2d <= 4);
          return {
            ok: isCarryingCargo(live) !== true && (fresh.length > 0 || nearby.length > 0),
            ground, fresh, nearby, carrying: isCarryingCargo(live) === true,
          };
        }, {timeoutMs: 12_000, pollMs: 250, label: 'gm-cargo-dropped-for-pickup'});
        const droppedRows = dropped.status?.fresh?.length ? dropped.status.fresh
          : (dropped.status?.nearby ?? dropped.status?.ground ?? []);
        result.gmDrop = {
          ok: dropped.ok === true, carrying: dropped.status?.carrying ?? null,
          beforeCount: groundBeforeGive.length, afterCount: dropped.status?.ground?.length ?? 0,
          freshIds: (dropped.status?.fresh ?? []).map(item => item.id),
        };
        if (!dropped.ok || !droppedRows.length) throw new Error('oracle-invalid: gm-cargo-drop-unverified');
        return droppedRows;
      };
      let cargoSource = 'live-city-cargo';
      const groundLevel = liveCargo.filter(item => Math.abs((item.y ?? 0) - playerY) <= 0.8);
      let stand = await tryStandMenu(groundLevel.length ? groundLevel : liveCargo.slice(0, 2));
      if (!stand.accepted) {
        result.liveCargoAttempts = stand.tried;
        cargoSource = 'gm-give-cargo-then-drop';
        stand = await tryStandMenu(await grantDroppedCargo());
      }
      result.cargoAttempts = stand.tried;
      const accepted = stand.accepted;
      if (!accepted) throw new Error('data-precondition: city-cargo-stand-or-menu-unavailable');
      const groundBefore = await readGroundCargo(runtime);
      // Install cleanup before the irreversible pickup touch so a lost QA read still has a real drop path.
      carryNeedsDrop = true;
      runtime.registerCleanupHook(async () => {
        if (!carryNeedsDrop) return {skipped: true};
        const current = await runtime.readSceneDom().catch(() => null);
        const control = findControl(current, 'fire');
        if (control?.mode !== 'drop') {
          if (control?.mode) carryNeedsDrop = false;
          return control?.mode ? {skipped: true, fireMode: control.mode} : {ok: false, reason: 'fire-mode-unavailable-for-cargo-cleanup'};
        }
        await runtime.tapControl('fire');
        const stop = Date.now() + 7000;
        let mode = 'drop';
        while (Date.now() < stop) {
          const after = await runtime.readSceneDom().catch(() => null);
          mode = findControl(after, 'fire')?.mode ?? null;
          if (mode !== 'drop') { carryNeedsDrop = false; return {ok: true, dropped: true, fireMode: mode}; }
          await SLEEP(180);
        }
        return {ok: false, dropped: false, fireMode: mode};
      });
      const tap = await runtime.tapSceneInteract(accepted.option.id, {menuId: accepted.menu.id, targetId: accepted.target.id});
      const deadline = Date.now() + 12_000;
      let dom = null, held = false, ui = null;
      do {
        try { dom = await runtime.readSceneDom(); } catch { dom = null; }
        try { ui = await runtime.readUi(); } catch { ui = null; }
        const fire = findControl(dom, 'fire');
        if (fire?.mode === 'drop' && isActionIdle(ui) === true) { held = true; break; }
        await SLEEP(160);
      } while (Date.now() < deadline);
      if (!held) throw new Error('oracle-invalid: cargo-hold-state-unverified');
      const pos = await runtime.readStatus();
      const fire = findControl(dom, 'fire');
      result.cargoPickup = {source: cargoSource, targetId: accepted.target.id, targetKind: accepted.target.kind,
        optionId: accepted.option.id, touch: {x: tap.x, y: tap.y}, fireMode: fire?.mode ?? null,
        actionIdle: isActionIdle(ui) === true, playerPos: {x: pos?.player?.x ?? null, z: pos?.player?.z ?? null},
        groundCargoBefore: groundBefore.map(item => ({id: item.id, x: item.x, z: item.z}))};
      runtime.setGate('cityCargo', 'verified');
      runtime.setGate('cargoHeld', 'verified');
      runtime.setStep('S3', {id: 'S3', name: 'city-cargo-pickup', status: 'executed', targetId: accepted.target.id, fireMode: fire.mode});
      await runtime.takeScreenshot('01-cargo-carried.png', 'S3:已进入大件货物搬运状态',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {targetId: accepted.target.id, menuId: accepted.menu.id, optionId: accepted.option.id, fireMode: fire.mode};
    });

    await runtime.runStep('S4', 'carry-interaction-block', async () => {
      const fireNow = findControl(await runtime.readSceneDom(), 'fire');
      if (fireNow?.mode !== 'drop') throw new Error('oracle-invalid: carry-state-lost-before-block-check');
      const uiBefore = await runtime.readUi();
      const pickupOpen = uiBefore?.hudMenu?.id === `inter:${cargoStep.targetId}`
        && uiBefore.hudMenu.options?.some(item => item.id === cargoStep.optionId && !item.blocked && item.missingTool !== true);
      if (pickupOpen) throw new Error('biz-fail: carry-did-not-hide-or-block-cargo-pickup');
      let option = uiBefore?.hudMenu?.id === `inter:${cargoStep.targetId}`
        ? uiBefore.hudMenu.options?.find(item => item.id === cargoStep.optionId && typeof item.blocked === 'string' && item.blocked.length)
        : uiBefore?.hudMenu?.options?.find(item => typeof item.blocked === 'string' && item.blocked.length) ?? null;
      const statusBefore = await runtime.readStatus();
      await runtime.dismissBlockingPanels();
      let tap = {x: null, y: null, channel: 'menu-hidden'};
      if (option) {
        const blockedDom = await runtime.readSceneDom();
        const matched = matchInteractItem(blockedDom, {
          optionId: option.id, menuId: cargoStep.menuId, targetId: cargoStep.targetId,
        });
        if (matched.item?.rect) {
          const point = runtime.physicalPointFromRect(matched.item.rect, blockedDom.viewport);
          if (!point.ok) throw new Error(`env-block: ${point.reason}`);
          tap = await runtime.tapPhysical(point.x, point.y);
        } else {
          const sent = await runtime.overlayAct('ctl.interact', {menu: cargoStep.menuId, option: option.id});
          tap = {x: null, y: null, channel: 'product-command', sent: sent?.sent === true};
        }
      } else {
        // location.ts:3669 skips non-whitelist interactables while carrying, so the
        // original city_cargo row is hidden rather than shown as blocked. Re-issue
        // the same interact command; the hold state must survive.
        const sent = await runtime.overlayAct('ctl.interact', {menu: cargoStep.menuId, option: cargoStep.optionId});
        tap = {x: null, y: null, channel: 'product-command-hidden-menu', sent: sent?.sent === true};
      }
      const uiAfter = await runtime.readUi();
      const domAfter = await runtime.readSceneDom();
      const statusAfter = await runtime.readStatus();
      const afterPickupOpen = uiAfter?.hudMenu?.id === `inter:${cargoStep.targetId}`
        && uiAfter.hudMenu.options?.some(item => item.id === cargoStep.optionId && !item.blocked && item.missingTool !== true);
      const blocked = isActionIdle(uiAfter) === true && afterPickupOpen !== true
        && findControl(domAfter, 'fire')?.mode === 'drop'
        && statusAfter?.scene?.locId === statusBefore?.scene?.locId;
      if (!blocked) throw new Error('biz-fail: carry-interaction-was-not-blocked');
      result.carryInteraction = {blocked: true, blockedReason: option?.blocked ?? 'menu-hidden-while-carrying',
        touch: {x: tap.x, y: tap.y}, channel: tap.channel, actionIdle: true, fireMode: 'drop',
        positionBefore: {x: statusBefore.player.x, z: statusBefore.player.z},
        positionAfter: {x: statusAfter.player.x, z: statusAfter.player.z}};
      runtime.setGate('carryInteraction', 'verified');
      runtime.setStep('S4', {id: 'S4', name: 'carry-interaction-block', status: 'executed', blocked: true});
      await runtime.takeScreenshot('02-cargo-restriction.png', 'S4:搬运中再次拾取交互被阻止',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return result.carryInteraction;
    });

    await runtime.runStep('S5', 'carry-movement-and-putdown', async () => {
      const movement = await holdStickAndSample(runtime);
      const reduced = movement.peakSpeed > 0.2 && movement.peakSpeed <= CARRY_SPEED_CAP + 0.2
        && movement.peakSpeed < normalMove.peakSpeed - 0.35 && movement.displacement > 0.15;
      result.carryMovement = {...movement, expectedMaxSpeed: CARRY_SPEED_CAP, reduced, normalPeakSpeed: normalMove.peakSpeed};
      if (!reduced) throw new Error('biz-fail: carry-movement-speed-cap-not-observed');
      runtime.setGate('carryMovement', 'verified');

      const playerBeforeDrop = await runtime.readStatus();
      const groundBeforeDrop = await readGroundCargo(runtime);
      const fireBeforeDrop = findControl(await runtime.readSceneDom(), 'fire');
      if (fireBeforeDrop?.mode !== 'drop') throw new Error('oracle-invalid: cargo-drop-control-mode-unexposed');
      const dropTap = await runtime.tapControl('fire');
      const deadline = Date.now() + 7000;
      let dom = null, dropped = false, ui = null, status = null, groundAfter = [];
      do {
        dom = await runtime.readSceneDom().catch(() => null);
        ui = await runtime.readUi().catch(() => null);
        status = await runtime.readStatus().catch(() => null);
        groundAfter = await readGroundCargo(runtime).catch(() => []);
        const mode = findControl(dom, 'fire')?.mode;
        const newNearby = groundAfter.filter(item => !groundBeforeDrop.some(old => old.id === item.id)
          && Number.isFinite(item.x) && Number.isFinite(item.z)
          && Math.hypot(item.x - status?.player?.x, item.z - status?.player?.z) <= 1.5);
        if (mode !== 'drop' && isActionIdle(ui) === true && newNearby.length > 0) {
          dropped = true;
          result.groundCargo = newNearby.map(item => ({id: item.id, x: item.x, z: item.z,
            distToPlayer: Math.hypot(item.x - status.player.x, item.z - status.player.z)}));
          break;
        }
        await SLEEP(180);
      } while (Date.now() < deadline);
      if (!dropped) throw new Error('oracle-invalid: dropped-ground-cargo-not-observed');
      carryNeedsDrop = false;
      result.drop = {touch: {x: dropTap.x, y: dropTap.y}, fireMode: findControl(dom, 'fire')?.mode,
        actionIdle: true, playerPos: {x: status.player.x, z: status.player.z}, cargoEntityCountBefore: groundBeforeDrop.length,
        cargoEntityCountAfter: groundAfter.length, newNearbyCount: result.groundCargo.length};
      runtime.setGate('cargoDropped', 'verified');
      runtime.setStep('S5', {id: 'S5', name: 'carry-movement-and-putdown', status: 'executed',
        carryPeakSpeed: movement.peakSpeed, groundCargoCount: result.groundCargo.length});
      await runtime.takeScreenshot('03-cargo-put-down.png', 'S5:货物已放在角色脚边',
        {verified: true, unityPid: runtime.devicePid, sceneTokenBound: true});
      return {carryPeakSpeed: movement.peakSpeed, dropped: true, nearbyGroundCargo: result.groundCargo.length};
    });

    await runtime.runStep('S6', 'restore-identity-baseline', async () => {
      const restore = await runtime.restoreIdentityBaseline();
      const status = await runtime.readStatus();
      if (restore.ok !== true || status?.player?.identity !== runtime.baseline.identity)
        throw new Error('data-precondition: identity-restore-unverified');
      result.restore = {ok: true, identity: status.player.identity};
      runtime.setGate('restore', 'verified');
      runtime.setStep('S6', {id: 'S6', name: 'restore-identity-baseline', status: 'executed'});
      return result.restore;
    });
  } catch (error) {
    runtime.setStageError(error);
  } finally {
    await runtime.finalize();
  }
});
