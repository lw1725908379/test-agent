/**
 * Pure gang/territory verdicts for Android RN-065..RN-069.
 *
 * Numbers come from `shared/dictionaries/realm-economy-rules.json` and the
 * product files named in each function. Specs never treat translated labels as
 * pass/fail; they compare member fractions, money deltas, identity, party size
 * and structured panel mode/tier ids projected from `data-rn-component`.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Hot-read dictionary constants; tests may inject `rules`. */
export function loadGangDictionary(dictDir = process.env.RN_ECONOMY_DICT_DIR
  || path.resolve(repoRoot, '../../redname/shared/dictionaries')) {
  const raw = JSON.parse(readFileSync(path.join(dictDir, 'realm-economy-rules.json'), 'utf8'));
  const g = raw?.gang && typeof raw.gang === 'object' ? raw.gang : {};
  return Object.freeze({
    foundCost: Number.isSafeInteger(g.foundCost) ? g.foundCost : 5500,
    capacity: Number.isSafeInteger(g.capacity) ? g.capacity : 100,
    minMembersToBid: Number.isSafeInteger(g.minMembersToBid) ? g.minMembersToBid : 3,
  });
}

export const GANG_RULES = loadGangDictionary();
export const WAR_SIZE = Object.freeze([0, 3, 6, 12]);
export const WAR_PRIZE = Object.freeze([0, 250000, 500000, 900000]);
export const POWER_TIERS = Object.freeze([
  'drifter', 'resident', 'settlement owner', 'district lord', 'Shadow Governor',
]);

const fail = (status, reasons, extra = {}) => ({ok: false, status, reasons, ...extra});
const ok = extra => ({ok: true, status: 'verified', reasons: [], ...extra});

