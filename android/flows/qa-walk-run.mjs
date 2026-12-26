/*
 * QA-probe walk entry (flows layer). Converts a readQaNavigationPlan result
 * into a walk-coach route under an explicitly authorized flat-plane assumption,
 * then drives walkToStandPoint over a fresh QA motion + touch channel.
 * buildQaWalkRoute is pure validation; runQaWalkToTarget owns device/session
 * setup and finally-based cleanup of the touch and motion channels.
 */
import {openWalkTouch} from '../device/walk-touch.mjs';
import {openQaWalkMotion} from '../device/qa-motion.mjs';
import {readQaNavigationPlan} from '../device/qa-navigation.mjs';
import {walkToStandPoint} from './walk-coach.mjs';
import {sanitizeError} from '../framework/error-evidence.mjs';

// Route recovery is deliberately bounded. Only a blocked/stalled controller
// result can trigger a fresh authoritative QA route; all other errors fail closed.
const MAX_ROUTE_REPLANS=2;
const RECOVERABLE_WALK_ERRORS=new Set(['walk-stuck','walk-off-path']);

// Guard that a candidate waypoint carries finite x/y/z before it enters a route.
const finite3=p=>Boolean(p&&[p.x,p.y,p.z].every(Number.isFinite));

// The user may explicitly accept a locally flat route when QA omits waypoint
// Y. The assumption is limited to one live route whose observed endpoints agree.
/**
 * Translate a QA navigation plan into a walk-coach route. Validates binding
 * (same scene token, account/connection/generation/status, prison scene, stand
 * point and routePoints) and rejects any blocker except a missing waypoint Y.
 * When QA omits waypoint heights, only an operator-authorized flat plane is
 * accepted, cross-checked against known endpoint heights; Y comes from
 * flatPlaneY or a known endpoint (metres), radii/speeds/timeouts keep their
 * documented units (m, m/s, ms). Returns {route, yPolicy}, where yPolicy records
 * whether Y came from QA or the authorized flat-plane assumption. Pure: throws
 * walk-* errors and writes nothing.
 */
