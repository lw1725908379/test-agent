/**
 * City-evacuation combat guard (flow layer, pure).
 *
 * Product `combat.ts#interruptOnHit` still fires under GM god: god only clamps
 * HP to 1 (`combat.ts:532-535`), then `INTERRUPT.Damage` cancels the exit hold
 * (`actionInterrupt.ts` LAND_CHANNEL; exit begin has no kind so it uses that
 * default). RN-018 02-exit-menu shows 投降 + threat marks at exit_west. This
 * helper classifies nearby QA npcs so the spec can clear bots / retry hold
 * instead of treating a combat interrupt as a product-fail.
 *
 * No device IO.
 */

export const HOSTILE_FACTIONS = Object.freeze(['police', 'criminal', 'fed']);
export const DEFAULT_HOSTILE_RADIUS_M = 40;

/**
 * Nearby living hostile NPCs from a projected `/__qa/entities` snapshot.
 * Missing dist2d falls back to xz distance from playerPos.
 */
export function nearbyHostiles(entities, {radiusM = DEFAULT_HOSTILE_RADIUS_M} = {}) {
  if (!entities || entities.ok !== true || !Array.isArray(entities.npcs))
    return {ok: false, reason: 'entities-unavailable', hostiles: [], radiusM};
  const px = Number(entities.playerPos?.x);
  const pz = Number(entities.playerPos?.z);
  const hasPlayer = Number.isFinite(px) && Number.isFinite(pz);
  const radius = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : DEFAULT_HOSTILE_RADIUS_M;
  const hostiles = entities.npcs.filter(npc => {
    if (!npc || npc.alive !== true) return false;
    if (!HOSTILE_FACTIONS.includes(npc.faction)) return false;
    let dist = Number(npc.dist2d);
    if (!Number.isFinite(dist) && hasPlayer && Number.isFinite(npc.x) && Number.isFinite(npc.z))
      dist = Math.hypot(npc.x - px, npc.z - pz);
    if (!Number.isFinite(dist)) return false;
    return dist <= radius;
  }).map(npc => ({
    id: npc.id || null, faction: npc.faction, kind: npc.kind || null,
    dist2d: Number.isFinite(npc.dist2d) ? npc.dist2d : null, role: npc.role || null,
  }));
  return {ok: true, reason: null, hostiles, radiusM: radius, count: hostiles.length};
}

/**
 * Whether the post-hold QA status has left the city roam scene.
 * Stay-in-roam after a 1.5s hold is the combat-interrupt / cuff / downed case.
 */
export function evaluateExitHoldLeftCity(status, {expectedFrom = 'roam'} = {}) {
  if (!status || status.ok !== true)
    return {ok: false, left: false, reason: 'status-unavailable', locId: null};
  const locId = status.scene?.locId ?? null;
  const alive = status.player?.alive === true;
  const cuffed = status.player?.cuffed === true;
  if (locId && locId !== expectedFrom) return {ok: true, left: true, reason: null, locId, alive, cuffed};
  const reasons = [];
  if (locId === expectedFrom) reasons.push('still-in-city');
  if (alive !== true) reasons.push('player-not-alive');
  if (cuffed === true) reasons.push('player-cuffed');
  return {ok: false, left: false, reason: reasons[0] ?? 'exit-hold-not-departed', locId, alive, cuffed, reasons};
}
