/**
 * Real-time resource-point query + face-TP (flows layer, injectable I/O).
 *
 * User precondition口径:
 *  - 实时查询地图资源点位置进行 TP：query `/__qa/entities` for live
 *    interactable/container/exit points, and `/__qa/stand?id=<id>` for the
 *    product's authoritative nearest interaction surface (`nearestPoint`).
 *    TP 点只从 live `target.nearestPoint` 后撤半步推导；远距 `navFallback`
 *    （上一轮残留 XYZ / pathReachableFromPlayer=false）不是站位也不是面向。
 *  - 面向 TP + 交互点后撤半步：Admin teleport only submits XYZ (product
 *    `tools.teleport` does not apply yaw). After landing the flow MUST
 *    re-query `/__qa/stand` and align toward that live nearestPoint
 *    (PC `tpToPoint` 不改朝向 → 重新正对). Then verify `canInteract` +
 *    `hudMenu.id === inter:<id>`.
 *
 * Product source facts:
 *  - `location.ts nearestInteractPoint` (shelf/vault/door/solid surface) and
 *    `faceInteractYaw` (`atan2(dx,dz)`), `interactRadiusFor` live radius.
 *  - `qaReadonlyDiag.ts queryStand` returns target.nearestPoint/radius, stand
 *    (walkStand or navFallback) with faceYaw, and tpCheck.{canInteract,
 *    blockReason,inHudMenu,hudOptions}.
 *  - `room.ts applySimPlayerCmd teleport` -> `tools.teleport` calls
 *    `loc.cancelAction(ch)` + `loc.leaveSeat(ch)` and sets exact XYZ.
 */
export const HALF_STEP_BACK_M = 0.5;
export const MIN_BACKSTEP_M = 0.15;
export const RESOURCE_RADIUS_MARGIN_M = 0.05;
export const SETTLED_SPEED_LIMIT = 0.22;
/** Minimum stand-to-surface clearance (player capsule radius is 0.4m). */
export const MIN_STAND_CLEARANCE_M = 0.45;
/** Post-landing minimum surface clearance to reject inside-container/clipping TP. */
export const MIN_LANDING_SURFACE_DIST_M = 0.35;
/** Max floor delta allowed between product stand and target (matches PC maxDy=1.6). */
export const MAX_STAND_DY_M = 1.6;
/** Player-to-surface distance that still counts as a live walk stand. */
export const LIVE_STAND_NEAR_M = 8;

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));
const round3 = v => Math.round(v * 1000) / 1000;
const finite = v => Number.isFinite(v);
const point2 = p => Boolean(p) && finite(p.x) && finite(p.z) ? {x: p.x, z: p.z} : null;

/**
 * Normalize raw `/__qa/stand?id=` into a bounded snapshot. Fails closed when
 * the payload is not ok/found; never carries raw text fields beyond a bounded
 * label.
 */
