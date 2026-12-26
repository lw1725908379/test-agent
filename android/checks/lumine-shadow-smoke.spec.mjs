/*
 * Lumine read-only shadow smoke check (checks layer). Requires an explicitly
 * leased model endpoint and a bound device, feeds a read-only visual sample to
 * the synthetic Python model and asserts a shadow-wait response. Sends no touch
 * and makes no business assertion; owns only local temp visual/model JSON and
 * result.json under info.outputPath, while model side effects belong to the
 * leased service.
 */
import {test,expect} from '@playwright/test';
import {execFile} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {readVisualSample} from '../tools/visual-sidecar.mjs';

const exec=promisify(execFile);
const modelScript=fileURLToPath(new URL('../tools/lumine-synthetic-smoke.py',import.meta.url));

test('Android Unity broker dialogue: Lumine read-only shadow',async({},info)=>{
  const runId=process.env.RN_ANDROID_RUN_ID;
  const endpoint=process.env.RN_LUMINE_SMOKE_ENDPOINT;
  const result={runId,status:'blocked',businessPassed:false,touchRequests:0,phoneImagesSent:false};
  try {
    if (!endpoint || process.env.RN_LUMINE_SMOKE_EXCLUSIVE!=='confirmed') throw new Error('model-lease-required');
    const health=await fetch(new URL('/health',endpoint),{signal:AbortSignal.timeout(4000)});
    const body=await health.json();
    if(!health.ok || body.status!=='ok' || body.engine!=='sash' || body.busy!==false) throw new Error('model-unavailable');
    const device=await bindWalkDevice({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL});
    const visual=await readVisualSample(device);
    const labels=visual.knownLabels.filter(r=>r.tag==='broker-label' && r.region==='full');
    if(labels.length!==1 || !visual.knownLabels.some(r=>r.tag==='broker-dialogue-line' && r.region==='full' &&
        r.y>=labels[0].y+labels[0].h)) throw new Error('broker-dialogue-not-observed');
    result.captureMs=visual.captureMs;result.ocrMs=visual.ocrMs;
    const input=info.outputPath('visual.json'),output=info.outputPath('model.json');
    await writeFile(input,JSON.stringify({runId,status:'visual-observed',touchSent:false,screenshotsSaved:0,samples:[visual]})+'\n');
    await exec(process.env.RN_SMOKE_PYTHON||'python',[modelScript,'--endpoint',endpoint,
      '--visual-evidence',input,'--output',output],{timeout:20_000,windowsHide:true});
    const model=JSON.parse(await readFile(output,'utf8'));
    result.modelStatus=model.status;result.modelElapsedMs=model.elapsedMs;
    expect(model.sourceRunId).toBe(runId);
    expect(model.phoneImagesSent).toBe(false);
    expect(model.status).toBe('shadow-wait-observed');
    await device.verify();
    result.status='shadow-passed';
    result.scope='real device OCR, synthetic render, real model wait; no touch or business assertion';
  } catch(error) {
    result.reason=/^[a-z-]+$/.test(error?.message??'')?error.message:'shadow-check-failed';
    throw error;
  } finally {
    await writeFile(info.outputPath('result.json'),JSON.stringify(result,null,2)+'\n');
  }
});