export function buildQaWalkRoute(plan,{sceneToken,assumeFlatPlane=false,flatPlaneY,allowElevationChange=false,
  arrivalRadius=1.2,floorTolerance=0.35,startRadius=1.3,fullStickMps=4.25,maxMs=45_000,
  stuckMs=1_500,inputAckMs=800,startupProbeDistance=0.45,startupProbeMagnitude=0.35,
  continuousSteps=1,expectedScene='prison'}={}) {
  if(!plan||!sceneToken||plan.sceneToken!==sceneToken||plan.binding?.accountMatch!==true||
      plan.binding?.connectionStable!==true||plan.binding?.agentGenerationStable!==true||
      plan.binding?.statusReady!==true||plan.scene!==expectedScene||!plan.stand||!Array.isArray(plan.path?.routePoints))
    throw new Error('walk-route-binding-unverified');
  const blockers=(plan.blockers??[]).filter(x=>x!=='waypoint-height-missing');
  if(blockers.length)throw new Error('walk-route-'+blockers[0]);
  // Multi-level route (e.g. deck -> cove dock): QA omits intermediate waypoint
  // heights but the stand endpoint differs in Y. When the operator explicitly
  // authorizes an elevation change, keep the XZ route and interpolate missing
  // heights between verified start/end endpoints; walk-coach skips intermediate
  // floor matching but still requires start height, final arrival height and
  // live-reach at the target.
  if(allowElevationChange){
    const raw=plan.path.routePoints;
    if(raw.length<2)throw new Error('walk-route-invalid');
    const startY=[plan.path.from?.y,raw[0]?.y].find(Number.isFinite);
    const endY=[plan.stand.xyz?.[1],raw.at(-1)?.y].find(Number.isFinite);
    if(!Number.isFinite(startY)||!Number.isFinite(endY))throw new Error('walk-elevation-endpoints-unverified');
    const cumulative=[0];
    for(let i=1;i<raw.length;i++){
      if(!finite3({...raw[i],y:0}))throw new Error('walk-route-point-invalid');
      cumulative.push(cumulative[i-1]+Math.hypot(raw[i].x-raw[i-1].x,raw[i].z-raw[i-1].z));
    }
    const total=cumulative.at(-1);
    if(!(total>0))throw new Error('walk-route-invalid');
    const points=raw.map((p,i)=>{
      const y=Number.isFinite(p?.y)?p.y:startY+(endY-startY)*(cumulative[i]/total);
      if(!finite3({...p,y}))throw new Error('walk-route-point-invalid');
      return [p.x,y,p.z];
    });
    if(points.length<2||points.some(p=>!p.every(Number.isFinite)))throw new Error('walk-route-invalid');
    // Multi-level descents take longer than a flat stage; include time for
    // between-hold walk-orient camera alignment and keep a 90s route cap.
    const routeMs=Math.min(90_000,Math.max(maxMs,90_000));
    return {route:{scene:sceneToken,map:plan.scene,points,arrivalRadius,floorTolerance,startRadius,
      fullStickMps,maxMs:routeMs,stuckMs,inputAckMs,startupProbeDistance,startupProbeMagnitude,continuousSteps,ignoreIntermediateHeight:true},
      yPolicy:'operator-authorized-elevation-change'};
  }
  const known=[plan.path.routePoints.find(p=>Number.isFinite(p?.y))?.y,plan.stand.xyz?.[1]].filter(Number.isFinite);
  if(!known.length||Math.max(...known)-Math.min(...known)>0.15)throw new Error('walk-flat-plane-unverified');
  const y=Number.isFinite(flatPlaneY)?flatPlaneY:known[0];
  if(Math.abs(y-known[0])>0.1||Math.abs(y-known.at(-1))>0.15)throw new Error('walk-flat-plane-mismatch');
  const hasMissingY=plan.path.routePoints.some(p=>!Number.isFinite(p?.y));
  if(hasMissingY&&!assumeFlatPlane)throw new Error('walk-waypoint-height-missing');
  const points=plan.path.routePoints.map(p=>{
    if(!finite3({...p,y:Number.isFinite(p?.y)?p.y:y}))throw new Error('walk-route-point-invalid');
    return [p.x,Number.isFinite(p.y)?p.y:y,p.z];
  });
  if(points.length<2||points.some(p=>!p.every(Number.isFinite)))throw new Error('walk-route-invalid');
  return {route:{scene:sceneToken,map:plan.scene,points,arrivalRadius,floorTolerance,startRadius,
    fullStickMps,maxMs,stuckMs,inputAckMs,startupProbeDistance,startupProbeMagnitude,continuousSteps},
    yPolicy:hasMissingY?'operator-authorized-flat-plane':'qa-waypoint-y'};
}

/**
 * Require two fresh, monotonically advancing neutral samples after an UP before
 * querying a replacement route. This separates a successful release write from
 * observed neutral input and keeps recovery bound to the same actor/scene.
 */
export async function verifyNeutralRecovery(motion,sceneToken,{maxSamples=2,expectedScene='prison'}={}) {
  if(!motion?.readUnitySample||!sceneToken||maxSamples!==2)throw new Error('walk-recovery-reader-invalid');
  let previous=null;
  for(let i=0;i<2;i++){
    const sample=await motion.readUnitySample();
    const neutral=sample&&sample.scene===sceneToken&&sample.map===expectedScene&&sample.active===true&&
      Number.isSafeInteger(sample.actor)&&Number.isSafeInteger(sample.seq)&&Number.isSafeInteger(sample.t)&&
      [sample.x,sample.y,sample.z].every(Number.isFinite)&&
      sample.input&&Number.isFinite(sample.input.right)&&Number.isFinite(sample.input.forward)&&
      Math.hypot(sample.input.right,sample.input.forward)<0.05&&Number.isFinite(sample.speed)&&sample.speed<0.22;
    if(!neutral)throw new Error('walk-recovery-neutral-unverified');
    if(previous&&(sample.actor!==previous.actor||sample.seq<=previous.seq||sample.t<=previous.t))
      throw new Error('walk-recovery-samples-not-advancing');
    previous=sample;
  }
  return previous;
}