export function normalizeStandSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || raw.ok !== true) {
    return {ok: false, reason: typeof raw?.reason === 'string' ? raw.reason.slice(0, 60) : 'stand-unavailable'};
  }
  if (raw.found !== true || !raw.target || typeof raw.target !== 'object') {
    return {ok: false, reason: 'target-not-found', targetId: typeof raw.targetId === 'string' ? raw.targetId.slice(0, 80) : null};
  }
  const t = raw.target;
  if (!finite(t.x) || !finite(t.z)) return {ok: false, reason: 'target-position-unexposed'};
  const near = point2(t.nearestPoint);
  const s = raw.stand && typeof raw.stand === 'object' ? raw.stand : null;
  const stand = s && finite(s.x) && finite(s.y) && finite(s.z) ? {
    x: s.x, y: s.y, z: s.z,
    faceYaw: finite(s.faceYaw) ? s.faceYaw : null,
    source: typeof s.source === 'string' ? s.source.slice(0, 24) : null,
    pathReachableFromPlayer: s.pathReachableFromPlayer === true,
    pathLength: finite(s.pathLength) ? s.pathLength : null,
  } : null;
  const c = raw.tpCheck && typeof raw.tpCheck === 'object' ? raw.tpCheck : null;
  const tpCheck = c ? {
    playerX: finite(c.playerX) ? c.playerX : null,
    playerY: finite(c.playerY) ? c.playerY : null,
    playerZ: finite(c.playerZ) ? c.playerZ : null,
    grounded: typeof c.grounded === 'boolean' ? c.grounded : null,
    speed2d: finite(c.speed2d) ? c.speed2d : null,
    dist2d: finite(c.dist2d) ? c.dist2d : null,
    surfaceDist2d: finite(c.surfaceDist2d) ? c.surfaceDist2d : null,
    canInteract: c.canInteract === true,
    blockReason: typeof c.blockReason === 'string' && c.blockReason ? c.blockReason.slice(0, 120) : null,
    inHudMenu: c.inHudMenu === true,
  } : null;
  return {
    ok: true,
    matchedBy: typeof raw.matchedBy === 'string' ? raw.matchedBy.slice(0, 24) : null,
    target: {
      id: typeof t.id === 'string' ? t.id.slice(0, 80) : null,
      menuId: typeof t.menuId === 'string' && t.menuId ? t.menuId.slice(0, 90) : (typeof t.id === 'string' ? `inter:${t.id}` : null),
      kind: typeof t.kind === 'string' ? t.kind.slice(0, 60) : null,
      label: typeof t.label === 'string' ? t.label.slice(0, 80) : '',
      enabled: t.enabled !== false,
      hidden: t.hidden === true,
      x: t.x, y: finite(t.y) ? t.y : null, z: t.z,
      yaw: finite(t.yaw) ? t.yaw : null,
      radius: finite(t.radius) ? t.radius : null,
      zone: typeof t.zone === 'string' ? t.zone.slice(0, 80) : null,
      nearestPoint: near,
    },
    stand,
    tpCheck,
  };
}

/**
 * Validate a product-computed collision-free stand (`walkStand` or `navFallback`)
 * by its OWN geometry relative to the target — NOT by how far the player
 * currently is before TP.
 *  - Rejects far leftover coordinates (e.g. stand > radius + 2.5m from target)
 *  - Rejects stands inside/clipping the target surface (< MIN_STAND_CLEARANCE_M)
 *  - Rejects stands on another floor (|stand.y - target.y| > MAX_STAND_DY_M)
 */
export function liveWalkStand(snap, nearM = LIVE_STAND_NEAR_M) {
  if (!snap?.ok || !snap.stand || !snap.target) return null;
  const {stand, target} = snap;
  if (![stand.x, stand.y, stand.z].every(finite)) return null;
  const surface = target.nearestPoint ?? {x: target.x, z: target.z};
  const distToSurface = Math.hypot(stand.x - surface.x, stand.z - surface.z);
  const distToCenter = Math.hypot(stand.x - target.x, stand.z - target.z);
  const radius = finite(target.radius) && target.radius > 0 ? target.radius : 3.4;
  // Reject stale/leftover coordinates far outside the target's interaction zone.
  const maxAllowed = Math.max(radius + 2.5, Math.min(nearM, 6));
  if (distToSurface > maxAllowed && distToCenter > maxAllowed) return null;
  // Reject floor mismatch (matches PC stand.mjs maxDy=1.6).
  if (finite(target.y) && Math.abs(stand.y - target.y) > MAX_STAND_DY_M) return null;
  // Reject stands embedded inside the target model (player capsule radius = 0.4m).
  if (distToSurface < MIN_STAND_CLEARANCE_M && distToCenter < MIN_STAND_CLEARANCE_M) return null;
  if (stand.source === 'walkStand' || stand.source === 'navFallback') return stand;
  if (stand.pathReachableFromPlayer === true) return stand;
  return null;
}

/** Bounded evidence of a live post-landing stand query (no leftover XYZ). */
function summarizeLiveStand(snap) {
  if (!snap?.ok) return {ok: false, reason: snap?.reason ?? 'stand-unavailable'};
  return {
    ok: true,
    source: snap.stand?.source ?? null,
    dist2d: snap.tpCheck?.dist2d ?? null,
    surfaceDist2d: snap.tpCheck?.surfaceDist2d ?? null,
    canInteract: snap.tpCheck?.canInteract === true,
    blockReason: snap.tpCheck?.blockReason ?? null,
    inHudMenu: snap.tpCheck?.inHudMenu === true,
    pathReachableFromPlayer: snap.stand?.pathReachableFromPlayer === true,
    nearestPoint: snap.target?.nearestPoint ?? null,
  };
}

