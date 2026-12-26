/*
 * Offline tests for face-geometry.mjs: shortest-signed target yaw, distinct
 * camera/body verdicts, and bounded drag conversion from observed gain. Pure
 * math; no device or game state.
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateFacing,chooseFacingDrag} from './face-geometry.mjs';

test('computes target yaw and keeps camera and body verdicts distinct',()=>{
  const r=evaluateFacing({player:{x:0,z:0},target:{x:1,z:0},cameraYawRad:Math.PI/2,actorYawRad:0});
  assert.equal(r.desiredYawRad,Math.PI/2);
  assert.equal(r.cameraAligned,true);
  assert.equal(r.actorAligned,false);
  assert.equal(evaluateFacing({player:{x:0,z:0},target:{x:1,z:0},cameraYawRad:0}).actorAligned,null);
});

test('uses the shortest signed angle at the pi boundary and rejects coincident targets',()=>{
  const r=evaluateFacing({player:{x:0,z:0},target:{x:-0.01,z:-1},cameraYawRad:Math.PI-0.01,actorYawRad:0});
  assert.ok(Math.abs(r.cameraErrorRad)<0.03);
  assert.throws(()=>evaluateFacing({player:{x:1,z:2},target:{x:1,z:2},cameraYawRad:0}),/face-target-too-close/);
});

test('converts signed yaw correction using observed drag gain and caps its size',()=>{
  assert.equal(chooseFacingDrag({cameraErrorRad:0.5,calibration:{dxPx:20,deltaYawRad:-0.1},maxStepPx:50}).dxPx,-50);
  assert.equal(chooseFacingDrag({cameraErrorRad:-0.2,calibration:{dxPx:20,deltaYawRad:-0.1},maxStepPx:100}).dxPx,40);
  assert.equal(chooseFacingDrag({cameraErrorRad:0.03}).aligned,true);
  assert.throws(()=>chooseFacingDrag({cameraErrorRad:0.5,calibration:{dxPx:20,deltaYawRad:0}}),/face-drag-calibration-unavailable/);
});
