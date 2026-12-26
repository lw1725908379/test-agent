/**
 * Unity QA motion reader and walk-sample adapter (read-only).
 *
 * Turns the QA host/status/ping/trajectory endpoints into validated motion
 * samples for the walk-coach loop. It enforces one live document generation,
 * account and connection across a before/after status window, and requires
 * fresh, contiguous, clock-consistent samples. No touch input is sent here
 * (`touchRequests` stays 0); each read owns a short-lived QA forward through
 * withQaDiag. Consumed by flows/qa-walk-run.mjs.
 */
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {withQaDiag,projectQaStatus,QA_FORWARD_TIMEOUT_MS} from './qa-diag.mjs';
import {validateWalkWindow} from './qa-walk-contract.mjs';
import {resolveAndroidRunPolicy,createTimingRecorder,createTaskTracker} from '../framework/runtime-policy.mjs';

const DEFAULT_POLICY=resolveAndroidRunPolicy();
/** Accept only non-negative safe integers; used for seq/ms/id fields. */
const int = n => Number.isSafeInteger(n)&&n>=0;
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
// Compatibility alias from the framework policy. It is a configured upper
// bound for the abortable async runner, not a universal real-world duration.
export const QA_HELD_FORWARD_TIMEOUT_MS = DEFAULT_POLICY.qa.forward.heldMs;

/**
 * Reader-declared held-read budget. The walk controller derives its hold budget
 * from this declaration and the framework policy; no adapter-specific constant
 * is duplicated in the flow layer.
 */
export function heldReadBudget(policy=DEFAULT_POLICY) {
  return Object.freeze({
    source:'android.framework.runtime-policy',
    mode:policy.qa.forward.mode,
    forwardCreateMs:policy.qa.forward.createMs,
    forwardRemoveMs:policy.qa.forward.removeMs,
    forwardListMs:policy.qa.forward.listMs,
    forwardHeldMs:policy.qa.forward.heldMs,
    abortGraceMs:policy.qa.forward.abortGraceMs,
    preCalls:1,
    cleanupCalls:1,
    sampleMs:policy.qa.sample.heldMs,
  });
}

/**
 * Build a 32-hex token that binds a sample to one live Unity scene generation.
 * The hash covers the QA document agent id, connection identity/epoch/sequence,
 * actor id and map; any of these changing invalidates the token. Returns null
 * when any required part is missing, so callers cannot pin to a partial scene.
 * @returns {string|null}
 */
export function createQaSceneToken({agentId,connection,actor,map}={}) {
  if(typeof agentId!=='string'||!agentId||!connection||!int(actor)||typeof map!=='string'||!map)return null;
  const key=[agentId,connection.accountTag,connection.wireEpoch,connection.initLoadGen,connection.locSeq,
    connection.realmId,connection.realmEpoch,connection.realmScene,actor,map];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0,32);
}

/**
 * Select the single fresh active hybrid-scene QA agent from a host payload.
 * An agent must be a hybrid-scene with an id and ageMs in [0,25000). Returns
 * null when zero or several qualify, so a stale/ambiguous document never
 * silently becomes the generation identity.
 */
function sceneAgent(host) {
  const agents=Array.isArray(host?.agents)?host.agents:[];
  const active=agents.filter(a=>a?.hostKind==='hybrid-scene'&&typeof a.agentId==='string'&&
    a.agentId.length>0&&Number.isFinite(a.ageMs)&&a.ageMs>=0&&a.ageMs<25_000);
  return active.length===1?active[0]:null;
}

/**
 * Evaluate a before/after QA status window plus trajectory as a usable motion
 * sample. All times are device elapsedRealtime ms (`monoMs`); `afterStatusRttMs`
 * bounds the post-capture transit used for the age estimate. Checks account,
 * agent generation, connection/scene stability, Unity readiness, ping baseline,
 * sample count/binding/sequence/clock, then delegates geometry to validateWalkWindow.
 * @param {Object} args
 * @param {number} [args.sampleCount=6] 2..32 fresh contiguous samples required
 * @param {number} [args.maxAgeMs=240] upper bound on sample age in ms
 * @returns {Object} `{ready:true, ...}` with derived speed, camera yaw (degrees),
 *   stick axes, scene token and binding; or `{ready:false, reason, ...}` with
 *   the failing stage flags. Fail-closed: no partial sample is ever returned.
 */
