/**
 * Read-only readiness probe for the Android hybrid shell: checks device authorization, foreground
 * package, CDP target and game state without sending credentials, navigating or injecting input.
 * Layer: standalone diagnostic entry, run before any authenticated or write step.
 * I/O & side effects: executes adb commands against RN_ANDROID_SERIAL (device/foreground gates plus one
 *   temporary tcp forward removed in `finally`), performs local HTTP discovery and one read-only CDP
 *   `Runtime.evaluate`. Emits one JSON line `{stage,gate,pkg,state}`; exitCode 2 on any block. Owns only
 *   the forward it created; creates no page, context or App.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const adb = process.env.RN_ANDROID_ADB;
const serial = process.env.RN_ANDROID_SERIAL;
const pkg = 'com.lqoasispteltd.redname.hybrid';
/** Run one adb command bound to the authorized serial; 5s timeout, stdout-only capture, throws on nonzero exit. Side effect: spawns an external process. */
const run = (...args) => execFileSync(adb, ['-s', serial, ...args], {
  encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'],
}).trim();
/** Fetch a local CDP discovery endpoint as JSON; 3s abort timeout, throws `discovery-http` on non-2xx. Read-only. */
const request = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw Error('discovery-http');
  return r.json();
};
let port;
let stage = 'device';
try {
  if (!adb || !serial || run('get-state') !== 'device') throw Error('device-not-authorized');
  if (!run('shell', 'dumpsys', 'activity', 'activities').split('\n').some(
    line => line.includes('topResumedActivity') && line.includes(pkg + '/'))) throw Error('foreground-mismatch');
  stage = 'target';
  const mapped = run('forward', 'tcp:0', 'localabstract:content_shell_devtools_remote');
  if (!/^\d+$/.test(mapped)) throw Error('forward-failed');
  port = mapped;
  const base = 'http://127.0.0.1:' + port;
  const [meta, list] = await Promise.all([request(base + '/json/version'), request(base + '/json/list')]);
  if (meta['Android-Package'] !== pkg) throw Error('socket-package-mismatch');
  const pages = list.filter(x => x.type === 'page' && x.title === 'RED NAME' && x.webSocketDebuggerUrl);
  if (pages.length !== 1) throw Error('ambiguous-game-target');
  const url = new URL(pages[0].webSocketDebuggerUrl);
  url.hostname = '127.0.0.1';
  url.port = port;
  stage = 'state';
  const state = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    /** Settle the one-shot CDP state promise: cancel the timer and close the socket before resolving or rejecting so neither handle leaks. */
    const done = (err, value) => {
      clearTimeout(timer);
      ws.close();
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => done(Error('cdp-timeout')), 4000);
    ws.onerror = () => done(Error('cdp-connection'));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
      returnByValue: true, awaitPromise: true,
      expression: `(async () => { let backend = null; try { const r = await fetch('/__dev/env', {cache:'no-store',signal:AbortSignal.timeout(4000)}); if (r.ok) { const j = await r.json(); backend = {current:j.current, origin:j.origin}; } } catch {} let sessionPresent=false; try { const s=JSON.parse(sessionStorage.getItem('redname.realm.session')); sessionPresent=!!s?.openid && !!s?.token && s.expires>Date.now()/1000; } catch {} return ({backend,sessionPresent, build: typeof window.__BUILD_VERSION__ === 'string' ? window.__BUILD_VERSION__ : null,
        hasGame: !!window.__game, hasPanels: !!window.__panels, live: !!window.__game?.link?.downstream,
        origin: location.origin, ready: document.readyState, mobileClass: document.documentElement.classList.contains('mobile'),
        canvas: !!document.querySelector('#game'), panel: !!document.querySelector('#ui [data-panel="inventory"]'),
        labels: ['Sign in to your game account','登录','开始游戏','出发','继续游戏','入狱档案','烙印经纪人','餐盘','选州','连接失败','服务器维护'].filter(x => document.body?.innerText.includes(x))}); })()`,
    } }));
    /** Consume the single `Runtime.evaluate` reply (id 1): reject with `state-unreadable` when no value is returned, otherwise resolve with the observed state. */
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id === 1) done(m.result?.result?.value ? null : Error('state-unreadable'), m.result?.result?.value);
    };
  });
  const expected = process.env.RN_ANDROID_TEST_ORIGIN;
  const gate = !expected || state.backend?.origin !== expected ? 'environment-unverified'
    : !state.hasGame ? 'oracle-unavailable' : 'game-state-observed';
  console.log(JSON.stringify({ stage, gate, pkg, state }));
  if (gate !== 'game-state-observed') process.exitCode = 2;
} catch {
  console.log(JSON.stringify({ stage, gate: 'blocked' }));
  process.exitCode = 2;
} finally {
  if (port) {
    try { run('forward', '--remove', 'tcp:' + port); }
    catch { console.error('forward-cleanup-failed'); process.exitCode = 2; }
  }
}
