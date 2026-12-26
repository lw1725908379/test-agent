/**
 * Offline state-machine simulation for RN-038..RN-044.
 *
 * No device, no ADB, no forwarded port. A fake product world models identity,
 * ambient panels, desk menus, cuff/bribe, salary chest and police death so the
 * single-phone debug pass does not have to rediscover these branches.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBribeRelease, evaluateChestBlock, evaluateDepositDebit, evaluateDeskMenu, evaluatePoliceDeathLoss,
  evaluateSalaryClaim, evaluateShiftIncome, nextBribeAmount,
} from './police-desk.mjs';
import {
  chooseDeathCity, claimPendingSalary, cuffLiveTarget, ensureAmbientClear, ensureBribeFunds,
  joinDutyThroughDesk, killPoliceThroughProductDeath, playerSurrender, preparePoliceDesk,
  rejectBotBribeIfOpen, rejectBribeOffer, sampleDutyEarnings, shoutSurrender, spawnSurrenderedTarget,
  submitArrestBribe, waitAiArrest, waitBribeAccepted,
} from './police-desk-stage.mjs';
import {HUD_DOM_ALLOWED_ACTIONS} from '../device/scene-dom.mjs';

const VIEWPORT = {cssW: 800, cssH: 400};
const RECT = {x: 10, y: 10, w: 40, h: 20};

function waitForFactory(world) {
  return async (probe, {timeoutMs = 0} = {}) => {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let last = null;
    do {
      last = await probe();
      if (last?.ok) return {ok: true, status: last};
      if (Date.now() >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    } while (true);
    return {ok: false, status: last};
  };
}

/** Minimal mutable product world used by the fake runtime. */
function createWorld(seed = {}) {
  return {
    identity: seed.identity ?? 'civilian',
    alive: seed.alive !== false,
    hp: seed.hp ?? 100,
    cuffed: false,
    surrendered: seed.surrendered === true,
    topPanel: seed.topPanel ?? null,
    panelsOpen: Boolean(seed.topPanel),
    panelIds: seed.panelIds ?? [],
    hintCard: seed.topPanel === 'hintCard',
    policeBackup: seed.topPanel === 'policeBackup',
    identityChangedByConfirm: false,
    desks: seed.desks ?? [{id: 'desk_1', kind: 'policedesk', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1}],
    deskMenu: seed.deskMenu ?? null,
    npcs: [],
    interactables: [],
    bribeOffers: null,
    arrestBribe: {present: false, submitRect: null, submitDisabled: null, mode: null},
    downedOverlay: {present: false, cause: null, buttons: []},
    tacticalAction: {present: true, hidden: false, role: 'shout', disabled: false, rect: RECT},
    shoutCount: 0,
    cuffStarted: false,
    chest: seed.chest ?? 0,
    earnings: seed.earnings ?? 0,
    cash: seed.cash ?? 100,
    deposit: seed.deposit ?? 0,
    bankOpen: seed.bankOpen === true,
    bribeDemand: seed.bribeDemand ?? 10_000,
    aiJailed: false,
    deathEmitted: false,
    issuedSlots: seed.issuedSlots ?? [],
    cityReadyAt: seed.cityReadyAt ?? 0,
    events: [],
  };
}

