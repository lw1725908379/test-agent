/**
 * Read-only (optionally tap) detector for the Unity "inmate dossier" intake popup.
 * Layer: helper used by popup-daemon.mjs when the shell page is not available.
 * I/O: runs adb to inspect foreground Activity and capture a screenshot, then
 * PowerShell visual-ocr.ps1 to parse labels; taps only when allowTap is true and
 * the target is still fresh. `seen` is caller-owned dismissal state.
 */
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const component='com.lqoasispteltd.redname.hybrid/com.forgeax.packager.chromium.HybridUnityActivity';
const ocr=fileURLToPath(new URL('../tools/visual-ocr.ps1',import.meta.url));
/**
 * Derive a screen-space tap point from one full-region `intake-skip` label, or null.
 * Requires the inmate-dossier hint, exactly one valid label and finite in-bounds
 * geometry; returns rounded centre coordinates in pixels.
 */
export function intakeTarget(frame) {
  if (!frame.uiHints?.includes('inmate-dossier')) return null;
  const candidates=frame.knownLabels?.filter(x=>x.tag==='intake-skip'&&x.region==='full')??[];
  if(candidates.length!==1)return null;
  const {x,y,w,h}=candidates[0];
  if(![x,y,w,h,frame.width,frame.height].every(Number.isFinite)||x<0||y<0||w<=0||h<=0||x+w>frame.width||y+h>frame.height)return null;
  return {x:Math.round(x+w/2),y:Math.round(y+h/2)};
}
/**
 * One Unity popup scan. Returns a stable status code; 'not-unity' when the Hybrid
 * Activity is not foreground, 'unity-intake-tapped' only after a fresh, unchanged
 * target is confirmed and (allowTap) tapped. Re-reads the frame before tapping to
 * avoid acting on stale coordinates. `adb`/`serial` identify the device; `seen`
 * tracks dismissal across calls.
 */
export function scanUnityPopup({adb,serial,seen,allowTap=false}) {
  // Run an adb command with a bounded timeout and buffer; throws on failure.
  const run=(...args)=>execFileSync(adb,['-s',serial,...args],{timeout:8000,maxBuffer:24*1024*1024});
  // Return the ActivityRecord hash of the top HybridUnityActivity, or undefined.
  const foreground=()=>run('shell','dumpsys','activity','activities').toString().split('\n')
    .find(x=>x.includes('topResumedActivity')&&x.includes(component))?.match(/ActivityRecord\{(\S+)/)?.[1];
  const activity=foreground();
  if(!activity){seen.clicked=false;return 'not-unity';}
  // Capture the screen and OCR it into a frame object; consumes the screencap as stdin.
  const read=()=>JSON.parse(execFileSync('powershell.exe',['-NoProfile','-File',ocr],{
    input:run('exec-out','screencap','-p'),encoding:'utf8',timeout:10000,stdio:['pipe','pipe','ignore'],
  }));
  const frame=read();
  if(!frame.uiHints?.includes('inmate-dossier')) {
    if(seen.clicked){seen.clicked=false;return 'unity-intake-dismissed';}
    return 'unity-scanning-no-intake';
  }
  if(seen.clicked)return 'unity-intake-awaiting-dismissal';
  const candidate=intakeTarget(frame);
  if(!candidate)return 'unity-intake-target-unavailable';
  if(!allowTap)return 'unity-intake-observed';
  const fresh=intakeTarget(read());
  if(!fresh||Math.hypot(fresh.x-candidate.x,fresh.y-candidate.y)>12||foreground()!==activity)return 'unity-intake-target-changed';
  seen.clicked=true;
  run('shell','input','tap',String(fresh.x),String(fresh.y));
  return 'unity-intake-tapped';
}
