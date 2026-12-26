import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pickOpenAreaPoints, pickDryLandPoints, pickInlandAnchorFromEntities, evaluateOpenAreaLanding, runOpenAreaTp, runDryLandTp} from './open-area-tp.mjs';

const status = (overrides = {}) => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
  x: 100, y: 2, z: 100, grounded: true, swimming: false, inVehicle: false, speed: 0, ...overrides}});
const entities = {
  ok: true,
  interactables: [{id: 'exit_west', enabled: true, hidden: false, x: 100, y: 2, z: 110, radius: 2.5, dist2d: 10}],
  containers: [],
  vehicles: [{id: 'v1', x: 112, y: 2, z: 100, destroyed: false, dist2d: 12}],
};

test('pickOpenAreaPoints prepends a dry origin that carries y before radial rings', () => {
  const pts = pickOpenAreaPoints({
    status: status({x: 500, z: 252, swimming: true, y: -1.2}),
    entities, origin: {x: 100, y: 0.15, z: 100}, rings: [10], directions: 8,
  });
  assert.equal(pts[0].x, 100);
  assert.equal(pts[0].z, 100);
  assert.equal(pts[0].y, 0.15);
  assert.equal(pts[0].ring, 0);
});

test('pickOpenAreaPoints can ring around a dry origin instead of the live swimming player', () => {
  const pts = pickOpenAreaPoints({
    status: status({x: 500, z: 252, swimming: true, y: -1.2}),
    entities, origin: {x: 100, z: 100}, rings: [10], directions: 8,
  });
  assert.ok(pts.length > 0);
  assert.ok(pts.every(p => Math.hypot(p.x - 100, p.z - 100) < 12));
  assert.ok(pts.every(p => Math.hypot(p.x - 500, p.z - 252) > 200));
});

test('pickOpenAreaPoints scores radial candidates by live entity clearance', () => {
  const pts = pickOpenAreaPoints({status: status(), entities, rings: [10, 16], directions: 8});
  assert.ok(pts.length > 0);
  // Candidate near -X (opposite the exit/vehicle side) should beat points toward obstacles.
  const best = pts[0];
  assert.ok(best.margin > 0);
  assert.ok(best.x < 100 || best.z < 100);
  assert.ok(pts.every(p => Number.isFinite(p.x) && Number.isFinite(p.z)));
});

test('evaluateOpenAreaLanding rejects vehicle/swimming and enforces nearestFree snap bound', () => {
  const point = {x: 110, z: 100};
  assert.equal(evaluateOpenAreaLanding({status: status({x: 111, z: 100}), point}).ok, true);
  assert.ok(evaluateOpenAreaLanding({status: status({inVehicle: true}), point}).reasons.includes('player-in-vehicle'));
  assert.ok(evaluateOpenAreaLanding({status: status({swimming: true}), point}).reasons.includes('player-swimming'));
  assert.ok(evaluateOpenAreaLanding({status: status({speed: 0.6}), point}).reasons.includes('player-not-settled'));
  assert.ok(evaluateOpenAreaLanding({status: status({x: 300, z: 300}), point}).reasons.includes('landing-far-from-requested-area'));
});

