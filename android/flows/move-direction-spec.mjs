/*
 * Result envelope and evidence persistence for direction cases (flows layer).
 * Builds the initial env-block result, runs a case through move-direction-runtime,
 * maps failures to fail-closed statuses, and writes result.json atomically so a
 * late in-flight write cannot clobber final evidence. All file writes go through
 * info.outputPath/info.attach under the active run.
 */
import {rename,writeFile} from 'node:fs/promises';
import {runDirectionCase} from './move-direction-runtime.mjs';
const evidenceTails=new WeakMap();

/**
 * Build the initial fail-closed result envelope for one direction case: status
 * env-block/not-started, zero touch/TP counters, screenshots missing with the
 * redaction reason, and empty events. runId comes from RN_ANDROID_RUN_ID (or
 * 'local' for an offline run).
 */
export function directionResult(caseId,direction) {
  return {schemaVersion:1,runId:process.env.RN_ANDROID_RUN_ID||'local',caseId,direction,status:'env-block',
    reason:'not-started',touchRequests:0,tpRequests:0,
    screenshots:{status:'missing',reason:'watermark redaction not verified'},events:[]};
}

/**
 * Atomically write result.json via a tmp file + rename, serializing per result
 * object so a late in-flight write cannot replace final evidence with an older
 * snapshot. Write errors propagate; no state other than evidenceTails is mutated.
 */
function persist(info,result) {
  // A timeout can race an in-flight write. Serialize per case so a late write
  // cannot overwrite the release/final evidence with an older snapshot.
  const previous=evidenceTails.get(result)??Promise.resolve();
  const next=previous.catch(()=>{}).then(async()=>{
    const target=info.outputPath('result.json'), temporary=info.outputPath('result.json.tmp');
    await writeFile(temporary,JSON.stringify(result,null,2)+'\n');
    await rename(temporary,target);
  });
  evidenceTails.set(result,next);
  return next;
}

/**
 * Run one direction case: mark the result running, persist it, then delegate to
 * runDirectionCase with ADB/serial from the environment. The record callback
 * counts input-down requests as touchRequests and flushes evidence on every
 * event, so an interrupted run cannot look untouched. Mutates `result` in place
 * and returns the runDirectionCase outcome; the caller maps a thrown error via
 * recordDirectionError.
 */
export async function executeDirection(result,info) {
  result.status='running';result.reason='';
  await persist(info,result);
  return runDirectionCase({adb:process.env.RN_ANDROID_ADB,serial:process.env.RN_ANDROID_SERIAL,
    direction:result.direction,record:async event=>{
      if(event.event==='input-down-requested') result.touchRequests++;
      result.events.push(event);
      // Flush the request before DOWN, so an interrupted run cannot look untouched.
      await persist(info,result);
    }});
}

/**
 * Map a thrown error to a fail-closed status/reason on `result`: recognized
 * oracle-invalid:, data-precondition: and env-block: codes are preserved, every
 * other failure becomes failed/direction-run-failed. Mutates only `result`.
 */
export function recordDirectionError(result,error) {
  const msg=typeof error?.message==='string'?error.message:'';
  if (/^oracle-invalid: [\w-]+$/.test(msg)) result.status='oracle-invalid';
  else if (/^data-precondition: [\w-]+$/.test(msg)) result.status='data-precondition';
  else if (/^env-block: [\w-]+$/.test(msg)) result.status='env-block';
  else result.status='failed';
  result.reason=/^(?:oracle-invalid|data-precondition|env-block): [\w-]+$/.test(msg) ? msg : 'direction-run-failed';
}

/**
 * Finalize a case: persist result.json once more, then attach its JSON text as
 * the 'steps' evidence on the active run. Both writes go through `info`; failures
 * propagate so a missing evidence attachment cannot be reported as passed.
 */
export async function saveDirectionResult(info,result) {
  const text=JSON.stringify(result,null,2)+'\n';
  await persist(info,result);
  await info.attach('steps',{body:text,contentType:'application/json'});
}
