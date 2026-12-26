/**
 * Deterministic, in-memory Fake of the product economy state machine.
 *
 * Industry methods used here (see docs/redname-workflow/经验与迭代.md:1959 for
 * the already-proven PC-mobile simulation route):
 *  - Fake / reference model: a working lightweight implementation of the
 *    product's command transitions, not a stub with fixed answers.
 *  - Model-based / stateful simulation: seeded operation sequences are compared
 *    against a simple reference model and invariants after every step.
 *  - Virtual clock + injected wait: laundering slices that take ~167s on device
 *    settle in microseconds offline.
 *  - Fault injection: stripped oracle, rejected GM, dead overlay bridge,
 *    identity drift and polling timeouts.
 *
 * The transitions mirror (but do NOT replace) the product source:
 * `core/systems/playerWallet.ts:55-116`, `core/systems/economy/bank.ts:95-203`,
 * `portableLaundering.ts:23-25,117-200`, `research.ts:149-232`,
 * `barter.ts:130-198`, `shops.ts:285-333`, and the GM receipt mapping in
 * `server/gamesvr/room.ts:7460-7483`. This module never touches a device,
 * network, credentials or the product process.
 */
import {ECONOMY_RULES, lennyCleanOf, evaluateNoChange, evaluateBarterEligibility} from './economy-rules.mjs';
import {validateEconomyArgs} from './economy-actions.mjs';
import {economyCaseConfig} from './economy-cases.mjs';

const DEFAULT_STATE = Object.freeze({
  cash: 0, deposit: 0, bankOpen: false, identity: 'civilian',
  lennyDebt: 1_000_000, lennyPaid: false, lennyCash: 0, lennyInvCount: 0,
  launder: {remaining: 0, total: 0, credited: 0, progress: 0, startedAtMs: null,
    processed: 0, damaged: 0, deviceId: null},
  tree: [], freeResearch: false, years: 20, sentenceYears: null,
  sceneLocId: 'roam', sceneKind: 'city',
});

/** Seeded PRNG so every failing sequence can be reproduced from its seed. */
export function seeded(seed = 1) {
  let s = (Number(seed) || 1) >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}

/** Reference model for property/model-based checks: intentionally dumb. */
export function referenceModel(state = DEFAULT_STATE) {
  return {
    cash: state.cash, deposit: state.deposit, lennyCash: state.lennyCash,
    bankOpen: state.bankOpen, tree: [...(state.tree ?? [])],
  };
}

/** Bounded non-negative invariant check after any transition. */
export function checkInvariants(before, after) {
  const keys = ['cash', 'deposit', 'lennyCash', 'lennyDebt'];
  const violations = [];
  for (const key of keys) {
    if (!Number.isFinite(after?.[key]) || after[key] < 0) violations.push(`${key}-invalid-${after?.[key]}`);
  }
  if (after?.launder && Number.isFinite(after.launder.remaining) && after.launder.remaining < 0)
    violations.push('launder-remaining-negative');
  if (before && after && !Number.isFinite(before.cash)) violations.push('before-cash-invalid');
  return {ok: violations.length === 0, violations};
}

export class EconomySimulator {
  constructor({state = {}, rules = ECONOMY_RULES, dictionaries = {}, recipes = null, nodes = null,
    shopPrice = 213, seed = 1, faults = {}} = {}) {
    this.rules = rules;
    this.dictionaries = dictionaries;
    this.recipes = recipes;
    this.nodes = nodes;
    this.shopPrice = shopPrice;
    this.seed = seed;
    this.rand = seeded(seed);
    this.faults = {productStateUnavailable: false, gmReject: null, overlayNotSent: false,
      identityDrift: false, ...faults};
    this.state = structuredClone({...DEFAULT_STATE, ...state});
    this.materials = {};
    this.events = [];
    this.virtualSeconds = 0;
  }

  snapshot() {
    if (this.faults.productStateUnavailable) return {ok: false, reason: 'product-state-unavailable'};
    return {ok: true, state: structuredClone(this.state)};
  }

  status() {
    return {ok: true, player: {identity: this.faults.identityDrift ? 'police' : this.state.identity},
      scene: {locId: this.state.sceneLocId}};
  }

