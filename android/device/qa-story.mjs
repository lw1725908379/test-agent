/**
 * Unity QA read-only story oracle adapter (prison prologue).
 *
 * Turns the QA HTTP status projection plus per-target `queryStand` responses
 * into one bound, fail-closed story snapshot for ROW-012..014. It is separate
 * from the legacy `RnQaStoryV1` logcat reader (device/story-diagnostics.mjs):
 * that reader is frozen and does not share this contract.
 *
 * Authority contract (documented in android/docs/剧情oracle适配合同.md):
 *   - `kol`            must come from `guide.flags.kol` (authoritative profile).
 *   - `guide.done`     must come from an authoritative `guide` and carry
 *                      `authoritative === true`; a profile/seat mismatch is
 *                      reported as not-authoritative, never as empty.
 *   - `prison_spit` / `prison_escaped` must come from `player.stats`.
 *   - reach is derived from `queryStand` per target, never from status.
 *
 * A snapshot is usable only when every required generation/connection/actor/
 * scene/clock/story field is present and valid, both status reads bind to the
 * same account/agent/connection/scene/actor, the device clock advanced, the
 * after-status full age (RTT plus post-status read tail plus forward cleanup),
 * the stand read window and the complete output age (earliest stand read
 * through forward cleanup) are within bounds, and the
 * story fields did not change mid-read. Anything else is `oracle-invalid`; no
 * field is defaulted to zero or empty. No touch/TP is sent (`touchRequests`
 * stays 0); each read owns a short-lived forward via withQaDiag.
 *
 * Story fields and realm-field presence are read from the RAW status because
 * `projectQaStatus` drops `guide.authoritative`/`guide.flags` and folds a
 * missing `locSeq` to 0. A projected-only caller can therefore never satisfy
 * the story oracle by accident.
 */
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {withQaDiag,projectQaStatus} from './qa-diag.mjs';
import {createQaSceneToken} from './qa-motion.mjs';

export const REACH_TARGETS = Object.freeze(['tattooist', 'prison_spit', 'exit_e']);
export const REACH_STATES = Object.freeze(['reachable', 'blocked', 'missing', 'unavailable']);

/** Conservative upper bound on the after-status HTTP transit age in ms. */
export const DEFAULT_MAX_AGE_MS = 1250;
/** Upper bound on the before->after device read window (spanning stand reads). */
export const DEFAULT_MAX_WINDOW_MS = 5000;

const safeInt = v => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const isNonNegInt = v => Number.isSafeInteger(v) && v >= 0;
const isPosInt = v => Number.isSafeInteger(v) && v >= 1;
const isStringArray = v => Array.isArray(v) && v.every(x => typeof x === 'string');

/**
 * Select the single fresh hybrid-scene QA agent (ageMs < 25s) from a raw host
 * payload. Returns null on zero or several matches so a stale or ambiguous
 * document can never silently become the generation identity.
 */
function sceneAgent(host) {
  const agents = Array.isArray(host?.agents) ? host.agents : [];
  const active = agents.filter(a => a?.hostKind === 'hybrid-scene' && typeof a.agentId === 'string' &&
    a.agentId.length > 0 && Number.isFinite(a.ageMs) && a.ageMs >= 0 && a.ageMs < 25_000);
  return active.length === 1 ? active[0] : null;
}

/**
 * Extract the authoritative story fields from one raw QA status payload.
 * `guide` must be an object; its `authoritative` flag, `done` array and
 * `flags.kol` are read strictly. `prison_spit`/`prison_escaped` come only from
 * `player.stats`. Missing or malformed values degrade to null so a caller can
 * never mistake an absent oracle for a zero counter.
 * @returns {Object} projection with per-field presence and authority
 */
