/**
 * Purpose: one-run Android walk-coach attempt to the live tattooist stand, then
 * open the dialogue only if same-session reach and the actionable surface agree.
 * Layer: standalone CLI script (RN_ANDROID_RUN_ID) driven by explicit exclusive
 * test-environment declarations; no GM reset or character creation here.
 * Reads account config from .secrets (category only); writes walk-events.jsonl,
 * result-summary.json and framework run metadata under
 * .reports/runs/<runId>/, which it owns. Requires a local scrcpy server jar and
 * stick calibration from env; validated env values are categories/numbers only.
 * Contract: emits sanitized events, verifies binding on cleanup, releases only
 * its own lease, and fails closed when reach or ownership cannot be proven.
 */
import {appendFile,mkdir,stat,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {readQaNavigationPlan} from '../device/qa-navigation.mjs';
import {runQaWalkToTarget} from '../flows/qa-walk-run.mjs';
import {openBrokerDialogueAtReach,readBrokerSurface} from '../flows/prison-broker.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';
import {createProductLogAudit,writeProductLogArtifact} from '../device/product-logs.mjs';

const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.dirname(android),runId=process.env.RN_ANDROID_RUN_ID;
const adb=process.env.RN_ANDROID_ADB,serial=process.env.RN_ANDROID_SERIAL;
const pkg=process.env.RN_ANDROID_PACKAGE||'com.lqoasispteltd.redname.hybrid.dev';
const serverJar=process.env.RN_ANDROID_SCRCPY_SERVER;
const routeOnly=process.env.RN_ANDROID_WALK_ROUTE_ONLY==='1';
const reportsDir=path.join(android,'.reports','runs');
if(!/^[a-z0-9-]{1,80}$/.test(runId??''))throw new Error('run-id-required');
const run=await createRun({reportsDir,runId,kind:'npc-walk-and-dialogue'});
let device,lease,productLogAudit,status='env-block',reason='run-incomplete',cleanup='passed';
let walk=null,dialogue=null,routeReach=null,stickRequests=0,stickUpdates=0,p0Verified=false,routeBound=false,movementStarted=false;
let failureError=null,replanFailures=0;
const releaseEvidence={holdClosed:0,upWriteVerified:0,upWriteUnverified:0,neutralSamples:0,releaseUnverifiedFailures:0};
const forwardCleanup={verified:null,failed:0,remaining:null,status:'not-observed',resourceEvents:0};
/**
 * Deep-copy an event for logging with sensitive keys removed (scene, sceneToken,
 * agentId, actor, account, openid, token) at every level. Returns a new value;
 * originals are untouched. All logged events must pass through this so no
 * identifiers or tokens reach walk-events.jsonl.
 */
const safeEvent=value=>{
  if(Array.isArray(value))return value.map(safeEvent);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([k])=>!['scene','sceneToken','agentId','actor','account','openid','token'].includes(k))
    .map(([k,v])=>[k,safeEvent(v)]));
};
/**
 * Advance run state from an event (p0/route-bound verification flags, stick and
 * cleanup counters) and append its sanitized form to walk-events.jsonl. Async
 * for the file append; no return value. Callers pass already-sanitizable events.
 */
