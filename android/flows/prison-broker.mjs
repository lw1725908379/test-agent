/**
 * Tattoo-broker (prison) interaction flow. Layer: flows, driven by specs with
 * a bound `device` and caller-supplied evidence `record` callbacks. I/O and
 * side effects: read-only native hierarchy + visual samples, and — only after
 * same-run binding rechecks — one ADB `input touchscreen tap` per attempt.
 * No story-state oracle is mutated here and no dialogue choice is advanced.
 * Anything that cannot prove fresh account/connection/scene/reach binding
 * fails closed before a tap.
 */
import {performance} from 'node:perf_hooks';
import { boxesClose, containsBox, matchAction, readNativeHierarchy } from '../device/native-ui.mjs';
import { readVisualSample } from '../tools/visual-sidecar.mjs';
import { brokerRectVisible } from '../device/broker-ui.mjs';
import { checkPrisonTransition, isPrisonStart, validateStoryState } from './story-state.mjs';

const brokerName = /(?:The Broker|Tattoo Broker|Brand Broker|Kolschik|烙印经纪人|烙印經紀人)/i;
const broker = { reference:brokerName, exact:new RegExp(`^${brokerName.source}$`, 'i') };
// core/data/talks.json KOLSCHIK_TALK.firstTalk.player and common locale tables.
const replyText = /(?:行吧|Alright|Baiklah|เอาเถอะ)[.…]{0,6}/i;
const firstReply = {reference:replyText,exact:new RegExp(`^${replyText.source}$`,'i')};

// A2 is a UI observation. This deliberately never supplies a story-state oracle.
/**
 * Observe the broker UI surface from one native hierarchy and one visual sample.
 * `readTree`/`readVisual` are injectable for offline tests. Returns a report
 * whose `phase` is one of geometry-unverified, not-observed, ambiguous-entry,
 * image-entry-unconfirmed, entry-changed, entry-ready (with tappable `box`) or
 * first-dialogue-visible. Requires landscape geometry and a single unchanged
 * actionable App button confirmed by OCR; no touch and no state mutation.
 */
export async function readBrokerSurface(device, { readTree = readNativeHierarchy, readVisual = readVisualSample } = {}) {
  const tree = await readTree(device);
  const candidate = matchAction(tree, broker);
  const visual = await readVisual(device);
  const { width, height, knownLabels } = visual;
  const frame = {x:0, y:0, w:width, h:height};
  const report = { targetId:'tattooist', width, height, rotation:tree?.rotation ?? null,
    appNodes:candidate.appNodes, nameLabels:candidate.nameLabels, choices:candidate.choices,
    captureMs:visual.captureMs, ocrMs:visual.ocrMs, phase:'not-observed' };
  if (!tree || width <= height) return { ...report, phase:'geometry-unverified' };

  // The first prison dialogue has one `speak` action; it opens a dialogue
  // directly (shop.ts / worldOption.ts), so waiting for a second button is wrong.
  const speaker = knownLabels.find(r => r.tag === 'broker-label' && r.region === 'full' && r.y >= height * 0.70);
  const line = knownLabels.find(r => r.tag === 'broker-dialogue-line' && r.region === 'full' &&
    speaker && r.y >= speaker.y + speaker.h);
  if (!candidate.choices && candidate.nameLabels && speaker && line) {
    const reply=matchAction(tree,firstReply);
    const box=containsBox(frame,reply.box)?reply.box:null;
    const hit=knownLabels.some(r => r.tag === 'broker-first-reply' && r.region === 'full' && containsBox(box,r));
    const firstReplyUi={phase:reply.choices>1?'ambiguous':!box?'not-observed':hit?'tree-and-image':'tree-only'};
    if(box) firstReplyUi.box=box;
    return { ...report, phase:'first-dialogue-visible', speaker, line, firstReply:firstReplyUi };
  }

  if (candidate.choices > 1) return { ...report, phase:'ambiguous-entry' };
  if (!containsBox(frame, candidate.box)) return report;
  const label = knownLabels.find(r => ['broker-label','broker-reference'].includes(r.tag) &&
    r.region === 'action-rail' && containsBox(candidate.box, r));
  if (!label) return { ...report, phase:'image-entry-unconfirmed' };

  const secondTree = await readTree(device);
  const second = matchAction(secondTree, broker);
  if (!secondTree || tree.rotation !== secondTree.rotation || !containsBox(frame, second.box) ||
      !boxesClose(candidate.box, second.box, 10) || !containsBox(second.box, label))
    return { ...report, phase:'entry-changed' };
  return { ...report, phase:'entry-ready', box:second.box, label };
}

// Requires a supported reader which has already verified freshness, account,
// and the actual phone connection. No provider in the installed APK yet.
/**
 * Open the first broker dialogue using a live prison session reader.
 * `readCurrentSession` must supply test env, verified device/account/scene
 * association, a connectionId/sceneInstance, zeroed prison `state` and
 * `reach.tattooist==='reachable'`; `record` receives evidence stages. Re-reads
 * the session immediately before the tap and rechecks surface after, failing
 * closed on any binding change. Returns {status,touchRequests} with status
 * already-open, entry-unavailable, opened or touch-result-unverified. The tap
 * goes through `device.run` and is the only write; caller owns the device.
 */
export async function openFirstBrokerDialogue({device, readCurrentSession, record, readSurface = readBrokerSurface}) {
  if (typeof readCurrentSession !== 'function') throw new Error('oracle-invalid: live session reader required');
  if (typeof record !== 'function') throw new Error('broker-evidence-required');
  /**
   * Re-read the live session and fail closed unless it is a fresh, verified,
   * reachable prison start. Returns the {connectionId,sceneInstance} binding
   * used to detect a scene change across the tap; throws `oracle-invalid` or
   * `data-precondition` on any missing/incorrect binding, never a tap.
   */
  async function readStart() {
    const session = await readCurrentSession();
    if (!session || session.environment !== 'test' || session.deviceAccountAssociation !== 'verified' ||
        session.sceneOwnership !== 'verified' || typeof session.connectionId !== 'string' || !session.connectionId ||
        typeof session.sceneInstance !== 'string' || !session.sceneInstance)
      throw new Error('oracle-invalid: live prison session binding unavailable');
    if (!isPrisonStart(session.state)) throw new Error('data-precondition: not at the prison start');
    if (session.reach?.tattooist !== 'reachable') throw new Error('oracle-invalid: live target reach unavailable');
    return { connectionId:session.connectionId, sceneInstance:session.sceneInstance };
  }
  const first = await readStart();
  const before = await readSurface(device);
  await record({stage:'before-broker-open', surface:before});
  if (before.phase === 'first-dialogue-visible') return { status:'already-open', touchRequests:0 };
  if (before.phase !== 'entry-ready') return { status:'entry-unavailable', touchRequests:0 };
  const last = await readStart();
  if (last.connectionId !== first.connectionId || last.sceneInstance !== first.sceneInstance)
    throw new Error('oracle-invalid: prison session changed before touch');
  await device.verify();
  const {x, y, w, h} = before.box;
  const tap = {x:Math.round(x+w/2), y:Math.round(y+h/2)};
  await record({stage:'broker-tap-requested', ...tap});
  await device.run(['shell','input','touchscreen','tap',String(tap.x),String(tap.y)]);
  for (let sample=1; sample<=3; sample++) {
    const surface = await readSurface(device);
    await record({stage:'after-broker-open', sample, surface});
    if (surface.phase === 'first-dialogue-visible') return { status:'opened', touchRequests:1 };
  }
  return { status:'touch-result-unverified', touchRequests:1 };
}

// User-directed NPC dialogue attempt when the live QA story oracle is absent.
// This still requires same-run test/account/scene/reach binding and a visually
// confirmed actionable broker target; it never advances dialogue choices.
/**
 * Open the broker dialogue from a live target reader when no story oracle is
 * available. `readCurrentTarget` must report test env, verified bindings, a
 * connectionId/sceneInstance, `targetId==='tattooist'` and `reach==='reachable'`;
 * `record` receives evidence stages. Rechecks binding before and after the tap,
 * failing closed on any change. Returns {status,touchRequests} in the same
 * status set as openFirstBrokerDialogue. One ADB tap is the only write; no
 * dialogue choice is selected and the caller owns the device lifecycle.
 */
export async function openBrokerDialogueAtReach({device, readCurrentTarget, record, readSurface = readBrokerSurface}={}) {
  if(typeof readCurrentTarget!=='function')throw new Error('oracle-invalid: live target reader required');
  if(typeof record!=='function')throw new Error('broker-evidence-required');
  /**
   * Re-read the live target and fail closed unless it is a verified, reachable
   * broker in the current scene. Returns the {connectionId,sceneInstance}
   * binding used to detect a scene swap around the tap; throws `oracle-invalid`
   * on any missing/mismatched field, before any touch.
   */
  const readBinding=async()=>{
    const x=await readCurrentTarget();
    if(!x||x.environment!=='test'||x.deviceAccountAssociation!=='verified'||x.sceneOwnership!=='verified'||
       typeof x.connectionId!=='string'||!x.connectionId||typeof x.sceneInstance!=='string'||!x.sceneInstance||
       x.targetId!=='tattooist'||x.reach!=='reachable')
      throw new Error('oracle-invalid: live broker reach unavailable');
    return {connectionId:x.connectionId,sceneInstance:x.sceneInstance};
  };
  const first=await readBinding();
  const before=await readSurface(device);
  await record({stage:'before-broker-open',surface:before});
  if(before.phase==='first-dialogue-visible')return {status:'already-open',touchRequests:0};
  if(before.phase!=='entry-ready')return {status:'entry-unavailable',touchRequests:0};
  const last=await readBinding();
  if(last.connectionId!==first.connectionId||last.sceneInstance!==first.sceneInstance)
    throw new Error('oracle-invalid: broker scene changed before tap');
  await device.verify();
  const {x,y,w,h}=before.box,tap={x:Math.round(x+w/2),y:Math.round(y+h/2)};
  await record({stage:'broker-tap-requested',...tap});
  await device.run(['shell','input','touchscreen','tap',String(tap.x),String(tap.y)]);
  for(let sample=1;sample<=3;sample++){
    const now=await readBinding();
    if(now.connectionId!==first.connectionId||now.sceneInstance!==first.sceneInstance)
      throw new Error('oracle-invalid: broker scene changed after tap');
    const surface=await readSurface(device);
    await record({stage:'after-broker-open',sample,surface});
    if(surface.phase==='first-dialogue-visible')return {status:'opened',touchRequests:1};
  }
  return {status:'touch-result-unverified',touchRequests:1};
}

// ---------------------------------------------------------------------------
// ROW-012 first-dialogue state machine (dependency-injected) and reusable
// ROW-013 reply interface. All readers/touch/clock/record are injected; this
// module never writes guide/yaw/internal game state, never calls outcome/GM,
// and never retries a tap. Mobile source anchors:
//   core/data/talks.json KOLSCHIK_TALK.firstTalk.player = "行吧……"
//   core/systems/talks.ts:71 kol_quest -> stageOutcome kol 0->1; :97 first talk
//   core/systems/shop.ts:777-805 tattooist menu speak -> openPanel(dialogue)
//   ui-mobile/panels/dialogue.ts:235-254 answer click -> talk.outcome; close
//   ui-components/mobile/social/dialogue-choice-view/index.ts:253-412 DOM
//   platform/qaReadonlyDiag.ts:374-596 /__qa/ui dialogue/hud projection
// ---------------------------------------------------------------------------

/** Exact localized labels for the broker's speak entry option (source id "speak"). */
export const BROKER_SPEAK_LABELS = Object.freeze(['交谈', 'Speak', 'Bicara', 'พูดคุย']);
/** Exact localized labels for the tattooist speaker/title. */
export const BROKER_TITLE_LABELS = Object.freeze(['烙印经纪人', 'The Broker', 'Broker', 'Sang Makelar', 'นายหน้ารอยสัก']);
/** Exact localized first-answer labels derived from talks.json:firstTalk.player + i18n. */
export const BROKER_FIRST_ANSWER_LABELS = Object.freeze(['行吧……', 'Alright...', 'Baiklah...', 'เอาเถอะ...']);

