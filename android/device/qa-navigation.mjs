/**
 * Unity QA navigation-plan projection layer (read-only).
 *
 * Reads stand/path candidates for a target from the QA HTTP endpoints and
 * projects them into a route description bound to one live session. No input
 * is sent: `routeValid` only says the geometry is descriptive, while
 * `movementReady` stays false until the caller supplies P0 motion and P1 stick
 * authorization flags. Each read owns a short-lived forward via withQaDiag.
 * Consumed by flows/qa-walk-run.mjs.
 */
import {createHash} from 'node:crypto';
import {withQaDiag,projectQaStatus} from './qa-diag.mjs';
import {createQaSceneToken} from './qa-motion.mjs';

/** True only when p carries all three finite x/y/z coordinates. */
const finite3 = p => Boolean(p && [p.x,p.y,p.z].every(Number.isFinite));
/**
 * Select the single fresh hybrid-scene QA agent (ageMs < 25s) from a host
 * payload. Returns null on zero or several matches so a stale or ambiguous
 * document cannot silently become the generation identity.
 */
function sceneAgent(host) {
  const agents=Array.isArray(host?.agents)?host.agents:[];
  const active=agents.filter(a=>a?.hostKind==='hybrid-scene'&&typeof a.agentId==='string'&&
    a.agentId.length>0&&Number.isFinite(a.ageMs)&&a.ageMs>=0&&a.ageMs<25_000);
  return active.length===1?active[0]:null;
}

// Build an Android route candidate from the current Unity session. The result
// is descriptive only; movement still requires separate P0/P1 authorization.
/**
 * Project stand/path data into a route candidate bound to one live session.
 * Checks account, agent generation, connection/scene stability and Unity
 * readiness, then rejects missing targets, missing heights, path start/target
 * mismatches or non-positive length. `movementReady` also requires the caller's
 * P0/P1 authorization flags; this function never grants them and sends no
 * input (`touchRequests:0`).
 * @param {Object} args
 * @param {boolean} [args.motionP0Verified=false] external motion authorization
 * @param {boolean} [args.stickP1Verified=false] external stick authorization
 * @returns {Object} `status` ('route-candidate'|'blocked'), `blockers`,
 *   `routeValid`, `movementReady`, `executionBlockers`, `sceneToken`, and
 *   projected target/stand/current/path data with nulls for absent values
 */
