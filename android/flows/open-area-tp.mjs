/**
 * Open-area TP normalization for Android city cases (flows layer).
 *
 * PC `prepareOpenSpot` scans `window.__game.loc.grid`, which is stripped on the
 * Android QA package. This flow uses only live read-only QA data: `/__qa/entities`
 * (interactables/vehicles positions) + `/__qa/status` (player state), picks
 * candidate points away from every live resource/vehicle. Live S1 (no `origin`)
 * skips the spawn cell and uses 16/24/32m rings so screenshots are not a brick
 * wall; explicit `origin` still prefers that dry home. Then issues one Admin
 * `SIM_COMMAND_KIND_TELEPORT` per candidate WITHOUT `y` so the product
 * `tools.teleport` runs `nav.nearestFree(x,z,12)` + `groundAt` and calls
 * `loc.leaveSeat(ch)` (dismounts a direct-entry vehicle). Landing is verified
 * from fresh QA status (`inVehicle=false`, `swimming=false`, `grounded=true`,
 * settled speed) plus `/__qa/ui.hudMenu === null` (no interaction menu stealing
 * touch input). `requireHud` polls the same landing until `hudTimeoutMs`
 * (PC `waitSceneReady` settle, not a new TP) so post-hop HUD lag is not
 * mistaken for a bad point. Failed candidates are excluded and retried (bounded).
 *
 * All I/O is injected; no device/ADB/network access happens in this module.
 */
import {evaluateCityOnFoot} from './city-start.mjs';

export const OPEN_AREA_DEFAULTS = Object.freeze({
  rings: Object.freeze([10, 16, 24, 32, 44]),
  directions: 12,
  maxCandidates: 12,
  maxAttempts: 5,
  hudTimeoutMs: 2500,
  interactClearanceM: 0.8,
  vehicleClearanceM: 3.0,
  maxSnapDistanceM: 13.5,
});

const sleepDefault = ms => new Promise(resolve => setTimeout(resolve, ms));
const round2 = v => Math.round(v * 100) / 100;

/**
 * Pick candidate open points around the current player position from live QA
 * entities. Score = minimum clearance margin after subtracting each obstacle's
 * footprint (interactable radius + margin, vehicle radius) from its distance.
 * @returns {Array<{x:number,z:number,ring:number,margin:number}>}
 */