export function evaluateQaMotionWindow({before,after,beforeAgentId,afterAgentId,ping,trajectory,
  expectedTag,afterStatusRttMs,sampleCount=6,maxAgeMs=240,expectedScene='prison',expectedRealmScene='prison'}={}) {
  const fail=reason=>({ready:false,reason,accountMatch:false,agentGenerationStable:false,connectionStable:false,
    sampleCount:0,ageUpperMs:null,latestSample:null});
  if(!before||!after||!trajectory||typeof expectedTag!=='string'||!expectedTag||
      !Number.isFinite(afterStatusRttMs)||afterStatusRttMs<0||!int(sampleCount)||sampleCount<2||sampleCount>32||
      !Number.isFinite(maxAgeMs)||maxAgeMs<=0)return fail('arguments-invalid');
  const b=before.connection??{},a=after.connection??{},p=before.player??{},p2=after.player??{},sc=before.scene??{};
  const accountMatch=b.accountTag===expectedTag&&a.accountTag===expectedTag;
  const agentGenerationStable=typeof beforeAgentId==='string'&&beforeAgentId.length>0&&beforeAgentId===afterAgentId;
  const connectionStable=b.wireEpoch===a.wireEpoch&&b.initLoadGen===a.initLoadGen&&b.locSeq===a.locSeq&&
    b.realmId===a.realmId&&b.realmEpoch===a.realmEpoch&&b.realmScene===a.realmScene&&p.id===p2.id&&sc.locId===after.scene?.locId;
  if(!accountMatch)return {...fail('account-mismatch'),accountMatch};
  if(!agentGenerationStable)return {...fail('document-generation-changed'),accountMatch,agentGenerationStable};
  if(!connectionStable)return {...fail('connection-changed'),accountMatch,agentGenerationStable,connectionStable};
  if(before.host?.kind!=='hybrid-scene'||after.host?.kind!=='hybrid-scene'||sc.locId!==expectedScene||b.realmScene!==expectedRealmScene||
      before.host?.hybrid?.host3dWorldReady!==true||after.host?.hybrid?.host3dWorldReady!==true||
      b.hasServer!==true||b.routeReady!==true||b.helloReceived!==true||b.awaitingInit!==false||
      a.hasServer!==true||a.routeReady!==true||a.helloReceived!==true||a.awaitingInit!==false||
      p.present!==true||p.alive!==true||p2.present!==true||p2.alive!==true||!int(p.id)||![p.x,p.y,p.z].every(Number.isFinite))
    return {...fail('unity-not-ready'),accountMatch,agentGenerationStable,connectionStable};
  if(ping?.ok!==true||!int(ping.latestSeq))return {...fail('trajectory-baseline-unavailable'),accountMatch,agentGenerationStable,connectionStable};
  const samples=Array.isArray(trajectory.samples)?trajectory.samples:[];
  if(trajectory.ok!==true||trajectory.droppedBeforeSeq!==0||samples.length<sampleCount)
    return {...fail(trajectory.droppedBeforeSeq!==0?'trajectory-gap':'samples-insufficient'),accountMatch,agentGenerationStable,connectionStable,sampleCount:samples.length};
  const selected=samples.slice(-sampleCount),fields=['seq','monoMs','locSeq','locId','x','y','z','vx','vy','vz','speed2d','camYaw','stickX','stickY'];
  if(!selected.every(s=>fields.every(k=>k==='locId'?typeof s[k]==='string':Number.isFinite(s[k]))))
    return {...fail('sample-invalid'),accountMatch,agentGenerationStable,connectionStable,sampleCount:selected.length};
  if(selected[0].seq<=ping.latestSeq||selected.some((s,i)=>s.locSeq!==b.locSeq||s.locId!==sc.locId||
      (i>0&&(s.seq!==selected[i-1].seq+1||s.monoMs<=selected[i-1].monoMs))))
    return {...fail('sample-binding-or-sequence-invalid'),accountMatch,agentGenerationStable,connectionStable,sampleCount:selected.length};
  if(!Number.isFinite(before.monoMs)||!Number.isFinite(after.monoMs)||after.monoMs<=before.monoMs||
      selected.at(-1).monoMs>after.monoMs)
    return {...fail('sample-clock-invalid'),accountMatch,agentGenerationStable,connectionStable,sampleCount:selected.length};
  const binding={documentGeneration:beforeAgentId,wireEpoch:b.wireEpoch,initLoadGen:b.initLoadGen,
    locSeq:b.locSeq,actor:p.id,account:b.accountTag,map:sc.locId,
    width:before.host?.viewport?.cssW,height:before.host?.viewport?.cssH,ready:true,monoMs:before.monoMs};
  let contract;
  try{contract=validateWalkWindow({before:binding,after:{...binding,monoMs:after.monoMs},
    trajectory:{samples:selected,droppedBeforeSeq:trajectory.droppedBeforeSeq},expectedAccount:expectedTag,
    hostElapsedMs:afterStatusRttMs,maxAgeMs});}
  catch(error){return {...fail(String(error?.message??'sample-contract-invalid'),),accountMatch,agentGenerationStable,connectionStable,sampleCount:selected.length};}
  return {ready:true,reason:null,accountMatch,agentGenerationStable,connectionStable,sampleCount:selected.length,
    latestSeq:contract.seq,ageUpperMs:Math.ceil(contract.ageUpperMs),maxAgeMs,speed:contract.speed,
    cameraYaw:contract.cameraYaw,stickX:contract.stickX,stickY:contract.stickY,actor:p.id,latestSample:selected.at(-1),
    sceneToken:createQaSceneToken({agentId:beforeAgentId,connection:b,actor:p.id,map:sc.locId}),
    binding:{agentId:beforeAgentId,wireEpoch:b.wireEpoch,initLoadGen:b.initLoadGen,locSeq:b.locSeq,
      realmId:b.realmId,realmEpoch:b.realmEpoch,realmScene:b.realmScene,actor:p.id,map:sc.locId},
    width:Math.round((before.host?.viewport?.cssW??0)*(before.host?.viewport?.dpr??0)),
    height:Math.round((before.host?.viewport?.cssH??0)*(before.host?.viewport?.dpr??0))};
}

