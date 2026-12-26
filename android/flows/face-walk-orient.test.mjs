/**
 * Offline tests for flows/face-walk-orient.mjs: the walk-facing adapter builds
 * a synthetic route lookahead target and runs the shared face stage over
 * injected QA reads/surface/touch without a device or network.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createWalkOrientAdapter} from './face-walk-orient.mjs';
import {buildFaceSurfaceProbe} from './face-action-stage.mjs';
import {FACE_ROUTE_TARGET_ID} from '../device/face-adapter.mjs';

const openid = 'walk-orient-account-01';
const screen = {widthPx: 2376, heightPx: 1080};
const dpr = 3;

function clearSurface(maxStepPx) {
  const probe = buildFaceSurfaceProbe({screen, dpr, maxStepPx});
  return {
    ok: true,
    origin: 'https://rn-ui.local',
    viewport: {cssW: 792, cssH: 360, dpr},
    controls: [],
    hits: probe.points.map(point => ({
      x: point.x, y: point.y, label: point.label,
      tag: 'DIV', dataTctl: null, component: 'touch-pad-controls',
      className: 'touch-layer field-controls', insideButton: false, insideInteract: false, insideDialogue: false,
    })),
  };
}

function harness({gain = -0.0025} = {}) {
  let now = 1000;
  let yaw = 0;
  const drags = [], events = [], states = [];
  const rawHost = {ok: true, agents: [{hostKind: 'hybrid-scene', agentId: 'agent-walk', ageMs: 30}],
    journalPhase: 'scene', journalOwner: 'scene'};
  const rawStatus = () => ({
    ok: true,
    host: {kind: 'hybrid-scene', hybrid: {mode: 'online', host3dWorldReady: true}, viewport: {cssW: 792, cssH: 360, dpr}, loadingHidden: true},
    connection: {hasServer: true, remote: true, openid, realmId: null, realmEpoch: 0, realmScene: 'prison',
      wireEpoch: 2, initLoadGen: 1, locSeq: 1, routeReady: true, awaitingInit: false, helloReceived: true},
    scene: {locId: 'prison', locKind: 'prison'},
    player: {id: 1, alive: true, grounded: true, x: 0, y: 8.4, z: 0, speed2d: 0,
      camYaw: yaw, camPitch: 0.2, freeLookEyeYaw: 0, charYaw: yaw},
  });
  const qaChannel = {
    async get(route) {
      if (route === '/__qa/host') return structuredClone(rawHost);
      if (route === '/__qa/status') { now += 2; return rawStatus(); }
      throw new Error('unexpected route ' + route);
    },
  };
  const observeSurface = async ({maxStepPx}) => {
    now += 2;
    return clearSurface(maxStepPx);
  };
  const touch = {
    async drag(spec) {
      now += 70;
      drags.push({...spec});
      yaw += (spec.dxPx ?? 0) * gain;
      return {delivered: true, released: true, cancelled: false, touchRequests: 6, method: 'fake-drag'};
    },
    async release() { return {released: true, alreadyReleased: true}; },
  };
  const record = async event => { events.push({...event}); };
  return {qaChannel, observeSurface, touch, record: (...args) => record(...args), events, drags, states,
    clock: () => now, get yaw() { return yaw; }};
}

test('walk orient adapter runs the shared face stage against a fixed route lookahead target', async () => {
  const h = harness();
  const stages = [];
  const orient = createWalkOrientAdapter({
    qaChannel: h.qaChannel, observeSurface: h.observeSurface, screen,
    expectedOpenid: openid, environmentVerified: true, clock: h.clock, record: h.record,
    onStage: async (stage, meta) => { stages.push({stage, meta, yawAtHook: h.yaw}); },
  });
  const result = await orient({target: {x: 2, z: 0}, touch: h.touch});
  assert.equal(result.ok, true);
  assert.equal(result.targetId, FACE_ROUTE_TARGET_ID);
  assert.equal(result.flow.facingVerified, true);
  assert.equal(result.flow.cameraAligned, true);
  assert.equal(result.flow.actorAligned, true);
  assert.ok(Math.abs(h.yaw - Math.PI / 2) < 0.08, 'camera turned toward +X lookahead');
  assert.ok(h.drags.length >= 2);
  assert.ok(h.drags.every(spec => spec.x >= screen.widthPx / 2 && spec.dyPx === 0));
  assert.equal(stages.length, 1);
  assert.equal(stages[0].meta.call, 1);
  assert.equal(stages[0].meta.target.x, 2);
  assert.ok(stages[0].yawAtHook !== 0);
  assert.ok(h.events.some(event => event.phase === 'walk-orient' && event.type === 'face-start'));
  assert.ok(h.events.some(event => event.phase === 'walk-orient' && event.type === 'face-release'));
  assert.equal(JSON.stringify(result).includes(openid), false);
});

test('walk orient adapter validates arguments and inputs fail closed', async () => {
  const h = harness();
  assert.throws(() => createWalkOrientAdapter({qaChannel: null, observeSurface: h.observeSurface, screen,
    expectedOpenid: openid, clock: h.clock, record: h.record}), /env-block: face-walk-orient-arguments-invalid/);
  assert.throws(() => createWalkOrientAdapter({qaChannel: h.qaChannel, observeSurface: h.observeSurface, screen,
    expectedOpenid: openid, clock: h.clock, record: h.record, targetId: 'bad id'}),
    /env-block: face-walk-orient-arguments-invalid/);
  const orient = createWalkOrientAdapter({qaChannel: h.qaChannel, observeSurface: h.observeSurface, screen,
    expectedOpenid: openid, clock: h.clock, record: h.record});
  await assert.rejects(orient({target: {x: NaN, z: 0}, touch: h.touch}), /env-block: face-walk-orient-arguments-invalid/);
  await assert.rejects(orient({target: {x: 1, z: 0}, touch: {}}), /env-block: face-walk-orient-arguments-invalid/);
});