export function extractQaStorySnapshot(raw) {
  const guide = raw && typeof raw === 'object' && raw.guide && typeof raw.guide === 'object' ? raw.guide : null;
  const stats = raw && typeof raw === 'object' && raw.player && typeof raw.player === 'object' &&
    raw.player.stats && typeof raw.player.stats === 'object' ? raw.player.stats : null;
  const done = guide && isStringArray(guide.done) ? [...guide.done] : null;
  const kol = guide && guide.flags && typeof guide.flags === 'object' ? safeInt(guide.flags.kol) : null;
  return {
    guidePresent: guide !== null,
    guideAuthoritative: guide?.authoritative === true,
    guideSource: guide && typeof guide.source === 'string' ? guide.source : null,
    guideStep: guide && typeof guide.step === 'string' ? guide.step : null,
    guideDone: done,
    kol,
    prisonSpit: safeInt(stats?.prison_spit),
    prisonEscaped: safeInt(stats?.prison_escaped),
  };
}

/**
 * Record which realm fields are actually present on the RAW connection object.
 * JSON cannot carry `undefined`, so the only faithful fail-closed signal for a
 * missing key is its absence here; `realmId`/`realmEpoch` may legitimately be
 * null in the intro (no realm assigned) but their keys must still exist.
 * @returns {{realmScene:boolean,realmId:boolean,realmEpoch:boolean}}
 */
export function extractQaRealmBinding(raw) {
  const c = raw && typeof raw === 'object' && raw.connection && typeof raw.connection === 'object' ? raw.connection : null;
  const has = k => Boolean(c && Object.prototype.hasOwnProperty.call(c, k));
  return {realmScene: has('realmScene'), realmId: has('realmId'), realmEpoch: has('realmEpoch')};
}

/**
 * Convert one raw `queryStand` response into a reach state. The product stand
 * payload is the only reach authority here: `canInteract === true` is
 * `reachable`, `canInteract === false` is `blocked`, a not-found target is
 * `missing`, and a failed/absent/invalid response is `unavailable`.
 * @returns {'reachable'|'blocked'|'missing'|'unavailable'}
 */
export function convertStandReach(stand) {
  if (!stand || typeof stand !== 'object') return 'unavailable';
  if (stand.ok !== true) return 'unavailable';
  if (stand.found !== true) return 'missing';
  const tp = stand.tpCheck;
  if (!tp || typeof tp !== 'object' || typeof tp.canInteract !== 'boolean') return 'unavailable';
  return tp.canInteract === true ? 'reachable' : 'blocked';
}

/**
 * Fail-closed pure evaluation of a before/after QA status window plus per-target
 * stand reads. Every required generation field must be present and valid before
 * it is compared, so a missing field cannot pass as `undefined===undefined` or
 * `0===0`. Story counters are validated as non-negative integers (never just
 * `!== null`), so an undefined/NaN/negative counter cannot reach `usable=true`
 * or the spread that builds `state`. Realm keys must exist on the raw status;
 * `realmId`/`realmEpoch` may be null (intro), `realmScene` must be a non-empty
 * string matching `scene.locId`. Actor `present`/`alive` are required. The
 * after-status full age (RTT plus read tail), the stand read window (earliest
 * stand read -> core end) and, via the outer reader, the complete after-status
 * and stand output ages including forward cleanup are each bounded.
 * @param {Object} args
 * @returns {Object} `{usable, reason, blockers, state, reach, binding, clock, sceneToken}`
 */
