/**
 * Purpose: one-run Android read-only probe of live NPC (tattooist) and visible
 * container coordinates via the QA entities/stand endpoints. Records target
 * XYZ, stand candidate, interaction state and container list; binds every read
 * to one Unity session (account/agent/connection generation/actor/scene) and
 * stops if any binding changes. No TP, touch, movement, camera, login, reset or
 * GM UI. QA endpoints are GET-only; the temporary forward is owned by withQaDiag.
 * Layer: standalone CLI script (RN_ANDROID_RUN_ID) with explicit exclusive
 * declarations and a local lease. Reads only .secrets android config via the
 * android-exclusive scope (never PC .env.local / session). Writes sanitized
 * result.json / probe.jsonl under .reports/runs/<runId>/ only.
 */
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {withQaDiag,projectQaStatus,projectQaHost} from '../device/qa-diag.mjs';
import {createQaSceneToken} from '../device/qa-motion.mjs';

const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.dirname(android);
const runId=process.env.RN_ANDROID_RUN_ID;
const adb=process.env.RN_ANDROID_ADB,serial=process.env.RN_ANDROID_SERIAL;
const pkg=process.env.RN_ANDROID_PACKAGE||'com.lqoasispteltd.redname.hybrid.dev';
const reportsDir=path.join(android,'.reports','runs');
const leaseFile=path.join(root,'.secrets','android-exclusive.lease');
const TARGET='tattooist';
if(!/^[a-z0-9-]{1,80}$/.test(runId??''))throw new Error('run-id-required');
if(!/^[a-z][a-z0-9_]{1,31}$/.test(TARGET))throw new Error('target-invalid');

/** Strip identity/secret keys at every level so no openid/token/serial is logged. */
const safe=value=>{
  if(Array.isArray(value))return value.map(safe);
  if(!value||typeof value!=='object')return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([k])=>!['openid','token','account','accountTag','serial','sceneToken','agentId','password','cookie','bearer'].includes(k))
    .map(([k,v])=>[k,safe(v)]));
};

const run=await createRun({reportsDir,runId,kind:'npc-container-readonly-inspection'});
let lease=null,status='env-block',reason='run-incomplete',cleanup='not-required';
const events=[];
const emit=async(stage,detail={})=>{
  const row={at:new Date().toISOString(),stage,...safe(detail)};
  events.push(row);
  await run.event({stage,status:detail.status??'observed'}).catch(()=>{});
  const {appendFile}=await import('node:fs/promises');
  await appendFile(path.join(run.dir,'probe.jsonl'),JSON.stringify(row)+'\n');
};

/** Bind a QA status projection to one live session; returns a scene token or null. */
const bind=status=>{
  const c=status?.connection??{},p=status?.player??{};
  if(status?.ok!==true||status?.host?.kind!=='hybrid-scene')return null;
  if(c.realmScene!=='prison'||status?.scene?.locId!=='prison')return null;
  if(!Number.isSafeInteger(p.id))return null;
  return createQaSceneToken({
    agentId:status?._agentId,
    connection:c,
    actor:p.id,
    map:status.scene.locId,
  });
};

