/**
 * Product-aligned, pure economy verdicts for Android RN-051..RN-058.
 *
 * These functions implement the arithmetic/gating that the product itself
 * performs, so the mobile specs can assert on authoritative state deltas
 * (device/product-state.mjs projection of `PlayerState`) instead of translated
 * panel text, DOM selectors or fixed sleeps. Every rule carries its product
 * source; when the product changes a rule, change the constant here and the
 * corresponding offline test, not eight separate specs.
 *
 * Verdict shape is uniform: `{ok, status, reasons, ...}` with
 * `status` in `verified | biz-fail | oracle-invalid`. `oracle-invalid` must
 * fail closed (never be reported as passed).
 *
 * Product sources:
 *  - `game/src/core/data/levelBlueprints.ts:489-497` (bankOpenFee 5000, hot-read)
 *  - `game/src/core/systems/economy/bank.ts:50-57,95-154,180-203,249-324`
 *  - `game/src/core/systems/playerWallet.ts:55-116` (1:1 withdraw, no fee)
 *  - `game/src/core/data/laundering.ts:5-12`, `shared/dictionaries/realm-economy-rules.json:27-32`
 *  - `game/src/core/systems/economy/portableLaundering.ts:23-25,117-200`
 *  - `game/src/core/config.ts:51-52` (lennyDebt 1_000_000)
 *  - `game/src/core/systems/economy/research.ts:32-49,130-162,182-232`
 *  - `game/src/core/systems/economy/barter.ts:101-198`, `shops.ts:285-333`
 *  - `game/src/core/systems/economy/bankService.ts:7-56` (faction gates)
 */

/** Current dictionary/config values; hot-read dictionaries may override at runtime. */
export const ECONOMY_RULES = Object.freeze({
  bankOpenFee: 5000,
  washSliceDirty: 10000,
  washCleanRatio: 0.5,
  washBatchCap: 100000,
  stashCap: 150000,
  stashCellCash: 25000,
  stashCells: 6,
  lennyDebt: 1000000,
  barterRecipeCount: 10,
  bankTellerAllowedFactions: Object.freeze(['civilian']),
  atmAllowedFactions: Object.freeze(['civilian', 'criminal']),
  researchPlaces: Object.freeze(['motel', 'settlement']),
});

const finite = value => typeof value === 'number' && Number.isFinite(value);
const walletOk = state => Boolean(state) && finite(state.cash) && finite(state.deposit)
  && finite(state.lennyCash) && finite(state.lennyDebt) && typeof state.bankOpen === 'boolean';

function verdict(oracleOk, reasons, extra = {}) {
  return {
    ok: oracleOk && reasons.length === 0,
    status: !oracleOk ? 'oracle-invalid' : reasons.length ? 'biz-fail' : 'verified',
    reasons: [...reasons],
    ...extra,
  };
}

/** Product `lennyCleanOf`: each dirty slice credits floor(dirty * 0.5). */
export function lennyCleanOf(dirty, rules = ECONOMY_RULES) {
  return finite(dirty) ? Math.floor(dirty * rules.washCleanRatio) : null;
}

/** Numeric delta of the projected wallet fields (evidence only). */
export function diffEconomy(before, after) {
  const keys = ['cash', 'deposit', 'lennyCash', 'lennyDebt'];
  return Object.fromEntries(keys.map(key => [key, walletOk(before) && walletOk(after)
    ? Number((after[key] - before[key]).toFixed(4)) : null]));
}

/** Require that the listed wallet fields did not move (rejection scenarios). */
export function evaluateNoChange(before, after, fields = ['cash', 'deposit', 'lennyCash', 'lennyDebt', 'bankOpen']) {
  const oracleOk = walletOk(before) && walletOk(after);
  const reasons = oracleOk ? fields.filter(key => after[key] !== before[key]).map(key => `${key}-changed`) : ['wallet-oracle-invalid'];
  return verdict(oracleOk, reasons, {diff: diffEconomy(before, after)});
}

/** RN-055: bank teller opening costs exactly the hot-read fee, no deposit credit. */
export function evaluateBankOpening(before, after, {fee = ECONOMY_RULES.bankOpenFee} = {}) {
  const oracleOk = walletOk(before) && walletOk(after) && finite(fee);
  const reasons = [];
  if (oracleOk) {
    if (before.bankOpen !== false) reasons.push('already-open-before');
    if (after.bankOpen !== true) reasons.push('bank-not-open-after');
    if (Number((before.cash - after.cash).toFixed(4)) !== fee) reasons.push(`opening-fee-mismatch-${before.cash - after.cash}`);
    if (after.deposit !== before.deposit) reasons.push('deposit-changed-on-opening');
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, reasons, {fee, diff: diffEconomy(before, after)});
}

