/**
 * Controlled, read-only product-state probe for Android economy cases.
 *
 * Why this exists: the QA diagnostic endpoints are deliberately bounded to
 * scene/UI/entity projections (`game/src/platform/qaReadonlyDiag.ts:1163-1198`,
 * `getStatus` at :598-704). They do NOT expose `PlayerState` wallet fields
 * (`cash`, `deposit`, `bankOpen`, `lennyDebt`, `lenny.*`, `tree`). Economy
 * assertions therefore need one stable, non-DOM channel onto the product state
 * itself, otherwise they would have to parse translated panel text and would
 * break on every UI change.
 *
 * Channel contract (stability):
 *  - one fixed `Runtime.evaluate` expression, no dynamic input from callers;
 *  - field whitelist from `game/src/core/state.ts:132-160` (PlayerState) and
 *    `:97-111` (LennyAccount / launder status);
 *  - no `g.act`, no storage writes, no DOM selectors, no class/text matching;
 *  - bounded arrays/strings, numeric sanitation, and origin check in the CDP
 *    session (`device/scene-leave-cdp.mjs`).
 *
 * When the product does not expose the debug global (formal builds strip it via
 * `VITE_STRIP_DEBUG_GLOBALS=1`, `game/src/mainMobile.ts:1271`), this probe
 * returns `{ok:false, reason:'product-state-unavailable'}` and every amount
 * assertion must fail closed instead of falling back to UI text.
 */

/** Fixed expression evaluated in the scene WebView by the CDP session. */
export const PRODUCT_STATE_READ_EXPRESSION = `(() => {
  const finite = v => typeof v === "number" && Number.isFinite(v) ? v : null;
  const bounded = (v, n) => Array.isArray(v) ? v.filter(x => typeof x === "string").slice(0, n).map(x => x.slice(0, 64)) : [];
  const g = window.__game;
  const origin = location.origin;
  const url = location.href.slice(0, 512);
  if (!g || !g.p) return {ok: false, reason: "product-state-unavailable", origin, url};
  const p = g.p;
  const l = p.lenny && typeof p.lenny === "object" ? p.lenny : {};
  const w = l.launder && typeof l.launder === "object" ? l.launder : {};
  const loc = g.loc && typeof g.loc === "object" ? g.loc : null;
  const def = loc && loc.def && typeof loc.def === "object" ? loc.def : {};
  return {ok: true, origin, url, state: {
    cash: finite(p.cash), deposit: finite(p.deposit), bankOpen: p.bankOpen === true,
    identity: typeof p.identity === "string" ? p.identity.slice(0, 24) : null,
    lennyDebt: finite(p.lennyDebt), lennyPaid: l.paid === true,
    lennyCash: finite(l.cash), lennyInvCount: Array.isArray(l.inv) ? l.inv.length : null,
    launder: {
      remaining: finite(w.remaining), total: finite(w.total), credited: finite(w.credited),
      progress: finite(w.progress), startedAtMs: finite(w.startedAtMs),
      processed: finite(w.processed), damaged: finite(w.damaged),
      deviceId: typeof w.deviceId === "string" ? w.deviceId.slice(0, 64) : null
    },
    tree: bounded(p.tree, 200), freeResearch: p.freeResearch === true,
    years: finite(g.profile && g.profile.years), sentenceYears: finite(g.seat && g.seat.sentenceYears),
    sceneLocId: typeof def.id === "string" ? def.id.slice(0, 64) : null,
    sceneKind: typeof def.kind === "string" ? def.kind.slice(0, 32) : null,
    detention: p.detention && typeof p.detention === "object" ? {
      points: finite(p.detention.points), decayIn: finite(p.detention.decayIn),
      releaseIn: finite(p.detention.releaseIn)
    } : {points: 0, decayIn: 0, releaseIn: 0}
  }};
})()`;

/**
 * Bounded QA wallet oracle for economy amount assertions (Cursor/PC alignment).
 *
 * The QA host owns the game object (`qaReadonlyDiag.ts:598-599 getStatus ->
 * source.getGame()`), so the legitimate product-state channel is
 * `/__qa/status.player.wallet` once the product publishes it. `projectQaStatus`
 * in `device/qa-diag.mjs` projects cash/deposit/bankOpen/lennyDebt/lennyCash/
 * treeCount with nulls for absent fields. Until the product patch merges, this
 * returns `{ok:false, reason:'wallet-projection-unavailable'}` and economy
 * cases stay fail-closed; HUD text, HTTP 200 and the overlay `__game` global
 * are never used as an amount verdict.
 *
 * Detention sampling keeps its separate CDP channel below; it does NOT make
 * wallet amounts authoritative. Pure function: no device/network I/O.
 * @param {object} status projected `/__qa/status` payload
 * @returns {{ok:boolean, reason?:string, state?:object}}
 */
