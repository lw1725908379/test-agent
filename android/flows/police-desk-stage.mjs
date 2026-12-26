/**
 * Shared Android police-desk IO helpers for RN-038..RN-044.
 *
 * All business actions are real Android touches via the injected runtime.
 * Every helper fails closed with a stable reason slug; none fabricates a pass.
 */
import {prepareLiveInteractTarget, selectLiveInteractables} from './live-interact-stage.mjs';
import {readCurrencyAmount} from './city-fence-cash.mjs';
import {walkToTarget} from './city-walk.mjs';
import {
  evaluateBribeOffer, evaluateBribeRelease, evaluateEquipPanel, parseDutyEarnings,
  selectDownedPrimary, selectPoliceDesk,
} from './police-desk.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Bind the shared live-interact IO to a city-case runtime. */
export function policeIo(runtime) {
  return {
    readStatus: () => runtime.readStatus(),
    readStand: id => runtime.readStand(id),
    teleport: point => runtime.teleport(point),
    alignFacing: args => runtime.alignFacing(args),
    readUi: () => runtime.readUi(),
  };
}

/**
 * Close ambient hintCard / policeBackup / dialogue through the product cancel
 * path. Confirming those panels can switch identity (`police.answerRecruit`)
 * or open a deferred business panel (`panelHints.onConfirm`).
 */
export async function ensureAmbientClear(runtime) {
  if (typeof runtime.dismissBlockingPanels !== 'function') {
    return {ok: true, skipped: true, reason: 'dismiss-unavailable'};
  }
  const dismissed = await runtime.dismissBlockingPanels();
  if (dismissed?.stuckReason === 'dismiss-panel-identity-changed') {
    return {ok: false, status: 'biz-fail', reason: 'dismiss-panel-identity-changed', dismissed};
  }
  let ui = null;
  try { ui = await runtime.readUi(); } catch { ui = null; }
  const top = ui?.topPanel ?? null;
  if (top && ['hintCard', 'policeBackup', 'dialogue'].includes(top) && dismissed?.done !== true) {
    return {ok: false, status: 'data-precondition', reason: `ambient-panel-${top}-stuck`, dismissed};
  }
  return {ok: true, dismissed};
}

/**
 * Walk up to a live police desk and wait for its product world menu.
 * Reuses the current position when a target-bound desk menu is already live
 * (0 TP, 0 move); otherwise prepares the stand via `prepareLiveInteractTarget`
 * (single validated TP per candidate).
 * @returns {Promise<object>} {ok, desk, prepared, menu, tried, method}
 */
export async function preparePoliceDesk(runtime, {max = 6, timeoutMs = 5000} = {}) {
  const ambient = await ensureAmbientClear(runtime);
  if (!ambient.ok) return ambient;
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=policedesk');
  if (entities?.ok !== true) return {ok: false, status: 'oracle-invalid', reason: 'desk-entities-unavailable'};
  const candidates = selectLiveInteractables(entities, {kinds: ['policedesk'], max});
  // Position reuse: menu already bound to a live desk means we are standing
  // at its interact range - opening it in place avoids repeated teleports
  // between S2/S3/S4/S5 desk visits (RN-039).
  const uiNow = await runtime.readUi().catch(() => null);
  const menuIdNow = typeof uiNow?.hudMenu?.id === 'string' ? uiNow.hudMenu.id : null;
  if (menuIdNow?.startsWith('inter:')
    && (uiNow.hudMenu.options ?? []).some(option => option?.id === 'duty')) {
    const deskNow = candidates.find(candidate => candidate.id === menuIdNow.slice('inter:'.length)) ?? null;
    if (deskNow) return {ok: true, desk: deskNow, prepared: {ui: uiNow}, menu: uiNow.hudMenu, tried: [], method: 'reuse'};
  }
  const tried = [];
  for (const target of candidates) {
    const prepared = await prepareLiveInteractTarget({
      target, io: policeIo(runtime), expectedScene: 'roam', timeoutMs,
      menuPredicate: menu => menu.options.some(option => option?.id === 'duty'),
    });
    if (!prepared.ok) { tried.push({id: target.id, reason: prepared.reason, evidence: prepared.evidence ?? null}); continue; }
    return {ok: true, desk: target, prepared, menu: prepared.ui.hudMenu, tried, method: 'stand'};
  }
  return {ok: false, status: candidates.length ? 'data-precondition' : 'data-precondition',
    reason: candidates.length ? 'desk-menu-unavailable' : 'live-police-desk-unavailable', tried};
}

/** Tap one desk row by product option id (real touch, never a keyboard key). */
export async function tapDeskRow(runtime, {menuId, deskId, optionId}) {
  return runtime.tapSceneInteract(optionId, {menuId: menuId ?? `inter:${deskId}`, targetId: deskId});
}

/** Wait until one of the given product panel ids appears in the projected DOM. */
export async function waitPanels(runtime, ids, {timeoutMs = 6000, pollMs = 150} = {}) {
  const wanted = Array.isArray(ids) ? ids : [ids];
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    last = await runtime.readSceneDom().catch(() => null);
    const present = wanted.filter(id => (last?.panelIds ?? []).includes(id));
    if (present.length) return {ok: true, present, dom: last};
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  } while (true);
  return {ok: false, present: [], dom: last};
}