function fakeRuntime(world, overrides = {}) {
  const runtime = {
    world,
    dismissBlockingPanels: async () => {
      if (world.topPanel === 'policeBackup' && world.confirmBackup === true) {
        world.identity = 'police';
        world.identityChangedByConfirm = true;
      }
      if (['hintCard', 'policeBackup', 'dialogue'].includes(world.topPanel)) {
        world.events.push(`close:${world.topPanel}`);
        world.topPanel = null;
        world.panelsOpen = false;
        world.hintCard = false;
        world.policeBackup = false;
        return {ok: true, done: true, dismissed: 1};
      }
      if (world.topPanel) return {ok: true, done: false, stuckReason: `unsupported-panel-${world.topPanel}`};
      return {ok: true, done: true, dismissed: 0};
    },
    readUi: async () => {
      const live = world.interactables[0] ?? null;
      let hudMenu = world.deskMenu;
      if (!hudMenu && live?.kind === 'police_prisoner') {
        hudMenu = {id: `inter:${live.id}`, options: [{id: 'use'}]};
      } else if (!hudMenu && live?.kind === 'police_cuffed') {
        hudMenu = {id: `inter:${live.id}`, options: [{id: 'jail'}, {id: 'bribe'}]};
      } else if (!hudMenu) {
        const dutyBlocked = world.identity === 'civilian' && world.chest > 0 ? '请先领完执勤奖励' : null;
        const salaryBlocked = world.identity === 'civilian' && world.chest <= 0 ? '没有待领的执勤奖励' : null;
        hudMenu = {id: 'inter:desk_1', options: [
          {id: 'duty', blocked: dutyBlocked},
          ...(world.identity === 'police' ? [{id: 'equip'}] : []),
          {id: 'salary', blocked: salaryBlocked},
          {id: 'speak'},
        ]};
      }
      return {ok: true, panelsOpen: world.panelsOpen, topPanel: world.topPanel,
        hudMenu, action: world.cuffStarted ? {active: true, kind: 'arrest'} : {active: false}};
    },
    readStatus: async () => ({
      ok: true, scene: {locId: world.locId ?? 'roam'},
      connection: {realmId: '5', realmEpoch: 3, wireEpoch: 7, initLoadGen: 2, locSeq: 4},
      player: {identity: world.identity, alive: world.alive, hp: world.hp, cuffed: world.cuffed,
        surrendered: world.surrendered, x: 1, y: 0, z: 1, grounded: true, swimming: false, inVehicle: false, speed: 0},
    }),
    readEntities: async (query = '') => {
      if (String(query).includes('kind=criminal')) return {ok: true, npcs: world.npcs};
      if (String(query).includes('kind=police_prisoner') || String(query).includes('kind=police_cuffed')
        || String(query).includes('kind=policedesk')) {
        return {ok: true, interactables: [...world.desks, ...world.interactables]};
      }
      return {ok: true, interactables: world.desks, npcs: world.npcs, vehicles: world.vehicles ?? []};
    },
    readStand: async id => ({ok: true, found: true, target: {id, x: 1, y: 0, z: 1},
      nearestPoint: {x: 1, z: 1}, radius: 2,
      stand: {x: 1, y: 0, z: 1, source: 'walkStand', pathReachableFromPlayer: true},
      tpCheck: {canInteract: true, blockReason: null}}),
    teleport: async () => ({ok: true}),
    alignFacing: async () => ({ok: true, status: 'verified'}),
    readSceneDom: async () => ({
      ok: true, viewport: VIEWPORT, panelIds: world.panelIds, panelCloseRect: RECT,
      policeEquip: world.policeEquip ?? null, policeDuty: world.policeDuty ?? null,
      bribeOffers: world.bribeOffers, downedOverlay: world.downedOverlay, arrestBribe: world.arrestBribe,
      tacticalAction: world.tacticalAction, weaponSlots: world.issuedSlots.map(slot => ({slot, empty: false})),
      bagViews: world.lootOpen ? [{mode: 'loot', takeAllRect: RECT}] : [],
      itemGrids: [], currencyBalances: [
        {kind: 'cash', value: String(world.cash)},
        ...(world.bankOpen ? [{kind: 'deposit', value: String(world.deposit)}] : []),
      ],
      controls: world.giveUpVisible ? [{id: 'giveUp', visible: true, rect: RECT}] : [],
    }),
    physicalPointFromRect: rect => ({ok: true, x: Math.round(rect.x + 1), y: Math.round(rect.y + 1)}),
    tapPhysical: async (x, y) => {
      world.events.push(`tap:${x},${y}`);
      if (world.bribeOffers?.offers?.[0]?.rejectRect) {
        world.bribeOffers = {offers: []};
        world.panelIds = world.panelIds.filter(id => id !== 'bribeOffer');
        return {delivered: true};
      }
      if (world.lootOpen) {
        world.lootOpen = false;
        world.panelIds = world.panelIds.filter(id => id !== 'loot');
        if (world.bankOpen) world.deposit += world.chest;
        else world.cash += world.chest;
        world.chest = 0;
        return {delivered: true};
      }
      if (world.policeDuty?.cancel?.rect && world.panelIds.includes('policeDuty')) {
        world.panelIds = world.panelIds.filter(id => id !== 'policeDuty');
        world.policeDuty = null;
        return {delivered: true};
      }
      if (world.arrestBribe?.present && world.arrestBribe.submitRect) {
        const amount = world.pendingBribe ?? 10_000;
        if (world.bankOpen && world.deposit >= amount && amount >= world.bribeDemand) {
          world.deposit -= amount;
          world.cuffed = false;
          world.alive = false;
          world.arrestBribe = {present: false, submitRect: null, submitDisabled: null, mode: null};
          world.downedOverlay = {present: true, cause: 'bribe', buttons: [{kind: 'primary', disabled: false, rect: RECT}]};
        }
        return {delivered: true};
      }
      if (world.policeEquip?.cards?.[0] && world.panelIds.includes('policeEquip')) {
        if (world.policeEquip.cards[0].selected === true) {
          world.identity = 'police';
          world.panelIds = [];
          world.policeEquip = null;
          world.issuedSlots = ['0'];
        } else {
          world.policeEquip.cards[0].selected = true;
        }
        return {delivered: true};
      }
      if (world.tacticalAction?.rect) {
        world.shoutCount += 1;
        for (const npc of world.npcs) npc.surrendered = true;
      }
      return {delivered: true};
    },
    tapSceneInteract: async (optionId) => {
      world.events.push(`interact:${optionId}`);
      if (optionId === 'duty' && world.identity === 'civilian' && world.chest <= 0) {
        world.panelIds = ['policeEquip'];
        world.policeEquip = {cards: [{preset: 'patrol', locked: false, selected: false, selectRect: RECT}],
          actions: [{kind: 'primary', disabled: false, rect: RECT}]};
      }
      if (optionId === 'duty' && world.identity === 'police') {
        world.panelIds = ['policeDuty'];
        world.policeDuty = {earningsText: `$${world.earnings}`, cancel: {rect: RECT}, confirm: {rect: RECT}};
      }
      if (optionId === 'salary' && world.identity === 'civilian' && world.chest > 0) {
        world.lootOpen = true;
        world.panelIds = ['loot'];
      }
      if (optionId === 'use') {
        world.cuffStarted = true;
        world.interactables = [{id: 'cuffed_1', kind: 'police_cuffed', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1}];
        world.bribeOffers = {offers: [{offerId: 'bot:1', rejectRect: RECT, acceptRect: RECT}]};
        world.panelIds = ['bribeOffer'];
      }
      if (optionId === 'jail' && (world.bribeOffers?.offers ?? []).length === 0) {
        world.interactables = [];
        world.earnings += 15_000;
      }
      return {delivered: true};
    },
    waitFor: null,
    waitIdentity: async expected => {
      const status = await runtime.readStatus();
      return {ok: status.player.identity === expected, status};
    },
    overlayAct: async (action, args) => {
      if (!HUD_DOM_ALLOWED_ACTIONS.includes(action)) throw new Error('env-block: overlay-action-not-allowed');
      world.events.push(`act:${action}`);
      if (action === 'police.surrenderOrShout') {
        world.shoutCount += 1;
        for (const npc of world.npcs) npc.surrendered = true;
      }
      if (action === 'police.surrenderOrShout' && world.identity === 'criminal') {
        world.surrendered = true;
        if ((world.aiOfficers ?? 0) > 0) {
          world.cuffed = true;
          world.arrestBribe = {present: true, submitRect: RECT, submitDisabled: false, mode: 'bribe-ready'};
        }
      }
      if (action === 'police.offerBribe') {
        if (!world.bankOpen || world.deposit < (args?.amount ?? 0)) return {sent: true};
        if ((args?.amount ?? 0) >= world.bribeDemand) {
          world.deposit -= args.amount;
          world.cuffed = false;
          world.alive = false;
          world.downedOverlay = {present: true, cause: 'bribe', buttons: [{kind: 'primary', disabled: false, rect: RECT}]};
        }
      }
      return {sent: true};
    },
    readProductState: async () => world.productState === false
      ? {ok: false, reason: 'product-state-unavailable'}
      : {ok: true, state: {cash: world.cash, deposit: world.deposit, bankOpen: world.bankOpen}},
    economyGm: async (command, params) => {
      world.events.push(`gm:${command}`);
      if (command === 'GM_COMMAND_KIND_DEPOSIT') {
        world.bankOpen = true;
        world.deposit += params?.count ?? 0;
        return {ok: true};
      }
      return {ok: true};
    },
    adminSim: async (command, params) => {
      world.events.push(`gm:${command}`);
      if (command === 'SPAWN_ENEMY' && params?.clear) { world.npcs = []; world.interactables = []; return {ok: true}; }
      if (command === 'SPAWN_ENEMY' && params?.role === 'police') {
        world.aiOfficers = (world.aiOfficers ?? 0) + (params.count ?? 1);
        for (let i = 0; i < (params.count ?? 1); i += 1) {
          world.npcs.push({id: `cop_${world.aiOfficers - i}`, alive: true, faction: 'police', surrendered: false, cuffed: false, dist2d: 3 + i, hp: 100});
        }
        if (world.identity === 'criminal' && world.surrendered) {
          world.cuffed = true;
          world.arrestBribe = {present: true, submitRect: RECT, submitDisabled: false, mode: 'bribe-ready'};
        }
        return {ok: true};
      }
      if (command === 'SPAWN_ENEMY') {
        world.npcs.push({id: 'bot_1', alive: true, faction: 'criminal', surrendered: false, cuffed: false, dist2d: 2, hp: 40});
        world.interactables = [{id: 'prisoner_1', kind: 'police_prisoner', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1}];
        return {ok: true};
      }
      if (command === 'AI_CONTROL') return {ok: true};
      if (command === 'PLAYER_STATE' && params?.state === 'dead') {
        world.alive = false; world.hp = 0; world.deathEmitted = false;
        return {ok: true};
      }
      return {ok: true};
    },
    selfDamage: async amount => {
      world.hp = Math.max(0, world.hp - amount);
      if (world.hp <= 0) {
        world.alive = true; world.hp = 1; world.giveUpVisible = true;
      }
      return {ok: true};
    },
    holdControl: async id => {
      world.events.push(`hold:${id}`);
      if (id === 'giveUp') {
        world.alive = false; world.hp = 0; world.deathEmitted = true;
        world.issuedSlots = [];
        world.downedOverlay = {present: true, cause: 'death', buttons: [
          {kind: Date.now() >= world.cityReadyAt ? 'primary' : 'unavailable',
            disabled: Date.now() < world.cityReadyAt, rect: RECT},
        ]};
      }
      return {delivered: true};
    },
    ...overrides,
  };
  runtime.waitFor = waitForFactory(world);
  return runtime;
}

