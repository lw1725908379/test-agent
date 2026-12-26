/**
 * City (Miami / roam) start normalization evaluators (flows layer, pure).
 *
 * The direct city route can spawn the player inside the account's own vehicle
 * (server spawn manifest `vehicle: account.player.vehicleUid`, room.ts:3216).
 * Business specs need an on-foot, settled, non-swimming player before real
 * touch actions; this module only evaluates live QA snapshots — TP and touch
 * are owned by the caller/runtime.
 */
export const CITY_SCENE_ID = 'roam';
export const CITY_SCENE_NAME = '迈阿密海滨特区';
export const SETTLED_SPEED_MAX = 0.22;

/** Evaluate QA status after direct city entry (locId/binding/player presence). */
export function evaluateCityReady(qaStatus, {realmId = null, cycleEpoch = null} = {}) {
  if (!qaStatus || qaStatus.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['qa-status-unavailable'], evidence: null};
  }
  const conn = qaStatus.connection ?? {};
  const scene = qaStatus.scene ?? {};
  const player = qaStatus.player ?? {};
  const reasons = [];
  if (typeof realmId === 'string' && realmId && conn.realmId !== realmId) reasons.push('realm-mismatch');
  if (Number.isFinite(cycleEpoch) && cycleEpoch > 0 && conn.realmEpoch !== cycleEpoch) reasons.push('epoch-mismatch');
  if (conn.routeReady !== true) reasons.push('route-not-ready');
  if (scene.locId !== CITY_SCENE_ID) reasons.push('loc-not-roam');
  if (player.present !== true || player.alive !== true) reasons.push('player-not-ready');
  const hasPos = [player.x, player.y, player.z].every(Number.isFinite);
  if (!hasPos) reasons.push('position-unexposed');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    evidence: {
      locId: scene.locId ?? null,
      realmScene: conn.realmScene ?? null,
      realmId: conn.realmId ?? null,
      realmEpoch: conn.realmEpoch ?? null,
      routeReady: conn.routeReady === true,
      player: hasPos ? {
        x: player.x, y: player.y, z: player.z,
        identity: player.identity ?? null,
        inVehicle: player.inVehicle === true,
        swimming: player.swimming === true,
        grounded: player.grounded === true,
        speed: Number.isFinite(player.speed) ? player.speed : null,
      } : null,
    },
  };
}

/**
 * Evaluate one QA status snapshot for a settled on-foot player in the city:
 * inVehicle=false, swimming=false, grounded=true, speed<0.22, finite position.
 * `identity` is recorded but not constrained here.
 */
export function evaluateCityOnFoot(status, {expectedScene = CITY_SCENE_ID} = {}) {
  if (!status || status.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['status-unavailable'], evidence: null};
  }
  const p = status.player ?? {};
  const reasons = [];
  if (status.scene?.locId !== expectedScene) reasons.push('scene-not-roam');
  if (p.present !== true || p.alive !== true) reasons.push('player-not-ready');
  if (p.inVehicle !== false) reasons.push('player-in-vehicle');
  if (p.swimming !== false) reasons.push('player-swimming');
  if (p.grounded !== true) reasons.push('player-not-grounded');
  if (!Number.isFinite(p.speed) || p.speed >= SETTLED_SPEED_MAX) reasons.push('player-not-settled');
  const hasPos = [p.x, p.y, p.z].every(Number.isFinite);
  if (!hasPos) reasons.push('position-unexposed');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    evidence: {
      locId: status.scene?.locId ?? null,
      identity: p.identity ?? null,
      position: hasPos ? {x: p.x, y: p.y, z: p.z} : null,
      grounded: p.grounded ?? null,
      swimming: p.swimming ?? null,
      inVehicle: p.inVehicle ?? null,
      speed: Number.isFinite(p.speed) ? p.speed : null,
    },
  };
}