const record=async event=>{
  const safe=safeEvent(event);
  if(event?.stage==='p0'&&event?.status==='verified')p0Verified=true;
  if(event?.stage==='route-bound'&&event?.status==='candidate')routeBound=true;
  if(event?.event==='stick-requested'){stickRequests++;movementStarted=true;}
  if(event?.event==='stick')stickUpdates++;
  if(event?.event==='release-unverified-on-failure')releaseEvidence.releaseUnverifiedFailures++;
  if(event?.event==='hold-closed'){releaseEvidence.holdClosed++;if(event.upWriteVerified===true)releaseEvidence.upWriteVerified++;else releaseEvidence.upWriteUnverified++;}
  if(event?.event==='segment-neutral'||event?.event==='settling')releaseEvidence.neutralSamples++;
  if(event?.event==='route-replan-failed')replanFailures++;
  if(event?.event==='resource-cleanup'){
    forwardCleanup.resourceEvents++;
    if(event.verified!==true||event.settled!==true)forwardCleanup.failed++;
    else if(forwardCleanup.verified!==false)forwardCleanup.verified=true;
  }
  if(Array.isArray(event?.timings))for(const timing of event.timings){
    if(timing?.label!=='qa.forward.cleanup.result')continue;
    if(timing.status==='verified'){if(forwardCleanup.failed===0)forwardCleanup.verified=true;}
    else forwardCleanup.failed++;
  }
  await appendFile(path.join(run.dir,'walk-events.jsonl'),JSON.stringify({at:new Date().toISOString(),...safe})+'\n');
};
/**
 * Parse an env var as a positive safe integer (unit: device pixels / ms per
 * mapping). Returns the number or null when absent/invalid; callers use null to
 * fail closed on incomplete calibration.
 */