/** Frozen ROW-012 first-talk contract; later ROW-013 reply passes its own contract. */
export const BROKER_TALK_CONTRACT = Object.freeze({
  stage: 'talk',
  expectedOutcome: 'kol_quest',
  expectedAnswerKey: '行吧……',
  expectedAnswerSource: 'game/src/core/data/talks.json KOLSCHIK_TALK.firstTalk.player "行吧……" + product i18n common translations',
  expectedAnswerLabels: BROKER_FIRST_ANSWER_LABELS,
  requiredGuideDone: Object.freeze(['prison_talk']),
  precondition: state => {
    try { return isPrisonStart(state); } catch { return false; }
  },
  transition: (before, after) => {
    try { return checkPrisonTransition('talk', before, after); }
    catch { return {atRequiredStage:false, hard:{}, satisfied:false, error:true}; }
  },
});
/** Named dialogue contracts for reuse by later ROW-013 reply flows. */
export const BROKER_DIALOGUE_CONTRACTS = Object.freeze({talk: BROKER_TALK_CONTRACT});

/** Tunable budgets for the dialogue state machine (all bounded/validated). */
export const BROKER_DIALOGUE_DEFAULTS = Object.freeze({
  maxUiAgeMs: 2000,
  maxStoryAgeMs: 5000,
  entryTimeoutMs: 3000,
  dialogueOpenTimeoutMs: 5000,
  answerReadyTimeoutMs: 15000,
  outcomeTimeoutMs: 8000,
  pollMs: 120,
  maxIterations: 240,
  controlTolerancePx: 6,
  tapTimeoutMs: 4000,
  releaseTimeoutMs: 1200,
  maxTaps: 2,
  maxInterfaceActions: 4,
  maxDialogueSteps: 4,
  sameShapeSettleMs: 2200,
  taskSyncGraceMs: 900,
});

const normLabel = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const reasonKebab = value => String(value ?? '').replace(/[^a-z0-9-]/gi, '-').replace(/^-+|-+$/g, '').toLowerCase();
const FRAMEWORK_REASON = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/;

/** Internal control-flow error carrying the state-machine status/reason/detail. */
class BrokerStop extends Error {
  constructor(status, reason, detail = null) {
    super(reason);
    this.name = 'BrokerStop';
    this.status = status;
    this.reason = reason;
    this.detail = detail;
  }
}

/** Throw a BrokerStop with a framework-kind reason code. */
function stopBroker(status, reason, detail = null) {
  throw new BrokerStop(status, reason, detail);
}

/** Throw when the caller-provided AbortSignal is already aborted. */
function throwIfAborted(signal) {
  if (signal?.aborted) throw new Error('env-block: broker-dialogue-cancelled');
}

/** Abortable default sleep; timer/listener always detached on settle. */
function abortableWait(ms, signal) {
  if (signal?.aborted) return Promise.reject(new Error('env-block: broker-dialogue-cancelled'));
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new Error('env-block: broker-dialogue-cancelled')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

/** Bound a promise with a real timer; always clears the timer. */
function boundedWait(promise, ms, reason) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(reason)), Math.max(1, ms));
    Promise.resolve(promise).then(value => finish(resolve, value), error => finish(reject, error));
  });
}

/**
 * Validate one normalized UI snapshot for identity/freshness: positive
 * advancing sampleSeq, finite monotonic sample clock/age bound, matching scene
 * token binding, landscape viewport and verified display mapping. Pure.
 */
export function validateBrokerUiSnapshot(snapshot, {
  binding = null, nowMs = null, lastSeq = 0, maxUiAgeMs = BROKER_DIALOGUE_DEFAULTS.maxUiAgeMs,
} = {}) {
  const reasons = [];
  if (!snapshot || snapshot.ok !== true) reasons.push('ui-unavailable');
  else {
    if (!Number.isSafeInteger(snapshot.sampleSeq) || snapshot.sampleSeq < 1 || snapshot.sampleSeq <= lastSeq)
      reasons.push('sample-seq-not-advanced');
    if (!Number.isFinite(snapshot.sampledAtMonoMs) || !Number.isFinite(snapshot.ageMsUpper) || snapshot.ageMsUpper < 0)
      reasons.push('sample-clock-invalid');
    else if (Number.isFinite(nowMs)) {
      const age = (nowMs - snapshot.sampledAtMonoMs) + snapshot.ageMsUpper;
      if (nowMs < snapshot.sampledAtMonoMs || age < 0 || age > maxUiAgeMs) reasons.push('sample-stale');
    }
    const actual = snapshot.binding?.sceneToken ?? snapshot.sceneToken ?? null;
    if (typeof actual !== 'string' || !/^[a-f0-9]{32}$/.test(actual)) reasons.push('scene-token-unverified');
    else if (binding?.sceneToken && actual !== binding.sceneToken) reasons.push('session-changed');
    if (!snapshot.viewport || !Number.isFinite(snapshot.viewport.widthPx) || !Number.isFinite(snapshot.viewport.heightPx) ||
        snapshot.viewport.widthPx <= snapshot.viewport.heightPx) reasons.push('viewport-unverified');
    if (!snapshot.displayMapping || snapshot.displayMapping.ok !== true || !snapshot.displayMapping.viewport)
      reasons.push('display-mapping-unverified');
    else if (snapshot.viewport && snapshot.displayMapping.viewport &&
        (Math.abs(snapshot.displayMapping.viewport.width - snapshot.viewport.widthPx) > 1 ||
         Math.abs(snapshot.displayMapping.viewport.height - snapshot.viewport.heightPx) > 1))
      reasons.push('display-viewport-mismatch');
  }
  return {ok: reasons.length === 0, reasons};
}

/**
 * Validate one normalized reach read consumed from the walk stage: arrived at
 * the stand, live reach reachable for tattooist, player stable and input
 * released, with same-session binding flags/scene token. Pure.
 */
export function evaluateBrokerReach(reach, {expectedTarget = 'tattooist', expectedSceneToken = null} = {}) {
  const reasons = [];
  const b = reach?.binding ?? {};
  if (!reach || reach.ok !== true) reasons.push('reach-read-failed');
  if (reach?.arrivedAtStand !== true || (reach?.walkStatus !== undefined && reach.walkStatus !== 'arrived-at-stand-point'))
    reasons.push('not-arrived-at-stand');
  if (reach?.liveReach !== 'reachable') reasons.push('live-reach-not-reachable');
  if (reach?.targetId !== expectedTarget) reasons.push('wrong-target');
  if (reach?.inputReleased !== true) reasons.push('input-not-released');
  if (reach?.playerStable !== true) reasons.push('player-not-stable');
  if (b.accountMatch !== true) reasons.push('account-mismatch');
  if (b.connectionStable !== true) reasons.push('connection-unstable');
  if (b.agentGenerationStable !== true) reasons.push('agent-generation-unstable');
  if (b.statusReady !== true) reasons.push('status-not-ready');
  if (typeof b.sceneToken !== 'string' || !/^[a-f0-9]{32}$/.test(b.sceneToken)) reasons.push('scene-token-unverified');
  if (expectedSceneToken && b.sceneToken !== expectedSceneToken) reasons.push('scene-changed');
  if (reasons.length === 0) return {ok: true, reasons: [], status: 'broker-reachable', reason: null};
  const bindingReasons = ['account-mismatch', 'connection-unstable', 'agent-generation-unstable', 'status-not-ready', 'scene-token-unverified', 'scene-changed'];
  const bindingIssue = reasons.some(r => bindingReasons.includes(r));
  return bindingIssue
    ? {ok: false, reasons, status: 'session-changed', reason: `oracle-invalid: broker-reach-${reasonKebab(reasons.find(r => bindingReasons.includes(r)))}`}
    : {ok: false, reasons, status: 'precondition-failed', reason: `data-precondition: broker-reach-${reasonKebab(reasons[0])}`};
}

/**
 * Evaluate live broker entry readiness from one normalized snapshot. QA HUD
 * semantics (menu id/title/speak option unblocked/unique) are primary; the DOM
 * supplement supplies mobile control state/geometry/occlusion. Disabled,
 * missing, ambiguous, obscured, wrong-target or coordinate-unverified cases
 * fail closed; only prompt/control render lag is marked retriable. Pure.
 */
export function evaluateBrokerEntry(snapshot, {expectedTarget = 'tattooist', allowInterfaceOnly = false, stateOnly = false} = {}) {
  if (!snapshot || snapshot.ok !== true) return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'oracle-invalid: broker-ui-unavailable'};
  if (Array.isArray(snapshot.conflicts) && snapshot.conflicts.length > 0)
    return {ok: false, status: 'oracle-invalid', retriable: false, reason: 'oracle-invalid: broker-ui-conflict', conflicts: [...snapshot.conflicts]};
  if (snapshot.dialogue?.open === true)
    return {ok: false, status: 'already-open', alreadyOpen: true, retriable: false,
      reason: 'data-precondition: broker-dialogue-already-open', speaker: snapshot.dialogue.speaker ?? null};
  if (snapshot.panelsOpen === true || snapshot.topPanel)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-ui-panel-open', topPanel: snapshot.topPanel ?? null};
  if (snapshot.sources?.qaUi !== true)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'oracle-invalid: broker-qa-ui-unverified'};
  if (!allowInterfaceOnly && snapshot.sources?.dom !== true)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'oracle-invalid: broker-entry-dom-unverified'};
  const menu = snapshot.hud?.menu ?? null;
  const expectedMenuId = `inter:${expectedTarget}`;
  if (!menu || typeof menu.id !== 'string' || !menu.id)
    return {ok: false, status: 'entry-unavailable', retriable: true, reason: 'data-precondition: broker-entry-prompt-unavailable'};
  if (menu.id !== expectedMenuId)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-wrong-target', menuId: menu.id};
  const targets = Array.isArray(snapshot.hud?.targets) ? snapshot.hud.targets : [];
  const matchingTargets = targets.filter(target => target?.id === expectedMenuId);
  if (matchingTargets.length > 1)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'needs-human: broker-entry-ambiguous', targetCount: matchingTargets.length};
  if (targets.length > 0 && matchingTargets.length === 0)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-target-missing'};
  const title = normLabel(menu.title);
  if (!stateOnly && (!title || !BROKER_TITLE_LABELS.includes(title)))
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-title-unverified', title};
  const options = Array.isArray(menu.options) ? menu.options : [];
  const speakOptions = options.filter(option => option?.id === 'speak');
  if (speakOptions.length === 0)
    return {ok: false, status: 'entry-unavailable', retriable: true, reason: 'data-precondition: broker-entry-speak-missing'};
  if (speakOptions.length > 1)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'needs-human: broker-entry-ambiguous', speakCount: speakOptions.length};
  const speak = speakOptions[0];
  if (speak.blocked) return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-speak-disabled', blocked: speak.blocked};
  if (!stateOnly && !BROKER_SPEAK_LABELS.includes(normLabel(speak.text)))
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-speak-text-unverified', text: normLabel(speak.text)};
  const enabledOptions = options.filter(option => !option?.blocked);
  if (enabledOptions.length !== 1)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'needs-human: broker-entry-ambiguous', enabledOptionCount: enabledOptions.length};
  if (allowInterfaceOnly) {
    return {
      ok: true, status: 'entry-ready', retriable: false, reason: null,
      candidate: {
        targetId: expectedTarget, menuId: expectedMenuId, optionId: 'speak',
        title, optionText: normLabel(speak.text), rect: null, source: 'qa-interface',
      },
    };
  }
  const controls = Array.isArray(snapshot.entryControls) ? snapshot.entryControls : [];
  const candidates = controls.filter(control => control?.menuId === expectedMenuId && control?.optionId === 'speak');
  if (candidates.length === 0)
    return {ok: false, status: 'entry-unavailable', retriable: true, reason: 'data-precondition: broker-entry-control-missing'};
  if (candidates.length > 1)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'needs-human: broker-entry-ambiguous', controlCount: candidates.length};
  const control = candidates[0];
  if (control.state !== 'use' || control.disabled === true || control.clickable !== true)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-speak-disabled', state: control.state ?? null};
  if (control.visible !== true)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-control-unverifiable', visible: false};
  if (control.obscured === true)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-obscured'};
  if (control.obscured !== false)
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-control-unverifiable', obscured: control.obscured ?? null};
  if (!control.rect || !brokerRectVisible(control.rect, snapshot.viewport))
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-control-unverifiable'};
  const controlText = normLabel(control.text);
  const ariaText = normLabel(control.ariaLabel);
  if (!stateOnly && (!BROKER_SPEAK_LABELS.some(label => controlText.includes(label) || ariaText.includes(label)) ||
      !BROKER_TITLE_LABELS.some(label => ariaText.includes(label) || controlText.includes(label))))
    return {ok: false, status: 'entry-unavailable', retriable: false, reason: 'data-precondition: broker-entry-control-text-unverified'};
  return {
    ok: true, status: 'entry-ready', retriable: false, reason: null,
    candidate: {
      targetId: expectedTarget, menuId: expectedMenuId, optionId: 'speak',
      title, optionText: normLabel(speak.text), rect: {...control.rect}, source: 'qa+dom',
    },
  };
}

