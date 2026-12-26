import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEBUG_RESUME_ENV, DEBUG_RESUME_TOLERANCES, isDebugPackageName, resolveDebugResumeMode,
  isResumableCheckpoint, evaluateResumeDrift, syntheticFacingPoint, liveStateFromQaStatus, wrapRad,
} from './debug-resume.mjs';

const ACCOUNT = 'sha256:abcdef012345';
const baseCheckpoint = () => ({
  schemaVersion: 1, debugOnly: true, caseId: 'RN-022', packageName: 'com.lqoasispteltd.redname.dev',
  accountTag: ACCOUNT, realmId: '5', status: 'failed',
  resumeAt: {stepId: 'S3', stepName: 'criminal-weapon-loot'},
  stepStart: {locId: 'roam', position: {x: 100, y: 2, z: 200}, camYaw: 1, charYaw: 1, identity: 'criminal', hp: 100, maxHp: 100},
  failureState: {locId: 'roam', position: {x: 101, y: 2, z: 200}, identity: 'civilian', hp: 75, maxHp: 100},
  baseline: {identity: 'civilian', hp: 100, maxHp: 100},
  steps: {S1: {status: 'done'}},
});
const validate = cp => isResumableCheckpoint(cp, {
  caseId: 'RN-022', packageName: 'com.lqoasispteltd.redname.dev', accountTag: ACCOUNT, realmId: '5',
});

test('debug resume mode requires env flag and debug package variant', () => {
  assert.equal(isDebugPackageName('com.lqoasispteltd.redname.dev'), true);
  assert.equal(isDebugPackageName('com.lqoasispteltd.redname.debug'), true);
  assert.equal(isDebugPackageName('com.lqoasispteltd.redname.hybrid.dev'), true);
  assert.equal(isDebugPackageName('com.lqoasispteltd.redname'), false);
  assert.equal(isDebugPackageName('com.lqoasispteltd.redname.hybrid'), false);

  const off = resolveDebugResumeMode({env: {}, packageName: 'com.lqoasispteltd.redname.dev'});
  assert.equal(off.enabled, false);
  assert.equal(off.reason, 'debug-resume-not-requested');

  const on = resolveDebugResumeMode({env: {[DEBUG_RESUME_ENV]: '1'}, packageName: 'com.lqoasispteltd.redname.dev'});
  assert.equal(on.enabled, true);

  const rejected = resolveDebugResumeMode({env: {[DEBUG_RESUME_ENV]: '1'}, packageName: 'com.lqoasispteltd.redname'});
  assert.equal(rejected.requested, true);
  assert.equal(rejected.enabled, false);
  assert.equal(rejected.reason, 'debug-resume-requires-debug-package');
});

test('resumable checkpoint validation fails closed on identity/status boundaries', () => {
  assert.equal(validate(baseCheckpoint()).ok, true);
  assert.equal(validate(baseCheckpoint()).target.position.x, 100);

  const passed = {...baseCheckpoint(), status: 'passed'};
  assert.deepEqual(validate(passed).reasons, ['already-passed']);

  const notDebug = {...baseCheckpoint(), debugOnly: false};
  assert.ok(validate(notDebug).reasons.includes('not-debug-only'));

  const otherPackage = {...baseCheckpoint(), packageName: 'com.lqoasispteltd.redname'};
  assert.ok(validate(otherPackage).reasons.includes('package-mismatch'));

  const otherAccount = isResumableCheckpoint(baseCheckpoint(), {
    caseId: 'RN-022', packageName: 'com.lqoasispteltd.redname.dev', accountTag: 'sha256:other', realmId: '5',
  });
  assert.ok(otherAccount.reasons.includes('account-mismatch'));

  const noStep = {...baseCheckpoint(), resumeAt: null};
  assert.ok(validate(noStep).reasons.includes('resume-step-missing'));

  const noBaseline = {...baseCheckpoint(), baseline: null};
  assert.ok(validate(noBaseline).reasons.includes('baseline-missing'));
});