/**
 * Convert a ready evaluated window into the walk-coach sample shape.
 * Requires a scene token and a >=2px physical display, else throws
 * `motion-display-unverified`. `actorYaw` comes from the sample's charYaw
 * converted from radians to degrees, or null when absent - it must not be
 * substituted with camera yaw. No device I/O or side effect.
 * @returns {Object} sample with scene/map/seq/actor/w/h/xyz/velocity/yaws/speed/
 *   input axes/active/ageMsUpper
 */
export function toWalkSample(window) {
  const s=window.latestSample;
  if(!window.sceneToken||!Number.isSafeInteger(window.width)||!Number.isSafeInteger(window.height)||window.width<2||window.height<2)
    throw new Error('motion-display-unverified');
  return {scene:window.sceneToken,map:s.locId,seq:s.seq,t:Math.round(s.monoMs),actor:window.actor,
    w:window.width,h:window.height,x:s.x,y:s.y,z:s.z,vx:s.vx,vz:s.vz,
    cameraYaw:window.cameraYaw,
    actorYaw:Number.isFinite(s.charYaw)?s.charYaw*180/Math.PI:null,
    speed:window.speed,input:{right:s.stickX,forward:s.stickY},active:true,
    ageMsUpper:window.ageUpperMs};
}

/**
 * Open a reusable motion reader pinned to one initial scene generation.
 * The first 6-sample read establishes the binding; `readUnitySample` then
 * re-reads 2-sample windows and rejects any change in agent/connection/actor/
 * map or scene token before converting. `close` only marks the reader closed;
 * the underlying forwards are short-lived and owned by `withQaDiag` per read.
 * @param {Object} opts
 * @param {Function} opts.verifyUnity re-checked before every read
 * @param {number} [opts.maxAgeMs=240] sample age bound in ms
 * @param {number} [opts.sampleTimeoutMs=3000] trajectory poll budget in ms
 * @returns {Promise<{sceneToken:string,readUnitySample:Function,close:Function}>}
 */
