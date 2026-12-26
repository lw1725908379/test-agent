/**
 * Product-state verdict for the final bridge crossing (flows layer, pure).
 *
 * Product evidence (current V2 big-world map):
 * - `core/data/reefCayV2.ts:9` origin [130,266], `core/locations/reefTerrainV2.gen.js:13,21`
 *   BRIDGE_CX=8.5 / BRIDGE_TRIGGER_Z=-238 / BRIDGE_ROAD_W=14.4 -> `core/locations/motelV2.ts:139-142`
 *   `borderExits {side:'n',exitId:'exit_w',minCross:131.3,maxCross:145.7,inset:28,minHeight}`.
 * - `core/world/location.ts:5046-5068 borderExitAt`: dist = p.z - 28, crossing needs dist<=0.
 * - `core/world/vehicle.ts:1882-1905 bridgeExitStop/parkAtBridgeExit`: the car is parked at
 *   the line while the room switch happens, so position/remaining MUST NOT be the verdict.
 * - `core/systems/guide.ts:230` enter_miami.done = stat(g,'visit_city')>0; `:292`
 *   city_enter -> enter_miami; `V2_STEP_HOW.enter_miami`: bridge-mid menu OR drive over the line.
 * - PC `test/specs/ROW-019-032.spec.mjs:665-720`: holdKeyUntil("w") until
 *   `loc==='roam' && guide.done includes enter_miami`, or realm-map pins; roam loads ~78s.
 *
 * Primary channel is the authoritative QA product state (`/__qa/status.guide`);
 * the realm-map pin count is DOM fallback only. No device I/O, no state writes.
 */
export const CROSS_DEFAULTS = Object.freeze({maxPolls: 240, pollMs: 500});

/** PC `holdKeyUntil("w")` equivalent: keep throttle held, no steering/brake. */
export function crossHoldCommand() {
  return Object.freeze({dir: 0, throttle: true, brake: false});
}

/**
 * Decide whether the product has actually accepted the crossing.
 * `status` is `projectQaStatus` output; `pinCount` is an optional CDP read of
 * `button.realm-pin` (DOM fallback, never a fake pass on its own).
 */
export function evaluateCrossOutcome({status = null, ui = null, pinCount = 0, hostKind = null} = {}) {
  const done = Array.isArray(status?.guide?.done) ? status.guide.done : [];
  const step = typeof status?.guide?.step === 'string' ? status.guide.step : null;
  const pins = Number.isFinite(pinCount) && pinCount > 0 ? Math.trunc(pinCount) : 0;
  const evidence = {guideDone: done, guideStep: step, pinCount: pins, hostKind,
    panelsOpen: ui?.panelsOpen ?? null, inVehicle: status?.player?.inVehicle ?? null};
  const taskDone = done.includes('enter_miami') || done.includes('city_enter');
  // `enter_miami` completing moves activeStep to become_criminal (经验 :41).
  const stepAdvanced = step === 'become_criminal' || step === 'new_life' || step === 'return_motel';
  if (taskDone || stepAdvanced)
    return {ok: true, terminal: 'crossing-observed', reason: null, evidence};
  // PC 经验 :36: crossing triggers navigation; the realm-map (hybrid-shell)
  // page has loc=null and an empty guide projection. The QA `host.kind` plus
  // null player and visible panels is the authoritative product state, more
  // reliable than a CDP pin probe whose devtools socket may be unavailable.
  const realmShell = hostKind === 'hybrid-shell' && status?.player === null && ui?.panelsOpen === true;
  if (pins > 0 || realmShell)
    return {ok: true, terminal: 'realm-map-observed', reason: null, evidence};
  return {ok: false, terminal: null, reason: 'biz-fail: crossing-not-observed', evidence};
}
