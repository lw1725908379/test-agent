/**
 * Hybrid shell attachment layer for the Android test module.
 *
 * Owns the ADB forward and CDP connection used to reach the foreground RED
 * NAME Chromium shell page. It refuses to attach unless exclusive device
 * ownership, foreground Activity, package identity and a single unambiguous
 * page target all agree. Touch is delivered as real Android input taps (display
 * pixels), never by writing into the page. Consumed by login.mjs and
 * fixtures.mjs; `close` releases only the forward and browser this call made.
 */
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';

export const DEFAULT_PACKAGE = 'com.lqoasispteltd.redname.hybrid';
export const SHELL_ACTIVITY = 'com.forgeax.packager.chromium.MainActivity';
export const UNITY_ACTIVITY = 'com.forgeax.packager.chromium.HybridUnityActivity';

/**
 * Resolve the target package from the argument, RN_ANDROID_PACKAGE, or default.
 * Rejects non dotted Java-style names so a bad env value fails as an env-block
 * before any ADB command runs.
 * @param {string} [packageName]
 * @returns {string} validated package id
 * @throws {Error} 'env-block: invalid package name'
 */
export function resolvePackage(packageName) {
  const value = packageName ?? process.env.RN_ANDROID_PACKAGE ?? DEFAULT_PACKAGE;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+$/.test(value)) throw new Error('env-block: invalid package name');
  return value;
}

/** Build the `package/SHELL_ACTIVITY` component string used by dumpsys checks. */
export const shellComponent = packageName => `${resolvePackage(packageName)}/${SHELL_ACTIVITY}`;
/** Build the `package/UNITY_ACTIVITY` component string for the Unity side. */
export const unityComponent = packageName => `${resolvePackage(packageName)}/${UNITY_ACTIVITY}`;
/** Shell component resolved once at import time from the current env/package. */
export const shellActivity = shellComponent(resolvePackage());

/**
 * Attach to the single authorized device's foreground RED NAME shell page.
 *
 * Verifies exclusive device ownership (re-reading the read-only device list
 * once after 250 ms on a transient mismatch, still failing closed) and
 * foreground Activity, allocates a
 * fresh local forward, binds exactly one CDP page, and returns helpers whose
 * guards fail closed if the target changes. `tap` sends a real touch at a
 * locator's center; `close` removes only the forward and browser made here.
 * Every failure throws with an `env-block:` prefix after cleanup.
 * @param {{adb:string, serial:string, packageName?:string}} opts
 */