export function evaluateQaStoryOracle({before, after, beforeSnap, afterSnap, beforeAgentId, afterAgentId,
  expectedTag, standByTarget = {}, requiredTargets = [], targets = REACH_TARGETS,
  beforeRealm, afterRealm, afterStatusRttMs, readTailMs = 0, standAgeUpperMs,
  maxAgeMs = DEFAULT_MAX_AGE_MS, maxWindowMs = DEFAULT_MAX_WINDOW_MS} = {}) {
  const blockers = [];
  if (!before || !after || !beforeSnap || !afterSnap || typeof expectedTag !== 'string' || !expectedTag ||
      !Number.isFinite(afterStatusRttMs) || afterStatusRttMs < 0 || !Number.isFinite(readTailMs) || readTailMs < 0 ||
      !Number.isFinite(standAgeUpperMs) || standAgeUpperMs < 0 ||
      !isPosInt(maxAgeMs) || !isPosInt(maxWindowMs)) {
    return {usable:false, reason:'oracle-invalid:arguments-invalid', blockers:['arguments-invalid'],
      state:null, reach:null, binding:null, sceneToken:null, clock:null};
  }
  const b = before.connection ?? {};
  const a = after.connection ?? {};
  const p = before.player ?? {};
  const pAfter = after.player ?? {};
  const sceneBefore = before.scene?.locId ?? null;
  const sceneAfter = after.scene?.locId ?? null;
  const sb = beforeSnap ?? {};
  const sa = afterSnap ?? {};

  const statusReady = Boolean(before.ok === true && after.ok === true &&
    before.host?.kind === 'hybrid-scene' && after.host?.kind === 'hybrid-scene' &&
    before.host?.hybrid?.host3dWorldReady === true && after.host?.hybrid?.host3dWorldReady === true &&
    b.hasServer === true && a.hasServer === true && b.routeReady === true && a.routeReady === true &&
    b.helloReceived === true && a.helloReceived === true && b.awaitingInit === false && a.awaitingInit === false);
  if (!statusReady) blockers.push('status-not-ready');

  const accountMatch = Boolean(b.accountTag === expectedTag && a.accountTag === expectedTag);
  if (!accountMatch) blockers.push('account-mismatch');

  const agentGenerationStable = typeof beforeAgentId === 'string' && beforeAgentId.length > 0 &&
    beforeAgentId === afterAgentId;
  if (!agentGenerationStable) blockers.push('agent-generation-unverified');

  // Required generation fields must each exist and be valid before comparing.
  const genBeforeValid = isNonNegInt(b.wireEpoch) && isNonNegInt(b.initLoadGen) && isPosInt(b.locSeq);
  const genAfterValid = isNonNegInt(a.wireEpoch) && isNonNegInt(a.initLoadGen) && isPosInt(a.locSeq);
  const generationFieldsValid = genBeforeValid && genAfterValid;
  if (!generationFieldsValid) blockers.push('generation-fields-invalid');
  const generationStable = generationFieldsValid &&
    b.wireEpoch === a.wireEpoch && b.initLoadGen === a.initLoadGen && b.locSeq === a.locSeq;

  const podStable = b.podId === a.podId && b.serverGeneration === a.serverGeneration;
  const connectionStable = generationStable && podStable;
  if (!connectionStable) blockers.push('connection-changed');

  // Realm binding: realmScene must be present and non-empty; realmId/realmEpoch
  // keys must exist (intro allows null values) and their values must agree.
  const rb = beforeRealm ?? {realmScene:false, realmId:false, realmEpoch:false};
  const ra = afterRealm ?? {realmScene:false, realmId:false, realmEpoch:false};
  const realmSceneBefore = typeof b.realmScene === 'string' && b.realmScene ? b.realmScene : null;
  const realmSceneAfter = typeof a.realmScene === 'string' && a.realmScene ? a.realmScene : null;
  const realmSceneValid = rb.realmScene === true && ra.realmScene === true &&
    realmSceneBefore !== null && realmSceneAfter !== null;
  const realmSceneStable = realmSceneValid && realmSceneBefore === realmSceneAfter;
  if (!realmSceneValid) blockers.push('realm-scene-missing');
  else if (!realmSceneStable) blockers.push('connection-changed');

  const realmKeysPresent = rb.realmId === true && ra.realmId === true && rb.realmEpoch === true && ra.realmEpoch === true;
  if (!realmKeysPresent) blockers.push('realm-binding-missing');
  // Values: null is legal in intro (no realm assigned); any non-null value must
  // be well-formed and equal across the window.
  const realmIdValid = (b.realmId === null || typeof b.realmId === 'string') &&
    (a.realmId === null || typeof a.realmId === 'string');
  const realmEpochValid = (b.realmEpoch === null || Number.isFinite(b.realmEpoch)) &&
    (a.realmEpoch === null || Number.isFinite(a.realmEpoch));
  const realmIdStable = realmIdValid && b.realmId === a.realmId;
  const realmEpochStable = realmEpochValid && b.realmEpoch === a.realmEpoch;
  if (realmKeysPresent && (!realmIdValid || !realmEpochValid)) blockers.push('realm-binding-invalid');
  if (realmKeysPresent && realmIdValid && realmEpochValid && (!realmIdStable || !realmEpochStable)) blockers.push('connection-changed');

  const actorPresentAlive = p.present === true && p.alive === true && pAfter.present === true && pAfter.alive === true;
  const actorIdValid = isPosInt(p.id) && isPosInt(pAfter.id);
  const actorValid = actorPresentAlive && actorIdValid;
  if (!actorValid) blockers.push('actor-invalid');
  const actorStable = actorValid && p.id === pAfter.id;
  if (actorValid && !actorStable) blockers.push('actor-changed');

  const sceneBeforeStr = typeof sceneBefore === 'string' && sceneBefore ? sceneBefore : null;
  const sceneAfterStr = typeof sceneAfter === 'string' && sceneAfter ? sceneAfter : null;
  const sceneStable = Boolean(sceneBeforeStr && sceneAfterStr && sceneBeforeStr === sceneAfterStr);
  if (!sceneStable) blockers.push('scene-changed');
  const sceneRealmConsistent = Boolean(sceneBeforeStr && sceneAfterStr && realmSceneBefore && realmSceneAfter &&
    sceneBeforeStr === realmSceneBefore && sceneAfterStr === realmSceneAfter);
  if (!sceneRealmConsistent) blockers.push('scene-realm-mismatch');

  const monoBefore = Number.isFinite(before.monoMs) ? before.monoMs : null;
  const monoAfter = Number.isFinite(after.monoMs) ? after.monoMs : null;
  const clockVerifiable = monoBefore !== null && monoAfter !== null;
  const clockAdvanced = clockVerifiable && monoAfter > monoBefore;
  if (!clockVerifiable) blockers.push('clock-unverified');
  else if (!clockAdvanced) blockers.push('clock-stale');

  const readWindowMs = clockAdvanced ? monoAfter - monoBefore : null;
  if (readWindowMs !== null && readWindowMs > maxWindowMs) blockers.push('read-window-stale');

  if (afterStatusRttMs > maxAgeMs) blockers.push('after-status-rtt-too-high');
  // After-status full age = RTT + post-status read tail (hostAfter + final
  // verifyUnity). This is a separate budget from the stand-age window.
  const afterStatusAgeUpperMs = afterStatusRttMs + readTailMs;
  if (afterStatusAgeUpperMs > maxAgeMs) blockers.push('after-status-age-too-high');
  // Reach data is the oldest part of the merged sample: bound its age from the
  // earliest stand read to the end of the core read. Forward cleanup is unknown
  // here; the outer reader extends both bounds and re-applies the complete
  // `output-age-too-high` and `after-status-age-too-high` gates.
  if (standAgeUpperMs > maxWindowMs) blockers.push('stand-window-stale');
  // Core-level output age upper bound (no forward cleanup yet).
  const outputAgeUpperMs = standAgeUpperMs;

  // Story fields must be valid non-negative integers / string arrays, never
  // merely "not null": undefined, NaN and negatives are rejected here.
  const kolValid = isNonNegInt(sb.kol) && isNonNegInt(sa.kol);
  const spitValid = isNonNegInt(sb.prisonSpit) && isNonNegInt(sa.prisonSpit);
  const escapedValid = isNonNegInt(sb.prisonEscaped) && isNonNegInt(sa.prisonEscaped);
  const guidePresent = sb.guidePresent === true && sa.guidePresent === true;
  const guideAuthoritative = sb.guideAuthoritative === true && sa.guideAuthoritative === true;
  const guideDoneValid = isStringArray(sb.guideDone) && isStringArray(sa.guideDone);
  if (!guidePresent) blockers.push('guide-done-missing');
  if (!guideAuthoritative) blockers.push('guide-done-not-authoritative');
  if (!guideDoneValid) blockers.push('guide-done-invalid');
  if (!kolValid) blockers.push('kol-missing');
  if (!spitValid) blockers.push('prison-spit-missing');
  if (!escapedValid) blockers.push('prison-escaped-missing');

  const storyFieldsPresent = guidePresent && guideAuthoritative && guideDoneValid && kolValid && spitValid && escapedValid;
  const storyStable = storyFieldsPresent ? (
    sb.kol === sa.kol && sb.prisonSpit === sa.prisonSpit && sb.prisonEscaped === sa.prisonEscaped &&
    JSON.stringify(sb.guideDone) === JSON.stringify(sa.guideDone)) : null;
  if (storyFieldsPresent && storyStable === false) blockers.push('story-changed-during-read');

  const requested = new Set(Array.isArray(targets) ? targets.filter(t => REACH_TARGETS.includes(t)) : REACH_TARGETS);
  const required = new Set(Array.isArray(requiredTargets) ? requiredTargets.filter(t => REACH_TARGETS.includes(t)) : []);
  for (const t of required) if (!requested.has(t)) blockers.push(`required-target-not-requested:${t}`);
  const reach = {};
  for (const target of REACH_TARGETS) {
    const state = convertStandReach(standByTarget?.[target]);
    reach[target] = {state, required: required.has(target)};
    if (required.has(target) && state === 'unavailable') blockers.push(`reach-${target}-unavailable`);
  }

  const usable = blockers.length === 0 && storyFieldsPresent;
  const state = usable ? {
    locId: sceneAfterStr,
    downstream: true,
    kol: sa.kol,
    spit: sa.prisonSpit,
    escaped: sa.prisonEscaped,
    guideDone: [...sa.guideDone],
  } : null;

  const sceneToken = createQaSceneToken({
    agentId: typeof afterAgentId === 'string' ? afterAgentId : '',
    connection: a,
    actor: pAfter.id,
    map: sceneAfterStr ?? '',
  });

  const partial = {
    authority: 'non-authoritative-client-projection',
    guidePresent,
    guideAuthoritative,
    guideStep: sa.guideStep ?? sb.guideStep ?? null,
    guideDoneBefore: isStringArray(sb.guideDone) ? [...sb.guideDone] : null,
    guideDoneAfter: isStringArray(sa.guideDone) ? [...sa.guideDone] : null,
    kolObserved: isNonNegInt(sb.kol) ? sb.kol : (isNonNegInt(sa.kol) ? sa.kol : null),
    prisonSpitObserved: isNonNegInt(sb.prisonSpit) ? sb.prisonSpit : (isNonNegInt(sa.prisonSpit) ? sa.prisonSpit : null),
    prisonEscapedObserved: isNonNegInt(sb.prisonEscaped) ? sb.prisonEscaped : (isNonNegInt(sa.prisonEscaped) ? sa.prisonEscaped : null),
  };

  return {
    usable,
    reason: usable ? null : `oracle-invalid:${blockers[0]}`,
    blockers,
    partial,
    state,
    reach,
    binding: {
      accountMatch, agentGenerationStable, connectionStable, actorStable, sceneStable, statusReady,
      generationFieldsValid, actorValid, sceneRealmConsistent, realmSceneValid, realmKeysPresent,
      clockVerifiable, clockAdvanced, guideAuthoritative, storyStable,
    },
    clock: {
      beforeMonoMs: monoBefore, afterMonoMs: monoAfter, readWindowMs,
      afterStatusRttMs, readTailMs, afterStatusAgeUpperMs, standAgeUpperMs,
      cleanupMs: 0, outputAgeUpperMs, maxAgeMs, maxWindowMs,
    },
    sceneToken,
    touchRequests: 0,
  };
}