/** Tap a projected rect (product-provided geometry) through the runtime. */
export async function tapRect(runtime, rect, viewport, {label = null} = {}) {
  if (!rect) return {ok: false, reason: 'rect-unavailable'};
  const point = runtime.physicalPointFromRect(rect, viewport);
  if (!point.ok) return {ok: false, reason: `env-block: ${point.reason}`};
  const res = await runtime.tapPhysical(point.x, point.y);
  return {ok: res?.delivered === true, delivered: res?.delivered === true, point, label,
    reason: res?.delivered === true ? null : 'touch-not-delivered'};
}

/** Close one business panel through its product close control (or audited overlay close_panel). */
export async function closePanel(runtime, panelId, {timeoutMs = 4000} = {}) {
  const dom = await runtime.readSceneDom();
  if (!dom.panelIds?.includes(panelId)) return {ok: true, already: true};
  if (dom.panelCloseRect) {
    const tapped = await tapRect(runtime, dom.panelCloseRect, dom.viewport);
    if (!tapped.ok) return {ok: false, reason: tapped.reason};
  } else if (typeof runtime.dismissBlockingPanels === 'function') {
    await runtime.dismissBlockingPanels().catch(() => null);
  } else {
    return {ok: false, reason: 'panel-close-control-unavailable'};
  }
  const deadline = Date.now() + timeoutMs;
  do {
    const after = await runtime.readSceneDom().catch(() => null);
    if (!after?.panelIds?.includes(panelId)) return {ok: true, already: false};
    await sleep(140);
  } while (Date.now() < deadline);
  return {ok: false, reason: `${panelId}-panel-close-unverified`};
}

/** Read the product salary loot panel identity (mode=bag-inventory-view in loot). */
export async function readLootPanel(runtime) {
  const dom = await runtime.readSceneDom().catch(() => null);
  const view = (dom?.bagViews ?? []).find(item => item.mode === 'loot') ?? null;
  return {ok: dom?.ok === true && Boolean(view), view, panelIds: dom?.panelIds ?? []};
}

/** Count filled slots of one projected item grid kind (bag / container). */
export function countFilledSlots(dom, kind) {
  const grid = (dom?.itemGrids ?? []).find(item => item.kind === kind) ?? null;
  if (!grid) return null;
  return grid.slots.filter(slot => slot.state === 'filled').length;
}

/**
 * Open sidewalk point right outside the Miami police station front entrance
 * (desk is indoor around `(508.25, 0.31, 830.75)` with the glass entrance to
 * the east `+x`; stepping out to `(520, 0.15, 831.5)` puts the player on open
 * ground outside the door so GM bots spawn outdoors with unobstructed LOS for
 * product shout and real walking).
 */
export const POLICE_STATION_ENTRANCE = Object.freeze({x: 520, y: 0.15, z: 831.5});

/**
 * Spawn one GM criminal (setup only), freeze it, and make it surrender through
 * the product shout command (`police.surrenderOrShout`, the same path as the
 * mobile field action). Returns the live target row.
 *
 * Setup positioning: when the officer is still indoors near the station desk,
 * performs one setup TP to `POLICE_STATION_ENTRANCE` BEFORE spawning so the
 * camper and support cops spawn outdoors with clean LOS; no TP is used after
 * spawning — the officer shouts in place and walks over to arrest.
 */