export async function connectShell({adb, serial, packageName}) {
  const packageId = resolvePackage(packageName);
  const shell = shellComponent(packageId);
  if (!adb || !serial) throw new Error('env-block: adb and serial required');
  // Shared ADB runner for this device: 8s timeout, stderr hidden so a failed
  // probe surfaces as an env-block instead of raw tool output.
  const run = (...args) => execFileSync(adb, ['-s', serial, ...args], {encoding:'utf8', timeout:8000, stdio:['ignore','pipe','ignore']}).trim();
  const readDeviceRows = () => execFileSync(adb, ['devices'], {encoding:'utf8', timeout:8000})
    .split(/\r?\n/).filter(x => /\sdevice$/.test(x));
  let devices = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try { devices = readDeviceRows(); } catch { devices = []; }
    if (devices.length === 1 && devices[0].startsWith(serial+'\t')) break;
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (devices.length !== 1 || !devices[0].startsWith(serial+'\t')) throw new Error('env-block: device ownership');
  // Re-read foreground before every bound operation; a backgrounded shell
  // invalidates any cached page reference.
  const checkForeground = () => {
    if (!run('shell','dumpsys','activity','activities').split('\n').some(x => x.includes('topResumedActivity') && x.includes(shell))) throw new Error('env-block: shell is not foreground');
  };
  checkForeground();
  let port, browser;
  try {
    port = run('forward','tcp:0','localabstract:content_shell_devtools_remote');
    if (!/^\d+$/.test(port)) throw new Error('env-block: forwarding');
    const base = `http://127.0.0.1:${port}`;
    // Both CDP discovery endpoints must answer; one failure invalidates attach.
    const [version, targets] = await Promise.all(['/json/version','/json/list'].map(async p => {
      let r;
      try { r = await fetch(base+p,{signal:AbortSignal.timeout(5000)}); }
      catch (err) { throw new Error(`env-block: cdp discovery (${err?.cause?.code || err?.message || 'fetch failed'})`); }
      if (!r.ok) throw new Error('env-block: cdp discovery');
      return r.json();
    }));
    const candidates = targets.filter(p => p.type==='page' && p.title==='RED NAME' && p.webSocketDebuggerUrl);
    if (version['Android-Package'] !== packageId) throw new Error('env-block: cdp package mismatch');
    if (candidates.length === 0) throw new Error('env-block: shell page absent; check Hybrid scene ownership');
    if (candidates.length !== 1) throw new Error('env-block: ambiguous shell target');
    browser = await chromium.connectOverCDP(base,{timeout:10000,noDefaults:true});
    const matches = browser.contexts().flatMap(c => c.pages()).filter(p => !p.isClosed() && p.url()===candidates[0].url);
    if (matches.length !== 1) throw new Error('env-block: page binding');
    const page = matches[0];
    let document = await page.evaluate(() => ({origin:location.origin, timeOrigin:performance.timeOrigin}));
    // Fail closed if the page navigated/reloaded (origin or timeOrigin moved)
    // or the shell left the foreground since it was bound.
    const assertBound = async () => {
      checkForeground();
      const current = page.isClosed() ? null : await page.evaluate(() => ({origin:location.origin,timeOrigin:performance.timeOrigin})).catch(() => null);
      if (!current || current.origin!==document.origin || current.timeOrigin!==document.timeOrigin) throw new Error('env-block: target changed');
    };
    // Convert a Playwright locator box (CSS px) to physical display pixels,
    // requiring a landscape aspect match before sending a real `input tap`.
    const tap = async locator => {
      await assertBound();
      const box = await locator.boundingBox();
      const viewport = await page.evaluate(() => ({w:innerWidth,h:innerHeight}));
      const size = run('shell','wm','size').match(/Physical size:\s*(\d+)x(\d+)/);
      if (!box || !size || viewport.w <= 0 || viewport.h <= 0 || viewport.w <= viewport.h) throw new Error('env-block: touch coordinates');
      const w=Math.max(Number(size[1]),Number(size[2])), h=Math.min(Number(size[1]),Number(size[2]));
      if (Math.abs(w/h - viewport.w/viewport.h)>0.05) throw new Error('env-block: touch geometry');
      run('shell','input','tap',String(Math.round((box.x+box.width/2)*w/viewport.w)),String(Math.round((box.y+box.height/2)*h/viewport.h)));
    };
    // Re-accept the same document after a controlled reload: page identity and
    // URL must still be the RED NAME index shell, then refresh cached origin.
    const rebindDocument = async () => {
      checkForeground();
      if(page.isClosed() || browser.contexts().flatMap(c=>c.pages()).filter(p=>p===page).length!==1)
        throw new Error('env-block: shell rebind unavailable');
      const current=await page.evaluate(()=>({origin:location.origin,timeOrigin:performance.timeOrigin,pathname:location.pathname,title:document.title}));
      if(current.origin!==document.origin || current.pathname!=='/index.html' || current.title!=='RED NAME')
        throw new Error('env-block: shell rebind target mismatch');
      document={origin:current.origin,timeOrigin:current.timeOrigin};
    };
    return {packageName: packageId, page, assertBound, rebindDocument, tap, close:async()=>{
      // Release both owned resources; report failure only after attempting both.
      let failed=false;
      try { await browser.close(); } catch { failed=true; }
      try { run('forward','--remove',`tcp:${port}`); } catch { failed=true; }
      if (failed) throw new Error('env-block: connection cleanup');
    }};
  } catch (error) {
    if (browser) await browser.close().catch(()=>{});
    if (port && /^\d+$/.test(port)) try { run('forward','--remove',`tcp:${port}`); } catch {}
    throw error;
  }
}

