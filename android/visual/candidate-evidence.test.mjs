/*
 * Offline unit tests for candidate-evidence.mjs (visual layer, node:test).
 * Fixtures deliberately carry sensitive-looking text/points to prove metadata-
 * only output; no device capture, OCR engine, model or touch channel is used.
 * The final case wires built candidates into decision-gate.mjs in memory to
 * check target/center agreement without sending any input.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCandidateSet, toGateCandidates, resolveCandidate, transformBox, inferOrientation,
} from './candidate-evidence.mjs';
import {createDecisionGate} from './decision-gate.mjs';

const whitelist = ['broker-label', 'broker-reference', 'talk-action', 'tray'];
const frame = {
  id: 'f1', sceneToken: 'scene1', width: 100, height: 50,
  capturedAtMs: 1000, orientation: 'landscape', deviceRotation: 0,
};
const nativeObs = {
  source: 'native', id: 'broker-label', box: {x: 10, y: 10, w: 20, h: 10},
  enabled: true, region: 'app-node', text: 'ACCOUNT-SECRET', point: {x: 1, y: 1},
};
const ocrObs = {
  source: 'ocr-confirmed', id: 'talk-action', box: {x: 50, y: 20, w: 30, h: 12},
  region: 'full', confidence: 0.9,
};

test('builds sorted metadata-only candidates from native and whitelisted OCR observations', () => {
  const set = buildCandidateSet({
    frame, observations: [nativeObs, ocrObs], whitelist, nowMs: 1100, minConfidence: 0.5,
  });
  assert.equal(set.ok, true);
  assert.deepEqual(set.candidates.map(c => c.id), ['broker-label', 'talk-action']);
  assert.equal(JSON.stringify(set).includes('ACCOUNT-SECRET'), false);
  assert.equal(JSON.stringify(set).includes('point'), false);
  assert.deepEqual(set.candidates[0], {
    id: 'broker-label', frameId: 'f1', sceneToken: 'scene1', enabled: true,
    source: 'native', box: {x: 10, y: 10, w: 20, h: 10}, region: 'app-node',
  });
  assert.deepEqual(set.candidates[1], {
    id: 'talk-action', frameId: 'f1', sceneToken: 'scene1', enabled: true,
    source: 'ocr-confirmed', box: {x: 50, y: 20, w: 30, h: 12}, region: 'full', confidence: 0.9,
  });
  assert.deepEqual(toGateCandidates(set), [
    {id: 'broker-label', frameId: 'f1', sceneToken: 'scene1', enabled: true, source: 'native', box: {x: 10, y: 10, w: 20, h: 10}},
    {id: 'talk-action', frameId: 'f1', sceneToken: 'scene1', enabled: true, source: 'ocr-confirmed', box: {x: 50, y: 20, w: 30, h: 12}},
  ]);
  assert.deepEqual(resolveCandidate(set, 'talk-action', {
    nowMs: 1200, currentFrameId: 'f1', currentSceneToken: 'scene1', currentRotation: 0,
  }), {
    ok: true,
    candidate: set.candidates[1],
    center: {x: 65, y: 26},
  });
  assert.deepEqual(buildCandidateSet({frame, observations: [], whitelist, nowMs: 1100}),
    {ok: true, frame: set.frame, candidates: [], generatedAtMs: 1100});
});

test('rejects model sources, unlisted semantics, ambiguity, overlap, occlusion and bad boxes', () => {
  // Test helper: reuse the fixed frame/whitelist fixture and allow callers to
  // substitute only observations or policy overrides for each rejection case.
  const build = (observations, overrides = {}) =>
    buildCandidateSet({frame, observations, whitelist, nowMs: 1100, ...overrides});
  assert.equal(build([{...nativeObs, source: 'model'}]).reason, 'model-source-rejected');
  assert.equal(build([{...nativeObs, source: 'vision'}]).reason, 'invalid-candidate-source');
  assert.equal(build([{...nativeObs, id: 'raw-secret-text'}]).reason, 'unlisted-semantic');
  assert.equal(build([nativeObs, {...nativeObs, box: {x: 60, y: 10, w: 5, h: 5}}]).reason, 'multi-match');
  assert.equal(build([nativeObs, {...nativeObs, source: 'ocr-confirmed', region: 'full'}]).reason, 'multi-match');
  assert.equal(build([nativeObs, {source: 'ocr-confirmed', id: 'talk-action', box: {x: 20, y: 15, w: 10, h: 10}, region: 'full'}]).reason, 'overlapping-candidates');
  assert.equal(build([{...nativeObs, box: {x: 95, y: 10, w: 10, h: 10}}]).reason, 'candidate-out-of-bounds');
  assert.equal(build([{...nativeObs, box: {x: -1, y: 10, w: 10, h: 10}}]).reason, 'invalid-candidate-box');
  assert.equal(build([{...nativeObs, box: {x: 1.5, y: 10, w: 10, h: 10}}]).reason, 'invalid-candidate-box');
  assert.equal(build([{...nativeObs, enabled: false}]).reason, 'candidate-disabled');
  assert.equal(build([{...nativeObs, occluded: true}]).reason, 'candidate-occluded');
  assert.equal(build([{...ocrObs, visible: false}]).reason, 'candidate-disabled');
  assert.equal(build([{...ocrObs, confidence: 0.2}], {minConfidence: 0.5}).reason, 'low-confidence-candidate');
  assert.equal(build([{...ocrObs, confidence: 1.5}]).reason, 'invalid-observation');
  assert.equal(build([{...nativeObs, region: 'full'}]).reason, 'invalid-provenance');
  assert.equal(build([{...ocrObs, region: 'app-node'}]).reason, 'invalid-provenance');
  assert.equal(build([{...nativeObs, enabled: 'yes'}]).reason, 'invalid-observation');
  assert.equal(build('not-an-array').reason, 'invalid-observations');
  assert.throws(() => build([], {whitelist: []}), /invalid-whitelist/);
  assert.throws(() => build([], {whitelist: ['bad id']}), /invalid-whitelist/);
  assert.throws(() => build([], {whitelist: ['a', 'a']}), /invalid-whitelist/);
  assert.throws(() => build([], {maxAgeMs: 0}), /invalid-policy/);
  assert.throws(() => build([], {minConfidence: -0.1}), /invalid-policy/);
});

test('rejects stale, future, malformed and rotated-away frames and cross-frame reuse', () => {
  // Test helper: vary only the frame descriptor and sampling clock so stale,
  // future, malformed and rotated-away frames are isolated from candidate logic.
  const build = (frameOverrides = {}, nowMs = 1100) =>
    buildCandidateSet({frame: {...frame, ...frameOverrides}, observations: [nativeObs], whitelist, nowMs});
  assert.equal(build({}, 1000 + 3001).reason, 'stale-frame');
  assert.equal(build({}, 999).reason, 'stale-frame');
  assert.equal(build({orientation: 'portrait'}).reason, 'orientation-mismatch');
  assert.equal(build({id: 'bad id'}).reason, 'invalid-frame-context');
  assert.equal(build({sceneToken: ''}).reason, 'invalid-frame-context');
  assert.equal(build({width: 6, height: 6, orientation: undefined}).reason, 'frame-orientation-ambiguous');
  assert.equal(build({deviceRotation: 4}).reason, 'invalid-frame-context');

  const set = buildCandidateSet({frame, observations: [nativeObs, ocrObs], whitelist, nowMs: 1100});
  assert.equal(resolveCandidate(set, 'missing', {nowMs: 1200}).reason, 'no-match');
  assert.equal(resolveCandidate(set, 'bad id', {nowMs: 1200}).reason, 'invalid-target');
  assert.equal(resolveCandidate(set, 'talk-action', {nowMs: 5000}).reason, 'stale-frame');
  assert.equal(resolveCandidate(set, 'talk-action', {nowMs: 1200, currentFrameId: 'f2'}).reason, 'context-changed');
  assert.equal(resolveCandidate(set, 'talk-action', {nowMs: 1200, currentSceneToken: 'scene2'}).reason, 'context-changed');
  assert.equal(resolveCandidate(set, 'talk-action', {nowMs: 1200, currentRotation: 1}).reason, 'rotation-changed');
  assert.equal(resolveCandidate(set, 'talk-action', {nowMs: 1200, currentRotation: 0, maxAgeMs: 50}).reason, 'stale-frame');
  assert.equal(resolveCandidate({ok: false, reason: 'stale-frame'}, 'talk-action', {nowMs: 1200}).reason, 'stale-frame');
  assert.throws(() => resolveCandidate(set, 'talk-action', {nowMs: 1200, maxAgeMs: 0}), /invalid-policy/);

  const unchanged = buildCandidateSet({
    frame: {...frame, deviceRotation: undefined}, observations: [nativeObs], whitelist, nowMs: 1100,
  });
  assert.equal(resolveCandidate(unchanged, 'broker-label', {nowMs: 1200, currentRotation: 0}).reason, 'rotation-unverified');
});

test('portrait frames validate independently and still require unique non-overlapping boxes', () => {
  const portrait = {
    id: 'p1', sceneToken: 'scene-p', width: 50, height: 100,
    capturedAtMs: 2000, orientation: 'portrait', deviceRotation: 1,
  };
  const set = buildCandidateSet({
    frame: portrait,
    observations: [
      {source: 'ocr-confirmed', id: 'broker-reference', box: {x: 4, y: 60, w: 30, h: 12}, region: 'action-rail'},
      {source: 'native', id: 'broker-label', box: {x: 4, y: 20, w: 30, h: 10}, enabled: true, region: 'app-node'},
    ],
    whitelist, nowMs: 2100,
  });
  assert.equal(set.ok, true);
  assert.deepEqual(set.candidates.map(c => c.id), ['broker-label', 'broker-reference']);
  assert.equal(resolveCandidate(set, 'broker-reference', {
    nowMs: 2100, currentFrameId: 'p1', currentSceneToken: 'scene-p', currentRotation: 1,
  }).center.x, 19);
  assert.equal(buildCandidateSet({
    frame: portrait,
    observations: [{source: 'native', id: 'broker-label', box: {x: 4, y: 95, w: 30, h: 10}, enabled: true, region: 'app-node'}],
    whitelist, nowMs: 2100,
  }).reason, 'candidate-out-of-bounds');
});

test('transforms boxes across rotations and resolution scaling', () => {
  const box = {x: 10, y: 5, w: 20, h: 10};
  const base = {fromWidth: 100, fromHeight: 50};
  assert.deepEqual(transformBox(box, {...base, rotation: 0}), {x: 10, y: 5, w: 20, h: 10});
  assert.deepEqual(transformBox(box, {...base, rotation: 1}), {x: 35, y: 10, w: 10, h: 20});
  assert.deepEqual(transformBox(box, {...base, rotation: 2}), {x: 70, y: 35, w: 20, h: 10});
  assert.deepEqual(transformBox(box, {...base, rotation: 3}), {x: 5, y: 70, w: 10, h: 20});
  assert.deepEqual(transformBox(box, {...base, rotation: 0, toWidth: 200, toHeight: 100}), {x: 20, y: 10, w: 40, h: 20});
  assert.deepEqual(transformBox(box, {...base, rotation: 1, toWidth: 50, toHeight: 100}), {x: 35, y: 10, w: 10, h: 20});
  assert.deepEqual(transformBox(box, {...base, rotation: 1, toWidth: 25, toHeight: 50}), {x: 18, y: 5, w: 5, h: 10});
  assert.deepEqual(transformBox({x: 0, y: 0, w: 1, h: 1}, {fromWidth: 3, fromHeight: 2, rotation: 1, toWidth: 2, toHeight: 3}),
    {x: 1, y: 0, w: 1, h: 1});
  assert.throws(() => transformBox({x: 90, y: 0, w: 20, h: 5}, {...base, rotation: 0}), /box-out-of-bounds/);
  assert.throws(() => transformBox(box, {...base, rotation: 4}), /invalid-transform/);
  assert.throws(() => transformBox(box, {fromWidth: 100, fromHeight: 50, rotation: 0, toWidth: 1, toHeight: 50}), /invalid-transform/);
  assert.throws(() => transformBox({x: 0.5, y: 0, w: 2, h: 2}, base), /invalid-box/);
  assert.equal(inferOrientation(2376, 1080), 'landscape');
  assert.equal(inferOrientation(1080, 2376), 'portrait');
  assert.equal(inferOrientation(10, 10), null);
});

test('gate integration accepts only candidate IDs and matches resolved centers', () => {
  const set = buildCandidateSet({frame, observations: [nativeObs, ocrObs], whitelist, nowMs: 1100});
  const gateFrame = {
    id: set.frame.id, capturedAtMs: set.frame.capturedAtMs, width: set.frame.width, height: set.frame.height,
    sceneToken: set.frame.sceneToken, redactionVerified: true, deviceBinding: 'verified',
    environment: 'test', accountBinding: 'verified',
  };
  const decide = createDecisionGate({
    frame: gateFrame, candidates: toGateCandidates(set),
    allowedActions: ['tap', 'wait', 'stop'], budget: 2, maxAgeMs: 3000,
  });
  const context = {
    nowMs: 1200, currentSceneToken: 'scene1', currentFrameId: 'f1', remainingBudget: 2, foregroundVerified: true,
  };
  const resolved = resolveCandidate(set, 'talk-action', {
    nowMs: 1200, currentFrameId: 'f1', currentSceneToken: 'scene1',
  });
  assert.deepEqual(decide(JSON.stringify({frameId: 'f1', action: 'tap', targetId: 'talk-action'}), context), {
    ok: true, action: 'tap', targetId: 'talk-action', point: resolved.center,
  });
  assert.equal(decide(JSON.stringify({frameId: 'f1', action: 'tap', targetId: 'talk-action'}), context).reason,
    'frame-already-consumed');
  const second = createDecisionGate({
    frame: gateFrame, candidates: toGateCandidates(set),
    allowedActions: ['tap', 'wait', 'stop'], budget: 2, maxAgeMs: 3000,
  });
  assert.equal(second({
    frameId: 'f1', action: 'tap', targetId: 'talk-action', point: {x: 1, y: 1},
  }, context).ok, false);
  assert.equal(second({frameId: 'f1', action: 'tap', targetId: 'talk-action'}, context).reason, 'frame-already-consumed');
});
