/**
 * Purpose: one-run Android setup TP to the prison intake spawn point (v2/v3 by
 * live tattooist-anchored version check). Uses the Android-only Admin client
 * (scene.sim.apply, no GM UI), compares seat/generation before and after the
 * write (explicitly NOT an atomic generation bind), and verifies landing from
 * same-session fresh trajectory + QA status. One TP only; ACK is not success.
 * No walk/camera/tap/reset/story GM. Reads only .secrets android config via the
 * android-exclusive scope and android-login.json; never PC .env.local / session.
 * Layer: standalone CLI script (RN_ANDROID_RUN_ID) with exclusive declarations
 * and a local lease. Writes sanitized evidence under .reports/runs/<runId>/ only.
 *
 * Landing height/collision/water: the deployed QA build has no /__qa/landing or
 * /__qa/spawn endpoint (unknown_qa_op). The chosen point is the product map's
 * exact spawn (y=8.4, exact=true) and this account's intro spawn was observed at
 * that point in an earlier run; this is recorded as a limitation, not a live
 * LocationSim precheck. version is confirmed live via tattooist target, never guessed.
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {appendFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {withQaDiag,projectQaStatus} from '../device/qa-diag.mjs';
import {resolveSpawnByTattooist} from '../flows/spawn-point-config.mjs';
import {androidAdminCredentialsFromSecrets,createAndroidAdminClient} from '../device/admin-api.mjs';

const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.dirname(android);
const runId=process.env.RN_ANDROID_RUN_ID;
const adb=process.env.RN_ANDROID_ADB,serial=process.env.RN_ANDROID_SERIAL;
const pkg=process.env.RN_ANDROID_PACKAGE||'com.lqoasispteltd.redname.hybrid.dev';
const reportsDir=path.join(android,'.reports','runs');
const leaseFile=path.join(root,'.secrets','android-exclusive.lease');
const REALM='intro',EPOCH=1;
if(!/^[a-z0-9-]{1,80}$/.test(runId??''))throw new Error('run-id-required');

/** Strip identity/secret keys at every level before any evidence write. */
const safe=value=>{
  if(Array.isArray(value))return value.map(safe);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([k])=>!['openid','token','account','accountTag','agentId','serial','sceneToken','password','cookie','bearer','raw'].includes(k))
    .map(([k,v])=>[k,safe(v)]));
};

const run=await createRun({reportsDir,runId,kind:'spawn-tp'});
let lease=null,status='env-block',reason='run-incomplete',cleanup='not-required';
let tpRequests=0,admin=null;
const evidence={};
const emit=async(stage,detail={})=>{
  await appendFile(path.join(run.dir,'probe.jsonl'),JSON.stringify({at:new Date().toISOString(),stage,...safe(detail)})+'\n');
  await run.event({stage,status:detail.status??'observed',...(detail.reason?{reason:String(detail.reason).slice(0,90)}:{})}).catch(()=>{});
};

/** projectQaStatus + agent id from /__qa/host, bound to one live session. */
async function readWindow(get){
  const hostRaw=await get('/__qa/host');
  const agents=Array.isArray(hostRaw?.agents)?hostRaw.agents:[];
  const active=agents.filter(a=>a?.hostKind==='hybrid-scene'&&typeof a?.agentId==='string'&&a.agentId&&
    Number.isFinite(a.ageMs)&&a.ageMs>=0&&a.ageMs<25000);
  const agent=active.length===1?active[0]:null;
  const st=projectQaStatus(await get('/__qa/status'));
  const c=st?.connection??{},p=st?.player??{};
  return {ok:st?.ok===true&&Boolean(agent),st,agentId:agent?.agentId??null,
    actor:p.id??null,scene:st?.scene?.locId??null,
    wireEpoch:c.wireEpoch??null,initLoadGen:c.initLoadGen??null,locSeq:c.locSeq??null,
    serverGeneration:c.serverGeneration??null,
    accountTag:c.accountTag??null,
    player:{x:p.x,y:p.y,z:p.z,grounded:p.grounded,swimming:p.swimming,inVehicle:p.inVehicle,speed:p.speed}};
}

