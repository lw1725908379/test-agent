/*
 * Device/session runtime adapter for one direction case (flows layer). Binds
 * the walk device, confirms account isolation, opens motion, validates P0 state
 * and invokes performDirectionMotion with injected providers. Owns the motion
 * and touch lifecycles in finally, and translates binding/oracle failures into
 * env-block / oracle-invalid / data-precondition contracts.
 */
import {bindWalkDevice,openWalkMotion} from '../device/walk-motion.mjs';
import {readAccountConfig} from './account.mjs';
import {boundedFailureOperation,performDirectionMotion} from './move-direction.mjs';

// Providers are deliberately not inferred from a saved path, a screenshot, or
// an ADB acknowledgement. The installed App currently provides none of them.
const installedAppProviders={readSpot:null,openCalibratedTouch:null,captureRedacted:null};

/**
 * Close an injected touch channel under a bounded failure operation and fail
 * closed: any failure or timeout throws env-block: direction-touch-cleanup-unverified
 * instead of claiming cleanup succeeded.
 */
export async function closeDirectionTouch(touch) {
  try {await boundedFailureOperation(()=>touch.close());}
  catch {throw new Error('env-block: direction-touch-cleanup-unverified');}
}

/**
 * Bind the device, confirm account isolation, open motion, read a six-sample P0
 * burst, then validate roam/map/action and the injected providers before handing
 * off to performDirectionMotion. Binding/read failures are remapped to
 * env-block/oracle-invalid; missing safe-spot, calibration or redaction providers
 * fail closed. Owns motion and touch cleanup in finally; `record` is the sole
 * evidence sink.
 */
export async function runDirectionCase({adb,serial,direction,record,providers=installedAppProviders}) {
  if(typeof record!=='function') throw new Error('env-block: direction-evidence-unavailable');
  let device,openid;
  try { device=await bindWalkDevice({adb,serial}); }
  catch(error) { throw new Error(`env-block: ${/^walk-[\w-]+$/.test(error.message)?error.message:'device-unavailable'}`); }
  try { ({openid}=await readAccountConfig()); }
  catch { throw new Error('env-block: account-isolation-unavailable'); }
  let motion,touch;
  try {
    try {
      motion=await openWalkMotion(device,{expectedOpenid:openid});
      for(let n=0;n<6;n++) {
        const s=await motion.readUnitySample({timeoutMs:n===0?2500:300});
        await record({event:'p0-sample',sample:s});
      }
    } catch(error) {
      const code=/^motion-[\w-]+$/.test(error.message)?error.message:'motion-reader-unavailable';
      throw new Error(`oracle-invalid: ${code}`);
    }
    const before=await motion.readUnitySample();
    await record({event:'preflight',sample:before});
    if(!before.action) throw new Error('oracle-invalid: movement-action-state-unavailable');
    if(before.map!=='roam') throw new Error('data-precondition: not-in-roam');
    if(typeof providers.readSpot!=='function') throw new Error('oracle-invalid: current-safe-spot-reader-unavailable');
    if(typeof providers.openCalibratedTouch!=='function') throw new Error('env-block: joystick-calibration-unavailable');
    if(typeof providers.captureRedacted!=='function') throw new Error('env-block: screenshot-redaction-unavailable');
    touch=await providers.openCalibratedTouch(device,before);
    return await performDirectionMotion({motion,touch,direction,record,
      verifyForeground:()=>device.verify(),readSpot:s=>providers.readSpot(device,s),
      capture:phase=>providers.captureRedacted(device,phase)});
  } finally {
    try { if(touch) await closeDirectionTouch(touch); }
    finally { motion?.close(); }
  }
}