/**
 * Select live resource targets from a projected `/__qa/entities` snapshot
 * (containers + interactables combined, de-duplicated). Enabled, non-hidden,
 * finite coordinates only. Sorted by live dist2d then id for determinism.
 * @param {Object} entities projected qa entities (`projectQaEntities`)
 * @param {{ids?:string[]|null,kinds?:string[]|null}} [opts]
 */
export function selectResourceTargets(entities, {ids = null, kinds = null} = {}) {
  if (!entities || entities.ok !== true) return [];
  const idSet = Array.isArray(ids) && ids.length ? new Set(ids) : null;
  const kindSet = Array.isArray(kinds) && kinds.length ? new Set(kinds) : null;
  const seen = new Set();
  const out = [];
  const push = item => {
    if (!item || typeof item !== 'object') return;
    if (item.enabled === false || item.hidden === true) return;
    if (![item.x, item.y, item.z].every(finite)) return;
    if (typeof item.id !== 'string' || !item.id || seen.has(item.id)) return;
    if (idSet && !idSet.has(item.id)) return;
    if (kindSet && !kindSet.has(item.kind)) return;
    seen.add(item.id);
    out.push({
      id: item.id,
      kind: item.kind ?? null,
      label: typeof item.label === 'string' ? item.label.slice(0, 80) : '',
      x: item.x, y: item.y, z: item.z,
      yaw: finite(item.yaw) ? item.yaw : null,
      radius: finite(item.radius) ? item.radius : null,
      canInteractNow: item.canInteractNow === true,
      blockReason: typeof item.blockReason === 'string' ? item.blockReason.slice(0, 120) : null,
      emptyOrSearched: item.emptyOrSearched === true,
      locked: item.locked === true,
      dist2d: finite(item.dist2d) ? item.dist2d : null,
    });
  };
  for (const item of Array.isArray(entities.containers) ? entities.containers : []) push(item);
  for (const item of Array.isArray(entities.interactables) ? entities.interactables : []) push(item);
  out.sort((a, b) => (a.dist2d ?? 9999) - (b.dist2d ?? 9999) || String(a.id).localeCompare(String(b.id)));
  return out;
}

/**
 * Compute the TP point "交互点后撤半步" and facing yaw for one resource target.
 *  - interactionPoint = target.nearestPoint (product nearest surface) else center
 *  - outward dir = interactionPoint -> product stand (validated walkStand side),
 *    else target.yaw front, else +Z fallback
 *  - point = interactionPoint + dir * min(stepBackM, allowed by live radius)
 *  - faceYaw points back to the interaction point (matches faceInteractYaw)
 * Pure; no I/O.
 */
export function computeBackstepStand({
  target, stand = null, stepBackM = HALF_STEP_BACK_M,
  minStepM = MIN_BACKSTEP_M, radiusMarginM = RESOURCE_RADIUS_MARGIN_M,
} = {}) {
  const fail = reason => ({ok: false, reason});
  if (!target || !finite(target.x) || !finite(target.z)) return fail('target-unexposed');
  const facePoint = point2(target.nearestPoint) ?? {x: target.x, z: target.z};
  const standPos = stand && finite(stand.x) && finite(stand.y) && finite(stand.z)
    ? {x: stand.x, y: stand.y, z: stand.z} : null;
  let dir = null;
  let directionSource = null;
  if (standPos) {
    const dx = standPos.x - facePoint.x;
    const dz = standPos.z - facePoint.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.05) { dir = {x: dx / dist, z: dz / dist}; directionSource = 'product-stand'; }
  }
  if (!dir && finite(target.yaw)) {
    const len = Math.hypot(Math.sin(target.yaw), Math.cos(target.yaw)) || 1;
    dir = {x: Math.sin(target.yaw) / len, z: Math.cos(target.yaw) / len};
    directionSource = 'target-yaw';
  }
  if (!dir) { dir = {x: 0, z: 1}; directionSource = 'fallback-z'; }
  const radius = finite(target.radius) && target.radius > 0 ? target.radius : null;
  const baseDist = Math.hypot(facePoint.x - target.x, facePoint.z - target.z);
  let effectiveStep = Math.max(0, Number.isFinite(Number(stepBackM)) ? Number(stepBackM) : HALF_STEP_BACK_M);
  let clamped = false;
  if (radius !== null) {
    const maxStep = radius - radiusMarginM - baseDist;
    if (effectiveStep > maxStep) { effectiveStep = Math.max(0, maxStep); clamped = true; }
  }
  if (!(effectiveStep >= minStepM)) {
    return fail('backstep-outside-radius');
  }
  const y = standPos ? standPos.y : (finite(target.y) ? target.y : null);
  if (y === null) return fail('stand-y-unexposed');
  const point = {
    x: round3(facePoint.x + dir.x * effectiveStep),
    y: round3(y),
    z: round3(facePoint.z + dir.z * effectiveStep),
  };
  const faceYaw = Math.atan2(facePoint.x - point.x, facePoint.z - point.z);
  return {
    ok: true,
    reason: null,
    point,
    interactionPoint: {x: round3(facePoint.x), z: round3(facePoint.z)},
    facePoint: {x: round3(facePoint.x), z: round3(facePoint.z)},
    faceYaw,
    faceYawDeg: Math.round((faceYaw * 180 / Math.PI) * 100) / 100,
    stepBackM: round3(effectiveStep),
    requestedStepM: round3(Number.isFinite(Number(stepBackM)) ? Number(stepBackM) : HALF_STEP_BACK_M),
    clamped,
    directionSource,
    distanceToTarget: round3(Math.hypot(point.x - target.x, point.z - target.z)),
    radius,
    productStand: standPos ? {x: standPos.x, y: standPos.y, z: standPos.z} : null,
  };
}

