/**
 * Explicit preparation entry: seed the dedicated Android account session into the verified test shell,
 * confirm `/api/realm/me` identity, then reload the page.
 * Layer: standalone write step; NOT part of `preflight:readonly` (it writes sessionStorage and reloads).
 * I/O & side effects: reads local session JSON files (Android test session and PC bundle) only for gates
 *   and payload; credential values are never printed. Gates on a single device, foreground package,
 *   unique CDP target and test backend origin, then opens one CDP socket, writes `redname.realm.session`,
 *   enables Network/Runtime and reloads. Emits one JSON line; owns and closes its socket and removes only
 *   the forward it created. exitCode 2 on any block.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const adb = process.env.RN_ANDROID_ADB, serial = process.env.RN_ANDROID_SERIAL;
/** Run one adb command against the authorized serial; 8s timeout, stdout capture, throws on nonzero exit. Side effect: spawns an external process. */
const run = (...a) => execFileSync(adb, ['-s', serial, ...a], { encoding: 'utf8', timeout: 8000 }).trim();
let port, ws;
try {
  const session = JSON.parse(readFileSync('.secrets/android-test-session.json', 'utf8'));
  const pc = JSON.parse(readFileSync('test/.session/game-session.json', 'utf8'));
  if (!session.openid || !session.token || !pc.openid || session.openid === pc.openid || session.expires * 1000 <= Date.now()) throw Error('account-gate');
  const devices = execFileSync(adb, ['devices'], { encoding: 'utf8' }).split(/\r?\n/).filter(x => /\sdevice$/.test(x));
  if (devices.length !== 1 || !devices[0].startsWith(serial + '\t')) throw Error('device-gate');
  if (!run('shell', 'dumpsys', 'activity', 'activities').split('\n').some(x => x.includes('topResumedActivity') && x.includes('com.lqoasispteltd.redname.hybrid/'))) throw Error('foreground-gate');
  port = run('forward', 'tcp:0', 'localabstract:content_shell_devtools_remote');
  if (!/^\d+$/.test(port)) throw Error('forward');
  const base = `http://127.0.0.1:${port}`;
  const [meta, pages] = await Promise.all(['/json/version','/json/list'].map(async p => (await fetch(base+p, {signal:AbortSignal.timeout(5000)})).json()));
  const targets = pages.filter(p => p.type === 'page' && p.title === 'RED NAME' && p.webSocketDebuggerUrl);
  if (meta['Android-Package'] !== 'com.lqoasispteltd.redname.hybrid' || targets.length !== 1) throw Error('target-gate');
  const url = new URL(targets[0].webSocketDebuggerUrl); url.hostname = '127.0.0.1'; url.port = port;
  ws = new WebSocket(url);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0; const pending = new Map(), events = [];
  /** Route CDP traffic: settle the pending call by id (`cdp-error` on error) and retain only `/api/realm/*` response statuses plus `[boot]`/`[realm-session]` console labels as evidence. Other events are discarded. */
  ws.onmessage = e => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(Error('cdp-error')) : p.resolve(m.result); } else if (m.method === 'Network.responseReceived') { const response=m.params?.response; try { const path=new URL(response.url).pathname; if (path.startsWith('/api/realm/')) events.push({path,status:response.status}); } catch {} } else if (m.method === 'Runtime.consoleAPICalled') { const label=m.params?.args?.[0]?.value; if (typeof label === 'string' && /^(\[boot\]|\[realm-session\])/.test(label)) events.push({console:label}); } };
  /** Send one CDP command with a fresh id and settle it from `onmessage`; a 10s unref'd timer rejects `cdp-timeout` so a hung shell cannot stall the run. */
  const call = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, {resolve, reject}); ws.send(JSON.stringify({id:n,method,params})); setTimeout(() => { if (pending.delete(n)) reject(Error('cdp-timeout')); }, 10000).unref(); });
  /** Evaluate an expression over the shell with `returnByValue`/`awaitPromise`; returns the resolved value, or propagates the `call` rejection. Read-only unless the expression itself writes. */
  const evalRead = async expression => (await call('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true})).result?.value;
  const env = await evalRead(`(async()=>{const r=await fetch('/__dev/env',{cache:'no-store',signal:AbortSignal.timeout(4000)}); if(!r.ok)return null;const j=await r.json();return {current:j.current,origin:j.origin}})()`);
  if (env?.current !== 'test' || env.origin !== 'https://rn-test.zaohua.top' || session.origin !== env.origin) throw Error('backend-gate');
  const payload = JSON.stringify({openid:session.openid, token:session.token, expires:session.expires});
  const seeded = await evalRead(`(()=>{sessionStorage.setItem('redname.realm.session',${JSON.stringify(payload)});return true})()`);
  if (!seeded) throw Error('session-store');
  const me = await evalRead(`(async()=>{const s=JSON.parse(sessionStorage.getItem('redname.realm.session'));const r=await fetch('/api/realm/me',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+s.token},body:'{}',signal:AbortSignal.timeout(10000)});const j=await r.json();return {http:r.status,code:j.code??null,identityMatches:(j.data?.openid??j.openid)===s.openid}})()`);
  if (me?.http !== 200 || !me.identityMatches) throw Error('app-me-identity-unverified');
  await call('Network.enable'); await call('Runtime.enable');
  await call('Page.reload');
  await new Promise(resolve => setTimeout(resolve, 6000));
  console.log(JSON.stringify({status:'session-storage-seeded-login-unconfirmed',backend:env.origin,accountDifferentFromPcBundle:true,me,events}));
} catch (e) { console.log(JSON.stringify({status:'blocked',reason:e.message})); process.exitCode = 2; }
finally { ws?.close(); if (port) try { run('forward','--remove',`tcp:${port}`); } catch { console.error('forward-cleanup-failed'); process.exitCode=2; } }
