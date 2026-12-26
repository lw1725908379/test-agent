/**
 * Operator CLI for the Android watchdog: inspect status, request a graceful stop,
 * or clear a pending stop request. Layer: control plane; it never supervises or
 * runs tests itself. I/O: reads/writes only android/.reports/watchdog/state.json
 * and stop.request — `stop` writes a request file the daemon honours between
 * workers, `resume` removes it. Exit codes: 0 success, 1 status when not started,
 * 2 unknown command.
 */
import {existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const dir=path.join(root,'android/.reports/watchdog'), command=process.argv[2]??'status';
const state=path.join(dir,'state.json'), stop=path.join(dir,'stop.request');
if (command==='status') {
  if (!existsSync(state)) { console.log('watchdog-not-started'); process.exitCode=1; }
  else console.log(readFileSync(state,'utf8'));
} else if (command==='stop') {
  mkdirSync(dir,{recursive:true});writeFileSync(stop,'stop\n');console.log('stop-requested; active worker will finish first');
} else if (command==='resume') {
  if (existsSync(stop)) unlinkSync(stop);
  console.log('stop-request-cleared');
} else { console.error('usage: node android/watchdog/control.mjs [status|stop|resume]');process.exitCode=2; }
