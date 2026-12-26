/**
 * Purpose: one-run Android intro leave/seat-release verification.
 *
 * 门禁（只读前先做）：唯一授权 device、Unity 前台/唯一 PID、QA Provider、
 * forward=0、lease absent、QA 同账号/连接绑定、Android Admin 权限
 * player.account.write；随后用 gm.locate_player 记录 intro/1 离场前席位。
 * 门禁不满足时不发送离场写请求，只记录阻断原因。
 *
 * 通过后调用 flows/scene-leave.mjs 执行一次 Admin player.scene.evict，
 * 轮询 gm.locate_player 同账号 seated=false，等待 Hybrid 壳恢复前台；
 * 资源归属仅限本 run 获取的本地 lease、admin 内存会话与临时 QA forward；
 * 不删除未知 forward。证据写入 .reports/runs/<runId>/，不含凭据/openid/串号。
 */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFile} from 'node:fs/promises';
import {createRun} from '../framework/run.mjs';
import {acquireLease} from '../framework/lease.mjs';
import {readAccountConfig} from '../flows/account.mjs';
import {readQaSnapshot} from '../device/qa-diag.mjs';
import {androidAdminCredentialsFromSecrets, createAndroidAdminClient} from '../device/admin-api.mjs';
import {leaveIntroScene} from '../flows/scene-leave.mjs';

const android=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const root=path.dirname(android);
const runId=process.env.RN_ANDROID_RUN_ID;
const adb=process.env.RN_ANDROID_ADB, serial=process.env.RN_ANDROID_SERIAL;
const pkg=process.env.RN_ANDROID_PACKAGE||'com.lqoasispteltd.redname.hybrid.dev';
const leaseFile=path.join(root,'.secrets','android-exclusive.lease');
const REALM='intro', EPOCH=1;
if(!/^[a-z0-9-]{1,80}$/.test(runId??'')) throw new Error('run-id-required');

const run=await createRun({reportsDir:path.join(android,'.reports','runs'),runId,kind:'scene-leave'});
let admin=null, lease=null, cleanup='not-required', leaseReleased=false, forwardsBefore=[];
const summary={runId,realmId:REALM,cycleEpoch:EPOCH,status:'env-block',reason:'leave-incomplete',
  timezone:'UTC',environmentEvidence:'unverified',accountMatch:false,qaBinding:null,
  adminPermissions:null,evictRequests:0,seatBefore:null,seatAfter:null,seatReleased:false,
  shellRestored:null,cleanup,blockers:[],leave:null};

