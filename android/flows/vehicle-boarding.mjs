/**
 * ROW-023 vehicle-door boarding flow (flows layer, injected, QA-state-first).
 *
 * Business alignment with PC `test/specs/ROW-019-032.spec.mjs:485-622` (add 10-11):
 * re-resolve the player's car by uid and wait for coordinates to settle, derive
 * the door point from the product QA vehicle `door` field (the QA equivalent of
 * `loc.seatEntryPoint(ch, v, 0)`), walk `current -> approach (door + 1m outward)
 * -> door`, align facing, then enter through the product interaction menu and
 * require the authoritative `inVehicle === true` state.
 *
 * Product oracles: `platform/qaReadonlyDiag.ts:820-860` exposes
 * `vehicles[].{door,body,uid,owner,speed,yaw}`; `core/systems/boarding.ts:55-75`
 * uses `seatEntryPoint`; `core/systems/controls.ts:209-215` registers `ctl.vehicle`.
 * `ctl.interact` is a product whitelist action (`device/scene-leave-cdp.mjs:26`).
 *
 * No game state, yaw or entity is written directly: reads, walk, facing, action,
 * records and sleeps are injected. Fail-closed on missing uid/door, unverified
 * action, unsettled/unstable car, side effects and bounded limits.
 */
import {sanitizeError} from '../framework/error-evidence.mjs';

/** Semantic enter option and door menu prefix from product interaction menu. */
export const ENTER_OPTION_ID = 'enter';
export const DOOR_MENU_PREFIX = 'veh:';

const DEFAULT_OPTIONS = Object.freeze({maxPolls: 40, pollMs: 150, settleMs: 300, stableDelta: 0.15, minSettleSamples: 2});

const finite = v => Number.isFinite(v);

/**
 * Re-resolve the player's car by uid (vehicle entities can be rebuilt with a new
 * id but the same uid), preferring a settled owner==='player' car. Pure.
 * @param {{before:Object, after:Object}} snapshots projected /__qa/entities
 */
export function evaluatePlayerCar({before = null, after = null} = {}) {
  const list = snap => Array.isArray(snap?.vehicles) ? snap.vehicles : [];
  const beforeCar = list(before).find(v => (v?.owner === 'player' || v?.mine === true) && v?.defId);
  const candidates = list(after).filter(v => v?.defId &&
    (v?.owner === 'player' || v?.mine === true || (beforeCar?.uid && v?.uid === beforeCar.uid)));
  if (!candidates.length) return {ok: false, reason: 'data-precondition: player-vehicle-unavailable', car: null, uid: beforeCar?.uid ?? null};
  const car = (beforeCar?.uid && candidates.find(v => v.uid === beforeCar.uid)) || candidates[0];
  return {ok: true, reason: null, car, uid: typeof car?.uid === 'string' ? car.uid : null};
}

/**
 * Build the door approach and entry points using the product QA door field.
 * `approach` is 1m outward from the car centre along the door direction (PC
 * `seatEntryPoint` + 1m approach policy), never the car centre itself. Pure.
 */
export function buildDoorApproach(car, player, {outward = 1} = {}) {
  if (!car || !finite(car?.door?.x) || !finite(car?.door?.z) || !finite(car?.x) || !finite(car?.z))
    return {ok: false, reason: 'oracle-invalid: vehicle-door-unexposed', approach: null, entry: null};
  const dx = car.door.x - car.x, dz = car.door.z - car.z;
  const len = Math.hypot(dx, dz);
  if (!(len > 0.01)) return {ok: false, reason: 'oracle-invalid: vehicle-door-degenerate', approach: null, entry: null};
  const y = finite(car.door.y) ? car.door.y : (finite(car.y) ? car.y : null);
  // PC `computeStand` 半径内候选：门点沿车心方向内缩 0.35m 作为最终落点，
  // 避免 walk 的 arrivalRadius 提前停在车尾 trunk 区、刚好超出 boardReach=2m。
  const inward = 0.35;
  const stand = {x: +(car.door.x - (dx / len) * inward).toFixed(2), y: y,
    z: +(car.door.z - (dz / len) * inward).toFixed(2)};
  return {ok: true, reason: null,
    approach: {x: +(car.door.x + (dx / len) * outward).toFixed(2),
      y: y, z: +(car.door.z + (dz / len) * outward).toFixed(2)},
    stand, entry: {x: car.door.x, y: y, z: car.door.z, id: car.id, uid: car.uid ?? null}};
}