test('whitelist now allows product shout/bribe/giveUp fallbacks used by police specs', () => {
  for (const action of ['police.surrenderOrShout', 'police.offerBribe', 'police.confirmBribeExit', 'ctl.giveUp']) {
    assert.equal(HUD_DOM_ALLOWED_ACTIONS.includes(action), true, action);
  }
});

test('ensureAmbientClear closes hintCard without confirming policeBackup', async () => {
  const world = createWorld({identity: 'police', topPanel: 'hintCard'});
  const runtime = fakeRuntime(world);
  const cleared = await ensureAmbientClear(runtime);
  assert.equal(cleared.ok, true);
  assert.equal(world.topPanel, null);
  assert.equal(world.identity, 'police');

  const backup = createWorld({identity: 'civilian', topPanel: 'policeBackup'});
  backup.confirmBackup = false;
  const closed = await ensureAmbientClear(fakeRuntime(backup));
  assert.equal(closed.ok, true);
  assert.equal(backup.identity, 'civilian');
  assert.equal(backup.identityChangedByConfirm, false);
});

test('ensureAmbientClear fails closed when dismiss changes identity', async () => {
  const world = createWorld({identity: 'civilian', topPanel: 'policeBackup'});
  const runtime = fakeRuntime(world, {
    dismissBlockingPanels: async () => {
      world.identity = 'police';
      return {ok: true, done: false, stuckReason: 'dismiss-panel-identity-changed'};
    },
  });
  const cleared = await ensureAmbientClear(runtime);
  assert.equal(cleared.ok, false);
  assert.equal(cleared.reason, 'dismiss-panel-identity-changed');
});

