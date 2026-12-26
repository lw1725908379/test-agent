/**
 * Purpose: Android intro/prison prelude runner. No default writes: select a
 * phase explicitly via RN_ANDROID_PRELUDE_ACTION (inspect|prepare|launch|enter|
 * reset); the default phase is inspect. Product actions are API-only.
 * Layer: standalone CLI script. Reads account config from .secrets (category
 * only, no credentials copied here) and writes its result.json into
 * .reports/<runId>/; it owns that output directory only.
 * Side-effect ownership: opens a Hybrid shell connection when a phase needs it,
 * calls admin APIs (login/me/locatePlayer) for seat oracles, and issues a GM
 * guide reset only in `reset` with explicit opt-in. finally closes the shell
 * and reports any forwards left behind by this run; it never removes forwards
 * it did not create.
 */
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {connectShell,resolvePackage,SHELL_ACTIVITY,UNITY_ACTIVITY} from '../device/app.mjs';
import {readQaSnapshot} from '../device/qa-diag.mjs';
import {readAccountConfig,ensureAuthenticatedViaApi,ensureCharacterViaApi,readIdentity,readProfile,verifyBackend} from '../flows/account.mjs';
import {prepareVerdictReceipt} from '../flows/verdict-receipt.mjs';
import {launchIntroFromShell} from '../flows/intro-entry.mjs';
import {evaluateStartOracle,startStatus} from '../flows/prelude-oracle.mjs';
import {adminLogin,adminMe,adminLocatePlayer,adminGuideReset} from '../../test/flows/admin-api.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const androidRoot=path.join(root,'android');
const phase=process.env.RN_ANDROID_PRELUDE_ACTION||'inspect';
const runId=process.env.RN_ANDROID_PRELUDE_ID||`prelude-${new Date().toISOString().replace(/[-:.TZ]/g,'').slice(0,14)}`;
if(!['inspect','prepare','launch','enter','reset'].includes(phase)) throw Error('invalid-prelude-phase');
if(!/^[a-z0-9-]{1,80}$/.test(runId)) throw Error('invalid-prelude-run-id');
const packageName=resolvePackage();
const outputDir=path.join(androidRoot,'.reports',runId);
await mkdir(outputDir,{recursive:true});
const report={schemaVersion:1,runId,phase,package:packageName,status:'running',steps:[],touchRequests:0,tpRequests:0,resetRequests:0};
/**
 * Persist the in-memory `report` to this run's result.json. Overwrites on every
 * call (idempotent snapshot); no return value. Owned file path is fixed at
 * start, so it cannot write outside .reports/<runId>/.
 */
const persist=()=>writeFile(path.join(outputDir,'result.json'),JSON.stringify(report,null,2)+'\n','utf8');
/**
 * Append one named step to `report.steps` with a status and optional detail.
 * Purely in-memory mutation; durability happens on the next persist().
 */
const step=(name,status,detail={})=>report.steps.push({name,status,...detail});
/**
 * Resolve after `ms` milliseconds (unit: ms). Used only to poll the foreground
 * Activity with a bounded deadline; no side effects.
 */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
/**
 * Best-effort snapshot of `adb forward --list` lines. On any failure returns []
 * so ownership checks can compare before/after without aborting cleanup.
 */
