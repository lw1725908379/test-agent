/**
 * ROW-019-032 Android migration precondition: RESET_LENNY -> motel (火烈鸟礁)
 * -> start-point normalization. Pure evaluators only (flows layer): no device,
 * ADB, network, Admin write or credentials. All I/O is injected by the caller.
 *
 * Why a dedicated evaluator instead of reusing `evaluateResetReadback`:
 * that helper is RESET_PRISON-specific (requires realm=''/epoch=0/prisonCleared=false
 * and ACK `prisonReset=true`). RESET_LENNY keeps the in-realm state and the
 * prison-escape statistics, clears `guide` (so lennyStart=0), and never sets
 * `prisonReset`. Treating a Lenny reset with the prison contract would fail
 * closed forever, so the two contracts are kept explicitly separate.
 *
 * Source facts (verified 2026-12-22):
 * - server `services/admin/internal/service/gm/guide.go`: RESET_LENNY requires
 *   realm_id + cycle_epoch, evicts the player and calls economy RESET_TO_LENNY;
 *   ACK carries accountUpdated/evictedFromScene but prisonReset=false.
 * - server `services/economy/internal/entity/guide_patch.go`: RESET_TO_LENNY
 *   sets guide=null, deletes starterGranted/suppliesPurchased/launderCredited
 *   and visit_city/became_criminal/return_motel, keeps prison_escaped/spit/intake.
 * - product `game/src/platform/hybrid/scenes.ts`: `tavern` -> motel Unity scene;
 *   `buildRealmSceneRoute` therefore targets `realm-scene=tavern` for motel.
 * - PC `test/specs/ROW-019-032.spec.mjs` S0/S1/S2: motel start = (111.0, 2.1,
 *   288.8), lennyStart=0, onFoot, input ready.
 */
export const RESET_LENNY_MODE = 'ADMIN_GM_GUIDE_MODE_RESET_LENNY';
export const MOTEL_REALM_SCENE = 'tavern';
export const MOTEL_LOC_ID = 'motel';

/** Normalized motel start anchor (PC START constant). */
export const MOTEL_START = Object.freeze({x: 111.0, y: 2.08, z: 288.8});
/** Max 2D distance from the motel start anchor that still counts as normalized. */
export const MOTEL_START_RADIUS_M = 3.0;

export const LENNY_START_STEPS = Object.freeze([
  'seat-before-reset',
  'admin-gm-guide-reset-lenny',
  'readback-guide-and-seat',
  'enter-motel-via-resume',
  'wait-scene-ready',
  'start-normalization',
]);

/**
 * Validate the RESET_LENNY acknowledgement against the in-realm contract.
 * `prisonReset=true` is explicitly rejected (wrong mode). `accountUpdated`
 * must be true and the realm/epoch in the ACK must match the requested scope.
 * `evictedFromScene` is recorded but not required (no scene => nothing to evict).
 * @returns {{ok:boolean, reasons:string[], evidence:Object}}
 */
export function evaluateLennyResetAck(ack, {realmId, cycleEpoch} = {}) {
  const reasons = [];
  if (!ack || ack.ok !== true) reasons.push('reset-not-acknowledged');
  const data = ack?.data && typeof ack.data === 'object' ? ack.data : {};
  if (ack?.ok === true && data.prisonReset === true) reasons.push('wrong-mode-prison-reset');
  if (ack?.ok === true && data.accountUpdated !== true) reasons.push('account-not-updated');
  if (typeof realmId === 'string' && realmId && data.realmId !== null && data.realmId !== realmId)
    reasons.push('ack-realm-mismatch');
  if (Number.isFinite(cycleEpoch) && cycleEpoch > 0 && data.cycleEpoch !== null && data.cycleEpoch !== cycleEpoch)
    reasons.push('ack-epoch-mismatch');
  return {
    ok: reasons.length === 0, reasons,
    evidence: {
      ok: ack?.ok === true, status: ack?.status ?? null, code: ack?.code ?? null,
      prisonReset: data.prisonReset === true, accountUpdated: data.accountUpdated === true,
      evictedFromScene: data.evictedFromScene === true,
      realmId: data.realmId ?? null, cycleEpoch: data.cycleEpoch ?? null,
    },
  };
}

/**
 * Validate the post-reset readback for RESET_LENNY. RESET_LENNY evicts the
 * player then re-enters the same realm scene, so the seat is intentionally
 * active again after re-entry; requiring a released seat would be wrong here
 * (unlike RESET_PRISON). The oracle is a verified same-account seat plus a
 * usable QA status whose `guide.done` no longer contains any cleared story
 * marker. Guide fields not exposed by the QA package are reported as
 * `unexposed` instead of being treated as a zero value.
 * @returns {{ok:boolean, status:string, reasons:string[], evidence:Object}}
 */