export function evaluateQaNavigationPlan({before,after,beforeAgentId,afterAgentId,stand,path,expectedTag,motionP0Verified=false,stickP1Verified=false,
  expectedScene='prison',expectedRealmScene='prison'}={}) {
  const blockers=[];
  const b=before?.connection??{},a=after?.connection??{};
  const p=before?.player??{},pAfter=after?.player??{};
  const scene=before?.scene?.locId??null;
  const sameAccount=Boolean(expectedTag&&b.accountTag===expectedTag&&a.accountTag===expectedTag);
  const agentGenerationStable=typeof beforeAgentId==='string'&&beforeAgentId.length>0&&beforeAgentId===afterAgentId;
  // Generation/pod fields are an OPTIONAL extra guard. Older deployed APKs do
  // not expose serverGeneration/podId at all; when both reads lack them, the
  // route is NOT blocked, but binding.generationBinding is 'unavailable' and
  // the remaining session bindings (wire/init/locSeq/realm/actor/agent) still
  // apply. When either read has a value, both must be non-empty and exactly
  // equal — a missing-on-one-side or changed generation fails closed. No value
  // is ever fabricated. This preserves "no caller-side atomic generation bind".
  const hasPodB=typeof b.podId==='string'&&b.podId.length>0;
  const hasPodA=typeof a.podId==='string'&&a.podId.length>0;
  const hasGenB=typeof b.serverGeneration==='string'&&b.serverGeneration.length>0;
  const hasGenA=typeof a.serverGeneration==='string'&&a.serverGeneration.length>0;
  const generationAvailable=hasPodB||hasPodA||hasGenB||hasGenA;
  const sceneGenerationStable=!generationAvailable
    ? true  // fields absent on both reads: no generation guard to enforce
    : hasPodB&&hasPodA&&hasGenB&&hasGenA&&b.podId===a.podId&&b.serverGeneration===a.serverGeneration;
  const generationBinding=!generationAvailable?'unavailable':(sceneGenerationStable?'verified':'unverified');
  // Generation and pod identity are part of the live connection: a changed or
  // re-seated generation must invalidate the route, not just the dedicated
  // server-generation blocker. Keep both checks so a generation switch fails
  // closed under connection-changed as well.
  const sameConnection=Boolean(b.wireEpoch===a.wireEpoch&&b.initLoadGen===a.initLoadGen&&
    b.locSeq===a.locSeq&&b.realmId===a.realmId&&b.realmEpoch===a.realmEpoch&&b.realmScene===a.realmScene&&
    b.podId===a.podId&&b.serverGeneration===a.serverGeneration&&
    p.id===pAfter.id&&scene===after?.scene?.locId);
  const statusReady=Boolean(before?.ok&&after?.ok&&before?.host?.kind==='hybrid-scene'&&
    after?.host?.kind==='hybrid-scene'&&before?.host?.hybrid?.host3dWorldReady===true&&
    after?.host?.hybrid?.host3dWorldReady===true&&b.hasServer===true&&a.hasServer===true&&
    b.routeReady===true&&a.routeReady===true&&b.helloReceived===true&&a.helloReceived===true&&
    b.awaitingInit===false&&a.awaitingInit===false&&p.present===true&&p.alive===true&&
    Number.isSafeInteger(p.id)&&finite3(p));
  if(!sameAccount)blockers.push('account-mismatch');
  if(generationAvailable&&!sceneGenerationStable)
    blockers.push('server-generation-unverified');
  if(!agentGenerationStable)blockers.push('document-generation-unverified');
  if(!sameConnection)blockers.push('connection-changed');
  if(scene!==expectedScene||b.realmScene!==expectedRealmScene||a.realmScene!==expectedRealmScene)blockers.push('scene-unverified');
  if(!statusReady)blockers.push('unity-not-ready');

  const target=stand?.target??null,st=stand?.stand??null;
  if(stand?.ok!==true||stand?.found!==true||!target)blockers.push('target-unavailable');
  if(!finite3(st)||stand?.stand?.pathReachableFromPlayer!==true)blockers.push('stand-unavailable');
  const points=Array.isArray(path?.waypoints)?path.waypoints:[];
  // QA simplifies a straight walkable segment to a single destination waypoint;
  // the route still expands to [from, waypoint] and keeps the same binding,
  // length and start/target checks. Only a missing path stays blocked.
  if(path?.ok!==true||points.length<1)blockers.push('path-unavailable');
  if(!finite3(path?.from))blockers.push('path-start-unverified');
  if(points.some(q=>!finite3(q)))blockers.push('waypoint-height-missing');
  if(!Number.isFinite(path?.pathLength)||path.pathLength<=0)blockers.push('path-length-unverified');
  if(finite3(path?.from)&&finite3(p)&&Math.hypot(path.from.x-p.x,path.from.y-p.y,path.from.z-p.z)>0.25)
    blockers.push('path-start-mismatch');
  if(path?.ok===true&&finite3(st)&&finite3(path.to)&&
     Math.hypot(path.to.x-st.x,path.to.y-st.y,path.to.z-st.z)>0.08)blockers.push('path-target-mismatch');

  const routeValid=blockers.length===0;
  const sceneToken=createQaSceneToken({agentId:beforeAgentId,connection:b,actor:p.id,map:scene});
  const executionBlockers=[];
  if(!motionP0Verified)executionBlockers.push('motion-p0-unverified');
  if(!stickP1Verified)executionBlockers.push('stick-p1-unverified');
  return {
    status:routeValid?'route-candidate':'blocked',
    scene,
    binding:{accountMatch:sameAccount,connectionStable:sameConnection,agentGenerationStable,statusReady,
      wireEpochStable:b.wireEpoch===a.wireEpoch,initLoadGenStable:b.initLoadGen===a.initLoadGen,
      podStable:b.podId===a.podId,serverGenerationStable:b.serverGeneration===a.serverGeneration,
      sceneGenerationStable,generationBinding,
      locSeqStable:b.locSeq===a.locSeq,actorStable:p.id===pAfter.id},
    sceneToken,
    target:target?{id:target.id??null,label:target.label??null,xyz:finite3(target)?[target.x,target.y,target.z]:null,radius:Number.isFinite(target.radius)?target.radius:null}:null,
    stand:finite3(st)?{xyz:[st.x,st.y,st.z],source:st.source??null,faceYaw:Number.isFinite(st.faceYaw)?st.faceYaw:null,
      pathReachableFromPlayer:st.pathReachableFromPlayer===true,pathLength:Number.isFinite(st.pathLength)?st.pathLength:null}:null,
    current:{xyz:finite3(p)?[p.x,p.y,p.z]:null,grounded:p.grounded===true,
      speed2d:Number.isFinite(stand?.tpCheck?.speed2d)?stand.tpCheck.speed2d:null,
      canInteractNow:stand?.tpCheck?.canInteract===true,interactionBlockReason:stand?.tpCheck?.blockReason??null},
    path:path?.ok===true?{from:finite3(path.from)?[path.from.x,path.from.y,path.from.z]:null,
      to:finite3(path.to)?[path.to.x,path.to.y,path.to.z]:null,pathLength:Number.isFinite(path.pathLength)?path.pathLength:null,
      waypointCount:points.length,waypoints:points.map(q=>({x:q.x,y:Number.isFinite(q.y)?q.y:null,z:q.z})),
      routePoints:finite3(path.from)&&finite3(path.to)?[path.from,...points,
        ...(points.length&&Math.hypot(points.at(-1).x-path.to.x,points.at(-1).z-path.to.z)<0.1?[]:[path.to])]
        .map(q=>({x:q.x,y:Number.isFinite(q.y)?q.y:null,z:q.z})):[],
      allWaypointHeightsValid:points.length>=2&&points.every(finite3),
      allRoutePointHeightsValid:finite3(path.from)&&points.length>=2&&points.every(finite3)}:null,
    blockers,
    routeValid,
    movementReady:routeValid&&executionBlockers.length===0,
    executionBlockers,
    touchRequests:0,
  };
}