try{
  // Explicit exclusive declarations; android-exclusive scope never reads PC config.
  if(process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1'||process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT!=='1'||
     process.env.RN_ANDROID_ENVIRONMENT_VERIFIED!=='1')throw new Error('exclusive-test-environment-not-declared');
  if(!adb||!serial)throw new Error('adb-serial-required');

  // Exactly one authorized device (no serial printed).
  const rows=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/)
    .filter(x=>/\s(device|unauthorized|offline)$/.test(x));
  if(rows.length!==1||!rows[0].startsWith(serial+'\t')||!/\sdevice$/.test(rows[0]))throw new Error('device-ownership');
  await emit('device',{status:'verified',deviceCount:rows.length});

  // Foreground must be the target QA package HybridUnityActivity; bind unique PID.
  const dump=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000,stdio:['ignore','pipe','ignore']});
  const topLine=(dump.split(/\r?\n/).find(l=>l.includes('topResumedActivity='))??'');
  const m=/([a-zA-Z0-9_.]+)\/([a-zA-Z0-9_.]*HybridUnityActivity|MainActivity)\b/.exec(topLine);
  const component=m?`${m[1]}/${m[2]}`:null;
  if(component!==`${pkg}/com.forgeax.packager.chromium.HybridUnityActivity`)throw new Error('unity-not-foreground');
  const pids=execFileSync(adb,['-s',serial,'shell','pidof',pkg],{encoding:'utf8',timeout:8000}).trim().split(/\s+/).filter(Boolean);
  if(pids.length!==1)throw new Error('unity-pid-ambiguous');
  await emit('foreground',{status:'verified',activity:'HybridUnityActivity',unityPidCount:pids.length});

  // QA Providers present.
  const pkgDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
  if(!pkgDump.includes('QaDiagMainProvider')||!pkgDump.includes('QaDiagUnityProvider'))throw new Error('qa-provider-missing');
  await emit('qa-providers',{status:'verified',main:true,unity:true});

  // Account config (android-exclusive scope; no PC read). openid kept in memory only.
  const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
  const expectedTag='sha256:'+(await import('node:crypto')).createHash('sha256').update(account.openid).digest('hex').slice(0,12);

  lease=await acquireLease(leaseFile,{runId});
  await emit('lease',{status:'acquired'});

  // All QA reads share one withQaDiag forward (created and removed by this run only).
  const probe=await withQaDiag({adb,serial,timeoutMs:8000},async({get})=>{
    const sceneAgent=host=>{
      const agents=Array.isArray(host?.agents)?host.agents:[];
      const active=agents.filter(a=>a?.hostKind==='hybrid-scene'&&typeof a?.agentId==='string'&&a.agentId&&
        Number.isFinite(a.ageMs)&&a.ageMs>=0&&a.ageMs<25000);
      return active.length===1?active[0]:null;
    };
    const readWindow=async()=>{
      const hostRaw=await get('/__qa/host');
      const agent=sceneAgent(hostRaw);
      const status=projectQaStatus(await get('/__qa/status'));
      const bound=bind({...status,_agentId:agent?.agentId??null});
      const ok=Boolean(bound&&status.connection?.accountTag===expectedTag);
      return {ok,status,agentId:agent?.agentId??null,bound,
        actor:status?.player?.id??null,
        scene:status?.scene?.locId??null,
        wireEpoch:status?.connection?.wireEpoch??null,
        initLoadGen:status?.connection?.initLoadGen??null,
        locSeq:status?.connection?.locSeq??null,
        serverGeneration:status?.connection?.serverGeneration??null};
    };

    const before=await readWindow();
    if(!before.ok)throw new Error('qa-binding-before-failed');
    await emit('binding-before',{status:'verified',actorCount:1,scene:before.scene,
      wireEpoch:before.wireEpoch,initLoadGen:before.initLoadGen,locSeq:before.locSeq,generationPresent:Boolean(before.serverGeneration)});

    // tattooist stand + interaction state.
    const stand=await get('/__qa/stand?id='+encodeURIComponent(TARGET));
    await emit('stand-tattooist',{status:stand?.ok===true?'readable':'unavailable',
      found:stand?.found===true,hasStand:Boolean(stand?.stand),hasTarget:Boolean(stand?.target)});

    // entities: npcs + containers (read-only GET).
    const entities=await get('/__qa/entities?npcs=1&containers=1&interactables=1');
    await emit('entities',{status:entities?.ok===true?'readable':'unavailable',
      npcCount:Array.isArray(entities?.npcs)?entities.npcs.length:null,
      containerCount:Array.isArray(entities?.containers)?entities.containers.length:null,
      interactableCount:Array.isArray(entities?.interactables)?entities.interactables.length:null});

    // tattooist live NPC card from entities (by id); XYZ + interaction state.
    const npcs=Array.isArray(entities?.npcs)?entities.npcs:[];
    const tattooist=npcs.find(n=>n?.id===TARGET||n?.botId===TARGET)||null;
    await emit('npc-tattooist',{status:tattooist?'readable':'not-in-entities',
      xyz:tattooist?[tattooist.x,tattooist.y,tattooist.z]:null,
      kind:tattooist?.kind??null,alive:tattooist?.alive??null,
      dist2d:tattooist?.dist2d??null});

    // containers: sanitized id/xyz/kind/state; try stand by id for each.
    const containers=Array.isArray(entities?.containers)?entities.containers:[];
    const containerRows=[];
    for(const c of containers){
      const row={id:c?.id??null,xyz:[c?.x,c?.y,c?.z].every(Number.isFinite)?[c.x,c.y,c.z]:null,
        kind:c?.kind??null,enabled:c?.enabled??null,hidden:c?.hidden??null,
        isContainer:c?.isContainer??null,emptyOrSearched:c?.emptyOrSearched??null,
        locked:c?.locked??null,canInteractNow:c?.canInteractNow??null,blockReason:c?.blockReason??null};
      if(typeof c?.id==='string'&&c.id){
        const idStand=await get('/__qa/stand?id='+encodeURIComponent(c.id));
        row.stand={status:idStand?.ok===true?'readable':'unavailable',found:idStand?.found===true,hasStand:Boolean(idStand?.stand)};
      }else{
        row.stand={status:'no-id'};
      }
      containerRows.push(row);
    }
    await emit('containers',{status:containers.length?'observed':'none-in-scene',count:containers.length,rows:containerRows});

    // Re-bind after all reads; any change stops the probe (evidence still kept).
    const after=await readWindow();
    const stable=after.ok&&after.bound===before.bound&&after.actor===before.actor&&after.scene===before.scene&&
      after.wireEpoch===before.wireEpoch&&after.initLoadGen===before.initLoadGen&&after.locSeq===before.locSeq&&
      after.serverGeneration===before.serverGeneration&&after.agentId===before.agentId;
    await emit('binding-after',{status:stable?'stable':'changed',stable});
    return {stable,stand,tattooist,containerCount:containers.length,
      entityCounts:{npcs:npcs.length,containers:containers.length,interactables:Array.isArray(entities?.interactables)?entities.interactables.length:null}};
  });

  if(!probe.stable)throw new Error('qa-binding-changed-during-probe');
  status='passed';
  reason='readonly-inspection-complete';
  await import('node:fs/promises').then(({writeFile})=>writeFile(path.join(run.dir,'probe-result.json'),JSON.stringify({
    tattooistStand:{found:probe.stand?.found===true,stand:probe.stand?.stand??null,target:probe.stand?.target??null},
    tattooistEntity:probe.tattooist,
    containerCount:probe.containerCount,
    entityCounts:probe.entityCounts,
  },null,2)+'\n'));
}catch(error){
  const message=String(error?.message??'');
  const category=/^(env-block|qa-binding|unity|device|lease|run)/.exec(message)?.[0]??'failed';
  status=category.replace(/-.*$/,'');
  reason=message.replace(/\s+/g,'-').slice(0,100);
  await emit('error',{status:'failed',reason});
}finally{
  if(lease){try{await lease.release();cleanup='passed';}catch{cleanup='failed';}}
  const finalStatus=status==='passed'?'passed':'env-block';
  await run.finish({status:finalStatus,reason,cleanup});
  console.log(JSON.stringify({runId,status,reason,reportPath:path.relative(root,run.dir)}));
}
