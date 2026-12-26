/**
 * Unity walk-motion binding and logcat reader (read-only).
 *
 * Binds to the foreground HybridUnityActivity on one authorized device and
 * reads test-only walk frames from a PID-scoped logcat stream, calibrated
 * against /proc/uptime for conservative sample ages. Verifies the account
 * proof and binding stability before emitting a sample to the walk-coach loop.
 * Owns a persistent clock shell and a logcat child; `close` kills only those
 * started by this run. No touch input is sent. Consumed by flows/qa-walk-run.mjs.
 */
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const exec = promisify(execFile);
const defaultPackage = 'com.lqoasispteltd.redname.hybrid';
const unityClass = 'com.forgeax.packager.chromium.HybridUnityActivity';
export const motionTag = 'RnQaWalkV1';
const uint = n => Number.isSafeInteger(n) && n >= 0;

// The wire object is untrusted. Keep only the known fields for reports.
/**
 * Decode and shape-check one walk frame without trusting the wire object.
 * Times are device elapsed ms; rejects malformed ids/proof, out-of-range
 * vectors or display dimensions, and an inconsistent optional action block.
 * Throws `motion-malformed` or `motion-action-malformed` on any violation.
 * @returns {Object} sample with scene/proof/map/seq/t/actor/w/h/xyz/vx/vz/
 *   cameraYaw/speed/input/active/action; no unknown fields are retained
 */
export function decodeWalkMotion(line) {
  let s;
  try { s = JSON.parse(line); } catch { throw new Error('motion-malformed'); }
  if (!s || s.v !== 1 || typeof s.scene !== 'string' || !/^[a-f0-9]{32}$/.test(s.scene) ||
      typeof s.proof !== 'string' || !/^[a-f0-9]{64}$/.test(s.proof) ||
      typeof s.map !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/.test(s.map) ||
      !uint(s.seq) || !uint(s.t) || !uint(s.actor) || !uint(s.w) || !uint(s.h) ||
      s.w < 2 || s.h < 2 || s.w > 65535 || s.h > 65535 ||
      ![s.x, s.y, s.z, s.vx, s.vz, s.yaw, s.right, s.forward].every(Number.isFinite) ||
      [s.right, s.forward].some(n => Math.abs(n) > 1) || Math.abs(s.yaw) > 180 ||
      typeof s.active !== 'boolean') throw new Error('motion-malformed');
  const { scene, proof, map, seq, t, actor, w, h, x, y, z, vx, vz, yaw, right, forward, active } = s;
  const fields=['actorYaw','grounded','crouched','swimming','inVehicle'];
  const present=fields.filter(key => Object.hasOwn(s,key)).length;
  if (present && (present!==fields.length || !Number.isFinite(s.actorYaw) || Math.abs(s.actorYaw)>180 ||
      fields.slice(1).some(key=>typeof s[key]!=='boolean'))) throw new Error('motion-action-malformed');
  const action=present ? {actorYaw:s.actorYaw,grounded:s.grounded,crouched:s.crouched,
    swimming:s.swimming,inVehicle:s.inVehicle} : null;
  return { scene, proof, map, seq, t, actor, w, h, x, y, z, vx, vz, cameraYaw: yaw,
    speed: Math.hypot(vx, vz), input: { right, forward }, active, action };
}

/**
 * Assert a decoded sample is fresh, active and consistent with the previous.
 * `deviceMsUpper` is a conservative device-clock ceiling in ms; `maxAgeMs`
 * caps staleness. When a previous sample exists, seq/time must strictly
 * increase and scene/map/actor/display must not change. Returns the sample
 * with `ageMsUpper`, or throws a `motion-*` error.
 */
export function assertWalkMotion(s, previous, { deviceMsUpper, maxAgeMs }) {
  if (!s) throw new Error('motion-unavailable');
  const age = deviceMsUpper - s.t;
  if (!Number.isFinite(age) || age < 0 || age > maxAgeMs) throw new Error('motion-stale');
  if (previous && ['scene', 'map', 'actor', 'w', 'h'].some(k => s[k] !== previous[k]))
    throw new Error('motion-binding-changed');
  if (!s.active) throw new Error('motion-inactive');
  if (previous && (s.seq <= previous.seq || s.t <= previous.t)) throw new Error('motion-repeated');
  return { ...s, ageMsUpper: age };
}

/**
 * Resolve exactly one PID for the given component from `dumpsys activity top`.
 * Throws `walk-unity-pid` when zero or several processes match, so a
 * backgrounded or duplicated Activity cannot be mistaken for the live one.
 * @returns {string} the single PID as a string
 */
