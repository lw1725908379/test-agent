/**
 * scrcpy single-pointer touch layer for the Android walk-coach loop and
 * bounded right-side drag gestures.
 *
 * Encodes scrcpy v3.3.4 inject-touch events and exposes one sticky virtual
 * joystick and one bounded drag/release controller over an ADB-forwarded
 * control socket. It calls no game API: x/y are Android display pixels and the
 * game still interprets real touch input. Owns the pushed server jar, the
 * allocated forward, the app_process child and the socket; `close` sends a
 * safety UP then releases exactly those resources created by this run. Used by
 * flows/qa-walk-run.mjs and facing verification.
 */
import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolveAndroidRunPolicy } from '../framework/runtime-policy.mjs';

export const scrcpyVersion = '3.3.4';

// scrcpy v3.3.4 ControlMessage.TYPE_INJECT_TOUCH_EVENT. Pointer ID 0 is a
// finger, not the mouse sentinel. A second Android pointer is supported for
// explicit multitouch cases (e.g. holding an interaction while moving away).
/**
 * Encode one 32-byte TYPE_INJECT_TOUCH_EVENT packet.
 * `action` 0/1/2 = DOWN/UP/MOVE; `pointerId` defaults to 0 (finger) and the final
 * word is pressure (0xFFFF default while touching, 0 on UP). x/y are physical
 * display pixels and must lie inside w/h; w/h fit in 16 bits. Throws
 * `walk-touch-packet` on invalid input.
 * @returns {Buffer}
 */
export function encodeTouch(action, {x,y}, {w,h}, pointerId = 0) {
  if (![0,1,2].includes(action) || ![x,y,w,h].every(Number.isInteger) ||
      !Number.isInteger(pointerId) || pointerId < 0 || pointerId > 31 ||
      w > 65535 || h > 65535 || x < 0 || y < 0 || x >= w || y >= h)
    throw new Error('walk-touch-packet');
  const data = Buffer.alloc(32);
  data[0] = 2;
  data[1] = action;
  data.writeBigUInt64BE(BigInt(pointerId), 2);
  data.writeUInt32BE(x, 10);
  data.writeUInt32BE(y, 14);
  data.writeUInt16BE(w, 18);
  data.writeUInt16BE(h, 20);
  data.writeUInt16BE(action === 1 ? 0 : 65535, 22);
  return data;
}

/**
 * Create a single-pointer virtual joystick over an injected-touch writer.
 * `calibration` (physical display w/h, center x/y, radius, all integers) is
 * validated once and pinned; `assertDisplay` rejects a changed display before
 * any write. `setStick` sends DOWN on first use then MOVE, refuses concurrent
 * writes or a latched release failure, and cancels a late MOVE if a safety UP
 * advanced the generation. `releaseStick` coalesces concurrent calls into one
 * UP and latches failure so cleanup cannot be silently considered done. No
 * socket/process is owned here - the caller owns the writer.
 * @returns {{assertDisplay:Function,setStick:Function,releaseStick:Function}}
 */
export function createStick({ write, calibration, downSettleMs = 0, moveRepeatDelayMs = 0, pointerId = 0 }) {
  // Optional bounded settle/repeat makes a new DOWN and its first MOVE land in
  // separate frames; every extra write is generation-checked against safety UP.
  if (![downSettleMs, moveRepeatDelayMs].every(n => Number.isInteger(n) && n >= 0 && n <= 200)
      || !Number.isInteger(pointerId) || pointerId < 0 || pointerId > 31)
    throw new Error('walk-stick-settle-invalid');
  const { w,h,x,y,radius } = calibration;
  if (![w,h,x,y,radius].every(Number.isInteger) || w > 65535 || h > 65535 ||
      radius <= 0 || x-radius < 0 || y-radius < 0 || x+radius >= w || y+radius >= h)
    throw new Error('walk-stick-calibration');
  const display = {w,h};
  const center = {x,y};
  // Pin calibration to one display geometry; a rotation or size change
  // invalidates all subsequent coordinate math.
  const assertDisplay = (width, height) => {
    if (w !== width || h !== height) throw new Error('walk-display-changed');
  };
  let point, generation = 0, moving = false, releasing, releaseFailed = false;
  return {
    assertDisplay,
    async setStick({right,forward}, sample) {
      // Axes are normalized [-1,1]; reject out-of-range vectors and any write
      // while a release is pending or has previously failed.
      assertDisplay(sample.w, sample.h);
      if (![right,forward].every(Number.isFinite) || Math.hypot(right,forward) > 1.000001)
        throw new Error('walk-stick-vector');
      if (moving || releasing || releaseFailed) throw new Error('walk-stick-busy');
      const started = generation;
      moving = true;
      try {
        let initial = false;
        if (!point) {
          initial = true;
          point = center;
          await write(encodeTouch(0, point, display, pointerId));
          if (started !== generation) throw new Error('walk-stick-cancelled');
          if (downSettleMs > 0) await sleep(downSettleMs);
        }
        // A safety release can run while DOWN/interval is in flight. Never send
        // a late MOVE after that UP, even if the pending write eventually resolves.
        if (started !== generation) throw new Error('walk-stick-cancelled');
        point = {x:Math.round(x + radius*right),y:Math.round(y - radius*forward)};
        await write(encodeTouch(2, point, display, pointerId));
        if (started !== generation) throw new Error('walk-stick-cancelled');
        if (initial && moveRepeatDelayMs > 0) {
          await sleep(moveRepeatDelayMs);
          if (started !== generation) throw new Error('walk-stick-cancelled');
          await write(encodeTouch(2, point, display, pointerId));
          if (started !== generation) throw new Error('walk-stick-cancelled');
        }
      } finally { moving = false; }
    },
    // Coalesce concurrent releases into one Promise; a failed UP latches so a
    // later release cannot claim success without a real write.
    async releaseStick() {
      if (releasing) return releasing;
      if (releaseFailed) throw new Error('walk-touch-release-unverified');
      generation++;
      if (!point) return;
      const last = point;
      point = undefined;
      releasing = Promise.resolve().then(() => write(encodeTouch(1, last, display, pointerId)))
        .catch(error => { releaseFailed = true; throw error; });
      try { await releasing; } finally { releasing = undefined; }
    },
  };
}

