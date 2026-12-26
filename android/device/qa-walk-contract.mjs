/**
 * Pure candidate contract for a walk motion window.
 *
 * Defines the fail-closed binding, clock and sample rules that QA endpoints
 * must satisfy before their trajectories are trusted as walk input. No device
 * I/O and no side effects: it only validates the given window and derives
 * speed, yaw and age. Kept separate from the QA adapters so the contract can
 * be unit-tested and tightened independently.
 */
// Candidate pure contract; it deliberately requires source-generation and
// account evidence, which the current QA endpoints must first prove.
/**
 * Validate a motion window and derive its latest-sample measurements.
 * All times are device elapsedRealtime ms; `hostElapsedMs` is a conservative
 * bound on post-capture transit and work folded into `ageUpperMs`. Every
 * binding field (document generation, connection epochs, actor, account, map,
 * display size) must be present and identical before/after; samples must be
 * contiguous, in-scene, finite and fresh. Throws on the first violation rather
 * than returning partial data.
 * @param {Object} args
 * @param {number} [args.maxAgeMs=240] upper bound on derived age in ms
 * @returns {{seq:number,t:number,x:number,y:number,z:number,speed:number,
 *   cameraYaw:number,stickX:number,stickY:number,ageUpperMs:number}}
 *   `speed` is horizontal (vx,vz); `cameraYaw` is in degrees.
 * @throws {Error} reason code such as binding-changed, trajectory-gap, sample-stale
 */
export function validateWalkWindow({before, after, trajectory, expectedAccount, hostElapsedMs, maxAgeMs = 240}) {
  const fail = reason => { throw new Error(reason); };
  if (!expectedAccount || !before || !after || !trajectory) fail('missing-binding');
  if (!Number.isFinite(hostElapsedMs) || hostElapsedMs < 0 || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) fail('invalid-clock');
  const fields = ['documentGeneration', 'wireEpoch', 'initLoadGen', 'locSeq', 'actor', 'account', 'map', 'width', 'height'];
  for (const key of fields) {
    if (before[key] === undefined || before[key] === null || before[key] === '' || after[key] !== before[key]) fail('binding-changed');
  }
  if (typeof expectedAccount !== 'string' || typeof before.account !== 'string' || before.account !== expectedAccount) fail('account-mismatch');
  if (!Number.isSafeInteger(before.actor) || before.actor < 0 || !Number.isSafeInteger(before.locSeq) || before.locSeq < 0 ||
      !Number.isSafeInteger(before.width) || before.width < 2 || !Number.isSafeInteger(before.height) || before.height < 2) fail('binding-invalid');
  if (before.ready !== true || after.ready !== true) fail('not-ready');
  if (!Number.isFinite(before.monoMs) || !Number.isFinite(after.monoMs) || after.monoMs < before.monoMs) fail('clock-changed');
  if (trajectory.droppedBeforeSeq !== 0) fail('trajectory-gap');
  if (!Array.isArray(trajectory.samples) || trajectory.samples.length === 0) fail('no-samples');
  let previous;
  for (const s of trajectory.samples) {
    if (!Number.isSafeInteger(s.seq) || !Number.isFinite(s.monoMs) || s.locSeq !== before.locSeq || s.locId !== before.map ||
        ![s.x,s.y,s.z,s.vx,s.vz,s.camYaw,s.stickX,s.stickY].every(Number.isFinite)) fail('sample-invalid');
    if (previous && (s.seq <= previous.seq || s.monoMs <= previous.monoMs)) fail('sample-repeated');
    // Latest-only polling may skip intervening frames; droppedBeforeSeq is reserved for loss-sensitive incremental reads.
    if (s.monoMs > after.monoMs) fail('sample-clock-invalid');
    previous = s;
  }
  const latest = previous;
  // after.monoMs and sample.monoMs must be from the same proven document;
  // hostElapsedMs is a conservative bound on post-capture transit and work.
  const ageUpperMs = after.monoMs - latest.monoMs + hostElapsedMs;
  if (ageUpperMs > maxAgeMs) fail('sample-stale');
  return {seq:latest.seq, t:latest.monoMs, x:latest.x, y:latest.y, z:latest.z,
    speed:Math.hypot(latest.vx,latest.vz), cameraYaw:latest.camYaw * 180 / Math.PI,
    stickX:latest.stickX, stickY:latest.stickY, ageUpperMs};
}


