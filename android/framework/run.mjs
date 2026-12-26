/**
 * Purpose: durable run scaffolding and honest outcome classification for
 * Android runs. createRun owns a single run directory under reportsDir; event
 * appends to its run.jsonl and finish writes result.json, marking the run
 * terminal. classifyOutcome is a pure fail-closed verdict for case lists.
 * Layer: framework primitive used by CLI scripts and the local runner. It owns
 * only the run directory it creates; no device access or network calls.
 */
import {mkdir,writeFile,appendFile,rename,unlink} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

/**
 * Classify a case list plus process exit code into 'passed' | 'skipped' |
 * 'failed'. Fail-closed: empty cases, non-integer/non-zero exit, any
 * failed/timedOut/interrupted case, or any skip yields not-passed; only all
 * passed with exit code 0 returns 'passed'. Pure, no side effects.
 */
export function classifyOutcome({cases,exitCode}) {
 if(!Array.isArray(cases)||cases.length===0||!Number.isInteger(exitCode)||cases.some(x=>!x||typeof x!=='object'))return 'failed';
 if(exitCode!==0||cases.some(x=>x.status==='failed'||x.status==='timedOut'||x.status==='interrupted'))return 'failed';
 if(cases.some(x=>x.status==='skipped')||!cases.some(x=>x.status==='passed'))return 'skipped';
 return cases.every(x=>x.status==='passed')?'passed':'failed';
}
/**
 * Write `data` as pretty JSON to `file` atomically: write a unique temp file
 * with 'wx' then rename over the target. Removes the temp file on failure.
 * No return value; a rename failure never leaves a partially written target.
 */
async function atomicJson(file,data){const temp=file+'.'+randomUUID()+'.tmp';try{await writeFile(temp,JSON.stringify(data,null,2)+'\n',{flag:'wx'});await rename(temp,file)}catch(e){await unlink(temp).catch(()=>{});throw e}}
/**
 * Create an exclusive, durable run directory `<reportsDir>/<runId>` with an
 * initial run.json. The directory must not exist (mkdir throws EEXIST), giving
 * run-id exclusivity.
 * @param runId /^[a-z0-9-]{1,80}$/, kind /^[a-z0-9-]{1,40}$/; otherwise throws
 *   `run-config-invalid`.
 * @returns {dir, event, finish} bound to this run. Owns only this directory.
 */
export async function createRun({reportsDir,runId,kind}) {
 if(!/^[a-z0-9-]{1,80}$/.test(runId??'')||!/^[a-z0-9-]{1,40}$/.test(kind??''))throw new Error('run-config-invalid');
 await mkdir(reportsDir,{recursive:true});const dir=path.join(reportsDir,runId);await mkdir(dir);
 const metadata={schemaVersion:1,platform:'android',runId,kind,status:'running',startedAt:new Date().toISOString()};
 await atomicJson(path.join(dir,'run.json'),metadata);
 let finished=false;
 return {dir,
 /**
  * Append one timestamped stage event to run.jsonl. Rejects malformed
  * stage/status (pattern /^[a-z0-9-]{1,80}$/) or reason (<=100 token chars)
  * with `event-invalid`, and any call after finish with `run-finished`. No
  * return value; events are append-only.
  */
 async event({stage,status,reason}){if(finished)throw new Error('run-finished');if(!/^[a-z0-9-]{1,80}$/.test(stage??'')||!/^[a-z0-9-]{1,80}$/.test(status??'')||(reason!==undefined&&!/^[a-z0-9-]{1,100}$/.test(reason)))throw new Error('event-invalid');await appendFile(path.join(dir,'run.jsonl'),JSON.stringify({at:new Date().toISOString(),stage,status,...(reason?{reason}:{})})+'\n')},
 /**
  * Finalize the run: validate status/reason/cleanup, write result.json and
  * update run.json atomically, then mark the run terminal. `status` must be one
  * of passed/failed/skipped/env-block/interrupted/observed; `cleanup` one of
  * passed/failed/not-required. Rejects `passed` with failed cleanup or any
  * second call. Returns the result object; owns only this run's files.
  */
 async finish({status,reason,cleanup}={}){if(finished)throw new Error('run-finished');if(!['passed','failed','skipped','env-block','interrupted','observed'].includes(status))throw new Error('run-status-invalid');if(reason!==undefined&&!/^[a-z0-9-]{1,100}$/.test(reason))throw new Error('run-reason-invalid');if(cleanup!==undefined&&!['passed','failed','not-required'].includes(cleanup))throw new Error('run-cleanup-invalid');if(status==='passed'&&cleanup==='failed')throw new Error('run-cleanup-invalid');const result={schemaVersion:1,platform:'android',runId,status,...(reason?{reason}:{}),cleanup:cleanup??'not-required',finishedAt:new Date().toISOString()};await atomicJson(path.join(dir,'result.json'),result);await atomicJson(path.join(dir,'run.json'),{...metadata,status,finishedAt:result.finishedAt});finished=true;return result}};
}



