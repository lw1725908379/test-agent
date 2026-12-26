/**
 * Purpose: read-only Android preflight. Verifies the current configuration,
 * device ownership, Activity/provider state and existing identity; no login,
 * navigation, touch, session restore or PC configuration.
 * Layer: standalone CLI script (RN_ANDROID_RUN_ID) invoked directly or by the
 * local runner. Reads account config from .secrets (category only). Writes
 * run.json/run.jsonl/result.json under .reports/runs/<runId>/ via createRun,
 * which it owns; acquires and releases a local exclusive lease.
 * Contract: observes only; a shell foreground checks identity but never
 * restores a cached session or reloads the shell. SIGINT/SIGTERM set an
 * interrupt flag checked between stages. Non-observed results exit code 2.
 */
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig,verifyBackend,readIdentity} from '../flows/account.mjs';
import {connectShell} from '../device/app.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {readQaSnapshot} from '../device/qa-diag.mjs';
const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),root=path.dirname(android);
const runId=process.env.RN_ANDROID_RUN_ID,adb=process.env.RN_ANDROID_ADB,serial=process.env.RN_ANDROID_SERIAL;
const run=await createRun({reportsDir:path.join(android,'.reports','runs'),runId,kind:'preflight'});
let lease,app,status='env-block',reason='preflight-incomplete',cleanup='passed',interrupted=false;
/**
 * Signal handlers for cooperative shutdown: `cancelled` only sets the
 * `interrupted` flag; `checkInterrupted` throws `run-interrupted` at stage
 * boundaries so cleanup still runs. No forced exit or I/O in the handlers.
 */
const cancelled=()=>{interrupted=true};const checkInterrupted=()=>{if(interrupted)throw Error('run-interrupted')};process.on('SIGINT',cancelled);process.on('SIGTERM',cancelled);
try{
 if(process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1')throw Error('account-ownership-unconfirmed');
 if(!adb||!serial)throw Error('device-required');
 const secretRoot=path.resolve(root,'.secrets');const actualRoot=await realpath(secretRoot);if(actualRoot.toLowerCase()!==secretRoot.toLowerCase())throw Error('secret-directory-unexpected');
 lease=await acquireLease(path.join(root,'.secrets','android-exclusive.lease'),{runId});
 await run.event({stage:'ownership',status:'declared'});checkInterrupted();
 const rows=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/^\S+\s+\S+/.test(x)&&!x.startsWith('List of devices'));
 if(rows.length!==1||!/^\S+\s+device\s*$/.test(rows[0])||rows[0].split(/\s+/)[0]!==serial)throw Error('device-ownership');
 await run.event({stage:'device',status:'verified'});checkInterrupted();
 const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
 const pkg=process.env.RN_ANDROID_PACKAGE||'com.lqoasispteltd.redname.hybrid.dev';
 if(!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(pkg))throw Error('package-invalid');
 const packageDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:8000});
 if(!packageDump.includes('QaDiagMainProvider')||!packageDump.includes('QaDiagUnityProvider'))throw Error('qa-provider-missing');
 await run.event({stage:'qa-providers',status:'verified'});checkInterrupted();
 const foreground=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000}).split('\n').find(x=>x.includes('topResumedActivity'))||'';
 if(foreground.includes(pkg+'/com.forgeax.packager.chromium.MainActivity')){
  app=await connectShell({adb,serial,packageName:pkg});await verifyBackend(app);
  // Strictly read-only: do not restore a cached session, log in, or reload the shell here.
  if((await readIdentity(app,account.openid)).status!=='verified')throw Error('shell-identity-unverified');
  await run.event({stage:'shell-identity',status:'verified'});checkInterrupted();
 }else if(foreground.includes(pkg+'/com.forgeax.packager.chromium.HybridUnityActivity')){
  const device=await bindWalkDevice({adb,serial,packageName:pkg});
  const q=await readQaSnapshot({adb,serial,timeoutMs:5000});await device.verify();
  const s=q.status,c=s?.connection??{},tag='sha256:'+createHash('sha256').update(account.openid).digest('hex').slice(0,12);
  if(!s?.ok||s.host?.kind!=='hybrid-scene'||c.accountTag!==tag||!c.hasServer||!c.routeReady||!c.helloReceived||c.awaitingInit!==false||!s.player?.present||!Number.isSafeInteger(s.player.id)||!Number.isSafeInteger(c.wireEpoch)||!Number.isSafeInteger(c.initLoadGen)||!Number.isSafeInteger(c.locSeq)||c.locSeq<=0||!s.scene?.locId)throw Error('unity-binding-unverified');
  await run.event({stage:'unity-binding',status:'verified'});checkInterrupted();
  await run.event({stage:'environment',status:'unverified',reason:'shell-not-foreground'});
 }else throw Error('foreground-unverified');
 checkInterrupted();status='observed';reason=undefined;
}catch(e){reason=/^[a-z0-9-]{1,100}$/.test(e?.message??'')?e.message:'preflight-unavailable';if(reason==='run-interrupted')status='interrupted';await run.event({stage:'preflight',status:'blocked',reason}).catch(()=>{})}
finally{

 if(app)try{await app.close()}catch{cleanup='failed'}
 if(lease)try{await lease.release()}catch{cleanup='failed'}
 if(interrupted&&cleanup!=='failed'){status='interrupted';reason='run-interrupted'}
 if(cleanup==='failed'){status='env-block';reason='cleanup-unverified'}
 const result=await run.finish({status,reason,cleanup});process.removeListener('SIGINT',cancelled);process.removeListener('SIGTERM',cancelled);console.log(JSON.stringify(result));if(status!=='observed')process.exitCode=2;
}