/**
 * Extend a core-level story result with forward-cleanup time and re-apply the
 * two full age gates. `cleanupMs` is the host-monotonic duration from the core
 * read finishing to the outer reader actually returning (i.e. after
 * `withQaDiag` has released the forward). The after-status age
 * (`afterStatusRttMs + readTailMs + cleanupMs`) is gated against `maxAgeMs`,
 * while the stand/output age (`standAgeUpperMs + cleanupMs`) is gated against
 * `maxWindowMs`. Cleanup errors must be propagated by the caller, never
 * converted into a usable snapshot here.
 */
export function applyOutputAgeGate(result, {cleanupMs = 0,
  maxAgeMs = DEFAULT_MAX_AGE_MS, maxWindowMs = DEFAULT_MAX_WINDOW_MS} = {}) {
  if (!result || typeof result !== 'object') return result;
  const cleanup = Number.isFinite(cleanupMs) && cleanupMs >= 0 ? cleanupMs : 0;
  const clock = result.clock;
  const standAge = clock && Number.isFinite(clock.standAgeUpperMs) ? clock.standAgeUpperMs : null;
  const afterAge = clock && Number.isFinite(clock.afterStatusAgeUpperMs) ? clock.afterStatusAgeUpperMs : null;
  const afterStatusAgeUpperMs = afterAge === null ? null : afterAge + cleanup;
  const outputAgeUpperMs = standAge === null ? null : standAge + cleanup;
  const next = {
    ...result,
    clock: clock ? {...clock, cleanupMs: cleanup, afterStatusAgeUpperMs, outputAgeUpperMs} : clock,
  };
  const blockers = next.blockers ? [...next.blockers] : [];
  if (next.usable === true) {
    if (afterStatusAgeUpperMs === null || afterStatusAgeUpperMs > maxAgeMs) blockers.push('after-status-age-too-high');
    if (outputAgeUpperMs === null || outputAgeUpperMs > maxWindowMs) blockers.push('output-age-too-high');
    if (blockers.length !== next.blockers?.length) {
      next.usable = false;
      next.reason = `oracle-invalid:${blockers[0]}`;
      next.blockers = blockers;
      next.state = null;
    }
  }
  return next;
}

