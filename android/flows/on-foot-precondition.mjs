/**
 * On-foot normalization precondition (flows layer, pure state predicate).
 *
 * Industry pattern: guard clauses + an explicit state predicate + idempotent
 * action decision + fail-closed reasons, instead of branching on a concrete
 * host/scene name ("state X never needs Y"). Resources (Unity device binding,
 * CDP devtools, touch channel) are acquired lazily by the caller only when the
 * decided action requires them.
 *
 * Product facts: `evaluateMotelStart` requires onFoot; RESET_LENNY only clears
 * guide while online resume can restore the driver seat. `vehicle.ts:701-702`
 * LEAVE_HOLD_SEC=0.8s / LEAVE_BLOCK_AFTER_ENTER_SEC=0.3s. The HUD
 * `data-tctl="leave"` control is the product input channel.
 */
export const ON_FOOT_ACTIONS = Object.freeze({
  NOOP: 'noop', WAIT_HUD: 'wait-hud', HOLD_LEAVE: 'hold-leave', BLOCK: 'block',
});

/** One bounded QA/UI snapshot -> explicit phase, action and evidence. Pure. */
export function evaluateOnFootPrecondition(qaStatus, {hud = null} = {}) {
  const player = qaStatus?.player ?? null;
  const hostKind = qaStatus?.host?.kind ?? null;
  const evidence = {hostKind, playerPresent: player?.present === true,
    inVehicle: player?.inVehicle ?? null, panelsOpen: qaStatus?.ui?.panelsOpen ?? null,
    leaveVisible: hud?.leaveVisible === true, leavePoint: hud?.leavePoint ?? null};
  const decide = (phase, action, reasons = []) => ({ok: action !== ON_FOOT_ACTIONS.BLOCK,
    phase, action, reasons, evidence});
  // Guard: the oracle itself must be usable; never guess a vehicle state.
  if (!qaStatus || qaStatus.ok !== true || typeof qaStatus.player === 'undefined')
    return decide('oracle-unavailable', ON_FOOT_ACTIONS.BLOCK, ['oracle-invalid: qa-status-unavailable']);
  // Guard: no player/vehicle state to normalize -> idempotent no-op. This is a
  // state predicate, not a hardcoded "realm map state needs no exit".
  if (player?.present !== true || typeof player.inVehicle !== 'boolean')
    return decide('no-player-vehicle-state', ON_FOOT_ACTIONS.NOOP);
  if (player.inVehicle === false) return decide('on-foot', ON_FOOT_ACTIONS.NOOP);
  // Guard: an action may only start when the product control is observable.
  if (hud?.leaveVisible !== true || !hud?.leavePoint)
    return decide('in-vehicle-hud-pending', ON_FOOT_ACTIONS.WAIT_HUD);
  return decide('in-vehicle-hud-ready', ON_FOOT_ACTIONS.HOLD_LEAVE);
}

/** Bounded readback predicate for the product long-press outcome. Pure. */
export function evaluateOnFootReadback(qaStatus) {
  const inVehicle = qaStatus?.player?.inVehicle ?? null;
  return {ok: qaStatus?.ok === true,
    onFoot: inVehicle === false,
    phase: inVehicle === false ? 'on-foot' : inVehicle === true ? 'in-vehicle' : 'oracle-unavailable',
    reasons: qaStatus?.ok === true ? [] : ['oracle-invalid: qa-status-unavailable'],
    evidence: {inVehicle}};
}