/** Two fresh contiguous trajectory samples after TP, bound to the same session. */
async function readSettled(get,expected,baselineSeq){
  const ping=await get('/__qa/ping');
  if(ping?.ok!==true||!Number.isSafeInteger(ping.latestSeq))throw new Error('post-ping-unavailable');
  let cursor=Math.max(ping.latestSeq,baselineSeq??0),samples=[];
  const deadline=Date.now()+6000;
  while(Date.now()<deadline&&samples.length<2){
    const t=await get('/__qa/trajectory?since='+cursor+'&limit=32');
    if(t?.ok!==true||!Array.isArray(t.samples))throw new Error('post-trajectory-unavailable');
    if(t.droppedBeforeSeq&&t.droppedBeforeSeq!==0)throw new Error('post-trajectory-gap');
    for(const s of t.samples){
      if(Number.isSafeInteger(s.seq)&&s.seq>cursor){
        if(s.seq!==cursor+1)throw new Error('post-trajectory-gap');
        samples.push(s);cursor=s.seq;
        if(samples.length>=2)break;
      }
    }
    if(samples.length<2)await new Promise(r=>setTimeout(r,80));
  }
  if(samples.length<2)throw new Error('post-samples-insufficient');
  const w=await readWindow(get);
  for(const s of samples){
    if(s.locId!==expected.scene||s.locSeq!==expected.locSeq)throw new Error('post-sample-binding-changed');
  }
  if(!w.ok||w.actor!==expected.actor||w.scene!==expected.scene||w.wireEpoch!==expected.wireEpoch||
     w.initLoadGen!==expected.initLoadGen||w.locSeq!==expected.locSeq||w.agentId!==expected.agentId||
     w.accountTag!==expected.accountTag)throw new Error('post-window-binding-changed');
  return {samples:samples.map(s=>({seq:s.seq,monoMs:s.monoMs,x:s.x,y:s.y,z:s.z,speed2d:s.speed2d})),status:w.st,window:w};
}