test('preparePoliceDesk clears hintCard first and binds the live desk menu', async () => {
  const world = createWorld({topPanel: 'hintCard'});
  const desk = await preparePoliceDesk(fakeRuntime(world), {timeoutMs: 0});
  assert.equal(world.events.includes('close:hintCard'), true);
  assert.equal(desk.ok, true);
  assert.equal(desk.desk.id, 'desk_1');
});

test('shoutSurrender prefers tactical touch and spawn waits for surrendered', async () => {
  const world = createWorld({identity: 'police'});
  const runtime = fakeRuntime(world);
  const spawned = await spawnSurrenderedTarget(runtime, {timeoutMs: 50});
  assert.equal(spawned.ok, true);
  // Armed camper needs >=2 standing police in 25m (`answerShout`); the helper
  // must spawn 2 frozen support cops before shouting (player makes the 3rd).
  assert.equal(spawned.supportCops.length, 2);
  assert.equal(world.npcs.find(npc => npc.id === spawned.target.id)?.surrendered, true);
  assert.equal(world.events.some(event => event.startsWith('tap:')), true);
});

test('spawnSurrenderedTarget reads unfiltered npcs and steps to station entrance when indoors', async () => {
  // RN-040 real-device regression: `kind=criminal` QA query returned no fresh
  // row although GM spawned the camper. Also, when indoors at the station desk
  // `(508.25, 830.75)`, step out to the open entrance BEFORE spawning so bots
  // spawn outdoors with clean LOS (no post-spawn TP; officer walks to cuff).
  const world = createWorld({identity: 'police'});
  const runtime = fakeRuntime(world, {
    readStatus: async () => ({
      ok: true, scene: {locId: 'roam'},
      connection: {realmId: '5', realmEpoch: 3, wireEpoch: 7, initLoadGen: 2, locSeq: 4},
      player: {identity: world.identity, alive: true, hp: 100, cuffed: false, surrendered: false,
        x: 508.25, y: 0.31, z: 830.75, grounded: true, swimming: false, inVehicle: false, speed: 0},
    }),
    readEntities: async (query = '') => {
      if (String(query).includes('kind=criminal')) return {ok: true, npcs: []};
      return {ok: true, interactables: world.desks, npcs: world.npcs, vehicles: []};
    },
    teleport: async point => { world.entranceTp = point; return {ok: true}; },
  });
  const spawned = await spawnSurrenderedTarget(runtime, {timeoutMs: 50});
  assert.equal(spawned.ok, true);
  assert.equal(spawned.target.faction, 'criminal');
  assert.equal(spawned.probe.total >= 1, true);
  assert.equal(spawned.entranceTp?.ok, true);
  assert.equal(world.entranceTp.x, 520);
  assert.equal(world.entranceTp.z, 831.5);
});

