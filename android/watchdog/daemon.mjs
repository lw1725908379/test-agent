/**
 * Long-running Android watchdog supervisor. Layer: process orchestrator; it owns
 * the lock, state/queue/event files and spawned worker processes, but never runs
 * test logic itself. I/O: reads discovery + run receipts to build the queue, writes
 * state.json/queue.json/events.jsonl/worker.json/failure-signatures.json under
 * --state-dir, and spawns either a fixture worker or a Codex CLI worker. Stop is
 * cooperative: a stop.request is honoured only after the in-flight worker ends.
 */
import {spawn} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {acquireLock, alive, atomicJson, buildQueue, collectStatus, discoverPc, evaluateQueue, readJson} from './core.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const args=process.argv.slice(2);
// Read a CLI flag value by position; returns fallback when the flag is absent.
const opt=(key,fallback)=>{const i=args.indexOf(key);return i<0?fallback:args[i+1]};
const mode=opt('--mode','codex');
if (!['codex','fixture'].includes(mode)) throw new Error('invalid-mode');
const stateDir=path.resolve(opt('--state-dir',path.join(root,'android/.reports/watchdog')));
const allowed=path.resolve(root,'android/.reports/watchdog');
if (stateDir!==allowed && (!stateDir.startsWith(`${allowed}${path.sep}`) || mode!=='fixture')) throw new Error('invalid-state-dir');
const tickMs=mode==='fixture'?200:10000, refreshMs=mode==='fixture'?600:120000;
const stopFile=path.join(stateDir,'stop.request');
mkdirSync(stateDir,{recursive:true});
let lock;
try { lock=acquireLock(stateDir); }
catch (e) { console.error(e.message);process.exit(3); }
const startedAt=new Date().toISOString(), instance=lock.owner.token;
const statePath=path.join(stateDir,'state.json'), queuePath=path.join(stateDir,'queue.json');
const workerPath=path.join(stateDir,'worker.json'), eventsPath=path.join(stateDir,'events.jsonl');
const signaturesPath=path.join(stateDir,'failure-signatures.json');
let status='starting', queue=[], lastDiscovery=0, child=null, current=null, failures=0, nextStart=0, stopped=false;
let signatures={};try { signatures=readJson(signaturesPath); } catch {}
let priorWorker;
try { priorWorker=readJson(workerPath); } catch {}
// Append one timestamped JSONL record to events.jsonl; the audit trail is append-only.
const event=(type,extra={})=>appendFileSync(eventsPath,JSON.stringify({at:new Date().toISOString(),type,...extra})+'\n');
// Atomically refresh state.json with live supervisor/worker counters; the single
// source of truth for `status` and for control.mjs / reload-when-idle.mjs.
const heartbeat=()=>atomicJson(statePath,{schemaVersion:1,instance,watchdogPid:process.pid,startedAt,
  heartbeatAt:new Date().toISOString(),status,mode,total:queue.length,
  pending:queue.filter(x=>x.status!=='passed').length,passed:queue.filter(x=>x.status==='passed').length,
  worker:current?{pid:current.pid,startedAt:current.startedAt,attempt:current.attempt}:null,
  nextStartAt:nextStart?new Date(nextStart).toISOString():null,failures});