export async function spawnSurrenderedTarget(runtime, {role = 'camper', timeoutMs = 15_000, entrancePoint = POLICE_STATION_ENTRANCE} = {}) {
  // RN-040 first real-device run (android-20261224-172846-040): GM reported
  // `camper x1` spawned and the figure was visible in the recording, yet the
  // `kind=criminal` QA query never listed a fresh row within 8s. The hybrid
  // QA provider's kind semantics are not the product `getEntities` filter
  // (`qaReadonlyDiag.ts:770` kind|faction|role), so read unfiltered npcs and
  // filter by faction client-side, exactly like PC `spawnTrackedBots`
  // (`b04-dev-b04-06.mjs:249-253`). Failure keeps a probe of what QA did see.
  const readNpcs = async () => {
    const entities = await runtime.readEntities('?includeNpcs=true&includeInteractables=false&includeContainers=false&limit=256');
    const npcs = entities?.npcs ?? [];
    return {entities, npcs, criminals: npcs.filter(npc => npc.faction === 'criminal')};
  };
  const probeOf = npcs => ({
    total: npcs.length,
    criminals: npcs.filter(npc => npc.faction === 'criminal').length,
    fields: npcs.slice(0, 8).map(npc => ({
      id: npc.id, kind: npc.kind ?? null, faction: npc.faction ?? null,
      role: npc.role ?? null, alive: npc.alive === true, dist2d: npc.dist2d ?? null,
    })),
  });
  let entranceTp = null;
  if (entrancePoint && typeof runtime.teleport === 'function') {
    const st = await runtime.readStatus().catch(() => null);
    const p = st?.player;
    // Only TP out when currently indoors near the station desk (within ~12m of
    // desk `(508.25, 830.75)` and >2.5m from the outdoor entrance point).
    if (p && [p.x, p.z].every(Number.isFinite)) {
      const distDesk = Math.hypot(p.x - 508.25, p.z - 830.75);
      const distEntrance = Math.hypot(p.x - entrancePoint.x, p.z - entrancePoint.z);
      if (distDesk <= 12 && distEntrance > 2.5) {
        const ack = await runtime.teleport(entrancePoint).catch(() => null);
        entranceTp = {point: entrancePoint, ok: ack?.ok === true};
      }
    }
  }
  // An armed full-hp camper only surrenders to a shout when standing police
  // within 25m reach the product threshold (`ai/index.ts:98-106` answerShout:
  // need 2, veterans 3; player counts as 1). PC `prepareSurrenderedCamper`
  // (`b04-dev-b04-07.mjs:74`) therefore spawns 2 frozen police first - frozen
  // still counts as standing (`IS_STANDING_POLICE` checks alive/faction/down
  // only).
  const beforeCops = await readNpcs();
  const beforeCopIds = new Set(beforeCops.npcs.filter(npc => npc.faction === 'police').map(npc => npc.id));
  const copSpawn = await runtime.adminSim('SPAWN_ENEMY', {role: 'police', count: 2});
  if (copSpawn?.ok !== true) return {ok: false, status: 'data-precondition', reason: 'support-cop-spawn-rejected', probe: probeOf(beforeCops.npcs), entranceTp};
  const copsSeen = await runtime.waitFor(async () => {
    const {npcs} = await readNpcs();
    const fresh = npcs.filter(npc => npc.faction === 'police' && !beforeCopIds.has(npc.id) && npc.alive === true);
    return {ok: fresh.length > 0, fresh, count: fresh.length};
  }, {timeoutMs, pollMs: 200, label: 'gm-support-cops-spawned'});
  if (!copsSeen.ok) return {ok: false, status: 'oracle-invalid', reason: 'support-cops-not-visible', probe: copSpawn?.probe ?? null, entranceTp};
  const supportCops = copsSeen.status.fresh.sort((a, b) => (a.dist2d ?? 0) - (b.dist2d ?? 0)).slice(0, 2);
  for (const cop of supportCops) {
    await runtime.adminSim('AI_CONTROL', {action: 'freeze', id: Number(cop.id), on: true}).catch(() => null);
  }
  const before = await readNpcs();
  const beforeIds = new Set(before.criminals.map(npc => npc.id));
  const spawn = await runtime.adminSim('SPAWN_ENEMY', {role, count: 1});
  if (spawn?.ok !== true) return {ok: false, status: 'data-precondition', reason: 'spawn-target-rejected', probe: probeOf(before.npcs), supportCops, entranceTp};
  const spawned = await runtime.waitFor(async () => {
    const {npcs, criminals} = await readNpcs();
    const fresh = criminals.filter(npc => !beforeIds.has(npc.id) && npc.alive === true);
    return {ok: fresh.length > 0, fresh, probe: probeOf(npcs)};
  }, {timeoutMs, pollMs: 200, label: 'gm-target-spawned'});
  if (!spawned.ok) return {ok: false, status: 'oracle-invalid', reason: 'spawned-target-not-visible', probe: spawned.status?.probe ?? null, supportCops, entranceTp};
  const target = spawned.status.fresh.sort((a, b) => (a.dist2d ?? 0) - (b.dist2d ?? 0))[0];
  await runtime.adminSim('AI_CONTROL', {action: 'freeze', id: Number(target.id), on: true}).catch(() => null);
  const shouted = await shoutSurrender(runtime);
  if (!shouted.ok) return {ok: false, status: 'data-precondition', reason: shouted.reason, target, probe: spawned.status.probe, supportCops, entranceTp};
  const surrendered = await runtime.waitFor(async () => {
    const {npcs} = await readNpcs();
    const row = npcs.find(npc => npc.id === target.id) ?? null;
    return {ok: row?.surrendered === true, row};
  }, {timeoutMs, pollMs: 200, label: 'target-surrendered'});
  if (!surrendered.ok) return {ok: false, status: 'data-precondition', reason: 'target-did-not-surrender', target, probe: spawned.status.probe, supportCops, entranceTp};
  return {ok: true, target, row: surrendered.status.row, probe: spawned.status.probe, supportCops, entranceTp};
}

/**
 * Walk to a live surrendered `police_prisoner` using the obstacle-avoiding
 * `walkToTarget` algorithm (no TP during arrest), align facing, then perform a
 * real touch cuff cast and wait for the `police_cuffed` interactable.
 */