export function pickOpenAreaPoints({
  status, entities, origin = null, rings = OPEN_AREA_DEFAULTS.rings, directions = OPEN_AREA_DEFAULTS.directions,
  maxCandidates = OPEN_AREA_DEFAULTS.maxCandidates,
  interactClearanceM = OPEN_AREA_DEFAULTS.interactClearanceM,
  vehicleClearanceM = OPEN_AREA_DEFAULTS.vehicleClearanceM,
} = {}) {
  const p = origin && [origin.x, origin.z].every(Number.isFinite) ? origin : status?.player;
  if (!status?.ok || !p || ![p.x, p.z].every(Number.isFinite)) return [];
  if (!entities || entities.ok !== true) return [];
  const obstacles = [];
  const seen = new Set();
  const pushInter = it => {
    if (!it || it.enabled === false || it.hidden === true) return;
    if (![it.x, it.z].every(Number.isFinite)) return;
    const key = `i:${it.id ?? `${it.x},${it.z}`}`;
    if (seen.has(key)) return;
    seen.add(key);
    const radius = Number.isFinite(it.radius) && it.radius > 0 ? it.radius : 2.5;
    obstacles.push({x: it.x, z: it.z, clearance: radius + interactClearanceM, kind: 'interactable'});
  };
  for (const it of Array.isArray(entities.interactables) ? entities.interactables : []) pushInter(it);
  for (const it of Array.isArray(entities.containers) ? entities.containers : []) pushInter(it);
  for (const v of Array.isArray(entities.vehicles) ? entities.vehicles : []) {
    if (!v || v.destroyed === true) continue;
    if (![v.x, v.z].every(Number.isFinite)) continue;
    const key = `v:${v.id ?? `${v.x},${v.z}`}`;
    if (seen.has(key)) continue;
    seen.add(key);
    obstacles.push({x: v.x, z: v.z, clearance: vehicleClearanceM, kind: 'vehicle'});
  }
  const marginAt = (x, z) => {
    let min = 999;
    for (const o of obstacles) {
      const m = Math.hypot(x - o.x, z - o.z) - o.clearance;
      if (m < min) min = m;
    }
    return min;
  };
  const out = [];
  const dedupe = new Set();
  const homeWithY = origin && [origin.x, origin.z].every(Number.isFinite) && Number.isFinite(origin.y)
    ? {x: round2(origin.x), y: round2(origin.y), z: round2(origin.z), ring: 0, margin: round2(marginAt(origin.x, origin.z))}
    : null;
  if (homeWithY) dedupe.add(`${Math.round(homeWithY.x * 2)}:${Math.round(homeWithY.z * 2)}`);
  const dirs = Math.max(4, Math.min(24, Math.trunc(directions) || 12));
  for (let ri = 0; ri < rings.length; ri += 1) {
    const ring = rings[ri];
    if (!Number.isFinite(ring) || ring <= 0) continue;
    for (let di = 0; di < dirs; di += 1) {
      const angle = (di / dirs) * Math.PI * 2;
      const x = round2(p.x + Math.sin(angle) * ring);
      const z = round2(p.z + Math.cos(angle) * ring);
      const key = `${Math.round(x * 2)}:${Math.round(z * 2)}`;
      if (dedupe.has(key)) continue;
      dedupe.add(key);
      const margin = marginAt(x, z);
      out.push({x, z, ring, margin: round2(margin)});
    }
  }
  out.sort((a, b) => (b.margin - a.margin) || (a.ring - b.ring));
  if (homeWithY) out.unshift(homeWithY);
  return out.slice(0, Math.max(1, Math.trunc(maxCandidates) || 12));
}

/**
 * When the live player is in water, rings around them are still water.
 * Prefer a nearby interactable/container (y>=0) and step 2m further inland
 * (away from the swimmer) so xz-only nearestFree does not snap back into the sea.
 */
export function pickInlandAnchorFromEntities({status, entities} = {}) {
  const p = status?.player;
  const items = [];
  const push = it => {
    if (!it || it.enabled === false || it.hidden === true) return;
    if (![it.x, it.z].every(Number.isFinite)) return;
    if (Number.isFinite(it.y) && it.y < 0) return;
    const dist = p && [p.x, p.z].every(Number.isFinite) ? Math.hypot(it.x - p.x, it.z - p.z) : 0;
    items.push({x: it.x, z: it.z, y: Number.isFinite(it.y) ? it.y : null, dist,
      id: it.id ?? null, kind: it.kind ?? null});
  };
  for (const it of Array.isArray(entities?.interactables) ? entities.interactables : []) push(it);
  for (const it of Array.isArray(entities?.containers) ? entities.containers : []) push(it);
  if (!items.length) return null;
  items.sort((a, b) => a.dist - b.dist);
  const hit = items.find(it => it.dist >= 6 && it.dist <= 120) ?? items.find(it => it.dist >= 3) ?? items[0];
  let x = round2(hit.x), z = round2(hit.z);
  if (p && [p.x, p.z].every(Number.isFinite)) {
    const dx = hit.x - p.x, dz = hit.z - p.z;
    const len = Math.hypot(dx, dz) || 1;
    x = round2(hit.x + (dx / len) * 2);
    z = round2(hit.z + (dz / len) * 2);
  }
  const y = Number.isFinite(hit.y) ? round2(Math.max(hit.y, 0.15)) : 0.35;
  return {x, z, y, from: hit.id ?? hit.kind, dist: round2(hit.dist)};
}