try{
  // Exclusive declarations + android-exclusive account scope (no PC config).
  if(process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1'||process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT!=='1'||
     process.env.RN_ANDROID_ENVIRONMENT_VERIFIED!=='1')throw new Error('exclusive-test-environment-not-declared');
  if(!adb||!serial)throw new Error('adb-serial-required');

  const rows=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/\s(device|unauthorized|offline)$/.test(x));
  if(rows.length!==1||!rows[0].startsWith(serial+'\t')||!/\sdevice$/.test(rows[0]))throw new Error('device-ownership');
  await emit('device',{status:'verified',deviceCount:1});

  const dump=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000,stdio:['ignore','pipe','ignore']});
  const topLine=(dump.split(/\r?\n/).find(l=>l.includes('topResumedActivity='))??'');
  const m=/([a-zA-Z0-9_.]+)\/([a-zA-Z0-9_.]*HybridUnityActivity|MainActivity)\b/.exec(topLine);
  if(!m||`${m[1]}/${m[2]}`!==`${pkg}/com.forgeax.packager.chromium.HybridUnityActivity`)throw new Error('unity-not-foreground');
  const pids=execFileSync(adb,['-s',serial,'shell','pidof',pkg],{encoding:'utf8',timeout:8000}).trim().split(/\s+/).filter(Boolean);
  if(pids.length!==1)throw new Error('unity-pid-ambiguous');
  await emit('foreground',{status:'verified',unityPidCount:1});

  const pkgDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
  if(!pkgDump.includes('QaDiagMainProvider')||!pkgDump.includes('QaDiagUnityProvider'))throw new Error('qa-provider-missing');
  await emit('qa-providers',{status:'verified'});

  const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
  const creds=await androidAdminCredentialsFromSecrets(root);
  if(!creds)throw new Error('android-admin-credentials-unavailable');
  admin=createAndroidAdminClient({base:creds.base,username:creds.username,password:creds.password});
  const lg=await admin.login();
  if(!lg.ok)throw new Error('admin-login-failed');
  const me=await admin.me();
  if(!me.ok||!me.permissions.includes('scene.sim.apply'))throw new Error('admin-permission-unverified');
  await emit('admin',{status:'verified',hasSceneSimApply:true});
  lease=await acquireLease(leaseFile,{runId});
  await emit('lease',{status:'acquired'});

  // Pre-write seat (read-only).
  const seatBefore=await admin.locatePlayer(account.openid,{realmId:REALM,cycleEpoch:EPOCH});
  if(!seatBefore.ok||seatBefore.data?.seated!==true||seatBefore.data?.scene!=='prison')throw new Error('pre-seat-unverified');
  evidence.seatBefore=seatBefore.data;
  await emit('seat-before',{status:'verified',scene:seatBefore.data.scene,seated:true,genPresent:Boolean(seatBefore.data.podGeneration)});

  const probe=await withQaDiag({adb,serial,timeoutMs:8000},async({get})=>{
    // Version check from live tattooist target; never guess.
    const stand=await get('/__qa/stand?id=tattooist');
    const cfg=resolveSpawnByTattooist(stand?.target);
    if(!cfg)throw new Error('map-version-unverified');
    evidence.version={variant:cfg.variant,source:cfg.source,tattooist:stand.target,spawn:cfg.spawn};
    await emit('version',{status:'verified',variant:cfg.variant,spawnSource:cfg.source});

    const before=await readWindow(get);
    if(!before.ok||before.scene!=='prison'||before.accountTag!==('sha256:'+createHash('sha256').update(account.openid).digest('hex').slice(0,12)))
      throw new Error('pre-binding-unverified');
    const p=before.player;
    if(!Number.isFinite(p.x)||!Number.isFinite(p.y)||!Number.isFinite(p.z))throw new Error('pre-position-unavailable');
    if(p.grounded!==true||p.swimming!==false||p.inVehicle!==false||!Number.isFinite(p.speed)||p.speed>=0.22)
      throw new Error('pre-not-neutral');
    evidence.before={variant:cfg.variant,actor:before.actor,scene:before.scene,
      wireEpoch:before.wireEpoch,initLoadGen:before.initLoadGen,locSeq:before.locSeq,
      serverGeneration:before.serverGeneration,player:p};
    await emit('pre-binding',{status:'verified',neutral:true,grounded:true,swimming:false,inVehicle:false,speed:p.speed,
      generationPresent:Boolean(before.serverGeneration),variant:cfg.variant});

    // Deployed build has no landing/spawn precheck endpoint; record the limitation.
    let landing='unknown_qa_op';
    try{const l=await get('/__qa/landing?x='+cfg.spawn.x+'&z='+cfg.spawn.z+'&y='+cfg.spawn.y);landing=l?.ok===true?'available':'unavailable';}catch{}
    evidence.landingPrecheck=landing;
    await emit('landing-precheck',{status:landing==='available'?'verified':'limitation',endpoint:landing});

    // Single setup TP via Android-only Admin (non-atomic generation binding).
    const point=cfg.spawn;
    tpRequests=1;
    const ack=await admin.sceneSimApplyPlain({openid:account.openid,realmId:REALM,command:'SIM_COMMAND_KIND_TELEPORT',
      params:{x:point.x,y:point.y,z:point.z},cycleEpoch:EPOCH});
    evidence.ack={ok:ack.ok,status:ack.status,reason:ack.reason};
    await emit('tp-ack',{status:ack.ok?'accepted':'rejected',ackOk:ack.ok,http:ack.status});
    if(!ack.ok)throw new Error('tp-ack-rejected');

    // Post-write seat (read-only) and compare with pre-write: explicitly non-atomic.
    const seatAfter=await admin.locatePlayer(account.openid,{realmId:REALM,cycleEpoch:EPOCH});
    evidence.seatAfter=seatAfter.ok?seatAfter.data:null;
    const seatStable=seatAfter.ok&&seatAfter.data?.seated===true&&
      seatAfter.data.podId===seatBefore.data.podId&&seatAfter.data.podGeneration===seatBefore.data.podGeneration&&
      seatAfter.data.scene===seatBefore.data.scene;
    evidence.seatBinding={nonAtomic:true,stable:seatStable,
      podSame:seatAfter.data?.podId===seatBefore.data.podId,
      generationSame:seatAfter.data?.podGeneration===seatBefore.data.podGeneration};
    await emit('seat-after',{status:seatStable?'stable':'changed',nonAtomic:true,seatStable});
    if(!seatStable)throw new Error('post-seat-changed');

    // Post-landing: two fresh contiguous samples + QA status, same session.
    const settled=await readSettled(get,{actor:before.actor,scene:before.scene,wireEpoch:before.wireEpoch,
      initLoadGen:before.initLoadGen,locSeq:before.locSeq,agentId:before.agentId,accountTag:before.accountTag},0);
    const s0=settled.samples[0],s1=settled.samples[1];
    const near=Math.hypot(s1.x-point.x,s1.z-point.z)<=0.5&&Math.abs(s1.y-point.y)<=0.35;
    const p2=settled.window.player;
    const settledOk=near&&p2.grounded===true&&p2.swimming===false&&p2.inVehicle===false&&
      Number.isFinite(p2.speed)&&p2.speed<0.22&&
      settled.samples.every(s=>Number.isFinite(s.speed2d)&&s.speed2d<0.22);
    evidence.landing={point,samples:settled.samples,statusPlayer:p2,near,settledOk};
    await emit('landing',{status:settledOk?'verified':'failed',near,grounded:p2.grounded,swimming:p2.swimming,
      inVehicle:p2.inVehicle,speed:p2.speed,seqAdvance:s1.seq-s0.seq});
    if(!settledOk)throw new Error('landing-not-verified');

    return {variant:cfg.variant,point,near,samples:settled.samples.length};
  });

  evidence.result=probe;
  status='passed';reason='spawn-tp-verified';
}catch(error){
  const message=String(error?.message??'');
  reason=message.replace(/\s+/g,'-').slice(0,100);
  status='failed';
  await emit('error',{status:'failed',reason});
}finally{
  if(admin){try{admin.close();}catch{}}
  if(lease){try{await lease.release();cleanup='passed';}catch{cleanup='failed';}}
  await writeFile(path.join(run.dir,'probe-result.json'),JSON.stringify({
    status,reason,tpRequests,cleanup,
    ...safe(evidence),
  },null,2)+'\n');
  const forwards=execFileSync(adb??'', ['forward','--list'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>x.includes('tcp:')).length;
  await emit('cleanup',{status:cleanup,forwardsRemaining:forwards});
  await run.finish({status:status==='passed'?'passed':'env-block',reason,cleanup});
  console.log(JSON.stringify({runId,status,reason,tpRequests,cleanup,reportPath:path.relative(root,run.dir)}));
}