export async function cuffLiveTarget(runtime, {timeoutMs = 14_000} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_prisoner');
  const candidates = selectLiveInteractables(entities, {kinds: ['police_prisoner'], max: 6});
  if (!candidates.length) return {ok: false, status: 'data-precondition', reason: 'live-prisoner-interactable-unavailable'};
  const target = candidates[0];
  const hasWalk = typeof runtime.setWalkStick === 'function' && typeof runtime.releaseWalkStick === 'function' && typeof runtime.readPath === 'function';
  let menu = null;
  let approach = null;
  if (hasWalk) {
    // Walk over to the surrendered criminal like a real player — no TP.
    const standPoint = {x: target.x, y: target.y, z: target.z};
    const walked = await walkToTarget(runtime, standPoint, {
      ignoreObstacleIds: [target.id],
      arriveTolerance: 1.5,
      timeoutMs: 25_000,
    }).catch(error => ({ok: false, reason: String(error?.message ?? error).slice(0, 100)}));
    approach = {method: 'walk', ok: walked.ok === true, reason: walked.reason ?? null,
      elapsedMs: walked.elapsedMs ?? null, replans: walked.replans ?? 0, finalDistM: walked.finalDistM ?? null};
    if (!walked.ok) return {ok: false, status: 'biz-fail', reason: `cuff-walk-failed-${walked.reason ?? 'unknown'}`, approach};
    if (typeof runtime.alignFacing === 'function') {
      await runtime.alignFacing({
        targetId: target.id,
        target: {id: target.id, x: target.x, z: target.z},
        expectedScene: 'roam',
      }).catch(() => null);
    }
    const menuWait = await runtime.waitFor(async () => {
      const ui = await runtime.readUi().catch(() => null);
      const hm = ui?.hudMenu ?? null;
      const bound = hm && (hm.id === `inter:${target.id}` || hm.id === target.id);
      const hasUse = bound && (hm.options ?? []).some(option => option?.id === 'use' && !option.blocked);
      return {ok: Boolean(hasUse), hm};
    }, {timeoutMs: 5000, pollMs: 160, label: 'prisoner-cuff-menu'});
    if (!menuWait.ok) return {ok: false, status: 'data-precondition', reason: 'prisoner-cuff-menu-unavailable', approach};
    menu = menuWait.status.hm;
  } else {
    const prepared = await prepareLiveInteractTarget({
      target, io: policeIo(runtime), expectedScene: 'roam', timeoutMs: 5000,
      menuPredicate: m => m.options.some(option => option?.id === 'use' && !option.blocked),
    });
    if (!prepared.ok) return {ok: false, status: 'data-precondition', reason: prepared.reason};
    menu = prepared.ui.hudMenu;
    approach = {method: 'mock-prepare', ok: true};
  }
  await runtime.tapSceneInteract('use', {menuId: menu.id, targetId: target.id});
  const cuffed = await runtime.waitFor(async () => {
    const jail = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed');
    const row = selectLiveInteractables(jail, {kinds: ['police_cuffed'], max: 4})[0] ?? null;
    return {ok: Boolean(row), row};
  }, {timeoutMs, pollMs: 220, label: 'target-cuffed'});
  if (!cuffed.ok) return {ok: false, status: 'biz-fail', reason: 'target-not-cuffed', approach};
  // completeCuff auto-opens bribeOffer for a player cop (`human.ts:206-209`).
  // Callers that need the world menu (jail / desk) must reject that offer first.
  const offer = await waitBribeOffer(runtime, {timeoutMs: 4000}).catch(() => ({ok: false}));
  return {ok: true, prisonerId: target.id, cuffed: cuffed.status.row, bribeOfferOpen: offer.ok === true, approach};
}

/** Live `police_cuffed` target whose menu currently offers `optionId`. */
export async function prepareCuffedTarget(runtime, {optionId = null, timeoutMs = 5000} = {}) {
  const cleared = await rejectBotBribeIfOpen(runtime);
  if (!cleared.ok) return cleared;
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed');
  const target = selectLiveInteractables(entities, {kinds: ['police_cuffed'], max: 4})[0] ?? null;
  if (!target) return {ok: false, status: 'oracle-invalid', reason: 'cuffed-interactable-unavailable'};
  const prepared = await prepareLiveInteractTarget({
    target, io: policeIo(runtime), expectedScene: 'roam', timeoutMs,
    menuPredicate: optionId
      ? menu => menu.options.some(option => option?.id === optionId && !option.blocked)
      : null,
  });
  if (!prepared.ok) return {ok: false, status: 'data-precondition', reason: prepared.reason, target};
  return {ok: true, target, prepared, menu: prepared.ui.hudMenu};
}

/**
 * Send the cuffed criminal to jail through the product `jail` row and wait for
 * the target to leave the scene. Jail cast is 7s (`arrestConfig.forceArrestTime`).
 */
export async function jailCuffedTarget(runtime, {timeoutMs = 20_000} = {}) {
  const prepared = await prepareCuffedTarget(runtime, {optionId: 'jail'});
  if (!prepared.ok) return prepared;
  const targetId = prepared.target.id;
  await runtime.tapSceneInteract('jail', {menuId: prepared.menu.id, targetId});
  const gone = await runtime.waitFor(async () => {
    const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed');
    const rows = selectLiveInteractables(entities, {kinds: ['police_cuffed'], max: 8});
    return {ok: !rows.some(row => row.id === targetId), rows};
  }, {timeoutMs, pollMs: 300, label: 'jail-target-removed'});
  return gone.ok ? {ok: true, targetId} : {ok: false, status: 'biz-fail', reason: 'jail-target-not-removed', targetId};
}

/**
 * Product shout: prefer the mobile tactical button (same command as
 * `ui-mobile/hud.ts:2617`). Overlay act is the fail-closed fallback.
 */
export async function shoutSurrender(runtime) {
  const ambient = await ensureAmbientClear(runtime);
  if (!ambient.ok) return ambient;
  const dom = await runtime.readSceneDom().catch(() => null);
  const btn = dom?.tacticalAction;
  if (btn?.present === true && btn.hidden !== true && btn.rect && btn.disabled !== true) {
    const tapped = await tapRect(runtime, btn.rect, dom.viewport, {label: 'police-shout'});
    if (tapped.ok) return {ok: true, via: 'tactical-touch'};
  }
  try {
    const sent = await runtime.overlayAct('police.surrenderOrShout', {voiceSex: null});
    if (sent?.sent === true) return {ok: true, via: 'overlay-fallback'};
    return {ok: false, status: 'env-block', reason: 'shout-not-delivered'};
  } catch (error) {
    return {ok: false, status: 'env-block', reason: String(error?.message ?? error).slice(0, 80)};
  }
}

/**
 * If a leftover salary chest blocks join (`joinPoliceBlock` →
 * `roleChangeBlock`, `police/index.ts:248-258,280-291`), claim it through the
 * product salary box so the next case can start independently.
 */