/**
 * Read stand/path data for one target over a temporary QA forward.
 * Re-checks Unity before, between and after reads; a path is requested only
 * when stand reports a reachable point with finite height. `targetId` is
 * constrained to a short lowercase id so it is safe in the query string.
 * `motionP0Verified`/`stickP1Verified` are caller-supplied authorization flags,
 * not checks performed here. The forward is owned by withQaDiag.
 * @param {Object} opts
 * @param {string} [opts.targetId='tattooist'] QA target id
 * @param {Function} opts.verifyUnity re-checked around each read
 * @param {number} [opts.timeoutMs=7000] HTTP timeout in ms
 * @returns {Promise<Object>} evaluated navigation plan
 */
export async function readQaNavigationPlan({adb,serial,targetId='tattooist',expectedOpenid,verifyUnity,timeoutMs=7000,
  motionP0Verified=false,stickP1Verified=false,qaChannel=null,expectedScene='prison',expectedRealmScene='prison'}={}) {
  if(!adb||!serial||!expectedOpenid||typeof verifyUnity!=='function'||
     typeof targetId!=='string'||! /^[a-z][a-z0-9_]{1,31}$/.test(targetId)||
     (qaChannel && typeof qaChannel.get!=='function')||
     typeof expectedScene!=='string'||! /^[a-z][a-z0-9_]{1,31}$/.test(expectedScene)||
     typeof expectedRealmScene!=='string'||! /^[a-z][a-z0-9_]{1,31}$/.test(expectedRealmScene))
    throw new Error('env-block: qa navigation arguments invalid');
  const expectedTag='sha256:'+createHash('sha256').update(expectedOpenid).digest('hex').slice(0,12);
  // One read body reused over an injected persistent owned QA channel or the
  // fallback temporary forward; Unity binding is checked before and after.
  const run=async get=>{
    await verifyUnity();
    const beforeHost=await get('/__qa/host');
    const beforeAgent=sceneAgent(beforeHost);
    const before=projectQaStatus(await get('/__qa/status'));
    const stand=await get('/__qa/stand?id='+encodeURIComponent(targetId));
    let path=null;
    if(stand?.ok===true&&stand?.found===true&&finite3(stand?.stand)&&stand.stand.pathReachableFromPlayer===true){
      const q=new URLSearchParams({x:String(stand.stand.x),y:String(stand.stand.y),z:String(stand.stand.z)});
      path=await get('/__qa/path?'+q.toString());
    }
    const after=projectQaStatus(await get('/__qa/status'));
    const afterHost=await get('/__qa/host');
    const afterAgent=sceneAgent(afterHost);
    await verifyUnity();
    return evaluateQaNavigationPlan({before,after,beforeAgentId:beforeAgent?.agentId,afterAgentId:afterAgent?.agentId,
      stand,path,expectedTag,motionP0Verified,stickP1Verified,expectedScene,expectedRealmScene});
  };
  if(qaChannel) return run(qaChannel.get);
  return withQaDiag({adb,serial,timeoutMs},async ({get})=>run(get));
}