/** Verify Admin TP landing from a fresh projected QA status snapshot. */
export function evaluateResourceTpLanding({
  status, point, expectedScene = 'roam', tolXZ = 0.75, tolY = 0.6,
} = {}) {
  if (!status || status.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['status-unavailable'], evidence: null};
  }
  const p = status.player ?? {};
  const reasons = [];
  if (status.scene?.locId !== expectedScene) reasons.push('scene-not-roam');
  if (p.present !== true || p.alive !== true) reasons.push('player-not-ready');
  if (![p.x, p.y, p.z].every(finite)) reasons.push('position-unexposed');
  let xzError = null, yError = null;
  if (point && [p.x, p.y, p.z].every(finite) && finite(point.x) && finite(point.z)) {
    xzError = Math.hypot(p.x - point.x, p.z - point.z);
    if (xzError > tolXZ) reasons.push('landing-xz-out-of-tolerance');
    if (finite(point.y)) {
      yError = Math.abs(p.y - point.y);
      if (yError > tolY) reasons.push('landing-y-out-of-tolerance');
    }
  }
  if (p.grounded !== true) reasons.push('landing-not-grounded');
  if (p.swimming !== false) reasons.push('landing-swimming');
  if (p.inVehicle !== false) reasons.push('landing-in-vehicle');
  if (!finite(p.speed) || p.speed >= SETTLED_SPEED_LIMIT) reasons.push('landing-not-settled');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    evidence: {
      locId: status.scene?.locId ?? null,
      identity: p.identity ?? null,
      position: [p.x, p.y, p.z].every(finite) ? {x: p.x, y: p.y, z: p.z} : null,
      xzError: xzError === null ? null : round3(xzError),
      yError: yError === null ? null : round3(yError),
      grounded: p.grounded ?? null,
      swimming: p.swimming ?? null,
      inVehicle: p.inVehicle ?? null,
      speed: finite(p.speed) ? p.speed : null,
      requested: point ? {x: point.x, y: point.y, z: point.z} : null,
    },
  };
}

/**
 * Verify the resource interaction is live after landing + facing:
 *  - `/__qa/stand?id=` tpCheck.canInteract === true, blockReason === null;
 *  - target-owned HUD menu `inter:<id>` is active with at least one option
 *    (or, when `ui` is not supplied, tpCheck.inHudMenu === true).
 */