const readForwards=adb=>{
  try{return execFileSync(adb,['forward','--list'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);}
  catch{return [];}
};
let app;
let forwardsBefore=[];
try{
  const adb=process.env.RN_ANDROID_ADB,serial=process.env.RN_ANDROID_SERIAL;
  if(!adb||!serial) throw Error('env-block: adb-serial-required');
  forwardsBefore=readForwards(adb);
  const devices=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/\sdevice$/.test(x));
  if(devices.length!==1||!devices[0].startsWith(serial+'\t')) throw Error('env-block: device-ownership');
  const account=await readAccountConfig();
  const packageDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',packageName],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
  if(!packageDump.includes(`versionName=`)) throw Error('env-block: package-not-installed');
  report.packageInfo={
    versionName:/versionName=([^\s]+)/.exec(packageDump)?.[1]??null,
    versionCode:Number(/versionCode=(\d+)/.exec(packageDump)?.[1]??0),
    qaProviders:packageDump.includes('QaDiagMainProvider')&&packageDump.includes('QaDiagUnityProvider'),
    debuggable:/\bDEBUGGABLE\b/.test(packageDump),
  };
  /**
   * Read the raw `dumpsys activity activities` text for the device. Read-only
   * shell command; returns stdout and lets execFileSync errors propagate.
   */
  const foregroundDump=()=>execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000,stdio:['ignore','pipe','ignore']});
  /**
   * Check whether a dumpsys snapshot reports `component` as topResumedActivity.
   * @param dump raw foreground dump text.
   * @param component full component name; only the class after '/' is matched.
   * Returns a boolean; escapes regex metacharacters in the class name.
   */
  const hasActivity=(dump,component)=>{
    const short=component.split('/')[1];
    return new RegExp('topResumedActivity=.*'+short.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).test(dump);
  };
  /**
   * Classify the current foreground as 'shell' | 'unity' | 'unknown' by matching
   * the known Hybrid/Unity activities. Returns a string; never throws on an
   * unknown activity, so callers must gate on the 'unknown' case.
   */
  const readForeground=()=>{
    const dump=foregroundDump();
    if(hasActivity(dump,SHELL_ACTIVITY)) return 'shell';
    if(hasActivity(dump,UNITY_ACTIVITY)) return 'unity';
    return 'unknown';
  };
  const foreground=readForeground();
  if(foreground==='unknown') throw Error('env-block: hybrid-activity-not-foreground');
  report.foreground=foreground;
  report.shellForeground=foreground==='shell';
  report.unityForeground=foreground==='unity';

  if(phase==='inspect'||phase==='prepare'||phase==='launch'||phase==='enter'||phase==='reset'){
    const qaBefore=await readQaSnapshot({adb,serial});
    step('qa-snapshot-before',qaBefore.status?.ok?'executed':'blocked',qaBefore);
    if(!qaBefore.host?.ok) throw Error('env-block: qa-diagnostic-host-unavailable');
  }

  process.env.RN_ADMIN_BASE='https://rn-admin-test.zaohua.top';
  const admin=await adminLogin({base:process.env.RN_ADMIN_BASE});
  if(!admin.ok) throw Error('env-block: admin-auth-unverified');
  const permissions=await adminMe({base:process.env.RN_ADMIN_BASE});
  if(!permissions.ok||!permissions.data?.effective_permissions?.includes('economy.gm.apply'))
    throw Error('env-block: admin-permission-unverified');
  /**
   * Query the authoritative backend seat for this account in the intro realm
   * (realmId 'intro', cycleEpoch 1). Returns the seat response with a boolean
   * `data.seated`; throws `oracle-invalid` if the oracle cannot be trusted.
   */
  const readSeat=async()=>{
    const seat=await adminLocatePlayer(account.openid,{realmId:'intro',cycleEpoch:1});
    if(!seat.ok||typeof seat.data?.seated!=='boolean') throw Error('oracle-invalid: intro-seat-unavailable');
    return seat;
  };
  const seatBefore=await readSeat();
  step('intro-seat-before','executed',{seated:seatBefore.data.seated});

  /**
   * Fold a QA snapshot, observed Hybrid->Unity handoff and backend seat into a
   * verdict on `report` (qaAccountMatches/handoffObserved/startVerified/status/
   * oracle/limitations). Delegates the decision to evaluateStartOracle; when
   * unverified it records explicit limitations and never claims story start
   * from Activity/journal/seat/HTTP success alone. No I/O or return value.
   */
  const finishInspection=(qa,handoffObserved,seated)=>{
    const oracle=evaluateStartOracle({qa,openid:account.openid,handoffObserved,seated});
    report.qaAccountMatches=oracle.facts.accountMatches;
    report.handoffObserved=oracle.sceneReady;
    report.startVerified=oracle.verified;
    report.status=startStatus(oracle);
    report.oracle={sceneReady:oracle.sceneReady,storyExposed:oracle.storyExposed,storyStart:oracle.storyStart,missing:oracle.missing};
    if(!oracle.verified){
      report.limitations=[];
      if(!oracle.sceneReady) report.limitations.push('Unity same-session scene not ready.');
      if(!oracle.storyExposed) report.limitations.push('QA status lacks same-session kol/prison_spit/prison_escaped/reach.');
      if(oracle.storyExposed&&!oracle.storyStart) report.limitations.push('Story start counters/reach are not the prison start baseline.');
      if(oracle.sceneReady&&!oracle.storyExposed) report.status='oracle-invalid';
      report.limitations.push('Activity/journal/server seat and HTTP success alone do not prove the story start state.');
    }
  };

  if(phase==='inspect'){
    if(foreground==='shell'){
      app=await connectShell({adb,serial,packageName});
      await verifyBackend(app);
      report.environment='test';
      const auth=await ensureAuthenticatedViaApi(app,account);
      if(!['reused','signed-in-api'].includes(auth.status)) throw Error('env-block: shell-login-unverified');
      if((await readIdentity(app,account.openid)).status!=='verified') throw Error('env-block: shell-identity-unverified');
      step('shell-authentication','executed',{auth:auth.status,identity:'verified'});
      const profile=await readProfile(app);
      if(profile.realm||Number(profile.epoch)>0) throw Error('data-precondition: account-still-in-realm');
      step('profile-view-before','executed',{...profile});
    }
    const qa=await readQaSnapshot({adb,serial});
    step('qa-snapshot','executed',qa);
    finishInspection(qa,foreground==='unity',seatBefore.data.seated);
    await persist();
  }else if(phase==='enter'&&foreground==='unity'){
    const qa=await readQaSnapshot({adb,serial});
    step('qa-snapshot','executed',qa);
    finishInspection(qa,true,seatBefore.data.seated);
    await persist();
  }else{
    if(foreground!=='shell') throw Error('env-block: hybrid-shell-not-foreground');
    app=await connectShell({adb,serial,packageName});
    await verifyBackend(app);
    report.environment='test';
    const auth=await ensureAuthenticatedViaApi(app,account);
    if(!['reused','signed-in-api'].includes(auth.status)) throw Error('env-block: shell-login-unverified');
    if((await readIdentity(app,account.openid)).status!=='verified') throw Error('env-block: shell-identity-unverified');
    step('shell-authentication','executed',{auth:auth.status,identity:'verified'});
    let profile=await readProfile(app);
    if(profile.realm||Number(profile.epoch)>0) throw Error('data-precondition: account-still-in-realm');
    step('profile-view-before','executed',{...profile});

    if(phase==='reset'){
      if(process.env.RN_ANDROID_CONFIRM_PRISON_RESET!=='1') throw Error('env-block: explicit-prison-reset-opt-in-required');
      if(!profile.hasName) throw Error('data-precondition: nickname-empty-reset-already-applied');
      if(seatBefore.data.seated!==false) throw Error('data-precondition: release-intro-seat-before-reset');
      const reset=await adminGuideReset(account.openid,{mode:'ADMIN_GM_GUIDE_MODE_RESET_PRISON',clearResearchTree:false,realmId:'intro',cycleEpoch:1});
      report.resetRequests=1;
      if(!reset.ok||reset.data?.prison_reset!==true) throw Error('env-block: prison-reset-unacknowledged');
      profile=await readProfile(app);
      const afterSeat=await readSeat();
      step('gm-guide-reset-prison','executed',{prisonReset:true,evicted:reset.data.evicted_from_scene??null});
      step('profile-view-after-reset','executed',{...profile,introSeated:afterSeat.data.seated});
      if(profile.hasName||profile.aliasLocked===true||profile.realm||Number(profile.epoch)!==0||profile.prisonCleared!==false||afterSeat.data.seated!==false)
        throw Error('data-precondition: reset-postconditions-failed');
    }

    if(phase==='prepare'||phase==='launch'||phase==='enter'){
      const character=await ensureCharacterViaApi(app,account,{nickname:process.env.RN_ANDROID_NICKNAME||'AndroidQA021'});
      profile=character.profile;
      step('character-ready','executed',{status:character.status,...profile});
      const receipt=await prepareVerdictReceipt(app,account);
      step('verdict-receipt','executed',{status:receipt.status});
    }

    if(phase==='launch'||phase==='enter'){
      if(!profile.hasName) throw Error('data-precondition: character-name-required-run-prepare');
      if(profile.prisonCleared!==false||profile.realm) throw Error('data-precondition: intro-profile-state-unexpected');
      const network=[];
      /**
       * Page 'response' listener capturing only POST /api/realm/* calls and
       * their status/body code for the intro request trail. Async because it
       * reads response.json(); swallows parse/network errors so observation
       * never alters the test. Appends to `network` (kept last-20 in the step).
       */
      const onResponse=async response=>{
        try{
          const url=new URL(response.url());
          if(!url.pathname.startsWith('/api/realm/')) return;
          if(response.request().method()!=='POST') return;
          let code=null;
          try{const j=await response.json();code=j?.code??null;}catch{}
          network.push({method:'POST',path:url.pathname,status:response.status(),code});
        }catch{}
      };
      app.page.on('response',onResponse);
      const launch=await launchIntroFromShell({app,account});
      step('verdict-receipt','executed',{status:launch.receipt});
      step('product-intro-route','executed',{route:launch.route,documentLoaded:launch.documentLoaded,seat:launch.seat});
      const until=Date.now()+90000; let current='unknown';
      do{
        current=readForeground();
        if(current==='unity') break;
        await sleep(1500);
      }while(Date.now()<until);
      app.page.off('response',onResponse);
      const handoff=current==='unity';
      step('hybrid-unity-handoff',handoff?'executed':'blocked',{foreground:handoff?'HybridUnityActivity':current});
      step('intro-api-traffic','executed',{requests:network.slice(-20)});
      const afterSeat=await readSeat();
      step('intro-seat-after','executed',{seated:afterSeat.data.seated});
      const qaAfter=await readQaSnapshot({adb,serial});
      step('qa-snapshot-after',qaAfter.status?.ok?'executed':'blocked',qaAfter);
      const oracle=evaluateStartOracle({qa:qaAfter,openid:account.openid,handoffObserved:handoff,seated:afterSeat.data.seated});
      report.qaAccountMatches=oracle.facts.accountMatches;
      report.handoffObserved=handoff&&oracle.sceneReady;
      report.startVerified=oracle.verified;
      report.status=startStatus(oracle);
      report.oracle={sceneReady:oracle.sceneReady,storyExposed:oracle.storyExposed,storyStart:oracle.storyStart,missing:oracle.missing};
      report.limitations=[];
      if(!handoff) report.limitations.push('Unity Activity not observed.');
      if(!oracle.sceneReady) report.limitations.push('QA same-session scene not ready.');
      if(!oracle.storyExposed) report.limitations.push('QA status lacks same-session kol/prison_spit/prison_escaped/reach; loc=prison is insufficient.');
      if(oracle.sceneReady&&!oracle.storyExposed) report.status='oracle-invalid';
      report.limitations.push('Activity/journal/server seat/HTTP success alone do not prove ROW-012-014 start readiness.');
      await persist();
    }else{
      report.status='completed-phase';
    }
  }
}catch(error){
  const message=String(error?.message??'');
  const category=/^(env-block|data-precondition|oracle-invalid|input-invalid|needs-human|biz-fail):/.exec(message)?.[1];
  const safeCode=message.replace(/^[a-z-]+:\s*/,'').trim().replace(/\s+/g,'-');
  report.status=category??'failed';
  report.reason=category&&/^[a-z0-9-]{1,72}$/.test(safeCode)?`${category}: ${safeCode}`:'prelude-step-failed';
}finally{
  await persist();
  if(app) await app.close().catch(()=>{});
  const after=readForwards(process.env.RN_ANDROID_ADB??'');
  const added=after.filter(row=>!forwardsBefore.includes(row));
  report.forwardsBefore=forwardsBefore.length;
  report.forwardsAfter=after.length;
  report.ownForwardsRemaining=added.length;
  await persist();
  console.log(JSON.stringify({runId,status:report.status,reason:report.reason??null,reportPath:path.relative(root,path.join(outputDir,'result.json'))}));
}
