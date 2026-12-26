/*
 * Real-device motion probe entry (flows layer). Binds the authorized walk
 * device, confirms Android/PC identity isolation, reads live Unity samples and
 * optionally follows a manifest route to a stand point via walk-coach. Owns
 * opening/closing the motion and touch channels in a finally block; evidence
 * is emitted only through the injected record callback.
 */
import { bindWalkDevice, openWalkMotion } from '../device/walk-motion.mjs';
import { openWalkTouch } from '../device/walk-touch.mjs';
import { readAccountConfig } from './account.mjs';
import { walkToStandPoint } from './walk-coach.mjs';

/**
 * Bind the authorized device, confirm Android/PC account isolation, then read a
 * burst of live Unity samples. With no manifest this is a motion-ready probe;
 * with a validated manifest whose scene/map match the sample, it opens touch and
 * drives walkToStandPoint. `record` is the sole evidence sink and `signal` can
 * cancel before touch. Owns motion/touch cleanup in finally; throws on config or
 * scene mismatch.
 */
export async function runWalkProbe({ adb, serial, packageName, manifest, serverJar, signal, record = () => {} }) {
  const device = await bindWalkDevice({ adb, serial, packageName });
  record({ event:'device-bound', foreground:'HybridUnityActivity' });
  // The configured Android and PC identities are verified to be distinct.
  let openid;
  try { ({ openid } = await readAccountConfig()); }
  catch { throw new Error('motion-account-config-unavailable'); }
  const motion = await openWalkMotion(device, { expectedOpenid:openid });
  let touch;
  try {
    let sample;
    for (let i=0; i<6; i++) {
      sample = await motion.readUnitySample({ timeoutMs: i === 0 ? 2500 : 300, signal });
      // The proof used to check account ownership is stripped by the reader.
      record({ event:'motion', sample });
    }
    await device.verify();
    if (!manifest) return { status:'motion-ready', accountMatch:true, scene:sample.scene };
    const { route, calibration } = manifest;
    if (!route || !calibration || route.scene !== sample.scene || route.map !== sample.map)
      throw new Error('walk-route-scene-mismatch');
    signal?.throwIfAborted();
    touch = await openWalkTouch(device, { serverJar, calibration });
    const result = await walkToStandPoint({ motion, touch, route, record, signal });
    await device.verify();
    return result;
  } finally {
    motion.close();
    await touch?.close();
  }
}
