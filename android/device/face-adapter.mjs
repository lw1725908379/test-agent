/**
 * Real Android face/facing QA adapter (read-only reader + safe-region probe).
 *
 * Layer: device. Turns same-session QA `/__qa/host|status|stand?id=tattooist`
 * reads into the sample shape consumed by `flows/face-action.mjs`. Coordinates
 * are metres for world positions and physical display pixels for screen/drag
 * rectangles. Camera yaw provenance is accepted only when the product's
 * documented fallback can be excluded: `resolveCam` falls back to body yaw with
 * pitch 0, so a finite non-zero `camPitch` proves the real camera-angle branch
 * produced this snapshot; otherwise the sample carries an unverified camera
 * source and face-action fails closed. No writes or game commands happen here;
 * the caller owns forwards/device/clock.
 */
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {withQaDiag} from './qa-diag.mjs';

const safeInt = value => Number.isSafeInteger(value) && value >= 0;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const cleanText = (value, limit = 80) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

/** Select the unique fresh hybrid-scene QA agent (ageMs < 25s); null when absent/ambiguous. */
function selectSceneAgent(rawHost) {
  const agents = Array.isArray(rawHost?.agents) ? rawHost.agents : [];
  const active = agents.filter(agent => agent?.hostKind === 'hybrid-scene' &&
    typeof agent?.agentId === 'string' && agent.agentId.length > 0 &&
    finite(agent?.ageMs) && agent.ageMs >= 0 && agent.ageMs < 25_000);
  return active.length === 1 ? active[0] : null;
}

/**
 * Build a read-only CDP expression that lists touch controls (data-tctl /
 * scene-interact / dialogue) and hit-tests candidate CSS points with
 * `elementFromPoint` + `closest`, so the caller can choose a right-half blank
 * drag region without clicking. Pure string builder; no writes.
 */
export function buildFaceTouchSurfaceExpression(points = []) {
  const bounded = (Array.isArray(points) ? points : []).slice(0, 32)
    .filter(point => finite(point?.x) && finite(point?.y))
    .map(point => ({x: Math.round(point.x), y: Math.round(point.y), label: cleanText(point.label, 40)}));
  return `(() => {
    const MAX = 40;
    const clean = (v, lim = 80) => String(v == null ? "" : v).replace(/\\s+/g, " ").trim().slice(0, lim);
    const viewport = {
      cssW: Math.max(0, Math.round(window.innerWidth || 0)),
      cssH: Math.max(0, Math.round(window.innerHeight || 0)),
      dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0,
    };
    const rectOf = el => {
      try {
        const r = el.getBoundingClientRect();
        if (!r || !(r.width > 1) || !(r.height > 1)) return null;
        return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
      } catch { return null; }
    };
    const controls = [];
    const nodes = [...document.querySelectorAll('[data-tctl], button.rn-si-item, [data-rn-component="dialogue-choice-view"] .rn-dialogue-option, [data-rn-component="scene-interact"]')];
    for (const el of nodes) {
      const rect = rectOf(el);
      if (!rect || controls.length >= MAX) continue;
      controls.push({
        tag: el.tagName,
        dataTctl: el.getAttribute("data-tctl"),
        component: el.getAttribute("data-rn-component"),
        text: clean(el.textContent, 60),
        rect,
      });
    }
    const points = ${JSON.stringify(bounded)};
    const hits = points.map(p => {
      let hit = null;
      try { hit = document.elementFromPoint(p.x, p.y); } catch { hit = null; }
      const tctl = hit && hit.closest ? hit.closest('[data-tctl]') : null;
      const button = hit && hit.closest ? hit.closest('button') : null;
      const dialogue = hit && hit.closest ? hit.closest('[data-rn-component="dialogue-choice-view"], [role="dialog"]') : null;
      const interact = hit && hit.closest ? hit.closest('.rn-si-item, [data-rn-component="scene-interact"]') : null;
      return {
        x: p.x, y: p.y, label: p.label || null,
        tag: hit ? hit.tagName : null,
        dataTctl: tctl ? tctl.getAttribute("data-tctl") : null,
        component: hit && hit.getAttribute ? hit.getAttribute("data-rn-component") : null,
        className: clean(hit ? hit.className : ""),
        insideButton: Boolean(button),
        insideInteract: Boolean(interact),
        insideDialogue: Boolean(dialogue),
      };
    });
    return {
      ok: true,
      origin: typeof location.origin === "string" ? location.origin : "",
      url: typeof location.href === "string" ? location.href.slice(0, 512) : "",
      viewport, controls, hits,
    };
  })()`;
}