export async function claimPendingSalary(runtime) {
  const status = await runtime.readStatus();
  if (status?.player?.identity !== 'civilian') {
    return {ok: false, status: 'data-precondition', reason: 'salary-claim-requires-civilian'};
  }
  const desk = await preparePoliceDesk(runtime);
  if (!desk.ok) return desk;
  const salary = desk.menu.options.find(option => option.id === 'salary') ?? null;
  if (!salary) return {ok: false, status: 'oracle-invalid', reason: 'salary-row-missing'};
  if (salary.blocked) return {ok: true, skipped: true, reason: 'no-pending-chest'};
  await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'salary'});
  const box = await waitPanels(runtime, ['loot'], {timeoutMs: 8000});
  const loot = await readLootPanel(runtime);
  if (!box.ok || !loot.ok) return {ok: false, status: 'data-precondition', reason: 'salary-box-not-opened'};
  const takeAll = loot.view?.takeAllRect ?? null;
  if (!takeAll) return {ok: false, status: 'oracle-invalid', reason: 'salary-take-all-unexposed'};
  const tapped = await tapRect(runtime, takeAll, (await runtime.readSceneDom()).viewport);
  if (!tapped.ok) return {ok: false, status: 'env-block', reason: tapped.reason};
  const closed = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    return {ok: !(dom.panelIds ?? []).includes('loot'), dom};
  }, {timeoutMs: 10_000, pollMs: 200, label: 'pending-salary-closed'});
  if (!closed.ok) return {ok: false, status: 'biz-fail', reason: 'salary-box-not-closed'};
  return {ok: true, claimed: true};
}

/** Join duty through the product desk when the account is civilian. */
export async function joinDutyThroughDesk(runtime) {
  if ((await runtime.readStatus())?.player?.identity === 'police') return {ok: true, reused: true};
  let desk = await preparePoliceDesk(runtime);
  if (!desk.ok) return desk;
  const duty = desk.menu.options.find(option => option.id === 'duty') ?? null;
  if (duty?.blocked) {
    const claimed = await claimPendingSalary(runtime);
    if (!claimed.ok) return claimed;
    desk = await preparePoliceDesk(runtime);
    if (!desk.ok) return desk;
  }
  await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
  const opened = await waitPanels(runtime, ['policeEquip'], {timeoutMs: 8000});
  if (!opened.ok) return {ok: false, status: 'data-precondition', reason: 'equip-panel-not-open'};
  const panel = evaluateEquipPanel(opened.dom, {preset: 'patrol'});
  if (!panel.ok) return {ok: false, status: panel.status, reason: panel.reasons[0]};
  await tapRect(runtime, panel.card.selectRect, opened.dom.viewport);
  const refreshed = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    const next = evaluateEquipPanel(dom, {preset: 'patrol'});
    return {ok: next.ok && next.card.selected === true, next, dom};
  }, {timeoutMs: 5000, pollMs: 160, label: 'preset-selected'});
  if (!refreshed.ok) return {ok: false, status: 'data-precondition', reason: 'preset-not-selected'};
  await tapRect(runtime, refreshed.status.next.confirm.rect, refreshed.status.dom.viewport);
  const onDuty = await runtime.waitIdentity('police', {timeoutMs: 12_000});
  if (!onDuty.ok) return {ok: false, status: 'data-precondition', reason: 'join-not-confirmed'};
  await ensureAmbientClear(runtime);
  return {ok: true, reused: false};
}

/** End duty through the product confirm dialog. */
export async function endDutyThroughDesk(runtime) {
  const desk = await preparePoliceDesk(runtime);
  if (!desk.ok) return desk;
  await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
  const dialog = await waitPanels(runtime, ['policeDuty'], {timeoutMs: 8000});
  if (!dialog.ok) return {ok: false, status: 'data-precondition', reason: 'end-duty-dialog-not-open'};
  const confirm = dialog.dom?.policeDuty?.confirm;
  if (!confirm?.rect) return {ok: false, status: 'oracle-invalid', reason: 'end-duty-confirm-unexposed'};
  await tapRect(runtime, confirm.rect, dialog.dom.viewport);
  const civilian = await runtime.waitIdentity('civilian', {timeoutMs: 12_000});
  return civilian.ok
    ? {ok: true, earnings: dialog.dom?.policeDuty?.earningsText ?? null}
    : {ok: false, status: 'biz-fail', reason: 'end-duty-not-confirmed'};
}

/**
 * After cuffing an AI criminal the product auto-opens `bribeOffer`
 * (`human.ts:206-209`). Waiting for that panel is the cop-side oracle.
 */
export async function waitBribeOffer(runtime, {timeoutMs = 8000, expect = 'reject'} = {}) {
  const opened = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    const verdict = evaluateBribeOffer(dom, {expect});
    return {ok: verdict.ok, verdict, dom};
  }, {timeoutMs, pollMs: 160, label: 'bribe-offer-panel'});
  return opened.ok
    ? {ok: true, offer: opened.status.verdict.offer, dom: opened.status.dom}
    : {ok: false, status: 'data-precondition', reason: 'bribe-offer-panel-not-open'};
}

/**
 * After cuff, the bot offer blocks the world menu. Reject it when the next
 * step needs jail/desk. No-op when the panel is already gone.
 */
export async function rejectBotBribeIfOpen(runtime) {
  const dom = await runtime.readSceneDom().catch(() => null);
  if ((dom?.bribeOffers?.offers ?? []).length === 0) return {ok: true, skipped: true};
  return rejectBribeOffer(runtime);
}

