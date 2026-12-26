/**
 * Offline contract tests for qa-walk-contract.mjs.
 *
 * `binding()`, `sample()` and `input()` build one same-document window with
 * bounded age; each test mutates a single field to pin the fail-closed binding,
 * clock and geometry rules. No device, network or game state is involved.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateWalkWindow} from './qa-walk-contract.mjs';
/** Build a fully bound, ready window endpoint at monoMs 1000. */
const binding = () => ({documentGeneration:'doc-1',wireEpoch:1,initLoadGen:2,locSeq:3,actor:4,account:'expected',map:'prison',width:2400,height:1080,ready:true,monoMs:1000});
/** Build one in-scene sample at the given seq and monoMs with finite motion. */
const sample = (seq,monoMs) => ({seq,monoMs,locSeq:3,locId:'prison',x:25,y:8.4,z:23.5,vx:0,vz:0,camYaw:Math.PI/2,stickX:0,stickY:0});
/** Build a valid validateWalkWindow argument set with two contiguous samples. */
const input = () => ({before:binding(),after:{...binding(),monoMs:1060},trajectory:{droppedBeforeSeq:0,samples:[sample(1,1010),sample(2,1040)]},expectedAccount:'expected',hostElapsedMs:20});
test('stable same-document samples produce bounded age and degrees', () => {const r=validateWalkWindow(input()); assert.equal(r.cameraYaw,90); assert.equal(r.ageUpperMs,40);});
test('connection, document, actor, account, display and scene changes fail closed', () => {for(const k of ['documentGeneration','wireEpoch','initLoadGen','locSeq','actor','account','map','width','height']) {const x=input(); x.after[k]='changed'; assert.throws(()=>validateWalkWindow(x),/binding-changed/);}});
test('missing document generation or wrong account cannot pass', () => {const x=input(); delete x.before.documentGeneration; assert.throws(()=>validateWalkWindow(x),/binding-changed/); const y=input(); y.expectedAccount='different'; assert.throws(()=>validateWalkWindow(y),/account-mismatch/);});
test('rejects dropped, repeated, stale and foreign-scene samples', () => {let x=input(); x.trajectory.droppedBeforeSeq=4; assert.throws(()=>validateWalkWindow(x),/trajectory-gap/); x=input(); x.trajectory.samples[1].seq=1; assert.throws(()=>validateWalkWindow(x),/sample-repeated/); x=input(); x.hostElapsedMs=300; assert.throws(()=>validateWalkWindow(x),/sample-stale/); x=input(); x.trajectory.samples[0].locSeq=9; assert.throws(()=>validateWalkWindow(x),/sample-invalid/);});
test('rejects non-finite yaw and clock regressions', () => {let x=input(); x.trajectory.samples[0].camYaw=NaN; assert.throws(()=>validateWalkWindow(x),/sample-invalid/); x=input(); x.after.monoMs=900; assert.throws(()=>validateWalkWindow(x),/clock-changed/);});


test('accepts advancing latest-only samples and rejects invalid geometry', () => {let x=input(); x.trajectory.samples[1].seq=3; assert.equal(validateWalkWindow(x).seq,3); x=input(); x.before.width=0; x.after.width=0; assert.throws(()=>validateWalkWindow(x),/binding-invalid/);});