/**
 * Pick dry-land candidates around a previously verified dry anchor.
 *
 * `pickOpenAreaPoints` sorts by "farthest from every obstacle", which is wrong
 * when leaving water: an open water surface has no interactables/vehicles and
 * therefore wins the margin score, so the loop keeps teleporting into water.
 * Exiting water must prefer the known dry anchor itself, then small rings near
 * it; obstacle clearance only breaks ties inside the same ring.
 * @returns {Array<{x:number,z:number,ring:number,margin:number}>}
 */
export function pickDryLandPoints({
  status, entities, origin = null,
  rings = [0, 4, 8, 12], directions = 8,
  interactClearanceM = OPEN_AREA_DEFAULTS.interactClearanceM,
  vehicleClearanceM = OPEN_AREA_DEFAULTS.vehicleClearanceM,
} = {}) {
  const p = origin && [origin.x, origin.z].every(Number.isFinite) ? origin : status?.player;
  if (!status?.ok || !p || ![p.x, p.z].every(Number.isFinite)) return [];
  if (!entities || entities.ok !== true) return [];
  const obstacles = [];
  const push = (it, clearance) => {
    if (!it || it.enabled === false || it.hidden === true) return;
    if (![it.x, it.z].every(Number.isFinite)) return;
    obstacles.push({x: it.x, z: it.z, clearance});
  };
  for (const it of Array.isArray(entities.interactables) ? entities.interactables : [])
    push(it, (Number.isFinite(it.radius) && it.radius > 0 ? it.radius : 2.5) + interactClearanceM);
  for (const it of Array.isArray(entities.containers) ? entities.containers : [])
    push(it, (Number.isFinite(it.radius) && it.radius > 0 ? it.radius : 2.5) + interactClearanceM);
  for (const v of Array.isArray(entities.vehicles) ? entities.vehicles : [])
    push(v, vehicleClearanceM);
  const marginAt = (x, z) => {
    let min = 999;
    for (const o of obstacles) min = Math.min(min, Math.hypot(x - o.x, z - o.z) - o.clearance);
    return min;
  };
  const out = [];
  const dirs = Math.max(4, Math.min(24, Math.trunc(directions) || 8));
  for (const ring of rings) {
    if (!Number.isFinite(ring) || ring < 0) continue;
    if (ring === 0) {
      const anchor = {x: round2(p.x), z: round2(p.z), ring: 0, margin: round2(marginAt(p.x, p.z))};
      // A known dry height must be sent with the TP: xz-only makes the product
      // nearestFree snap, which can land back in the water near the shore.
      if (Number.isFinite(p.y)) anchor.y = round2(p.y);
      out.push(anchor);
      continue;
    }
    for (let di = 0; di < dirs; di += 1) {
      const angle = (di / dirs) * Math.PI * 2;
      const x = round2(p.x + Math.sin(angle) * ring);
      const z = round2(p.z + Math.cos(angle) * ring);
      const cand = {x, z, ring, margin: round2(marginAt(x, z))};
      // Keep the known dry height on every ring: xz-only nearestFree at the
      // coast snaps back into the sea and then later TPs map to 20011.
      if (Number.isFinite(p.y)) cand.y = round2(p.y);
      out.push(cand);
    }
  }
  // Anchor first, then nearest rings; within one ring prefer the clearest point.
  return out.sort((a, b) => (a.ring - b.ring) || (b.margin - a.margin));
}

/** Evaluate a projected QA status after Admin TP (no y -> nearestFree snap). */
export function evaluateOpenAreaLanding({
  status, point = null, expectedScene = 'roam',
  maxSnapDistanceM = OPEN_AREA_DEFAULTS.maxSnapDistanceM,
} = {}) {
  const base = evaluateCityOnFoot(status, {expectedScene});
  if (!base.ok) return {...base, evidence: {...base.evidence, requested: point, snapped: false}};
  const pos = base.evidence.position;
  let distanceToRequested = null;
  const reasons = [];
  if (point && [point.x, point.z].every(Number.isFinite)) {
    distanceToRequested = Math.hypot(pos.x - point.x, pos.z - point.z);
    if (distanceToRequested > maxSnapDistanceM) reasons.push('landing-far-from-requested-area');
  }
  return {
    ok: reasons.length === 0,
    status: reasons.length ? 'data-precondition' : 'verified',
    reasons,
    evidence: {
      ...base.evidence,
      requested: point && [point.x, point.z].every(Number.isFinite) ? {x: point.x, z: point.z} : null,
      distanceToRequested: distanceToRequested === null ? null : round2(distanceToRequested),
      snapped: distanceToRequested !== null && distanceToRequested > 0.6,
    },
  };
}