/**
 * Create a bounded single-finger drag controller over an injected touch writer.
 * `drag(spec,{signal})` sends DOWN at x/y, interpolated MOVEs to x+dxPx/y+dyPx,
 * then UP; every failure attempts one safety UP at the last point and reports
 * whether release could be verified. `release()` sends one safety UP if a
 * pointer is still down and latches failure so 清理 cannot be silently
 * considered complete. No socket/process is owned here.
 * @returns {{assertDisplay:Function,drag:Function,release:Function,state:Function}}
 */
export function createDrag({write, calibration, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), pointerId = 0}) {
  if (typeof write !== 'function') throw new Error('walk-drag-writer-required');
  const {w, h, x, y, radius} = calibration ?? {};
  if (![w, h, x, y, radius].every(Number.isInteger) || !Number.isInteger(pointerId) || pointerId < 0 || pointerId > 31 || w > 65535 || h > 65535 ||
      radius <= 0 || x - radius < 0 || y - radius < 0 || x + radius >= w || y + radius >= h)
    throw new Error('walk-stick-calibration');
  const display = {w, h};
  const assertDisplay = (width, height) => {
    if (w !== width || h !== height) throw new Error('walk-display-changed');
  };
  let point = null, releasing = null, failed = false, generation = 0;
  return {
    assertDisplay,
    async drag(spec = {}, {signal} = {}) {
      if (releasing || failed) throw new Error('walk-touch-busy');
      const startX = spec?.x, startY = spec?.y;
      const dxPx = Number.isFinite(spec?.dxPx) ? Math.round(spec.dxPx) : 0;
      const dyPx = Number.isFinite(spec?.dyPx) ? Math.round(spec.dyPx) : 0;
      const durationMs = Number.isFinite(spec?.durationMs) && spec.durationMs >= 0 ? spec.durationMs : 60;
      const start = {x: startX, y: startY};
      const end = {x: startX + dxPx, y: startY + dyPx};
      if (![start.x, start.y, end.x, end.y].every(Number.isInteger) ||
          (dxPx === 0 && dyPx === 0) ||
          start.x < 0 || start.y < 0 || start.x >= w || start.y >= h ||
          end.x < 0 || end.y < 0 || end.x >= w || end.y >= h)
        throw new Error('walk-drag-point-invalid');
      if (signal?.aborted) throw Object.assign(new Error('walk-drag-cancelled'), {delivered: false, released: false, cancelled: true});
      const gen = ++generation;
      const steps = Math.max(2, Math.min(12, Math.round(durationMs / 16) || 2));
      let delivered = false, released = false;
      point = start;
      const writeChecked = async (action, pos) => {
        if (gen !== generation) throw new Error('walk-drag-cancelled');
        await write(encodeTouch(action, pos, display, pointerId));
      };
      try {
        await writeChecked(0, start);
        delivered = true;
        for (let i = 1; i <= steps; i += 1) {
          if (signal?.aborted) throw new Error('walk-drag-cancelled');
          const frac = i / steps;
          const pos = {
            x: Math.round(start.x + (end.x - start.x) * frac),
            y: Math.round(start.y + (end.y - start.y) * frac),
          };
          await writeChecked(2, pos);
          if (i < steps && durationMs > 0) await sleep(durationMs / steps);
        }
        if (gen !== generation) throw new Error('walk-drag-cancelled');
        await write(encodeTouch(1, end, display, pointerId));
        released = true;
        point = null;
        return {delivered: true, released: true, cancelled: false, touchRequests: steps + 2, steps,
          method: 'scrcpy-drag', start: {...start}, end: {...end}};
      } catch (error) {
        const cancelled = /cancelled/i.test(String(error?.message ?? ''));
        if (delivered && !released) {
          generation += 1;
          try {
            await write(encodeTouch(1, point ?? start, display, pointerId));
            released = true;
            point = null;
          } catch { failed = true; }
        }
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
          delivered, released, cancelled,
        });
      } finally {
        if (released) point = null;
      }
    },
    async release() {
      if (failed) throw new Error('walk-touch-release-unverified');
      if (releasing) return releasing;
      if (!point) return {released: true, alreadyReleased: true};
      const active = point;
      generation += 1;
      releasing = (async () => {
        try {
          await write(encodeTouch(1, active, display, pointerId));
          point = null;
          return {released: true};
        } catch (error) {
          failed = true;
          throw error;
        } finally {
          releasing = null;
        }
      })();
      return releasing;
    },
    state() {
      return {pointerDown: point !== null, releasing: releasing !== null, failed};
    },
  };
}