export async function openQaWalkMotion({adb,serial,expectedOpenid,verifyUnity,maxAgeMs=240,sampleTimeoutMs=3000,
  heldForwardTimeoutMs=DEFAULT_POLICY.qa.forward.heldMs, mode=DEFAULT_POLICY.qa.forward.mode,
  policy=DEFAULT_POLICY, qaChannel=null, expectedScene='prison', expectedRealmScene='prison'}={}) {
  if(!Number.isSafeInteger(heldForwardTimeoutMs)||heldForwardTimeoutMs<=0||heldForwardTimeoutMs>policy.qa.forward.heldMs)
    throw new Error('motion-held-forward-timeout-invalid');
  if(mode!=='sync'&&mode!=='async')throw new Error('motion-held-forward-mode-invalid');
  if(qaChannel && typeof qaChannel.get!=='function') throw new Error('motion-qa-channel-invalid');
  const budget=Object.freeze({...heldReadBudget(policy),mode,forwardHeldMs:heldForwardTimeoutMs});
  const initial=await readQaMotionWindow({adb,serial,expectedOpenid,verifyUnity,sampleCount:6,maxAgeMs,sampleTimeoutMs,
    forwardTimeoutMs:policy.qa.forward.createMs,mode:'sync',policy,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})});
  if(!initial.ready)throw new Error('motion-'+initial.reason);
  const sceneToken=initial.sceneToken,actor=initial.actor,binding=initial.binding;
  // Re-validate every binding key against the initial read before converting;
  // a changed generation/connection/actor/map must not feed the control loop.
  const convert=window=>{
    if(!window.ready)throw new Error('motion-'+window.reason);
    for(const key of ['agentId','wireEpoch','initLoadGen','locSeq','realmId','realmEpoch','realmScene','actor','map'])
      if(window.binding?.[key]!==binding?.[key])throw new Error('motion-binding-changed-'+key.replace(/[A-Z]/g,m=>'-'+m.toLowerCase()));
    if(window.sceneToken!==sceneToken||window.binding?.actor!==actor)throw new Error('motion-binding-changed');
    return {...toWalkSample({...window,actor}),actor};
  };
  let closed=false;
  const pendingTasks=createTaskTracker();
  // One fresh sample per call; honours an AbortSignal, uses the async cancellable
  // forward path by default, and refuses reads after close. Each read is tracked
  // so flow teardown can wait for forward cleanup even after a watchdog race.
  return {sceneToken,budget,pendingTasks,readUnitySample:async({signal}={})=>{
    signal?.throwIfAborted();if(closed)throw new Error('motion-reader-closed');
    const timing=createTimingRecorder();
    const window=await pendingTasks.track('qa.motion.read',()=>readQaMotionWindow({adb,serial,expectedOpenid,verifyUnity,sampleCount:2,
      maxAgeMs,sampleTimeoutMs:Math.min(budget.sampleMs,sampleTimeoutMs),forwardTimeoutMs:heldForwardTimeoutMs,
      mode:budget.mode,signal,timing,policy,tracker:pendingTasks,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})}));
    signal?.throwIfAborted();return {...convert(window),timings:timing.drain()};
  },close(){closed=true}};
}

/**
 * Read one validated motion window over a temporary QA forward.
 * Re-checks Unity around the reads, picks exactly one scene agent, reads the
 * ping baseline, then polls the trajectory until `sampleCount` fresh,
 * contiguous samples arrive or `sampleTimeoutMs` elapses. Measures the status
 * RTT for the age bound and evaluates the window fail-closed. `touchRequests:0`
 * records that this is a read-only probe. The forward is owned by withQaDiag.
 * @param {Object} opts
 * @param {Function} opts.verifyUnity called before, during and after sampling
 * @param {number} [opts.sampleTimeoutMs=3000] polling budget in ms
 * @param {number} [opts.sampleCount=6] samples to collect
 * @param {number} [opts.maxAgeMs=240] sample age bound in ms
 * @param {number} [opts.pollMs=75] interval between trajectory polls in ms
 * @param {number} [opts.forwardTimeoutMs=QA_FORWARD_TIMEOUT_MS] synchronous ADB forward deadline
 * @returns {Promise<Object>} evaluated window result
 */
