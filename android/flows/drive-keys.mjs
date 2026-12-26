/**
 * Differential continuous driving-key state machine (flows layer, injected).
 *
 * Product evidence: the drive HUD is `buttons` mode and `render/touch/pad.ts`
 * keeps one `pressed` entry per pointerId, while `render/touch/gestures.ts:196-200`
 * maps held buttons to carLeft/carRight/carForward/carBackward. A single-pointer
 * scrcpy channel cannot hold throttle and steer together, so the product's own
 * `host_key_state` bridge (`ui-overlay/originalUiApp.ts:2185-2240,2536-2540`)
 * is used via `keyState({code,down})`; `clearKeys()` releases everything.
 *
 * Pure state machine over injected adapters: no device I/O, no DOM, no game
 * state/yaw/intent writes. Only changed codes are sent and any unverified
 * receipt is fail-closed so `runDriveClosedLoop` never drives on a stale hold.
 */
export const DRIVE_KEY_CODES = Object.freeze({
  forward: 'KeyW', backward: 'KeyS', left: 'KeyA', right: 'KeyD',
});

/** Desired held codes from one tracking-layer command. Pure. */
export function desiredDriveKeys({dir = 0, throttle = false, brake = false} = {}) {
  const wanted = new Set();
  if (brake) wanted.add(DRIVE_KEY_CODES.backward);
  else if (throttle) wanted.add(DRIVE_KEY_CODES.forward);
  if (dir > 0) wanted.add(DRIVE_KEY_CODES.right);
  else if (dir < 0) wanted.add(DRIVE_KEY_CODES.left);
  return wanted;
}

/** Ordered key-state changes from `held` to `wanted`. Pure. */
export function diffDriveKeys(held, wanted) {
  const current = held instanceof Set ? held : new Set(held ?? []);
  const next = wanted instanceof Set ? wanted : new Set(wanted ?? []);
  const changes = [];
  for (const code of current) if (!next.has(code)) changes.push({code, down: false});
  for (const code of next) if (!current.has(code)) changes.push({code, down: true});
  return changes;
}

/**
 * Create the injected `drive` adapter for `runDriveClosedLoop`.
 * `keyState`/`clearKeys` must return `{sent:true}` on success; `record` is the
 * caller's evidence sink. `release()` is for cleanup/finally.
 */
export function createDriveKeyAdapter({keyState, clearKeys = null, record = async () => {}} = {}) {
  if (typeof keyState !== 'function' || (clearKeys !== null && typeof clearKeys !== 'function') ||
      typeof record !== 'function')
    throw new Error('env-block: drive-keys-arguments-invalid');
  const held = new Set();
  return {
    held,
    async drive(command = {}) {
      const wanted = desiredDriveKeys(command);
      const changes = diffDriveKeys(held, wanted);
      for (const change of changes) {
        const receipt = await keyState(change);
        if (!receipt?.sent) return {ok: false, method: 'product-host-key-state', changes};
      }
      for (const {code, down} of changes) down ? held.add(code) : held.delete(code);
      if (changes.length) await record({stage: 'drive-keys', changes, held: [...held]});
      return {ok: true, method: 'product-host-key-state', changes: changes.length, held: [...held]};
    },
    async release() {
      if (typeof clearKeys !== 'function') return {ok: false, reason: 'env-block: drive-key-clear-unavailable'};
      const receipt = await clearKeys();
      const ok = receipt?.sent === true;
      if (ok) held.clear();
      return {ok, reason: ok ? null : 'env-block: drive-key-release-unverified'};
    },
  };
}