export function evaluateLennyReadback({seat = null, qaStatus = null} = {}) {
  const reasons = [];
  if (!seat || seat.ok !== true || !seat.data || seat.data.accountMatches !== true)
    reasons.push('seat-not-verified');
  if (!qaStatus || qaStatus.ok !== true) reasons.push('qa-status-unavailable');
  const done = Array.isArray(qaStatus?.guide?.done) ? qaStatus.guide.done : null;
  if (done === null) reasons.push('guide-done-unexposed');
  const clearedMarkers = ['lenny_talk', 'lenny_finish'];
  const leftover = done === null ? [] : done.filter(id => clearedMarkers.includes(id));
  if (leftover.length) reasons.push('guide-not-cleared');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? (done === null ? 'oracle-invalid' : 'data-precondition') : 'verified',
    reasons,
    evidence: {
      seat: seat?.data ? {seated: seat.data.seated === true, accountMatches: seat.data.accountMatches === true,
        scene: seat.data.scene ?? null} : null,
      guideDone: done,
      leftover,
      unexposed: {guide: !qaStatus?.guide, flags: true},
    },
  };
}

/**
 * Build a client-side resume route for an in-realm scene. Mirrors the product
 * `query.set('realm-scene', route.scene)` + `realm`/`epoch` boot contract and
 * the existing `buildIntroRoute` sanitization. Restricted to the 127.0.0.1
 * /index.html shell; strips prior route keys and all secret-like keys.
 * Pure string work, no navigation.
 * @param {string} currentUrl
 * @param {{realmScene:string, realmId:string, cycleEpoch:number, resume?:boolean}} target
 * `resume:false` drops `resume=1` for a cross-scene hop (Cursor: the hybrid
 * checkpoint of an occupied city seat otherwise drags Unity back to city).
 */
export function buildRealmSceneRoute(currentUrl, {realmScene, realmId, cycleEpoch, resume = true} = {}) {
  if (!MOTEL_REALM_SCENE || typeof realmScene !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(realmScene))
    throw new Error('env-block: realm scene invalid');
  if (typeof realmId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(realmId))
    throw new Error('env-block: realm id invalid');
  if (!Number.isInteger(cycleEpoch) || cycleEpoch <= 0)
    throw new Error('env-block: cycle epoch invalid');
  const url = new URL(currentUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/index.html')
    throw new Error('env-block: realm scene shell target invalid');
  for (const key of ['realm-scene', 'realm', 'epoch', 'resume', 'location', 'battle', 'clan', 'main-menu'])
    url.searchParams.delete(key);
  for (const key of [...url.searchParams.keys()]) {
    if (/token|password|ticket|receipt|openid|authorization/i.test(key)) url.searchParams.delete(key);
  }
  url.hash = '';
  if (resume !== false) url.searchParams.set('resume', '1');
  url.searchParams.set('realm-scene', realmScene);
  url.searchParams.set('realm', realmId);
  url.searchParams.set('epoch', String(cycleEpoch));
  return url.href;
}

/**
 * Validate the motel scene readiness and start-point normalization from one
 * bounded QA snapshot. Requires same-realm binding, Unity foreground scene
 * ready, locId=motel, onFoot (not inVehicle), and the player within
 * MOTEL_START_RADIUS_M of the motel start anchor. Guide done is recorded but
 * does not gate normalization (the QA package may not expose flags).
 * @returns {{ok:boolean, status:string, reasons:string[], evidence:Object}}
 */
export function evaluateMotelStart(qaStatus, {realmId, cycleEpoch} = {}) {
  const reasons = [];
  if (!qaStatus || qaStatus.ok !== true) return {
    ok: false, status: 'oracle-invalid', reasons: ['qa-status-unavailable'],
    evidence: {locId: null, player: null, dist2d: null, guideDone: null},
  };
  const conn = qaStatus.connection ?? {};
  const scene = qaStatus.scene ?? {};
  const player = qaStatus.player ?? {};
  if (typeof realmId === 'string' && realmId && conn.realmId !== realmId) reasons.push('realm-mismatch');
  if (Number.isFinite(cycleEpoch) && cycleEpoch > 0 && conn.realmEpoch !== cycleEpoch) reasons.push('epoch-mismatch');
  if (conn.routeReady !== true) reasons.push('route-not-ready');
  if (scene.locId !== MOTEL_LOC_ID) reasons.push('loc-not-motel');
  if (player.present !== true || player.alive !== true) reasons.push('player-not-ready');
  if (player.inVehicle === true) reasons.push('player-in-vehicle');
  const hasPos = Number.isFinite(player.x) && Number.isFinite(player.y) && Number.isFinite(player.z);
  if (!hasPos) reasons.push('position-unexposed');
  const dist2d = hasPos ? Math.hypot(player.x - MOTEL_START.x, player.z - MOTEL_START.z) : null;
  if (dist2d !== null && dist2d > MOTEL_START_RADIUS_M) reasons.push('start-out-of-radius');
  return {
    ok: reasons.length === 0, status: reasons.length ? 'data-precondition' : 'verified', reasons,
    evidence: {
      locId: scene.locId ?? null, realmScene: conn.realmScene ?? null,
      realmId: conn.realmId ?? null, realmEpoch: conn.realmEpoch ?? null,
      routeReady: conn.routeReady === true,
      player: hasPos ? {x: player.x, y: player.y, z: player.z, inVehicle: player.inVehicle === true,
        grounded: player.grounded === true} : null,
      dist2d, radius: MOTEL_START_RADIUS_M,
      guideDone: Array.isArray(qaStatus.guide?.done) ? qaStatus.guide.done : null,
    },
  };
}