/**
 * One sticky virtual finger over scrcpy's pointerId field. Different pointer
 * ids can stay down at once; the Android server converts secondary DOWN/UP to
 * ACTION_POINTER_DOWN/UP while retaining the other active pointer.
 */
export function createTouchPointer({write, calibration, pointerId = 0}) {
  if (typeof write !== 'function' || !Number.isInteger(pointerId) || pointerId < 0 || pointerId > 31)
    throw new Error('walk-touch-pointer-invalid');
  const {w, h} = calibration ?? {};
  if (![w, h].every(Number.isInteger) || w <= 0 || h <= 0 || w > 65535 || h > 65535)
    throw new Error('walk-touch-pointer-display-invalid');
  const display = {w, h};
  let point = null, busy = false, failed = false;
  const validPoint = value => value && Number.isInteger(value.x) && Number.isInteger(value.y)
    && value.x >= 0 && value.y >= 0 && value.x < w && value.y < h;
  const send = async (action, value) => {
    if (busy || failed) throw new Error(failed ? 'walk-touch-pointer-release-unverified' : 'walk-touch-pointer-busy');
    busy = true;
    try { await write(encodeTouch(action, value, display, pointerId)); }
    catch (error) { failed = true; throw error; }
    finally { busy = false; }
  };
  return {
    async press(value) {
      if (point) throw new Error('walk-touch-pointer-already-down');
      if (!validPoint(value)) throw new Error('walk-touch-pointer-point-invalid');
      await send(0, value);
      point = {...value};
      return {pressed: true, pointerId, point: {...point}};
    },
    async move(value) {
      if (!point) throw new Error('walk-touch-pointer-not-down');
      if (!validPoint(value)) throw new Error('walk-touch-pointer-point-invalid');
      await send(2, value);
      point = {...value};
      return {moved: true, pointerId, point: {...point}};
    },
    async release() {
      if (failed) throw new Error('walk-touch-pointer-release-unverified');
      if (!point) return {released: true, alreadyReleased: true, pointerId};
      const current = point;
      await send(1, current);
      point = null;
      return {released: true, alreadyReleased: false, pointerId};
    },
    state() { return {pointerDown: point !== null, pointerId, failed}; },
  };
}

/**
 * Connect to the local scrcpy control socket and wait for its dummy byte.
 * Bounds the handshake to 250ms; rejects on error, early close, or a wrong
 * byte, and destroys the socket on failure so no half-open handle leaks.
 * @returns {Promise<import('node:net').Socket>}
 */
function openSocket(port) {
  const socket = createConnection({host:'127.0.0.1', port});
  socket.setNoDelay(true);
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => socket.destroy(new Error('walk-touch-handshake')),250);
    socket.on('error', reject);
    socket.once('close', () => { clearTimeout(timer); reject(new Error('walk-touch-closed')); });
    socket.once('data', data => {
      clearTimeout(timer);
      if (data.length !== 1 || data[0] !== 0) socket.destroy(new Error('walk-touch-handshake'));
      else resolve(socket);
    });
  });
}

/**
 * Start a temporary scrcpy server on one authorized device and expose a stick.
 * Pushes `serverJar`, allocates one forward, launches a 700s-bounded app_process
 * child (specs may run up to 600s; the previous 75s bound expired mid-run on
 * long portal recordings and left stick/pointer touches stuck down), and
 * connects the single-pointer control channel. `close` sends a
 * safety UP, then removes only the allocated forward, kills only this child,
 * and deletes only the pushed jar; a failed cleanup throws
 * `walk-touch-cleanup-unverified`, including when the initial setup failed.
 * @param {Object} device bound device with verify/run/start
 * @param {string} opts.serverJar local scrcpy server jar
 * @param {Object} opts.calibration physical display/center/radius
 * @returns {Promise<Object>} stick helpers plus `close`
 */
