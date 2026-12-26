/**
 * Purpose: in-process coordinator for the local Android runner. Serializes one
 * read-only preflight at a time, holds a service lease, spawns scripts/preflight.mjs
 * with a fresh run id, and turns its result.json into an honest run status.
 * Layer: runner core, used by runner/server.mjs and offline tests. Owns the
 * service lease and the child process it spawns; it never accepts command lines,
 * credentials, paths or a device serial from callers.
 */
import {spawn} from 'node:child_process';
import {readFile,mkdir} from 'node:fs/promises';
import {acquireLease} from '../framework/lease.mjs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';

/**
 * Build a coordinator bound to `androidRoot`.
 * This local runner intentionally supports only the read-only preflight.
 * It never accepts command lines, credentials, paths or a device serial over HTTP.
 * @param androidRoot required module root (else `runner-root-required`).
 * @param env spawn environment, spawnProcess and clock are injectable for tests;
 *   defaults are process.env, node spawn and Date.
 * @returns {start, close, submit, health, queue, list, get}. Owns the service
 *   lease taken in start() and the child created in submit().
 */
export function createCoordinator({androidRoot,env=process.env,spawnProcess=spawn,clock=()=>new Date()}={}) {
 if(!androidRoot)throw Error('runner-root-required');
 let active=null,serviceLease=null,serviceReady=false;const recent=[];
 /**
  * Bring the service up: create .reports/runner and acquire the service lease.
  * A second coordinator on the same host fails with `lease-occupied`. No return
  * value; marks the service ready only after the lease is held.
  */
 async function start(){const dir=path.join(androidRoot,'.reports','runner');await mkdir(dir,{recursive:true});serviceLease=await acquireLease(path.join(dir,'service.lease'),{runId:'android-runner'});serviceReady=true;}
 /**
  * Tear the service down: refuse while a run is active (`runner-busy`), then
  * release the service lease. Idempotent on the lease; no return value.
  */
 async function close(){if(active)throw Error('runner-busy');serviceReady=false;if(serviceLease){await serviceLease.release();serviceLease=null}}
 /**
  * Accept one preflight-readonly submission and spawn it as a child process.
  * Validates an exact {platform:'android', action:'preflight-readonly'} payload
  * and that no run is active; otherwise throws `request-invalid`/`runner-busy`.
  * Returns a snapshot of the new running entry immediately (async work is
  * tracked via child callbacks). The child inherits only `env` plus RN_ANDROID_RUN_ID;
  * its stdout/stderr are ignored, and only its result.json is read on exit.
  */
 function submit(payload){
  if(!serviceReady)throw Error('runner-not-started');
  if(!payload||payload.platform!=='android'||payload.action!=='preflight-readonly'||Object.keys(payload).some(k=>!['platform','action'].includes(k)))throw Error('request-invalid');
  if(active)throw Error('runner-busy');
  const id='android-'+randomUUID();
  const entry={runId:id,platform:'android',action:'preflight-readonly',status:'running',startedAt:clock().toISOString()};
  active=entry;recent.unshift(entry);if(recent.length>100)recent.pop();
  try {
   const child=spawnProcess(process.execPath,[path.join(androidRoot,'scripts','preflight.mjs')],{cwd:androidRoot,windowsHide:true,env:{...env,RN_ANDROID_RUN_ID:id},stdio:['ignore','ignore','ignore']});
   /**
    * Spawn-failure callback: mark the entry failed and clear `active` only if
    * it is still this entry, so a later event for a replaced run cannot clear
    * a different active run. No I/O.
    */
   child.once('error',()=>{entry.status='failed';entry.reason='process-start-failed';entry.finishedAt=clock().toISOString();if(active===entry)active=null});
   /**
    * Exit callback: read the child's result.json and adopt its status only if
    * schema/identity/status/cleanup are valid and, for 'observed', exit code is
    * 0 with cleanup 'passed'. Reason is limited to a fixed safe set, otherwise
    * nulled. Missing/invalid result -> failed. Async only for the file read;
    * finally records exit code/time and clears `active` if still this entry.
    */
   child.once('exit',async(code,signal)=>{
    if(entry.status!=='running')return;
    try{const result=JSON.parse(await readFile(path.join(androidRoot,'.reports','runs',id,'result.json'),'utf8'));if(result.schemaVersion!==1||result.platform!=='android'||result.runId!==id||!['observed','env-block','interrupted','failed'].includes(result.status)||!['passed','failed','not-required'].includes(result.cleanup)||(result.status==='observed'&&(code!==0||result.cleanup!=='passed')))throw Error('invalid-result');entry.status=result.status;const safeReasons=new Set(['account-ownership-unconfirmed','device-required','device-ownership','package-invalid','qa-provider-missing','foreground-unverified','shell-identity-unverified','unity-binding-unverified','preflight-unavailable','cleanup-unverified','run-interrupted']);entry.reason=safeReasons.has(result.reason)?result.reason:null;entry.cleanup=result.cleanup}
    catch{entry.status='failed';entry.reason=signal?'process-interrupted':'result-unavailable'}
    entry.exitCode=Number.isInteger(code)?code:null;entry.finishedAt=clock().toISOString();if(active===entry)active=null;
   });
  }catch{entry.status='failed';entry.reason='process-start-failed';entry.finishedAt=clock().toISOString();active=null}
  return {...entry};
 }
 /**
  * Read-only accessors (all return fresh copies, never internal references):
  * health() reports readiness and whether a run is active; queue() shows the
  * running entry and an empty waiting list (no queuing in this runner); list()
  * returns the 100-entry recent history; get(id) returns one entry or null.
  */
 return {start,close,submit,health:()=>({platform:'android',status:'ready',active:!!active}),queue:()=>({running:active?{...active}:null,waiting:[]}),list:()=>recent.map(x=>({...x})),get:id=>{const x=recent.find(v=>v.runId===id);return x?{...x}:null}};
}





