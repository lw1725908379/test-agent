import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateLennyFacing, alignLennyFacing} from './face-lenny.mjs';

const status = ({x=111.927,z=279.56,camYaw=3.1416,charYaw=3.1416,locId='motel',routeReady=true}={}) => ({
  ok:true, scene:{locId}, connection:{routeReady},
  player:{x,z,camYaw,charYaw},
  target:{id:'lenny', x:110.8, z:279.4},
});

test('evaluateLennyFacing computes desired yaw and verdicts from QA status', () => {
  const s = status();
  const out = evaluateLennyFacing({status:s, stand:{target:s.target}, targetId:'lenny', expectedScene:'motel'});
  assert.equal(out.ok, true);
  assert.equal(out.facing.actorAligned, false); // 180° back is NOT facing the NPC
  assert.ok(Math.abs(out.facing.actorErrorRad) > 0.2);
  const facing = status({charYaw:out.facing.desiredYawRad, camYaw:out.facing.desiredYawRad});
  const ok = evaluateLennyFacing({status:facing, stand:{target:facing.target}, targetId:'lenny'});
  assert.equal(ok.facing.actorAligned, true);
  assert.equal(ok.facing.cameraAligned, true);
});

test('evaluateLennyFacing fails closed on missing oracle or wrong scene', () => {
  assert.equal(evaluateLennyFacing({status:null}).status, 'oracle-invalid');
  assert.ok(evaluateLennyFacing({status:status({locId:'prison'}), expectedScene:'motel'}).reasons.includes('face-scene-mismatch'));
  assert.ok(evaluateLennyFacing({status:status({routeReady:false})}).reasons.includes('face-route-not-ready'));
});

test('alignLennyFacing drives bounded drags to actor alignment with injected deps', async () => {
  const target = {id:'lenny', x:110.8, z:279.4};
  const desired = Math.atan2(target.x-111.927, target.z-279.56);
  let yaw = 3.1416;
  const reads = [];
  const read = async () => {
    reads.push(yaw);
    return {ok:true, scene:{locId:'motel'}, connection:{routeReady:true},
      player:{x:111.927,z:279.56,camYaw:yaw,charYaw:yaw}, target};
  };
  let released = false;
  const touch = {
    drag: async ({dxPx}) => { yaw = wrapPi(yaw + dxPx*0.005); return {delivered:true}; },
    release: async () => { released = true; },
  };
  const out = await alignLennyFacing({read, touch, targetId:'lenny', screen:{widthPx:2376,heightPx:1080},
    maxSteps:8, maxPx:150, settleMs:0, sleep:async()=>{}});
  assert.equal(out.ok, true);
  assert.equal(out.evidence.aligned, true);
  assert.ok(out.evidence.drags >= 1);
  assert.equal(released, true);
  assert.ok(Math.abs(out.evidence.final.actorErrorRad) <= 0.2);
});

function wrapPi(v) { return Math.atan2(Math.sin(v), Math.cos(v)); }

test('alignLennyFacing recalibrates the drag gain on every observed step (PC dragCalibration)', async () => {
  const target = {id:'lenny', x:110.8, z:279.4};
  let yaw = 3.1416, drags = 0;
  const calibrations = [];
  const read = async () => ({ok:true, scene:{locId:'motel'}, connection:{routeReady:true},
    player:{x:111.927,z:279.56,camYaw:yaw,charYaw:yaw}, target});
  const touch = {
    drag: async ({dxPx}) => {
      drags += 1;
      // Non-linear response: first probe is weak, later drags are stronger.
      const gain = drags === 1 ? 0.002 : 0.012;
      yaw = wrapPi(yaw + dxPx * gain);
      return {delivered:true};
    },
    release: async () => {},
  };
  const out = await alignLennyFacing({read, touch, targetId:'lenny',
    screen:{widthPx:2376,heightPx:1080}, maxSteps:6, maxPx:150, settleMs:0, sleep:async()=>{},
    record: async e => { if (e.event === 'face-drag') calibrations.push(e.gain); }});
  assert.equal(out.ok, true, out.reason);
  assert.ok(calibrations.length >= 2);
  assert.equal(calibrations.every(c => c && typeof c.deltaYawRad === 'number'), true);
  assert.ok(new Set(calibrations.map(c => Math.abs(c.deltaYawRad / c.dxPx))).size >= 2,
    'gain must be recomputed from each observed drag');
  assert.ok(Math.abs(out.evidence.final.actorErrorRad) <= 0.2);
});