/**
 * Choose the first candidate physical-pixel region whose four probe points
 * (left/right drag anchors, midpoints) are clear of data-tctl/buttons/
 * scene-interact/dialogue according to a CDP surface observation. Returns
 * `{ok, region, probe}` or `{ok:false, reason, probe}`. Pure over the
 * observation; the caller performs the read-only CDP query.
 */
export function chooseSafeDragRegion({surface, candidates = [], screen, maxStepPx = 160}) {
  if (!surface || surface.ok !== true) return {ok: false, reason: 'face-surface-unavailable', probe: null};
  const vp = surface.viewport ?? {};
  if (![vp.cssW, vp.cssH, vp.dpr].every(finite) || vp.cssW <= 0 || vp.cssH <= 0 || vp.dpr <= 0)
    return {ok: false, reason: 'face-surface-viewport-unverified', probe: null};
  const hits = Array.isArray(surface.hits) ? surface.hits : [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const region = candidate?.region;
    if (!region || ![region.x, region.y, region.w, region.h].every(Number.isSafeInteger) ||
        region.w < maxStepPx + 2 || region.h < 2 || region.x < screen.widthPx / 2 ||
        region.x + region.w > screen.widthPx || region.y + region.h > screen.heightPx)
      continue;
    const yMid = region.y + Math.floor(region.h / 2);
    const required = [
      ['left-anchor', region.x, yMid],
      ['right-anchor', region.x + region.w - 1, yMid],
      ['left-step', region.x + maxStepPx, yMid],
      ['right-step', region.x + region.w - 1 - maxStepPx, yMid],
    ];
    const matched = required.map(([label, px, py]) => {
      const cssX = Math.round(px / vp.dpr), cssY = Math.round(py / vp.dpr);
      const hit = hits.find(item => item?.x === cssX && item?.y === cssY) ?? null;
      return {label, px, py, cssX, cssY, hit};
    });
    if (matched.some(item => !item.hit)) continue;
    const clear = matched.every(({hit}) => hit.dataTctl === null && hit.insideButton !== true &&
      hit.insideInteract !== true && hit.insideDialogue !== true);
    if (!clear) continue;
    return {ok: true, reason: null, region: {...region}, probe: matched.map(({label, px, py, cssX, cssY, hit}) => ({
      label, px, py, cssX, cssY, tag: hit.tag, dataTctl: hit.dataTctl,
      className: hit.className, insideButton: hit.insideButton, insideInteract: hit.insideInteract,
      insideDialogue: hit.insideDialogue,
    }))};
  }
  return {ok: false, reason: 'face-safe-region-unavailable', probe: null};
}

/**
 * Build pure candidate regions from a physical screen: right-half blank bands
 * that avoid the common top-right minimap and bottom-right action cluster.
 */
export function buildFaceRegionCandidates({screen, maxStepPx = 160}) {
  const w = Math.round(screen.widthPx * 0.13);
  const h = Math.max(maxStepPx + 24, Math.round(screen.heightPx * 0.10));
  const xs = [0.59, 0.62, 0.65, 0.56].map(r => Math.round(screen.widthPx * r));
  const ys = [0.33, 0.40, 0.27].map(r => Math.round(screen.heightPx * r));
  const out = [];
  for (const y of ys) for (const x of xs) {
    const region = {x, y, w, h};
    const yMid = y + Math.floor(h / 2);
    const points = [
      {label: 'left-anchor', px: region.x, py: yMid},
      {label: 'right-anchor', px: region.x + region.w - 1, py: yMid},
      {label: 'left-step', px: region.x + maxStepPx, py: yMid},
      {label: 'right-step', px: region.x + region.w - 1 - maxStepPx, py: yMid},
    ];
    out.push({region, points});
  }
  return out;
}

/**
 * Normalize one same-session QA host/status/stand snapshot into the
 * `flows/face-action.mjs` sample contract. Missing/mismatched account, scope
 * keys, host uniqueness, target/reach or camera provenance degrade to explicit
 * unverified/blocked fields instead of being guessed or patched. Pure.
 */