/** RN-056: withdraw is 1:1 with no fee (`playerWallet.ts:92-116`). */
export function evaluateWithdrawParity(before, after, amount) {
  const oracleOk = walletOk(before) && walletOk(after) && finite(amount) && amount > 0;
  const reasons = [];
  if (oracleOk) {
    if (before.bankOpen !== true) reasons.push('bank-not-open');
    const diff = diffEconomy(before, after);
    if (diff.cash !== amount) reasons.push(`cash-gain-${diff.cash}-expected-${amount}`);
    if (diff.deposit !== -amount) reasons.push(`deposit-loss-${diff.deposit}-expected-${-amount}`);
    if (diff.lennyCash !== 0 || diff.lennyDebt !== 0) reasons.push('unrelated-wallet-field-changed');
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, reasons, {amount, diff: diffEconomy(before, after)});
}

/**
 * RN-057: non-civilian counter access is refused without a wallet change.
 * `optionBlocked` is the product's `InteractOption.blocked` string from
 * `/__qa/ui hudMenu.options`; its wording is evidence only, not a text match.
 */
export function evaluateTellerFactionBlock(before, after, identity, optionBlocked,
  rules = ECONOMY_RULES) {
  const oracleOk = walletOk(before) && walletOk(after) && typeof identity === 'string';
  const reasons = [];
  if (oracleOk) {
    if (rules.bankTellerAllowedFactions.includes(identity)) reasons.push('identity-allowed');
    if (typeof optionBlocked !== 'string' || !optionBlocked.trim()) reasons.push('blocked-option-unexposed');
    const unchanged = evaluateNoChange(before, after);
    reasons.push(...unchanged.reasons);
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, [...new Set(reasons)], {identity, blockedReason: typeof optionBlocked === 'string' ? optionBlocked.slice(0, 120) : null});
}

/** RN-054: loading the fixed launder slot moves hot cash into `remaining`, cap enforced. */
export function evaluateWashLoad(before, after, amount, rules = ECONOMY_RULES) {
  const oracleOk = walletOk(before) && walletOk(after) && finite(amount)
    && before.launder && after.launder && finite(after.launder.remaining);
  const reasons = [];
  if (oracleOk) {
    if (amount <= 0 || amount > rules.washBatchCap) reasons.push(`load-out-of-range-${amount}`);
    if (before.bankOpen !== true) reasons.push('bank-not-open');
    const diff = diffEconomy(before, after);
    if (diff.cash !== -amount) reasons.push(`cash-not-debited-${diff.cash}`);
    if (Number(after.launder.remaining.toFixed(4)) !== amount) reasons.push(`remaining-${after.launder.remaining}`);
    if (diff.deposit !== 0) reasons.push('deposit-changed-before-settlement');
  } else reasons.push('wash-oracle-invalid');
  return verdict(oracleOk, reasons, {amount, cap: rules.washBatchCap, expectedCleanRemaining: lennyCleanOf(amount, rules)});
}

/** RN-054: one 10k slice credits exactly 5k deposit and reduces remaining by 10k. */
export function evaluateWashSlice(before, after, {dirty = ECONOMY_RULES.washSliceDirty} = {}, rules = ECONOMY_RULES) {
  const clean = lennyCleanOf(dirty, rules);
  const oracleOk = walletOk(before) && walletOk(after) && clean !== null
    && before.launder && after.launder && finite(before.launder.remaining) && finite(after.launder.remaining);
  const reasons = [];
  if (oracleOk) {
    const diff = diffEconomy(before, after);
    if (diff.deposit !== clean) reasons.push(`deposit-credit-${diff.deposit}-expected-${clean}`);
    if (Number((before.launder.remaining - after.launder.remaining).toFixed(4)) !== dirty)
      reasons.push(`remaining-not-sliced-${before.launder.remaining - after.launder.remaining}`);
    if (diff.cash !== 0 || diff.lennyDebt !== 0) reasons.push('unrelated-wallet-field-changed');
  } else reasons.push('wash-oracle-invalid');
  return verdict(oracleOk, reasons, {dirty, clean, ratio: rules.washCleanRatio});
}

/** RN-053: stash cap is 150000 = 6 cells x 25000; deposits beyond are refused. */
export function evaluateStashLimit(current, amount, rules = ECONOMY_RULES) {
  const oracleOk = finite(current) && finite(amount) && amount > 0;
  const reasons = oracleOk && current + amount > rules.stashCap ? [`stash-cap-${rules.stashCap}-exceeded`] : [];
  return verdict(oracleOk, reasons, {allowed: oracleOk && reasons.length === 0,
    cap: rules.stashCap, cells: rules.stashCells, cellCash: rules.stashCellCash});
}

/** RN-053: stash/withdraw is 1:1 with no fee (`bank.ts:180-203`). */
export function evaluateStashParity(before, after, amount, {direction = 'stash'} = {}) {
  const sign = direction === 'stash' ? 1 : -1;
  const oracleOk = walletOk(before) && walletOk(after) && finite(amount) && amount > 0;
  const reasons = [];
  if (oracleOk) {
    const diff = diffEconomy(before, after);
    if (diff.cash !== -sign * amount) reasons.push(`cash-delta-${diff.cash}`);
    if (diff.lennyCash !== sign * amount) reasons.push(`stored-delta-${diff.lennyCash}`);
    if (diff.deposit !== 0 || diff.lennyDebt !== 0) reasons.push('unrelated-wallet-field-changed');
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, reasons, {amount, direction, diff: diffEconomy(before, after)});
}