test('spawnSurrenderedTarget times out when shout never lands', async () => {
  const world = createWorld({identity: 'police'});
  world.tacticalAction = {present: false, hidden: true, rect: null};
  const runtime = fakeRuntime(world, {
    overlayAct: async () => ({sent: false}),
  });
  const spawned = await spawnSurrenderedTarget(runtime, {timeoutMs: 20});
  assert.equal(spawned.ok, false);
  assert.equal(spawned.reason, 'shout-not-delivered');
});

test('cuffLiveTarget fails closed without a live prisoner row', async () => {
  const world = createWorld({identity: 'police'});
  const cuff = await cuffLiveTarget(fakeRuntime(world), {timeoutMs: 20});
  assert.equal(cuff.ok, false);
  assert.equal(cuff.reason, 'live-prisoner-interactable-unavailable');
});

test('rejectBribeOffer uses the auto-opened bot panel and keeps the target cuffed', async () => {
  const world = createWorld({identity: 'police'});
  world.bribeOffers = {offers: [{offerId: 'bot:1', rejectRect: RECT, acceptRect: RECT}]};
  world.interactables = [{id: 'cuffed_1', kind: 'police_cuffed', enabled: true, hidden: false, x: 1, y: 0, z: 1, dist2d: 1}];
  const runtime = fakeRuntime(world, {
    tapPhysical: async () => { world.bribeOffers = {offers: []}; return {delivered: true}; },
  });
  const rejected = await rejectBribeOffer(runtime);
  assert.equal(rejected.ok, true);
  assert.equal(world.interactables[0].kind, 'police_cuffed');
});

