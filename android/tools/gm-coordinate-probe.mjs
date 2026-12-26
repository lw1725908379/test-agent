/**
 * Single-run diagnostic of the product F2 debug/GM dock: observes whether the
 * coordinate widget can be revealed, records a JSON event trail, and restores
 * the dock in finally. Sends only the documented F2 toggle and a tap on the
 * mini control; saves no GM operation, gameplay command, screenshot, raw tree
 * or credential. Layer: manual diagnostic; requires RN_ANDROID_RUN_ID plus the
 * walk-device env vars, and writes only android/.reports/runs/<id>/result.json.
 */
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {boxesClose,readNativeHierarchy} from '../device/native-ui.mjs';
import {projectGmDock} from '../flows/gm-dock-observation.mjs';

const id=process.env.RN_ANDROID_RUN_ID;
if(!id || !/^[a-z0-9-]+$/.test(id)) throw new Error('gm-probe-run-id');
const dir=resolve('android/.reports/runs',id), target=resolve(dir,'result.json');
await mkdir(dir,{recursive:true});
const report={schemaVersion:1,runId:id,status:'in-progress',method:'native-debug-dock-read',
  keyRequests:0,touchRequests:0,tpRequests:0,screenshotsSaved:0,events:[]};
// Persist the report to result.json: 'wx' creates it once at start, 'w' rewrites on each event.
const save=(flag='w')=>writeFile(target,JSON.stringify(report,null,2)+'\n',{flag});
await save('wx');

// Observe the GM dock from a read-only native hierarchy dump; saves no touch or raw tree.
const capture=async device=>projectGmDock(await readNativeHierarchy(device));
let device,changed=false;
try {
  device=await bindWalkDevice({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL});
  const before=await capture(device);
  report.events.push({stage:'before',sample:before});await save();
  if(before.status!=='observed' || !before.brokerVisible) throw new Error('scene-ui-unverified');
  if(before.miniCount || before.gmCount || before.coordinateCount) {
    report.status='dock-already-visible';
  } else {
    // F2 is the product's documented debug-dock toggle, not a gameplay action.
    await device.verify();
    report.keyRequests++;report.events.push({stage:'debug-toggle-requested'});await save();
    await device.run(['shell','input','keyevent','KEYCODE_F2']);
    await delay(250);
    let after=await capture(device);
    report.events.push({stage:'after-toggle',sample:after});await save();
    changed=Boolean(after.miniCount===1 || after.gmCount===1 || after.coordinateCount===1);
    if(!changed) report.status='debug-toggle-unobserved';
    else {
      if(after.miniCount===1 && after.miniBox) {
        const again=await capture(device);
        report.events.push({stage:'mini-recheck',sample:again});await save();
        if(again.miniCount!==1 || again.rotation!==after.rotation || !boxesClose(after.miniBox,again.miniBox,5))
          throw new Error('debug-control-unstable');
        await device.verify();
        const {x,y,w,h}=again.miniBox;
        report.touchRequests++;report.events.push({stage:'expand-debug-requested'});await save();
        await device.run(['shell','input','touchscreen','tap',String(Math.round(x+w/2)),String(Math.round(y+h/2))]);
        await delay(250);
        after=await capture(device);
        report.events.push({stage:'after-expand',sample:after});await save();
      }
      report.status=after.coordinateCount===1?'coordinate-visible':'coordinate-unavailable';
    }
  }
} catch(error) {
  report.status='blocked';
  report.reason=/^[\w-]+$/.test(error.message)?error.message:'gm-probe-failed';
} finally {
  if(changed && device) {
    try {
      const beforeRestore=await capture(device);
      report.events.push({stage:'before-restore',sample:beforeRestore});await save();
      if(!(beforeRestore.miniCount===1 || beforeRestore.gmCount===1 || beforeRestore.coordinateCount===1))
        throw new Error('debug-restore-state-unverified');
      await device.verify();
      report.keyRequests++;report.events.push({stage:'restore-debug-requested'});await save();
      await device.run(['shell','input','keyevent','KEYCODE_F2']);
      await delay(250);
      const restored=await capture(device);
      report.events.push({stage:'after-restore',sample:restored});
      report.restore=restored.status==='observed' && !restored.miniCount && !restored.gmCount && !restored.coordinateCount
        ?'observed-hidden':'unverified';
    } catch {report.restore='unverified';}
  } else report.restore=report.status==='debug-toggle-unobserved'?'unverified':'not-needed';
  await save();
}
console.log(JSON.stringify(report));