/**
 * Validate a refreshed plan before rebinding a replan route. QA's walkStand /
 * navFallback picks a stand from the player's current position and mesh
 * component, so a legitimate stand for the same target can move between reads.
 * Fail closed unless the target identity (id, xyz, radius) is unchanged and the
 * refreshed stand is reachable and still inside the target's interact radius.
 * Returns whether the stand coordinates actually changed.
 */
function assertReplanTargetBinding(initialPlan,nextPlan,expectedTarget) {
  const identity=p=>{
    const id=p?.target?.id,xyz=p?.target?.xyz,radius=p?.target?.radius;
    if(typeof id!=='string'||!id||!Array.isArray(xyz)||xyz.length!==3||!xyz.every(Number.isFinite)||
        !Number.isFinite(radius)||radius<=0)throw new Error('walk-replan-target-unverified');
    return {id,xyz,radius};
  };
  const a=identity(initialPlan),b=identity(nextPlan);
  if(a.id!==b.id||(expectedTarget!==undefined&&b.id!==expectedTarget)||
      Math.hypot(a.xyz[0]-b.xyz[0],a.xyz[1]-b.xyz[1],a.xyz[2]-b.xyz[2])>0.1||
      Math.abs(a.radius-b.radius)>0.1)throw new Error('walk-replan-target-changed');
  const s=nextPlan?.stand?.xyz;
  if(!Array.isArray(s)||s.length!==3||!s.every(Number.isFinite)||
      nextPlan?.stand?.pathReachableFromPlayer!==true||
      Math.hypot(s[0]-b.xyz[0],s[2]-b.xyz[2])>b.radius+0.25)
    throw new Error('walk-replan-stand-changed');
  const prev=initialPlan?.stand?.xyz;
  const rebound=Array.isArray(prev)&&prev.length===3&&prev.every(Number.isFinite)&&
    Math.hypot(prev[0]-s[0],prev[1]-s[1],prev[2]-s[2])>0.12;
  return {rebound,stand:s.map(v=>Number(v.toFixed(3))),source:nextPlan?.stand?.source??null};
}

/**
 * End-to-end QA walk to a target: open QA motion and verify display calibration,
 * read a navigation plan bound to the same connection token, build a route, then
 * run walkToStandPoint over a fresh touch channel. Reports P0 verified but keeps
 * stick P1 explicitly unverified, so the first move stays a bounded probe.
 * `record` receives route-binding/calibration evidence. Owns touch and motion
 * cleanup in finally; throws walk-* on binding, generation or calibration change.
 */