export function buildFaceReadSample({
  rawHost = null, rawStatus = null, rawStand = null,
  expectedOpenid = '', environmentVerified = false,
  screen = null, safeDragRegion = null,
  sampleSeq = null, sampleMonoMs = null, observedAtMonoMs = null,
  targetId = 'tattooist',
} = {}) {
  if (!rawStatus || rawStatus.ok !== true) return {ok: false, reason: 'face-status-unavailable'};
  const wantId = typeof targetId === 'string' && targetId ? targetId : 'tattooist';
  const host = rawHost && typeof rawHost === 'object' ? rawHost : null;
  const status = rawStatus;
  const c = status.connection && typeof status.connection === 'object' ? status.connection : {};
  const p = status.player && typeof status.player === 'object' ? status.player : {};
  const playerPresent = Boolean(status.player && typeof status.player === 'object' && p.present !== false);
  const scene = status.scene && typeof status.scene === 'object' ? status.scene : {};
  const agent = selectSceneAgent(host);
  const hasOwn = (obj, key) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
  const accountHash = value => typeof value === 'string' && value
    ? createHash('sha256').update(value).digest('hex').slice(0, 12) : null;
  const expectedHash = accountHash(expectedOpenid);
  const actualHash = accountHash(typeof c.openid === 'string' ? c.openid : null);
  const accountMatch = Boolean(expectedHash && actualHash && expectedHash === actualHash);
  const realmExposed = hasOwn(c, 'realmId') && hasOwn(c, 'realmEpoch') && hasOwn(c, 'realmScene');
  const realm = hasOwn(c, 'realmId') ? (typeof c.realmId === 'string' || c.realmId === null ? c.realmId : undefined) : undefined;
  const epoch = hasOwn(c, 'realmEpoch') ? (Number.isFinite(c.realmEpoch) || c.realmEpoch === null ? c.realmEpoch : undefined) : undefined;
  const realmScene = hasOwn(c, 'realmScene') ? (typeof c.realmScene === 'string' || c.realmScene === null ? c.realmScene : undefined) : undefined;
  const statusReady = status.host?.kind === 'hybrid-scene' && status.host?.hybrid?.host3dWorldReady === true &&
    c.hasServer === true && c.remote === true && c.routeReady === true && c.helloReceived === true &&
    c.awaitingInit === false && Number.isSafeInteger(c.wireEpoch) && Number.isSafeInteger(c.initLoadGen) &&
    Number.isSafeInteger(c.locSeq) && c.locSeq > 0 &&
    playerPresent && p.alive === true && Number.isSafeInteger(p.id) &&
    finite(p.x) && finite(p.y) && finite(p.z) && typeof scene.locId === 'string' && scene.locId.length > 0;
  const ownership = Boolean(agent && statusReady && accountMatch);
  const stand = rawStand && typeof rawStand === 'object' ? rawStand : {};
  const standTarget = stand.target && typeof stand.target === 'object' ? stand.target : null;
  const targetFound = stand.ok === true && stand.found === true && standTarget?.id === wantId &&
    finite(standTarget.x) && finite(standTarget.z);
  const reach = stand.ok !== true ? 'unavailable'
    : stand.found !== true ? 'missing'
      : stand.tpCheck?.canInteract === true && !stand.tpCheck?.blockReason ? 'reachable' : 'blocked';
  const targetMenuId = typeof standTarget?.menuId === 'string' && /^inter:[a-z0-9_-]{1,40}$/.test(standTarget.menuId)
    ? standTarget.menuId : `inter:${wantId}`;
  const camYaw = p.camYaw;
  const charYaw = p.charYaw;
  const camPitch = Number.isFinite(p.camPitch) ? p.camPitch : null;
  const observedCameraPitch = camPitch !== null && Math.abs(camPitch) > 1e-4;
  const cameraSourceProof = observedCameraPitch ? {
    verified: true, method: 'nonzero-camera-pitch', camPitch, fallbackPitch: 0,
    sourceAnchor: 'game/src/platform/qaReadonlyDiag.ts:282-294 resolveCam fallback returns pitch 0',
  } : null;
  const seq = Number.isSafeInteger(sampleSeq) && sampleSeq > 0 ? sampleSeq : 0;
  const sampleMs = Number.isFinite(sampleMonoMs) ? Math.floor(sampleMonoMs) : 0;
  const observedMs = Number.isFinite(observedAtMonoMs) ? Math.ceil(observedAtMonoMs) : sampleMs;
  return {
    ok: true,
    session: {
      environment: environmentVerified === true ? 'test' : 'unverified',
      deviceAccountAssociation: accountMatch ? 'verified' : 'unverified',
      sceneOwnership: ownership ? 'verified' : 'unverified',
      connectionId: `wire:${c.wireEpoch}:init:${c.initLoadGen}:loc:${c.locSeq}`,
      sceneInstance: `${scene.locId ?? 'unknown'}:wire:${c.wireEpoch}:init:${c.initLoadGen}:loc:${c.locSeq}`,
      realm: realmExposed ? realm : null,
      epoch: realmExposed ? epoch : null,
      realmScene: realmExposed ? realmScene : null,
      realmExposed,
      epochExposed: realmExposed,
      realmSceneExposed: realmExposed,
      actorId: Number.isSafeInteger(p.id) ? p.id : 0,
      sceneLocId: typeof scene.locId === 'string' ? scene.locId : '',
      generationToken: agent?.agentId ?? null,
    },
    reach,
    player: {
      present: playerPresent, alive: p.alive === true,
      x: finite(p.x) ? p.x : 0, z: finite(p.z) ? p.z : 0,
    },
    target: {
      id: targetFound ? wantId : (typeof standTarget?.id === 'string' && standTarget.id ? standTarget.id : wantId),
      present: targetFound, alive: targetFound,
      x: targetFound ? standTarget.x : 0, z: targetFound ? standTarget.z : 0,
      menuId: targetFound && (stand.tpCheck?.inHudMenu === true || standTarget?.menuId) ? targetMenuId : null,
    },
    cameraYawRad: camYaw,
    cameraYawSource: observedCameraPitch ? 'camera-observed' : 'unverified',
    cameraPitchRad: camPitch,
    cameraSourceProof,
    actorYawRad: Number.isFinite(charYaw) ? charYaw : null,
    screen: screen && typeof screen === 'object' ? {...screen} : null,
    safeDragRegion: safeDragRegion && typeof safeDragRegion === 'object' ? {...safeDragRegion} : null,
    inHudMenu: stand.tpCheck?.inHudMenu === true,
    hudOptions: Array.isArray(stand.tpCheck?.hudOptions) ? stand.tpCheck.hudOptions.slice(0, 16).map(option => ({
      id: cleanText(option?.id, 40), text: cleanText(option?.text, 80), hold: option?.hold === true,
    })) : [],
    sampleSeq: seq,
    sampleMonoMs: sampleMs,
    observedAtMonoMs: observedMs,
  };
}