export async function readQaMotionWindow({adb,serial,expectedOpenid,verifyUnity,timeoutMs=DEFAULT_POLICY.qa.httpMs,
  sampleTimeoutMs=DEFAULT_POLICY.qa.sampleMs,sampleCount=6,maxAgeMs=240,pollMs=75,
  forwardTimeoutMs=QA_FORWARD_TIMEOUT_MS, mode='sync', signal, timing=createTimingRecorder(),
  policy=DEFAULT_POLICY, tracker, qaChannel=null, expectedScene='prison', expectedRealmScene='prison'}={}) {
  if(!adb||!serial||!expectedOpenid||typeof verifyUnity!=='function')throw new Error('env-block: qa motion arguments invalid');
  if(qaChannel && typeof qaChannel.get!=='function')throw new Error('env-block: qa motion arguments invalid');
  const expectedTag='sha256:'+createHash('sha256').update(expectedOpenid).digest('hex').slice(0,12);
  // One validation/read body used both by an injected persistent owned QA
  // channel (no per-sample forward churn) and by the fallback temporary forward.
  const run=async get=>{
    await verifyUnity();
    const hostBefore=await get('/__qa/host'),agentBefore=sceneAgent(hostBefore);
    if(!agentBefore)throw new Error('env-block: qa scene agent ambiguous');
    const before=projectQaStatus(await get('/__qa/status'));
    const ping=await get('/__qa/ping');
    if(ping?.ok!==true||!int(ping.latestSeq))throw new Error('env-block: qa trajectory baseline unavailable');
    let cursor=ping.latestSeq,trajectory=null,all=[],dropped=0;
    const deadline=performance.now()+sampleTimeoutMs;
    // Incremental read: any gap or non-contiguous seq aborts with `dropped`
    // set, so evaluateQaMotionWindow fails closed instead of stitching frames.
    while(performance.now()<deadline&&all.length<sampleCount){
      const q=new URLSearchParams({since:String(cursor),limit:'64'});
      trajectory=await get('/__qa/trajectory?'+q.toString());
      if(trajectory?.ok!==true||!Array.isArray(trajectory.samples))throw new Error('env-block: qa trajectory unavailable');
      if(trajectory.droppedBeforeSeq!==0){dropped=trajectory.droppedBeforeSeq;break;}
      const fresh=trajectory.samples.filter(s=>int(s?.seq)&&s.seq>cursor);
      if(fresh.length){
        if(fresh[0].seq!==cursor+1||fresh.some((s,i)=>i>0&&s.seq!==fresh[i-1].seq+1)){dropped=fresh[0].seq;break;}
        all.push(...fresh);cursor=fresh.at(-1).seq;
      }
      if(all.length<sampleCount)await sleep(pollMs);
    }
    const hostBeforeStatus=agentBefore;
    const started=performance.now();
    const afterRaw=await get('/__qa/status');
    const afterStatusRttMs=Math.max(0,performance.now()-started);
    const after=projectQaStatus(afterRaw);
    const hostAfter=await get('/__qa/host'),agentAfter=sceneAgent(hostAfter);
    await verifyUnity();
    const result=evaluateQaMotionWindow({before,after,beforeAgentId:hostBeforeStatus.agentId,
      afterAgentId:agentAfter?.agentId,ping,trajectory:{...(trajectory??{}),samples:all,droppedBeforeSeq:dropped},
      expectedTag,afterStatusRttMs,sampleCount,maxAgeMs,expectedScene,expectedRealmScene});
    return {...result,afterStatusRttMs,qaAgentStable:result.agentGenerationStable,touchRequests:0,timings:timing.records()};
  };
  if(qaChannel) return run(qaChannel.get);
  return withQaDiag({adb,serial,timeoutMs,forwardTimeoutMs,mode,signal,timing,policy,tracker},async ({get})=>run(get));
}