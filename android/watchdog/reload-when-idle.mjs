/**
 * One-shot hot reload of the Android watchdog supervisor. Layer: control helper;
 * it never touches the worker. I/O: coordinates via a token written to stop.request
 * and state.json under --state-dir; spawns a fresh detached daemon.mjs after the old
 * supervisor exits. A pre-existing user stop request always wins and aborts reload.
 */
import {spawn} from 'node:child_process';
import {existsSync,readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {alive,readJson} from './core.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const args=process.argv.slice(2),mode=args.includes('--fixture')?'fixture':'codex';
const arg=args.indexOf('--state-dir');
const base=path.resolve(root,'android/.reports/watchdog');
const dir=path.resolve(arg<0?base:args[arg+1]);
if (dir!==base && (mode!=='fixture' || !dir.startsWith(`${base}${path.sep}`))) throw new Error('invalid-state-dir');
const statePath=path.join(dir,'state.json'),stop=path.join(dir,'stop.request');
const initial=readJson(statePath),instance=initial.instance,pid=initial.watchdogPid,token=`reload-${randomUUID()}`;
if (!instance || !Number.isInteger(pid)) throw new Error('watchdog-not-running');
// Promise-based delay used to poll state while waiting for the worker/supervisor.
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let requested=false;
while (true) {
  if (existsSync(stop) && (!requested || readFileSync(stop,'utf8')!==token)) break;
  let state;try {state=readJson(statePath);} catch {break;}
  if (state.instance!==instance || state.status==='completed') break;
  if (!requested) {
    if (state.worker?.pid && alive(state.worker.pid)) { await pause(2000);continue; }
    try {writeFileSync(stop,token,{flag:'wx'});requested=true;} catch {break;}
  }
  if (alive(pid)) {await pause(1000);continue;}
  if (!existsSync(stop) || readFileSync(stop,'utf8')!==token) break;
  unlinkSync(stop);
  const daemon=path.join(root,'android/watchdog/daemon.mjs');
  const daemonArgs=mode==='fixture'?[daemon,'--mode','fixture','--state-dir',dir]:[daemon];
  const child=spawn(process.execPath,daemonArgs,{cwd:root,detached:true,windowsHide:true,stdio:'ignore'});
  child.unref();
  break;
}