export function resolveUnityActivityPid(top, component) {
  const pids = new Set();
  for (const line of top.split(/\r?\n/)) {
    const row = /^\s*ACTIVITY (\S+).*?\bpid=(\d+)\b/.exec(line);
    if (row?.[1] === component && Number(row[2]) > 0) pids.add(row[2]);
  }
  if (pids.size !== 1) throw new Error('walk-unity-pid');
  return [...pids][0];
}

/**
 * Bind to the single authorized device with HybridUnityActivity foreground.
 * Validates serial/package syntax and exclusive device ownership, resolves the
 * Activity PID once, and returns helpers. `verify` re-checks foreground and PID
 * before sensitive reads; `start` spawns a long-lived ADB child whose lifecycle
 * belongs to the caller. No forward is created here.
 * @param {Object} opts
 * @param {string} [opts.packageName] RED NAME package to bind
 * @returns {Promise<{run:Function,verify:Function,pid:string,start:Function}>}
 */
export async function bindWalkDevice({ adb, serial, packageName = defaultPackage }) {
  if (!adb || !serial || !/^[\w.:-]+$/.test(serial)) throw new Error('walk-device-required');
  if (typeof packageName !== 'string' || !/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/.test(packageName))
    throw new Error('walk-package-invalid');
  const activity = packageName + '/' + unityClass;
  // Promisified ADB exec with bounded timeout/output; any failure is normalized
  // to `walk-adb-failed` rather than leaking raw stderr.
  const read = async (args, timeout = 2000) => {
    try { return (await exec(adb, args, { timeout, maxBuffer: 2 ** 20, windowsHide: true })).stdout.trim(); }
    catch { throw new Error('walk-adb-failed'); }
  };
  const run = (args, timeout) => read(['-s', serial, ...args], timeout);
  const devices = (await read(['devices'])).split(/\r?\n/).filter(x => /\sdevice$/.test(x));
  if (devices.length !== 1 || devices[0].split(/\s+/)[0] !== serial)
    throw new Error('walk-device-ownership');
  // Require the Unity Activity, not the Chromium shell, to be top-resumed.
  const foreground = async () => {
    const status = await run(['shell','dumpsys','activity','activities']);
    if (!status.split(/\r?\n/).some(x => x.includes('topResumedActivity') && x.includes(activity + ' ')))
      throw new Error('walk-unity-not-foreground');
  };
  // HybridUnityActivity runs separately from the Chromium shell. Resolve its
  // PID from the Activity record after checking the actual foreground.
  const getPid = async () => {
    await foreground();
    return resolveUnityActivityPid(await run(['shell','dumpsys','activity','top']),activity);
  };
  const pid = await getPid();
  // Re-resolve the PID so a process restart invalidates this binding.
  const verify = async () => {
    if (await getPid() !== pid) throw new Error('walk-unity-process-changed');
  };
  // Spawn a long-lived ADB child; the caller owns and must kill it.
  return { run, verify, pid, start: (args, { stdin = false } = {}) => spawn(adb, ['-s', serial, ...args], {
    windowsHide: true, stdio: [stdin ? 'pipe' : 'ignore','pipe','ignore'],
  }) };
}

/**
 * Keep one ADB shell open and sample /proc/uptime on demand.
 * `read(timeoutMs)` writes a tick, waits for the device clock line, and returns
 * `{started, upper, elapsed}` where `upper` is a conservative ms ceiling.
 * Concurrent or post-failure reads are refused. `close` ends the shell and
 * kills the child - only this run's process is owned.
 */
function openBootClock(device) {
  // Keep a shell open so every calibration does not include ADB startup.
  const clock = device.start(['shell','-T','while read -r rn_probe; do cat /proc/uptime; done'], {stdin:true});
  const lines = createInterface({input:clock.stdout});
  let pending, dead = false;
  // Poison the clock on shell error/exit or malformed output; a pending read
  // is rejected so no stale clock value can be reused.
  const fail = () => {
    dead = true;
    pending?.reject(new Error('motion-clock-unavailable'));
  };
  clock.on('error', fail);
  clock.on('exit', fail);
  clock.stdin.on('error', fail);
  // Resolve the one pending read with boot-time ms plus one decimal tick.
  lines.on('line', line => {
    const seconds = /^([0-9]+\.[0-9]{2})\s/.exec(line)?.[1];
    if (!seconds) { fail(); return; }
    pending?.resolve(Number(seconds) * 1000 + 10);
  });
  return {
    // One outstanding read at a time; the timer bounds the round trip and the
    // finally block clears the pending slot on both success and failure.
    async read(timeoutMs) {
      if (dead || pending) throw new Error('motion-clock-unavailable');
      const started = performance.now();
      let timer;
      try {
        const upper = await new Promise((resolve,reject) => {
          pending = {resolve,reject};
          timer = setTimeout(fail,timeoutMs);
          clock.stdin.write('tick\n');
        });
        return { started, upper, elapsed:performance.now() - started };
      } finally {
        clearTimeout(timer);
        pending = undefined;
      }
    },
    close() { lines.close(); clock.stdin.end(); clock.kill(); },
  };
}