/** True when two entry candidates describe the same control within tolerance. */
export function sameBrokerEntryCandidate(first, second, tolerancePx = BROKER_DIALOGUE_DEFAULTS.controlTolerancePx) {
  if (!first || !second) return false;
  if (first.menuId !== second.menuId || first.optionId !== second.optionId || first.title !== second.title ||
      first.optionText !== second.optionText) return false;
  const a = first.rect, b = second.rect;
  if (!a && !b) return true;
  if (!a || !b) return false;
  return Math.abs(a.devCx - b.devCx) <= tolerancePx && Math.abs(a.devCy - b.devCy) <= tolerancePx &&
    Math.abs(a.w - b.w) <= tolerancePx && Math.abs(a.h - b.h) <= tolerancePx;
}

/** Summarize a validated UI snapshot's closed/open dialogue state for evidence. */
export function summarizeBrokerDialogueUi(snapshot) {
  const d = snapshot?.dialogue ?? null;
  if (!d) return {open: false, speaker: null, lineLength: 0, typing: false, optionsVisible: false, answerCount: 0, conflicts: snapshot?.conflicts ?? []};
  return {
    open: d.open === true,
    speaker: d.speaker ?? null,
    line: normLabel(d.line).slice(0, 160),
    lineLength: normLabel(d.line).length,
    typing: d.typing === true,
    optionsVisible: d.optionsVisible === true,
    answerCount: Array.isArray(d.answers) ? d.answers.length : 0,
    answers: Array.isArray(d.answers) ? d.answers.slice(0, 8).map(a => ({index: a.index, id: a.id, text: a.text, disabled: a.disabled === true, locked: a.locked === true, visible: a.visible === true})) : [],
    sources: d.sources ?? null,
    conflicts: snapshot?.conflicts ?? [],
  };
}

/**
 * Evaluate whether the broker dialogue is open for the expected speaker.
 * Returns retriable not-open/empty states and verifies line/typing evidence. Pure.
 */
export function evaluateBrokerDialogueOpen(snapshot, {expectedSpeakerLabels = BROKER_TITLE_LABELS, stateOnly = false} = {}) {
  if (!snapshot || snapshot.ok !== true) return {ok: false, status: 'unavailable', retriable: true, reason: 'oracle-invalid: broker-ui-unavailable'};
  const dialogueConflicts = (snapshot.conflicts ?? []).filter(c => ['dialogue-open-mismatch', 'dialogue-speaker-mismatch', 'viewport-mismatch', 'display-mapping-viewport-mismatch', 'dom-observation-invalid'].includes(c));
  if (dialogueConflicts.length) return {ok: false, status: 'conflict', retriable: true, reason: 'oracle-invalid: broker-ui-conflict', conflicts: dialogueConflicts};
  const d = snapshot.dialogue;
  if (!d || d.open !== true) return {ok: false, status: 'not-open', retriable: true, reason: 'dialogue-not-open'};
  const speaker = normLabel(d.speaker);
  if (!stateOnly && (!speaker || !expectedSpeakerLabels.includes(speaker)))
    return {ok: false, status: 'wrong-speaker', retriable: false, reason: 'data-precondition: broker-dialogue-speaker-unverified', speaker};
  const hasLine = normLabel(d.line).length > 0;
  const hasState = d.optionsVisible === true || (Array.isArray(d.answers) && d.answers.length > 0);
  if (!hasLine && d.typing !== true && !hasState)
    return {ok: false, status: 'empty', retriable: true, reason: 'dialogue-line-empty'};
  return {ok: true, status: 'dialogue-open', speaker, typing: d.typing === true, optionsVisible: d.optionsVisible === true};
}

/**
 * Evaluate the first-dialogue answer list after typing settles. Requires both
 * QA semantics and the DOM supplement, visible options, a unique exact match
 * against the contract labels, and enabled/clickable/unobscured/in-viewport
 * geometry. Typing/conflict/visibility lag is retriable; ambiguity, missing
 * expected label, disabled/locked/obscured/unverifiable are terminal. Pure.
 */
export function evaluateDialogueAnswerSelection(snapshot, {expectedLabels = BROKER_FIRST_ANSWER_LABELS, allowInterfaceOnly = false, answerPolicy = null} = {}) {
  if (!snapshot || snapshot.ok !== true) return {ok: false, status: 'unavailable', retriable: true, reason: 'oracle-invalid: broker-ui-unavailable'};
  const d = snapshot.dialogue;
  if (!d || d.open !== true) return {ok: false, status: 'closed', retriable: false, reason: 'data-precondition: dialogue-closed-before-answer'};
  const conflictList = (snapshot.conflicts ?? []).filter(c => [
    'dialogue-open-mismatch', 'dialogue-speaker-mismatch', 'dialogue-options-visibility-mismatch',
    'answer-list-mismatch', 'answer-semantics-mismatch', 'answer-coordinate-mismatch',
    'viewport-mismatch', 'display-mapping-viewport-mismatch', 'dom-observation-invalid',
  ].includes(c));
  if (conflictList.length) return {ok: false, status: 'conflict', retriable: true, reason: 'oracle-invalid: broker-ui-conflict', conflicts: conflictList};
  if (snapshot.sources?.qaUi !== true) return {ok: false, status: 'qa-unverified', retriable: false, reason: 'oracle-invalid: broker-qa-ui-unverified'};
  if (!allowInterfaceOnly && snapshot.sources?.dom !== true)
    return {ok: false, status: 'dom-unverified', retriable: false, reason: 'oracle-invalid: answer-dom-supplement-missing'};
  // Interface mode trusts QA optionsVisible (DOM data-typing supplement is not required; QA typing is unreliable).
  const typing = allowInterfaceOnly ? d.optionsVisible !== true : (d.typing === true || d.optionsVisible !== true);
  if (typing) return {ok: false, status: 'typing', retriable: true, reason: 'answer-not-visible', typing: true};
  const answers = Array.isArray(d.answers) ? d.answers : [];
  const visible = answers.filter(answer => answer?.visible === true && answer?.rect && brokerRectVisible(answer.rect, snapshot.viewport));
  if (answerPolicy !== null) {
    // State-only selection: ignore label text entirely; pick by structural state
    // (visible geometry + enabled/locked/disabled + index order). Text is info.
    if (answerPolicy !== 'first-enabled')
      return {ok: false, status: 'invalid-policy', retriable: false, reason: 'env-block: broker-answer-policy-invalid'};
    if (visible.length === 0) return {ok: false, status: 'options-not-visible', retriable: true, reason: 'answer-not-visible', typing: false};
    const enabled = visible
      .filter(answer => answer.disabled !== true && answer.locked !== true && answer.obscured !== true &&
        (allowInterfaceOnly || (answer.clickable === true && answer.obscured === false)))
      .sort((a, b) => a.index - b.index);
    if (enabled.length === 0)
      return {ok: false, status: 'answer-disabled', retriable: false, reason: 'data-precondition: answer-disabled-or-locked',
        visibleAnswers: visible.length, totalAnswers: answers.length};
    const answer = enabled[0];
    return {
      ok: true, status: 'answer-ready', retriable: false, reason: null, policy: answerPolicy,
      candidate: {index: answer.index, id: answer.id, text: normLabel(answer.text), rect: {...answer.rect}, source: 'qa-interface'},
      visibleAnswers: visible.length, totalAnswers: answers.length,
    };
  }
  const typedAnswers = answers.filter(answer => expectedLabels.includes(normLabel(answer?.text)));
  if (typedAnswers.length === 0) {
    if (visible.length === 0) return {ok: false, status: 'options-not-visible', retriable: true, reason: 'answer-not-visible', typing: false};
    return {ok: false, status: 'answer-missing', retriable: false, reason: 'data-precondition: expected-answer-not-found',
      visibleAnswers: visible.slice(0, 8).map(answer => normLabel(answer.text))};
  }
  if (typedAnswers.length > 1) {
    return {ok: false, status: 'ambiguous', retriable: false, reason: 'needs-human: answer-ambiguous',
      matchedCount: typedAnswers.length, matchedLabels: typedAnswers.slice(0, 4).map(answer => normLabel(answer.text))};
  }
  const answer = typedAnswers[0];
  if (answer.disabled === true || answer.locked === true)
    return {ok: false, status: 'answer-disabled', retriable: false, reason: 'data-precondition: answer-disabled-or-locked'};
  if (allowInterfaceOnly) {
    const rect = answer.rect && brokerRectVisible(answer.rect, snapshot.viewport) ? {...answer.rect} : null;
    return {
      ok: true, status: 'answer-ready', retriable: false, reason: null,
      candidate: {index: answer.index, id: answer.id, text: normLabel(answer.text), rect, source: 'qa-interface'},
      visibleAnswers: visible.length, totalAnswers: answers.length,
    };
  }
  if (answer.visible !== true || !answer.rect || !brokerRectVisible(answer.rect, snapshot.viewport))
    return {ok: false, status: 'answer-unverifiable', retriable: false, reason: 'data-precondition: answer-control-unverifiable'};
  if (answer.clickable !== true)
    return {ok: false, status: 'answer-not-clickable', retriable: false, reason: 'data-precondition: answer-not-clickable'};
  if (answer.obscured === true)
    return {ok: false, status: 'answer-obscured', retriable: false, reason: 'data-precondition: answer-obscured'};
  if (answer.obscured !== false)
    return {ok: false, status: 'answer-unverifiable', retriable: false, reason: 'data-precondition: answer-obscured-unverified'};
  return {
    ok: true, status: 'answer-ready', retriable: false, reason: null,
    candidate: {
      index: answer.index, id: answer.id, text: normLabel(answer.text), rect: {...answer.rect}, source: 'qa+dom',
    },
    visibleAnswers: visible.length, totalAnswers: answers.length,
  };
}

/** True when two answer candidates describe the same control within tolerance. */
export function sameBrokerAnswerCandidate(first, second, tolerancePx = BROKER_DIALOGUE_DEFAULTS.controlTolerancePx, {compareText = true} = {}) {
  if (!first || !second) return false;
  if (first.index !== second.index || first.id !== second.id || (compareText && first.text !== second.text)) return false;
  const a = first.rect, b = second.rect;
  if (!a && !b) return true;
  if (!a || !b) return false;
  return Math.abs(a.devCx - b.devCx) <= tolerancePx && Math.abs(a.devCy - b.devCy) <= tolerancePx &&
    Math.abs(a.w - b.w) <= tolerancePx && Math.abs(a.h - b.h) <= tolerancePx;
}

/**
 * Validate one QA story snapshot for dialogue preconditions/outcomes: usable
 * snapshots must have valid story state, complete same-session binding flags,
 * matching scene token, bounded output age and (when supplied) monotonic
 * afterMonoMs. Unusable snapshots are returned as `{ok:false, usable:false...}`
 * without zero-filling; a scene-token mismatch is a fatal session change. Pure.
 */
