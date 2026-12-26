/**
 * Bind an Android resource interaction to live QA entities, a product-validated
 * stand point, the current Unity connection, and its actual HUD menu. The flow
 * is read-only except for the injected Admin teleport used for setup; callers
 * still perform every business action through real Android touch.
 */

const finite = value => Number.isFinite(value);
const pointClose = (a, b, tolerance) => Boolean(a && b)
  && [a.x, a.y, a.z, b.x, b.y, b.z].every(finite)
  && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= tolerance;

/**
 * Select bounded, live, visible interactables from a projected QA entity
 * snapshot. Blocked entities remain eligible because missing-tool tests must
 * inspect their real menu rather than filtering blocked rows away.
 * @param {object} entities projected `/__qa/entities` result
 * @param {{kinds?:string[],max?:number,predicate?:(item:object)=>boolean}} [options]
 * @returns {object[]} de-duplicated candidates ordered by live player distance
 */
export function selectLiveInteractables(entities, {kinds = null, max = 8, predicate = null} = {}) {
  if (entities?.ok !== true) return [];
  const kindSet = Array.isArray(kinds) && kinds.length ? new Set(kinds) : null;
  const limit = Number.isSafeInteger(max) ? Math.max(1, Math.min(32, max)) : 8;
  const seen = new Set();
  const candidates = [];
  for (const item of [...(entities.interactables ?? []), ...(entities.containers ?? [])]) {
    if (!item || item.enabled !== true || item.hidden === true) continue;
    if (typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue;
    if (kindSet && !kindSet.has(item.kind)) continue;
    if (![item.x, item.y, item.z].every(finite)) continue;
    if (typeof predicate === 'function' && !predicate(item)) continue;
    seen.add(item.id);
    candidates.push({
      id: item.id, kind: item.kind ?? null, label: item.label ?? '',
      x: item.x, y: item.y, z: item.z, yaw: item.yaw ?? null,
      radius: item.radius ?? null, locked: item.locked === true,
      canInteractNow: item.canInteractNow === true,
      blockReason: item.blockReason ?? null,
      dist2d: item.dist2d ?? null,
    });
  }
  candidates.sort((a, b) => (a.dist2d ?? Number.MAX_SAFE_INTEGER) - (b.dist2d ?? Number.MAX_SAFE_INTEGER)
    || a.id.localeCompare(b.id));
  return candidates.slice(0, limit);
}

/**
 * Prepare one real QA target at the product's stand point and wait for its
 * target-bound menu. A blocked menu is valid evidence; `tpCheck.canInteract`
 * may be false specifically because the test is probing a missing tool.
 * @param {object} args runtime IO, live target and bounded wait policy
 * @returns {Promise<object>} JSON-serializable setup result and evidence
 */
export async function prepareLiveInteractTarget({
  target, io, expectedScene = 'roam', timeoutMs = 6000, pollMs = 150,
  settledToleranceM = 0.7, speedLimit = 0.22, menuPredicate = null,
} = {}) {
  const evidence = {targetId: target?.id ?? null, expectedScene, stand: null, teleport: null,
    landing: null, facing: null, menu: null, connection: null, polls: 0};
  const fail = (status, reason) => ({ok: false, status, reason, evidence});
  if (!target || typeof target.id !== 'string' || !target.id || !io
      || ['readStatus', 'readStand', 'teleport', 'alignFacing', 'readUi'].some(key => typeof io[key] !== 'function')) {
    return fail('env-block', 'live-interact-arguments-invalid');
  }

  let before;
  try { before = await io.readStatus(); } catch { before = null; }
  if (before?.ok !== true || before.scene?.locId !== expectedScene) return fail('oracle-invalid', 'scene-status-unavailable');
  const startConnection = connectionToken(before);
  evidence.connection = startConnection;

  let rawStand;
  try { rawStand = await io.readStand(target.id); } catch { rawStand = null; }
  const normalized = normalizeStand(rawStand, target.id);
  if (!normalized.ok) return fail('oracle-invalid', normalized.reason);
  evidence.stand = normalized.evidence;

  let tp;
  try { tp = await io.teleport(normalized.point); }
  catch (error) { tp = {ok: false, reason: String(error?.message ?? error).slice(0, 100)}; }
  evidence.teleport = {ok: tp?.ok === true, status: tp?.status ?? null, reason: tp?.reason ?? null};
  if (tp?.ok !== true) return fail('data-precondition', 'stand-teleport-not-acknowledged');

  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  let landed = null;
  do {
    evidence.polls += 1;
    try { landed = await io.readStatus(); } catch { landed = null; }
    if (landed?.ok === true) {
      if (!sameConnection(startConnection, connectionToken(landed))) return fail('oracle-invalid', 'unity-connection-changed');
      const p = landed.player;
      const point = {x: p?.x, y: p?.y, z: p?.z};
      if (landed.scene?.locId === expectedScene && p?.grounded === true
          && p?.swimming === false && p?.inVehicle === false
          && finite(p?.speed) && p.speed <= speedLimit
          && pointClose(point, normalized.point, settledToleranceM)) break;
    }
    if (Date.now() >= deadline) break;
    await sleep(pollMs);
  } while (true);
  if (!(landed?.ok === true && landed.scene?.locId === expectedScene
      && landed.player?.grounded === true && landed.player?.swimming === false
      && landed.player?.inVehicle === false && finite(landed.player?.speed)
      && landed.player.speed <= speedLimit
      && pointClose({x: landed.player.x, y: landed.player.y, z: landed.player.z}, normalized.point, settledToleranceM))) {
    return fail('data-precondition', 'stand-landing-unverified');
  }
  evidence.landing = {scene: landed.scene.locId, x: landed.player.x, y: landed.player.y, z: landed.player.z,
    grounded: landed.player.grounded, swimming: landed.player.swimming, inVehicle: landed.player.inVehicle,
    speed: landed.player.speed};

  let facing;
  try {
    facing = await io.alignFacing({targetId: target.id,
      target: {id: target.id, x: normalized.facePoint.x, z: normalized.facePoint.z},
      facePoint: normalized.facePoint, expectedScene});
  } catch (error) { facing = {ok: false, reason: String(error?.message ?? error).slice(0, 100)}; }
  evidence.facing = {ok: facing?.ok === true, status: facing?.status ?? null, reason: facing?.reason ?? null};
  // Facing alignment is a setup aid, not the business oracle: the
  // target-bound HUD menu below is authoritative. A failed drag alignment
  // (RN-038 policedesk: landed exactly on stand with duty menu live, yet
  // face drag unverified) must not short-circuit the menu wait. The facing
  // verdict is preserved in evidence and only surfaces as the failure
  // reason when the menu also never arrives.

  let ui = null;
  const menuDeadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  do {
    try { ui = await io.readUi(); } catch { ui = null; }
    if (ui?.ok === true && ui.hudMenu?.id === `inter:${target.id}`) break;
    if (Date.now() >= menuDeadline) break;
    await sleep(pollMs);
  } while (true);
  if (ui?.ok !== true) return fail('oracle-invalid', 'qa-ui-unavailable');
  const menu = ui.hudMenu;
  if (!menu || menu.id !== `inter:${target.id}` || !Array.isArray(menu.options) || !menu.options.length) {
    if (facing?.ok !== true)
      return fail(facing?.status === 'oracle-invalid' ? 'oracle-invalid' : 'data-precondition', 'target-facing-unverified');
    return fail('oracle-invalid', 'target-bound-menu-unavailable');
  }
  if (typeof menuPredicate === 'function' && menuPredicate(menu) !== true) {
    evidence.menu = summarizeMenu(menu);
    return fail('data-precondition', 'target-menu-does-not-match-case');
  }
  evidence.menu = summarizeMenu(menu);
  return {ok: true, status: 'verified', reason: null, target, stand: normalized.evidence,
    statusSnapshot: landed, ui, facing, evidence};
}

/**
 * Normalize only target identity and finite stand/facing coordinates from the
 * QA provider; no menu text is promoted to business truth.
 * @param {object} raw `/__qa/stand` response
 * @param {string} targetId expected live target
 * @returns {object} normalized stand result
 */
function normalizeStand(raw, targetId) {
  if (raw?.ok !== true || raw.found !== true || raw.target?.id !== targetId) return {ok: false, reason: 'stand-target-not-found'};
  const stand = raw.stand;
  if (![stand?.x, stand?.y, stand?.z].every(finite)) return {ok: false, reason: 'stand-point-unexposed'};
  const near = raw.target.nearestPoint;
  const facePoint = near && finite(near.x) && finite(near.z) ? {x: near.x, z: near.z} : {x: raw.target.x, z: raw.target.z};
  if (![facePoint.x, facePoint.z].every(finite)) return {ok: false, reason: 'target-face-point-unexposed'};
  return {ok: true, point: {x: stand.x, y: stand.y, z: stand.z}, facePoint,
    evidence: {targetId, point: {x: stand.x, y: stand.y, z: stand.z}, source: stand.source ?? null,
      pathReachableFromPlayer: stand.pathReachableFromPlayer === true, facePoint}};
}

/** Reduce connection identity to fields that can be checked across QA reads. */
function connectionToken(status) {
  const c = status?.connection ?? {};
  return {realmId: c.realmId ?? null, realmEpoch: c.realmEpoch ?? null,
    wireEpoch: c.wireEpoch ?? null, initLoadGen: c.initLoadGen ?? null, locSeq: c.locSeq ?? null};
}

/** Reject identity changes when both sides expose a comparable generation. */
function sameConnection(before, after) {
  return Object.entries(before ?? {}).every(([key, value]) => value === null || after?.[key] === value);
}

/** Keep only the target-bound option semantics needed for diagnostics. */
function summarizeMenu(menu) {
  return {id: menu.id, optionCount: menu.options.length,
    options: menu.options.slice(0, 16).map(option => ({id: option?.id ?? null,
      blocked: typeof option?.blocked === 'string' ? option.blocked.slice(0, 120) : null,
      missingTool: option?.missingTool === true, hold: option?.hold === true,
      seconds: finite(option?.seconds) ? option.seconds : null}))};
}

/** Wait between bounded device QA samples. */
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, Math.max(0, ms))); }
