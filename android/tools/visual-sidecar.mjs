/**
 * Read-only visual sidecar: captures one or three PNG frames from the bound
 * walk device, pipes each to visual-ocr.ps1 and returns normalized observations
 * (dimensions, timings, UI hints, compass and known broker labels). Layer:
 * tools module exporting readVisualSample, also runnable standalone with
 * RN_ANDROID_RUN_ID to write .reports/runs/<id>/visual.json. No touch is sent
 * and no screenshot is saved to disk; the PNG lives only in memory/pipe.
 * Owns only the child processes it starts.
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindWalkDevice } from '../device/walk-motion.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const id = process.env.RN_ANDROID_RUN_ID;
const hints = new Set(['inmate-dossier','brand-broker','broadcast-camera','tray','continue-story','performance-label','boat-dock-objective']);
const labelTags = new Set(['broker-label','broker-reference','talk-action','broker-dialogue-line','broker-first-reply']);

/**
 * Buffer a child's stdout up to limit bytes within timeout ms; resolves with
 * the concatenated Buffer only on exit code 0, otherwise rejects with `error`.
 * Fail-closed on timeout, overflow, spawn error or non-zero exit: cancels the
 * timer and kills the child. Owns only the child passed in.
 */
function collect(child, { timeout, limit, error }) {
  return new Promise((resolve,reject) => {
    const parts = [];
    let size = 0;
    // Single stop path so timeout, overflow and spawn error share one cleanup;
    // repeat calls are harmless after the promise has settled.
    const stop = () => {
      clearTimeout(timer);
      child.kill();
      reject(new Error(error));
    };
    const timer = setTimeout(stop, timeout);
    // Count bytes before storing so an oversized capture stops even if close
    // never arrives; the final size is rechecked on close.
    child.stdout.on('data', part => {
      size += part.length;
      if (size > limit) stop();
      else parts.push(part);
    });
    child.once('error',stop);
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0 && size <= limit) resolve(Buffer.concat(parts));
      else reject(new Error(error));
    });
  });
}

/**
 * Capture one PNG from the verified device and return normalized visual facts:
 * width/height (px), captureMs/ocrMs (ms), recognized UI hints, compass reading
 * (degrees, 0..360 or null) and broker labels with integer, in-bounds boxes.
 * @param device a bound walk device; verify() is called before and after capture.
 * @throws on capture/OCR failure or a malformed OCR projection.
 * No touch is sent and no screenshot is persisted; the PNG stays in memory/pipe.
 */
export async function readVisualSample(device) {
  await device.verify();
  const started = performance.now();
  const png = await collect(device.start(['exec-out','screencap','-p']),{
    timeout:5000, limit:12 * 2**20, error:'visual-capture-failed',
  });
  const captureMs = Math.round(performance.now()-started);
  if (png.length < 33 || png.subarray(0,8).toString('hex') !== '89504e470d0a1a0a')
    throw new Error('visual-not-png');
  const child = spawn('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve(here,'visual-ocr.ps1')],{
    windowsHide:true,stdio:['pipe','pipe','ignore'],
  });
  const projected = collect(child,{timeout:18_000,limit:4096,error:'visual-ocr-failed'});
  // Ignore a write error (e.g. the OCR helper exits early); the collect promise
  // still decides the outcome via close/timeout.
  child.stdin.on('error',()=>{});
  child.stdin.end(png);
  let value;
  try { value = JSON.parse((await projected).toString('utf8')); }
  catch { throw new Error('visual-ocr-failed'); }
  await device.verify();
  const {width,height,ocrMs,hasRecognizableText,compassCardinalHits,compassReadingCandidateDeg} = value;
  if (width !== png.readUInt32BE(16) || height !== png.readUInt32BE(20) ||
      ![ocrMs,compassCardinalHits].every(Number.isSafeInteger) ||
      (compassReadingCandidateDeg !== null && !(Number.isInteger(compassReadingCandidateDeg) &&
        compassReadingCandidateDeg >= 0 && compassReadingCandidateDeg < 360)))
    throw new Error('visual-bad-projection');
  // Keep only known broker tags with integer, in-bounds boxes; unknown tags and
  // malformed geometry are dropped rather than asserted.
  const knownLabels=(Array.isArray(value.knownLabels) ? value.knownLabels : [])
    .filter(r=>labelTags.has(r?.tag)&&[r.x,r.y,r.w,r.h].every(Number.isSafeInteger)&&
      r.x>=0&&r.y>=0&&r.w>0&&r.h>0&&r.x+r.w<=width&&r.y+r.h<=height)
    .map(({tag,x,y,w,h,region})=>({tag,x,y,w,h,region:region==='action-rail'?'action-rail':'full'}));
  return {width,height,captureMs,ocrMs,hasRecognizableText:hasRecognizableText === true,
    recognizer:/^[A-Za-z-]{2,20}$/.test(value.language) ? value.language : 'unknown',
    uiHints:(Array.isArray(value.uiHints) ? value.uiHints : []).filter(x => hints.has(x)),
    compassCardinalHits,compassReadingCandidateDeg,knownLabels};
}

/**
 * Standalone entry point: bind the walk device, collect three read-only visual
 * samples, write visual.json (exclusive create) and log the result. Requires
 * RN_ANDROID_RUN_ID and the walk-device env vars; sets exitCode=1 on failure.
 */
async function main() {
  if (!id || !/^[a-z0-9-]+$/.test(id)) throw new Error('visual-run-id');
  const dir = resolve(here,'../.reports/runs',id);
  await mkdir(dir,{recursive:true});
  const result = {runId:id, mode:'visual-read-only', screenshotsSaved:0,
    touchSent:false, motionOracle:'unavailable', samples:[]};
  try {
    const device = await bindWalkDevice({
      adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL,
      packageName:process.env.RN_ANDROID_PACKAGE,
    });
    for (let i=0; i<3; i++) result.samples.push(await readVisualSample(device));
    result.status = 'visual-observed';
  } catch (error) {
    result.status = 'failed';
    result.reason = /^[\w-]+$/.test(error.message) ? error.message : 'visual-sidecar-failed';
    process.exitCode = 1;
  }
  await writeFile(resolve(dir,'visual.json'),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify(result));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(()=>{console.error('visual-sidecar-failed');process.exitCode=1;});