/** Sanitized summary of one QA read for evidence (never includes openid/token/IDs). */
export function summarizeFaceQa({rawHost = null, rawStatus = null, rawStand = null} = {}) {
  const c = rawStatus?.connection ?? {};
  const p = rawStatus?.player ?? {};
  const scene = rawStatus?.scene ?? {};
  const stand = rawStand ?? {};
  const agents = Array.isArray(rawHost?.agents) ? rawHost.agents : [];
  return {
    host: {ok: rawHost?.ok === true, journalPhase: rawHost?.journalPhase ?? null,
      journalOwner: rawHost?.journalOwner ?? null,
      agents: agents.map(agent => ({hostKind: agent?.hostKind ?? null, ageMs: finite(agent?.ageMs) ? Math.round(agent.ageMs) : null,
        hasAgentId: typeof agent?.agentId === 'string' && agent.agentId.length > 0}))},
    status: {
      ok: rawStatus?.ok === true,
      hostKind: rawStatus?.host?.kind ?? null,
      viewport: rawStatus?.host?.viewport ?? null,
      connection: {hasServer: c.hasServer === true, remote: c.remote === true,
        accountBound: typeof c.openid === 'string' && c.openid.length > 0,
        realmId: c.realmId ?? null, realmEpoch: c.realmEpoch ?? null, realmScene: c.realmScene ?? null,
        wireEpoch: Number.isFinite(c.wireEpoch) ? c.wireEpoch : null,
        initLoadGen: Number.isFinite(c.initLoadGen) ? c.initLoadGen : null,
        locSeq: Number.isFinite(c.locSeq) ? c.locSeq : null,
        routeReady: c.routeReady === true, helloReceived: c.helloReceived === true,
        awaitingInit: c.awaitingInit === true},
      scene: {locId: scene.locId ?? null, locKind: scene.locKind ?? null},
      player: {
        id: Number.isSafeInteger(p.id) ? p.id : null, alive: p.alive === true, grounded: p.grounded === true,
        x: finite(p.x) ? p.x : null, y: finite(p.y) ? p.y : null, z: finite(p.z) ? p.z : null,
        speed2d: finite(p.speed2d) ? p.speed2d : null,
        camYaw: finite(p.camYaw) ? p.camYaw : null, camPitch: finite(p.camPitch) ? p.camPitch : null,
        freeLookEyeYaw: finite(p.freeLookEyeYaw) ? p.freeLookEyeYaw : null,
        charYaw: finite(p.charYaw) ? p.charYaw : null,
        stick: p.stick ?? null,
      },
    },
    stand: {
      ok: stand.ok === true, found: stand.found === true,
      target: stand.target ? {id: stand.target.id ?? null, label: stand.target.label ?? null,
        x: finite(stand.target.x) ? stand.target.x : null, y: finite(stand.target.y) ? stand.target.y : null,
        z: finite(stand.target.z) ? stand.target.z : null, radius: finite(stand.target.radius) ? stand.target.radius : null} : null,
      stand: stand.stand ? {x: finite(stand.stand.x) ? stand.stand.x : null,
        y: finite(stand.stand.y) ? stand.stand.y : null, z: finite(stand.stand.z) ? stand.stand.z : null,
        faceYaw: finite(stand.stand.faceYaw) ? stand.stand.faceYaw : null,
        source: stand.stand.source ?? null, pathReachableFromPlayer: stand.stand.pathReachableFromPlayer === true} : null,
      tpCheck: stand.tpCheck ? {playerX: stand.tpCheck.playerX ?? null, playerY: stand.tpCheck.playerY ?? null,
        playerZ: stand.tpCheck.playerZ ?? null, dist2d: stand.tpCheck.dist2d ?? null,
        canInteract: stand.tpCheck.canInteract === true, blockReason: stand.tpCheck.blockReason ?? null,
        inHudMenu: stand.tpCheck.inHudMenu === true,
        hudOptions: Array.isArray(stand.tpCheck.hudOptions) ? stand.tpCheck.hudOptions.slice(0, 16).map(option => ({
          id: option?.id ?? null, text: option?.text ?? null, hold: option?.hold === true, blocked: option?.blocked ?? null,
        })) : []} : null,
    },
  };
}

