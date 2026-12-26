/**
 * Product economy commands used by Android RN-051..RN-058.
 *
 * These are the real product actions (`game/src/core/systems/economy/index.ts:
 * 89-127`), sent through the existing controlled overlay bridge
 * (`window.__rnOverlayIngest` type='act' -> `g.act`). They are NOT GM/tools
 * writes: each command runs the same product-side checks as the mobile panel
 * submit (`backend/bankOperations.ts`, `backend/barterOperations.ts`,
 * `ui-shared/supplyUnlock.ts`). GM remains setup-only.
 *
 * Keeping one whitelist here (shared by the device bridge and the step library)
 * avoids copying action names across eight specs and makes argument bounds
 * unit-testable before any device run.
 */

/** @type {readonly string[]} product command names allowed on the overlay bridge. */
export const ECONOMY_ACTIONS = Object.freeze([
  'economy.openBank',
  'economy.withdrawDeposit',
  'economy.loadLaunderer',
  'economy.stashCash',
  'economy.withdrawCash',
  'economy.repayLenny',
  'economy.research',
  'economy.barter',
  'economy.buy',
]);

/** Commands that take a positive integer `amount`. */
export const AMOUNT_ACTIONS = Object.freeze([
  'economy.withdrawDeposit', 'economy.loadLaunderer', 'economy.stashCash',
  'economy.withdrawCash', 'economy.repayLenny',
]);

const ID_ACTIONS = Object.freeze(['economy.research', 'economy.barter']);
const MAX_AMOUNT = 5_000_000; // room.ts economy receipts are bounded; keep the harness stricter.
const ID_PATTERN = /^[a-z][a-z0-9_-]{1,63}$/;

/** True for whitelisted product commands (never for GM/tools actions). */
export function isEconomyAction(action) {
  return typeof action === 'string' && ECONOMY_ACTIONS.includes(action);
}

/**
 * Bound command arguments before they reach the product. Returns
 * `{ok, reason}`; callers must fail closed on `ok:false`.
 */
export function validateEconomyArgs(action, args = {}) {
  if (!isEconomyAction(action)) return {ok: false, reason: 'economy-action-not-allowed'};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {ok: false, reason: 'economy-args-invalid'};
  if (AMOUNT_ACTIONS.includes(action)) {
    const amount = args.amount;
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT)
      return {ok: false, reason: `economy-amount-invalid-${amount}`};
  }
  if (ID_ACTIONS.includes(action) && (typeof args.id !== 'string' || !ID_PATTERN.test(args.id)))
    return {ok: false, reason: 'economy-id-invalid'};
  if (action === 'economy.buy') {
    if (typeof args.shop !== 'string' || !ID_PATTERN.test(args.shop)) return {ok: false, reason: 'economy-shop-invalid'};
    if (typeof args.entry !== 'string' || args.entry.length > 80) return {ok: false, reason: 'economy-entry-invalid'};
    if (args.qty !== undefined && (!Number.isInteger(args.qty) || args.qty <= 0 || args.qty > 100))
      return {ok: false, reason: 'economy-qty-invalid'};
  }
  const allowed = AMOUNT_ACTIONS.includes(action) ? ['amount']
    : ID_ACTIONS.includes(action) ? ['id']
      : action === 'economy.buy' ? ['shop', 'entry', 'qty'] : [];
  const extra = Object.keys(args).filter(key => !allowed.includes(key));
  return extra.length ? {ok: false, reason: `economy-arg-unexpected-${extra[0]}`} : {ok: true, reason: null};
}