/** Real-touch reject on the auto-opened bot offer. Bot reject is a local dismiss. */
export async function rejectBribeOffer(runtime) {
  const opened = await waitBribeOffer(runtime);
  if (!opened.ok) return opened;
  const tapped = await tapRect(runtime, opened.offer.rejectRect, opened.dom.viewport);
  if (!tapped.ok) return {ok: false, status: 'env-block', reason: tapped.reason};
  const closed = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    return {ok: (dom.bribeOffers?.offers ?? []).length === 0, dom};
  }, {timeoutMs: 6000, pollMs: 160, label: 'bribe-offer-closed'});
  return closed.ok ? {ok: true, offerId: opened.offer.offerId} : {ok: false, status: 'biz-fail', reason: 'bribe-offer-not-closed-after-reject'};
}

/** Reopen the rejected bot's offer from its already-bound menu and accept it. */
export async function acceptBotBribe(runtime, {targetId, timeoutMs = 8000} = {}) {
  if (typeof targetId !== 'string' || !targetId.startsWith('cuffed_'))
    return {ok: false, status: 'oracle-invalid', reason: 'cuffed-target-id-invalid'};
  const ready = await runtime.waitFor(async () => {
    const ui = await runtime.readUi();
    const menu = ui?.hudMenu;
    return {ok: ui?.ok === true && menu?.id === `inter:${targetId}`
      && (menu.options ?? []).some(o => o.id === 'bribe' && !o.blocked), menu};
  }, {timeoutMs, pollMs: 160, label: 'cuffed-bribe-menu'});
  if (!ready.ok) return {ok: false, status: 'data-precondition', reason: 'cuffed-bribe-menu-unavailable'};
  await runtime.tapSceneInteract('bribe', {menuId: ready.status.menu.id, targetId});
  const opened = await waitBribeOffer(runtime, {timeoutMs, expect: 'accept'});
  if (!opened.ok) return opened;
  if (opened.offer.offerId !== `bot:${targetId.slice('cuffed_'.length)}`)
    return {ok: false, status: 'oracle-invalid', reason: 'bribe-offer-target-mismatch'};
  const amount = parseDutyEarnings(opened.offer.amountText);
  if (!Number.isSafeInteger(amount) || amount <= 0)
    return {ok: false, status: 'oracle-invalid', reason: 'bribe-offer-amount-unavailable'};
  const tapped = await tapRect(runtime, opened.offer.acceptRect, opened.dom.viewport, {label: 'accept-bot-bribe'});
  if (!tapped.ok) return {ok: false, status: 'env-block', reason: tapped.reason};
  const done = await runtime.waitFor(async () => {
    const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=police_cuffed');
    const dom = await runtime.readSceneDom();
    const rows = selectLiveInteractables(entities, {kinds: ['police_cuffed'], max: 32});
    const valid = entities?.ok === true && dom?.ok === true;
    return {valid, ok: valid && !rows.some(row => row.id === targetId)
      && !(dom.bribeOffers?.offers ?? []).some(offer => offer.offerId === opened.offer.offerId)};
  }, {timeoutMs, pollMs: 200, label: 'bot-bribe-accepted'});
  return done.ok ? {ok: true, targetId, amount} : {ok: false,
    status: done.status?.valid === true ? 'biz-fail' : 'oracle-invalid', reason: 'bot-bribe-outcome-unverified'};
}

/** Submit the arrested player's current bid through the product arrest dialog. */
export async function submitArrestBribe(runtime, {amount = 10_000} = {}) {
  const ambient = await ensureAmbientClear(runtime);
  if (!ambient.ok) return ambient;
  const dom = await runtime.readSceneDom();
  if (dom?.arrestBribe?.present === true && dom.arrestBribe.submitRect && dom.arrestBribe.submitDisabled !== true) {
    const tapped = await tapRect(runtime, dom.arrestBribe.submitRect, dom.viewport, {label: 'arrest-bribe-submit'});
    if (tapped.ok) return {ok: true, via: 'arrest-touch', amount};
  }
  try {
    const sent = await runtime.overlayAct('police.offerBribe', {amount});
    if (sent?.sent === true) return {ok: true, via: 'overlay-fallback', amount};
    return {ok: false, status: 'env-block', reason: 'bribe-command-not-delivered'};
  } catch (error) {
    return {ok: false, status: 'env-block', reason: String(error?.message ?? error).slice(0, 80)};
  }
}

/** Confirm the bribe departure overlay so the released robber can leave. */
export async function confirmBribeExit(runtime, {timeoutMs = 12_000} = {}) {
  const overlay = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    const primary = selectDownedPrimary(dom?.downedOverlay);
    return {ok: dom?.downedOverlay?.cause === 'bribe' && Boolean(primary), primary, dom};
  }, {timeoutMs, pollMs: 200, label: 'bribe-departure'});
  if (overlay.ok) {
    const tapped = await tapRect(runtime, overlay.status.primary.rect, overlay.status.dom.viewport);
    if (tapped.ok) return {ok: true, via: 'overlay-touch'};
  }
  try {
    const sent = await runtime.overlayAct('police.confirmBribeExit', {});
    return sent?.sent === true ? {ok: true, via: 'overlay-fallback'} : {ok: false, status: 'env-block', reason: 'bribe-exit-not-delivered'};
  } catch (error) {
    return {ok: false, status: 'env-block', reason: String(error?.message ?? error).slice(0, 80)};
  }
}

/**
 * Kill an on-duty officer through the product death bus so `copDied` runs.
 * `PLAYER_STATE dead` only flips `alive` and does not emit `death`
 * (`tools.ts:1194-1206`, `downed.test.ts:590-608`).
 */