test('submitArrestBribe retries after AI refuse using nextBribeAmount', async () => {
  const world = createWorld({identity: 'criminal', bribeDemand: 20_000, bankOpen: true, deposit: 50_000});
  world.cuffed = true;
  world.arrestBribe = {present: true, submitRect: RECT, submitDisabled: false, mode: 'bribe-ready'};
  const runtime = fakeRuntime(world);
  world.pendingBribe = 10_000;
  const first = await submitArrestBribe(runtime, {amount: 10_000});
  assert.equal(first.ok, true);
  assert.equal(world.cuffed, true);
  const raised = nextBribeAmount(10_000);
  world.pendingBribe = raised;
  const second = await submitArrestBribe(runtime, {amount: raised});
  assert.equal(second.ok, true);
  assert.equal(world.cuffed, false);
});

test('PLAYER_STATE dead does not emit copDied; product death path does', async () => {
  const gm = createWorld({identity: 'police', issuedSlots: ['0']});
  await fakeRuntime(gm).adminSim('PLAYER_STATE', {state: 'dead'});
  assert.equal(gm.alive, false);
  assert.equal(gm.deathEmitted, false);
  assert.deepEqual(gm.issuedSlots, ['0']);

  const real = createWorld({identity: 'police', hp: 40, issuedSlots: ['0']});
  const killed = await killPoliceThroughProductDeath(fakeRuntime(real), {timeoutMs: 3000});
  assert.equal(killed.ok, true);
  assert.equal(real.deathEmitted, true);
  assert.deepEqual(real.issuedSlots, []);
  const loss = evaluatePoliceDeathLoss({identity: 'police', alive: false,
    issuedBefore: ['0'], issuedAfterDeath: real.issuedSlots, downedCause: 'death'});
  assert.equal(loss.ok, true);
});

test('chooseDeathCity waits out the cooldown primary button', async () => {
  const world = createWorld({identity: 'police'});
  world.downedOverlay = {present: true, cause: 'death', buttons: [
    {kind: 'unavailable', disabled: true, rect: RECT},
  ]};
  const runtime = fakeRuntime(world);
  const blocked = await chooseDeathCity(runtime, {timeoutMs: 20});
  assert.equal(blocked.ok, false);
  world.downedOverlay.buttons = [{kind: 'primary', disabled: false, rect: RECT}];
  const ready = await chooseDeathCity(runtime, {timeoutMs: 20});
  assert.equal(ready.ok, true);
});

test('salary claim accepts bank deposit and chest block refuses empty chest', () => {
  const bank = evaluateSalaryClaim({panelOpened: true, takeAllDelivered: true, panelClosed: true,
    cashBefore: 50, cashAfter: 50, depositBefore: 10, depositAfter: 15010});
  assert.equal(bank.ok, true);
  assert.equal(evaluateChestBlock({dutyBlocked: false}).ok, false);
  const civilian = evaluateDeskMenu({ok: true, hudMenu: {id: 'inter:desk', options: [
    {id: 'duty', blocked: '请先领完执勤奖励'}, {id: 'salary'},
  ]}}, {expect: {duty: 'start'}});
  assert.equal(civilian.reasons.includes('duty-blocked'), true);
});

