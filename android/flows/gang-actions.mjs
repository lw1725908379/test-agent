/**
 * Product gang/territory commands allowed on the Android overlay act bridge.
 *
 * These are the same `g.act` names the mobile panels call
 * (`ui-mobile/panels/gang.ts`, `gangGate.ts`, `social.ts`). Specs prefer real
 * touch on panel buttons; overlay is the fail-closed fallback when a rect is
 * missing. GM is never used to found a gang, place a bid, or send chat.
 */

/** Overlay act names for module 11. */
export const GANG_ACTIONS = Object.freeze([
  'gangs.foundGang',
  'gangs.depositGang',
  'gangs.placeBid',
  'gangs.withdrawBid',
  'gangs.claimGangCash',
  'party.chat',
  'social.sendChat',
  'pyramid.collectSettlementTax',
]);

const AMOUNT_ACTIONS = new Set(['gangs.depositGang', 'gangs.placeBid']);
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_AMOUNT = 5_000_000;
const MAX_TEXT = 80;

/** True when `action` is a whitelisted gang overlay command. */
export function isGangAction(action) {
  return GANG_ACTIONS.includes(action);
}

/**
 * Bound overlay args for a gang command. Rejects extra keys and out-of-range
 * amounts so a typo cannot become a write.
 */
export function sanitizeGangActionArgs(action, args = {}) {
  if (!isGangAction(action)) return {ok: false, reason: 'overlay-action-not-allowed'};
  if (!args || typeof args !== 'object' || Array.isArray(args))
    return {ok: false, reason: 'overlay-args-invalid'};
  if (action === 'gangs.foundGang') {
    const name = typeof args.name === 'string' ? args.name.normalize('NFC').trim() : '';
    const tag = typeof args.tag === 'string' ? args.tag.trim() : '';
    if ([...name].length < 4 || [...name].length > 16) return {ok: false, reason: 'clan-name-invalid'};
    if (!/^[A-Za-z0-9]{4}$/.test(tag)) return {ok: false, reason: 'clan-tag-invalid'};
    return {ok: true, args: {name, tag, info: {emblem: 0, language: '中文', entry: 'open', description: ''}}};
  }
  if (AMOUNT_ACTIONS.has(action)) {
    const amount = Number(args.amount);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > MAX_AMOUNT)
      return {ok: false, reason: 'amount-invalid'};
    if (action === 'gangs.placeBid') {
      const businessId = typeof args.businessId === 'string' ? args.businessId : '';
      if (!ID_PATTERN.test(businessId)) return {ok: false, reason: 'business-id-invalid'};
      return {ok: true, args: {businessId, amount}};
    }
    return {ok: true, args: {amount}};
  }
  if (action === 'gangs.withdrawBid') {
    const businessId = typeof args.businessId === 'string' ? args.businessId : '';
    if (!ID_PATTERN.test(businessId)) return {ok: false, reason: 'business-id-invalid'};
    return {ok: true, args: {businessId}};
  }
  if (action === 'gangs.claimGangCash') return {ok: true, args: {}};
  if (action === 'pyramid.collectSettlementTax') {
    const id = typeof args.id === 'string' ? args.id : '';
    if (!ID_PATTERN.test(id)) return {ok: false, reason: 'settlement-id-invalid'};
    return {ok: true, args: {id}};
  }
  if (action === 'party.chat' || action === 'social.sendChat') {
    const channel = args.channel === 'clan' || args.channel === 'gang' ? args.channel : null;
    const text = typeof args.text === 'string' ? args.text.trim().slice(0, MAX_TEXT) : '';
    if (!channel) return {ok: false, reason: 'chat-channel-invalid'};
    if (!text) return {ok: false, reason: 'chat-text-invalid'};
    return {ok: true, args: {channel, text}};
  }
  return {ok: false, reason: 'overlay-action-not-allowed'};
}