export async function openWalkTouch(device, { serverJar, calibration, policy = resolveAndroidRunPolicy(), socketTimeoutMs = 4000 }) {
  if (!serverJar) throw new Error('walk-scrcpy-server-required');
  if (!Number.isSafeInteger(socketTimeoutMs) || socketTimeoutMs < 100 || socketTimeoutMs > 15000)
    throw new Error('walk-touch-socket-timeout-invalid');
  let socket, child, port, stick, secondaryStick, drag, pointer, secondaryPointer;
  let pushed = false, serverFailed = false;
  // Writes are bounded to 200ms; a timeout destroys the socket so a stuck
  // control channel cannot leave a held touch behind.
  const writePacket = packet => new Promise((resolve,reject) => {
    if (!socket?.writable) { reject(new Error('walk-touch-disconnected')); return; }
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('walk-touch-write-timeout'));
    }, 200);
    socket.write(packet, err => {
      clearTimeout(timer);
      if (err) reject(new Error('walk-touch-write-failed'));
      else resolve();
    });
  });
  stick = createStick({ calibration, downSettleMs:policy.walk.touchDownSettleMs,
    moveRepeatDelayMs:policy.walk.touchMoveRepeatMs, write: writePacket });
  secondaryStick = createStick({calibration, downSettleMs:policy.walk.touchDownSettleMs,
    moveRepeatDelayMs:policy.walk.touchMoveRepeatMs, pointerId: 1, write: writePacket});
  drag = createDrag({ calibration, write: writePacket });
  pointer = createTouchPointer({calibration, pointerId: 0, write: writePacket});
  secondaryPointer = createTouchPointer({calibration, pointerId: 1, write: writePacket});
  await device.verify();
  const id = (randomBytes(4).readUInt32BE() & 0x7fffffff).toString(16).padStart(8,'0');
  const remote = '/data/local/tmp/rn-qa-walk-' + id + '.jar';
  // Release touch before tearing down transport; attempt every removal even
  // if an earlier one fails, and touch only this run's resources.
  const close = async () => {
    let failed = false;
    try { await stick.releaseStick(); } catch { failed = true; }
    try { await secondaryStick?.releaseStick(); } catch { failed = true; }
    try { await pointer?.release(); } catch { failed = true; }
    try { await secondaryPointer?.release(); } catch { failed = true; }
    try { await drag?.release(); } catch { failed = true; }
    socket?.end();
    if (port) {
      try { await device.run(['forward','--remove','tcp:'+port]); } catch { failed = true; }
    }
    child?.kill(); // Only this run's ADB shell and forward are owned here.
    if (pushed) {
      try { await device.run(['shell','rm','-f',remote]); } catch { failed = true; }
    }
    if (failed) throw new Error('walk-touch-cleanup-unverified');
  };
  try {
    await device.run(['push',serverJar,remote], 5000);
    pushed = true;
    const result = await device.run(['forward','tcp:0','localabstract:scrcpy_'+id]);
    if (!/^\d{1,5}$/.test(result) || Number(result) < 1 || Number(result) > 65535)
      throw new Error('walk-touch-forward');
    port = Number(result);
    // Bound the lifetime of just our app_process, including failure before
    // accept(). Android's shell timeout also covers an abandoned host run.
    child = device.start(['shell','timeout','700','env','CLASSPATH='+remote,
      'app_process','/','com.genymobile.scrcpy.Server',scrcpyVersion,
      'scid='+id,'tunnel_forward=true','display_id=0','video=false','audio=false',
      'control=true','send_dummy_byte=true','send_device_meta=false',
      'clipboard_autosync=false','cleanup=false','power_on=false']);
    child.stdout.resume();
    // A dead server stops socket retries and triggers cleanup.
    child.once('error', () => { serverFailed = true; });
    child.once('exit', () => { serverFailed = true; });
    const deadline = Date.now() + socketTimeoutMs;
    while (!socket && !serverFailed && Date.now() < deadline) {
      socket = await openSocket(port).catch(() => undefined);
      if (!socket) await sleep(100);
    }
    if (!socket || serverFailed) throw new Error('walk-touch-server-unavailable');
    return {...stick, drag: drag.drag, release: drag.release, dragState: drag.state,
      pointer, secondaryPointer, secondaryStick, close};
  } catch (error) {
    await close().catch(() => { throw new AggregateError([error], 'walk-touch-cleanup-unverified'); });
    throw error;
  }
}
