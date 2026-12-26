/*
 * Untrusted-output decision gate for Android visual actions (visual layer).
 * Turns a model proposal into a bounded tap/hold/wait/stop using only candidate
 * IDs from the current observation; it never performs input or reads a frame.
 * Model output may choose an existing candidate ID, never supply coordinates.
 * The returned validator is single-use: consumed on the first call, including
 * rejected proposals, so a retry always requires a fresh observation.
 */
// Accept only short flat identifiers so model output cannot smuggle coordinates or keys.
const safeId = x => typeof x==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(x);
const finite = Number.isFinite;
const invalid = reason => ({ok:false, reason});
// Reject extra proposal keys as strictly as missing ones: unknown fields are an
// injection surface, not data to forward to the input layer.
const keysExactly = (o, required, optional=[]) => o && typeof o==='object' && !Array.isArray(o) &&
  required.every(k=>Object.hasOwn(o,k)) && Object.keys(o).every(k=>required.includes(k)||optional.includes(k));

/**
 * Bind one validated observation to a single-use proposal validator. `frame`
 * supplies trusted width/height/capturedAtMs/sceneToken and must carry verified
 * redaction, device and account bindings in the test environment; `candidates`
 * are the only tappable anchors (native or ocr-confirmed, unique, in-bounds).
 * `allowedActions` restricts verbs to tap/hold/wait/stop, `budget` caps the
 * caller's remaining action count, and `maxAgeMs` (1..10000, default 3000) bounds
 * freshness in milliseconds. Throws invalid-frame-context / invalid-policy /
 * invalid-candidate on construction; the returned validator never throws. No
 * device, input or file resource is opened here.
 */
export function createDecisionGate({frame, candidates, allowedActions, budget, maxAgeMs=3000}) {
  if (!frame || !safeId(frame.id) || !finite(frame.capturedAtMs) || !finite(frame.width) || !finite(frame.height) ||
      !Number.isSafeInteger(frame.width) || !Number.isSafeInteger(frame.height) || frame.width<2 || frame.height<2 ||
      !safeId(frame.sceneToken) || frame.redactionVerified!==true || frame.deviceBinding!=='verified' ||
      frame.environment!=='test' || frame.accountBinding!=='verified') throw new Error('invalid-frame-context');
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs<1 || maxAgeMs>10000 ||
      !Number.isSafeInteger(budget) || budget<1 || budget>30 || !Array.isArray(allowedActions) ||
      allowedActions.some(a=>!['tap','hold','wait','stop'].includes(a)) || !Array.isArray(candidates))
    throw new Error('invalid-policy');
  const ids=new Set(), copy=[];
  for (const c of candidates) {
    if (!safeId(c?.id) || ids.has(c.id) || c.frameId!==frame.id || c.sceneToken!==frame.sceneToken ||
        c.enabled!==true || !['native','ocr-confirmed'].includes(c.source) ||
        !c.box || !['x','y','w','h'].every(k=>Number.isSafeInteger(c.box[k])) ||
        c.box.x<0 || c.box.y<0 || c.box.w<1 || c.box.h<1 ||
        c.box.x+c.box.w>frame.width || c.box.y+c.box.h>frame.height) throw new Error('invalid-candidate');
    ids.add(c.id);copy.push({id:c.id,box:{...c.box}});
  }
  let used=false;
  /**
   * Validate one untrusted proposal (JSON string or object) against the bound
   * frame: only frameId/action plus optional targetId/durationMs/reason. Resolves
   * tap/hold to the candidate box center in integer pixels; hold durationMs must
   * be 100..2000 ms, wait/stop must carry no target/duration. Returns
   * {ok:true,...} or {ok:false,reason} (stale-frame, context-changed,
   * budget-exhausted, invalid-*, unknown-target); never throws and never touches
   * the device. Side effect: consumes the gate before any check, so a rejected
   * proposal cannot be replayed on the same observation.
   */
  return function validate(raw,{nowMs,currentSceneToken,currentFrameId,remainingBudget,foregroundVerified}={}) {
    if (used) return invalid('frame-already-consumed');
    // Consume even rejected model output: retries require a new observation.
    used=true;
    if (!finite(nowMs) || nowMs<frame.capturedAtMs || nowMs-frame.capturedAtMs>maxAgeMs) return invalid('stale-frame');
    if (currentSceneToken!==frame.sceneToken || currentFrameId!==frame.id || foregroundVerified!==true)
      return invalid('context-changed');
    if (!Number.isSafeInteger(remainingBudget) || remainingBudget<1 || remainingBudget>budget) return invalid('budget-exhausted');
    let p;try {p=typeof raw==='string'?JSON.parse(raw):raw;}catch{return invalid('invalid-json');}
    if (!keysExactly(p,['frameId','action'],['targetId','durationMs','reason']) || p.frameId!==frame.id ||
        !allowedActions.includes(p.action) || (p.reason!==undefined && (typeof p.reason!=='string' || p.reason.length>160)))
      return invalid('invalid-proposal');
    if (p.action==='stop' || p.action==='wait') {
      if (p.targetId!==undefined || p.durationMs!==undefined) return invalid('invalid-proposal');
      return {ok:true,action:p.action};
    }
    if (!safeId(p.targetId)) return invalid('unknown-target');
    const target=copy.find(x=>x.id===p.targetId);
    if (!target) return invalid('unknown-target');
    if (p.action==='tap' && p.durationMs!==undefined) return invalid('invalid-duration');
    if (p.action==='hold' && (!Number.isSafeInteger(p.durationMs) || p.durationMs<100 || p.durationMs>2000))
      return invalid('invalid-duration');
    return {ok:true,action:p.action,targetId:target.id,point:{x:target.box.x+Math.floor(target.box.w/2),
      y:target.box.y+Math.floor(target.box.h/2)}, ...(p.action==='hold'?{durationMs:p.durationMs}:{})};
  };
}