/** RN-051: repayment debits only the opened bank deposit; clearing sets paid. */
export function evaluateRepayment(before, after, amount) {
  const oracleOk = walletOk(before) && walletOk(after) && finite(amount) && amount > 0;
  const reasons = [];
  if (oracleOk) {
    if (before.bankOpen !== true) reasons.push('bank-not-open');
    if (amount > before.lennyDebt) reasons.push('amount-above-debt');
    if (amount > before.deposit) reasons.push('deposit-insufficient'); // NOTICE.noCredits, bank.ts:130-154
    const diff = diffEconomy(before, after);
    if (diff.deposit !== -amount) reasons.push(`deposit-delta-${diff.deposit}`);
    if (diff.lennyDebt !== -amount) reasons.push(`debt-delta-${diff.lennyDebt}`);
    if (diff.cash !== 0 || diff.lennyCash !== 0) reasons.push('hot-cash-used');
    if (after.lennyDebt === 0 && after.lennyPaid !== true) reasons.push('paid-flag-missing');
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, reasons, {amount, diff: diffEconomy(before, after),
    cleared: oracleOk && after.lennyDebt === 0});
}

/**
 * RN-058: research gate order from `research.ts:149-162,182-205`.
 * Heat (`years`) is checked before prerequisites/level in treeNodeState.
 */
export function evaluateResearchEligibility({node = null, years = null, dirtyTotal = null,
  place = null, unlocked = [], freeResearch = false} = {}, rules = ECONOMY_RULES) {
  const oracleOk = typeof years === 'number' && Number.isFinite(years)
    && typeof dirtyTotal === 'number' && Number.isFinite(dirtyTotal) && typeof place === 'string';
  if (!oracleOk) return verdict(false, ['research-oracle-invalid'], {reason: null});
  const reason = !node ? 'unknown-research'
    : Array.isArray(unlocked) && unlocked.includes(node.id) ? 'already-researched'
      : node.enabled === false ? 'node-not-enabled'
        : node.years > years ? 'heat-insufficient'
          : (node.requires ?? []).some(id => !unlocked.includes(id)) ? 'prerequisite-missing'
            : !rules.researchPlaces.includes(place) ? 'place-not-allowed'
              : (freeResearch ? 0 : node.research) > dirtyTotal ? 'dirty-cash-insufficient'
                : null;
  return verdict(true, reason ? [reason] : [], {reason, price: node && freeResearch ? 0 : node?.research ?? null,
    requiredYears: node?.years ?? null});
}

/** Product dictionary ingredient id (`barter-rules.json` uses `ids: string[]`). */
export function ingredientId(ing) {
  if (typeof ing?.id === 'string' && ing.id) return ing.id;
  return Array.isArray(ing?.ids) && typeof ing.ids[0] === 'string' && ing.ids[0] ? ing.ids[0] : null;
}

/** RN-052: `canBarter` order from `barter.ts:130-166` (materials -> cash -> bag). */
export function evaluateBarterEligibility({recipe = null, cash = null, materials = {}, bagRoom = null} = {}) {
  const oracleOk = typeof cash === 'number' && Number.isFinite(cash)
    && typeof bagRoom === 'number' && Number.isFinite(bagRoom) && materials && typeof materials === 'object';
  if (!oracleOk) return verdict(false, ['barter-oracle-invalid'], {reason: null});
  const reason = !recipe ? 'unknown-recipe'
    : (recipe.ingredients ?? []).some(ing => (materials[ingredientId(ing)] ?? 0) < (ing.count ?? 1)) ? 'material-missing'
      : cash < (recipe.cash ?? 0) ? 'hot-cash-insufficient'
        : bagRoom < 1 ? 'bag-full'
          : null;
  return verdict(true, reason ? [reason] : [], {reason, cashCost: recipe?.cash ?? null});
}

/** RN-052: shop purchase debits hot cash only, with no wallet side effects. */
export function evaluateShopPurchase(before, after, paid) {
  const oracleOk = walletOk(before) && walletOk(after) && finite(paid) && paid > 0;
  const reasons = [];
  if (oracleOk) {
    const diff = diffEconomy(before, after);
    if (diff.cash !== -paid) reasons.push(`cash-delta-${diff.cash}-expected-${-paid}`);
    if (diff.deposit !== 0 || diff.lennyCash !== 0 || diff.lennyDebt !== 0) reasons.push('other-funds-used');
  } else reasons.push('wallet-oracle-invalid');
  return verdict(oracleOk, reasons, {paid, diff: diffEconomy(before, after)});
}