/**
 * Open a logcat-based walk reader for one expected openid.
 * Warms the persistent clock shell, calibrates a conservative device clock,
 * then watches PID-scoped logcat frames. Each frame's hash proof must match
 * sha256(scene + '\n' + expectedOpenid) or the stream faults. `readUnitySample`
 * returns only fresh, active, changing samples and honours an AbortSignal;
 * `close` kills the logcat child and clock shell created here.
 * @param {Object} opts
 * @param {number} [opts.maxAgeMs=240] sample age bound in ms (<=1000)
 * @returns {Promise<{readUnitySample:Function,close:Function}>}
 */
export async function openWalkMotion(device, { expectedOpenid, maxAgeMs = 240 } = {}) {
  if (typeof expectedOpenid !== 'string' || !expectedOpenid) throw new Error('motion-expected-account-required');
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0 || maxAgeMs > 1000)
    throw new Error('motion-age-limit');
  let latest, fault, previous;
  let clockLowerHost, clockDeviceUpper, clockUntil;
  const clock = openBootClock(device);
  // Reject slow calibration (RTT over min(120, maxAgeMs/2)); bracket the device
  // clock between host times and keep it valid for 2s.
  const refreshClock = async () => {
    const { started, upper, elapsed } = await clock.read(150);
    if (elapsed > Math.min(120,maxAgeMs/2)) throw new Error('motion-clock-unavailable');
    // Android elapsedRealtime and /proc/uptime use boot time. Bracket the read by the
    // host clock and add one /proc decimal tick to obtain a conservative upper age.
    clockLowerHost = started;
    clockDeviceUpper = upper;
    clockUntil = started + 2000;
  };
  try {
    await clock.read(1200); // Warm up the persistent shell before measuring RTT.
    await refreshClock();
  } catch (error) {
    clock.close();
    throw error;
  }
  const child = device.start(['logcat','-b','main','--pid=' + device.pid,'-v','raw','-T','1', motionTag + ':I','*:S']);
  // A dead logcat child faults the stream so reads fail closed.
  child.once('error', () => { fault = 'motion-stream-error'; });
  child.once('exit', () => { fault = 'motion-stream-ended'; });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    // logcat may include its buffer divider. Raw vendor/App output is never retained.
    if (/^-+ (?:beginning of|switch to) /.test(line) || !line.trim()) return;
    try {
      const { proof, ...sample } = decodeWalkMotion(line);
      // Bind the frame to the expected account; a proof mismatch faults the
      // whole stream instead of emitting an unauthenticated sample.
      if (createHash('sha256').update(sample.scene + '\n' + expectedOpenid).digest('hex') !== proof) {
        fault = 'motion-account-mismatch';
        return;
      }
      latest = sample;
    } catch { fault = 'motion-malformed'; }
  });
  return {
    // Return the next fresh, active, changing sample within timeoutMs, or throw
    // a fault/timeout error; a ring-buffer frame from startup is not a live sample.
    async readUnitySample({ timeoutMs = 300, signal } = {}) {
      const end = performance.now() + timeoutMs;
      for (;;) {
        signal?.throwIfAborted();
        if (fault) throw new Error(fault);
        const now = performance.now();
        if (now >= end) throw new Error('motion-fresh-frame-timeout');
        if (now >= clockUntil) { await refreshClock(); continue; }
        if (latest && (!previous || latest.seq !== previous.seq || latest.scene !== previous.scene ||
            latest.actor !== previous.actor || latest.map !== previous.map ||
            latest.w !== previous.w || latest.h !== previous.h || !latest.active)) {
          const deviceMsUpper = clockDeviceUpper + now - clockLowerHost + 2;
          // An old ring-buffer record on startup is not a live sample.
          if (previous || deviceMsUpper - latest.t <= maxAgeMs) {
            previous = assertWalkMotion(latest, previous, { deviceMsUpper, maxAgeMs });
            return previous;
          }
        }
        await sleep(Math.min(12, end - now), undefined, { signal });
      }
    },
    close() { lines.close(); child.kill(); clock.close(); },
  };
}