const num=(name)=>{const v=Number(process.env[name]);return Number.isSafeInteger(v)&&v>0?v:null};
try{
  if(process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1'||process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT!=='1'||
     process.env.RN_ANDROID_ENVIRONMENT_VERIFIED!=='1')throw new Error('exclusive-test-environment-not-declared');
  if(!adb||!serial||!serverJar||!await stat(serverJar).then(()=>true,()=>false))throw new Error('walk-touch-prerequisite-missing');
  if(process.env.RN_ANDROID_ASSUME_FLAT_PLANE!=='1')throw new Error('flat-plane-assumption-required');
  const rows=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/)
    .filter(x=>/^\S+\s+\S+/.test(x)&&!x.startsWith('List of devices'));
  if(rows.length!==1||!/^\S+\s+device\s*$/.test(rows[0])||rows[0].split(/\s+/)[0]!==serial)throw new Error('device-ownership');
  if(execFileSync(adb,['forward','--list'],{encoding:'utf8',timeout:8000}).trim())throw new Error('forward-ownership-unknown');
  const calibration={w:num('RN_ANDROID_DISPLAY_W'),h:num('RN_ANDROID_DISPLAY_H'),
    x:num('RN_ANDROID_STICK_X'),y:num('RN_ANDROID_STICK_Y'),radius:num('RN_ANDROID_STICK_RADIUS')};
  if(Object.values(calibration).some(v=>v===null))throw new Error('stick-calibration-incomplete');
  await mkdir(run.dir,{recursive:true});
  const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
  lease=await acquireLease(path.join(root,'.secrets','android-exclusive.lease'),{runId});
  productLogAudit=await createProductLogAudit({adb,serial,packageName:pkg,runId,expectedOrigin:'https://rn-test.zaohua.top'});
  await run.event({stage:'ownership',status:'local-lease-acquired'});
  device=await bindWalkDevice({adb,serial,packageName:pkg});
  const packageDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:8000});
  if(!packageDump.includes('QaDiagMainProvider')||!packageDump.includes('QaDiagUnityProvider'))throw new Error('qa-provider-missing');
  await run.event({stage:'device',status:'unity-pid-and-providers-verified'});
  await run.event({stage:'environment',status:'test-verified-in-prior-shell-handoff'});
  const flatY=Number(process.env.RN_ANDROID_FLAT_Y);
  if(!Number.isFinite(flatY))throw new Error('flat-plane-y-required');
  walk=await runQaWalkToTarget({adb,serial,packageName:pkg,account,device,targetId:'tattooist',serverJar,calibration,
    assumeFlatPlane:true,flatPlaneY:flatY,record});
  await run.event({stage:'walk',status:walk.status==='arrived-at-stand-point'?'stand-point-arrived':'walk-failed',
    reason:walk.status==='arrived-at-stand-point'?undefined:walk.status});
  /**
   * Read a fresh QA navigation plan for the tattooist bound to this account and
   * device, and map it to a reach/binding view. Returns environment, account and
   * scene ownership verdicts plus `reach` ('reachable'|'blocked') and the raw
   * plan; throws if the plan cannot be read, so callers fail closed.
   */
  const readTarget=async()=>{
    const plan=await readQaNavigationPlan({adb,serial,targetId:'tattooist',expectedOpenid:account.openid,
      verifyUnity:()=>device.verify(),motionP0Verified:true,stickP1Verified:false});
    return {environment:'test',deviceAccountAssociation:plan.binding.accountMatch?'verified':'unverified',
      sceneOwnership:plan.binding.connectionStable&&plan.binding.agentGenerationStable?'verified':'unverified',
      connectionId:plan.sceneToken??'',sceneInstance:plan.sceneToken??'',targetId:'tattooist',
      reach:plan.current?.canInteractNow===true?'reachable':'blocked',plan};
  };
  if(walk.status==='arrived-at-stand-point'){
    const after=await readTarget();routeReach=after.reach;
    await run.event({stage:'npc-live-reach',status:routeReach==='reachable'?'verified':'blocked',
      reason:routeReach==='reachable'?undefined:'target-not-interactable'});
    if(routeReach==='reachable'&&!routeOnly){
      try{dialogue=await openBrokerDialogueAtReach({device,
        // Re-read a fresh plan before acting; strip the raw `plan` so the
        // dialogue helper sees only the reach/binding view, not internals.
        readCurrentTarget:async()=>{
          const x=await readTarget();return {...x,...(x.plan?{plan:undefined}:{})};
        },readSurface:readBrokerSurface,record});
       await run.event({stage:'npc-dialogue',status:dialogue.status==='opened'||dialogue.status==='already-open'?'observed':'blocked',
         reason:dialogue.status==='opened'||dialogue.status==='already-open'?undefined:dialogue.status});
      }catch(e){await run.event({stage:'npc-dialogue',status:'blocked',reason:/^[a-z0-9-]{1,100}$/.test(e?.message??'')?e.message:'dialogue-unavailable'});}
    }
  }
  const summary={runId,targetId:'tattooist',environment:'test-verified-before-handoff',p0Verified:true,
    stickP1Verified:false,scope:routeOnly?'walk-to-broker':'walk-and-dialogue',
    yPolicy:walk.yPolicy,routeLength:walk.route.points.length,walkStatus:walk.status,
    routeReplans:walk.replanCount??0,
    touchRequests:stickRequests,stickUpdates,
    targetReach:routeReach,dialogueStatus:dialogue?.status??'not-attempted',dialogueTouchRequests:dialogue?.touchRequests??0,
    storyOracle:'not-verified',cleanup:'pending'};
  status=walk.status==='arrived-at-stand-point'?'observed':'failed';
  reason=walk.status==='arrived-at-stand-point'
    ?(routeOnly?(routeReach==='reachable'?'broker-reached':'stand-point-arrived-target-blocked'):
      (dialogue?.status==='opened'?'story-oracle-not-verified':routeReach==='reachable'?'dialogue-not-opened':'npc-not-reachable'))
    :walk.status;
  await writeFile(path.join(run.dir,'result-summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});
}catch(e){
  const detail=sanitizeError(e);
  failureError=detail;
  try{await record({event:'run-error',error:detail});}catch{}
  reason=/^[a-z0-9-]{1,100}$/.test(e?.message??'')?e.message:'walk-npc-unavailable';
  status=movementStarted?'failed':'env-block';
  await run.event({stage:'walk-npc',status:movementStarted?'failed':'blocked',reason}).catch(()=>{});
}
finally{
  if(device)try{await device.verify()}catch{cleanup='failed';status='failed';reason='unity-binding-cleanup-unverified'}
  let productLogs={status:'unavailable',gate:{ok:false,status:'unavailable'}};
  if(productLogAudit)try{
    const artifact=await productLogAudit.finish({unityPid:device?.pid,evaluationOptions:{requireOrigin:true,requireJournalAny:true}});
    await writeProductLogArtifact({dir:run.dir,artifact});
    productLogs={status:artifact.summary.status,gate:artifact.gate,artifact:'product-logs.json'};
  }catch{productLogs={status:'unavailable',gate:{ok:false,status:'unavailable'}}}
  if((status==='observed'||status==='passed')&&productLogs.gate?.ok!==true){status='failed';reason='product-log-unverified'}
  if(lease)try{await lease.release()}catch{cleanup='failed';status='failed';reason='lease-cleanup-unverified'}
  try{
    const raw=adb?execFileSync(adb,['forward','--list'],{encoding:'utf8',timeout:8000}):'';
    forwardCleanup.remaining=raw.split(/\r?\n/).filter(x=>x.includes('tcp:')).length;
  }catch{forwardCleanup.remaining=null;}
  const forwardRequired=movementStarted||p0Verified||forwardCleanup.resourceEvents>0;
  forwardCleanup.status=!forwardRequired&&forwardCleanup.remaining===0?'not-required':
    forwardCleanup.remaining===null?'unverified-probe-failed':
    forwardCleanup.remaining>0?'unverified-remaining':
    forwardCleanup.failed>0||forwardCleanup.verified!==true?'unverified-run-events':'verified';
  if(forwardCleanup.status.startsWith('unverified'))cleanup='failed';
  const summaryPath=path.join(run.dir,'result-summary.json');
  let summary;
  if(await stat(summaryPath).then(()=>true,()=>false)) summary=JSON.parse(await (await import('node:fs/promises')).readFile(summaryPath,'utf8'));
  else summary={runId,targetId:'tattooist',environment:'test-verified-before-handoff',p0Verified,routeBound,
    stickP1Verified:false,scope:routeOnly?'walk-to-broker':'walk-and-dialogue',
    walkStatus:movementStarted?'failed':'blocked',touchRequests:stickRequests,stickUpdates,
    targetReach:routeReach,dialogueStatus:dialogue?.status??'not-attempted',dialogueTouchRequests:dialogue?.touchRequests??0,
    storyOracle:'not-verified',failureReason:reason};
  const touchReleaseStatus=releaseEvidence.releaseUnverifiedFailures>0?'unverified':
    releaseEvidence.neutralSamples>=2?'verified-neutral-samples':
    releaseEvidence.upWriteVerified>0&&releaseEvidence.upWriteUnverified===0?'up-write-only':'not-attempted';
  const businessStatus=walk?.status??(movementStarted?'failed':'blocked');
  summary.businessStatus=businessStatus;
  summary.touchRelease={status:touchReleaseStatus,...releaseEvidence};
  summary.forwardCleanup={status:forwardCleanup.status,remainingForwards:forwardCleanup.remaining,
    failed:forwardCleanup.failed,resourceCleanupEvents:forwardCleanup.resourceEvents};
  summary.replanFailures=replanFailures;
  summary.productLogs=productLogs;
  if(failureError)summary.failureError=failureError;
  summary.cleanup=cleanup;await writeFile(summaryPath,JSON.stringify(summary,null,2)+'\n',{flag:'w'});
  const result=await run.finish({status,reason,cleanup});
  console.log(JSON.stringify({runId,status:result.status,reason:result.reason,cleanup:result.cleanup,
    walkStatus:walk?.status??null,businessStatus:summary.businessStatus,
    touchReleaseStatus:summary.touchRelease?.status??null,forwardCleanupStatus:summary.forwardCleanup?.status??null,
    routeReach,dialogueStatus:dialogue?.status??'not-attempted',
    stickRequests,stickUpdates,dialogueTouchRequests:dialogue?.touchRequests??0}));
  if(status==='failed'||status==='env-block')process.exitCode=2;
}