export async function runQaWalkToTarget({adb,serial,packageName='com.lqoasispteltd.redname.hybrid.dev',
  account,device,targetId='tattooist',serverJar,calibration,assumeFlatPlane=false,flatPlaneY,
  allowElevationChange=false,continuousSteps=1,arrivalRadius=1.2,expectedScene='prison',expectedRealmScene='prison',
  record=async()=>{},maxRouteReplans=MAX_ROUTE_REPLANS,
  sleep=async ms=>new Promise(resolve=>setTimeout(resolve,Math.max(0,ms))),
  maxFlatPlaneReplanPolls=8,flatPlaneReplanPollMs=150,
  adapters={},qaChannel=null,orient=null,orientRouteOverrides=null}={}) {
  if(!account?.openid||!device?.verify||!serverJar||!calibration)throw new Error('walk-run-arguments-invalid');
  if(!Number.isSafeInteger(maxRouteReplans)||maxRouteReplans<0||maxRouteReplans>MAX_ROUTE_REPLANS)
    throw new Error('walk-run-replan-limit-invalid');
  if(!Number.isFinite(arrivalRadius)||arrivalRadius<0.3||arrivalRadius>2)throw new Error('walk-run-arrival-radius-invalid');
  if(typeof sleep!=='function'||!Number.isSafeInteger(maxFlatPlaneReplanPolls)||
      maxFlatPlaneReplanPolls<0||maxFlatPlaneReplanPolls>40||
      !Number.isSafeInteger(flatPlaneReplanPollMs)||flatPlaneReplanPollMs<1||flatPlaneReplanPollMs>5000)
    throw new Error('walk-run-flat-plane-replan-poll-invalid');
  if(orient!==null&&typeof orient!=='function')throw new Error('walk-run-orient-adapter-invalid');
  // Short terminal/door segments never reach walk-coach's default orient gate
  // (orientMinRemainingM=1.5, orientThresholdRad=0.35), so the injected orient
  // adapter would be recorded but never called. Only these two route fields may
  // be tightened, and only when the caller explicitly opts in.
  if(orientRouteOverrides!==null){
    const keys=Object.keys(orientRouteOverrides??{});
    if(!orientRouteOverrides||typeof orientRouteOverrides!=='object'||Array.isArray(orientRouteOverrides)||
       keys.some(k=>!['orientThresholdRad','orientMinRemainingM'].includes(k))||
       Object.values(orientRouteOverrides).some(v=>!Number.isFinite(v)||v<=0)||
       (orientRouteOverrides.orientThresholdRad!==undefined&&
         (orientRouteOverrides.orientThresholdRad<0.05||orientRouteOverrides.orientThresholdRad>1))||
       (orientRouteOverrides.orientMinRemainingM!==undefined&&
         (orientRouteOverrides.orientMinRemainingM<0.1||orientRouteOverrides.orientMinRemainingM>10)))
      throw new Error('walk-run-orient-route-overrides-invalid');
  }
  const applyOrientGate=built=>orientRouteOverrides
    ? {...built,route:{...built.route,...orientRouteOverrides}} : built;
  const openMotion=adapters.openMotion??openQaWalkMotion;
  const readPlan=adapters.readPlan??readQaNavigationPlan;
  const openTouchAdapter=adapters.openTouch??openWalkTouch;
  const walk=adapters.walk??walkToStandPoint;
  const verifyUnity=()=>device.verify();
  if(qaChannel && typeof qaChannel.get!=='function') throw new Error('walk-run-qa-channel-invalid');
  let motion,touch;
  try{
    motion=await openMotion({adb,serial,expectedOpenid:account.openid,verifyUnity,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})});
    const displaySample=await motion.readUnitySample();
    await record({stage:'p0',status:'verified',sampleCount:6,ageMsUpper:displaySample.ageMsUpper});
    if(displaySample.w!==calibration.w||displaySample.h!==calibration.h)
      throw new Error('walk-display-calibration-mismatch');
    const initialPlan=await readPlan({adb,serial,targetId,expectedOpenid:account.openid,verifyUnity,
      motionP0Verified:true,stickP1Verified:false,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})});
    if(initialPlan.sceneToken!==motion.sceneToken)throw new Error('walk-route-generation-changed');
    let plan=initialPlan;
    let built=applyOrientGate(buildQaWalkRoute(plan,{sceneToken:motion.sceneToken,assumeFlatPlane,flatPlaneY,allowElevationChange,continuousSteps,expectedScene,arrivalRadius}));
    // PC `wall-sweep`/`drive-planner` capsule-sweep gate, injected so walking
    // routes are verified against observable OBB obstacles before any touch.
    const assertRouteClear=adapters.assertRouteClear;
    if(typeof assertRouteClear==='function'){
      const gate=await assertRouteClear(built.route);
      if(gate?.ok===false)throw new Error(gate.reason??'data-precondition: walk-route-blocked');
      if(Array.isArray(gate?.points)){
        built={...built,route:{...built.route,points:gate.points}};
        await record({stage:'walk-route-detour',points:gate.points,via:gate.detour??null});
      }
    }
    await record({stage:'route-bound',status:'candidate',targetId,yPolicy:built.yPolicy,
      pathLength:plan.path.pathLength,waypointCount:built.route.points.length,assumeFlatPlane:built.yPolicy==='operator-authorized-flat-plane',
      orientEnabled:typeof orient==='function',
      orientGate:orientRouteOverrides?{...orientRouteOverrides}:null,
      stickCalibration:'unverified',firstMoveProbe:'bounded-route-lead-in'});
    touch=await openTouchAdapter(device,{serverJar,calibration});
    let outcome,replanCount=0;
    while(true){
      try{
        outcome=await walk({motion,touch,route:built.route,record,...(typeof orient==='function'?{orient}:{})});
        break;
      }catch(error){
        const reason=String(error?.message??'');
        if(!RECOVERABLE_WALK_ERRORS.has(reason))throw error;
        const attempt=replanCount+1;
        let stage='limit-check';
        try{
          if(replanCount>=maxRouteReplans)throw error;
          stage='neutral-recovery';
          const neutral=await verifyNeutralRecovery(motion,motion.sceneToken,{expectedScene});
          stage='request';
          await record({event:'route-replan-requested',attempt,reason,
            neutralSeq:neutral.seq,neutralSpeed:Number(neutral.speed.toFixed(3))});
          stage='read-plan';
          let refreshed=await readPlan({adb,serial,targetId,expectedOpenid:account.openid,verifyUnity,
            motionP0Verified:true,stickP1Verified:false,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})});
          stage='generation-check';
          if(refreshed.sceneToken!==motion.sceneToken)throw new Error('walk-replan-generation-changed');
          stage='stand-check';
          const rebind=assertReplanTargetBinding(initialPlan,refreshed,targetId);
          stage='build-route';
          const buildOpts={sceneToken:motion.sceneToken,assumeFlatPlane,flatPlaneY,allowElevationChange,continuousSteps,expectedScene,arrivalRadius};
          let next=null;
          if(assumeFlatPlane&&Number.isFinite(flatPlaneY)){
            // Flat-plane replans only: /__qa/path may transiently report waypoint
            // heights from another floor while the scene settles. Re-read the
            // authoritative plan boundedly instead of relaxing the 0.15
            // flat-plane tolerance. Non-flat (elevation-change) callers keep
            // their original single-read behavior.
            let lastFlatError=null;
            for(let poll=0;poll<=maxFlatPlaneReplanPolls;poll++){
              try{next=buildQaWalkRoute(refreshed,buildOpts);lastFlatError=null;break;}
              catch(buildError){
                if(!/^walk-flat-plane-(unverified|mismatch)$/.test(String(buildError?.message??'')))throw buildError;
                lastFlatError=buildError;
                await record({event:'route-replan-flat-plane-settle',attempt,reason,poll:poll+1,
                  error:String(buildError.message)});
                if(poll===maxFlatPlaneReplanPolls)break;
                await sleep(flatPlaneReplanPollMs);
                refreshed=await readPlan({adb,serial,targetId,expectedOpenid:account.openid,verifyUnity,
                  motionP0Verified:true,stickP1Verified:false,expectedScene,expectedRealmScene,...(qaChannel?{qaChannel}:{})});
              }
            }
            if(lastFlatError)throw lastFlatError;
          }else next=buildQaWalkRoute(refreshed,buildOpts);
          stage='start-check';
          const dx=next.route.points[0][0]-neutral.x,dy=next.route.points[0][1]-neutral.y,dz=next.route.points[0][2]-neutral.z;
          if(Math.hypot(dx,dy,dz)>next.route.startRadius)throw new Error('walk-replan-start-mismatch');
          replanCount++;
          stage='record-replanned';
          await record({event:'route-replanned',attempt:replanCount,reason,
            pathLength:refreshed.path.pathLength,waypointCount:next.route.points.length,
            targetId,standRebound:rebind.rebound,standSource:rebind.source,refreshedStand:rebind.stand,
            targetUnchanged:true,sceneUnchanged:true});
          plan=refreshed;
          built=applyOrientGate(next);
        }catch(replanError){
          try{await record({event:'route-replan-failed',attempt,stage,reason,error:sanitizeError(replanError)});}catch{}
          if(replanError&&typeof replanError==='object'){
            try{replanError.replanStage=stage;replanError.replanAttempt=attempt;}catch{}
          }
          throw replanError;
        }
      }
    }
    await verifyUnity();
    return {status:outcome.status,route:built.route,yPolicy:built.yPolicy,outcome,
      p0Verified:true,stickP1Verified:false,replanCount};
  }finally{
    if(touch)await touch.close();
    motion?.close();
  }
}