export function evaluateBrokerStorySnapshot(story, {binding = null, maxStoryAgeMs = BROKER_DIALOGUE_DEFAULTS.maxStoryAgeMs, lastAfterMonoMs = null} = {}) {
  if (!story || story.usable !== true) {
    const sceneToken = typeof story?.sceneToken === 'string' ? story.sceneToken : null;
    if (sceneToken && binding?.sceneToken && sceneToken !== binding.sceneToken)
      return {ok: false, usable: false, fatal: true, status: 'session-changed', reason: 'oracle-invalid: broker-session-changed', sceneToken};
    return {ok: false, usable: false, fatal: false, reason: typeof story?.reason === 'string' ? story.reason : 'oracle-invalid: story-unavailable',
      blockers: Array.isArray(story?.blockers) ? [...story.blockers] : [], sceneToken};
  }
  const bindingFlags = ['accountMatch', 'connectionStable', 'agentGenerationStable', 'actorStable', 'sceneStable', 'statusReady'];
  if (!story.binding || bindingFlags.some(key => story.binding[key] !== true))
    return {ok: false, usable: false, fatal: true, status: 'oracle-invalid', reason: 'oracle-invalid: broker-story-binding-unverified'};
  if (!binding?.sceneToken || story.sceneToken !== binding.sceneToken)
    return {ok: false, usable: false, fatal: true, status: 'session-changed', reason: 'oracle-invalid: broker-session-changed'};
  let state;
  try { state = validateStoryState(story.state); }
  catch { return {ok: false, usable: false, fatal: true, status: 'oracle-invalid', reason: 'oracle-invalid: broker-story-state-incomplete'}; }
  const afterMonoMs = story.clock?.afterMonoMs;
  const outputAgeUpperMs = story.clock?.outputAgeUpperMs;
  if (!Number.isFinite(afterMonoMs) || !Number.isFinite(outputAgeUpperMs) || outputAgeUpperMs < 0 || outputAgeUpperMs > maxStoryAgeMs)
    return {ok: false, usable: false, fatal: true, status: 'oracle-invalid', reason: 'oracle-invalid: broker-story-stale'};
  if (Number.isFinite(lastAfterMonoMs) && afterMonoMs <= lastAfterMonoMs)
    return {ok: false, usable: false, fatal: true, status: 'oracle-invalid', reason: 'oracle-invalid: broker-story-sample-replayed'};
  return {ok: true, usable: true, state, sceneToken: story.sceneToken, clock: story.clock, afterMonoMs};
}

/**
 * Run one broker dialogue turn (ROW-012 first talk by default; later ROW-013
 * reply can pass its own contract/labels/precondition/transition). All side
 * effects are injected: `readReach`, `readUi`, `readStory`, `touch.tap`,
 * optional `touch.release`, `clock`, `sleep`, `record`, `onState`, `signal`.
 * Exactly one tap may open the dialogue and one tap may choose the unique
 * expected answer; there is no automatic retry, no outcome/GM/inner-state
 * write, no coordinate guess and no facing write. Returns a structured result
 * with state history, receipts, before/after story and cleanup evidence.
 */
