import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateGameFootage, recordingGatePayload, GAME_ACTIVITY_SUFFIX} from './recording-gate.mjs';

const pkg = 'com.lqoasispteltd.redname.dev';
const unity = pkg + GAME_ACTIVITY_SUFFIX;
const shell = pkg + '/com.forgeax.packager.chromium.MainActivity';

test('evaluateGameFootage records only Unity with loading hidden and world ready', () => {
  assert.equal(evaluateGameFootage({
    topActivity: unity, packageName: pkg, loadingHidden: true, host3dWorldReady: true,
  }).recordable, true);
  assert.deepEqual(evaluateGameFootage({
    topActivity: shell, packageName: pkg, loadingHidden: true, host3dWorldReady: true,
  }).reasons, ['not-unity-foreground']);
  assert.deepEqual(evaluateGameFootage({
    topActivity: unity, packageName: pkg, loadingHidden: false, host3dWorldReady: true,
  }).reasons, ['loading-visible']);
  assert.deepEqual(evaluateGameFootage({
    topActivity: unity, packageName: pkg, loadingHidden: true, host3dWorldReady: false,
  }).reasons, ['world-not-ready']);
});

test('evaluateGameFootage treats missing loading/world as activity-only (do not pause)', () => {
  const v = evaluateGameFootage({topActivity: unity, packageName: pkg});
  assert.equal(v.recordable, true);
  assert.deepEqual(v.reasons, []);
});

test('recordingGatePayload copies QA host fields and never invents true', () => {
  assert.deepEqual(recordingGatePayload({
    host: {loadingHidden: true, hybrid: {host3dWorldReady: true}},
    scene: {locId: 'motel'},
  }).locId, 'motel');
  assert.equal(recordingGatePayload(null, {loadingHidden: false, host3dWorldReady: false, reason: 'bootstrap'}).loadingHidden, false);
  assert.equal(recordingGatePayload({host: {}}).loadingHidden, null);
});