// Map run source -> run ids (oldest first) by scanning run.json under .reports/runs.
// Only well-formed ids with a matching source are considered; malformed entries are skipped.
function receipts() {
  const dirs=path.join(root,'android/.reports/runs'), result={};
  if (!existsSync(dirs)) return result;
  for (const id of readdirSync(dirs)) {
    if (!/^[a-z0-9-]+$/.test(id)) continue;
    try {
      const m=readJson(path.join(dirs,id,'run.json'));
      if (typeof m.source!=='string' || m.runId!==id) continue;
      const time=Date.parse(m.startedAt ?? m.startTime) || statSync(path.join(dirs,id,'run.json')).mtimeMs;
      (result[m.source]??=[]).push({id,time});
    } catch {}
  }
  for (const source of Object.keys(result)) result[source]=result[source].sort((a,b)=>a.time-b.time).map(x=>x.id);
  return result;
}
// Rebuild and persist the queue. Fixture mode injects one pending row; codex mode
// re-runs PC discovery + evidence evaluation. Updates lastDiscovery on success.
async function refresh() {
  if (mode==='fixture') {
    queue=[{source:'fixture.spec.mjs',status:'pending',reason:'fixture-only'}];
  } else queue=evaluateQueue(root,buildQueue(root,await discoverPc(root)),receipts());
  atomicJson(queuePath,{schemaVersion:1,updatedAt:new Date().toISOString(),rows:queue});
  lastDiscovery=Date.now();
}
// Returns true only when an ephemeral, read-only, tool-free Codex turn succeeds;
// guards against starting a worker that cannot authenticate to its provider.
async function codexAvailable() {
  // Custom providers can work while `codex login status` says not logged in.
  // Probe the actual provider with a tool-free, read-only, ephemeral turn.
  const r=await collectStatus('codex.exe',['exec','--ephemeral','--sandbox','read-only','--skip-git-repo-check',
    '--color','never','Reply only OK. Do not use tools.'],{cwd:root,timeout:60000});
  return r.ok;
}
// Validate and sanitize a worker-result-*.json: allow only known status/reason codes
// and path-shaped references, clamp retryAfterSeconds to 30..3600 (default 60).
// Returns null on any parse/shape failure so callers fail closed.
function resultFor(attempt) {
  try {
    const obj=readJson(path.join(stateDir,`worker-result-${attempt}.json`));
    const isCode=s=>typeof s==='string' && /^[a-z0-9-]{1,80}$/.test(s);
    if (!['progress','blocked','error'].includes(obj.status) || !isCode(obj.reason) ||
        (obj.failureSignature && !isCode(obj.failureSignature))) return null;
    // Only retain path-shaped references; never retain model output or arbitrary strings.
    const refs=a=>Array.isArray(a)?a.filter(s=>typeof s==='string' && /^(?:android\/|D:\/codes\/redname(?:-server)?\/)[A-Za-z0-9_./:-]{1,240}$/.test(s)).slice(0,20):[];
    return {status:obj.status,reason:obj.reason,failureSignature:obj.failureSignature||'',
      sourceRefs:refs(obj.sourceRefs),evidenceRefs:refs(obj.evidenceRefs),
      retryAfterSeconds:Number.isFinite(obj.retryAfterSeconds)?Math.min(3600,Math.max(30,obj.retryAfterSeconds)):60};
  } catch { return null; }
}
// Handle a worker exit: classify it, update backoff (fixture: 250ms; codex: capped
// exponential vs requested delay), count/review repeated failure signatures, and
// persist the finished worker record. Never restarts directly — tick() does that.
function onExit(code, signal) {
  if (!current) return;
  const finished=current, result=resultFor(finished.attempt);
  failures=(code===0 && result?.status==='progress')?0:Math.min(failures+1,8);
  const exponential=Math.min(1800000,30000*2**Math.max(0,failures-1));
  const delay=mode==='fixture'?250:Math.max(exponential,(result?.retryAfterSeconds??60)*1000);
  nextStart=Date.now()+delay;
  event('worker-exited',{attempt:finished.attempt,exitCode:Number.isInteger(code)?code:null,signal:signal??null,
    classification:result?.status??'unclassified',reason:result?.reason??'result-unavailable',
    failureSignature:result?.failureSignature??'',sourceRefs:result?.sourceRefs??[],evidenceRefs:result?.evidenceRefs??[],failures});
  if (result?.failureSignature && result.status!=='progress') {
    const signature=result.failureSignature;
    signatures[signature]=(Number.isInteger(signatures[signature])?signatures[signature]:0)+1;
    atomicJson(signaturesPath,signatures);
    if (signatures[signature]===3) event('repeated-failure-review-required',{failureSignature:signature,count:3});
  }
  atomicJson(workerPath,{...finished,finishedAt:new Date().toISOString(),exitCode:Number.isInteger(code)?code:null,
    classification:result?.status??'unclassified',reason:result?.reason??'result-unavailable'});
  current=null;child=null;status='backoff';heartbeat();
}
// Spawn one worker for the current attempt. Fixture mode runs test-worker.mjs;
// codex mode first probes availability, then launches an ephemeral CLI with the
// worker prompt and result/queue/signature paths. Wires error/exit to onExit.
async function startWorker() {
  const attempt=randomUUID(), output=path.join(stateDir,`worker-result-${attempt}.json`);
  const record={attempt,startedAt:new Date().toISOString(),owner:instance};
  if (mode==='fixture') child=spawn(process.execPath,[path.join(root,'android/watchdog/test-worker.mjs'),stateDir],
    {cwd:root,windowsHide:true,stdio:'ignore'});
  else {
    if (!await codexAvailable()) { status='worker-unavailable';nextStart=Date.now()+300000;event('worker-unavailable',{reason:'codex-provider-unavailable'});return; }
    const prompt=readFileSync(path.join(root,'android/watchdog/worker-prompt.md'),'utf8')+
      `\nWorker result path: ${output.replaceAll('\\','/')}\nWatchdog queue path: ${queuePath.replaceAll('\\','/')}\n`+
      `Review repeated failure counts at ${signaturesPath.replaceAll('\\','/')} before deciding whether a product issue is suspected.\n`;
    const mobileRoot=path.join(root,'android'), workflowDocs=path.join(root,'docs/redname-workflow');
    child=spawn('codex.exe',['exec','--ephemeral','--sandbox','workspace-write','--skip-git-repo-check',
      '--cd',mobileRoot,'--add-dir',workflowDocs,prompt],{cwd:mobileRoot,windowsHide:true,stdio:'ignore'});
  }
  current={...record,pid:child.pid};
  atomicJson(workerPath,current);
  event('worker-started',{attempt,pid:child.pid??null});
  child.once('error',()=>onExit(null,null));
  child.once('exit',onExit);
  status='worker-running';
}
// One-shot graceful stop: mark state, log, release the lock and exit. Deliberately
// leaves any in-flight worker running so a later watchdog can recover it.
function shutdown(reason) {
  if (stopped) return; stopped=true;status=reason;heartbeat();event('watchdog-stopped',{reason});lock.release();
  // Never kill an in-flight worker or another process. A later watchdog waits for it.
  process.exit(0);
}
// Signal-driven shutdown uses the same cooperative path as a stop request.
process.on('SIGINT',()=>shutdown('interrupted'));
process.on('SIGTERM',()=>shutdown('interrupted'));
event('watchdog-started',{mode});
// One supervision cycle: honour stop requests, refresh discovery when stale,
// recover a prior worker, detect completion, and start a worker after backoff.
// Any thrown error degrades to supervisor-error with a 60s retry, never a crash.
async function tick() {
  if (stopped) return;
  try {
    // A broken discovery must never prevent an idle supervisor from stopping.
    if (existsSync(stopFile) && !current && !(priorWorker?.pid && !priorWorker.finishedAt && alive(priorWorker.pid))) {
      shutdown('stopped-by-request');return;
    }
    if (Date.now()-lastDiscovery>refreshMs) await refresh();
    if (existsSync(stopFile)) {
      if (current || (priorWorker?.pid && alive(priorWorker.pid))) status='stop-waiting-for-worker';
      else { shutdown('stopped-by-request');return; }
    } else if (priorWorker?.pid && alive(priorWorker.pid) && !priorWorker.finishedAt) {
      status='recovering-existing-worker';
    } else {
      if (priorWorker && !priorWorker.finishedAt) {
        event('orphan-worker-ended',{attempt:priorWorker.attempt??'unknown'});
        failures++;nextStart=Date.now()+(mode==='fixture'?250:60000);
      }
      priorWorker=null;
      if (queue.length>0 && queue.every(x=>x.status==='passed')) {
        await refresh(); // Re-read discovery and hashes immediately before declaring completion.
        if (queue.length>0 && queue.every(x=>x.status==='passed')) { shutdown('completed');return; }
      }
      if (!current && Date.now()>=nextStart) await startWorker();
      else if (current) status=Date.now()-Date.parse(current.startedAt)>3600000?'worker-running-long':'worker-running';
      else if (status!=='worker-unavailable') status='backoff';
    }
  } catch { status='supervisor-error';nextStart=Date.now()+60000;event('supervisor-error',{reason:'queue-or-state-unavailable'}); }
  heartbeat();
}
let tickRunning=false;
// Prevent overlapping ticks (setInterval + initial await) by dropping re-entrant calls.
async function guardedTick() {
  if (tickRunning) return;
  tickRunning=true;try {await tick();} finally {tickRunning=false;}
}
await guardedTick();
setInterval(()=>void guardedTick(),tickMs);
