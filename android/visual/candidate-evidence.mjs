/*
 * Metadata-only candidate evidence for Android visual decisions (visual layer).
 * Candidates come from accessible native nodes or whitelisted OCR labels in the
 * current frame; model output is never a candidate source and may only choose an
 * existing candidate ID through decision-gate.mjs. No raw OCR text, account text
 * or model-supplied coordinates are retained. Pure validation/transform module:
 * it captures no frame, sends no input and writes no evidence; callers own frame
 * acquisition, persistence and any resulting touch.
 */
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CANDIDATE_SOURCES = new Set(['native', 'ocr-confirmed']);
const PROVENANCE_REGIONS = new Set(['full', 'action-rail', 'app-node']);
const PROVENANCE_BY_SOURCE = {
  native: new Set(['app-node']),
  'ocr-confirmed': new Set(['full', 'action-rail']),
};
const fail = reason => { throw new Error(reason); };
const isInt = x => typeof x === 'number' && Number.isSafeInteger(x);
const isFiniteNumber = x => typeof x === 'number' && Number.isFinite(x);

/**
 * Derive orientation from integer pixel dimensions. Returns 'landscape' or
 * 'portrait', or null for a side <2, a non-integer or a square frame; callers
 * must fail closed on null instead of assuming a side. Pure function.
 */
export function inferOrientation(width, height) {
  if (!isInt(width) || !isInt(height) || width < 2 || height < 2) return null;
  if (width > height) return 'landscape';
  if (height > width) return 'portrait';
  return null;
}

/**
 * Validate the trusted frame descriptor before accepting any observation.
 * Returns null when usable, else a reason code: invalid-frame-context,
 * frame-orientation-ambiguous or orientation-mismatch. Optional deviceRotation
 * is a 0..3 quarter-turn clock; optional orientation must match dimensions.
 */
function frameError(frame) {
  if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return 'invalid-frame-context';
  if (typeof frame.id !== 'string' || !SAFE_ID.test(frame.id)) return 'invalid-frame-context';
  if (typeof frame.sceneToken !== 'string' || !SAFE_ID.test(frame.sceneToken)) return 'invalid-frame-context';
  if (!isInt(frame.width) || !isInt(frame.height) || frame.width < 2 || frame.height < 2)
    return 'invalid-frame-context';
  if (!isFiniteNumber(frame.capturedAtMs)) return 'invalid-frame-context';
  if (frame.deviceRotation !== undefined &&
      (!isInt(frame.deviceRotation) || frame.deviceRotation < 0 || frame.deviceRotation > 3))
    return 'invalid-frame-context';
  const derived = inferOrientation(frame.width, frame.height);
  if (!derived) return 'frame-orientation-ambiguous';
  if (frame.orientation !== undefined && frame.orientation !== derived) return 'orientation-mismatch';
  return null;
}

/**
 * Project a validated frame to the minimal fields downstream consumers need,
 * deriving orientation from dimensions when absent. Copies no pixels, mutates
 * nothing, and includes deviceRotation only when the caller supplied it.
 */
function normalizeFrame(frame) {
  const orientation = frame.orientation ?? inferOrientation(frame.width, frame.height);
  return {
    id: frame.id, sceneToken: frame.sceneToken, width: frame.width, height: frame.height,
    capturedAtMs: frame.capturedAtMs, orientation,
    ...(frame.deviceRotation !== undefined ? {deviceRotation: frame.deviceRotation} : {}),
  };
}

/**
 * True when two integer pixel boxes overlap with positive area; touching edges
 * do not count. Used to fail closed on two candidates claiming the same anchor.
 */
function intersect(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0;
}

/**
 * Build one frame's sorted, metadata-only candidate list from native/OCR
 * observations. `whitelist` (1..64 unique SAFE_IDs) is the only accepted semantic
 * set; `nowMs` must be within maxAgeMs (1..10000, default 3000) after capture;
 * `minConfidence` (0..1, default 0) filters ocr-confirmed scores. Any ambiguity
 * (multi-match, overlap), model source, disabled/occluded item or invalid box
 * stops the whole set with {ok:false,reason}. Throws invalid-whitelist /
 * invalid-policy for bad policy arguments. Only whitelisted fields are copied
 * out; no frame read, input or persistence happens here.
 */
