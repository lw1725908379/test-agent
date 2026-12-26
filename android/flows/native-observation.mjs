/**
 * Read-only native preflight observation for the Android device layer.
 * Layer: flows; binds a walk device by `serial` and reports sanitized display
 * facts plus the configured account, without logging in or claiming scene
 * ownership. Side effects (device binding/verification) belong to the device
 * handle returned to the caller, who owns its cleanup.
 */
// A foreground Activity does not establish live account or scene ownership.
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {readAccountConfig} from './account.mjs';

/**
 * Bind `adb`/`serial` (and optional `packageName`) into a device handle and
 * collect read-only display facts. Fails closed with `env-block` when display
 * metadata or account isolation is unavailable. Returns {device,
 * expectedOpenid, observation}; account/scene association and the Unity oracle
 * stay explicitly unverified for the caller to establish separately. The
 * device handle's lifecycle is the caller's.
 */
export async function observeNativeDevice({adb,serial,packageName}) {
  const device=await bindWalkDevice({adb,serial,packageName});
  const model=await device.run(['shell','getprop','ro.product.model']);
  const physical=(await device.run(['shell','wm','size'])).match(/Physical size:\s*(\d+)x(\d+)/);
  const density=(await device.run(['shell','wm','density'])).match(/Physical density:\s*(\d+)/);
  if(!physical || !density) throw new Error('env-block: display metadata');
  const {openid}=await readAccountConfig().catch(() => { throw new Error('env-block: account isolation unavailable'); });
  await device.verify();
  return {device,expectedOpenid:openid,observation:{
    device:{model:/^[\w .-]{1,40}$/.test(model)?model:'unknown',foreground:'HybridUnityActivity',
      physicalWidth:Number(physical[1]),physicalHeight:Number(physical[2]),densityDpi:Number(density[1])},
    configuredAccountIsolation:'verified-against-pc-baseline', deviceAccountAssociation:'unverified',
    sceneOwnership:'unverified', oracle:{status:'unavailable',loc:null,kol:null,spit:null,escaped:null,guideDone:null},
  }};
}