/** Synthetic target id for camera-facing along a walk route lookahead point (no HUD interaction). */
export const FACE_ROUTE_TARGET_ID = 'route-lookahead';

/**
 * Build a synthetic read-only QA stand record for a fixed world lookahead
 * point used by walk-facing orientation. It has no HUD menu and no reach
 * preconditions of its own; `buildFaceReadSample` still requires a verified
 * same-session scene/player/camera sample, so the orientation only proceeds
 * while the target remains a fixed finite point ahead of the live player.
 */
export function buildRouteFaceStand({targetId = FACE_ROUTE_TARGET_ID, x, z} = {}) {
  if (typeof targetId !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(targetId) || !finite(x) || !finite(z))
    return {ok: false, reason: 'face-route-target-invalid'};
  return {
    ok: true, found: true,
    target: {id: targetId, label: null, menuId: null, x, y: null, z, radius: null},
    stand: null,
    tpCheck: {canInteract: true, blockReason: null, inHudMenu: false, hudOptions: []},
  };
}

/**
 * Create a face sample reader over a temporary QA forward per read. Each read
 * brackets `performance.now()` around the QA GETs for a conservative host
 * sample/observed clock window; the caller supplies the already verified test
 * environment and display/safe-region proofs. `sampleSeq` increments per read.
 */
export function createFaceReader({
  adb, serial, expectedOpenid, environmentVerified = false,
  screen, safeDragRegion, transportUpperMs = 200, timeoutMs = 5000, onRead = null,
  targetId = 'tattooist',
} = {}) {
  if (!adb || !serial || typeof expectedOpenid !== 'string' || !expectedOpenid ||
      !screen || !safeDragRegion)
    throw new Error('env-block: face-reader-arguments-invalid');
  if (typeof targetId !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(targetId))
    throw new Error('env-block: face-reader-target-invalid');
  let seq = 0, lastSampleMono = 0;
  return async function read() {
    const started = performance.now();
    let rawHost = null, rawStatus = null, rawStand = null, ended = started;
    await withQaDiag({adb, serial, timeoutMs}, async ({get}) => {
      rawHost = await get('/__qa/host');
      rawStatus = await get('/__qa/status');
      rawStand = await get(`/__qa/stand?id=${targetId}`);
      ended = performance.now();
    });
    seq += 1;
    let sampleMs = Math.floor(started);
    if (sampleMs <= lastSampleMono) sampleMs = lastSampleMono + 1;
    lastSampleMono = sampleMs;
    const observedMs = Math.max(sampleMs, Math.ceil(ended + Math.max(0, transportUpperMs)));
    const sample = buildFaceReadSample({
      rawHost, rawStatus, rawStand, expectedOpenid, environmentVerified,
      screen, safeDragRegion, sampleSeq: seq, sampleMonoMs: sampleMs, observedAtMonoMs: observedMs,
      targetId,
    });
    if (typeof onRead === 'function') {
      await onRead({
        sampleSeq: seq, sampleMonoMs: sampleMs, observedAtMonoMs: observedMs,
        readDurationMs: Math.round((ended - started) * 1000) / 1000,
        sample, summary: summarizeFaceQa({rawHost, rawStatus, rawStand}),
      });
    }
    return sample;
  };
}