/** 只读读取当前 forward 行（仅用于数量/前后对比，不删除未知 forward）。 */
function readForwards(){
  try{return execFileSync(adb,['forward','--list'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);}
  catch{return [];}
}
/** 只读判断当前前台是否为 Hybrid 壳或 Unity Activity。 */
function readForeground(){
  try{
    const dump=execFileSync(adb,['-s',serial,'shell','dumpsys','activity','activities'],{encoding:'utf8',timeout:8000,stdio:['ignore','pipe','ignore']});
    const top=dump.split(/\r?\n/).find(l=>l.includes('topResumedActivity='))??'';
    if(top.includes(pkg+'/com.forgeax.packager.chromium.MainActivity'))return 'shell';
    if(top.includes(pkg+'/com.forgeax.packager.chromium.HybridUnityActivity'))return 'unity';
    return 'unknown';
  }catch{return 'unknown';}
}
/** 记录一次 run.jsonl 阶段事件（参数已脱敏，不含 openid/串号/凭据）。 */
const event=(stage,status,extra={})=>run.event({stage,status,...(extra.reason?{reason:String(extra.reason).slice(0,90)}:{})}).catch(()=>{});

try{
  if(process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE!=='1'||process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT!=='1')
    throw new Error('exclusive-test-environment-not-declared');
  if(!adb||!serial) throw new Error('adb-serial-required');
  const rows=execFileSync(adb,['devices'],{encoding:'utf8',timeout:8000}).split(/\r?\n/).filter(x=>/\s(device|unauthorized|offline)$/.test(x));
  if(rows.length!==1||!rows[0].startsWith(serial+'\t')||!/\sdevice$/.test(rows[0])) throw new Error('device-ownership');
  await event('device','verified');
  const foreground=readForeground();
  summary.foreground=foreground;
  if(foreground!=='unity') throw new Error('unity-not-foreground');
  const pids=execFileSync(adb,['-s',serial,'shell','pidof',pkg],{encoding:'utf8',timeout:8000}).trim().split(/\s+/).filter(Boolean);
  if(pids.length!==1) throw new Error('unity-pid-ambiguous');
  const pkgDump=execFileSync(adb,['-s',serial,'shell','dumpsys','package',pkg],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','ignore']});
  if(!pkgDump.includes('QaDiagMainProvider')||!pkgDump.includes('QaDiagUnityProvider')) throw new Error('qa-provider-missing');
  await event('foreground','verified');
  forwardsBefore=readForwards();
  summary.forwardsBefore=forwardsBefore.length;
  if(forwardsBefore.length!==0) throw new Error('forward-present');
  lease=await acquireLease(leaseFile,{runId});
  cleanup='pending';
  await event('lease','acquired');

  const account=await readAccountConfig({scope:'android-exclusive',exclusiveAccount:true});
  const expectedTag='sha256:'+createHash('sha256').update(account.openid).digest('hex').slice(0,12);
  const qa=await readQaSnapshot({adb,serial,timeoutMs:5000});
  const q=qa.status;
  summary.qaBinding={hostOk:qa.host?.ok===true,statusOk:q?.ok===true,
    accountMatch:q?.connection?.accountTag===expectedTag,
    version:q?.connection?.realmId??null,hasServer:q?.connection?.hasServer===true};
  summary.accountMatch=q?.connection?.accountTag===expectedTag;
  if(!qa.host?.ok||!q?.ok||!summary.accountMatch) throw new Error('qa-account-binding-unverified');

  const creds=await androidAdminCredentialsFromSecrets(root);
  if(!creds) throw new Error('android-admin-credentials-unavailable');
  admin=createAndroidAdminClient({base:creds.base,username:creds.username,password:creds.password});
  const login=await admin.login();
  if(!login.ok) throw new Error('admin-login-failed');
  const me=await admin.me();
  const permissions=me.permissions??[];
  summary.adminPermissions=permissions;
  await event('admin','verified');
  const seatBefore=await admin.locatePlayer(account.openid,{realmId:REALM,cycleEpoch:EPOCH});
  if(!seatBefore.ok||typeof seatBefore.data?.seated!=='boolean') throw new Error('seat-before-unavailable');
  summary.seatBefore={seated:seatBefore.data.seated,accountMatches:seatBefore.data.accountMatches,
    podId:seatBefore.data.podId,scene:seatBefore.data.scene};
  await event('seat-before','observed');

  // Read-only evidence gates recorded before any write.
  summary.environmentEvidence=foreground==='shell'?'live-shell-test':(process.env.RN_ANDROID_ENVIRONMENT_VERIFIED==='1'?'manual-confirmation-only':'unverified-unity-foreground');
  if(foreground!=='shell') summary.blockers.push('test-environment-unverified-unity-foreground');
  if(!permissions.includes('player.account.write')) summary.blockers.push('admin-permission-player-account-write-missing');
  if(summary.blockers.length){
    throw new Error('leave-preconditions-blocked');
  }

  const leave=await leaveIntroScene({
    admin,openid:account.openid,realmId:REALM,cycleEpoch:EPOCH,
    readForeground:async()=>readForeground(),
    cleanup:async()=>{
      let failed=false;
      try{admin.close();}catch{}
      try{await lease.release();leaseReleased=true;}catch{failed=true;}
      if(readForwards().length!==0)failed=true;
      if(failed) throw new Error('leave-cleanup-failed');
    },
  });
  summary.leave=leave;
  summary.leaveCleanup=leave.cleanup;
  if(leave.cleanup?.status==='failed')cleanup='failed';
  summary.evictRequests=leave.evictRequests;
  summary.seatAfter=leave.seatAfter;
  summary.seatReleased=leave.seatReleased;
  summary.shellRestored=leave.shellRestored;
  summary.status=leave.status;
  summary.reason=leave.reason;
  summary.ok=leave.ok;
}catch(error){
  summary.reason=/^[a-z0-9-]{1,100}$/.test(error?.message??'')?error.message:'leave-preconditions-blocked';
  summary.error={name:typeof error?.name==='string'?error.name:'Error',message:String(error?.message??'leave-failed').slice(0,160)};
  await event('leave-intro',summary.status==='env-block'?'blocked':'failed',{reason:summary.reason});
}finally{
  if(!leaseReleased&&lease){try{await lease.release();leaseReleased=true;}catch{cleanup='failed';}}
  if(admin){try{admin.close();}catch{}}
  const after=readForwards();
  summary.forwardsAfter=after.length;
  if(after.length!==0)cleanup='failed';
  if(cleanup==='pending')cleanup=(leaseReleased&&summary.forwardsAfter===0)?'passed':'failed';
  summary.cleanup=cleanup;
  summary.leaseReleased=leaseReleased;
  await writeFile(path.join(run.dir,'leave-result.json'),JSON.stringify(summary,null,2)+'\n');
  const finalStatus=summary.status==='left'||summary.status==='not-seated'?'observed':(summary.status==='failed'?'failed':'env-block');
  const safeReason=(/^[a-z0-9-]{1,100}$/.test(summary.reason??'')?summary.reason:
    String(summary.reason??'').replace(/^[a-z-]+:\s*/,'').replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,100))||'leave-failed';
  const result=await run.finish({status:finalStatus,reason:safeReason,cleanup});
  console.log(JSON.stringify({runId,status:result.status,reason:result.reason,cleanup:result.cleanup,
    evictRequests:summary.evictRequests,seatBefore:summary.seatBefore,seatAfter:summary.seatAfter,
    shellRestored:summary.shellRestored,blockers:summary.blockers,reportPath:path.relative(root,run.dir)}));
  if(finalStatus!=='observed')process.exitCode=2;
}