export function buildCandidateSet({
  frame, observations, whitelist, nowMs, maxAgeMs = 3000, minConfidence = 0,
}) {
  if (!Array.isArray(whitelist) || whitelist.length === 0 || whitelist.length > 64 ||
      whitelist.some(x => typeof x !== 'string' || !SAFE_ID.test(x)) ||
      new Set(whitelist).size !== whitelist.length) fail('invalid-whitelist');
  if (!isInt(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 10000) fail('invalid-policy');
  if (!isFiniteNumber(minConfidence) || minConfidence < 0 || minConfidence > 1) fail('invalid-policy');
  const frameProblem = frameError(frame);
  if (frameProblem) return {ok: false, reason: frameProblem};
  if (!Array.isArray(observations)) return {ok: false, reason: 'invalid-observations'};
  if (!isFiniteNumber(nowMs) || nowMs < frame.capturedAtMs) return {ok: false, reason: 'stale-frame'};
  if (nowMs - frame.capturedAtMs > maxAgeMs) return {ok: false, reason: 'stale-frame'};
  const allowed = new Set(whitelist);
  const seen = new Set();
  const candidates = [];
  for (const observation of observations) {
    if (!observation || typeof observation !== 'object' || Array.isArray(observation))
      return {ok: false, reason: 'invalid-observation'};
    if (observation.source === 'model') return {ok: false, reason: 'model-source-rejected'};
    if (!CANDIDATE_SOURCES.has(observation.source))
      return {ok: false, reason: 'invalid-candidate-source'};
    if (typeof observation.id !== 'string' || !SAFE_ID.test(observation.id) || !allowed.has(observation.id))
      return {ok: false, reason: 'unlisted-semantic'};
    if (seen.has(observation.id)) return {ok: false, reason: 'multi-match'};
    if (observation.enabled !== undefined && typeof observation.enabled !== 'boolean')
      return {ok: false, reason: 'invalid-observation'};
    if (observation.occluded !== undefined && typeof observation.occluded !== 'boolean')
      return {ok: false, reason: 'invalid-observation'};
    if (observation.visible !== undefined && typeof observation.visible !== 'boolean')
      return {ok: false, reason: 'invalid-observation'};
    if (observation.enabled === false || observation.visible === false) return {ok: false, reason: 'candidate-disabled'};
    if (observation.occluded === true) return {ok: false, reason: 'candidate-occluded'};
    const region = observation.region;
    if (region !== undefined) {
      if (typeof region !== 'string' || !PROVENANCE_REGIONS.has(region) ||
          !PROVENANCE_BY_SOURCE[observation.source].has(region))
        return {ok: false, reason: 'invalid-provenance'};
    }
    let confidence;
    if (observation.confidence !== undefined) {
      if (!isFiniteNumber(observation.confidence) || observation.confidence < 0 || observation.confidence > 1)
        return {ok: false, reason: 'invalid-observation'};
      if (observation.confidence < minConfidence) return {ok: false, reason: 'low-confidence-candidate'};
      confidence = observation.confidence;
    }
    const box = observation.box;
    if (!box || typeof box !== 'object' || Array.isArray(box) ||
        !['x', 'y', 'w', 'h'].every(k => isInt(box[k]))) return {ok: false, reason: 'invalid-candidate-box'};
    if (box.x < 0 || box.y < 0 || box.w < 1 || box.h < 1) return {ok: false, reason: 'invalid-candidate-box'};
    if (box.x + box.w > frame.width || box.y + box.h > frame.height)
      return {ok: false, reason: 'candidate-out-of-bounds'};
    seen.add(observation.id);
    candidates.push({
      id: observation.id, frameId: frame.id, sceneToken: frame.sceneToken,
      enabled: true, source: observation.source,
      box: {x: box.x, y: box.y, w: box.w, h: box.h},
      ...(region !== undefined ? {region} : {}),
      ...(confidence !== undefined ? {confidence} : {}),
    });
  }
  for (let i = 0; i < candidates.length; i++)
    for (let j = i + 1; j < candidates.length; j++)
      if (intersect(candidates[i].box, candidates[j].box)) return {ok: false, reason: 'overlapping-candidates'};
  candidates.sort((a, b) => a.id.localeCompare(b.id));
  return {
    ok: true, frame: normalizeFrame(frame), candidates, generatedAtMs: nowMs,
  };
}

/**
 * Copy only decision-gate fields from a successful candidate set so provenance
 * (region/confidence) never reaches the gate input. Throws invalid-candidate-set
 * for a failed or malformed set; returns a fresh array of fresh box objects.
 */
export function toGateCandidates(candidateSet) {
  if (!candidateSet || candidateSet.ok !== true) fail('invalid-candidate-set');
  return candidateSet.candidates.map(c => ({
    id: c.id, frameId: c.frameId, sceneToken: c.sceneToken,
    enabled: c.enabled, source: c.source, box: {x: c.box.x, y: c.box.y, w: c.box.w, h: c.box.h},
  }));
}

/**
 * Resolve one semantic target from a candidate set built for a single frame.
 * Enforces freshness in ms (maxAgeMs 1..10000, default 3000), optional current
 * frame/scene/rotation (0..3 quarter-turns) agreement and a unique match. Stale,
 * rotated, cross-frame or ambiguous results return {ok:false,reason} so the
 * caller stops; success returns {ok:true,candidate,center} with center in integer
 * pixels. Copies the candidate/box and throws invalid-policy for a bad maxAgeMs.
 */
export function resolveCandidate(candidateSet, targetId, {
  nowMs, currentFrameId, currentSceneToken, currentRotation, maxAgeMs = 3000,
} = {}) {
  if (!candidateSet || candidateSet.ok !== true)
    return {ok: false, reason: candidateSet?.reason ?? 'invalid-candidate-set'};
  if (!isInt(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 10000) throw new Error('invalid-policy');
  if (typeof targetId !== 'string' || !SAFE_ID.test(targetId)) return {ok: false, reason: 'invalid-target'};
  if (!isFiniteNumber(nowMs)) return {ok: false, reason: 'stale-frame'};
  const {frame} = candidateSet;
  if (nowMs < frame.capturedAtMs || nowMs - frame.capturedAtMs > maxAgeMs)
    return {ok: false, reason: 'stale-frame'};
  if (currentFrameId !== undefined && currentFrameId !== frame.id)
    return {ok: false, reason: 'context-changed'};
  if (currentSceneToken !== undefined && currentSceneToken !== frame.sceneToken)
    return {ok: false, reason: 'context-changed'};
  if (currentRotation !== undefined) {
    if (frame.deviceRotation === undefined) return {ok: false, reason: 'rotation-unverified'};
    if (currentRotation !== frame.deviceRotation) return {ok: false, reason: 'rotation-changed'};
  }
  const matches = candidateSet.candidates.filter(c => c.id === targetId);
  if (matches.length === 0) return {ok: false, reason: 'no-match'};
  if (matches.length > 1) return {ok: false, reason: 'multi-match'};
  const candidate = matches[0];
  return {
    ok: true,
    candidate: {...candidate, box: {...candidate.box}},
    center: {x: candidate.box.x + Math.floor(candidate.box.w / 2), y: candidate.box.y + Math.floor(candidate.box.h / 2)},
  };
}

/**
 * Transform an integer pixel box across 90-degree clockwise rotation (0..3)
 * and/or resolution scaling. fromWidth/fromHeight are source frame pixels;
 * toWidth/toHeight default to the rotated size. Returns a fresh {x,y,w,h}
 * clamped inside the target. Throws invalid-transform / invalid-box /
 * box-out-of-bounds on bad arguments. Pure: no device or frame access.
 */
export function transformBox(box, {fromWidth, fromHeight, rotation = 0, toWidth, toHeight}) {
  if (!isInt(fromWidth) || !isInt(fromHeight) || fromWidth < 2 || fromHeight < 2) fail('invalid-transform');
  if (!isInt(rotation) || rotation < 0 || rotation > 3) fail('invalid-transform');
  if (!box || typeof box !== 'object' || !['x', 'y', 'w', 'h'].every(k => isInt(box[k]))) fail('invalid-box');
  if (box.x < 0 || box.y < 0 || box.w < 1 || box.h < 1 || box.x + box.w > fromWidth || box.y + box.h > fromHeight)
    fail('box-out-of-bounds');
  let x, y, w, h, rotatedWidth, rotatedHeight;
  if (rotation === 0) { x = box.x; y = box.y; w = box.w; h = box.h; rotatedWidth = fromWidth; rotatedHeight = fromHeight; }
  else if (rotation === 1) {
    x = fromHeight - (box.y + box.h); y = box.x; w = box.h; h = box.w;
    rotatedWidth = fromHeight; rotatedHeight = fromWidth;
  } else if (rotation === 2) {
    x = fromWidth - (box.x + box.w); y = fromHeight - (box.y + box.h); w = box.w; h = box.h;
    rotatedWidth = fromWidth; rotatedHeight = fromHeight;
  } else {
    x = box.y; y = fromWidth - (box.x + box.w); w = box.h; h = box.w;
    rotatedWidth = fromHeight; rotatedHeight = fromWidth;
  }
  const targetWidth = toWidth ?? rotatedWidth, targetHeight = toHeight ?? rotatedHeight;
  if (!isInt(targetWidth) || !isInt(targetHeight) || targetWidth < 2 || targetHeight < 2) fail('invalid-transform');
  if (targetWidth === rotatedWidth && targetHeight === rotatedHeight) return {x, y, w, h};
  const sx = targetWidth / rotatedWidth, sy = targetHeight / rotatedHeight;
  let x1 = Math.round(x * sx), x2 = Math.round((x + w) * sx);
  let y1 = Math.round(y * sy), y2 = Math.round((y + h) * sy);
  x1 = Math.max(0, Math.min(targetWidth - 1, x1));
  y1 = Math.max(0, Math.min(targetHeight - 1, y1));
  x2 = Math.max(x1 + 1, Math.min(targetWidth, x2));
  y2 = Math.max(y1 + 1, Math.min(targetHeight, y2));
  return {x: x1, y: y1, w: x2 - x1, h: y2 - y1};
}