/**
 * Run the open-area TP loop. `teleport` must take `{x,z}` (no y) and return
 * `{ok,status,reason}`; `readStatus` returns a projected QA status; `readUi`
 * returns projected QA UI; optional `requireHud(dom, status)` lets the caller
 * require extra HUD semantics (e.g. civilian mask-mode fire control outside a
 * safe zone) before accepting a candidate.
 */
export async function runOpenAreaTp({
  readStatus, readEntities, teleport, readUi = null, readDom = null, requireHud = null,
  expectedScene = 'roam', maxAttempts = OPEN_AREA_DEFAULTS.maxAttempts,
  landTimeoutMs = 3500, hudTimeoutMs = OPEN_AREA_DEFAULTS.hudTimeoutMs,
  pollMs = 150, sleep = sleepDefault, record = async () => {},
  onPanelOpen = null, origin = null,
  rings = OPEN_AREA_DEFAULTS.rings, directions = OPEN_AREA_DEFAULTS.directions,
  candidatePicker = pickOpenAreaPoints, waterRetry = false,
} = {}) {
  const evidence = {attempts: [], rejected: [], expectedScene};
  const fail = (status, reason) => ({ok: false, status, reason, evidence});
  if (typeof readStatus !== 'function' || typeof readEntities !== 'function' || typeof teleport !== 'function')
    return fail('env-block', 'open-area-tp-arguments-invalid');
  let status = null;
  try { status = await readStatus(); } catch { status = null; }
  if (!status?.ok) return fail('oracle-invalid', 'status-unavailable');
  if (status.scene?.locId !== expectedScene) return fail('data-precondition', 'scene-not-roam');
  let entities = null;
  try { entities = await readEntities(); } catch { entities = null; }
  if (!entities?.ok) return fail('oracle-invalid', 'qa-entities-unexposed');
  // PC `findOpenSpot` prefers loc.def.spawns + 6m clearance; player-pos is not
  // first. Android QA strips `window.__game`, so live S1 must not unshift the
  // current spawn cell (often a brick wall) as ring=0. Street rings start at
  // 16m so screenshots leave the birth wall; 24/32m are fallbacks and are NOT
  // inside nav.nearestFree(12) of spawn (a 32m water cell can reject TP).
  // Explicit `origin` (dry-land return) still prefers that home cell + caller rings.
  const callerOrigin = origin && [origin.x, origin.z].every(Number.isFinite) ? origin : null;
  const p0 = status?.player ?? {};
  const liveAnchor = [p0.x, p0.z].every(Number.isFinite)
    ? {x: p0.x, z: p0.z, ...(Number.isFinite(p0.y) ? {y: p0.y} : {})} : null;
  const anchor = callerOrigin ?? liveAnchor;
  const skipHome = !callerOrigin;
  const effectiveRings = skipHome ? [16, 24, 32] : rings;
  const picker = typeof candidatePicker === 'function' ? candidatePicker : pickOpenAreaPoints;
  const pickerOrigin = skipHome && anchor ? {x: anchor.x, z: anchor.z} : anchor;
  let points = picker({status, entities, origin: pickerOrigin, rings: effectiveRings, directions});
  if (skipHome) {
    points = points.filter(point => (point.ring ?? 0) > 0);
    // Live S1: nearer street rings first. Farthest-from-obstacle scoring prefers
    // open water (no interactables). tools.teleport then nearestFree(12) around
    // that water cell and returns 「那里附近没有能站人的地方」; Admin maps every
    // Node action_rejected to 20011 (admin.go:606-615), which is not an economy lock.
    points.sort((a, b) => ((a.ring ?? 0) - (b.ring ?? 0)) || ((b.margin ?? 0) - (a.margin ?? 0)));
  }
  evidence.candidateCount = points.length;
  if (!points.length) return fail('data-precondition', 'open-area-no-candidate');
  const budget = Math.max(1, Math.min(points.length, Math.trunc(maxAttempts) || OPEN_AREA_DEFAULTS.maxAttempts));
  let lastReason = 'open-area-tp-unverified';
  for (const point of points.slice(0, budget)) {
    const attempt = {point, tp: null, landing: null, hudMenu: null, hud: null};
    await record({event: 'open-area-tp-request', point});
    let ack = null;
    try {
      ack = await teleport(Number.isFinite(point.y) ? {x: point.x, y: point.y, z: point.z} : {x: point.x, z: point.z});
    }
    catch (error) { ack = {ok: false, reason: String(error?.message ?? error).slice(0, 80)}; }
    attempt.tp = ack ? {ok: ack.ok === true, status: ack.status ?? null, reason: ack.reason ?? null,
      message: typeof ack.message === 'string' ? ack.message.slice(0, 80) : null} : null;
    if (!ack?.ok) {
      const why = String(ack?.reason ?? '');
      const msg = String(ack?.message ?? '');
      lastReason = /detention-unreleased|detention-unobserved|detention-tick-stalled/i.test(why)
        ? why
        : 'open-area-tp-rejected';
      evidence.attempts.push(attempt);
      // Seat-wide detention: stop. 20011 / wallet.action_rejected is overloaded
      // (unwalkable TP, economy lock, and other Node action_rejected share one
      // HTTP code); try the next candidate. A true lock fails every point.
      if (/detention-/.test(lastReason))
        return fail('data-precondition', lastReason);
      await record({event: 'open-area-tp-candidate-rejected', point, reason: why.slice(0, 80),
        message: msg.slice(0, 80)});
      continue;
    }
    let landed = null;
    const deadline = Date.now() + landTimeoutMs;
    let last = null;
    do {
      try { last = await readStatus(); } catch { last = null; }
      if (last) {
        landed = evaluateOpenAreaLanding({status: last, point, expectedScene});
        if (landed.ok) break;
      }
      await sleep(pollMs);
    } while (Date.now() < deadline);
    attempt.landing = landed ? {ok: landed.ok, status: landed.status, reasons: landed.reasons, evidence: landed.evidence} : null;
    if (!landed?.ok) {
      lastReason = `open-area-landing:${landed?.reasons?.[0] ?? 'unknown'}`;
      evidence.attempts.push(attempt);
      // Further xz-only rings around a swimmer stay in water; extra TPs then
      // map to 20011. Leave the ring budget and retry once from an inland y-anchor.
      if (!waterRetry && !callerOrigin && (landed?.reasons ?? []).includes('player-swimming'))
        break;
      continue;
    }
    if (typeof readUi === 'function') {
      let ui = null;
      try { ui = await readUi(); } catch { ui = null; }
      if (ui?.ok && ui.panelsOpen === true && typeof onPanelOpen === 'function') {
        try { await onPanelOpen(); } catch { /* best-effort unblock */ }
        try { ui = await readUi(); } catch { ui = null; }
      }
      attempt.hudMenu = ui?.ok ? (ui.hudMenu?.id ?? null) : 'ui-unavailable';
      if (!ui?.ok) {
        lastReason = 'open-area-ui-unavailable';
        evidence.attempts.push(attempt);
        continue;
      }
      if (ui.hudMenu) {
        lastReason = 'open-area-near-interactable';
        evidence.attempts.push(attempt);
        continue;
      }
      if (ui.panelsOpen === true) {
        lastReason = 'open-area-panel-open';
        evidence.attempts.push(attempt);
        continue;
      }
    }
    if (typeof requireHud === 'function') {
      // Identity QA can be civilian while HUD still rebuilds after a scene hop.
      // Poll the landed candidate (PC waitSceneReady settle) instead of burning
      // the next ring on a one-shot ambiguous snapshot.
      const hudWait = Math.max(0, Math.trunc(Number(hudTimeoutMs)) || 0);
      const hudDeadline = Date.now() + hudWait;
      let verdict = null;
      do {
        let dom = null;
        try { dom = typeof readDom === 'function' ? await readDom() : null; } catch { dom = null; }
        try { verdict = requireHud(dom, last); } catch { verdict = {ok: false, reason: 'hud-check-error'}; }
        if (verdict?.ok === true) break;
        if (Date.now() >= hudDeadline) break;
        await sleep(pollMs);
      } while (Date.now() < hudDeadline);
      attempt.hud = verdict ? {ok: verdict.ok === true, reason: verdict.reason ?? null} : null;
      if (!verdict?.ok) {
        lastReason = `open-area-hud:${verdict?.reason ?? 'unverified'}`;
        evidence.attempts.push(attempt);
        continue;
      }
    }
    evidence.attempts.push(attempt);
    evidence.accepted = {point, landed: landed.evidence, hudMenu: attempt.hudMenu, hud: attempt.hud};
    return {ok: true, status: 'verified', reason: null, candidate: point, landing: landed, evidence};
  }
  evidence.lastReason = lastReason;
  const failed = fail('data-precondition', lastReason);
  const startWet = p0.swimming === true || (Number.isFinite(p0.y) && p0.y < 0);
  const landedWet = evidence.attempts.some(item => (item.landing?.reasons ?? []).includes('player-swimming'));
  if (!failed.ok && !waterRetry && !callerOrigin && (startWet || landedWet)) {
    let freshStatus = status, freshEntities = entities;
    try { freshStatus = await readStatus(); } catch { /* keep */ }
    try { freshEntities = await readEntities(); } catch { /* keep */ }
    const spawnDry = !p0.swimming && Number.isFinite(p0.y) && p0.y >= 0
      && [p0.x, p0.z].every(Number.isFinite)
      ? {x: round2(p0.x), z: round2(p0.z), y: round2(Math.max(p0.y, 0.15)), from: 'spawn-dry'}
      : null;
    const inland = spawnDry ?? pickInlandAnchorFromEntities({status: freshStatus, entities: freshEntities});
    if (inland) {
      await record({event: 'open-area-inland-retry', inland, from: startWet ? 'start-wet' : 'landing-swim'});
      return runOpenAreaTp({
        readStatus, readEntities, teleport, readUi, readDom, requireHud, expectedScene,
        landTimeoutMs, hudTimeoutMs, pollMs, sleep, record, onPanelOpen,
        origin: inland, rings: [0, 4, 8, 16], directions: 8,
        candidatePicker: pickDryLandPoints, maxAttempts: 8, waterRetry: true,
      });
    }
  }
  return failed;
}

/**
 * Return to a verified dry-land anchor after an intentional water-state test.
 *
 * Uses the same `runOpenAreaTp` landing/HUD/panel gates but replaces the
 * obstacle-margin candidate picker with `pickDryLandPoints`: start at the
 * anchor itself (S1 open-area point), then small 4/8/12m rings around it.
 * Each candidate is still verified from fresh QA status (`swimming=false`,
 * grounded, not in vehicle, settled speed) so a water snap never passes.
 * @param {object} opts same injected IO as runOpenAreaTp plus `origin`
 */
export async function runDryLandTp({origin = null, record = async () => {}, maxAttempts = 6,
  landTimeoutMs = 8000, ...rest} = {}) {
  if (!origin || ![origin.x, origin.z].every(Number.isFinite))
    return {ok: false, status: 'data-precondition', reason: 'dry-land-anchor-missing', evidence: {attempts: []}};
  await record({event: 'dry-land-tp-start', origin});
  return runOpenAreaTp({
    ...rest, origin, record, maxAttempts, landTimeoutMs,
    rings: [0, 4, 8, 12], directions: 8,
    candidatePicker: pickDryLandPoints,
  });
}