export function projectQaWallet(status) {
  if (!status || typeof status !== 'object' || status.ok !== true)
    return {ok: false, reason: 'qa-status-unavailable'};
  const w = status.player?.wallet ?? null;
  if (!w || typeof w !== 'object') return {ok: false, reason: 'wallet-projection-unavailable'};
  const required = ['cash', 'deposit', 'bankOpen', 'lennyDebt', 'lennyCash'];
  const missing = required.filter(key =>
    key === 'bankOpen' ? typeof w.bankOpen !== 'boolean' : !Number.isFinite(w[key]));
  if (missing.length) return {ok: false, reason: `wallet-field-unexposed-${missing[0]}`};
  return {ok: true, state: {
    cash: w.cash, deposit: w.deposit, bankOpen: w.bankOpen,
    identity: typeof status.player?.identity === 'string' ? status.player.identity.slice(0, 24) : null,
    lennyDebt: w.lennyDebt, lennyPaid: false, lennyCash: w.lennyCash, lennyInvCount: null,
    launder: {remaining: null, total: null, credited: null, progress: null,
      startedAtMs: null, processed: null, damaged: null, deviceId: null},
    tree: [], freeResearch: false, years: null, sentenceYears: null,
    sceneLocId: typeof status.scene?.locId === 'string' ? status.scene.locId.slice(0, 64) : null,
    sceneKind: typeof status.scene?.locKind === 'string' ? status.scene.locKind.slice(0, 32) : null,
    treeCount: Number.isInteger(w.treeCount) ? w.treeCount : null,
    detention: {points: 0, decayIn: 0, releaseIn: 0},
  }};
}

/** Field names projected by the fixed expression (documentation + tests). */
export const PRODUCT_STATE_FIELDS = Object.freeze([
  'cash', 'deposit', 'bankOpen', 'identity', 'lennyDebt', 'lennyPaid', 'lennyCash',
  'lennyInvCount', 'launder', 'tree', 'freeResearch', 'years', 'sentenceYears',
  'sceneLocId', 'sceneKind', 'detention',
]);

const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const bool = value => value === true;

/**
 * Project the bounded CDP value into a sanitized economy state snapshot.
 * Never guesses missing fields: a missing wallet field invalidates the oracle.
 * @param {object} raw value returned by PRODUCT_STATE_READ_EXPRESSION
 * @returns {{ok:boolean, reason?:string, state?:object}} projected snapshot
 */
export function projectProductState(raw) {
  if (!raw || typeof raw !== 'object') return {ok: false, reason: 'product-state-invalid'};
  if (raw.ok !== true) return {ok: false, reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 80) : 'product-state-unavailable'};
  const s = raw.state && typeof raw.state === 'object' ? raw.state : null;
  if (!s) return {ok: false, reason: 'product-state-shape-invalid'};
  const w = s.launder && typeof s.launder === 'object' ? s.launder : {};
  const state = {
    cash: finite(s.cash), deposit: finite(s.deposit), bankOpen: bool(s.bankOpen),
    identity: typeof s.identity === 'string' ? s.identity.slice(0, 24) : null,
    lennyDebt: finite(s.lennyDebt), lennyPaid: bool(s.lennyPaid),
    lennyCash: finite(s.lennyCash), lennyInvCount: finite(s.lennyInvCount),
    launder: {
      remaining: finite(w.remaining), total: finite(w.total), credited: finite(w.credited),
      progress: finite(w.progress), startedAtMs: finite(w.startedAtMs),
      processed: finite(w.processed), damaged: finite(w.damaged),
      deviceId: typeof w.deviceId === 'string' ? w.deviceId.slice(0, 64) : null,
    },
    tree: Array.isArray(s.tree) ? s.tree.filter(x => typeof x === 'string').slice(0, 200).map(x => x.slice(0, 64)) : [],
    freeResearch: bool(s.freeResearch),
    years: finite(s.years), sentenceYears: finite(s.sentenceYears),
    sceneLocId: typeof s.sceneLocId === 'string' ? s.sceneLocId.slice(0, 64) : null,
    sceneKind: typeof s.sceneKind === 'string' ? s.sceneKind.slice(0, 32) : null,
    detention: s.detention && typeof s.detention === 'object' ? {
      points: finite(s.detention.points), decayIn: finite(s.detention.decayIn),
      releaseIn: finite(s.detention.releaseIn),
    } : {points: 0, decayIn: 0, releaseIn: 0},
  };
  const required = ['cash', 'deposit', 'lennyDebt', 'lennyCash'];
  const missing = required.filter(key => state[key] === null);
  if (missing.length) return {ok: false, reason: `product-state-unexposed-${missing[0]}`, state};
  return {ok: true, state};
}