  /** Product command transition; returns a bridge-style receipt. */
  apply(action, args = {}) {
    const valid = validateEconomyArgs(action, args);
    if (!valid.ok) return {ok: false, reason: valid.reason};
    const s = this.state;
    const l = s.launder;
    const recipe = (this.recipes ?? []).find(r => r.id === args.id);
    const ingredientRows = ing => (Array.isArray(ing?.ids) ? ing.ids[0] : ing?.id);
    const refuse = reason => { this.events.push({event: 'refuse', action, args, reason}); return {ok: false, reason}; };
    this.events.push({event: 'command', action, args});
    switch (action) {
      case 'economy.openBank': {
        if (s.bankOpen) return refuse('already-open');
        if (s.cash < this.rules.bankOpenFee) return refuse('noCash');
        s.cash -= this.rules.bankOpenFee; s.bankOpen = true; break;
      }
      case 'economy.withdrawDeposit': {
        if (!s.bankOpen || s.deposit < args.amount) return refuse('noCredits');
        s.deposit -= args.amount; s.cash += args.amount; break;
      }
      case 'economy.loadLaunderer': {
        if (!s.bankOpen || s.cash < args.amount || args.amount > this.rules.washBatchCap || l.remaining > 0)
          return refuse('load-blocked');
        s.cash -= args.amount;
        l.remaining = args.amount; l.total = args.amount; l.credited = 0; l.processed = 0;
        l.startedAtMs = this.virtualSeconds * 1000; break;
      }
      case 'economy.stashCash': {
        if (s.cash < args.amount || s.lennyCash + args.amount > this.rules.stashCap) return refuse('stash-cap');
        s.cash -= args.amount; s.lennyCash += args.amount; break;
      }
      case 'economy.withdrawCash': {
        if (s.lennyCash < args.amount) return refuse('stash-empty');
        s.lennyCash -= args.amount; s.cash += args.amount; break;
      }
      case 'economy.repayLenny': {
        if (!s.bankOpen || s.deposit < args.amount || args.amount > s.lennyDebt) return refuse('noCredits');
        s.deposit -= args.amount; s.lennyDebt -= args.amount;
        if (s.lennyDebt === 0) s.lennyPaid = true;
        break;
      }
      case 'economy.research': {
        if (s.tree.includes(args.id)) return refuse('already-researched');
        const node = (this.nodes ?? []).find(n => n.id === args.id);
        if (!node) return refuse('unknown-research');
        if (Number(node.years ?? 0) > (s.sentenceYears ?? s.years ?? 0)) return refuse('heat-insufficient');
        const price = s.freeResearch ? 0 : Number(node.research ?? 0);
        if (s.cash < price) return refuse('noCash');
        s.cash -= price; s.tree.push(args.id); break;
      }
      case 'economy.barter': {
        if (!recipe) return refuse('unknown-recipe');
        const materials = Object.fromEntries((recipe.ingredients ?? [])
          .map(ing => [ingredientRows(ing), this.materials[ingredientRows(ing)] ?? 0]));
        const verdict = evaluateBarterEligibility({recipe, cash: s.cash, materials, bagRoom: 2});
        if (!verdict.ok) return refuse(verdict.reason);
        s.cash -= recipe.cash;
        for (const ing of recipe.ingredients ?? [])
          this.materials[ingredientRows(ing)] = (this.materials[ingredientRows(ing)] ?? 0) - (ing.count ?? 1);
        break;
      }
      case 'economy.buy': {
        const paid = Number.isFinite(args.qty) ? this.shopPrice * args.qty : this.shopPrice;
        if (s.cash < paid) return refuse('noCash');
        s.cash -= paid; break;
      }
      default: return refuse('unknown-command');
    }
    return {ok: true, reason: null, state: this.snapshot().state};
  }

  /** GM setup receipts (setup-only, recorded as events). */
  gm(command, {targetId = null, count = null} = {}) {
    if (this.faults.gmReject === command) return {ok: false, status: 403, reason: 'permission_denied'};
    const s = this.state;
    this.events.push({event: 'gm', command, targetId, count});
    switch (command) {
      case 'GM_COMMAND_KIND_CASH': s.cash += 100000; break;
      case 'GM_COMMAND_KIND_DEPOSIT': s.bankOpen = true; s.deposit += 500000; break;
      case 'GM_COMMAND_KIND_GIVE':
        if (!targetId) return {ok: false, reason: 'gm-target-required'};
        this.materials[targetId] = (this.materials[targetId] ?? 0) + (count || 1); break;
      case 'GM_COMMAND_KIND_TREE': s.tree = (this.nodes ?? []).map(n => n.id); break;
      default: return {ok: false, reason: 'gm-command-unknown'};
    }
    return {ok: true, status: 200};
  }

  /** Advance virtual time; at most one slice per call keeps traces reproducible. */
  tick(seconds = 1) {
    this.virtualSeconds += seconds;
    const l = this.state.launder;
    if (l.remaining <= 0) return {slices: 0};
    const rate = this.rules.washSliceDirty === 10000 ? 60 : 60;
    const available = Math.min(l.remaining, rate * seconds);
    const slices = Math.min(1, Math.floor(available / this.rules.washSliceDirty),
      Math.floor(l.remaining / this.rules.washSliceDirty));
    if (slices <= 0) return {slices: 0};
    const dirty = slices * this.rules.washSliceDirty;
    const clean = slices * lennyCleanOf(this.rules.washSliceDirty, this.rules);
    l.remaining -= dirty; l.processed += dirty; l.credited += clean;
    this.state.deposit += clean;
    l.progress = l.total > 0 ? (l.total - l.remaining) / l.total : 0;
    this.events.push({event: 'wash-slice', dirty, clean, atSeconds: this.virtualSeconds});
    return {slices, dirty, clean};
  }

  setIdentity(to) { this.state.identity = to; this.events.push({event: 'identity', to}); }
  log() { return structuredClone(this.events); }
}