test('joinDutyThroughDesk reuses an already-on-duty account', async () => {
  const world = createWorld({identity: 'police'});
  const joined = await joinDutyThroughDesk(fakeRuntime(world));
  assert.equal(joined.ok, true);
  assert.equal(joined.reused, true);
});

test('waitPanels-style timeout and undelivered shout stay fail-closed', async () => {
  const world = createWorld({identity: 'police'});
  world.tacticalAction.rect = null;
  const runtime = fakeRuntime(world, {overlayAct: async () => { throw new Error('env-block: overlay-action-not-allowed'); }});
  const shout = await shoutSurrender(runtime);
  assert.equal(shout.ok, false);
});

test('cuff auto-opens bribeOffer and jail stays blocked until the offer is rejected', async () => {
  const world = createWorld({identity: 'police'});
  const runtime = fakeRuntime(world);
  const spawned = await spawnSurrenderedTarget(runtime, {timeoutMs: 50});
  assert.equal(spawned.ok, true);
  const cuff = await cuffLiveTarget(runtime, {timeoutMs: 80});
  assert.equal(cuff.ok, true);
  assert.equal(cuff.bribeOfferOpen, true);
  const blockedJail = await runtime.tapSceneInteract('jail');
  assert.equal(blockedJail.delivered, true);
  assert.equal(world.interactables[0].kind, 'police_cuffed');
  const rejected = await rejectBotBribeIfOpen(runtime);
  assert.equal(rejected.ok, true);
  await runtime.tapSceneInteract('jail');
  assert.equal(world.interactables.length, 0);
  assert.equal(world.earnings, 15_000);
});

test('RN-042 income requires jail plus a positive duty-dialog earnings readout', async () => {
  const world = createWorld({identity: 'police'});
  const runtime = fakeRuntime(world);
  await spawnSurrenderedTarget(runtime, {timeoutMs: 50});
  const cuff = await cuffLiveTarget(runtime, {timeoutMs: 80});
  assert.equal(cuff.ok, true);
  await rejectBotBribeIfOpen(runtime);
  await runtime.tapSceneInteract('jail');
  world.interactables = [];
  const sampled = await sampleDutyEarnings(runtime);
  assert.equal(sampled.ok, true);
  assert.equal(evaluateShiftIncome({jailed: true, earnings: sampled.earnings}).ok, true);
  assert.equal(evaluateShiftIncome({jailed: true, earnings: 0}).ok, false);
});

test('leftover chest blocks join until claimPendingSalary empties it', async () => {
  const world = createWorld({identity: 'civilian', chest: 15_000, bankOpen: true, deposit: 0});
  const runtime = fakeRuntime(world);
  const blocked = await joinDutyThroughDesk(runtime);
  // joinDutyThroughDesk claims the leftover chest first, then joins.
  assert.equal(blocked.ok, true);
  assert.equal(world.chest, 0);
  assert.equal(world.identity, 'police');
});

test('claimPendingSalary fails closed when the loot take-all control is missing', async () => {
  const world = createWorld({identity: 'civilian', chest: 15_000});
  const runtime = fakeRuntime(world, {
    readSceneDom: async () => ({
      ok: true, viewport: VIEWPORT, panelIds: world.lootOpen ? ['loot'] : [],
      bagViews: world.lootOpen ? [{mode: 'loot', takeAllRect: null}] : [],
      policeEquip: null, policeDuty: null, bribeOffers: null,
      downedOverlay: world.downedOverlay, arrestBribe: world.arrestBribe,
      tacticalAction: world.tacticalAction, weaponSlots: [], itemGrids: [], controls: [],
    }),
  });
  const claimed = await claimPendingSalary(runtime);
  assert.equal(claimed.ok, false);
  assert.equal(claimed.reason, 'salary-take-all-unexposed');
});

test('waitAiArrest requires player surrender before AI cuff', async () => {
  const idle = createWorld({identity: 'criminal'});
  const idleRuntime = fakeRuntime(idle, {
    overlayAct: async () => ({sent: false}),
  });
  const missed = await waitAiArrest(idleRuntime, {timeoutMs: 40});
  assert.equal(missed.ok, false);
  assert.equal(missed.reason, 'surrender-not-delivered');

  const world = createWorld({identity: 'criminal'});
  const arrested = await waitAiArrest(fakeRuntime(world), {timeoutMs: 80});
  assert.equal(arrested.ok, true);
  assert.equal(world.surrendered, true);
  assert.equal(world.cuffed, true);
});

