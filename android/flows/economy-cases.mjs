/**
 * Scenario registry for Android RN-051..RN-058 (module 09 经济、银行与洗钱).
 *
 * One registry + one driver (`economy-case.mjs`) + one step library
 * (`economy-steps.mjs`) keeps eight independently executable specs small and
 * consistent. Each entry owns only its business semantics: scene, setup GM
 * commands, gates, real product actions and pure verdicts.
 *
 * Robustness: every amount assertion uses `readEconomySnapshot` (product
 * `PlayerState`) plus an offline-tested pure verdict; no translated text,
 * selector or coordinates decide pass/fail.
 * Stability: GM commands are setup-only and recorded; identity baseline is
 * restored; bounded polling replaces fixed waits; scenes are entered directly.
 * Flexibility: target ids, nodes and recipes are selected from runtime QA
 * entities / product dictionaries, never hard-coded into the spec.
 * Independent executability: `runEconomyCase` bootstraps lease/QA/Admin, enters
 * the declared scene, constructs prerequisites and cleans up on every run.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ECONOMY_RULES, evaluateBankOpening, evaluateWithdrawParity,
  evaluateTellerFactionBlock, evaluateWashLoad, evaluateWashSlice,
  evaluateStashLimit, evaluateStashParity, evaluateRepayment,
  evaluateResearchEligibility, evaluateBarterEligibility, evaluateShopPurchase,
  evaluateNoChange} from './economy-rules.mjs';
import {prepareEconomySetup, waitEconomyState} from './economy-case.mjs';
import {requireOracle, normalizeOnFoot, gotoInteract, readMenu,
  submitAct, assertVerdict, captureShot, restoreIdentity} from './economy-steps.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Product dictionaries are read-only inputs; may be overridden for another checkout. */
const dictionary = name => {
  const base = process.env.RN_ECONOMY_DICT_DIR
    || path.resolve(repoRoot, '../../redname/shared/dictionaries');
  return JSON.parse(readFileSync(path.join(base, name), 'utf8'));
};

/**
 * Read a product dictionary list without hard-coding its wrapper key.
 * Dictionaries are hot-reloaded on the product side (`levelBlueprints.ts`), so
 * the harness accepts `{nodes:[...]}`, `{recipes:[...]}`, a bare array or a
 * single named array field, and fails closed on anything else.
 */
export function dictionaryList(doc, keys = []) {
  if (Array.isArray(doc)) return doc;
  if (!doc || typeof doc !== 'object') return [];
  for (const key of keys) if (Array.isArray(doc[key])) return doc[key];
  const nested = Object.values(doc).find(value => Array.isArray(value) && value.length
    && value.every(item => item && typeof item === 'object'));
  return Array.isArray(nested) ? nested : [];
}

/** Pick a research node unlocked by heat/prerequisites/wallet and one heat-blocked node. */
export function selectResearchNodes(nodes = [], {unlocked = [], years = 0, dirtyTotal = 0, place = 'motel'} = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const eligible = list.find(node => node && node.id && node.enabled !== false
    && !unlocked.includes(node.id)
    && (node.requires ?? []).every(id => unlocked.includes(id))
    && evaluateResearchEligibility({node, years, dirtyTotal, place, unlocked}).ok);
  const heatBlocked = list.find(node => node && node.id && !unlocked.includes(node.id)
    && Number(node.years ?? 0) > years);
  return {eligible: eligible ?? null, heatBlocked: heatBlocked ?? null};
}

/** Normalize product dictionary ingredients into `{itemId, count, filled}` rows. */
export function barterIngredients(recipe) {
  return (Array.isArray(recipe?.ingredients) ? recipe.ingredients : []).map(ing => ({
    itemId: (Array.isArray(ing?.ids) && typeof ing.ids[0] === 'string' && ing.ids[0]) ? ing.ids[0]
      : (typeof ing?.id === 'string' ? ing.id : null),
    count: Number.isInteger(ing?.count) && ing.count > 0 ? ing.count : 1,
    filled: ing?.filled === true,
  })).filter(row => row.itemId);
}

