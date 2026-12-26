/*
 * Offline unit tests for walk-geometry.mjs: camera-relative steering,
 * off-route rejection within the progress window, and end-of-route speed taper.
 * Pure math only; no device or game state is involved.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWalkGeometry } from "./walk-geometry.mjs";

const suggest = createWalkGeometry([[0, 0], [0, 20]]);
test("camera rotation changes relative input while the route stays fixed", () => {
  const sample = { x: 0, z: 5, speed: 2, cameraYaw: 0 };
  assert.deepEqual(suggest(sample).direction, { right: 0, forward: 1 });
  assert.equal(suggest({ ...sample, cameraYaw: 90 }).direction.right, -1);
});

test("rejects off-route positions and crossing branches outside the progress window", () => {
  assert.equal(suggest({ x: 4, z: 5, speed: 0, cameraYaw: 0 }).ok, false);
  const loop = createWalkGeometry([[0, 0], [0, 20], [2, 20], [2, 0]]);
  const sample = loop({ x: 2, z: 2, speed: 1, cameraYaw: 0 }, 2);
  assert.equal(sample.s, 2);
});

test("optional lookahead override changes aiming while remaining bounded", () => {
  const corner = createWalkGeometry([[0, 0], [0, 20], [20, 20]]);
  const sample = { x: 0, z: 17, speed: 0, cameraYaw: 0 };
  const normal = corner(sample);
  const long = corner(sample, null, { lookaheadM: 4 });
  assert.equal(normal.lookahead, 0.9);
  assert.equal(long.lookahead, 4);
  assert.notEqual(Math.round(long.direction.right * 1000), Math.round(normal.direction.right * 1000));
  const straight = createWalkGeometry([[0, 0], [0, 20]]);
  const extreme = straight({ x: 0, z: 5, speed: 0, cameraYaw: 0 }, null, { lookaheadM: 99 });
  assert.equal(extreme.lookahead, 6);
  assert.throws(() => corner(sample, null, { lookaheadM: NaN }), /Invalid walk sample/);
});

test("lookahead aim exposes the world-space point ahead on the route", () => {
  const straight = createWalkGeometry([[0, 0], [0, 20]]);
  const aim = straight({ x: 0, z: 5, speed: 2, cameraYaw: 90 });
  assert.ok(Math.abs(aim.aim.x) < 1e-9);
  assert.ok(Math.abs(aim.aim.z - 6.2) < 1e-9);
  const corner = createWalkGeometry([[0, 0], [0, 20], [20, 20]]);
  const long = corner({ x: 0, z: 17, speed: 0, cameraYaw: 0 }, null, { lookaheadM: 4 });
  assert.ok(long.aim.x > 0 && Math.abs(long.aim.z - 20) < 1e-9);
  assert.equal(straight({ x: 0, z: 20, speed: 0, cameraYaw: 0 }).targetSpeed, 0);
});

test("slows near the end and commands zero speed at route exhaustion", () => {
  const sample = { x: 0, speed: 2, cameraYaw: 0 };
  assert.ok(suggest({ ...sample, z: 19 }).targetSpeed < suggest({ ...sample, z: 5 }).targetSpeed);
  assert.equal(suggest({ ...sample, z: 20 }).targetSpeed, 0);
  assert.throws(() => suggest({ ...sample, z: 5, cameraYaw: undefined }));
});