test('runOpenAreaTp without origin skips the spawn cell and uses street rings', async () => {
  const calls = [];
  let landed = {x: 100, y: 2, z: 100};
  const out = await runOpenAreaTp({
    readStatus: async () => status(landed),
    readEntities: async () => entities,
    teleport: async point => { calls.push(point); landed = {x: point.x, y: 2, z: point.z}; return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    readDom: async () => ({ok: true}),
    expectedScene: 'roam', maxAttempts: 3, landTimeoutMs: 50, pollMs: 1, sleep: async () => {},
  });
  assert.equal(out.ok, true);
  assert.ok(calls.length >= 1);
  assert.ok(Math.hypot(calls[0].x - 100, calls[0].z - 100) > 12,
    'live S1 must leave the birth cell, not TP in place against a wall');
  assert.ok((out.candidate?.ring ?? 0) > 0);
});

test('runOpenAreaTp with an explicit origin still prefers that dry home cell', async () => {
  const calls = [];
  const out = await runOpenAreaTp({
    origin: {x: 100, y: 0.15, z: 100},
    readStatus: async () => status({x: 100, y: 0.15, z: 100}),
    readEntities: async () => entities,
    teleport: async point => { calls.push(point); return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    readDom: async () => ({ok: true}),
    expectedScene: 'roam', maxAttempts: 2, landTimeoutMs: 50, pollMs: 1, sleep: async () => {},
    rings: [4, 8],
  });
  assert.equal(out.ok, true);
  assert.equal(calls[0].x, 100);
  assert.equal(calls[0].z, 100);
  assert.equal(calls[0].y, 0.15);
});

test('runOpenAreaTp retries candidates rejected by hudMenu/requireHud and accepts a clean landing', async () => {
  const calls = [];
  let landed = false;
  let tpCount = 0;
  const readStatus = async () => {
    if (!landed) return status({inVehicle: true, grounded: false, x: 100, z: 100});
    return status({x: calls.at(-1).point.x, z: calls.at(-1).point.z});
  };
  const out = await runOpenAreaTp({
    readStatus,
    readEntities: async () => entities,
    teleport: async point => { tpCount += 1; calls.push({point}); landed = true; return {ok: true, status: 200}; },
    readUi: async () => ({ok: true, hudMenu: tpCount === 1 ? {id: 'inter:exit_west', options: []} : null, panelsOpen: false}),
    readDom: async () => ({ok: true}),
    requireHud: () => ({ok: true}),
    expectedScene: 'roam', maxAttempts: 3, landTimeoutMs: 50, pollMs: 1, sleep: async () => {},
    rings: [10], directions: 8,
  });
  assert.equal(out.ok, true);
  assert.ok(tpCount >= 2);
  assert.ok(out.evidence.attempts.length >= 2);
});

test('runOpenAreaTp fails closed when HUD requirement rejects all candidates', async () => {
  let landed = false;
  let current = {x: 100, z: 100};
  const out = await runOpenAreaTp({
    readStatus: async () => landed
      ? status({x: current.x, z: current.z, identity: 'civilian'})
      : status({inVehicle: true, grounded: false}),
    readEntities: async () => entities,
    teleport: async point => { landed = true; current = {x: point.x, z: point.z}; return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    readDom: async () => ({ok: true}),
    requireHud: () => ({ok: false, reason: 'safe-zone'}),
    expectedScene: 'roam', maxAttempts: 2, landTimeoutMs: 30, hudTimeoutMs: 0, pollMs: 1, sleep: async () => {}, rings: [10, 16], directions: 8,
  });
  assert.equal(out.ok, false);
  assert.equal(out.status, 'data-precondition');
  assert.match(out.reason, /open-area-hud/);
});

test('runOpenAreaTp polls requireHud on the same landing until HUD settles', async () => {
  let hudReads = 0;
  let current = {x: 100, z: 100};
  const out = await runOpenAreaTp({
    readStatus: async () => status({x: current.x, z: current.z}),
    readEntities: async () => entities,
    teleport: async point => { current = {x: point.x, z: point.z}; return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    readDom: async () => ({ok: true}),
    requireHud: () => {
      hudReads += 1;
      return {ok: hudReads >= 3, reason: hudReads >= 3 ? null : 'hud-identity-signal-ambiguous'};
    },
    expectedScene: 'roam', maxAttempts: 1, landTimeoutMs: 30, hudTimeoutMs: 2000, pollMs: 1,
    sleep: async () => {}, rings: [10], directions: 8,
  });
  assert.equal(out.ok, true);
  assert.ok(hudReads >= 3);
});


test('pickInlandAnchorFromEntities steps past a shore interactable away from the swimmer', () => {
  const wet = status({x: 500, z: 252, swimming: true, y: -1.2});
  const shore = {
    ok: true,
    interactables: [{id: 'bin_1', enabled: true, hidden: false, x: 520, y: 0.4, z: 252, radius: 1, dist2d: 20}],
    containers: [],
    vehicles: [],
  };
  const anchor = pickInlandAnchorFromEntities({status: wet, entities: shore});
  assert.ok(anchor);
  assert.equal(anchor.from, 'bin_1');
  assert.ok(anchor.x > 520, 'further inland than the interactable');
  assert.equal(anchor.y, 0.4);
  assert.equal(pickInlandAnchorFromEntities({status: wet, entities: {ok: true, interactables: [], containers: []}}), null);
});

test('pickDryLandPoints copies origin y onto every ring so coast TPs skip nearestFree', () => {
  const pts = pickDryLandPoints({
    status: status({x: 150.68, y: 0.15, z: 663.66}),
    entities, origin: {x: 150.68, y: 0.15, z: 663.66}, rings: [0, 4], directions: 4,
  });
  assert.ok(pts.length >= 5);
  assert.ok(pts.every(p => p.y === 0.15), 'every dry-land candidate carries y');
});

test('pickDryLandPoints anchors at the dry origin with its y before small rings', () => {
  const pts = pickDryLandPoints({status: status({x: 500, z: 252, swimming: true, y: -1.2}), entities,
    origin: {x: 100, y: 0.15, z: 100}, rings: [0, 4, 8], directions: 8});
  assert.equal(pts[0].x, 100);
  assert.equal(pts[0].z, 100);
  assert.equal(pts[0].y, 0.15);
  assert.equal(pts[0].ring, 0);
  assert.ok(pts.slice(1, 9).every(p => p.ring === 4), 'small ring before larger ones');
  assert.equal(pickDryLandPoints({status: status(), entities: {ok: false}, origin: {x: 1, z: 2}}).length, 0);
});

test('runDryLandTp sends the anchor y and accepts only a verified dry landing', async () => {
  const calls = [];
  const dry = {ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
    x: 100, y: 0.15, z: 100, grounded: true, swimming: false, inVehicle: false, speed: 0}};
  const out = await runDryLandTp({
    origin: {x: 100, y: 0.15, z: 100},
    readStatus: async () => dry,
    readEntities: async () => entities,
    teleport: async point => { calls.push(point); return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async () => {}, sleep: async () => {}, pollMs: 1, landTimeoutMs: 30,
  });
  assert.equal(out.ok, true);
  assert.deepEqual(calls[0], {x: 100, y: 0.15, z: 100});
  assert.equal(calls.length, 1, 'anchor accepted without trying water rings');
  const wet = await runDryLandTp({
    origin: {x: 100, y: 0.15, z: 100},
    readStatus: async () => ({...dry, player: {...dry.player, swimming: true, grounded: false}}),
    readEntities: async () => entities,
    teleport: async () => ({ok: true}),
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async () => {}, sleep: async () => {}, pollMs: 1, landTimeoutMs: 30, maxAttempts: 2,
  });
  assert.equal(wet.ok, false);
  assert.match(wet.reason, /open-area-landing|open-area-tp-unverified/);
  assert.equal((await runDryLandTp({origin: null})).reason, 'dry-land-anchor-missing');
});

test('wallet.action_rejected on one cell tries the next candidate (20011 is overloaded)', async () => {
  const calls = [];
  let landed = {x: 100, y: 2, z: 100};
  const out = await runOpenAreaTp({
    readStatus: async () => status(landed),
    readEntities: async () => entities,
    teleport: async point => {
      calls.push(point);
      if (calls.length === 1) return {ok: false, status: 200, reason: 'wallet.action_rejected', message: '当前不能执行这项经济操作'};
      landed = {x: point.x, y: 2, z: point.z};
      return {ok: true, status: 200};
    },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async () => {}, sleep: async () => {}, pollMs: 1, landTimeoutMs: 30,
    maxAttempts: 3,
  });
  assert.equal(out.ok, true);
  assert.ok(calls.length >= 2, 'first 20011 must not latch and skip later street rings');
});

test('dry coastal spawn that lands in water retries the spawn cell with y', async () => {
  const events = [];
  const calls = [];
  let phase = 'start';
  const out = await runOpenAreaTp({
    readStatus: async () => {
      if (phase === 'start') return status({x: 150.68, y: 0.15, z: 663.66});
      if (phase === 'water') return status({x: 136, y: -2.45, z: 655, swimming: true, grounded: false});
      const last = calls.at(-1) ?? {x: 150.68, z: 663.66};
      return status({x: last.x, y: last.y ?? 0.15, z: last.z});
    },
    readEntities: async () => entities,
    teleport: async point => {
      calls.push(point);
      if (phase === 'start') phase = 'water';
      return {ok: true};
    },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async e => {
      events.push(e);
      if (e.event === 'open-area-inland-retry') phase = 'inland';
    },
    sleep: async () => {}, pollMs: 1, landTimeoutMs: 20, maxAttempts: 3,
  });
  assert.equal(out.ok, true);
  const retry = events.find(e => e.event === 'open-area-inland-retry');
  assert.equal(retry?.inland?.from, 'spawn-dry');
  assert.equal(retry?.inland?.x, 150.68);
  assert.equal(retry?.inland?.y, 0.15);
  assert.ok(calls.some(p => p.x === 150.68 && p.y === 0.15 && p.z === 663.66));
});

test('swimming landings fail closed then retry once from an inland interactable', async () => {
  const events = [];
  const calls = [];
  let phase = 'water';
  const inlandBin = {
    ok: true,
    interactables: [{id: 'bin_1', enabled: true, hidden: false, x: 120, y: 0.4, z: 100, radius: 1, dist2d: 20}],
    containers: [],
    vehicles: [],
  };
  const out = await runOpenAreaTp({
    readStatus: async () => phase === 'water'
      ? status({x: 100, y: -1.2, z: 100, swimming: true, grounded: false})
      : status({x: calls.at(-1).x, y: 0.4, z: calls.at(-1).z}),
    readEntities: async () => inlandBin,
    teleport: async point => { calls.push(point); return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async e => {
      events.push(e);
      if (e.event === 'open-area-inland-retry') phase = 'inland';
    },
    sleep: async () => {}, pollMs: 1, landTimeoutMs: 20, maxAttempts: 2,
  });
  assert.equal(out.ok, true);
  assert.ok(events.some(e => e.event === 'open-area-inland-retry'));
  assert.ok(calls.length >= 2, 'one water ring then inland dry-land retry');
  const inland = events.find(e => e.event === 'open-area-inland-retry')?.inland;
  assert.ok(inland?.x > 120);
  assert.equal(inland?.y, 0.4);
});

test('all-candidate 20011 still fail-closes after the attempt budget', async () => {
  let calls = 0;
  const out = await runOpenAreaTp({
    readStatus: async () => status(), readEntities: async () => entities,
    teleport: async () => { calls += 1; return {ok: false, status: 200, reason: 'wallet.action_rejected'}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async () => {}, sleep: async () => {}, pollMs: 1, landTimeoutMs: 30,
    maxAttempts: 3,
  });
  assert.equal(out.ok, false);
  assert.equal(calls, 3);
  assert.equal(out.reason, 'open-area-tp-rejected');
});

test('live S1 prefers the 16m street ring before the 32m water-margin ring', async () => {
  const events = [];
  let pos = {x: 50.25, y: 0.17, z: 758.25};
  const dry = () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
    ...pos, grounded: true, swimming: false, inVehicle: false, speed: 0}});
  await runOpenAreaTp({
    readStatus: async () => dry(), readEntities: async () => ({ok: true, interactables: [], containers: [], vehicles: []}),
    teleport: async point => { pos = {x: point.x, y: 0.17, z: point.z}; return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async e => events.push(e), sleep: async () => {}, pollMs: 1, landTimeoutMs: 30, maxAttempts: 1,
  });
  const first = events.find(e => e.event === 'open-area-tp-request');
  assert.equal(first?.point?.ring, 16);
});

test('default S1 candidates skip the spawn cell and stay on street rings', async () => {
  const events = [];
  let pos = {x: 139.25, y: 0.26, z: 679.75};
  const dry = () => ({ok: true, scene: {locId: 'roam'}, player: {present: true, alive: true, identity: 'civilian',
    ...pos, grounded: true, swimming: false, inVehicle: false, speed: 0}});
  await runOpenAreaTp({
    readStatus: async () => dry(), readEntities: async () => entities,
    teleport: async point => { pos = {x: point.x, y: 0.26, z: point.z}; return {ok: true}; },
    readUi: async () => ({ok: true, hudMenu: null, panelsOpen: false}),
    record: async e => events.push(e), sleep: async () => {}, pollMs: 1, landTimeoutMs: 30, maxAttempts: 3,
  });
  const requests = events.filter(e => e.event === 'open-area-tp-request');
  assert.ok(requests.length > 0);
  assert.ok(requests[0].point.ring > 0, 'spawn cell is not the first S1 candidate');
  assert.ok(requests.every(r => [16, 24, 32].includes(r.point.ring)), 'live S1 uses 16/24/32m street rings');
});
