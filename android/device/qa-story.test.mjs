/**
 * Offline contract tests for qa-story.mjs (read-only story oracle adapter).
 *
 * Fixtures mirror the real product QA status/stand shape: connection carries
 * wireEpoch/initLoadGen/locSeq/realmScene, player carries present/alive/id, and
 * the authoritative guide is nested under `guide` with `flags.kol`. Each test
 * breaks one authority/binding/freshness rule to confirm the oracle fails
 * closed and never defaults a missing counter to zero or spreads an undefined
 * `guide.done`. The injected-bridge tests exercise the real read path (not just
 * the pure evaluator), including status/stand responses, timing, missing-field
 * and cleanup failure. No device, ADB or network is touched.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  evaluateQaStoryOracle, extractQaStorySnapshot, extractQaRealmBinding, convertStandReach,
  readQaStoryOracleCore, readQaStoryOracle, applyOutputAgeGate,
  REACH_TARGETS, DEFAULT_MAX_AGE_MS, DEFAULT_MAX_WINDOW_MS,
} from './qa-story.mjs';

const account = 'mobile-account-01';
const tag = `sha256:${createHash('sha256').update(account).digest('hex').slice(0,12)}`;

// Real product status shape (before projection).
function rawStatus(mono = 100, overrides = {}) {
  return {
    ok: true,
    monoMs: mono,
    timestampMs: 1700000000000,
    host: {kind:'hybrid-scene', hybrid:{mode:'online', host3dWorldReady:true}},
    connection: {
      hasServer:true, remote:true, openid:account, accountTag:undefined,
      realmScene:'prison', realmId:null, realmEpoch:null,
      wireEpoch:4, initLoadGen:7, locSeq:9, podId:'pod-1', serverGeneration:'gen-1',
      routeReady:true, helloReceived:true, awaitingInit:false,
    },
    scene: {locId:'prison', locKind:'prison'},
    player: {present:true, alive:true, id:12, grounded:true, x:25, y:8.4, z:23},
    guide: {authoritative:true, source:'seat', step:null, done:[], flags:{kol:0}},
    player: {present:true, alive:true, id:12, stats:{prison_spit:0, prison_escaped:0}, x:25, y:8.4, z:23},
    ...overrides,
  };
}

// The projected status that projectQaStatus would emit for the raw above.
function projectedStatus(mono = 100, overrides = {}) {
  const base = {
    ok: true,
    monoMs: mono,
    host: {kind:'hybrid-scene', hybrid:{host3dWorldReady:true}},
    connection: {
      accountTag: tag, hasServer:true, routeReady:true, helloReceived:true, awaitingInit:false,
      realmScene:'prison', realmId:null, realmEpoch:null, wireEpoch:4, initLoadGen:7, locSeq:9,
      podId:'pod-1', serverGeneration:'gen-1',
    },
    scene: {locId:'prison'},
    player: {present:true, alive:true, id:12, x:25, y:8.4, z:23},
  };
  return {...base, ...overrides};
}

function rawGuideSnap(overrides = {}) {
  const raw = rawStatus(100, {});
  if (overrides.guide !== undefined) raw.guide = overrides.guide;
  if (overrides.player !== undefined) raw.player = overrides.player;
  return extractQaStorySnapshot(raw);
}

function stand(state) {
  if (state === 'reachable') return {ok:true, found:true, tpCheck:{canInteract:true, blockReason:null}};
  if (state === 'blocked') return {ok:true, found:true, tpCheck:{canInteract:false, blockReason:'too-far'}};
  if (state === 'missing') return {ok:true, found:false, reason:'target_not_found'};
  return {ok:false, reason:'not_in_scene'};
}

function rawHost(agentId = 'agent-1') {
  return {ok:true, agents:[{hostKind:'hybrid-scene', agentId, ageMs:10}]};
}

function realmBinding() {
  return {realmScene:true, realmId:true, realmEpoch:true};
}

const readyArgs = (overrides = {}) => ({
  before: projectedStatus(100),
  after: projectedStatus(200),
  beforeSnap: rawGuideSnap(),
  afterSnap: rawGuideSnap(),
  beforeAgentId: 'agent-1',
  afterAgentId: 'agent-1',
  expectedTag: tag,
  standByTarget: {tattooist: stand('reachable'), prison_spit: stand('reachable'), exit_e: stand('blocked')},
  requiredTargets: [],
  targets: REACH_TARGETS,
  beforeRealm: realmBinding(),
  afterRealm: realmBinding(),
  afterStatusRttMs: 7,
  readTailMs: 3,
  standAgeUpperMs: 9,
  ...overrides,
});

// ---------------- pure evaluator tests ----------------

test('complete authoritative fields yield a usable bound story snapshot', () => {
  const r = evaluateQaStoryOracle(readyArgs());
  assert.equal(r.usable, true);
  assert.equal(r.reason, null);
  assert.deepEqual(r.state, {locId:'prison', downstream:true, kol:0, spit:0, escaped:0, guideDone:[]});
  assert.deepEqual(r.reach.tattooist, {state:'reachable', required:false});
  assert.equal(r.reach.exit_e.state, 'blocked');
  assert.match(r.sceneToken, /^[a-f0-9]{32}$/);
  assert.equal(r.touchRequests, 0);
});

test('undefined, NaN and negative counters are oracle-invalid, never just !== null', () => {
  for (const bad of [undefined, NaN, -1, 1.5, '1']) {
    const beforeSnap = {...rawGuideSnap(), kol: bad};
    const r = evaluateQaStoryOracle(readyArgs({beforeSnap}));
    assert.equal(r.usable, false, `kol=${String(bad)} should fail`);
    assert.ok(r.blockers.includes('kol-missing'), `kol=${String(bad)} blocker`);
    assert.equal(r.state, null);
  }
  for (const bad of [undefined, NaN, -1]) {
    const beforeSnap = {...rawGuideSnap(), prisonSpit: bad};
    assert.ok(evaluateQaStoryOracle(readyArgs({beforeSnap})).blockers.includes('prison-spit-missing'));
  }
  for (const bad of [undefined, NaN, -1]) {
    const beforeSnap = {...rawGuideSnap(), prisonEscaped: bad};
    assert.ok(evaluateQaStoryOracle(readyArgs({beforeSnap})).blockers.includes('prison-escaped-missing'));
  }
});

test('directly passing an incomplete snapshot must fail closed, never usable', () => {
  const incomplete = {guidePresent:false, guideAuthoritative:false, guideDone:null, kol:null, prisonSpit:null, prisonEscaped:null};
  const r = evaluateQaStoryOracle(readyArgs({beforeSnap: incomplete}));
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('guide-done-missing'));
  assert.ok(r.blockers.includes('kol-missing'));
  assert.equal(r.state, null);
});

test('guideDone present as undefined blocks usability and is never spread', () => {
  const noDone = rawGuideSnap({guide:{authoritative:true, source:'seat', done:undefined, flags:{kol:0}}});
  const r = evaluateQaStoryOracle(readyArgs({beforeSnap: noDone, afterSnap: noDone}));
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('guide-done-invalid'));
  assert.equal(r.state, null);
});

test('non-authoritative guide.done is oracle-invalid, never treated as empty', () => {
  const notAuth = rawGuideSnap({guide:{authoritative:false, source:'profile', done:[], flags:{kol:0}}});
  const r = evaluateQaStoryOracle(readyArgs({beforeSnap: notAuth, afterSnap: notAuth}));
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('guide-done-not-authoritative'));
});

test('required generation fields must exist and be valid; undefined never equals undefined', () => {
  const missingWire = readyArgs();
  missingWire.before.connection.wireEpoch = undefined;
  missingWire.after.connection.wireEpoch = undefined;
  const r = evaluateQaStoryOracle(missingWire);
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('generation-fields-invalid'));

  const missingLoc = readyArgs();
  missingLoc.before.connection.locSeq = undefined;
  missingLoc.after.connection.locSeq = undefined;
  assert.ok(evaluateQaStoryOracle(missingLoc).blockers.includes('generation-fields-invalid'));

  const zeroLoc = readyArgs();
  zeroLoc.before.connection.locSeq = 0;
  zeroLoc.after.connection.locSeq = 0;
  assert.ok(evaluateQaStoryOracle(zeroLoc).blockers.includes('generation-fields-invalid'));
});

test('realm binding keys must exist; missing key fails, null value with key present is legal', () => {
  const missingId = readyArgs();
  missingId.beforeRealm = {realmScene:true, realmId:false, realmEpoch:true};
  missingId.afterRealm = {realmScene:true, realmId:false, realmEpoch:true};
  const r = evaluateQaStoryOracle(missingId);
  assert.ok(r.blockers.includes('realm-binding-missing'));

  // Null realmId/realmEpoch with keys present is legal in intro (no realm).
  const nullRealm = readyArgs();
  assert.equal(evaluateQaStoryOracle(nullRealm).usable, true);

  // A changed realmId (both keys present, non-null) fails connection-changed.
  const changed = readyArgs();
  changed.before.connection.realmId = 'r1';
  changed.after.connection.realmId = 'r2';
  assert.ok(evaluateQaStoryOracle(changed).blockers.includes('connection-changed'));
});

test('realmScene must be present and match scene.locId on both reads', () => {
  const missingScene = readyArgs();
  missingScene.beforeRealm = {realmScene:false, realmId:true, realmEpoch:true};
  missingScene.afterRealm = {realmScene:true, realmId:true, realmEpoch:true};
  assert.ok(evaluateQaStoryOracle(missingScene).blockers.includes('realm-scene-missing'));

  const mismatch = readyArgs();
  mismatch.before.connection.realmScene = 'motel';
  assert.ok(evaluateQaStoryOracle(mismatch).blockers.includes('scene-realm-mismatch'));
});

test('account, agent, connection, scene or actor change fails closed', () => {
  assert.ok(evaluateQaStoryOracle(readyArgs({expectedTag:'sha256:other'})).blockers.includes('account-mismatch'));
  assert.ok(evaluateQaStoryOracle(readyArgs({afterAgentId:'agent-2'})).blockers.includes('agent-generation-unverified'));

  const connChange = readyArgs(); connChange.after.connection.wireEpoch = 5;
  assert.ok(evaluateQaStoryOracle(connChange).blockers.includes('connection-changed'));

  const sceneChange = readyArgs(); sceneChange.after.scene.locId = 'motel';
  assert.ok(evaluateQaStoryOracle(sceneChange).blockers.includes('scene-changed'));

  const actorChange = readyArgs(); actorChange.after.player.id = 13;
  assert.ok(evaluateQaStoryOracle(actorChange).blockers.includes('actor-changed'));
});

test('actor must be present and alive in both reads', () => {
  const notPresent = readyArgs(); notPresent.before.player.present = false;
  assert.ok(evaluateQaStoryOracle(notPresent).blockers.includes('actor-invalid'));

  const notAlive = readyArgs(); notAlive.after.player.alive = false;
  assert.ok(evaluateQaStoryOracle(notAlive).blockers.includes('actor-invalid'));

  const missingPresent = readyArgs(); delete missingPresent.before.player.present;
  assert.ok(evaluateQaStoryOracle(missingPresent).blockers.includes('actor-invalid'));
});

test('stalled or missing device clock fails closed', () => {
  const stale = readyArgs({after: projectedStatus(100)});
  assert.ok(evaluateQaStoryOracle(stale).blockers.includes('clock-stale'));

  const missing = readyArgs({before: projectedStatus(100, {monoMs: undefined}), after: projectedStatus(200, {monoMs: undefined})});
  assert.ok(evaluateQaStoryOracle(missing).blockers.includes('clock-unverified'));
});

test('after-status transit age, stand window and read window are bounded and recorded', () => {
  const rtt = evaluateQaStoryOracle(readyArgs({afterStatusRttMs: DEFAULT_MAX_AGE_MS + 1}));
  assert.equal(rtt.usable, false);
  assert.ok(rtt.blockers.includes('after-status-rtt-too-high'));

  const staleWindow = readyArgs({after: projectedStatus(100 + DEFAULT_MAX_WINDOW_MS + 1)});
  assert.ok(evaluateQaStoryOracle(staleWindow).blockers.includes('read-window-stale'));

  const staleStand = evaluateQaStoryOracle(readyArgs({standAgeUpperMs: DEFAULT_MAX_WINDOW_MS + 1}));
  assert.equal(staleStand.usable, false);
  assert.ok(staleStand.blockers.includes('stand-window-stale'));

  // readTailMs is a separate budget: RTT itself is under maxAgeMs, but
  // RTT + readTailMs exceeds it and must fail on the after-status full age.
  const staleAfter = evaluateQaStoryOracle(readyArgs({
    afterStatusRttMs: DEFAULT_MAX_AGE_MS - 10,
    readTailMs: 20,
    standAgeUpperMs: 9,
  }));
  assert.equal(staleAfter.usable, false);
  assert.ok(staleAfter.blockers.includes('after-status-age-too-high'));
  assert.equal(staleAfter.clock.afterStatusAgeUpperMs, DEFAULT_MAX_AGE_MS + 10);

  const ok = evaluateQaStoryOracle(readyArgs({afterStatusRttMs: 5, readTailMs: 4, standAgeUpperMs: 9}));
  assert.equal(ok.usable, true);
  assert.equal(ok.clock.afterStatusRttMs, 5);
  assert.equal(ok.clock.readTailMs, 4);
  assert.equal(ok.clock.afterStatusAgeUpperMs, 9);
  assert.equal(ok.clock.standAgeUpperMs, 9);
  assert.equal(ok.clock.outputAgeUpperMs, 9); // core bound excludes forward cleanup
  assert.equal(ok.clock.maxAgeMs, DEFAULT_MAX_AGE_MS);
  assert.equal(ok.clock.maxWindowMs, DEFAULT_MAX_WINDOW_MS);
});

test('story state changing during the read window fails closed', () => {
  const changed = rawGuideSnap({guide:{authoritative:true, source:'seat', done:['prison_talk'], flags:{kol:1}}, player:{stats:{prison_spit:0, prison_escaped:0}}});
  const r = evaluateQaStoryOracle(readyArgs({afterSnap: changed}));
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('story-changed-during-read'));
});

test('convertStandReach maps the product stand payload strictly', () => {
  assert.equal(convertStandReach(stand('reachable')), 'reachable');
  assert.equal(convertStandReach(stand('blocked')), 'blocked');
  assert.equal(convertStandReach(stand('missing')), 'missing');
  assert.equal(convertStandReach(stand('unavailable')), 'unavailable');
  assert.equal(convertStandReach(null), 'unavailable');
  assert.equal(convertStandReach({ok:true, found:true, tpCheck:{canInteract:undefined}}), 'unavailable');
});

test('required reach target unavailable blocks; optional unavailable is only reported', () => {
  const required = readyArgs({requiredTargets:['tattooist'], standByTarget:{tattooist: stand('unavailable')}});
  assert.ok(evaluateQaStoryOracle(required).blockers.includes('reach-tattooist-unavailable'));
  assert.equal(evaluateQaStoryOracle(required).usable, false);

  const optional = readyArgs({requiredTargets:[], standByTarget:{tattooist: stand('unavailable')}});
  assert.equal(evaluateQaStoryOracle(optional).usable, true);
  assert.equal(evaluateQaStoryOracle(optional).reach.tattooist.state, 'unavailable');
});

test('a required target must belong to the requested target set', () => {
  const r = evaluateQaStoryOracle(readyArgs({requiredTargets:['tattooist'], targets:['prison_spit']}));
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('required-target-not-requested:tattooist'));
});

test('REACH_TARGETS is the frozen known target set', () => {
  assert.deepEqual(REACH_TARGETS, ['tattooist', 'prison_spit', 'exit_e']);
});

// ---------------- injected-bridge read path tests ----------------

function makeBridge(overrides = {}) {
  const calls = [];
  const get = async (route) => {
    calls.push(route);
    if (route === '/__qa/host') return rawHost(Object.prototype.hasOwnProperty.call(overrides, 'hostAgentId') ? overrides.hostAgentId : 'agent-1');
    if (route === '/__qa/status') {
      const mono = calls.filter(r => r === '/__qa/status').length === 1 ? (overrides.monoBefore ?? 100) : (overrides.monoAfter ?? 200);
      return overrides.status ? overrides.status(mono) : rawStatus(mono);
    }
    if (route.startsWith('/__qa/stand?')) {
      const target = route.split('id=')[1];
      return overrides.stand ? overrides.stand(target) : stand('reachable');
    }
    throw new Error('unknown route');
  };
  return {get, calls, verifyUnity: overrides.verifyUnity ?? (async () => {})};
}

test('read path returns usable on real-shaped status and stand responses', async () => {
  const {get, calls, verifyUnity} = makeBridge();
  const r = await readQaStoryOracleCore({get, verifyUnity, expectedOpenid: account});
  assert.equal(r.usable, true);
  assert.equal(r.state.locId, 'prison');
  assert.deepEqual(calls.filter(c => c.startsWith('/__qa/stand')).sort(),
    REACH_TARGETS.map(t => `/__qa/stand?id=${t}`).sort());
});

test('read path fails closed on status without guide/stats fields (real APK shape)', async () => {
  const {get, verifyUnity} = makeBridge({status: (mono) => {
    const s = rawStatus(mono);
    delete s.guide;
    s.player = {present:true, alive:true, id:12, x:25, y:8.4, z:23};
    return s;
  }});
  const r = await readQaStoryOracleCore({get, verifyUnity, expectedOpenid: account});
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('guide-done-missing'));
  assert.ok(r.blockers.includes('kol-missing'));
});

test('core read path records after-status RTT, read tail and stand-age upper bound', async () => {
  let t = 0;
  const now = () => t;
  const {get, verifyUnity} = makeBridge({
    status: (mono) => {
      // before status costs 3ms, after status costs 8ms of host time.
      t += mono === 100 ? 3 : 8;
      return rawStatus(mono);
    },
  });
  const r = await readQaStoryOracleCore({get, verifyUnity, expectedOpenid: account, now});
  assert.equal(r.usable, true);
  assert.equal(r.clock.afterStatusRttMs, 8);
  assert.ok(r.clock.readTailMs >= 0);
  // core-level output age is the stand-age upper bound, not RTT + tail.
  assert.equal(r.clock.standAgeUpperMs, r.clock.outputAgeUpperMs);
  assert.ok(r.clock.standAgeUpperMs >= r.clock.afterStatusRttMs);
});

test('read path propagates a foreground loss from verifyUnity', async () => {
  const {get, verifyUnity} = makeBridge();
  let calls = 0;
  const failForeground = async () => { if (++calls >= 2) throw new Error('unity-foreground-changed'); };
  await assert.rejects(readQaStoryOracleCore({get, verifyUnity: failForeground, expectedOpenid: account}), /unity-foreground-changed/);
});

test('read path rejects an ambiguous or missing scene agent', async () => {
  const noAgent = makeBridge({hostAgentId: null}).get;
  await assert.rejects(readQaStoryOracleCore({get: noAgent, verifyUnity: async () => {}, expectedOpenid: account}), /scene agent ambiguous/);
});

test('read path fails closed when a stand read throws (unavailable)', async () => {
  const {get, verifyUnity} = makeBridge({stand: (target) => { throw new Error('stand-failed'); }});
  const r = await readQaStoryOracleCore({get, verifyUnity, expectedOpenid: account, requiredTargets:['tattooist']});
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('reach-tattooist-unavailable'));
});



// ---------------- complete output-age gate (cleanup + host delay) ----------------

test('applyOutputAgeGate gates the after-status full age and the stand/output age separately', () => {
  // Output-only trip: after-status age is small enough to absorb the cleanup,
  // while stand/output age exceeds maxWindowMs.
  const outputCore = evaluateQaStoryOracle(readyArgs({standAgeUpperMs: 4000, afterStatusRttMs: 50, readTailMs: 50}));
  assert.equal(outputCore.usable, true);
  assert.equal(outputCore.clock.afterStatusAgeUpperMs, 100);
  const outputBlocked = applyOutputAgeGate(outputCore, {cleanupMs: DEFAULT_MAX_WINDOW_MS - 4000 + 1, maxAgeMs: DEFAULT_MAX_AGE_MS, maxWindowMs: DEFAULT_MAX_WINDOW_MS});
  assert.equal(outputBlocked.usable, false);
  assert.ok(outputBlocked.blockers.includes('output-age-too-high'));
  assert.ok(!outputBlocked.blockers.includes('after-status-age-too-high'));
  assert.equal(outputBlocked.state, null);
  assert.equal(outputBlocked.clock.outputAgeUpperMs, DEFAULT_MAX_WINDOW_MS + 1);
  assert.equal(outputBlocked.clock.afterStatusAgeUpperMs, DEFAULT_MAX_WINDOW_MS - 4000 + 1 + 100);

  // After-status-only trip: stand/output age has headroom, while the
  // after-status full age exceeds maxAgeMs.
  const afterCore = evaluateQaStoryOracle(readyArgs({standAgeUpperMs: 4000, afterStatusRttMs: 1000, readTailMs: 100}));
  assert.equal(afterCore.usable, true);
  assert.equal(afterCore.clock.afterStatusAgeUpperMs, 1100);
  const afterBlocked = applyOutputAgeGate(afterCore, {cleanupMs: DEFAULT_MAX_AGE_MS - 1100 + 1, maxAgeMs: DEFAULT_MAX_AGE_MS, maxWindowMs: DEFAULT_MAX_WINDOW_MS});
  assert.equal(afterBlocked.usable, false);
  assert.ok(afterBlocked.blockers.includes('after-status-age-too-high'));
  assert.ok(!afterBlocked.blockers.includes('output-age-too-high'));
  assert.equal(afterBlocked.state, null);
  assert.equal(afterBlocked.clock.afterStatusAgeUpperMs, DEFAULT_MAX_AGE_MS + 1);

  // Both budgets trip together on the afterCore.
  const both = applyOutputAgeGate(afterCore, {cleanupMs: DEFAULT_MAX_WINDOW_MS + 1, maxAgeMs: DEFAULT_MAX_AGE_MS, maxWindowMs: DEFAULT_MAX_WINDOW_MS});
  assert.equal(both.usable, false);
  assert.ok(both.blockers.includes('after-status-age-too-high'));
  assert.ok(both.blockers.includes('output-age-too-high'));
  assert.equal(both.state, null);

  const ok = applyOutputAgeGate(outputCore, {cleanupMs: 100, maxAgeMs: DEFAULT_MAX_AGE_MS, maxWindowMs: DEFAULT_MAX_WINDOW_MS});
  assert.equal(ok.usable, true);
  assert.equal(ok.clock.afterStatusAgeUpperMs, 200);
  assert.equal(ok.clock.outputAgeUpperMs, 4100);
});

test('core read path fails closed when the post-status host read is slow (host delay)', async () => {
  let t = 0;
  const now = () => t;
  let statusCalls = 0;
  let hostCalls = 0;
  const get = async (route) => {
    if (route === '/__qa/host') {
      hostCalls++;
      if (hostCalls === 2) t += DEFAULT_MAX_WINDOW_MS + 1000;
      return rawHost('agent-1');
    }
    if (route === '/__qa/status') {
      statusCalls++;
      return rawStatus(statusCalls === 1 ? 100 : 200);
    }
    if (route.startsWith('/__qa/stand?')) return stand('reachable');
    throw new Error('unknown route');
  };
  const r = await readQaStoryOracleCore({get, verifyUnity: async () => {}, expectedOpenid: account, now});
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('stand-window-stale'));
  assert.ok(r.clock.standAgeUpperMs > DEFAULT_MAX_WINDOW_MS);
});

test('core read path fails closed when the final verifyUnity stalls past the window', async () => {
  let t = 0;
  const now = () => t;
  const {get} = makeBridge();
  let calls = 0;
  const verifyUnity = async () => { if (++calls === 6) t += DEFAULT_MAX_WINDOW_MS + 1000; };
  const r = await readQaStoryOracleCore({get, verifyUnity, expectedOpenid: account, now});
  assert.equal(r.usable, false);
  assert.ok(r.blockers.includes('stand-window-stale'));
  assert.ok(r.clock.standAgeUpperMs > DEFAULT_MAX_WINDOW_MS);
});

// ---------------- outer injected-bridge (forward cleanup) tests ----------------

test('outer read path includes forward cleanup in both full age bounds', async () => {
  let t = 0;
  const now = () => t;
  const {get} = makeBridge();
  const runDiag = async (_opts, fn) => {
    const core = await fn({get});
    t += 100;
    return core;
  };
  const r = await readQaStoryOracle({adb:'adb', serial:'serial', expectedOpenid: account, verifyUnity: async () => {}, now, runDiag});
  assert.equal(r.usable, true);
  assert.equal(r.clock.cleanupMs, 100);
  assert.equal(r.clock.afterStatusAgeUpperMs, r.clock.afterStatusRttMs + r.clock.readTailMs + 100);
  assert.equal(r.clock.outputAgeUpperMs, r.clock.standAgeUpperMs + 100);
});

test('outer read path gates after-status age and stand/output age, including simultaneously', async () => {
  // Build a core result with a chosen stand/output and after-status age, then
  // drive the outer reader through an injected runDiag bridge whose cleanup
  // advances the host clock. This exercises the real outer path (now + cleanup
  // + applyOutputAgeGate), not just the pure gate helper.
  function coreWithAges(standAge, afterRtt, afterTail) {
    const core = evaluateQaStoryOracle(readyArgs({
      standAgeUpperMs: standAge,
      afterStatusRttMs: afterRtt,
      readTailMs: afterTail,
    }));
    assert.equal(core.usable, true);
    core.clock.coreEndMs = 0;
    return core;
  }
  const run = async (core, cleanup) => {
    let t = 0;
    const now = () => t;
    const runDiag = async () => { t = cleanup; return core; };
    return readQaStoryOracle({adb:'adb', serial:'serial', expectedOpenid: account, verifyUnity: async () => {}, now, runDiag});
  };

  // After-status age only: afterAge=1100, stand/output has plenty of headroom.
  const afterOnly = await run(coreWithAges(100, 1000, 100), DEFAULT_MAX_AGE_MS - 1100 + 1);
  assert.equal(afterOnly.usable, false);
  assert.ok(afterOnly.blockers.includes('after-status-age-too-high'));
  assert.ok(!afterOnly.blockers.includes('output-age-too-high'));
  assert.equal(afterOnly.state, null);
  assert.equal(afterOnly.clock.afterStatusAgeUpperMs, DEFAULT_MAX_AGE_MS + 1);

  // Stand/output age only: afterAge=100, stand/output has headroom up to 5000.
  const outputOnly = await run(coreWithAges(4000, 50, 50), DEFAULT_MAX_WINDOW_MS - 4000 + 1);
  assert.equal(outputOnly.usable, false);
  assert.ok(outputOnly.blockers.includes('output-age-too-high'));
  assert.ok(!outputOnly.blockers.includes('after-status-age-too-high'));
  assert.equal(outputOnly.state, null);
  assert.equal(outputOnly.clock.outputAgeUpperMs, DEFAULT_MAX_WINDOW_MS + 1);

  // Both budgets trip together.
  const both = await run(coreWithAges(4000, 1000, 100), DEFAULT_MAX_WINDOW_MS + 1);
  assert.equal(both.usable, false);
  assert.ok(both.blockers.includes('after-status-age-too-high'));
  assert.ok(both.blockers.includes('output-age-too-high'));
  assert.equal(both.state, null);
});

test('outer read path propagates a forward cleanup failure instead of returning usable', async () => {
  const {get} = makeBridge();
  const runDiag = async (_opts, fn) => {
    await fn({get});
    throw new Error('env-block: qa diagnostic cleanup unverified');
  };
  await assert.rejects(
    readQaStoryOracle({adb:'adb', serial:'serial', expectedOpenid: account, verifyUnity: async () => {}, runDiag}),
    /cleanup unverified/
  );
});