/**
 * Product boarding reach: `doorInReach` (core/systems/trunk.ts:259-264) uses the
 * player-to-vehicle-CENTRE distance against `boardReach` = 2m for cars
 * (core/world/vehicle.ts:705-707). The door point is a stand/facing anchor, not
 * the authoritative interaction centre. Pure.
 */
export function evaluateBoardRange(car, player, {reach = 2} = {}) {
  if (!car || !finite(car?.x) || !finite(car?.z) || !finite(player?.x) || !finite(player?.z))
    return {ok: false, reason: 'oracle-invalid: board-range-unexposed', boardDist: null, reach};
  const boardDist = +Math.hypot(player.x - car.x, player.z - car.z).toFixed(3);
  return {ok: boardDist <= reach, reason: boardDist <= reach ? null : 'data-precondition: board-out-of-reach', boardDist, reach};
}

/** Require the own vehicle door menu with an enabled `enter` option (PC readWorldMenuState). Pure. */
export function evaluateBoardMenu(ui, carId) {
  const menu = ui?.hudMenu;
  const id = typeof menu?.id === 'string' ? menu.id : '';
  const own = id.startsWith(`${DOOR_MENU_PREFIX}${carId}:door`);
  const enter = (Array.isArray(menu?.options) ? menu.options : []).find(item => item?.id === ENTER_OPTION_ID);
  return {ok: own && Boolean(enter) && enter?.blocked == null,
    reason: own && Boolean(enter) && enter?.blocked == null ? null : 'data-precondition: board-menu-unavailable',
    menuId: id || null, enterBlocked: enter?.blocked ?? null};
}

/** Stability gate: coordinates must stop drifting across consecutive samples. Pure. */
export function evaluateCarSettled(samples, {stableDelta = 0.15, minSettleSamples = 2} = {}) {
  const cars = Array.isArray(samples) ? samples.filter(s => s && finite(s.x) && finite(s.z)) : [];
  if (cars.length < minSettleSamples) return {ok: false, reason: 'data-precondition: car-settle-samples-insufficient'};
  const last = cars.at(-1);
  for (let i = cars.length - minSettleSamples; i < cars.length; i++) {
    if (Math.abs(cars[i].x - last.x) > stableDelta || Math.abs(cars[i].z - last.z) > stableDelta)
      return {ok: false, reason: 'data-precondition: car-coordinates-unstable'};
  }
  return {ok: true, reason: null, car: last};
}

/** Evaluate the boarding outcome from authoritative before/after QA states. */
export function evaluateBoardingOutcome({beforeStatus = null, afterStatus = null, afterUi = null,
  carReached = false, enterAction = null, carUid = null} = {}) {
  const before = Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : null;
  const after = Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : null;
  const evidence = {
    carReached, enterAction, carUid,
    vehicleId: afterStatus?.player?.vehicleId ?? null,
    inVehicleBefore: beforeStatus?.player?.inVehicle ?? null,
    inVehicle: afterStatus?.player?.inVehicle ?? null,
    guideBefore: before, guideAfter: after,
    panelsOpen: afterUi?.panelsOpen ?? null, dialogueOpen: afterUi?.dialogue?.open ?? null,
    hudMenuId: afterUi?.hudMenu?.id ?? null,
  };
  if (!before || !after) return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: guide-done-unexposed', evidence};
  if (before.some(item => !after.includes(item)))
    return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: task-state-regressed', evidence};
  if (evidence.inVehicleBefore === true && evidence.inVehicle === true) return {ok: true, status: 'passed', reason: null, evidence};
  if (!carReached) return {ok: false, status: 'data-precondition', reason: 'data-precondition: vehicle-door-unreachable', evidence};
  if (enterAction !== ENTER_OPTION_ID)
    return {ok: false, status: 'input-invalid', reason: 'input-invalid: board-action-unverified', evidence};
  if (afterStatus?.player?.inVehicle !== true)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: boarding-not-observed', evidence};
  if (afterUi?.panelsOpen !== false || afterUi?.dialogue?.open !== false)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: unexpected-side-effects', evidence};
  return {ok: true, status: 'passed', reason: null, evidence};
}