/**
 * Read one bound story snapshot through an injected `get` bridge (the QA HTTP
 * client already owns a forward). Re-checks Unity around reads; a status read
 * failure degrades to a not-ready snapshot so the caller receives an
 * `oracle-invalid` result instead of a device-level throw, while an ambiguous
 * scene agent remains `env-block`. `now` is injectable for offline timing tests.
 * @param {Object} opts
 * @returns {Promise<Object>} evaluated story oracle result
 */
export async function readQaStoryOracleCore({get, expectedOpenid, verifyUnity,
  requiredTargets = [], targets = REACH_TARGETS,
  maxAgeMs = DEFAULT_MAX_AGE_MS, maxWindowMs = DEFAULT_MAX_WINDOW_MS, now = () => performance.now()} = {}) {
  if (typeof get !== 'function' || !expectedOpenid || typeof verifyUnity !== 'function')
    throw new Error('env-block: qa story arguments invalid');
  if (!Array.isArray(requiredTargets) || requiredTargets.some(t => !REACH_TARGETS.includes(t)))
    throw new Error('env-block: qa story required targets invalid');
  if (!Array.isArray(targets) || targets.length === 0 || targets.some(t => !REACH_TARGETS.includes(t)))
    throw new Error('env-block: qa story targets invalid');
  const requested = new Set(targets);
  if (requiredTargets.some(t => !requested.has(t)))
    throw new Error('env-block: qa story required target not requested');
  const expectedTag = 'sha256:' + createHash('sha256').update(expectedOpenid).digest('hex').slice(0, 12);

  await verifyUnity();
  const hostBefore = await get('/__qa/host');
  const agentBefore = sceneAgent(hostBefore);
  if (!agentBefore) throw new Error('env-block: qa scene agent ambiguous');

  let before, beforeSnap, beforeRealm;
  try {
    const raw = await get('/__qa/status');
    before = projectQaStatus(raw);
    beforeSnap = extractQaStorySnapshot(raw);
    beforeRealm = extractQaRealmBinding(raw);
  } catch {
    before = {ok:false, reason:'status-unavailable'};
    beforeSnap = extractQaStorySnapshot(null);
    beforeRealm = {realmScene:false, realmId:false, realmEpoch:false};
  }

  const standStartMs = now();
  const standByTarget = {};
  for (const target of targets) {
    await verifyUnity();
    try { standByTarget[target] = await get('/__qa/stand?id=' + encodeURIComponent(target)); }
    catch { standByTarget[target] = null; }
  }

  await verifyUnity();
  let after, afterSnap, afterRealm, afterStatusRttMs;
  const afterStarted = now();
  try {
    const raw = await get('/__qa/status');
    afterStatusRttMs = Math.max(0, now() - afterStarted);
    after = projectQaStatus(raw);
    afterSnap = extractQaStorySnapshot(raw);
    afterRealm = extractQaRealmBinding(raw);
  } catch {
    afterStatusRttMs = 0;
    after = {ok:false, reason:'status-unavailable'};
    afterSnap = extractQaStorySnapshot(null);
    afterRealm = {realmScene:false, realmId:false, realmEpoch:false};
  }

  const hostAfter = await get('/__qa/host');
  const agentAfter = sceneAgent(hostAfter);
  await verifyUnity();
  const coreEndMs = now();
  const readTailMs = Math.max(0, coreEndMs - afterStarted) - afterStatusRttMs;
  const standAgeUpperMs = Math.max(0, coreEndMs - standStartMs);

  const result = evaluateQaStoryOracle({
    before, after, beforeSnap, afterSnap,
    beforeAgentId: agentBefore.agentId, afterAgentId: agentAfter?.agentId,
    expectedTag, standByTarget, requiredTargets, targets,
    beforeRealm, afterRealm, afterStatusRttMs, readTailMs, standAgeUpperMs, maxAgeMs, maxWindowMs,
  });
  if (result.clock) result.clock.coreEndMs = coreEndMs;
  return result;
}

