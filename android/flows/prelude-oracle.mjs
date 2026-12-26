/**
 * Read-only oracle for the Android intro/prison start state. Layer: flows,
 * consumed by specs to decide whether the same-run QA scene and story are a
 * valid zeroed prison start. I/O: pure transformation of a QA snapshot plus an
 * openid hash; no product state, storage or connection is mutated. Missing or
 * unverified fields fail closed rather than being read as a valid start.
 */
import { createHash } from 'node:crypto';

const START_REACH = new Set(['reachable','blocked','missing','unavailable']);
const TARGETS = ['tattooist','prison_spit','exit_e'];

/**
 * Derive a short, stable comparison tag from `openid` (sha256, first 12 hex
 * chars, prefixed `sha256:`). Used to compare the QA connection's account tag
 * without carrying the raw openid in reports; pure, no I/O.
 */
export function accountTag(openid) {
  return `sha256:${createHash('sha256').update(String(openid)).digest('hex').slice(0,12)}`;
}

/**
 * Decide whether the intro start is fully verified from a QA snapshot.
 * `handoffObserved` and `seated` are caller-supplied facts from outside the QA
 * bridge; the snapshot must independently show a ready prison scene, a
 * matching account tag (see accountTag), exposed story fields and zeroed
 * kol/spit/escaped with a valid reach set. Returns facts plus booleans
 * (sceneReady, storyExposed, storyStart, verified) and a `missing` reason list.
 * Pure: no reads/writes; absent fields fail closed (never a free pass).
 */
export function evaluateStartOracle({qa, openid, handoffObserved=false, seated=false}) {
  const status = qa?.status;
  const fields = status?.fieldsExposedByQaStatus ?? {};
  const story = status?.story ?? null;
  const connection = status?.connection ?? {};
  const scene = status?.scene ?? null;
  const host = status?.host ?? null;
  const expectedTag = accountTag(openid);
  const facts = {
    hostKind: host?.kind ?? null,
    host3dWorldReady: host?.hybrid?.host3dWorldReady === true,
    hasServer: connection.hasServer === true,
    accountMatches: connection.accountTag === expectedTag,
    realmId: connection.realmId ?? null,
    realmScene: connection.realmScene ?? null,
    locId: scene?.locId ?? null,
    playerPresent: status?.player?.present === true,
  };
  const sceneReady = facts.hostKind==='hybrid-scene' && facts.host3dWorldReady &&
    facts.hasServer && facts.accountMatches && facts.realmScene==='prison' &&
    facts.locId==='prison' && facts.playerPresent;
  const storyExposed = fields.hasKol===true && fields.hasPrisonSpit===true &&
    fields.hasPrisonEscaped===true && fields.hasReach===true;
  const reach = story?.reach && TARGETS.every(id => START_REACH.has(story.reach[id]))
    ? story.reach : null;
  const storyStart = storyExposed && story?.kol===0 && story?.prisonSpit===0 &&
    story?.prisonEscaped===0 && reach !== null;
  const verified = handoffObserved && seated===true && sceneReady && storyStart;
  const missing = [];
  if (!handoffObserved) missing.push('handoff-not-observed');
  if (seated !== true) missing.push('intro-seat-not-confirmed');
  if (!sceneReady) missing.push('scene-not-ready');
  if (!storyExposed) missing.push('story-fields-not-exposed');
  else if (!storyStart) missing.push('story-start-not-zero');
  return {facts, expectedTag, sceneReady, storyExposed, storyStart, verified, missing};
}

/**
 * Collapse an oracle verdict into a coarse status for reporting. Returns
 * `start-verified` only when fully verified; `oracle-invalid` when the QA
 * scene is ready but story/handoff evidence is insufficient (a real defect in
 * the observed state, not a pending poll); otherwise `handoff-pending`.
 * Pure classification; does not drive any wait or retry.
 */
export function startStatus(oracle) {
  if (oracle.verified) return 'start-verified';
  if (oracle.sceneReady) return 'oracle-invalid';
  return 'handoff-pending';
}