/**
 * Coordinate-based variant for semantic targets without a QA stand point
 * (e.g. `motel_parking` interactables from `/__qa/entities`). Uses the same
 * live-session binding checks and the same `evaluateQaNavigationPlan`
 * projection as `readQaNavigationPlan`, but reads `/__qa/path?x=&y=&z=`
 * from the entity coordinates and synthesizes only the descriptive stand
 * descriptor. No input is sent and no position is fabricated: the target
 * coordinates must come from the product QA entity projection.
 * @param {Object} opts same as readQaNavigationPlan plus finite `x`/`y`/`z`
 * @returns {Promise<Object>} evaluated navigation plan
 */
export async function readQaNavigationPlanByPoint({adb,serial,expectedOpenid,verifyUnity,timeoutMs=7000,
  motionP0Verified=false,stickP1Verified=false,qaChannel=null,expectedScene='prison',expectedRealmScene='prison',
  x,y,z,targetId='qa-point',radius=1.2,standSource='qa-entities'}={}) {
  if(!adb||!serial||!expectedOpenid||typeof verifyUnity!=='function'||
     !Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||
     (qaChannel && typeof qaChannel.get!=='function'))
    throw new Error('env-block: qa point navigation arguments invalid');
  const expectedTag='sha256:'+createHash('sha256').update(expectedOpenid).digest('hex').slice(0,12);
  const run=async get=>{
    await verifyUnity();
    const beforeHost=await get('/__qa/host');
    const beforeAgent=sceneAgent(beforeHost);
    const before=projectQaStatus(await get('/__qa/status'));
    const q=new URLSearchParams({x:String(x),y:String(y),z:String(z)});
    const path=await get('/__qa/path?'+q.toString());
    const after=projectQaStatus(await get('/__qa/status'));
    const afterHost=await get('/__qa/host');
    const afterAgent=sceneAgent(afterHost);
    await verifyUnity();
    const stand={ok:true,found:true,target:{id:targetId,x,y,z,radius},
      stand:{x,y,z,source:standSource,pathReachableFromPlayer:path?.ok===true},
      tpCheck:{canInteract:false,speed2d:0}};
    return evaluateQaNavigationPlan({before,after,beforeAgentId:beforeAgent?.agentId,afterAgentId:afterAgent?.agentId,
      stand,path,expectedTag,motionP0Verified,stickP1Verified,expectedScene,expectedRealmScene});
  };
  if(qaChannel) return run(qaChannel.get);
  return withQaDiag({adb,serial,timeoutMs},async ({get})=>run(get));
}
/**
 * Project the product-owned `/__qa/stand?id=<inter>` answer into a bounded
 * stand/face target. Unlike a locally computed candidate, `stand` comes from
 * the product nav fallback and `faceYaw` is the authoritative facing toward the
 * interaction point; `tpCheck` carries `canInteract`/`inHudMenu`/`hudOptions`
 * from the same live session. Pure and fail-closed: no input, no geometry
 * fabrication, no fallback to hardcoded coordinates.
 */
export function projectQaStand(raw) {
  const fail = reason => ({ok: false, reason, target: null, stand: null, tpCheck: null, pathLength: null});
  if (!raw || raw.ok !== true || raw.found !== true)
    return fail('oracle-invalid: qa-stand-unexposed');
  const t = raw.target, s = raw.stand, tp = raw.tpCheck;
  if (!t || typeof t.id !== 'string' || !finite3(t) || !Number.isFinite(t.radius) || t.radius <= 0)
    return fail('oracle-invalid: qa-stand-target-invalid');
  if (!s || !finite3(s) || !Number.isFinite(s.faceYaw))
    return fail('oracle-invalid: qa-stand-point-invalid');
  if (s.pathReachableFromPlayer !== true)
    return fail('data-precondition: qa-stand-not-reachable');
  if (!Number.isFinite(s.pathLength) || s.pathLength < 0)
    return fail('oracle-invalid: qa-stand-path-length-invalid');
  return {
    ok: true, reason: null,
    target: {id: t.id, x: t.x, y: t.y, z: t.z, radius: t.radius,
      menuId: typeof t.menuId === 'string' ? t.menuId : null},
    stand: {x: s.x, y: s.y, z: s.z, faceYaw: s.faceYaw, source: typeof s.source === 'string' ? s.source : null},
    tpCheck: tp ? {canInteract: tp.canInteract === true, inHudMenu: tp.inHudMenu === true,
      hudOptions: Array.isArray(tp.hudOptions) ? tp.hudOptions.map(o => typeof o?.id === 'string' ? o.id : null).filter(Boolean) : [],
      dist2d: Number.isFinite(tp.dist2d) ? tp.dist2d : null,
      blockReason: typeof tp.blockReason === 'string' ? tp.blockReason : null} : null,
    pathLength: s.pathLength,
  };
}