/** Build the injected IO + runtime surface required by `economy-cases.mjs` steps. */
export function createSimulatedIo(sim, {caseId, scene = 'city', movement = null,
  virtualSecondsPerWait = 200, dictionaries = {}, marketCards = null} = {}) {
  const gates = {};
  const steps = [];
  const shots = [];
  const io = {
    readProductState: () => Promise.resolve(sim.snapshot()),
    readStatus: () => Promise.resolve(sim.status()),
    readUi: () => Promise.resolve({
      ok: true, panelsOpen: false, topPanel: null,
      hudMenu: {id: 'inter:bank_teller', options: [
        {id: 'open', blocked: sim.faults.identityDrift ? null
          : (sim.state.identity === 'civilian' ? null : 'civilian-only')},
        {id: 'withdraw', blocked: sim.faults.identityDrift || sim.state.bankOpen ? null : '需要银行账户'}]},
      market: {open: true, cards: marketCards ?? [{offer: 'pistol_mk1', state: 'available', price: `$${sim.shopPrice}`}]},
    }),
    readEntities: () => Promise.resolve({ok: true, interactables: [
      {id: 'bank_teller', kind: 'bank', enabled: true, hidden: false, dist2d: 1},
      {id: 'lenny', kind: 'lenny', enabled: true, hidden: false, dist2d: 1},
    ]}),
    readStand: id => Promise.resolve({ok: true, id, nearestPoint: {x: 0, y: 0, z: 0}}),
    readSceneDom: () => Promise.resolve({ok: true}),
    economyGm: (command, options) => Promise.resolve(sim.gm(command, options)),
    adminSim: () => Promise.resolve({ok: true}),
    setIdentity: to => { sim.setIdentity(to); return Promise.resolve({ok: true}); },
    waitIdentity: () => Promise.resolve({ok: true}),
    setIdentityBaseline: () => Promise.resolve({ok: true}),
    restoreIdentityBaseline: () => { sim.setIdentity('civilian'); return Promise.resolve({ok: true}); },
    teleport: () => Promise.resolve({ok: true}),
    alignFacing: () => Promise.resolve({ok: true}),
    dismissHintCards: () => Promise.resolve({ok: true}),
    dismissBlockingPanels: () => Promise.resolve({ok: true}),
    tapSceneInteract: (optionId, options) => { sim.events.push({event: 'touch-interact', optionId, options}); return Promise.resolve({ok: true}); },
    holdSceneInteract: () => Promise.resolve({ok: true}),
    tapControl: () => Promise.resolve({ok: true}),
    holdControl: () => Promise.resolve({ok: true}),
    // Bridge receipt means "message delivered", NOT "product accepted": a
    // product refusal (e.g. stash cap, insufficient heat) still returns sent:true
    // and leaves the wallet untouched (hostBridgeController.ts:1013-1024).
    overlayAct: (action, args) => {
      if (sim.faults.overlayNotSent) return Promise.resolve({sent: false, reason: 'overlay-bridge-unavailable'});
      sim.apply(action, args);
      return Promise.resolve({sent: true, reason: null});
    },
    takeScreenshot: name => { shots.push(name); return Promise.resolve({ok: true}); },
    setGate: (key, value) => { gates[key] = value; },
    setStep: (id, row) => { steps.push({id, ...row}); },
    recordEvent: event => { sim.events.push(event); },
    registerCleanupHook: () => {},
    devicePid: 1234,
    baseline: {identity: 'civilian'},
  };
  const runtime = {devicePid: 1234, baseline: {identity: 'civilian'},
    takeScreenshot: io.takeScreenshot, readStatus: io.readStatus};
  const result = {caseId, status: 'env-block', gates, steps, economy: {scene, oracle: 'pending', setup: null},
    screenshots: {entries: []}};
  let virtualMs = 0;
  const config = economyCaseConfig(caseId, {}, {
    movement: movement ?? {gotoInteract: () => Promise.resolve({ok: true, simulated: true})},
    wait: async () => { sim.tick(virtualSecondsPerWait); },
    now: () => (virtualMs += 1),
    dictionaries,
  });
  return {io, runtime, result, config, gates, steps, shots};
}

/**
 * Replay one case's setup + business step offline (S2 + S3) with injected IO.
 * Returns the observable outcome; never swallows a thrown oracle/business error.
 */
export async function replayScenario(caseId, {sim, ...options} = {}) {
  const ctx = createSimulatedIo(sim, {caseId, ...options});
  const cfg = ctx.config;
  const setupStep = cfg.steps.find(step => step.id === 'S2');
  const businessStep = cfg.steps.find(step => step.id === 'S3');
  const call = step => step.run({io: ctx.io, runtime: ctx.runtime, result: ctx.result, config: cfg});
  try {
    await call(setupStep);
    await call(businessStep);
    return {ok: true, result: ctx.result, gates: ctx.gates, shots: ctx.shots,
      state: sim.snapshot().state, events: sim.log()};
  } catch (error) {
    return {ok: false, reason: String(error?.message ?? error), result: ctx.result,
      gates: ctx.gates, shots: ctx.shots, state: sim.snapshot().state, events: sim.log()};
  }
}