/**
 * Pick an affordable recipe, preferring one with material ingredients: the
 * case must exercise material/cash/bag insufficiencies, and GM GIVE can grant
 * the materials (barter-rules.json uses ingredients[].ids).
 */
export function selectBarterRecipe(recipes = [], {cash = 0} = {}) {
  const affordable = (Array.isArray(recipes) ? recipes : []).filter(recipe => recipe && recipe.id
    && Number.isFinite(recipe.cash) && recipe.cash > 0 && recipe.cash <= cash);
  return affordable.find(recipe => (recipe.ingredients ?? []).length > 0) ?? affordable[0] ?? null;
}

/** Parse a product QA price projection (`"$1,250"`) into a finite amount. */
export function parseShopPrice(value) {
  const match = /\$?\s*([\d,]+(?:\.\d+)?)/.exec(typeof value === 'string' ? value : '');
  if (!match) return null;
  const amount = Number(match[1].replaceAll(',', ''));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

/** Choose the first priced semantic shop offer from `/__qa/ui market.cards`. */
export function selectShopEntry(market) {
  const cards = Array.isArray(market?.cards) ? market.cards : [];
  for (const card of cards) {
    const amount = parseShopPrice(card?.price);
    if (typeof card?.offer === 'string' && card.offer && amount !== null)
      return {offer: card.offer, state: typeof card.state === 'string' ? card.state : null, amount};
  }
  return null;
}

const BASE_GATES = Object.freeze({
  device: 'verified', package: 'verified', forward: 'baseline-zero', lease: 'acquired',
  account: 'verified', admin: 'verified', environment: 'verified', session: 'verified',
  shell: 'verified', entry: 'verified', handoff: 'verified', start: 'verified',
  onFoot: 'verified', setup: 'verified', oracle: 'verified',
  restore: 'verified', cleanup: 'verified', screenshots: 'verified',
});
const SHOTS = Object.freeze(['01-economy-ready.png', '02-economy-result.png', '03-state-restored.png']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Common first step: scene ready, product oracle alive, first business screenshot. */
async function readyStep({io, runtime, config}) {
  await io.dismissHintCards();
  const snapshot = await requireOracle(io);
  if (config.scene === 'city')
    await normalizeOnFoot({io, runtime, expectedScene: 'roam'});
  else {
    io.setGate('onFoot', 'verified');
    io.setStep('S1', {id: 'S1', name: 'economy-scene-ready', status: 'executed'});
    await captureShot({io, runtime, name: SHOTS[0], label: '经济用例场景就绪', stepId: 'S1'});
  }
  return {oracle: snapshot.oracle, scene: snapshot.scene};
}

/** Common setup step: run-owned GM commands + wallet readback. */
async function setupStep({io, result, config}) {
  const setup = await prepareEconomySetup(io, config.commands);
  if (!setup.ok) throw new Error(`data-precondition: ${setup.reason}`);
  result.setup = setup.applied;
  io.setGate('setup', 'verified');
  io.setStep('S2', {id: 'S2', name: 'economy-prerequisites', status: 'executed', commands: config.commands});
  return setup.applied;
}

/** Enumerate runtime bank/lenny/barter interactables without hard-coded ids. */
async function candidates(io, kind) {
  const entities = await io.readEntities(`?includeInteractables=true&includeContainers=false&limit=64&kind=${kind}`);
  const items = entities?.ok === true && Array.isArray(entities.interactables) ? entities.interactables : [];
  return items.filter(item => item && item.id && item.enabled !== false && item.hidden !== true)
    .sort((a, b) => (a.dist2d ?? Infinity) - (b.dist2d ?? Infinity)).slice(0, 6);
}

/**
 * Movement is an injected boundary: real device runs use QA stand + GM TP +
 * real facing; offline simulation replaces it with a deterministic no-op.
 */
const move = (ctx, args) => (ctx.config.movement?.gotoInteract ?? gotoInteract)({io: ctx.io, ...args});

/** Try each runtime candidate with one real product command and a pure verdict. */
async function tryCandidates(ctx, {kind, action, args, verdict, mainGate, label, timeoutMs = 12000}) {
  const {io, result, runtime} = ctx;
  const before = await requireOracle(io);
  const targets = await candidates(io, kind);
  if (!targets.length) throw new Error('data-precondition: economy-interact-target-unavailable');
  const tried = [];
  for (const target of targets) {
    const tp = await move(ctx, {targetId: target.id, expectedScene: result.economy?.scene === 'motel' ? 'motel' : 'roam'});
    if (!tp.ok) { tried.push({id: target.id, reason: tp.reason}); continue; }
    await submitAct(io, action, args(before));
    const settled = await waitEconomyState(io, snap => verdict(before.state, snap.state),
      {timeoutMs, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    const v = settled.verdict && settled.verdict.ok === true ? settled.verdict : verdict(before.state, settled.snapshot?.state ?? null);
    if (v?.ok === true) {
      assertVerdict(v, {io, result, gate: mainGate, key: `${mainGate}Verdict`, label});
      await captureShot({io, runtime, name: SHOTS[1], label, stepId: 'S3'});
      return {id: target.id, tried};
    }
    tried.push({id: target.id, reasons: v?.reasons ?? [settled.reason]});
  }
  result.economyAttempts = tried;
  throw new Error(`data-precondition: ${label}-unavailable-${tried.length}`);
}

/** Final step: restore identity baseline and capture the restored state. */
async function restoreStep({io, runtime, result}) {
  const out = await restoreIdentity({io, result, runtime});
  io.setStep('S4', {id: 'S4', name: 'economy-restore-baseline', status: 'executed', identity: out.identity});
  await captureShot({io, runtime, name: SHOTS[2], label: '测试状态已恢复', stepId: 'S4'});
  return out;
}

function config(caseId, extra) {
  const mainGate = extra.mainGate;
  const steps = [
    {id: 'S1', name: 'economy-scene-ready', run: readyStep},
    {id: 'S2', name: 'economy-prerequisites', run: setupStep},
    ...extra.actions.map((run, index) => ({id: `S${3 + index}`, name: extra.actionNames[index], run})),
    {id: `S${3 + extra.actions.length}`, name: 'economy-restore-baseline', run: restoreStep},
  ];
  return {
    caseId, doc: null, scene: 'city', commands: [], shots: [...SHOTS],
    movement: null, wait: sleep, now: Date.now,
    gateExpectations: {...BASE_GATES, [mainGate]: 'verified', ...(extra.gates ?? {})},
    assertionGates: [['A1', 'setup'], ['A2', mainGate], ['A3', 'restore']],
    shotNames: [...SHOTS], steps, timeoutMs: 900000,
    displaySteps: [
      {name: '进入场景并构造经济前置', gates: ['entry', 'onFoot', 'setup']},
      {name: extra.displayBusiness, gates: [mainGate]},
      {name: '恢复测试前身份与状态', gates: ['restore']},
    ],
    ...Object.fromEntries(Object.entries(extra).filter(([key]) =>
      !['actions', 'actionNames', 'mainGate', 'displayBusiness', 'gates'].includes(key))),
  };
}

/** RN-055: teller opening costs exactly the hot-read fee. */
const rn055 = config('RN-055', {
  name: '主城银行柜员开户', module: '09 经济、银行与洗钱', mainGate: 'opening',
  displayBusiness: '在银行柜员支付开户费并开通账户',
  commands: ['GM_COMMAND_KIND_CASH'],
  actions: [async ctx => {
    const snap = await requireOracle(ctx.io);
    if (snap.state.bankOpen) throw new Error('oracle-invalid: bank-already-open-before-case');
    return tryCandidates(ctx, {kind: 'bank', action: 'economy.openBank', args: () => ({}),
      verdict: (before, after) => evaluateBankOpening(before, after), mainGate: 'opening', label: '银行开户扣费'});
  }],
  actionNames: ['bank-teller-opening'],
});

/** RN-056: ATM/teller withdrawal is 1:1 with no fee. */
const rn056 = config('RN-056', {
  name: '银行存款与取款 1:1', module: '09 经济、银行与洗钱', mainGate: 'parity',
  displayBusiness: '在柜员或 ATM 取款并核对现金与存款同步增减',
  commands: ['GM_COMMAND_KIND_DEPOSIT'],
  actions: [async ctx => tryCandidates(ctx, {
    kind: 'bank', action: 'economy.withdrawDeposit', args: () => ({amount: 20000}),
    verdict: (before, after) => evaluateWithdrawParity(before, after, 20000),
    mainGate: 'parity', label: '取款 1:1 无手续费',
  })],
  actionNames: ['bank-withdraw-parity'],
});

/** RN-057: criminal and police are refused at the counter without wallet change. */
const rn057 = config('RN-057', {
  name: '非平民柜面业务被拦截', module: '09 经济、银行与洗钱', mainGate: 'factionBlock',
  displayBusiness: '分别以红名劫匪与执勤警察尝试柜面业务并被拦截',
  gates: {criminalBlock: 'verified', policeBlock: 'verified'},
  actions: [async ctx => {
    const {io, result} = ctx;
    const targets = await candidates(io, 'bank');
    if (!targets.length) throw new Error('data-precondition: bank-counter-unavailable');
    const out = [];
    for (const [identity, gate] of [['criminal', 'criminalBlock'], ['police', 'policeBlock']]) {
      await io.setIdentity(identity);
      await io.waitIdentity(identity);
      const before = await requireOracle(io);
      let accepted = null;
      for (const target of targets) {
        await move(ctx, {targetId: target.id, expectedScene: 'roam'});
        const menu = await readMenu(io, {menuId: `inter:${target.id}`});
        const blocked = (menu.options ?? []).find(option => typeof option.blocked === 'string' && option.blocked.length);
        const after = await requireOracle(io);
        const v = evaluateTellerFactionBlock(before.state, after.state, identity, blocked?.blocked ?? null);
        if (v.ok) { accepted = {targetId: target.id, blocked: blocked?.blocked ?? null, verdict: v}; break; }
      }
      if (!accepted) throw new Error(`data-precondition: ${identity}-counter-refusal-unexposed`);
      assertVerdict(accepted.verdict, {io, result, gate, key: `${gate}Verdict`, label: `${identity} 柜面拦截`});
      out.push({identity, targetId: accepted.targetId});
    }
    io.setGate('factionBlock', 'verified');
    await captureShot({...ctx, name: SHOTS[1], label: '红名与警察柜面均被拦截', stepId: 'S3'});
    return out;
  }],
  actionNames: ['counter-faction-refusal'],
});

/** RN-053: 150000 stash cap and 1:1 stash/withdraw. */
const rn053 = config('RN-053', {
  name: '莱尼热钱寄存上限', module: '09 经济、银行与洗钱', scene: 'motel', mainGate: 'stashParity',
  displayBusiness: '分批寄存至上限并 1:1 取出',
  gates: {stashCap: 'verified'},
  commands: ['GM_COMMAND_KIND_CASH', 'GM_COMMAND_KIND_CASH'],
  actions: [async ctx => {
    const {io, runtime, result} = ctx;
    await move(ctx, {targetId: 'lenny', expectedScene: 'motel'});
    let snap = await requireOracle(io);
    const cell = ECONOMY_RULES.stashCellCash;
    for (let i = 0; i < ECONOMY_RULES.stashCells && snap.state.lennyCash + cell <= ECONOMY_RULES.stashCap; i += 1) {
      await submitAct(io, 'economy.stashCash', {amount: cell});
      snap = await waitEconomyState(io, s => s.state.lennyCash > snap.state.lennyCash,
        {timeoutMs: 8000, pollMs: 200, wait: ctx.config.wait, now: ctx.config.now}).then(r => r.snapshot);
      if (!snap?.ok) throw new Error('oracle-invalid: stash-readback-unavailable');
    }
    const cap = evaluateStashLimit(snap.state.lennyCash, cell);
    if (cap.allowed || snap.state.lennyCash !== ECONOMY_RULES.stashCap)
      throw new Error(`biz-fail: stash-cap-not-reached-${snap.state.lennyCash}`);
    const beforeOver = await requireOracle(io);
    await submitAct(io, 'economy.stashCash', {amount: cell});
    const afterOver = await requireOracle(io);
    assertVerdict(evaluateNoChange(beforeOver.state, afterOver.state),
      {io, result, gate: 'stashCap', key: 'stashCapVerdict', label: '超过寄存上限被拒'});
    await submitAct(io, 'economy.withdrawCash', {amount: cell});
    const settled = await waitEconomyState(io,
      s => evaluateStashParity(beforeOver.state, s.state, cell, {direction: 'withdraw'}),
      {timeoutMs: 8000, pollMs: 200, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(settled.verdict ?? evaluateStashParity(beforeOver.state, settled.snapshot?.state ?? null, cell,
      {direction: 'withdraw'}), {io, result, gate: 'stashParity', key: 'stashParityVerdict', label: '寄存 1:1 取出'});
    await captureShot({io, runtime, name: SHOTS[1], label: '寄存达到上限后可 1:1 取出', stepId: 'S3'});
    return {stored: snap.state.lennyCash, cap: ECONOMY_RULES.stashCap};
  }],
  actionNames: ['lenny-stash-cap-and-parity'],
});

/** RN-054: 10000 dirty slices credit 5000 deposit (2:1). */
const rn054 = config('RN-054', {
  name: '莱尼固定代洗槽分批洗钱', module: '09 经济、银行与洗钱', scene: 'motel', mainGate: 'washSlice',
  displayBusiness: '装入脏钱并等待 10000 切片按 2:1 入账',
  gates: {washLoad: 'verified'},
  commands: ['GM_COMMAND_KIND_DEPOSIT', 'GM_COMMAND_KIND_CASH'],
  actions: [async ctx => {
    const {io, runtime, result} = ctx;
    await move(ctx, {targetId: 'lenny', expectedScene: 'motel'});
    const before = await requireOracle(io);
    const amount = 20000;
    await submitAct(io, 'economy.loadLaunderer', {amount});
    const loaded = await waitEconomyState(io, s => evaluateWashLoad(before.state, s.state, amount),
      {timeoutMs: 15000, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(loaded.verdict ?? evaluateWashLoad(before.state, loaded.snapshot?.state ?? null, amount),
      {io, result, gate: 'washLoad', key: 'washLoadVerdict', label: '装入待洗余额'});
    const sliced = await waitEconomyState(io,
      s => evaluateWashSlice(loaded.snapshot.state, s.state),
      {timeoutMs: 300000, pollMs: 2000, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(sliced.verdict ?? evaluateWashSlice(loaded.snapshot.state, sliced.snapshot?.state ?? null),
      {io, result, gate: 'washSlice', key: 'washSliceVerdict', label: '10000 切片入账 5000'});
    await captureShot({io, runtime, name: SHOTS[1], label: '切片结算后存款按 2:1 增加', stepId: 'S3'});
    return {amount, clean: (sliced.verdict ?? {}).clean ?? null};
  }],
  actionNames: ['lenny-wash-slice'],
});

/** RN-051: repay the 1000000 debt from bank deposit only. */
const rn051 = config('RN-051', {
  name: '用银行存款偿还莱尼债务', module: '09 经济、银行与洗钱', scene: 'motel', mainGate: 'repayment',
  displayBusiness: '用银行存款还债并核对债务清零',
  commands: ['GM_COMMAND_KIND_DEPOSIT', 'GM_COMMAND_KIND_DEPOSIT', 'GM_COMMAND_KIND_DEPOSIT'],
  actions: [async ctx => {
    const {io, runtime, result} = ctx;
    await move(ctx, {targetId: 'lenny', expectedScene: 'motel'});
    const before = await requireOracle(io);
    const amount = before.state.lennyDebt;
    if (!Number.isInteger(amount) || amount <= 0) throw new Error('oracle-invalid: debt-unexposed');
    if (before.state.deposit < amount) throw new Error(`data-precondition: deposit-below-debt-${before.state.deposit}`);
    await submitAct(io, 'economy.repayLenny', {amount});
    const settled = await waitEconomyState(io, s => evaluateRepayment(before.state, s.state, amount),
      {timeoutMs: 15000, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(settled.verdict ?? evaluateRepayment(before.state, settled.snapshot?.state ?? null, amount),
      {io, result, gate: 'repayment', key: 'repaymentVerdict', label: '银行存款还债'});
    await captureShot({io, runtime, name: SHOTS[1], label: '债务用银行存款还清', stepId: 'S3'});
    return {amount, cleared: true};
  }],
  actionNames: ['lenny-repay-from-deposit'],
});

/** RN-058: research consumes dirty cash and enforces the heat gate. */
const rn058 = config('RN-058', {
  name: '黑市研究树脏钱与红名热度', module: '09 经济、银行与洗钱', scene: 'motel', mainGate: 'research',
  displayBusiness: '解锁研究节点并验证红名热度不足被拒',
  gates: {heatBlock: 'verified'},
  commands: ['GM_COMMAND_KIND_CASH'],
  actions: [async ctx => {
    const {io, runtime, result} = ctx;
    await move(ctx, {targetId: 'lenny', expectedScene: 'motel'});
    const snap = await requireOracle(io);
    const nodes = dictionaryList(ctx.config.dictionaries?.['tech-tree.json'] ?? dictionary('tech-tree.json'), ['nodes', 'TREE']);
    const years = snap.state.sentenceYears ?? snap.state.years ?? 0;
    const {eligible, heatBlocked} = selectResearchNodes(nodes, {unlocked: snap.state.tree,
      years, dirtyTotal: snap.state.cash, place: 'motel'});
    if (!eligible) throw new Error('data-precondition: research-node-unavailable');
    const blocked = evaluateResearchEligibility({node: heatBlocked, years, dirtyTotal: snap.state.cash,
      place: 'motel', unlocked: snap.state.tree});
    if (!heatBlocked || blocked.reason !== 'heat-insufficient')
      throw new Error('data-precondition: heat-gated-node-unavailable');
    await submitAct(io, 'economy.research', {id: heatBlocked.id});
    const afterReject = await requireOracle(io);
    assertVerdict(evaluateNoChange(snap.state, afterReject.state),
      {io, result, gate: 'heatBlock', key: 'heatBlockVerdict', label: '热度不足拒绝解锁'});
    await submitAct(io, 'economy.research', {id: eligible.id});
    const settled = await waitEconomyState(io, s => s.state.tree.includes(eligible.id),
      {timeoutMs: 15000, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    if (!settled.ok) throw new Error(`data-precondition: research-unlock-unverified-${settled.reason}`);
    io.setGate('research', 'verified');
    result.researchVerdict = {node: eligible.id, heatBlocked: heatBlocked.id, status: 'verified'};
    await captureShot({io, runtime, name: SHOTS[1], label: '研究节点解锁且热度不足被拒', stepId: 'S3'});
    return result.researchVerdict;
  }],
  actionNames: ['blackmarket-research-gate'],
});

/** RN-052: barter recipe + shop purchase conservation and insufficient cases. */
const rn052 = config('RN-052', {
  name: '以物易物与商店购买', module: '09 经济、银行与洗钱', scene: 'motel', mainGate: 'barter',
  displayBusiness: '成交配方、购买商品并拒绝条件不足',
  gates: {shop: 'verified', rejections: 'verified'},
  commands: ['GM_COMMAND_KIND_CASH'],
  actions: [async ctx => {
    const {io, runtime, result} = ctx;
    await move(ctx, {targetId: 'lenny', expectedScene: 'motel'});
    const snap = await requireOracle(io);
    const recipes = dictionaryList(ctx.config.dictionaries?.['barter-rules.json'] ?? dictionary('barter-rules.json'), ['recipes', 'BARTER_RECIPES']);
    const recipe = selectBarterRecipe(recipes, {cash: snap.state.cash});
    if (!recipe) throw new Error('data-precondition: barter-recipe-unavailable');
    const parts = barterIngredients(recipe);
    const ingredients = Object.fromEntries(parts.map(part => [part.itemId, part.count]));
    const reasons = [
      evaluateBarterEligibility({recipe, cash: snap.state.cash, materials: {}, bagRoom: 2}),
      evaluateBarterEligibility({recipe, cash: 0, materials: ingredients, bagRoom: 2}),
      evaluateBarterEligibility({recipe, cash: snap.state.cash, materials: ingredients, bagRoom: 0}),
    ].map(row => row.reason);
    if (reasons.join(',') !== 'material-missing,hot-cash-insufficient,bag-full')
      throw new Error(`oracle-invalid: barter-rejection-order-${reasons.join(',')}`);
    const beforeReject = await requireOracle(io);
    await submitAct(io, 'economy.barter', {id: recipe.id}); // materials missing -> product refuses
    const afterReject = await requireOracle(io);
    assertVerdict(evaluateNoChange(beforeReject.state, afterReject.state),
      {io, result, gate: 'rejections', key: 'barterRejections', label: '材料不足不扣款'});
    for (const part of parts) {
      const given = await io.economyGm('GM_COMMAND_KIND_GIVE', {targetId: part.itemId, count: part.count});
      if (given?.ok !== true) throw new Error('data-precondition: barter-material-grant-rejected');
    }
    const beforeBarter = await requireOracle(io);
    await submitAct(io, 'economy.barter', {id: recipe.id});
    const bartered = await waitEconomyState(io,
      s => evaluateShopPurchase(beforeBarter.state, s.state, recipe.cash),
      {timeoutMs: 15000, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(bartered.verdict ?? evaluateShopPurchase(beforeBarter.state, bartered.snapshot?.state ?? null, recipe.cash),
      {io, result, gate: 'barter', key: 'barterVerdict', label: '配方成交扣款'});
    await io.tapSceneInteract('market', {menuId: 'inter:lenny', targetId: 'lenny'});
    const entry = selectShopEntry((await io.readUi()).market);
    if (!entry) throw new Error('data-precondition: shop-offer-unexposed');
    const beforeBuy = await requireOracle(io);
    await submitAct(io, 'economy.buy', {shop: 'blackmarket', entry: entry.offer, qty: 1});
    const bought = await waitEconomyState(io,
      s => evaluateShopPurchase(beforeBuy.state, s.state, entry.amount),
      {timeoutMs: 15000, pollMs: 250, wait: ctx.config.wait, now: ctx.config.now});
    assertVerdict(bought.verdict ?? evaluateShopPurchase(beforeBuy.state, bought.snapshot?.state ?? null, entry.amount),
      {io, result, gate: 'shop', key: 'shopPurchase', label: '商店购买扣款'});
    result.economyLimitation = 'barter-output-item-not-projected-by-qa';
    await captureShot({io, runtime, name: SHOTS[1], label: '配方与商店购买结果', stepId: 'S3'});
    return {recipe: recipe.id, entry: entry.offer, reasons};
  }],
  actionNames: ['barter-and-shop'],
});

const REGISTRY = Object.freeze({
  'RN-051': rn051, 'RN-052': rn052, 'RN-053': rn053, 'RN-054': rn054,
  'RN-055': rn055, 'RN-056': rn056, 'RN-057': rn057, 'RN-058': rn058,
});

/** Full driver config for one case, bound to its assert.json contract. */
export function economyCaseConfig(caseId, doc, overrides = {}) {
  const base = REGISTRY[caseId];
  if (!base) throw new Error(`economy-case-unknown-${caseId}`);
  return {...base, doc, ...overrides};
}

export {REGISTRY as ECONOMY_CASE_REGISTRY, SHOTS as ECONOMY_SHOTS};