export function evaluateResourceInteraction({stand, ui = null, targetId, menuId = null} = {}) {
  const reasons = [];
  if (!stand || stand.ok !== true) {
    return {ok: false, status: 'oracle-invalid', reasons: ['stand-snapshot-unavailable'], evidence: null};
  }
  const expectedMenuId = menuId || stand.target?.menuId || (targetId ? `inter:${targetId}` : null);
  const tc = stand.tpCheck;
  if (!tc) reasons.push('tp-check-unexposed');
  else {
    if (tc.canInteract !== true) reasons.push(`not-interactable:${tc.blockReason ?? 'unknown'}`);
    if (tc.blockReason !== null) reasons.push(`block-reason:${tc.blockReason}`);
  }
  let hudMenu = null;
  if (ui) {
    if (ui.ok !== true) reasons.push('qa-ui-unavailable');
    hudMenu = ui.hudMenu ?? null;
    if (!hudMenu) reasons.push('hud-menu-absent');
    else {
      if (hudMenu.id !== expectedMenuId) reasons.push(`hud-menu-mismatch:${hudMenu.id}`);
      if (!Array.isArray(hudMenu.options) || hudMenu.options.length === 0) reasons.push('hud-menu-no-options');
    }
  } else if (!tc?.inHudMenu) reasons.push('hud-menu-absent');
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    hudMenuId: hudMenu?.id ?? null,
    evidence: {
      targetId: stand.target?.id ?? targetId ?? null,
      kind: stand.target?.kind ?? null,
      radius: stand.target?.radius ?? null,
      nearestPoint: stand.target?.nearestPoint ?? null,
      faceYaw: stand.stand?.faceYaw ?? null,
      tpCheck: tc ? {
        canInteract: tc.canInteract, blockReason: tc.blockReason, inHudMenu: tc.inHudMenu,
        dist2d: tc.dist2d, surfaceDist2d: tc.surfaceDist2d, grounded: tc.grounded, speed2d: tc.speed2d,
      } : null,
      hudMenu: hudMenu ? {
        id: hudMenu.id, title: hudMenu.title,
        options: (hudMenu.options ?? []).map(o => ({id: o.id, blocked: o.blocked, hold: o.hold, missingTool: o.missingTool})),
      } : null,
    },
  };
}

/**
 * Full real-time resource query -> half-step-back TP -> face -> live
 * interaction verification. All I/O is injected.
 * @param {Object} args
 * @param {string} args.targetId live QA target id (interactable id)
 * @param {Function} args.readStatus returns projected QA status
 * @param {Function} args.readStand (targetId) => raw /__qa/stand payload
 * @param {Function} args.teleport ({x,y,z}) => Admin ACK {ok,status,reason}
 * @param {Function} args.alignFacing ({targetId,target,facePoint,expectedScene}) => {ok,status,reason,evidence}
 * @param {Function} [args.readUi] returns projected QA UI
 */
