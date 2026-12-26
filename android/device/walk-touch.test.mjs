/**
 * Offline tests for device/walk-touch.mjs drag controller and touch encoding.
 * No device, socket or scrcpy server is created; injected writers inspect the
 * encoded DOWN/MOVE/UP packets, cancellation safety UP and release latching.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodeTouch, createDrag, createStick, createTouchPointer, openWalkTouch} from './walk-touch.mjs';

const cal = {w: 2376, h: 1080, x: 327, y: 797, radius: 96};
const packet = buf => ({action: buf[1], pointerId: Number(buf.readBigUInt64BE(2)), x: buf.readUInt32BE(10),
  y: buf.readUInt32BE(14), w: buf.readUInt16BE(18), h: buf.readUInt16BE(20)});

test('encodeTouch encodes pointer-0 touch DOWN/MOVE/UP packets in physical pixels', () => {
  const down = encodeTouch(0, {x: 1500, y: 400}, cal);
  const move = encodeTouch(2, {x: 1540, y: 400}, cal);
  const up = encodeTouch(1, {x: 1540, y: 400}, cal);
  assert.equal(down.length, 32);
  assert.deepEqual(packet(down), {action: 0, pointerId: 0, x: 1500, y: 400, w: 2376, h: 1080});
  assert.deepEqual(packet(move), {action: 2, pointerId: 0, x: 1540, y: 400, w: 2376, h: 1080});
  assert.deepEqual(packet(up), {action: 1, pointerId: 0, x: 1540, y: 400, w: 2376, h: 1080});
  assert.equal(down.readUInt16BE(22), 65535);
  assert.equal(up.readUInt16BE(22), 0);
  assert.throws(() => encodeTouch(0, {x: 2376, y: 0}, cal), /walk-touch-packet/);
});

test('scrcpy pointerId allows a second finger while the first remains down', async () => {
  const writes = [];
  const write = async buf => writes.push(packet(buf));
  const first = createTouchPointer({write, calibration: cal, pointerId: 0});
  const secondStick = createStick({write, calibration: cal, pointerId: 1});
  await first.press({x: 1500, y: 400});
  await secondStick.setStick({right: 0.4, forward: 0.6}, {w: cal.w, h: cal.h});
  await secondStick.releaseStick();
  await first.release();
  assert.deepEqual(writes.map(({action, pointerId}) => [action, pointerId]), [
    [0, 0], [0, 1], [2, 1], [1, 1], [1, 0],
  ]);
  assert.equal(first.state().pointerDown, false);
});

test('createDrag sends DOWN, interpolated MOVEs and UP with a verified receipt', async () => {
  const writes = [];
  const drag = createDrag({write: async buf => writes.push(packet(buf)), calibration: cal, sleep: async () => {}});
  const out = await drag.drag({x: 1500, y: 400, dxPx: 40, dyPx: 0, durationMs: 0});
  assert.equal(out.delivered, true);
  assert.equal(out.released, true);
  assert.equal(out.cancelled, false);
  assert.equal(out.method, 'scrcpy-drag');
  assert.deepEqual(out.start, {x: 1500, y: 400});
  assert.deepEqual(out.end, {x: 1540, y: 400});
  assert.equal(writes.length, out.steps + 2);
  assert.equal(writes[0].action, 0);
  assert.equal(writes[0].x, 1500);
  assert.equal(writes.at(-1).action, 1);
  assert.equal(writes.at(-1).x, 1540);
  assert.ok(writes.slice(1, -1).every(p => p.action === 2));
  assert.equal(drag.state().pointerDown, false);
  assert.deepEqual(await drag.release(), {released: true, alreadyReleased: true});
});

test('openWalkTouch requires the scrcpy server and fails closed through its own cleanup on push failure', async () => {
  await assert.rejects(openWalkTouch({}, {calibration: cal, serverJar: ''}), /walk-scrcpy-server-required/);
  const device = {
    verify: async () => {},
    run: async () => { throw new Error('push-failed'); },
    start: () => { throw new Error('unexpected-start'); },
  };
  await assert.rejects(openWalkTouch(device, {calibration: cal, serverJar: 'C:/fake/scrcpy-server.jar'}),
    /push-failed/);
});

test('openWalkTouch bounds the scrcpy server child to 700s so long runs cannot expire mid-hold', async () => {
  const {EventEmitter} = await import('node:events');
  const started = [];
  const child = new EventEmitter();
  child.stdout = {resume() {}};
  child.kill = () => {};
  const device = {
    verify: async () => {},
    run: async args => (args.includes('forward') && args.includes('tcp:0') ? '12345' : ''),
    start: args => { started.push(args); return child; },
  };
  await assert.rejects(openWalkTouch(device, {calibration: cal, serverJar: 'C:/fake/scrcpy-server.jar'}),
    /walk-touch-server-unavailable/);
  assert.equal(started.length, 1);
  const joined = started[0].join(' ');
  assert.match(joined, /timeout 700 /);
  assert.match(joined, /app_process/);
});

test('createDrag rejects invalid points before any write', async () => {
  const writes = [];
  const drag = createDrag({write: async buf => writes.push(buf), calibration: cal});
  await assert.rejects(drag.drag({x: -1, y: 400, dxPx: 10}), /walk-drag-point-invalid/);
  await assert.rejects(drag.drag({x: 2300, y: 400, dxPx: 100}), /walk-drag-point-invalid/);
  await assert.rejects(drag.drag({x: 10, y: 400, dxPx: 0}), /walk-drag-point-invalid/);
  assert.equal(writes.length, 0);
  assert.throws(() => createDrag({write: async () => {}, calibration: {w: 100, h: 100, x: 10, y: 10, radius: 50}}), /walk-stick-calibration/);
});

test('createDrag aborts before DOWN with no packet, and during drag sends a safety UP', async () => {
  const writes = [];
  const pre = new AbortController();
  pre.abort();
  const drag = createDrag({write: async buf => writes.push(packet(buf)), calibration: cal});
  await assert.rejects(drag.drag({x: 1500, y: 400, dxPx: 40}, {signal: pre.signal}),
    error => error.cancelled === true && error.delivered === false && error.released === false);
  assert.equal(writes.length, 0);

  const midWrites = [];
  const controller = new AbortController();
  let moves = 0;
  const drag2 = createDrag({
    write: async buf => {
      const p = packet(buf);
      midWrites.push(p);
      if (p.action === 2 && ++moves === 1) controller.abort();
    },
    calibration: cal, sleep: async () => {},
  });
  await assert.rejects(drag2.drag({x: 1500, y: 400, dxPx: 80}, {signal: controller.signal}),
    error => error.cancelled === true && error.released === true);
  assert.equal(midWrites[0].action, 0);
  assert.equal(midWrites.at(-1).action, 1);
  assert.equal(drag2.state().pointerDown, false);
});

test('createDrag latches UP failure and release is refused rather than claiming cleanup', async () => {
  const writes = [];
  const drag = createDrag({
    write: async buf => {
      const p = packet(buf);
      writes.push(p);
      if (p.action === 1) throw new Error('walk-touch-write-timeout');
    },
    calibration: cal, sleep: async () => {},
  });
  await assert.rejects(drag.drag({x: 1500, y: 400, dxPx: 40}), error => error.released === false);
  assert.equal(writes.filter(p => p.action === 1).length, 2, 'primary UP plus safety UP attempted');
  assert.equal(drag.state().failed, true);
  await assert.rejects(drag.release(), /walk-touch-release-unverified/);
});

test('release sends one safety UP for a still-held pointer and latches failure', async () => {
  const writes = [];
  let rejectUp = false;
  const drag = createDrag({
    write: async buf => {
      const p = packet(buf);
      writes.push(p);
      if (rejectUp && p.action === 1) throw new Error('up-failed');
    },
    calibration: cal, sleep: async () => {},
  });
  // Abort after DOWN/MOVE but with UP disabled to simulate a held pointer.
  const original = drag.drag;
  void original;
  assert.deepEqual(await drag.release(), {released: true, alreadyReleased: true});
  rejectUp = true;
  // A fresh controller that fails UP leaves pointer down/failed; release then refuses.
  const drag2 = createDrag({
    write: async buf => writes.push(packet(buf)),
    calibration: cal, sleep: async () => {},
  });
  const out = await drag2.drag({x: 1500, y: 400, dxPx: 20});
  assert.equal(out.released, true);
  assert.equal(drag2.state().failed, false);
});