/**
 * Read one bound story snapshot over a temporary QA forward. This is the device
 * entry point: it allocates/removes the forward via `withQaDiag` and delegates
 * to `readQaStoryOracleCore`. The forward is released before this function
 * returns, so the final `afterStatusAgeUpperMs` and `outputAgeUpperMs` include
 * cleanup. A slow cleanup that pushes the after-status age past `maxAgeMs` or
 * the stand/output age past `maxWindowMs` fails closed.
 * `touchRequests:0`; no input or state write.
 */
export async function readQaStoryOracle({adb, serial, expectedOpenid, verifyUnity, timeoutMs = 8000,
  requiredTargets = [], targets = REACH_TARGETS,
  maxAgeMs = DEFAULT_MAX_AGE_MS, maxWindowMs = DEFAULT_MAX_WINDOW_MS,
  now = () => performance.now(), runDiag = withQaDiag, qaChannel = null} = {}) {
  if (!adb || !serial || !expectedOpenid || typeof verifyUnity !== 'function' || typeof runDiag !== 'function' ||
      (qaChannel && typeof qaChannel.get !== 'function'))
    throw new Error('env-block: qa story arguments invalid');
  const coreResult = qaChannel
    ? await readQaStoryOracleCore({get: qaChannel.get, expectedOpenid, verifyUnity, requiredTargets, targets, maxAgeMs, maxWindowMs, now})
    : await runDiag({adb, serial, timeoutMs}, ({get}) =>
      readQaStoryOracleCore({get, expectedOpenid, verifyUnity, requiredTargets, targets, maxAgeMs, maxWindowMs, now}));
  // `runDiag` (withQaDiag) resolves only after forward cleanup. Forward-create
  // time is intentionally excluded: it precedes every read that feeds the sample.
  const cleanupMs = Math.max(0, now() - (coreResult?.clock?.coreEndMs ?? now()));
  return applyOutputAgeGate(coreResult, {cleanupMs, maxAgeMs, maxWindowMs});
}