export async function killPoliceThroughProductDeath(runtime, {timeoutMs = 20_000} = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = await runtime.readStatus();
    if (status?.player?.alive === false) break;
    const downed = status?.player?.alive === true && Number(status?.player?.hp) > 0
      && (await runtime.readSceneDom().catch(() => null))?.controls?.some(c => c.id === 'giveUp' && c.visible !== false);
    if (downed) {
      if (typeof runtime.holdControl === 'function') {
        await runtime.holdControl('giveUp', 900).catch(() => null);
      } else {
        await runtime.overlayAct('ctl.giveUp', {}).catch(() => null);
      }
    } else if (typeof runtime.selfDamage === 'function') {
      await runtime.selfDamage(80);
    } else {
      return {ok: false, status: 'data-precondition', reason: 'self-damage-unavailable'};
    }
    await sleep(220);
  }
  const dead = await runtime.waitFor(async () => {
    const status = await runtime.readStatus();
    const dom = await runtime.readSceneDom().catch(() => null);
    return {ok: status?.player?.alive === false, status, dom};
  }, {timeoutMs: 8000, pollMs: 200, label: 'police-dead'});
  if (!dead.ok) return {ok: false, status: 'biz-fail', reason: 'death-not-observed'};
  const overlay = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    return {ok: dom?.downedOverlay?.present === true, dom};
  }, {timeoutMs: 12_000, pollMs: 200, label: 'death-overlay'});
  if (!overlay.ok) return {ok: false, status: 'biz-fail', reason: 'death-screen-not-shown'};
  return {ok: true, overlay: overlay.status.dom.downedOverlay, status: dead.status.status};
}

/**
 * Criminal player surrender (`police.surrenderOrShout` when identity is not
 * police, `police/index.ts:826-870`). AI officers only cuff a surrendered or
 * downed suspect (`index.ts:1831`). PC ROW-224 presses Q before waiting cuff.
 */
export async function playerSurrender(runtime, {timeoutMs = 4000} = {}) {
  const ambient = await ensureAmbientClear(runtime);
  if (!ambient.ok) return ambient;
  const before = await runtime.readStatus();
  if (before?.player?.surrendered === true) return {ok: true, already: true};
  try {
    const sent = await runtime.overlayAct('police.surrenderOrShout', {voiceSex: null});
    if (sent?.sent !== true) return {ok: false, status: 'env-block', reason: 'surrender-not-delivered'};
  } catch (error) {
    return {ok: false, status: 'env-block', reason: String(error?.message ?? error).slice(0, 80)};
  }
  const waited = await runtime.waitFor(async () => {
    const status = await runtime.readStatus();
    return {ok: status?.ok === true && status.player?.surrendered === true, status};
  }, {timeoutMs, pollMs: 160, label: 'player-surrendered'});
  return waited.ok ? {ok: true, already: false} : {ok: false, status: 'data-precondition', reason: 'player-did-not-surrender'};
}

/**
 * B-side arrest: spawn AI officers, surrender, wait for cuff + arrest dialog.
 * Frozen officers will not walk over to cuff (`ROW-224` spawnTrackedBots freeze:false).
 */
export async function waitAiArrest(runtime, {timeoutMs = 30_000} = {}) {
  const cops = await runtime.adminSim('SPAWN_ENEMY', {role: 'police', count: 2});
  if (cops?.ok !== true) return {ok: false, status: 'data-precondition', reason: 'ai-officer-spawn-rejected'};
  const surrendered = await playerSurrender(runtime);
  if (!surrendered.ok) return surrendered;
  const cuffed = await runtime.waitFor(async () => {
    const status = await runtime.readStatus();
    const dom = await runtime.readSceneDom().catch(() => null);
    return {ok: status?.ok === true && status.player?.cuffed === true, status, dom};
  }, {timeoutMs, pollMs: 400, label: 'ai-arrested-player'});
  return cuffed.ok
    ? {ok: true, status: cuffed.status.status}
    : {ok: false, status: 'data-precondition', reason: 'ai-officer-did-not-arrest'};
}

/** Wallet snapshot: product-state first, then the mobile currency bar. */
export async function readWalletSnapshot(runtime) {
  if (typeof runtime.readProductState === 'function') {
    const product = await runtime.readProductState().catch(() => null);
    if (product?.ok === true && Number.isSafeInteger(product.state?.deposit)) {
      return {ok: true, via: 'product-state', cash: product.state.cash, deposit: product.state.deposit,
        bankOpen: product.state.bankOpen === true};
    }
  }
  const dom = await runtime.readSceneDom().catch(() => null);
  const cash = readCurrencyAmount(dom, 'cash');
  const deposit = readCurrencyAmount(dom, 'deposit');
  if (deposit.ok) {
    return {ok: true, via: 'currency-bar', cash: cash.ok ? cash.amount : null, deposit: deposit.amount,
      bankOpen: true};
  }
  return {ok: false, reason: deposit.reason ?? 'deposit-unexposed', cash: cash.amount, deposit: null, bankOpen: null};
}

/**
 * Bribe only spends bank deposit (`custodyState.ts:190-207`). Read the
 * existing balance and fail closed: this case must never grant money via GM.
 */
export async function ensureBribeFunds(runtime, {minDeposit = 100_000} = {}) {
  const wallet = await readWalletSnapshot(runtime);
  if (!wallet.ok) return {ok: false, status: 'oracle-invalid', reason: wallet.reason, wallet};
  if (wallet.bankOpen === false) {
    return {ok: false, status: 'data-precondition', reason: 'bank-not-open', wallet};
  }
  if (wallet.deposit < minDeposit) return {ok: false, status: 'data-precondition', reason: 'bribe-deposit-insufficient', wallet};
  return {ok: true, wallet, granted: false};
}