export async function runResourceTp({
  targetId, readStatus, readStand, teleport, alignFacing, readUi = null,
  expectedScene = 'roam', stepBackM = HALF_STEP_BACK_M,
  landTimeoutMs = 4000, interactionTimeoutMs = 2500, pollMs = 150,
  sleep = sleepDefault, record = async () => {}, onPanelOpen = null,
} = {}) {
  const evidence = {targetId, attempts: [], stepBackM};
  const fail = (status, reason) => ({ok: false, status, reason, evidence});
  if (typeof targetId !== 'string' || !targetId) return fail('env-block', 'resource-target-id-required');
  if (typeof readStatus !== 'function' || typeof readStand !== 'function' ||
      typeof teleport !== 'function' || typeof alignFacing !== 'function')
    return fail('env-block', 'resource-tp-arguments-invalid');

  let status = null;
  try { status = await readStatus(); } catch { status = null; }
  if (!status?.ok) return fail('oracle-invalid', 'status-unavailable');
  if (status.scene?.locId !== expectedScene) return fail('data-precondition', 'scene-not-roam');

  let rawStand = null;
  try { rawStand = await readStand(targetId); } catch { rawStand = null; }
  const snap = normalizeStandSnapshot(rawStand);
  evidence.target = snap.ok ? {id: snap.target.id, kind: snap.target.kind, x: snap.target.x, y: snap.target.y, z: snap.target.z,
    radius: snap.target.radius, nearestPoint: snap.target.nearestPoint, menuId: snap.target.menuId} : null;
  if (!snap.ok) {
    evidence.reason = snap.reason;
    return fail('data-precondition', `resource-target-${snap.reason}`);
  }
  const walk = liveWalkStand(snap);
  evidence.walkStand = walk ? {x: walk.x, y: walk.y, z: walk.z, source: walk.source, pathReachableFromPlayer: walk.pathReachableFromPlayer}
    : {rejected: snap.stand ? {source: snap.stand.source, x: snap.stand.x, z: snap.stand.z,
      dist2d: snap.tpCheck?.dist2d ?? null,
      pathReachableFromPlayer: snap.stand.pathReachableFromPlayer === true} : null};
  await record({event: 'resource-query', targetId, target: evidence.target, stand: walk, tpCheck: snap.tpCheck,
    rejectedStand: walk ? null : evidence.walkStand.rejected});

  const plan = computeBackstepStand({target: snap.target, stand: walk, stepBackM});
  evidence.plan = plan;
  const candidates = [];
  // Product collision-checked stand (`walkStand` / valid `navFallback` from
  // `qaReadonlyDiag.ts` nearestDiagnosticFreePoint) is ALWAYS first priority so
  // TP never clips inside a container/furniture model.
  if (walk) {
    const productPoint = {x: round3(walk.x), y: round3(walk.y), z: round3(walk.z)};
    const facePoint = snap.target.nearestPoint ?? {x: snap.target.x, z: snap.target.z};
    const faceYaw = finite(walk.faceYaw) ? walk.faceYaw
      : Math.atan2(facePoint.x - productPoint.x, facePoint.z - productPoint.z);
    candidates.push({kind: 'product-stand', point: productPoint, facePoint, faceYaw, plan: plan.ok ? plan : null});
  }
  // Unchecked geometric backstep is ONLY allowed as a secondary fallback for
  // open-area/non-solid triggers (e.g. exit zones) when product stand is absent
  // or failed, NEVER for physical containers/props that have solid colliders.
  const solidPropKind = /^(city_container|city_deposit|city_safe|city_scatter|city_heist|hide_object|city_cargo)$/.test(String(snap.target.kind ?? ''));
  if (!solidPropKind && plan.ok) {
    if (!candidates.length || Math.hypot(plan.point.x - candidates[0].point.x, plan.point.z - candidates[0].point.z) > 0.05) {
      candidates.push({kind: 'backstep', point: plan.point, facePoint: plan.facePoint, faceYaw: plan.faceYaw, plan});
    }
  }
  if (!candidates.length) {
    evidence.reason = solidPropKind ? 'collision-free-unavailable' : (plan.reason ?? 'no-stand-candidate');
    return fail('data-precondition', `resource-stand-${evidence.reason}`);
  }

  let accepted = null;
  for (const candidate of candidates) {
    const attempt = {kind: candidate.kind, point: candidate.point, tp: null, landing: null};
    await record({event: 'resource-tp-request', targetId, candidate: candidate.kind, point: candidate.point});
    let ack = null;
    try { ack = await teleport({x: candidate.point.x, y: candidate.point.y, z: candidate.point.z}); }
    catch (error) { ack = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    attempt.tp = ack ? {ok: ack.ok === true, status: ack.status ?? null, reason: ack.reason ?? null} : null;
    if (!ack?.ok) {
      evidence.attempts.push(attempt);
      continue;
    }
    let landed = null;
    const deadline = Date.now() + landTimeoutMs;
    let last = null;
    do {
      try { last = await readStatus(); } catch { last = null; }
      if (last) {
        landed = evaluateResourceTpLanding({status: last, point: candidate.point, expectedScene});
        if (landed.ok) break;
      }
      await sleep(pollMs);
    } while (Date.now() < deadline);
    attempt.landing = landed ? {ok: landed.ok, status: landed.status, reasons: landed.reasons, evidence: landed.evidence} : null;
    evidence.attempts.push(attempt);
    if (landed?.ok) { accepted = {candidate, landing: landed, status: last}; break; }
  }
  if (!accepted) {
    evidence.reason = evidence.attempts.at(-1)?.landing?.reasons?.[0] ?? 'tp-unverified';
    return fail('data-precondition', 'resource-tp-landing-unverified');
  }
  evidence.landing = accepted.landing.evidence;

  // Gate: 落地后必须再查 live stand。远距 TP 前那次 queryStand 不能当面向/交互。
  // 同时做防穿模终检（对齐 PC validateInteract）：若落地嵌进容器表面（surfaceDist2d
  // < MIN_LANDING_SURFACE_DIST_M）或仍被阻挡且流式加载后出现新的 walkStand，做一次校正；
  // 仍穿模则直接 fail-closed，禁止在容器内部交互。
  let liveRaw = null;
  try { liveRaw = await readStand(targetId); } catch { liveRaw = null; }
  let liveSnap = normalizeStandSnapshot(liveRaw);
  const isClipping = s => Boolean(solidPropKind && s?.ok && finite(s.tpCheck?.surfaceDist2d)
    && s.tpCheck.surfaceDist2d < MIN_LANDING_SURFACE_DIST_M);
  if (liveSnap.ok && (isClipping(liveSnap) || liveSnap.tpCheck?.canInteract !== true)) {
    const refined = liveWalkStand(liveSnap);
    if (refined && Math.hypot(refined.x - accepted.candidate.point.x, refined.z - accepted.candidate.point.z) > 0.15) {
      const refinePoint = {x: round3(refined.x), y: round3(refined.y), z: round3(refined.z)};
      await record({event: 'resource-tp-refine', targetId, source: refined.source, point: refinePoint,
        prevSurfaceDist2d: liveSnap.tpCheck?.surfaceDist2d ?? null, prevBlockReason: liveSnap.tpCheck?.blockReason ?? null});
      const rAck = await teleport(refinePoint).catch(() => null);
      if (rAck?.ok) {
        await sleep(Math.max(pollMs, 200));
        try { liveRaw = await readStand(targetId); } catch { liveRaw = null; }
        liveSnap = normalizeStandSnapshot(liveRaw);
      }
    }
  }
  evidence.liveStand = summarizeLiveStand(liveSnap);
  await record({event: 'resource-stand-live', targetId, ...evidence.liveStand});
  if (isClipping(liveSnap)) {
    evidence.reason = 'inside-target-collision';
    return fail('data-precondition', 'resource-tp-inside-target-collision');
  }

  const liveWalk = liveSnap.ok ? liveWalkStand(liveSnap) : null;
  const livePlan = liveSnap.ok
    ? computeBackstepStand({target: liveSnap.target, stand: liveWalk, stepBackM})
    : null;
  const facePoint = livePlan?.ok
    ? livePlan.facePoint
    : (liveSnap.ok && liveSnap.target?.nearestPoint)
      ? liveSnap.target.nearestPoint
      : accepted.candidate.facePoint;
  const faceYaw = livePlan?.ok ? livePlan.faceYaw : null;

  let face = null;
  try {
    face = await alignFacing({
      targetId, expectedScene,
      target: {id: targetId, x: facePoint.x, z: facePoint.z},
      facePoint,
      faceYaw,
    });
  } catch (error) {
    face = {ok: false, status: 'env-block', reason: String(error?.message ?? error).slice(0, 120)};
  }
  evidence.face = face ? {ok: face.ok === true, status: face.status ?? null, reason: face.reason ?? null,
    evidence: face.evidence ?? null} : null;
  await record({event: 'resource-face', targetId, ok: face?.ok === true, status: face?.status ?? null,
    liveStand: evidence.liveStand});
  if (!face?.ok) {
    return fail(face?.status === 'oracle-invalid' ? 'oracle-invalid' : 'data-precondition',
      `resource-face-${face?.reason ?? 'unverified'}`);
  }

  let interaction = null;
  const deadline = Date.now() + interactionTimeoutMs;
  let lastSnap = null;
  let lastUi = null;
  do {
    try { lastSnap = normalizeStandSnapshot(await readStand(targetId)); } catch { lastSnap = null; }
    if (typeof readUi === 'function') {
      try { lastUi = await readUi(); } catch { lastUi = null; }
      if (lastUi?.ok && lastUi.panelsOpen === true && typeof onPanelOpen === 'function') {
        try { await onPanelOpen(); } catch { /* best-effort unblock */ }
        try { lastUi = await readUi(); } catch { lastUi = null; }
      }
    }
    interaction = evaluateResourceInteraction({stand: lastSnap, ui: readUi ? lastUi : null, targetId, menuId: snap.target.menuId});
    if (interaction.ok) break;
    await sleep(pollMs);
  } while (Date.now() < deadline);
  evidence.interaction = interaction;
  await record({event: 'resource-interaction', targetId, ok: interaction?.ok === true, reasons: interaction?.reasons ?? []});
  if (!interaction?.ok) {
    return fail('data-precondition', `resource-interact-${interaction?.reasons?.[0] ?? 'unverified'}`);
  }
  return {
    ok: true, status: 'verified', reason: null, targetId,
    target: snap.target, targetSnapshot: snap, plan,
    landing: accepted.landing, face, interaction, evidence,
  };
}
