/**
 * Offline unit tests for prelude-oracle.mjs. Verifies that a start is only
 * "verified" with matching same-session scene, exposed zeroed story fields,
 * an intro seat and an observed handoff; failures fail closed. Pure in-memory
 * QA snapshots; no device or product I/O. Titles carry verification intent.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateStartOracle, startStatus, accountTag } from './prelude-oracle.mjs';

const openid = 'android-account-01';
// A fully-verified oracle input fixture; tests mutate copies to break one gate.
const good = () => evaluateStartOracle({
  qa: {
    status: {
      ok: true,
      host: { kind: 'hybrid-scene', hybrid: { host3dWorldReady: true } },
      connection: { hasServer: true, accountTag: accountTag(openid), realmId: null, realmScene: 'prison' },
      scene: { locId: 'prison' },
      player: { present: true },
      story: {
        kol: 0, prisonSpit: 0, prisonEscaped: 0,
        reach: { tattooist: 'reachable', prison_spit: 'reachable', exit_e: 'blocked' },
      },
      fieldsExposedByQaStatus: {
        hasLoc: true, hasKol: true, hasPrisonSpit: true, hasPrisonEscaped: true, hasReach: true, hasOpenid: true,
      },
    },
  },
  openid,
  handoffObserved: true,
  seated: true,
});

test('intro start requires same-session scene and story fields plus intro seat and handoff', () => {
  const oracle = good();
  assert.equal(oracle.verified, true);
  assert.equal(oracle.facts.realmId, null);
  assert.equal(startStatus(oracle), 'start-verified');
});

test('missing story fields cannot be treated as pass or zero state', () => {
  const base = good();
  const qa = {
    status: {
      ok: true,
      host: { kind: 'hybrid-scene', hybrid: { host3dWorldReady: true } },
      connection: { hasServer: true, accountTag: accountTag(openid), realmId: null, realmScene: 'prison' },
      scene: { locId: 'prison' },
      player: { present: true },
      fieldsExposedByQaStatus: {
        hasLoc: true, hasKol: false, hasPrisonSpit: false, hasPrisonEscaped: false, hasReach: false, hasOpenid: true,
      },
    },
  };
  const oracle = evaluateStartOracle({ qa, openid, handoffObserved: true, seated: true });
  assert.equal(oracle.sceneReady, true);
  assert.equal(oracle.storyStart, false);
  assert.equal(oracle.verified, false);
  assert.equal(startStatus(oracle), 'oracle-invalid');
  assert.equal(base.verified, true);
});

test('mismatched account or non-zero story counters fail closed', () => {
  const oracle = evaluateStartOracle({
    qa: {
      status: {
        ok: true,
        host: { kind: 'hybrid-scene', hybrid: { host3dWorldReady: true } },
        connection: { hasServer: true, accountTag: accountTag('other-account'), realmId: null, realmScene: 'prison' },
        scene: { locId: 'prison' },
        player: { present: true },
        story: {
          kol: 1, prisonSpit: 0, prisonEscaped: 0,
          reach: { tattooist: 'reachable', prison_spit: 'reachable', exit_e: 'blocked' },
        },
        fieldsExposedByQaStatus: {
          hasLoc: true, hasKol: true, hasPrisonSpit: true, hasPrisonEscaped: true, hasReach: true, hasOpenid: true,
        },
      },
    },
    openid,
    handoffObserved: true,
    seated: true,
  });
  assert.equal(oracle.sceneReady, false);
  assert.equal(oracle.verified, false);
  assert.notEqual(startStatus(oracle), 'start-verified');
});