test('playerSurrender is a no-op when already surrendered', async () => {
  const world = createWorld({identity: 'criminal', surrendered: true});
  const result = await playerSurrender(fakeRuntime(world));
  assert.equal(result.ok, true);
  assert.equal(result.already, true);
});

test('ensureBribeFunds never grants money and preserves balance failures', async () => {
  const funded = createWorld({identity: 'criminal', bankOpen: true, deposit: 100_000});
  const enough = await ensureBribeFunds(fakeRuntime(funded), {minDeposit: 100_000});
  assert.equal(enough.ok, true);
  assert.equal(enough.granted, false);
  assert.equal(funded.events.some(e => e.startsWith('gm:')), false);

  const insufficient = createWorld({identity: 'criminal', bankOpen: true, deposit: 0});
  const denied = await ensureBribeFunds(fakeRuntime(insufficient), {minDeposit: 100_000});
  assert.equal(denied.status, 'data-precondition');
  assert.equal(denied.reason, 'bribe-deposit-insufficient');
  assert.equal(insufficient.deposit, 0);
  assert.equal(insufficient.events.some(e => e.startsWith('gm:')), false);

  const closed = createWorld({identity: 'criminal', bankOpen: false, deposit: 0});
  const closedResult = await ensureBribeFunds(fakeRuntime(closed), {minDeposit: 100_000});
  assert.equal(closedResult.status, 'data-precondition');
  assert.equal(closedResult.reason, 'bank-not-open');
  assert.equal(closed.events.some(e => e.startsWith('gm:')), false);

  const unreadable = createWorld({identity: 'criminal'});
  const unreadableRuntime = fakeRuntime(unreadable, {
    readProductState: async () => ({ok: false}),
    readSceneDom: async () => null,
  });
  const invalid = await ensureBribeFunds(unreadableRuntime, {minDeposit: 100_000});
  assert.equal(invalid.status, 'oracle-invalid');
  assert.equal(unreadable.events.some(e => e.startsWith('gm:')), false);
});

test('waitBribeAccepted refuses a jail release that never shows the bribe overlay', async () => {
  const world = createWorld({identity: 'criminal', bankOpen: true, deposit: 50_000, bribeDemand: 10_000});
  world.cuffed = true;
  world.arrestBribe = {present: true, submitRect: RECT, submitDisabled: false, mode: 'bribe-ready'};
  const runtime = fakeRuntime(world);
  const accepted = await waitBribeAccepted(runtime, {timeoutMs: 20});
  assert.equal(accepted.ok, false);

  world.cuffed = false;
  world.aiJailed = true;
  const jailed = evaluateBribeRelease({status: await runtime.readStatus(), overlayCause: null});
  assert.equal(jailed.reason, 'bribe-departure-not-shown');

  await submitArrestBribe(runtime, {amount: 10_000});
  const released = await waitBribeAccepted(runtime, {timeoutMs: 40});
  assert.equal(released.ok, true);
  assert.equal(evaluateDepositDebit({depositBefore: 50_000, depositAfter: world.deposit}).ok, true);
});

test('unknown ambient panel stays fail-closed and does not change identity', async () => {
  const world = createWorld({identity: 'civilian', topPanel: 'policeEquip'});
  const runtime = fakeRuntime(world);
  const cleared = await ensureAmbientClear(runtime);
  assert.equal(cleared.ok, true);
  assert.equal(world.identity, 'civilian');
  assert.equal(world.topPanel, 'policeEquip');
});

test('joinDutyThroughDesk constructs duty from a civilian account', async () => {
  const world = createWorld({identity: 'civilian'});
  const joined = await joinDutyThroughDesk(fakeRuntime(world));
  assert.equal(joined.ok, true);
  assert.equal(joined.reused, false);
  assert.equal(world.identity, 'police');
});