export async function runBrokerDialogueTurn({
  contract = BROKER_TALK_CONTRACT,
  readReach, readUi, readStory, readTaskState = null, touch, overlay = null,
  clock = () => performance.now(),
  sleep = abortableWait,
  record = async () => {},
  onState = null,
  signal = null,
  options = {},
} = {}) {
  const stateOnly = contract?.stateOnly === true;
  const labelModeValid = Array.isArray(contract?.expectedAnswerLabels) && typeof contract?.precondition === 'function' &&
    typeof contract?.transition === 'function' && Array.isArray(contract?.requiredGuideDone);
  if (!contract || typeof contract.stage !== 'string' || !/^[a-z][a-z0-9-]{1,63}$/.test(contract.stage) ||
      (!stateOnly && !labelModeValid))
    throw new Error('env-block: broker-dialogue-contract-invalid');
  const interfaceMode = overlay !== null && overlay !== undefined;
  if (typeof readReach !== 'function' || typeof readUi !== 'function' ||
      (!stateOnly && typeof readStory !== 'function') ||
      typeof clock !== 'function' || typeof sleep !== 'function' ||
      typeof record !== 'function' || (onState !== null && typeof onState !== 'function'))
    throw new Error('env-block: broker-dialogue-arguments-invalid');
  if (interfaceMode && (typeof overlay !== 'object' || typeof overlay.act !== 'function'))
    throw new Error('env-block: broker-dialogue-arguments-invalid');
  const answerPolicy = stateOnly ? (contract.answerPolicy ?? 'first-enabled') : null;
  if (stateOnly && answerPolicy !== 'first-enabled')
    throw new Error('env-block: broker-dialogue-contract-invalid');
  const stopWhen = stateOnly ? (contract.stopWhen ?? 'either') : null;
  if (stateOnly && !['task-state-advanced', 'dialogue-closed', 'either'].includes(stopWhen))
    throw new Error('env-block: broker-dialogue-contract-invalid');
  const requireTaskAdvance = stateOnly
    ? (typeof contract.requireTaskAdvance === 'boolean' ? contract.requireTaskAdvance : stopWhen === 'task-state-advanced')
    : false;
  if (stateOnly && typeof readTaskState !== 'function')
    throw new Error('env-block: broker-dialogue-arguments-invalid');
  const answerAction = stateOnly
    ? 'tap'
    : (interfaceMode ? (contract.answerAction ?? (typeof contract.expectedOutcome === 'string' ? 'interface' : 'tap')) : 'tap');
  if (!['tap', 'interface'].includes(answerAction)) throw new Error('env-block: broker-dialogue-contract-invalid');
  if (answerAction === 'interface' && (typeof contract.expectedOutcome !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(contract.expectedOutcome)))
    throw new Error('env-block: broker-dialogue-contract-invalid');
  if (answerAction === 'tap' && typeof touch?.tap !== 'function')
    throw new Error('env-block: broker-dialogue-arguments-invalid');
  const opts = {...BROKER_DIALOGUE_DEFAULTS, ...options};
  const numericKeys = ['maxUiAgeMs', 'maxStoryAgeMs', 'entryTimeoutMs', 'dialogueOpenTimeoutMs', 'answerReadyTimeoutMs',
    'outcomeTimeoutMs', 'pollMs', 'maxIterations', 'controlTolerancePx', 'tapTimeoutMs', 'releaseTimeoutMs', 'maxTaps', 'maxInterfaceActions',
    'maxDialogueSteps', 'sameShapeSettleMs', 'taskSyncGraceMs'];
  if (numericKeys.some(key => !Number.isFinite(opts[key]) || opts[key] <= 0) || !Number.isSafeInteger(opts.maxIterations) ||
      !Number.isSafeInteger(opts.maxTaps) || opts.maxTaps < 1 || opts.maxTaps > 2 ||
      !Number.isSafeInteger(opts.maxInterfaceActions) || opts.maxInterfaceActions < 1 || opts.maxInterfaceActions > 8 ||
      !Number.isSafeInteger(opts.maxDialogueSteps) || opts.maxDialogueSteps < 1 || opts.maxDialogueSteps > 8)
    throw new Error('env-block: broker-dialogue-options-invalid');
  const maxTapsBudget = stateOnly ? Math.max(2, opts.maxDialogueSteps) : opts.maxTaps;

  const result = {
    schemaVersion: 1,
    stage: contract.stage,
    status: 'failed',
    ok: false,
    reason: null,
    states: [],
    stateHistory: [],
    binding: null,
    reach: null,
    storyInitial: null,
    entry: null,
    open: null,
    typing: null,
    answer: null,
    storyBefore: null,
    storyAfter: null,
    outcome: null,
    taskState: null,
    advance: null,
    cleanup: null,
    touchRequests: 0,
    interfaceRequests: 0,
    interface: {requests: 0, successes: 0, receipts: []},
    eventsCount: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  const touchState = {attempts: 0, successes: 0, receipts: [], unresolved: false, releaseCalls: 0, releaseResult: null, lastError: null};
  const interfaceState = {attempts: 0, successes: 0, receipts: [], lastError: null};
  let lastUiSeq = 0;
  let lastUiSnapshot = null;
  let lastStoryAfterMonoMs = null;
  let primaryStop = null;
  const startedMonoMs = clock();

  /** Emit one sanitized event through the injected recorder; failure stops. */
  const emit = async (stage, detail = {}) => {
    result.eventsCount += 1;
    try { await record({at: new Date().toISOString(), stage, stageId: contract.stage, ...detail}); }
    catch { throw new Error('env-block: evidence-record-failed'); }
  };
  /** Push one state transition into state history and evidence. */
  const setState = async (state, detail = {}) => {
    if (!result.states.includes(state)) result.states.push(state);
    const entry = {state, atMonoMs: Math.round((clock() - startedMonoMs) * 1000) / 1000, ...detail};
    result.stateHistory.push(entry);
    await emit('state', entry);
  };
  /** Invoke the optional external state hook (e.g. screenshot metadata capture). */
  const hook = async (name, context) => {
    if (typeof onState !== 'function') return;
    try { await onState(name, context); }
    catch (error) {
      if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
      throw new Error('env-block: evidence-hook-failed');
    }
  };
  /** Map errors to bounded state-machine status/reason pairs. */
  const classifyError = error => {
    const message = typeof error?.message === 'string' ? error.message : '';
    if (/cancelled/i.test(message)) return {status: 'cancelled', reason: 'env-block: broker-dialogue-cancelled'};
    if (FRAMEWORK_REASON.test(message)) {
      const kind = message.split(':')[0];
      const status = kind === 'oracle-invalid' ? 'oracle-invalid'
        : kind === 'data-precondition' ? 'precondition-failed'
          : kind === 'input-invalid' ? 'input-failed'
            : kind === 'biz-fail' ? 'state-mismatch'
              : kind === 'needs-human' ? 'needs-human' : 'env-block';
      return {status, reason: message};
    }
    return {status: 'failed', reason: 'input-invalid: broker-dialogue-error'};
  };
  /** Read and validate one fresh UI snapshot; fatal freshness/binding gaps stop. */
  const readUiChecked = async () => {
    const snapshot = await readUi();
    const validation = validateBrokerUiSnapshot(snapshot, {
      binding: result.binding, nowMs: clock(), lastSeq: lastUiSeq, maxUiAgeMs: opts.maxUiAgeMs,
    });
    if (!validation.ok) {
      const session = validation.reasons.some(r => ['session-changed', 'scene-token-unverified'].includes(r));
      stopBroker(session ? 'session-changed' : 'sample-invalid',
        session ? 'oracle-invalid: broker-session-changed' : 'oracle-invalid: broker-ui-sample-invalid',
        {reasons: validation.reasons});
    }
    lastUiSeq = snapshot.sampleSeq;
    lastUiSnapshot = snapshot;
    return snapshot;
  };
  /** Read and validate one story snapshot; returns usable/unusable form. */
  const readStoryChecked = async () => {
    let story;
    try { story = await readStory(); }
    catch (error) {
      if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
      return {usable: false, reason: 'oracle-invalid: story-read-failed', blockers: ['story-read-failed'], sceneToken: null};
    }
    const evaluated = evaluateBrokerStorySnapshot(story, {
      binding: result.binding, maxStoryAgeMs: opts.maxStoryAgeMs, lastAfterMonoMs: lastStoryAfterMonoMs,
    });
    if (!evaluated.ok) {
      if (evaluated.fatal) stopBroker(evaluated.status ?? 'oracle-invalid', evaluated.reason ?? 'oracle-invalid: broker-story-unverified');
      return {...evaluated, raw: story};
    }
    lastStoryAfterMonoMs = evaluated.afterMonoMs;
    return evaluated;
  };
  /** Attempt one safety release; records whether a release channel existed. */
  const safetyRelease = async () => {
    if (typeof touch.release !== 'function') {
      touchState.releaseResult = {attempted: false, verified: false};
      return touchState.releaseResult;
    }
    touchState.releaseCalls += 1;
    try {
      const released = await boundedWait(Promise.resolve().then(() => touch.release({reason: 'broker-dialogue-safety'})),
        opts.releaseTimeoutMs, 'input-invalid: broker-release-timeout');
      const verified = released === true || released?.released === true;
      touchState.releaseResult = {attempted: true, verified};
      if (!verified) touchState.unresolved = true;
      return touchState.releaseResult;
    } catch (error) {
      touchState.unresolved = true;
      touchState.releaseResult = {attempted: true, verified: false, error: String(error?.message ?? error).slice(0, 120)};
      return touchState.releaseResult;
    }
  };
  /** Perform one real tap with receipt validation; never retries. */
  const tapOnce = async (rect, role, uiSeq) => {
    if (touchState.attempts >= maxTapsBudget) stopBroker('input-failed', 'input-invalid: broker-touch-budget-exhausted');
    if (!rect || !Number.isInteger(rect.devCx) || !Number.isInteger(rect.devCy))
      stopBroker('input-failed', 'input-invalid: broker-touch-point-invalid');
    touchState.attempts += 1;
    result.touchRequests = touchState.attempts;
    let receipt;
    try {
      receipt = await boundedWait(Promise.resolve().then(() => touch.tap({
        x: rect.devCx, y: rect.devCy, role, stage: contract.stage,
        binding: {sceneToken: result.binding.sceneToken, connectionId: result.binding.connectionId ?? null},
        uiSeq, menuId: role === 'open' ? 'inter:tattooist' : null,
        optionId: role === 'open' ? 'speak' : null,
      })), opts.tapTimeoutMs, 'input-invalid: broker-touch-timeout');
    } catch (error) {
      const raw = String(error?.message ?? error);
      touchState.lastError = raw.slice(0, 120);
      touchState.unresolved = true;
      await safetyRelease();
      const reason = FRAMEWORK_REASON.test(raw) ? raw : 'input-invalid: broker-touch-unverified';
      stopBroker('input-failed', reason, {role, error: touchState.lastError});
    }
    if (!receipt || typeof receipt !== 'object' || receipt.delivered !== true || receipt.cancelled === true) {
      touchState.lastError = 'delivery-unconfirmed';
      if (receipt?.released !== true) { touchState.unresolved = true; await safetyRelease(); }
      stopBroker('input-failed', 'input-invalid: broker-touch-not-delivered', {role});
    }
    if (receipt.released !== true || receipt.cancelled !== false || receipt.touchRequests !== 1 ||
        !Number.isFinite(receipt.atMonoMs)) {
      touchState.lastError = 'receipt-invalid';
      touchState.unresolved = true;
      await safetyRelease();
      stopBroker('input-failed', 'input-invalid: broker-touch-receipt-unverified', {role});
    }
    touchState.successes += 1;
    const summary = {role, x: rect.devCx, y: rect.devCy, delivered: true, released: true,
      cancelled: false, touchRequests: 1, atMonoMs: receipt.atMonoMs, method: receipt.method ?? 'android-touch'};
    touchState.receipts.push(summary);
    return receipt;
  };

  /** Perform one whitelisted product action over the overlay bridge; never retries. */
  const interfaceActOnce = async (role, action, args, uiSeq) => {
    if (!interfaceMode) stopBroker('env-block', 'env-block: broker-overlay-unavailable');
    if (interfaceState.attempts >= opts.maxInterfaceActions)
      stopBroker('input-failed', 'input-invalid: broker-action-budget-exhausted');
    interfaceState.attempts += 1;
    result.interfaceRequests = interfaceState.attempts;
    let receipt;
    try {
      receipt = await boundedWait(Promise.resolve().then(() => overlay.act({
        action, args: {...args}, role, stage: contract.stage,
        binding: {sceneToken: result.binding.sceneToken, connectionId: result.binding.connectionId ?? null}, uiSeq,
      })), opts.tapTimeoutMs, 'input-invalid: broker-action-timeout');
    } catch (error) {
      const raw = String(error?.message ?? error);
      interfaceState.lastError = raw.slice(0, 120);
      const reason = FRAMEWORK_REASON.test(raw) ? raw : 'input-invalid: broker-action-failed';
      stopBroker('input-failed', reason, {role, action, error: interfaceState.lastError});
    }
    if (!receipt || typeof receipt !== 'object' || receipt.sent !== true) {
      interfaceState.lastError = String(receipt?.reason ?? 'action-not-sent').slice(0, 120);
      stopBroker('input-failed', 'input-invalid: broker-action-not-delivered', {role, action, reason: interfaceState.lastError});
    }
    interfaceState.successes += 1;
    const summary = {role, action, delivered: true, sent: true, method: receipt.method ?? 'cdp-overlay-act',
      origin: typeof receipt.origin === 'string' ? receipt.origin : null,
      targetTag: typeof receipt.targetTag === 'string' ? receipt.targetTag : null,
      atMonoMs: clock(), uiSeq};
    interfaceState.receipts.push(summary);
    result.interface = {requests: interfaceState.attempts, successes: interfaceState.successes,
      receipts: interfaceState.receipts.map(item => ({...item}))};
    return receipt;
  };
  /** Poll a reader until success, terminal decision or deadline. */
  const poll = async ({timeoutMs, label, read, evaluate}) => {
    const started = clock();
    const deadline = started + timeoutMs;
    let iterations = 0;
    let lastReason = 'timeout';
    let lastValue = null;
    let lastError = null;
    while (iterations < opts.maxIterations) {
      throwIfAborted(signal);
      if (iterations > 0 && clock() >= deadline) break;
      iterations += 1;
      let value = null;
      try { value = await read(); }
      catch (error) {
        if (error instanceof BrokerStop) throw error;
        if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
        if (FRAMEWORK_REASON.test(String(error?.message ?? ''))) throw error;
        lastError = String(error?.message ?? error).slice(0, 120);
        const remaining = deadline - clock();
        if (remaining <= 0) break;
        await sleep(Math.min(opts.pollMs, remaining), signal);
        continue;
      }
      if (value !== null && value !== undefined) {
        const decision = evaluate(value);
        lastValue = value;
        lastReason = decision.reason ?? decision.status ?? 'not-ready';
        if (decision.ok || decision.retriable === false)
          return {ok: decision.ok === true, value, decision, iterations, elapsedMs: Math.max(0, clock() - started)};
      }
      const remaining = deadline - clock();
      if (remaining <= 0) break;
      await sleep(Math.min(opts.pollMs, remaining), signal);
    }
    return {ok: false, value: lastValue, reason: lastReason, iterations, elapsedMs: Math.max(0, clock() - started), error: lastError, label};
  };

  try {
    throwIfAborted(signal);
    // 1. broker-reachable: consume arrived walk + fresh live reach + same binding/released input.
    const reach = await readReach();
    const reachGate = evaluateBrokerReach(reach, {expectedTarget: 'tattooist', expectedSceneToken: options.expectedSceneToken ?? null});
    result.reach = {
      ok: reachGate.ok, reasons: reachGate.reasons, targetId: reach?.targetId ?? null,
      arrivedAtStand: reach?.arrivedAtStand === true, walkStatus: reach?.walkStatus ?? null,
      liveReach: reach?.liveReach ?? null, inputReleased: reach?.inputReleased === true,
      playerStable: reach?.playerStable === true,
      binding: reach?.binding ? {sceneToken: reach.binding.sceneToken ?? null,
        accountMatch: reach.binding.accountMatch === true, connectionStable: reach.binding.connectionStable === true,
        agentGenerationStable: reach.binding.agentGenerationStable === true, statusReady: reach.binding.statusReady === true} : null,
    };
    if (!reachGate.ok) stopBroker(reachGate.status, reachGate.reason, {reach: result.reach});
    result.binding = {
      sceneToken: reach.binding.sceneToken,
      connectionId: reach.binding.connectionId ?? `scene:${reach.binding.sceneToken}`,
      sceneInstance: reach.binding.sceneInstance ?? `scene:${reach.binding.sceneToken}`,
      actorId: reach.binding.actorId ?? null,
      sceneLocId: reach.binding.sceneLocId ?? 'prison',
    };
    await setState('broker-reachable', {targetId: result.reach.targetId, liveReach: result.reach.liveReach});

    // Initial story read: reject historical completion before opening anything.
    if (stateOnly) {
      const taskBaseline = await readTaskState();
      if (!taskBaseline || taskBaseline.ok !== true || !Array.isArray(taskBaseline.guideDone) ||
          taskBaseline.guideDone.some(id => typeof id !== 'string'))
        stopBroker('oracle-invalid', taskBaseline?.reason || 'oracle-invalid: task-state-unavailable',
          {taskState: {ok: false, authority: taskBaseline?.authority ?? null}});
      result.taskState = {
        authority: taskBaseline.authority ?? 'qa-task-state',
        step: taskBaseline.step ?? null,
        before: [...new Set(taskBaseline.guideDone)],
        after: [...new Set(taskBaseline.guideDone)],
        added: [], removed: [], reads: 1,
      };
      result.storyInitial = {usable: false, skipped: true, reason: 'state-only-mode: text/oracle-as-info-only'};
    } else {
    const initialStory = await readStoryChecked();
    result.storyInitial = initialStory.usable === true ? {
      usable: true, state: initialStory.state, stateSummary: {
        locId: initialStory.state.locId, kol: initialStory.state.kol, spit: initialStory.state.spit,
        escaped: initialStory.state.escaped, guideDone: [...initialStory.state.guideDone],
      },
    } : {usable: false, reason: initialStory.reason ?? 'oracle-invalid: story-unavailable',
      blockers: initialStory.blockers ?? []};
    if (initialStory.usable === true && !contract.precondition(initialStory.state)) {
      await emit('precondition-failed', {story: result.storyInitial});
      stopBroker('precondition-failed', `data-precondition: ${contract.stage}-stage-mismatch`, {story: result.storyInitial});
    }
    }

    // 2. entry-ready: poll only prompt/control render lag, fail closed on semantics/ambiguity.
    let entrySnap = null, entryGate = null;
    const entryPoll = await poll({
      timeoutMs: opts.entryTimeoutMs, label: 'broker-entry',
      read: async () => readUiChecked(),
      evaluate: snapshot => {
        const gate = evaluateBrokerEntry(snapshot, {expectedTarget: 'tattooist', allowInterfaceOnly: interfaceMode, stateOnly});
        if (gate.status === 'already-open') return {...gate, retriable: false};
        if (gate.ok) return gate;
        if (gate.retriable) return gate;
        stopBroker('entry-unavailable', gate.reason ?? 'data-precondition: broker-entry-not-ready', {gate});
      },
    });
    if (entryPoll.ok) {
      entrySnap = entryPoll.value;
      entryGate = entryPoll.decision;
    } else {
      const decision = entryPoll.decision ?? null;
      if (decision?.status === 'already-open') {
        result.entry = {status: 'already-open', speaker: decision.speaker ?? null};
        result.open = {requested: false, clicked: false, alreadyOpen: true, openedByThisRun: false, transition: null};
        result.storyBefore = result.storyInitial;
        await setState('dialogue-open', {alreadyOpen: true, openedByThisRun: false, speaker: decision.speaker ?? null});
        stopBroker('already-open', 'data-precondition: broker-dialogue-already-open', {alreadyOpen: true});
      }
      stopBroker('entry-unavailable', decision?.reason ?? (entryPoll.reason?.includes(':') ? entryPoll.reason : 'data-precondition: broker-entry-not-ready'),
        {entry: {status: decision?.status ?? 'timeout', reason: decision?.reason ?? entryPoll.reason, attempts: entryPoll.iterations}});
    }
    result.entry = {
      status: 'entry-ready', targetId: entryGate.candidate.targetId, menuId: entryGate.candidate.menuId,
      optionId: entryGate.candidate.optionId, title: entryGate.candidate.title, optionText: entryGate.candidate.optionText,
      rect: entryGate.candidate.rect ? {...entryGate.candidate.rect} : null, source: entryGate.candidate.source,
      via: interfaceMode ? 'interface' : 'touch',
      qaHudMenuId: entrySnap.hud?.menu?.id ?? null, qaHudTargets: (entrySnap.hud?.targets ?? []).length,
      domControl: {state: entrySnap.entryControls?.find(c => c.menuId === entryGate.candidate.menuId && c.optionId === entryGate.candidate.optionId)?.state ?? null},
    };
    await setState('entry-ready', {menuId: result.entry.menuId, optionId: result.entry.optionId, rect: result.entry.rect});
    await hook('entry-ready', {binding: {...result.binding}, entry: {...result.entry}});

    // Fresh re-read and stability check immediately before the single open tap.
    const freshEntrySnap = await readUiChecked();
    const freshEntryGate = evaluateBrokerEntry(freshEntrySnap, {expectedTarget: 'tattooist', allowInterfaceOnly: interfaceMode, stateOnly});
    if (!freshEntryGate.ok) stopBroker('entry-unavailable', freshEntryGate.reason ?? 'data-precondition: broker-entry-changed', {gate: freshEntryGate});
    if (!sameBrokerEntryCandidate(entryGate.candidate, freshEntryGate.candidate, opts.controlTolerancePx))
      stopBroker('entry-unavailable', 'data-precondition: broker-entry-control-moved', {before: entryGate.candidate.rect, after: freshEntryGate.candidate.rect});
    const openCandidate = freshEntryGate.candidate;
    const openRequestedDetail = {menuId: openCandidate.menuId, optionId: openCandidate.optionId,
      via: interfaceMode ? 'interface' : 'touch',
      rect: interfaceMode || !openCandidate.rect ? null : {devCx: openCandidate.rect.devCx, devCy: openCandidate.rect.devCy},
      uiSeq: freshEntrySnap.sampleSeq, closedState: summarizeBrokerDialogueUi(freshEntrySnap)};
    await emit('open-requested', openRequestedDetail);
    await setState('open-requested', {...openRequestedDetail});
    let openReceipt, openReceiptSummary;
    if (interfaceMode) {
      openReceipt = await interfaceActOnce('open', 'ctl.interact', {menu: openCandidate.menuId, option: openCandidate.optionId}, freshEntrySnap.sampleSeq);
      openReceiptSummary = {delivered: true, sent: true, method: openReceipt.method ?? 'cdp-overlay-act',
        origin: openReceipt.origin ?? null, targetTag: openReceipt.targetTag ?? null, atMonoMs: clock()};
    } else {
      openReceipt = await tapOnce(openCandidate.rect, 'open', freshEntrySnap.sampleSeq);
      openReceiptSummary = {delivered: true, released: true, cancelled: false, touchRequests: 1,
        atMonoMs: openReceipt.atMonoMs, method: openReceipt.method ?? 'android-touch'};
    }
    result.open = {
      requested: true, clicked: !interfaceMode, via: interfaceMode ? 'interface' : 'touch',
      alreadyOpen: false, openedByThisRun: null, transition: null,
      receipt: openReceiptSummary,
      before: summarizeBrokerDialogueUi(freshEntrySnap),
    };
    const openPoll = await poll({
      timeoutMs: opts.dialogueOpenTimeoutMs, label: 'dialogue-open',
      read: async () => readUiChecked(),
      evaluate: snapshot => evaluateBrokerDialogueOpen(snapshot, {stateOnly}),
    });
    if (!openPoll.ok) {
      const decision = openPoll.decision ?? null;
      const wrongSpeaker = decision?.status === 'wrong-speaker';
      const conflict = decision?.status === 'conflict';
      stopBroker(wrongSpeaker || conflict ? 'oracle-invalid' : 'open-unverified',
        wrongSpeaker || conflict ? decision.reason : 'data-precondition: dialogue-open-not-observed',
        {polls: openPoll.iterations, lastReason: openPoll.reason,
          after: lastUiSnapshot ? summarizeBrokerDialogueUi(lastUiSnapshot) : null});
    }
    result.open.transition = 'closed-to-open';
    result.open.openedByThisRun = true;
    result.open.after = summarizeBrokerDialogueUi(openPoll.value);
    result.open.polls = openPoll.iterations;
    await setState('dialogue-open', {transition: 'closed-to-open', speaker: result.open.after.speaker,
      openedByThisRun: true, polls: openPoll.iterations});
    await hook('dialogue-open', {binding: {...result.binding}, open: {...result.open}});

    if (stateOnly) {
      const readTaskChecked = async () => {
        let value;
        try { value = await readTaskState(); }
        catch (error) {
          if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
          stopBroker('oracle-invalid', 'oracle-invalid: task-state-read-failed', {error: String(error?.message ?? error).slice(0, 120)});
        }
        if (!value || value.ok !== true || !Array.isArray(value.guideDone) || value.guideDone.some(id => typeof id !== 'string')) {
          stopBroker('oracle-invalid', value?.reason || 'oracle-invalid: task-state-unavailable',
            {taskState: {ok: false, authority: value?.authority ?? null}});
        }
        result.taskState.reads += 1;
        const unique = [...new Set(value.guideDone)];
        result.taskState.authority = value.authority ?? result.taskState.authority;
        result.taskState.step = value.step ?? null;
        result.taskState.after = [...unique];
        result.taskState.added = unique.filter(id => !result.taskState.before.includes(id));
        result.taskState.removed = result.taskState.before.filter(id => !unique.includes(id));
        if (result.taskState.removed.length > 0)
          stopBroker('oracle-invalid', 'oracle-invalid: task-state-regressed',
            {before: result.taskState.before, after: result.taskState.after, removed: result.taskState.removed});
        return {guideDone: unique, added: result.taskState.added, step: value.step ?? null};
      };
      const structureSignature = snapshot => {
        const d = snapshot?.dialogue ?? {};
        const answers = Array.isArray(d.answers) ? d.answers : [];
        return JSON.stringify({
          open: d.open === true,
          optionsVisible: d.optionsVisible === true,
          typing: d.typing === true,
          answers: answers.map(a => [a.index, a.id, a.disabled === true, a.locked === true,
            a.rect ? [a.rect.devCx, a.rect.devCy, a.rect.w, a.rect.h] : null]),
        });
      };
      const policyGate = snapshot => evaluateDialogueAnswerSelection(snapshot, {
        allowInterfaceOnly: interfaceMode, answerPolicy,
      });
      const textInfoOf = snapshot => {
        const d = snapshot?.dialogue ?? null;
        return {
          speaker: d?.speaker ?? null,
          line: typeof d?.line === 'string' ? d.line.slice(0, 200) : null,
          answers: Array.isArray(d?.answers)
            ? d.answers.slice(0, 8).map(a => ({index: a.index, id: a.id, text: a.text})) : [],
        };
      };
      /** Poll QA-only UI state until one enabled/visible answer exists under policy. */
      const waitAnswer = async () => {
        const deadline = clock() + opts.answerReadyTimeoutMs;
        let iterations = 0, lastDecision = null, lastError = null;
        while (iterations < opts.maxIterations) {
          throwIfAborted(signal);
          if (iterations > 0 && clock() >= deadline) break;
          iterations += 1;
          let snapshot;
          try { snapshot = await readUiChecked(); }
          catch (error) {
            if (error instanceof BrokerStop || /cancelled/i.test(String(error?.message ?? '')) || FRAMEWORK_REASON.test(String(error?.message ?? ''))) throw error;
            lastError = String(error?.message ?? error).slice(0, 120);
            const remaining = deadline - clock();
            if (remaining <= 0) break;
            await sleep(Math.min(opts.pollMs, remaining), signal);
            continue;
          }
          if (snapshot.dialogue?.open !== true) return {closed: true, snapshot, iterations};
          const decision = policyGate(snapshot);
          lastDecision = decision;
          if (decision.status === 'typing' || decision.status === 'options-not-visible' || decision.status === 'conflict') {
            if (decision.status === 'typing' && result.typing?.observed !== true) {
              result.typing = {observed: true, waits: 0, clearedAtMonoMs: null,
                firstTypingAtMonoMs: Math.max(0, Math.round((clock() - startedMonoMs) * 1000) / 1000), iterations};
              await setState('typing', {observed: true, optionsVisible: false});
            }
            const remaining = deadline - clock();
            if (remaining <= 0) break;
            await sleep(Math.min(opts.pollMs, remaining), signal);
            continue;
          }
          if (decision.ok) {
            result.typing = {...(result.typing ?? {observed: false, waits: 0, firstTypingAtMonoMs: null}),
              clearedAtMonoMs: Math.max(0, Math.round((clock() - startedMonoMs) * 1000) / 1000),
              optionsVisible: snapshot.dialogue?.optionsVisible === true, iterations};
            return {ok: true, snapshot, decision, iterations};
          }
          return {ok: false, snapshot, decision, iterations};
        }
        return {ok: false, timeout: true, decision: lastDecision, error: lastError, iterations};
      };
      /** Wait for post-tap state: closed, task-state-advanced, ui-structure-change or same-shape settle. */
      const waitAfterTap = async (preSnap, preAddedCount) => {
        const started = clock();
        const deadline = started + opts.outcomeTimeoutMs;
        const preSig = structureSignature(preSnap);
        let sawUiChange = false, uiChangedAt = null, iterations = 0;
        let snapshot = preSnap;
        let lastGuard = 'no-state-change';
        let closed = false;
        for (;;) {
          throwIfAborted(signal);
          if (iterations > 0 && clock() >= deadline) break;
          iterations += 1;
          try { snapshot = await readUiChecked(); }
          catch (error) {
            if (error instanceof BrokerStop || /cancelled/i.test(String(error?.message ?? '')) || FRAMEWORK_REASON.test(String(error?.message ?? ''))) throw error;
            const remaining = deadline - clock();
            if (remaining <= 0) break;
            await sleep(Math.min(opts.pollMs, remaining), signal);
            continue;
          }
          await readTaskChecked();
          if (!snapshot.dialogue || snapshot.dialogue.open !== true) { closed = true; lastGuard = 'dialogue-closed'; break; }
          if (result.taskState.added.length > preAddedCount) { lastGuard = 'task-state-advanced'; break; }
          const sig = structureSignature(snapshot);
          if (sig !== preSig) {
            if (!sawUiChange) { sawUiChange = true; uiChangedAt = clock(); }
            const gate = policyGate(snapshot);
            if (gate.ok && clock() - uiChangedAt >= opts.taskSyncGraceMs) { lastGuard = 'ui-state-changed'; break; }
          } else if (clock() - started >= opts.sameShapeSettleMs) {
            const gate = policyGate(snapshot);
            if (gate.ok || gate.status === 'answer-disabled') { lastGuard = 'same-shape-settled'; break; }
          }
          const remaining = deadline - clock();
          if (remaining <= 0) break;
          await sleep(Math.min(opts.pollMs, remaining), signal);
        }
        return {snapshot, closed, addedThisStep: result.taskState.added.slice(preAddedCount),
          added: [...result.taskState.added], uiStateChanged: sawUiChange, guardReason: lastGuard, iterations};
      };

      result.advance = {
        mode: 'state-only', answerPolicy, stopWhen, maxDialogueSteps: opts.maxDialogueSteps,
        textAsInfoOnly: true, steps: [], terminal: null, stepsDone: 0,
      };
      let terminal = null;
      let stepIndex = 0;
      while (stepIndex < opts.maxDialogueSteps) {
        throwIfAborted(signal);
        const ready = await waitAnswer();
        if (ready.closed) {
          terminal = stepIndex > 0 ? 'dialogue-closed' : null;
          if (stepIndex === 0) stopBroker('state-mismatch', 'biz-fail: dialogue-closed-before-advance', {stepsDone: 0});
          break;
        }
        if (!ready.ok) {
          const decision = ready.decision ?? null;
          const conflict = decision?.status === 'conflict';
          stopBroker(conflict ? 'oracle-invalid' : decision?.retriable === false ? 'state-mismatch' : 'timeout',
            decision?.reason ?? (conflict ? 'oracle-invalid: broker-ui-conflict' : 'data-precondition: answer-options-timeout'),
            {typing: result.typing, decision, step: stepIndex + 1});
        }
        const answerReadyCandidate = ready.decision.candidate;
        const stepNumber = stepIndex + 1;
        await setState('answer-ready', {step: stepNumber, answerIndex: answerReadyCandidate.index,
          answerId: answerReadyCandidate.id,
          rect: answerReadyCandidate.rect ? {devCx: answerReadyCandidate.rect.devCx, devCy: answerReadyCandidate.rect.devCy} : null,
          policy: answerPolicy});

        // Fresh re-read right before the single tap; compare by index/id/geometry only (text is info).
        const preSnap = await readUiChecked();
        if (preSnap.dialogue?.open !== true)
          stopBroker('state-mismatch', 'data-precondition: dialogue-closed-before-answer', {step: stepNumber});
        const preGate = policyGate(preSnap);
        if (!preGate.ok)
          stopBroker(preGate.status === 'conflict' ? 'oracle-invalid' : 'state-mismatch',
            preGate.reason ?? 'data-precondition: answer-changed-before-tap', {gate: preGate, step: stepNumber});
        if (!sameBrokerAnswerCandidate(answerReadyCandidate, preGate.candidate, opts.controlTolerancePx, {compareText: false}))
          stopBroker('state-mismatch', 'data-precondition: answer-control-moved',
            {before: answerReadyCandidate.rect, after: preGate.candidate.rect, step: stepNumber});
        const chosen = preGate.candidate;
        const preAddedCount = result.taskState.added.length;
        const preGuideDone = [...result.taskState.after];
        const preSig = structureSignature(preSnap);
        const preTextInfo = textInfoOf(preSnap);
        await emit('answer-requested', {
          step: stepNumber, answerIndex: chosen.index, answerId: chosen.id, answerText: chosen.text,
          via: 'touch', rect: {devCx: chosen.rect.devCx, devCy: chosen.rect.devCy},
          uiSeq: preSnap.sampleSeq, policy: answerPolicy, stateOnly: true, guideDone: preGuideDone,
        });
        await setState('answer-requested', {step: stepNumber, answerIndex: chosen.index, answerId: chosen.id,
          via: 'touch', rect: {devCx: chosen.rect.devCx, devCy: chosen.rect.devCy}, policy: answerPolicy});
        const receipt = await tapOnce(chosen.rect, 'answer', preSnap.sampleSeq);
        const receiptSummary = {delivered: true, released: true, cancelled: false, touchRequests: 1,
          atMonoMs: receipt.atMonoMs, method: receipt.method ?? 'android-touch'};
        result.answer = {
          requested: true, clicked: true, via: 'touch', step: stepNumber,
          expected: {policy: answerPolicy, step: stepNumber},
          candidate: {...chosen, rect: {...chosen.rect}},
          receipt: receiptSummary,
        };
        const after = await waitAfterTap(preSnap, preAddedCount);
        const stepRecord = {
          step: stepNumber,
          policy: answerPolicy,
          action: {via: 'touch', answerIndex: chosen.index, answerId: chosen.id,
            rect: {devCx: chosen.rect.devCx, devCy: chosen.rect.devCy}, receipt: receiptSummary},
          before: {dialogue: summarizeBrokerDialogueUi(preSnap), structure: preSig, guideDone: preGuideDone},
          after: {dialogue: summarizeBrokerDialogueUi(after.snapshot), closed: after.closed,
            uiStateChanged: after.uiStateChanged, guardReason: after.guardReason, iterations: after.iterations,
            guideDone: [...result.taskState.after], guideDoneAdded: [...result.taskState.added]},
          textInfo: {before: preTextInfo, after: textInfoOf(after.snapshot)},
        };
        result.advance.steps.push(stepRecord);
        result.advance.stepsDone = stepNumber;
        stepIndex += 1;
        await setState('answer-observed', {step: stepNumber, closed: after.closed, uiStateChanged: after.uiStateChanged,
          guardReason: after.guardReason, guideDoneAdded: [...result.taskState.added]});
        await hook('advance-step', {binding: {...result.binding}, step: stepRecord, taskState: {...result.taskState}});
        if (after.closed) {
          if (result.taskState.added.length > 0 && stopWhen !== 'dialogue-closed') terminal = 'task-state-advanced';
          else if (stopWhen === 'task-state-advanced' && result.taskState.added.length === 0) terminal = null;
          else terminal = 'dialogue-closed';
          break;
        }
        if (result.taskState.added.length > 0 && stopWhen !== 'dialogue-closed') {
          terminal = 'task-state-advanced';
          break;
        }
      }
      result.advance.terminal = terminal;
      result.advance.guideDoneAdded = [...result.taskState.added];
      result.advance.guideDoneBefore = [...result.taskState.before];
      result.advance.guideDoneAfter = [...result.taskState.after];
      if (terminal === 'task-state-advanced') {
        await setState('task-state-advanced', {added: [...result.taskState.added], stepsDone: stepIndex});
        result.outcome = {mode: 'state-only', terminal, ui: {changed: stepIndex > 0, closed: false},
          taskState: {before: [...result.taskState.before], after: [...result.taskState.after],
            added: [...result.taskState.added], removed: [...result.taskState.removed]},
          stepsDone: stepIndex, textAsInfoOnly: true};
        result.status = 'passed'; result.reason = null; result.ok = true;
      } else if (terminal === 'dialogue-closed') {
        if (requireTaskAdvance && result.taskState.added.length === 0)
          stopBroker('state-mismatch', 'biz-fail: task-state-not-advanced',
            {stepsDone: stepIndex, guideDoneBefore: result.taskState.before, guideDoneAfter: result.taskState.after});
        await setState('dialogue-closed', {stepsDone: stepIndex, added: [...result.taskState.added]});
        result.outcome = {mode: 'state-only', terminal, ui: {changed: stepIndex > 0, closed: true},
          taskState: {before: [...result.taskState.before], after: [...result.taskState.after],
            added: [...result.taskState.added], removed: [...result.taskState.removed]},
          stepsDone: stepIndex, textAsInfoOnly: true};
        result.status = 'passed'; result.reason = null; result.ok = true;
      } else if (requireTaskAdvance && result.taskState.added.length === 0) {
        stopBroker('state-mismatch', 'biz-fail: task-state-not-advanced',
          {stepsDone: stepIndex, guideDoneBefore: result.taskState.before, guideDoneAfter: result.taskState.after});
      } else if (stepIndex >= opts.maxDialogueSteps) {
        stopBroker('state-mismatch', 'input-invalid: dialogue-state-advance-limit',
          {stepsDone: stepIndex, guideDoneAdded: [...result.taskState.added]});
      } else {
        stopBroker('state-mismatch', 'biz-fail: dialogue-state-not-advanced',
          {stepsDone: stepIndex, guideDoneAdded: [...result.taskState.added]});
      }
      await hook('advance-terminal', {binding: {...result.binding}, terminal, taskState: {...result.taskState}, advance: result.advance});
    } else {
    // 3. typing -> answer-ready: state-driven polling; no fixed sleep, no .first()/fuzzy match.
    const typingState = {observed: false, waits: 0, firstTypingAtMonoMs: null, clearedAtMonoMs: null};
    let answerPoll = null;
    const answerDeadline = clock() + opts.answerReadyTimeoutMs;
    let answerIterations = 0;
    let lastAnswerDecision = null;
    let lastAnswerError = null;
    for (;;) {
      throwIfAborted(signal);
      if (answerIterations > 0 && clock() >= answerDeadline) break;
      if (answerIterations >= opts.maxIterations) break;
      answerIterations += 1;
      let snapshot;
      try { snapshot = await readUiChecked(); }
      catch (error) {
        if (error instanceof BrokerStop) throw error;
        if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
        if (FRAMEWORK_REASON.test(String(error?.message ?? ''))) throw error;
        lastAnswerError = String(error?.message ?? error).slice(0, 120);
        const remaining = answerDeadline - clock();
        if (remaining <= 0) break;
        await sleep(Math.min(opts.pollMs, remaining), signal);
        continue;
      }
      const decision = evaluateDialogueAnswerSelection(snapshot, {expectedLabels: contract.expectedAnswerLabels, allowInterfaceOnly: interfaceMode});
      lastAnswerDecision = decision;
      if (decision.status === 'typing' || decision.status === 'options-not-visible' || decision.status === 'conflict') {
        if (decision.status === 'typing' && !typingState.observed) {
          typingState.observed = true;
          typingState.firstTypingAtMonoMs = Math.max(0, Math.round(clock() - startedMonoMs));
          await setState('typing', {observed: true, optionsVisible: false});
        }
        typingState.waits += 1;
        const remaining = answerDeadline - clock();
        if (remaining <= 0) break;
        await sleep(Math.min(opts.pollMs, remaining), signal);
        continue;
      }
      if (decision.ok) {
        typingState.clearedAtMonoMs = Math.max(0, Math.round(clock() - startedMonoMs));
        answerPoll = {ok: true, snapshot, decision, iterations: answerIterations};
        break;
      }
      answerPoll = {ok: false, snapshot, decision, iterations: answerIterations};
      break;
    }
    result.typing = {...typingState, optionsVisible: answerPoll?.snapshot?.dialogue?.optionsVisible === true,
      domTyping: answerPoll?.snapshot?.dialogue?.domTyping ?? null, iterations: answerIterations};
    if (!answerPoll) {
      const conflict = lastAnswerDecision?.status === 'conflict';
      stopBroker(conflict ? 'oracle-invalid' : 'timeout',
        conflict ? 'oracle-invalid: broker-ui-conflict' : 'data-precondition: answer-options-timeout',
        {typing: result.typing, decision: lastAnswerDecision, lastReason: lastAnswerError});
    }
    if (!answerPoll.ok) {
      const decision = answerPoll.decision;
      stopBroker(decision.status === 'conflict' ? 'oracle-invalid' : decision.status === 'answer-missing' ? 'precondition-failed' : 'state-mismatch',
        decision.reason ?? 'data-precondition: answer-not-ready',
        {typing: result.typing, decision, answerCount: answerPoll.snapshot?.dialogue?.answers?.length ?? 0});
    }
    const answerReadyCandidate = answerPoll.decision.candidate;
    result.answer = {
      expected: {
        key: contract.expectedAnswerKey ?? contract.stage,
        source: contract.expectedAnswerSource ?? 'contract labels',
        labels: [...contract.expectedAnswerLabels],
        requiredGuideDone: [...contract.requiredGuideDone],
      },
      readyCandidate: {...answerReadyCandidate, rect: {...answerReadyCandidate.rect}},
      visibleAnswers: answerPoll.decision.visibleAnswers,
      totalAnswers: answerPoll.decision.totalAnswers,
      readyAtMonoMs: typingState.clearedAtMonoMs,
    };
    await setState('answer-ready', {answerIndex: answerReadyCandidate.index, answerId: answerReadyCandidate.id,
      answerText: answerReadyCandidate.text,
      rect: answerReadyCandidate.rect ? {devCx: answerReadyCandidate.rect.devCx, devCy: answerReadyCandidate.rect.devCy} : null});

    // Fresh UI/story re-read immediately before the single answer tap.
    const freshAnswerSnap = await readUiChecked();
    const freshAnswerGate = evaluateDialogueAnswerSelection(freshAnswerSnap, {expectedLabels: contract.expectedAnswerLabels, allowInterfaceOnly: interfaceMode});
    if (!freshAnswerGate.ok) {
      stopBroker(freshAnswerGate.status === 'conflict' ? 'oracle-invalid' : 'state-mismatch',
        freshAnswerGate.reason ?? 'data-precondition: answer-changed-before-tap', {gate: freshAnswerGate});
    }
    if (!sameBrokerAnswerCandidate(answerReadyCandidate, freshAnswerGate.candidate, opts.controlTolerancePx))
      stopBroker('state-mismatch', 'data-precondition: answer-control-moved',
        {before: answerReadyCandidate.rect, after: freshAnswerGate.candidate.rect});
    const answerCandidate = freshAnswerGate.candidate;
    result.answer.candidate = {...answerCandidate, rect: answerCandidate.rect ? {...answerCandidate.rect} : null};
    result.answer.beforeUi = summarizeBrokerDialogueUi(freshAnswerSnap);
    const storyBefore = await readStoryChecked();
    result.storyBefore = storyBefore.usable === true ? {
      usable: true, state: storyBefore.state, stateSummary: {
        locId: storyBefore.state.locId, kol: storyBefore.state.kol, spit: storyBefore.state.spit,
        escaped: storyBefore.state.escaped, guideDone: [...storyBefore.state.guideDone],
      },
    } : {usable: false, reason: storyBefore.reason ?? 'oracle-invalid: story-unavailable',
      blockers: storyBefore.blockers ?? []};
    if (storyBefore.usable === true && !contract.precondition(storyBefore.state)) {
      await emit('precondition-failed', {story: result.storyBefore});
      stopBroker('precondition-failed', `data-precondition: ${contract.stage}-stage-mismatch`, {story: result.storyBefore});
    }
    const answerRectDetail = answerCandidate.rect ? {devCx: answerCandidate.rect.devCx, devCy: answerCandidate.rect.devCy} : null;
    const answerVia = answerAction === 'interface' ? 'interface' : 'touch';
    await emit('answer-requested', {
      answerIndex: answerCandidate.index, answerId: answerCandidate.id, answerText: answerCandidate.text,
      via: answerVia, rect: answerRectDetail,
      outcomeId: answerAction === 'interface' ? contract.expectedOutcome : null,
      uiSeq: freshAnswerSnap.sampleSeq, storyBefore: result.storyBefore,
    });
    let answerReceipt, answerReceiptSummary;
    if (answerAction === 'interface') {
      answerReceipt = await interfaceActOnce('answer', 'talk.outcome', {id: contract.expectedOutcome}, freshAnswerSnap.sampleSeq);
      answerReceiptSummary = {delivered: true, sent: true, method: answerReceipt.method ?? 'cdp-overlay-act',
        origin: answerReceipt.origin ?? null, targetTag: answerReceipt.targetTag ?? null, atMonoMs: clock()};
    } else {
      answerReceipt = await tapOnce(answerCandidate.rect, 'answer', freshAnswerSnap.sampleSeq);
      answerReceiptSummary = {delivered: true, released: true, cancelled: false, touchRequests: 1,
        atMonoMs: answerReceipt.atMonoMs, method: answerReceipt.method ?? 'android-touch'};
    }
    result.answer.requested = true;
    result.answer.clicked = answerAction === 'tap';
    result.answer.via = answerVia;
    result.answer.receipt = answerReceiptSummary;
    await setState('answer-requested', {answerIndex: answerCandidate.index, answerId: answerCandidate.id,
      answerText: answerCandidate.text, via: answerVia, rect: answerRectDetail});

    // 4. outcome-observed: poll UI change/close and fresh same-session story before/after.
    const beforeAnswerUi = freshAnswerSnap;
    const beforeLine = normLabel(beforeAnswerUi.dialogue?.line);
    const beforeSpeaker = normLabel(beforeAnswerUi.dialogue?.speaker);
    const beforeAnswersKey = JSON.stringify((beforeAnswerUi.dialogue?.answers ?? []).map(a => [a.id, normLabel(a.text)]));
    const outcomeDeadline = clock() + opts.outcomeTimeoutMs;
    let outcomeIterations = 0;
    let uiOutcome = {changed: false, closed: false, lineChanged: false, speakerChanged: false, answersChanged: false, observedAtMonoMs: null};
    let latestStoryAfter = null;
    let lastOutcomeError = null;
    let passed = false;
    let guideDoneOk = false;
    let transition = null;
    let storyAfterUsable = false;
    for (;;) {
      throwIfAborted(signal);
      if (outcomeIterations > 0 && clock() >= outcomeDeadline) break;
      if (outcomeIterations >= opts.maxIterations) break;
      outcomeIterations += 1;
      try {
        const snapshot = await readUiChecked();
        if (!uiOutcome.changed) {
          const open = snapshot.dialogue?.open === true;
          const line = normLabel(snapshot.dialogue?.line);
          const speaker = normLabel(snapshot.dialogue?.speaker);
          const answersKey = JSON.stringify((snapshot.dialogue?.answers ?? []).map(a => [a.id, normLabel(a.text)]));
          const lineChanged = line !== beforeLine;
          const speakerChanged = speaker !== beforeSpeaker;
          const answersChanged = answersKey !== beforeAnswersKey;
          const conflictsOpen = (snapshot.conflicts ?? []).includes('dialogue-open-mismatch');
          if (!open && !conflictsOpen) {
            uiOutcome = {changed: true, closed: true, lineChanged, speakerChanged, answersChanged,
              observedAtMonoMs: Math.max(0, Math.round(clock() - startedMonoMs))};
          } else if (lineChanged || speakerChanged || answersChanged) {
            uiOutcome = {changed: true, closed: false, lineChanged, speakerChanged, answersChanged,
              observedAtMonoMs: Math.max(0, Math.round(clock() - startedMonoMs))};
          }
        }
      } catch (error) {
        if (error instanceof BrokerStop) throw error;
        if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
        if (FRAMEWORK_REASON.test(String(error?.message ?? ''))) throw error;
        lastOutcomeError = String(error?.message ?? error).slice(0, 120);
      }
      try {
        const story = await readStoryChecked();
        if (story.usable === true) {
          storyAfterUsable = true;
          latestStoryAfter = story;
          const afterProjection = {usable: true, state: story.state, stateSummary: {
            locId: story.state.locId, kol: story.state.kol, spit: story.state.spit,
            escaped: story.state.escaped, guideDone: [...story.state.guideDone],
          }};
          if (storyBefore.usable === true) {
            transition = contract.transition(storyBefore.state, story.state);
            guideDoneOk = contract.requiredGuideDone.every(id => story.state.guideDone.includes(id));
            if (uiOutcome.changed && transition?.atRequiredStage === true && transition?.satisfied === true && guideDoneOk) {
              result.storyAfter = afterProjection;
              passed = true;
              break;
            }
          }
          result.storyAfter = afterProjection;
        } else if (!latestStoryAfter) {
          result.storyAfter = {usable: false, reason: story.reason ?? 'oracle-invalid: story-unavailable',
            blockers: story.blockers ?? []};
        }
      } catch (error) {
        if (error instanceof BrokerStop) throw error;
        if (/cancelled/i.test(String(error?.message ?? ''))) throw error;
        lastOutcomeError = String(error?.message ?? error).slice(0, 120);
      }
      const remaining = outcomeDeadline - clock();
      if (remaining <= 0) break;
      await sleep(Math.min(opts.pollMs, remaining), signal);
    }
    if (storyAfterUsable && latestStoryAfter) {
      result.storyAfter = {usable: true, state: latestStoryAfter.state, stateSummary: {
        locId: latestStoryAfter.state.locId, kol: latestStoryAfter.state.kol, spit: latestStoryAfter.state.spit,
        escaped: latestStoryAfter.state.escaped, guideDone: [...latestStoryAfter.state.guideDone],
      }};
    }
    result.outcome = {
      ui: {...uiOutcome},
      storyVerified: passed,
      transition: transition ? {atRequiredStage: transition.atRequiredStage === true,
        satisfied: transition.satisfied === true, hard: transition.hard ?? null} : null,
      guideDoneOk,
      iterations: outcomeIterations,
      elapsedMs: Math.max(0, Math.round(clock() - (outcomeDeadline - opts.outcomeTimeoutMs))),
      beforeStoryUsable: storyBefore.usable === true,
      afterStoryUsable: storyAfterUsable,
      lastError: lastOutcomeError,
    };
    if (uiOutcome.changed || passed) {
      await setState('outcome-observed', {uiChanged: uiOutcome.changed, closed: uiOutcome.closed,
        storyVerified: passed, guideDoneOk, transitionSatisfied: transition?.satisfied === true});
    }
    await hook('answer-outcome', {binding: {...result.binding}, outcome: result.outcome,
      answer: result.answer, storyBefore: result.storyBefore, storyAfter: result.storyAfter});

    if (passed) {
      result.status = 'passed';
      result.reason = null;
      result.ok = true;
    } else if (!uiOutcome.changed) {
      if (!storyAfterUsable || !transition?.satisfied)
        stopBroker('state-mismatch', `biz-fail: ${contract.stage}-outcome-not-observed`, {outcome: result.outcome});
      stopBroker('state-mismatch', 'input-invalid: dialogue-ui-outcome-unobserved', {outcome: result.outcome});
    } else if (storyBefore.usable !== true || !storyAfterUsable) {
      stopBroker('dialogue-action-observed', 'oracle-invalid: story-outcome-unverified', {outcome: result.outcome});
    } else if (transition && transition.atRequiredStage !== true) {
      stopBroker('precondition-failed', `data-precondition: ${contract.stage}-stage-mismatch`, {outcome: result.outcome});
    } else if (transition && transition.satisfied !== true) {
      stopBroker('state-mismatch', `biz-fail: ${contract.stage}-outcome-not-observed`, {outcome: result.outcome});
    } else {
      stopBroker('state-mismatch', 'biz-fail: story-guide-done-missing', {outcome: result.outcome});
    }
    }
  } catch (error) {
    if (error instanceof BrokerStop) {
      result.status = error.status;
      result.reason = error.reason;
      if (error.detail) result.stopDetail = sanitizeStopDetail(error.detail);
    } else {
      const classified = classifyError(error);
      result.status = classified.status;
      result.reason = classified.reason;
      result.error = {message: String(error?.message ?? 'broker-dialogue-failed').slice(0, 160)};
    }
  } finally {
    result.ok = result.status === 'passed';
    let panelsClosedByThisFlow = 0, panelCloseReceipt = null;
    if (interfaceMode && result.open?.openedByThisRun === true && lastUiSnapshot?.dialogue?.open === true &&
        typeof overlay.closePanel === 'function') {
      try {
        const closed = await boundedWait(Promise.resolve().then(() => overlay.closePanel('dialogue')),
          opts.releaseTimeoutMs, 'input-invalid: broker-panel-close-timeout');
        panelCloseReceipt = {requested: true, sent: closed?.sent === true, reason: closed?.reason ?? null};
        if (closed?.sent === true) panelsClosedByThisFlow = 1;
      } catch (error) {
        panelCloseReceipt = {requested: true, sent: false, reason: String(error?.message ?? error).slice(0, 80)};
      }
    }
    const touchRelease = touchState.attempts === 0 ? 'not-attempted' : touchState.unresolved ? 'unverified' : 'verified';
    result.interface = {requests: interfaceState.attempts, successes: interfaceState.successes,
      receipts: interfaceState.receipts.map(item => ({...item})), lastError: interfaceState.lastError};
    result.cleanup = {
      touchRelease,
      attempts: touchState.attempts,
      successes: touchState.successes,
      releaseCalls: touchState.releaseCalls,
      releaseResult: touchState.releaseResult,
      unresolved: touchState.unresolved,
      interface: {...result.interface},
      receipts: touchState.receipts.map(receipt => ({...receipt})),
      panelsClosedByThisFlow,
      panelCloseReceipt,
      unknownPanelsTouched: false,
      dialogueLeftOpen: panelsClosedByThisFlow === 0 && lastUiSnapshot?.dialogue?.open === true,
      primaryStatus: result.status,
      primaryReason: result.reason,
    };
    if (result.ok && touchRelease === 'unverified') {
      result.status = 'input-failed';
      result.reason = 'input-invalid: touch-release-unverified';
      result.ok = false;
      result.cleanup.primaryStatus = result.status;
      result.cleanup.primaryReason = result.reason;
    }
    try {
      await emit('cleanup', {...result.cleanup, status: result.status, reason: result.reason});
    } catch (error) {
      result.cleanup.recordFailed = true;
      if (result.ok) {
        result.status = 'failed';
        result.reason = 'env-block: evidence-record-failed';
        result.ok = false;
      }
    }
    result.finishedAt = new Date().toISOString();
  }
  return result;
}

/** Bound stop-detail fields so internal objects never leak into evidence. */
function sanitizeStopDetail(detail) {
  const out = {};
  for (const key of ['reach', 'story', 'gate', 'typing', 'decision', 'outcome', 'before', 'after', 'answerCount', 'polls', 'lastReason', 'error',
    'taskState', 'guideDoneBefore', 'guideDoneAfter', 'guideDoneAdded', 'stepsDone', 'step']) {
    if (detail[key] === undefined) continue;
    if (key === 'taskState' && typeof detail.taskState === 'object' && detail.taskState) {
      out.taskState = {ok: detail.taskState.ok !== false, authority: detail.taskState.authority ?? null,
        before: Array.isArray(detail.taskState.before) ? [...detail.taskState.before] : undefined,
        after: Array.isArray(detail.taskState.after) ? [...detail.taskState.after] : undefined};
    } else if (key === 'after' && typeof detail.after === 'object' && detail.after) {
      out.after = {open: detail.after.open === true, speaker: detail.after.speaker ?? null,
        lineLength: detail.after.lineLength ?? 0, typing: detail.after.typing === true,
        optionsVisible: detail.after.optionsVisible === true, answerCount: detail.after.answerCount ?? 0};
    } else if (key === 'typing' && typeof detail.typing === 'object' && detail.typing) {
      out.typing = {observed: detail.typing.observed === true, waits: detail.typing.waits ?? 0,
        optionsVisible: detail.typing.optionsVisible === true, iterations: detail.typing.iterations ?? 0};
    } else if (key === 'gate' && typeof detail.gate === 'object' && detail.gate) {
      out.gate = {status: detail.gate.status ?? null, reason: detail.gate.reason ?? null,
        conflicts: Array.isArray(detail.gate.conflicts) ? detail.gate.conflicts.slice(0, 8) : undefined};
    } else if (key === 'decision' && typeof detail.decision === 'object' && detail.decision) {
      out.decision = {status: detail.decision.status ?? null, reason: detail.decision.reason ?? null,
        matchedCount: detail.decision.matchedCount ?? null, visibleAnswers: detail.decision.visibleAnswers ?? null};
    } else out[key] = detail[key];
  }
  return out;
}

/** Convenience wrapper for the ROW-012 first tattooist talk; same DI surface.
 * A caller-supplied `contract` may override fields (e.g. `answerAction:'tap'`
 * to drive the answer through the real UI instead of overlay talk.outcome). */
export async function runFirstBrokerDialogue(options = {}) {
  const contract = options.contract && options.contract !== BROKER_TALK_CONTRACT
    ? {...BROKER_TALK_CONTRACT, ...options.contract}
    : BROKER_TALK_CONTRACT;
  return runBrokerDialogueTurn({...options, contract});
}