/** Parse `$5,500` / `1/100` style HUD numbers; never uses the label as a verdict. */
export function parseMoney(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const n = Number(value.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Parse `current/capacity` member tiles. */
export function parseMemberFraction(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d+)\s*\/\s*(\d+)$/.exec(value.trim());
  if (!m) return null;
  return {members: Number(m[1]), capacity: Number(m[2])};
}

/**
 * Found-gang conservation: personal deposit drops by foundCost; hub switches
 * from gate to home; founder is leader; member tile is 1/capacity.
 * Product: management.ts:246-256 foundGang; gang.ts GANG_FOUND_COST/CAPACITY.
 */
export function evaluateFoundGang({
  beforeInGang, afterInGang, depositBefore, depositAfter, members, capacity,
  leader, foundCost = GANG_RULES.foundCost, expectedCapacity = GANG_RULES.capacity,
} = {}) {
  if ([depositBefore, depositAfter].some(v => !Number.isFinite(v)))
    return fail('oracle-invalid', ['deposit-oracle-missing']);
  if (beforeInGang === true)
    return fail('biz-fail', ['already-in-gang'], {skipCreate: true});
  if (afterInGang !== true) return fail('biz-fail', ['gang-not-created']);
  if (leader !== true) return fail('biz-fail', ['founder-not-leader']);
  if (capacity !== expectedCapacity) return fail('biz-fail', ['capacity-mismatch'], {capacity, expectedCapacity});
  if (members !== 1) return fail('biz-fail', ['founder-member-count'], {members});
  if (depositBefore - depositAfter !== foundCost)
    return fail('biz-fail', ['found-cost-mismatch'], {delta: depositBefore - depositAfter, foundCost});
  return ok({foundCost, capacity, members});
}

/**
 * When the account is already in a gang, creation is irreversible. Verify the
 * live capacity tile and leader flag instead of spending foundCost again.
 */
export function evaluateExistingGang({inGang, members, capacity, leader, expectedCapacity = GANG_RULES.capacity} = {}) {
  if (inGang !== true) return fail('oracle-invalid', ['hub-not-in-gang']);
  if (!Number.isSafeInteger(members) || members < 1) return fail('oracle-invalid', ['members-unreadable']);
  if (capacity !== expectedCapacity) return fail('biz-fail', ['capacity-mismatch'], {capacity, expectedCapacity});
  return ok({members, capacity, leader: leader === true, reusedExisting: true});
}

/**
 * Deposit conservation: personal deposit -= amount, gang bank += amount.
 * Product: treasury.ts:13-25 depositGang (irreversible spendDeposit).
 */
export function evaluateGangDeposit({
  depositBefore, depositAfter, bankBefore, bankAfter, amount,
} = {}) {
  if ([depositBefore, depositAfter, bankBefore, bankAfter, amount].some(v => !Number.isFinite(v)))
    return fail('oracle-invalid', ['deposit-or-bank-oracle-missing']);
  if (!(amount > 0)) return fail('biz-fail', ['amount-invalid']);
  if (depositBefore - depositAfter !== amount)
    return fail('biz-fail', ['personal-deposit-mismatch'], {delta: depositBefore - depositAfter, amount});
  if (bankAfter - bankBefore !== amount)
    return fail('biz-fail', ['gang-bank-mismatch'], {delta: bankAfter - bankBefore, amount});
  return ok({amount});
}

/**
 * Claim pending gang tax as cash piles at the registered settlement tax van.
 * Not a reverse donate. Product: treasury.ts:32-69 claimGangCash.
 */
export function evaluateGangClaim({
  pendingBefore, pendingAfter, cashBefore, cashAfter, inSettlement, atTaxVan,
} = {}) {
  if (!Number.isFinite(pendingBefore)) return fail('oracle-invalid', ['pending-unreadable']);
  if (!(pendingBefore > 0)) return fail('biz-fail', ['no-pending-payout']);
  if (inSettlement !== true) return fail('biz-fail', ['must-claim-in-settlement']);
  if (atTaxVan !== true) return fail('biz-fail', ['must-claim-at-tax-van']);
  if (!Number.isFinite(pendingAfter) || pendingAfter >= pendingBefore)
    return fail('biz-fail', ['pending-did-not-decrease']);
  const cashDelta = Number.isFinite(cashBefore) && Number.isFinite(cashAfter) ? cashAfter - cashBefore : null;
  return ok({pendingBefore, pendingAfter, cashDelta});
}

/**
 * Bid freeze / member gate. Product: bidding.ts:13-28 placeBid.
 * Without minMembersToBid the product refuses and bank/frozen must not move.
 */
export function evaluatePlaceBid({
  members, minMembers = GANG_RULES.minMembersToBid, inWindow, allowedRank,
  bankBefore, bankAfter, frozenBefore, frozenAfter, amount, productError,
} = {}) {
  if (!Number.isSafeInteger(members) || members < 1)
    return fail('oracle-invalid', ['members-unreadable']);
  if (members < minMembers) {
    const frozenUnchanged = frozenBefore === frozenAfter;
    const bankUnchanged = bankBefore === bankAfter;
    if (!frozenUnchanged || !bankUnchanged)
      return fail('biz-fail', ['member-gate-leaked-funds']);
    return fail('biz-fail', ['min-members-to-bid'], {
      members, minMembers, productError: productError ?? null, fundsUnchanged: true,
    });
  }
  if (inWindow !== true) return fail('biz-fail', ['outside-bid-window']);
  if (allowedRank !== true) return fail('biz-fail', ['bid-rank-blocked']);
  if ([bankBefore, bankAfter, frozenBefore, frozenAfter, amount].some(v => !Number.isFinite(v)))
    return fail('oracle-invalid', ['bid-funds-unreadable']);
  if (frozenAfter - frozenBefore !== amount)
    return fail('biz-fail', ['freeze-mismatch'], {delta: frozenAfter - frozenBefore, amount});
  if (bankBefore - bankAfter !== amount)
    return fail('biz-fail', ['bank-freeze-mismatch']);
  return ok({amount, frozenAfter});
}

/** Unfinalized bid refund restores frozen amount to gang.bank. bidding.ts:51-61. */
export function evaluateWithdrawBid({frozenBefore, frozenAfter, bankBefore, bankAfter, amount} = {}) {
  if ([frozenBefore, frozenAfter, bankBefore, bankAfter, amount].some(v => !Number.isFinite(v)))
    return fail('oracle-invalid', ['withdraw-funds-unreadable']);
  if (frozenBefore - frozenAfter !== amount) return fail('biz-fail', ['frozen-refund-mismatch']);
  if (bankAfter - bankBefore !== amount) return fail('biz-fail', ['bank-refund-mismatch']);
  return ok({amount});
}

/**
 * War entry. Product: wars.ts:37-57 warEntryStatus.
 * Requires civilian identity, party size 1, live war, fight permission.
 */
export function evaluateWarEntry({
  identity, partySize, inGang, hasWar, joinBlock, warSize,
} = {}) {
  if (identity !== 'civilian') return fail('biz-fail', ['must-be-civilian'], {identity: identity ?? null});
  if (Number(partySize) > 1) return fail('biz-fail', ['must-leave-party'], {partySize});
  if (inGang !== true) return fail('biz-fail', ['not-in-gang']);
  if (hasWar !== true) return fail('biz-fail', ['no-live-war']);
  if (joinBlock) return fail('biz-fail', ['war-join-blocked'], {joinBlock});
  if (warSize != null && !WAR_SIZE.includes(warSize))
    return fail('biz-fail', ['war-size-unknown'], {warSize});
  return ok({warSize: warSize ?? null});
}

/** Five-layer pyramid. Product: pyramid.ts:41-46 playerTier; ui-mobile/panels/pyramid.ts TIER_IDS. */
export function evaluatePowerPanel({tierIds, currentTierId, nextStepPresent} = {}) {
  const ids = Array.isArray(tierIds) ? tierIds : [];
  if (ids.length !== POWER_TIERS.length) return fail('oracle-invalid', ['tier-count'], {count: ids.length});
  if (POWER_TIERS.some((id, i) => ids[i] !== id)) return fail('biz-fail', ['tier-ids-mismatch'], {ids});
  if (!POWER_TIERS.includes(currentTierId)) return fail('oracle-invalid', ['current-tier-missing']);
  if (nextStepPresent !== true) return fail('oracle-invalid', ['next-step-missing']);
  return ok({currentTierId});
}

/** Tax payout as cash, recorded against a site id. pyramid addSettlementTax / tax-desk collect. */
export function evaluateTaxClaim({
  dueBefore, dueAfter, cashBefore, cashAfter, siteId,
} = {}) {
  if (!siteId) return fail('biz-fail', ['no-owned-or-controlled-site']);
  if (!Number.isFinite(dueBefore) || dueBefore <= 0) return fail('biz-fail', ['no-tax-due']);
  if (!Number.isFinite(dueAfter) || dueAfter >= dueBefore)
    return fail('biz-fail', ['tax-due-did-not-decrease']);
  if (!Number.isFinite(cashBefore) || !Number.isFinite(cashAfter) || cashAfter <= cashBefore)
    return fail('biz-fail', ['cash-did-not-increase']);
  return ok({siteId, dueDelta: dueBefore - dueAfter, cashDelta: cashAfter - cashBefore});
}

/** Clan-channel send: structured tab id + a new player-authored row, not toast text. */
export function evaluateClanChat({channel, sent, messageAppeared} = {}) {
  if (channel !== 'clan' && channel !== 'gang')
    return fail('biz-fail', ['clan-channel-not-selected'], {channel: channel ?? null});
  if (sent !== true) return fail('biz-fail', ['chat-not-sent']);
  if (messageAppeared !== true) return fail('biz-fail', ['chat-row-missing']);
  return ok({channel});
}