/** Wait until the product bribe departure overlay is showing. */
export async function waitBribeAccepted(runtime, {timeoutMs = 8000} = {}) {
  const outcome = await runtime.waitFor(async () => {
    const status = await runtime.readStatus();
    const dom = await runtime.readSceneDom().catch(() => null);
    const verdict = evaluateBribeRelease({status, overlayCause: dom?.downedOverlay?.cause ?? null});
    return {ok: verdict.ok, verdict, status, dom};
  }, {timeoutMs, pollMs: 300, label: 'bribe-outcome'});
  return outcome.ok
    ? {ok: true, verdict: outcome.status.verdict}
    : {ok: false, status: outcome.status?.verdict?.status ?? 'biz-fail',
      reason: outcome.status?.verdict?.reason ?? 'bribe-not-accepted-or-not-released'};
}

/** Open the duty dialog, read earnings, then cancel so the shift continues. */
export async function sampleDutyEarnings(runtime, {requireReuse = false, onRead = null, timeoutMs = 6000} = {}) {
  let desk;
  if (requireReuse) {
    const ui = await runtime.readUi();
    const menu = ui?.hudMenu;
    if (ui?.ok !== true || !menu?.id?.startsWith('inter:') || !(menu.options ?? []).some(o => o.id === 'duty'))
      return {ok: false, status: 'data-precondition', reason: 'desk-menu-not-bound-after-walk'};
    desk = {ok: true, menu, desk: {id: menu.id.slice('inter:'.length)}};
  } else desk = await preparePoliceDesk(runtime);
  if (!desk.ok) return desk;
  await tapDeskRow(runtime, {menuId: desk.menu.id, deskId: desk.desk.id, optionId: 'duty'});
  const dialog = await waitPanels(runtime, ['policeDuty'], {timeoutMs});
  if (!dialog.ok) {
    const status = await runtime.readStatus().catch(() => null);
    const ui = await runtime.readUi().catch(() => null);
    return {ok: false, status: status?.ok === true ? 'data-precondition' : 'oracle-invalid',
      reason: status?.player?.identity === 'civilian' ? 'duty-ended-without-confirmation' : 'duty-dialog-not-open',
      evidence: {identity: status?.player?.identity ?? null, topPanel: ui?.topPanel ?? null,
        qaPanels: ui?.panelIds ?? [], domPanels: dialog.dom?.panelIds ?? [],
        dutyProjectionPresent: Boolean(dialog.dom?.policeDuty)}};
  }
  const earningsText = dialog.dom?.policeDuty?.earningsText ?? null;
  const earnings = parseDutyEarnings(earningsText);
  const cancel = dialog.dom?.policeDuty?.cancel;
  if (!cancel?.rect) return {ok: false, status: 'oracle-invalid', reason: 'duty-cancel-unexposed'};
  let cancelled;
  try { if (typeof onRead === 'function') await onRead({earnings, earningsText}); }
  finally { cancelled = await tapRect(runtime, cancel.rect, dialog.dom.viewport); }
  if (!cancelled.ok) return {ok: false, status: 'env-block', reason: 'duty-cancel-not-delivered'};
  return {ok: true, earningsText, earnings};
}

/** Return to the live police desk by walking; never teleport during the case. */
export async function walkToPoliceDesk(runtime, {timeoutMs = 45_000} = {}) {
  const entities = await runtime.readEntities('?includeInteractables=true&includeContainers=false&limit=64&kind=policedesk');
  if (entities?.ok !== true) return {ok: false, status: 'oracle-invalid', reason: 'desk-entities-unavailable'};
  const desk = selectLiveInteractables(entities, {kinds: ['policedesk'], max: 1})[0];
  if (!desk) return {ok: false, status: 'data-precondition', reason: 'live-police-desk-unavailable'};
  const walk = await walkToTarget(runtime, {x: desk.x, y: desk.y, z: desk.z}, {arriveTolerance: 1.5, timeoutMs});
  if (!walk.ok) return {ok: false, status: 'data-precondition', reason: `desk-walk-failed-${walk.reason ?? 'unknown'}`};
  await runtime.alignFacing({targetId: desk.id, target: {id: desk.id, x: desk.x, z: desk.z}, expectedScene: 'roam'}).catch(() => null);
  const bound = await runtime.waitFor(async () => {
    const ui = await runtime.readUi();
    return {ok: ui?.ok === true && ui.hudMenu?.id === `inter:${desk.id}`
      && (ui.hudMenu.options ?? []).some(o => o.id === 'duty')};
  }, {timeoutMs: 5000, pollMs: 160, label: 'walked-desk-menu'});
  return bound.ok ? {ok: true, deskId: desk.id} : {ok: false, status: 'data-precondition', reason: 'desk-menu-not-bound-after-walk'};
}

/** Wait until the duty city button on the death overlay is enabled, then tap it. */
export async function chooseDeathCity(runtime, {timeoutMs = 25_000} = {}) {
  const ready = await runtime.waitFor(async () => {
    const dom = await runtime.readSceneDom();
    const primary = selectDownedPrimary(dom?.downedOverlay);
    return {ok: Boolean(primary), primary, dom};
  }, {timeoutMs, pollMs: 250, label: 'death-city-ready'});
  if (!ready.ok) return {ok: false, status: 'data-precondition', reason: 'death-city-button-unavailable'};
  const tapped = await tapRect(runtime, ready.status.primary.rect, ready.status.dom.viewport);
  return tapped.ok ? {ok: true} : {ok: false, status: 'env-block', reason: tapped.reason};
}

export {selectPoliceDesk};