test('resume drift reports already-at-position and aligned-yaw as no work', () => {
  const target = baseCheckpoint().stepStart;
  const live = {locId: 'roam', x: 100.2, y: 2.05, z: 200.1, camYaw: 1.05, charYaw: 1.02, identity: 'criminal', hp: 100, maxHp: 100};
  const drift = evaluateResumeDrift({live, target});
  assert.equal(drift.ok, true);
  assert.equal(drift.sceneMatches, true);
  assert.equal(drift.needsTeleport, false);
  assert.equal(drift.yaw.needsFacing, false);
  assert.equal(drift.identity.needsRestore, false);
  assert.equal(drift.hp.action, 'none');
});

test('resume drift requests teleport, facing and identity/GM restoration when drifted', () => {
  const target = baseCheckpoint().stepStart;
  const live = {locId: 'roam', x: 145, y: 2, z: 200, camYaw: 2.4, charYaw: 2.4, identity: 'civilian', hp: 60, maxHp: 100};
  const drift = evaluateResumeDrift({live, target});
  assert.equal(drift.needsTeleport, true);
  assert.ok(drift.positionDelta.xz > DEBUG_RESUME_TOLERANCES.positionXZ);
  assert.equal(drift.yaw.needsFacing, true);
  assert.ok(Math.abs(drift.yaw.camDelta) > DEBUG_RESUME_TOLERANCES.cameraYaw);
  assert.equal(drift.identity.needsRestore, true);
  assert.equal(drift.hp.action, 'heal');
});

test('resume drift flags identity restore for unexposed live identity and hp damage direction', () => {
  const target = baseCheckpoint().stepStart;
  const live = {locId: 'roam', x: 100, y: 2, z: 200, camYaw: null, charYaw: null, identity: null, hp: 100, maxHp: 100};
  const drift = evaluateResumeDrift({live, target});
  assert.equal(drift.identity.needsRestore, true);
  assert.equal(drift.yaw.needsFacing, true);
  assert.equal(drift.hp.action, 'none');
  const over = evaluateResumeDrift({live: {...live, hp: 140}, target});
  assert.equal(over.hp.action, 'damage');
});

test('resume drift honors scene mismatch and target angle alignment parity', () => {
  const target = {...baseCheckpoint().stepStart, locId: 'motel'};
  const drift = evaluateResumeDrift({live: {locId: 'roam', x: 100, y: 2, z: 200, camYaw: 1, charYaw: 1, identity: 'criminal', hp: 100}, target});
  assert.equal(drift.sceneMatches, false);
  // When the saved snapshot itself had camera/body yaw apart, only camera yaw is required.
  const apartTarget = {...baseCheckpoint().stepStart, camYaw: 0, charYaw: 1.2};
  const live = {locId: 'roam', x: 100, y: 2, z: 200, camYaw: 0.05, charYaw: -1.0, identity: 'criminal', hp: 100, maxHp: 100};
  const apart = evaluateResumeDrift({live, target: apartTarget});
  assert.equal(apart.yaw.targetAnglesAligned, false);
  assert.equal(apart.yaw.needsFacing, false);
});

test('syntheticFacingPoint and liveStateFromQaStatus project resume inputs', () => {
  const point = syntheticFacingPoint({x: 10, z: 20, yawRad: Math.PI / 2, distanceM: 10});
  assert.ok(Math.abs(point.x - 20) < 0.01);
  assert.ok(Math.abs(point.z - 20) < 0.01);
  assert.equal(syntheticFacingPoint({x: 1, z: 1, yawRad: NaN}), null);

  const live = liveStateFromQaStatus({
    ok: true, scene: {locId: 'roam'},
    player: {x: 1, y: 2, z: 3, camYaw: 0.5, charYaw: 0.4, identity: 'criminal', hp: 80, maxHp: 100},
  });
  assert.deepEqual(live, {locId: 'roam', x: 1, y: 2, z: 3, camYaw: 0.5, charYaw: 0.4, identity: 'criminal', hp: 80, maxHp: 100});
  assert.ok(Math.abs(wrapRad(3 * Math.PI) - Math.PI) < 1e-9 || Math.abs(wrapRad(3 * Math.PI) + Math.PI) < 1e-9);
});
