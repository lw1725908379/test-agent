/**
 * Purpose: standalone Android intro handoff, verifying the Hybrid->Unity
 * handoff and same-session QA binding. Explicit exclusivity declaration is
 * required. It does not reset, call admin, create a character, or move the
 * player.
 * Layer: standalone CLI script (RN_ANDROID_RUN_ID). Reads account config from
 * .secrets (category only); writes result.json, run.jsonl and the framework run
 * metadata under .reports/runs/<runId>/, which it owns.
 * Contract: acquires a local exclusive lease, closes only the shell connection
 * and lease it created in finally, and finishes the framework run with an
 * observed/env-block verdict. Sensitive config is read by category, not copied.
 */
import {writeFile,appendFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {acquireLease} from '../framework/lease.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRun} from '../framework/run.mjs';
import {connectShell} from '../device/app.mjs';
import {readAccountConfig,ensureAuthenticatedViaApi,ensureCharacterViaApi,verifyBackend,readIdentity,readProfile} from '../flows/account.mjs';
import {launchIntroFromShell} from '../flows/intro-entry.mjs';
import {readQaSnapshot} from '../device/qa-diag.mjs';
import {waitForIntroReady} from '../flows/intro-readiness.mjs';
import {createHash} from 'node:crypto';
import {createProductLogAudit,resolveUnityProcessPid,writeProductLogArtifact} from '../device/product-logs.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const runId=process.env.RN_ANDROID_RUN_ID;
if(!/^[a-z0-9-]{1,80}$/.test(runId??''))throw Error('run-id-required');
const reportsDir=path.join(root,'android','.reports','runs');
await mkdir(reportsDir,{recursive:true});
const frameworkRun=await createRun({reportsDir,runId,kind:'intro'});
const dir=frameworkRun.dir;
const pkg='com.lqoasispteltd.redname.hybrid.dev';
const EXPECTED_ORIGIN='https://rn-test.zaohua.top';
const report={runId,status:'running',steps:[],touchRequests:0,resetRequests:0,gmRequests:0,loginRequests:0,aliasRequests:0};
let app,lease,productLogAudit=null,adb=null,serial=null;
/**
 * Write a full snapshot of `report` to this run's result.json; overwrites on
 * each call, no return value.
 */
const persist=()=>writeFile(path.join(dir,'result.json'),JSON.stringify(report,null,2)+'\n');
/**
 * Record one event: append it to `report.steps`, append a timestamped line to
 * run.jsonl for a durable trail, then persist the snapshot. Async for the file
 * appends; events are written verbatim, so callers must pre-sanitize sensitive
 * fields. No return value.
 */
const record=async event=>{report.steps.push(event);await appendFile(path.join(dir,'run.jsonl'),JSON.stringify({at:new Date().toISOString(),...event})+'\n');await persist();};
try{
 if(process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT!=='1'||process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1')throw Error('exclusive-account-declaration-required');
 adb=process.env.RN_ANDROID_ADB;serial=process.env.RN_ANDROID_SERIAL;if(!adb||!serial)throw Error('device-required');
 const readDeviceRows=()=>execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/^\S+\s+\S+/.test(x)&&!x.startsWith('List of devices'));
 let rows=[];
 for(let attempt=0;attempt<2;attempt++){
  try{rows=readDeviceRows();}catch{rows=[];}
  if(rows.length===1&&/^\S+\s+device\s*$/.test(rows[0])&&rows[0].split(/\s+/)[0]===serial)break;
  if(attempt===0)await new Promise(resolve=>setTimeout(resolve,250));
 }
 if(rows.length!==1||!/^\S+\s+device\s*$/.test(rows[0])||rows[0].split(/\s+/)[0]!==serial)throw Error('device-ownership');
 const forwards=execFileSync(adb,['forward','--list'],{encoding:'utf8',timeout:8000}).trim();if(forwards)throw Error('forward-ownership-unknown');
 const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
 const expected={openid:account.openid};
 lease=await acquireLease(path.join(root,'.secrets','android-exclusive.lease'),{runId});
 await record({name:'ownership',status:'local-lease-acquired',pcAccount:'absent',crossHost:'operator-declared-exclusive'});
 const dump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:8000});
 if(!dump.includes('QaDiagMainProvider')||!dump.includes('QaDiagUnityProvider'))throw Error('qa-provider-missing');
 productLogAudit=await createProductLogAudit({adb,serial,packageName:pkg,runId,expectedOrigin:EXPECTED_ORIGIN});
 const shellComponent=pkg+'/com.forgeax.packager.chromium.MainActivity';
 const unityComponent=pkg+'/com.forgeax.packager.chromium.HybridUnityActivity';
 /**
  * Classify the foreground Activity as 'unity' | 'shell' | 'unknown' from the
  * topResumedActivity line. Returns a string; execFileSync errors propagate to
  * the caller. Read-only shell query, no side effects.
  */
 const foreground=()=>{
  const text=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000});
  const line=text.split('\n').find(x=>x.includes('topResumedActivity'))??'';
  if(line.includes(unityComponent))return 'unity';
  if(line.includes(shellComponent))return 'shell';
  return 'unknown';
 };
 const first=foreground();await record({name:'foreground',activity:first});
 if(first==='shell'){
  app=await connectShell({adb,serial,packageName:pkg});await verifyBackend(app);
  // Login is API-only (`/api/realm/login` or verified cached session); never
  // fall back to the visible Account form in this standalone entry.
  const auth=await ensureAuthenticatedViaApi(app,account);
  if(!['reused','signed-in-api'].includes(auth.status))throw Error('shell-identity-unverified');
  report.authStatus=auth.status;
  report.loginRequests=auth.status==='reused'?0:1;
  if((await readIdentity(app,expected.openid)).status!=='verified')throw Error('identity-unverified');
  let profile=await readProfile(app);
  if(profile.realm||Number(profile.epoch)>0||profile.prisonCleared!==false)throw Error('intro-profile-precondition');
  const character=await ensureCharacterViaApi(app,account,{nickname:process.env.RN_ANDROID_NICKNAME||'AndroidQA021'});
  profile=character.profile;report.aliasRequests=character.aliasAttempts??0;
  await record({name:'character',status:character.status,hasName:profile.hasName===true,realmPresent:!!profile.realm,epoch:Number(profile.epoch),prisonCleared:profile.prisonCleared,hasSentence:profile.hasSentence===true,aliasAttempts:report.aliasRequests});
  const launched=await launchIntroFromShell({app,account});
  await record({name:'intro-launch',receipt:launched.receipt,seatSource:launched.seat.source,seatStatus:launched.seat.status,seatHttp:launched.seat.http,seatCode:launched.seat.code,documentLoaded:launched.documentLoaded});
  let observed=false;for(let i=0;i<90;i++){if(foreground()==='unity'){observed=true;break}await new Promise(r=>setTimeout(r,1000))}
  await record({name:'unity-foreground',matched:observed});if(!observed)throw Error('unity-handoff-not-observed');
 }else if(first==='unity'){
  await record({name:'intro-launch',status:'reused-existing-unity'});
 }else throw Error('hybrid-foreground-unknown');
 const expectedTag='sha256:'+createHash('sha256').update(expected.openid).digest('hex').slice(0,12);
 const readiness=await waitForIntroReady({
  // Sample source: one bounded QA snapshot per poll; no session mutation.
  read:()=>readQaSnapshot({adb,serial,timeoutMs:5000}),
  // Fails closed: abort binding if the Unity Activity is no longer foreground.
  verifyForeground:async()=>{if(foreground()!=='unity')throw Error('unity-foreground-changed')},
  // Persist each readiness sample as a recorded step for the evidence trail.
  expectedTag,onSample:async sample=>record({name:'unity-readiness',...sample}),
 });
 if(!readiness.ready)throw Error(readiness.reason);
 await record({name:'unity-bound',attempts:readiness.attempts,elapsedMs:readiness.elapsedMs,storyOracle:'not-verified'});
 report.status='unity-bound-p0-pending';
}catch(e){report.status='blocked';report.reason=/^[a-z0-9-]+$/.test(e.message)?e.message:'operation-unavailable';await record({name:'failure',reason:report.reason}).catch(()=>{})}
finally{
 if(app)try{await app.close();report.shellCleanup='passed'}catch{report.shellCleanup='failed';report.status='blocked'}
 if(lease)try{await lease.release();report.leaseCleanup='passed'}catch{report.leaseCleanup='failed';report.status='blocked'}
 if(productLogAudit)try{
  const unityPid=await resolveUnityProcessPid({adb,serial,packageName:pkg});
  const artifact=await productLogAudit.finish({
   unityPid,expectedOrigin:EXPECTED_ORIGIN,
   evaluationOptions:{expectedOrigin:EXPECTED_ORIGIN,requireOrigin:true,requireJournalScene:true,requireNoAnomalies:true},
  });
  await writeProductLogArtifact({dir,artifact});
  report.productLogs={
   artifact:'product-logs.json',status:artifact.summary.status,gate:artifact.gate,
   window:artifact.window,counts:artifact.summary.counts,
   warnings:artifact.summary.counts?.warnings??0,anomalies:artifact.summary.anomalies,
  };
  await record({name:'product-logs',status:artifact.gate?.ok===true?'verified':'failed',artifact:'product-logs.json',reasons:artifact.gate?.reasons??[]});
  if(report.status==='unity-bound-p0-pending'&&artifact.gate?.ok!==true){report.status='blocked';report.reason=`product-log-${artifact.gate?.status??'unverified'}`;}
 }catch(error){report.productLogs={artifact:null,status:'unavailable',error:sanitizeError(error)};if(report.status==='unity-bound-p0-pending'){report.status='blocked';report.reason='product-log-audit-failed';}}
 await persist();
 const terminal=report.status==='unity-bound-p0-pending'?'observed':'env-block';
 await frameworkRun.finish({status:terminal,reason:report.reason,cleanup:report.shellCleanup==='failed'||report.leaseCleanup==='failed'?'failed':'passed'});
 console.log(JSON.stringify(report));if(report.status!=='unity-bound-p0-pending')process.exitCode=2;
}







