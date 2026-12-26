/**
 * Read-only Playwright CDP capability check: verifies the game page is bindable through `connectOverCDP`
 * and snapshots DOM/profile state; this run launches no pages, contexts or Apps.
 * Layer: standalone diagnostic entry for the Android hybrid shell.
 * I/O & side effects: gates on a single device, foreground package and unique CDP target; creates one tcp
 *   forward removed in `finally`; attaches with `noDefaults:true` and only reads DOM plus a `profile.view`
 *   POST using the shell's own session token (never printed). Emits one JSON line; exitCode 2 on block.
 *   Owns only its forward and CDP connection.
 */
import { execFileSync } from 'node:child_process';
import { chromium } from '@playwright/test';
const adb = process.env.RN_ANDROID_ADB, serial = process.env.RN_ANDROID_SERIAL;
/** Run one adb command against the authorized serial; 8s timeout, stdout capture, throws on nonzero exit. Side effect: spawns an external process. */
const run = (...a) => execFileSync(adb, ['-s', serial, ...a], {encoding:'utf8', timeout:8000}).trim();
let port, browser;
try {
  const devices = execFileSync(adb,['devices'],{encoding:'utf8'}).split(/\r?\n/).filter(x=>/\sdevice$/.test(x));
  if (devices.length !== 1 || !devices[0].startsWith(serial+'\t')) throw Error('device-gate');
  if (!run('shell','dumpsys','activity','activities').split('\n').some(x=>x.includes('topResumedActivity') && x.includes('com.lqoasispteltd.redname.hybrid/'))) throw Error('foreground-gate');
  port = run('forward','tcp:0','localabstract:content_shell_devtools_remote');
  if (!/^\d+$/.test(port)) throw Error('forward');
  const endpoint = `http://127.0.0.1:${port}`;
  const [meta, targets] = await Promise.all(['/json/version','/json/list'].map(async p=>(await fetch(endpoint+p,{signal:AbortSignal.timeout(5000)})).json()));
  const pages=targets.filter(x=>x.type==='page' && x.title==='RED NAME');
  if (meta['Android-Package'] !== 'com.lqoasispteltd.redname.hybrid' || pages.length!==1 || !meta.webSocketDebuggerUrl) throw Error('target-gate');
  browser = await chromium.connectOverCDP(endpoint,{timeout:10000,noDefaults:true});
  const matched = browser.contexts().flatMap(c=>c.pages()).filter(p=>p.url()===pages[0].url);
  if (matched.length !== 1) throw Error('page-binding');
  /** Read-only DOM snapshot: readiness, mobile class, game/panels presence, input metadata, visible buttons, RUN rect, viewport and visible alerts. No mutations. */
  const state = await matched[0].evaluate(()=>({ready:document.readyState, mobile:document.documentElement.classList.contains('mobile'),game:!!window.__game,inputs:[...document.querySelectorAll('input')].map(x=>({type:x.type,placeholder:x.placeholder,aria:x.getAttribute('aria-label'),filled:x.getAttribute('aria-label')==='NICKNAME' ? !!x.value : undefined})),buttons:[...document.querySelectorAll('button')].filter(x=>x.getClientRects().length).map(x=>x.innerText.trim()).filter(Boolean).slice(0,20),run:[...document.querySelectorAll('button')].filter(x=>x.innerText.trim()==='RUN').map(x=>{let r=x.getBoundingClientRect();return {disabled:x.disabled,rect:{x:r.x,y:r.y,width:r.width,height:r.height}}}),viewport:{width:innerWidth,height:innerHeight},alerts:[...document.querySelectorAll('[role=alert]')].filter(x=>x.getClientRects().length).map(x=>({visible:true,hasText:!!x.innerText.trim()}))}));
  /** Collect known continuation/dialog buttons with label, bounding rect and disabled state for later input targeting. Read-only. */
  state.controls = await matched[0].evaluate(()=>[...document.querySelectorAll('button')].filter(x=>['Return to The Red Name','Continue','Close','OK'].includes(x.innerText.trim())).map(x=>{const r=x.getBoundingClientRect();return {label:x.innerText.trim(),x:r.x,y:r.y,width:r.width,height:r.height,disabled:x.disabled}}));
  /** Report which known UI text labels appear in the body text (case-insensitive); read-only classification only. */
  state.labels = await matched[0].evaluate(()=>{const text=document.body?.innerText??'';return ['PERSONAL FILE','Personal File','入狱档案','THE RED NAME','Connecting','Loading','Continue','Tattoo','prison','Retry','连接失败'].filter(v=>text.toLowerCase().includes(v.toLowerCase()))});
  /** Read-only profile probe with the shell's own session token: returns http/code/name/alias/prison flags, or null when storage, token or fetch is unavailable. */
  state.profile = await matched[0].evaluate(async()=>{try{const s=JSON.parse(sessionStorage.getItem('redname.realm.session'));if(!s?.token)return null;const r=await fetch('/api/realm/profile.view',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+s.token,'X-Redname-Client-Proto':'83'},body:JSON.stringify({realm_id:'permanent',cycle_epoch:1,op_id:crypto.randomUUID()}),signal:AbortSignal.timeout(7000)});const j=await r.json();return {http:r.status,code:j.code??null,hasName:!!j.data?.name,aliasLocked:j.data?.alias_locked??null,prisonCleared:j.data?.prison_cleared??null};}catch{return null}});
  console.log(JSON.stringify({status:'attached',page:pages[0].url,state}));
} catch(e) { console.log(JSON.stringify({status:'blocked',reason:String(e.message).slice(0,200)})); process.exitCode=2; }
finally {
  if (browser) await browser.close().catch(()=>{console.error('disconnect-failed');process.exitCode=2;});
  if (port) try { run('forward','--remove',`tcp:${port}`); } catch { console.error('forward-cleanup-failed');process.exitCode=2; }
}