/**
 * Run the QA-state-first boarding stage over injected adapters.
 * Required: `readUi`, `readStatus`, `readEntities`, `overlay`, `walkToDoor`,
 * `faceDoor`, `record`, `sleep`. No DOM dependency. `options.maxPolls` bounds
 * every wait; `stableDelta`/`minSettleSamples` follow the PC car-settle policy.
 */
export async function runVehicleBoardingStage({
  readUi, readStatus, readEntities, overlay, walkToDoor, faceDoor,
  record = async () => {}, sleep = async () => {}, onState = null, options = {},
} = {}) {
  for (const [name, fn] of Object.entries({readUi, readStatus, readEntities, walkToDoor, faceDoor, record, sleep}))
    if (typeof fn !== 'function') throw new Error('env-block: vehicle-boarding-arguments-invalid');
  if (!overlay || typeof overlay.act !== 'function') throw new Error('env-block: vehicle-boarding-arguments-invalid');
  if (onState !== null && typeof onState !== 'function') throw new Error('env-block: vehicle-boarding-arguments-invalid');
  const o = {...DEFAULT_OPTIONS, ...options};
  if (!Number.isSafeInteger(o.maxPolls) || o.maxPolls < 1 || o.maxPolls > 200 ||
      !Number.isSafeInteger(o.pollMs) || o.pollMs < 1 || o.pollMs > 5000 ||
      !Number.isSafeInteger(o.settleMs) || o.settleMs < 0 || o.settleMs > 10000 ||
      !Number.isFinite(o.stableDelta) || o.stableDelta <= 0 || o.stableDelta > 1 ||
      !Number.isSafeInteger(o.minSettleSamples) || o.minSettleSamples < 2 || o.minSettleSamples > 10)
    throw new Error('env-block: vehicle-boarding-options-invalid');
  const reasonOf = message => {
    const value = typeof message === 'string' ? message : '';
    return /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(value)
      ? value : 'biz-fail: vehicle-boarding-failed';
  };
  const beforeStatus = await readStatus();
  const beforeEntities = await readEntities();
  const steps = [], textInfo = [];
  let carReached = false, enterAction = null, carUid = null, terminal = null;
  let afterUi = null, afterStatus = null;
  try {
    // uid-first re-resolution and coordinate settle (PC car-settle / car-reid).
    const samples = [];
    let car = null;
    for (let poll = 0; poll <= o.maxPolls; poll++) {
      const live = await readEntities();
      const pick = evaluatePlayerCar({before: beforeEntities, after: live});
      if (pick.ok) { samples.push(pick.car); car = pick.car; }
      const stable = evaluateCarSettled(samples, {stableDelta: o.stableDelta, minSettleSamples: o.minSettleSamples});
      afterUi = await readUi();
      afterStatus = await readStatus();
      if (afterStatus?.player?.inVehicle === true) { terminal = 'already-in-vehicle'; break; }
      if (stable.ok && samples.length >= o.minSettleSamples) break;
      if (poll === o.maxPolls) break;
      await sleep(o.pollMs);
    }
    if (!terminal) {
      const stable = evaluateCarSettled(samples, {stableDelta: o.stableDelta, minSettleSamples: o.minSettleSamples});
      if (!stable.ok) throw new Error(stable.reason);
      car = stable.car; carUid = car?.uid ?? null;
      const player = beforeEntities.playerPos ?? null;
      const points = buildDoorApproach(car, player);
      if (!points.ok) throw new Error(points.reason);
      await record({stage: 'vehicle-door-planned', uid: carUid, id: car.id,
        approach: points.approach, stand: points.stand, entry: points.entry, settleSamples: samples.length});
      const walk = await walkToDoor({car, approach: points.approach, stand: points.stand,
        entry: points.entry, player});
      if (!walk || walk.ok !== true) throw new Error(walk?.reason ?? 'data-precondition: vehicle-door-unreachable');
      carReached = true;
      steps.push({step: steps.length + 1, role: 'walk', uid: carUid, approach: points.approach, via: walk.via ?? 'qa-walk'});
      await record({stage: 'vehicle-door-reached', uid: carUid, id: car.id, via: walk.via ?? 'qa-walk'});
      await onState?.('door-reached', {uid: carUid, id: car.id});
      // PC: face the door anchor, then the car centre if the own menu is absent;
      // require the 2m centre reach and `veh:<id>:door` with enabled `enter`.
      const face = await faceDoor({car, stand: points.stand, entry: points.entry,
        target: {x: car.x, z: car.z}});
      if (!face || face.ok !== true) throw new Error(face?.reason ?? 'input-invalid: door-facing-unverified');
      let range = null, menuGate = null;
      for (let poll = 0; poll <= o.maxPolls; poll++) {
        afterUi = await readUi();
        afterStatus = await readStatus();
        const live = await readEntities();
        const current = (Array.isArray(live?.vehicles) ? live.vehicles : [])
          .find(item => (carUid && item?.uid === carUid) || String(item?.id) === String(car.id));
        range = evaluateBoardRange(current ?? car, afterStatus?.player);
        menuGate = evaluateBoardMenu(afterUi, car.id);
        if (range.ok && menuGate.ok) break;
        // PC: `veh:<id>:trunk` 说明站在车尾区，先面向车心让产品把焦点切回车门菜单。
        // PC: a trunk menu means the camera focus is at the tail; face the car
        // centre again. The orient adapter can degrade once, so retry the
        // product-facing step for the first few polls instead of only poll 0.
        if (String(afterUi?.hudMenu?.id ?? '').endsWith(':trunk') && poll < 4)
          await faceDoor({car, entry: points.entry, target: {x: car.x, z: car.z}, retry: true}).catch(() => {});
        if (poll === o.maxPolls) break;
        await sleep(o.pollMs);
      }
      await record({stage: 'board-range-checked', uid: carUid, boardDist: range?.boardDist ?? null,
        reach: range?.reach ?? null, menuId: menuGate?.menuId ?? null, menuOk: menuGate?.ok === true});
      if (!range?.ok) throw new Error(range?.reason ?? 'data-precondition: board-out-of-reach');
      if (!menuGate?.ok) throw new Error(menuGate.reason);
      const menuId = `${DOOR_MENU_PREFIX}${car.id}:door`;
      const receipt = await overlay.act({action: 'ctl.interact',
        args: {menu: menuId, option: ENTER_OPTION_ID}});
      if (receipt?.sent !== true) throw new Error('input-invalid: board-action-not-delivered');
      enterAction = ENTER_OPTION_ID;
      steps.push({step: steps.length + 1, role: 'enter', menuId, option: ENTER_OPTION_ID});
      await record({stage: 'board-action-requested', menuId, option: ENTER_OPTION_ID});
      textInfo.push({stage: 'board-menu', menuId, option: ENTER_OPTION_ID});
      for (let poll = 0; poll <= o.maxPolls; poll++) {
        afterStatus = await readStatus();
        afterUi = await readUi();
        if (afterStatus?.player?.inVehicle === true) { terminal = 'boarded'; break; }
        if (poll === o.maxPolls) break;
        await sleep(o.pollMs);
      }
    }
    const outcome = evaluateBoardingOutcome({beforeStatus, afterStatus, afterUi, carReached, enterAction, carUid});
    await onState?.(outcome.ok ? 'boarded' : 'boarding-failed', {terminal, outcome});
    return {
      ok: outcome.ok, status: outcome.ok ? 'passed' : outcome.status,
      reason: outcome.ok ? null : outcome.reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: []},
      textInfo, evidence: outcome.evidence,
    };
  } catch (error) {
    const reason = reasonOf(error?.message);
    await record({stage: 'vehicle-boarding-error', reason, error: sanitizeError(error)});
    await onState?.('boarding-failed', {reason});
    return {ok: false, status: reason.split(': ')[0], reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: []},
      textInfo, evidence: null};
  }
}
