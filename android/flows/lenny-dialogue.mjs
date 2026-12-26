/**
 * ROW-020 Lenny dialogue flow (flows layer, dependency-injected, state-first).
 *
 * Reuses the ROW-019 S0-S2b precondition chain: after a real walk and facing
 * alignment the product shows `hudMenu.id === 'inter:lenny'` with a semantic
 * speak option. This module opens the dialogue with one real touch on that
 * option, advances answers by the first visible/enabled candidate (text is
 * recorded as info only) and verifies the authoritative task state through
 * QA `guide.done`. No game state or yaw is written directly; all device/page
 * reads, taps, sleeps and evidence records are injected by the caller.
 * The turn state machine itself is the shared, business-agnostic
 * `flows/dialogue-state.mjs` (settled-answer-ready -> tap -> consumed -> next
 * settled state) driven only by authoritative QA states `typing` /
 * `optionsVisible` / `open` and semantic answer ids+rects; this module only
 * injects the Lenny terminal predicate (`guide.done` gains `lenny_talk`),
 * canonical reason/stage vocabulary and the entry/speak-tap contract. Product
 * `ui-mobile/panels/dialogue.ts` hides options while the typewriter settles
 * (`optionsVisible = st.settled`, prefs.ts default 15ms or slow 28ms per char),
 * so no fixed wait is used and no display text is compared, guessed or
 * asserted; text remains info-only.
 *
 * Product oracle: `game/src/core/systems/guide.ts:216` marks `lenny_talk` done
 * when `guideFlag(g, 'lennyStart') > 0`, so `guide.done.includes('lenny_talk')`
 * is the QA-exposed equivalent of the PC `guideFlags.lennyStart === 1` oracle.
 * The current QA build does not expose `guide.flags`; that missing field is
 * reported as `oracle-invalid: lenny-start-unexposed` evidence, never guessed
 * as zero or one. Fail-closed on missing menus, missing rects, unverified
 * taps, guide regressions, panels/vehicle changes and timeout/step limits.
 */
import {sanitizeError} from '../framework/error-evidence.mjs';
import {DIALOGUE_STATE_DEFAULTS, selectDialogueAnswer, runDialogueTurns} from './dialogue-state.mjs';

/** Semantic option ids accepted for the Lenny interaction prompt (no display-text matching). */
export const LENNY_OPTION_IDS = Object.freeze(['speak', 'talk', 'interact', 'use']);
/** Interaction menu id emitted by the product for the Lenny NPC. */
export const LENNY_MENU_ID = 'inter:lenny';
/** Guide step completed by the first Lenny conversation. */
export const LENNY_TALK_STEP = 'lenny_talk';

const DEFAULT_OPTIONS = Object.freeze({
  ...DIALOGUE_STATE_DEFAULTS, maxDialogueSteps: 6, minSegments: 3, resumeFromOpenDialogue: false,
});
/** Lenny-specific canonical reasons injected into the shared turn runner. */
const TURN_REASONS = Object.freeze({
  argumentsInvalid: 'env-block: lenny-dialogue-arguments-invalid',
  optionsInvalid: 'env-block: lenny-dialogue-options-invalid',
  answerUnexposed: 'oracle-invalid: lenny-answer-unexposed',
  answerSettleTimeout: 'biz-fail: lenny-answer-settle-timeout',
  consumeTimeout: 'biz-fail: lenny-dialogue-consume-timeout',
  stepLimit: 'biz-fail: lenny-dialogue-step-limit',
  tapUnverified: 'input-invalid: lenny-answer-tap-unverified',
});

/** Coerce a finite integer device-pixel coordinate, or null. Pure. */
function devicePx(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/** Normalize a semantic option id to lowercase for comparison. Pure. */
function optionId(value) {
  return typeof value === 'string' ? value.toLowerCase() : '';
}

/**
 * Validate the Lenny interaction prompt from a projected QA `/__qa/ui` snapshot.
 * Returns the semantic option id to act on; never compares display labels.
 * @param {Object} ui projected QA UI
 * @returns {{ok:boolean, reason:string|null, menuId:string|null, optionId:string|null, optionCount:number}}
 */
export function evaluateLennyMenu(ui) {
  if (!ui || ui.ok !== true) return {ok: false, reason: 'oracle-invalid: qa-ui-unexposed', menuId: null, optionId: null, optionCount: 0};
  if (!ui.hudMenu) return {ok: false, reason: 'oracle-invalid: qa-hud-menu-unexposed', menuId: null, optionId: null, optionCount: 0};
  if (ui.hudMenu.id !== LENNY_MENU_ID)
    return {ok: false, reason: 'data-precondition: lenny-prompt-not-shown', menuId: ui.hudMenu.id, optionId: null, optionCount: 0};
  const options = Array.isArray(ui.hudMenu.options) ? ui.hudMenu.options : [];
  const candidate = options.find(item => LENNY_OPTION_IDS.includes(optionId(item?.id)) && item?.blocked == null);
  if (!candidate)
    return {ok: false, reason: 'oracle-invalid: lenny-prompt-option-unexposed', menuId: ui.hudMenu.id, optionId: null, optionCount: options.length};
  return {ok: true, reason: null, menuId: ui.hudMenu.id, optionId: candidate.id, optionCount: options.length};
}

/**
 * Pick the first visible, enabled dialogue answer with a real device rect.
 * DOM answers (projectBrokerDomObservation) are preferred; QA `/__qa/ui`
 * answers are a read-only fallback. Pure and fail-closed: a missing/questionable
 * answer never becomes a guessed tap target.
 * @param {{qaUi:Object, dom:Object|null}} snapshots
 * @returns {{ok:boolean, reason:string|null, candidate:Object|null, source:string|null}}
 */
export function selectLennyAnswer(args = {}) {
  const result = selectDialogueAnswer(args);
  return result.ok ? result : {...result, reason: 'oracle-invalid: lenny-answer-unexposed'};
}

/**
 * Find the real touch target for the Lenny speak option from a projected DOM
 * observation. Returns null when the control/rect is not provably clickable.
 * @param {Object} dom projected DOM observation
 * @param {string} semanticOptionId option id from evaluateLennyMenu
 * @returns {{x:number,y:number,optionId:string}|null}
 */
export function findLennySpeakTarget(dom, semanticOptionId) {
  const controls = Array.isArray(dom?.interact?.controls) ? dom.interact.controls : [];
  const wanted = optionId(semanticOptionId);
  const control = controls.find(item => item?.clickable === true && item?.visible === true &&
    item?.menuId === LENNY_MENU_ID && (optionId(item?.optionId) === wanted || LENNY_OPTION_IDS.includes(optionId(item?.optionId))) &&
    devicePx(item?.rect?.devCx) !== null && devicePx(item?.rect?.devCy) !== null);
  return control ? {x: devicePx(control.rect.devCx), y: devicePx(control.rect.devCy), optionId: control.optionId} : null;
}

/**
 * Evaluate the dialogue terminal state from before/after QA status + UI.
 * `guide.done` must gain `lenny_talk`; the dialogue must be closed with no
 * panel/vehicle side effects. `lennyStart` stays explicitly unexposed.
 * @param {Object} args before/after snapshots
 * @returns {{ok:boolean, status:string, reason:string|null, evidence:Object}}
 */
export function evaluateLennyOutcome({beforeStatus = null, afterStatus = null, afterUi = null,
  dialogueOpened = false, advances = 0, minSegments = DEFAULT_OPTIONS.minSegments} = {}) {
  const before = Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : null;
  const after = Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : null;
  const evidence = {
    dialogueOpened, advances, minSegments, guideBefore: before, guideAfter: after,
    lennyTalk: after ? after.includes(LENNY_TALK_STEP) : null,
    lennyStartOracle: 'oracle-invalid: lenny-start-unexposed',
    dialogueOpen: afterUi?.dialogue?.open ?? null,
    panelsOpen: afterUi?.panelsOpen ?? null,
    inVehicle: afterStatus?.player?.inVehicle ?? null,
    hudMenuId: afterUi?.hudMenu?.id ?? null,
    optionCount: Array.isArray(afterUi?.hudMenu?.options) ? afterUi.hudMenu.options.length : 0,
  };
  if (!before || !after) return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: guide-done-unexposed', evidence};
  if (before.some(item => !after.includes(item)))
    return {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: task-state-regressed', evidence};
  if (!dialogueOpened) return {ok: false, status: 'biz-fail', reason: 'biz-fail: lenny-dialogue-not-opened', evidence};
  if (!Number.isSafeInteger(minSegments) || minSegments < 1)
    return {ok: false, status: 'env-block', reason: 'env-block: lenny-dialogue-min-segments-invalid', evidence};
  if (advances < minSegments)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: lenny-dialogue-segments-insufficient', evidence};
  if (!after.includes(LENNY_TALK_STEP))
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: lenny-talk-not-observed', evidence};
  if (afterUi?.dialogue?.open !== false || afterUi?.panelsOpen !== false || afterStatus?.player?.inVehicle !== false)
    return {ok: false, status: 'biz-fail', reason: 'biz-fail: unexpected-side-effects', evidence};
  if (!afterUi?.hudMenu || evidence.optionCount < 1)
    return {ok: false, status: 'data-precondition', reason: 'data-precondition: lenny-menu-not-available', evidence};
  return {ok: true, status: 'passed', reason: null, evidence};
}

/**
 * Run the state-first Lenny dialogue advance over injected adapters.
 *
 * Required: `readUi` (projected QA UI), `readStatus` (projected QA status),
 * `readDom` (projected DOM observation or null), `tap({x,y,role})`, `record`,
 * `sleep(ms)`; optional `overlay({action,args})` interface fallback and
 * `onState(name, context)`. `options.maxDialogueSteps` bounds real taps and
 * `options.answerPolls` bounds each settle/consume wait (pollMs each);
 * `options.resumeFromOpenDialogue` continues from an already open dialogue
 * breakpoint (no speak tap, no reset) after verifying QA open + guide.done.
 * Returns `{ok,status,reason,steps,taskState,textInfo,evidence,terminal}`;
 * never claims success without an observed `guide.done` delta and clean
 * terminal state. Throws only canonical `<kind>: <kebab-code>` reasons.
 */
export async function advanceLennyDialogue({
  readUi, readStatus, readDom = async () => null, tap, overlay = null,
  record = async () => {}, sleep = async () => {}, onState = null, options = {},
} = {}) {
  for (const [name, fn] of Object.entries({readUi, readStatus, readDom, tap, record, sleep}))
    if (typeof fn !== 'function') throw new Error('env-block: lenny-dialogue-arguments-invalid');
  if (onState !== null && typeof onState !== 'function') throw new Error('env-block: lenny-dialogue-arguments-invalid');
  const o = {...DEFAULT_OPTIONS, ...options};
  if (!Number.isSafeInteger(o.maxDialogueSteps) || o.maxDialogueSteps < 1 || o.maxDialogueSteps > 20 ||
      !Number.isSafeInteger(o.maxPolls) || o.maxPolls < 1 || o.maxPolls > 200 ||
      !Number.isSafeInteger(o.answerPolls) || o.answerPolls < 0 || o.answerPolls > 200 ||
      !Number.isSafeInteger(o.minSegments) || o.minSegments < 1 || o.minSegments > o.maxDialogueSteps ||
      (o.resumeFromOpenDialogue !== undefined && typeof o.resumeFromOpenDialogue !== 'boolean'))
    throw new Error('env-block: lenny-dialogue-options-invalid');
  const beforeStatus = await readStatus();
  let steps = [], textInfos = [], terminal = null, afterUi = null, afterStatus = null;
  let dialogueOpened = false;
  const reasonOf = message => {
    const text = typeof message === 'string' ? message : '';
    return /^(env-block|data-precondition|oracle-invalid|input-invalid|biz-fail|needs-human): [a-z0-9-]+$/.test(text)
      ? text : 'biz-fail: lenny-dialogue-failed';
  };
  try {
    if (o.resumeFromOpenDialogue === true) {
      // Breakpoint regression: continue the state machine from an already open
      // dialogue without any reset, direct entry, walk, facing or speak tap.
      const entryUi = await readUi();
      const entryStatus = await readStatus();
      if (entryUi?.dialogue?.open !== true)
        throw new Error('data-precondition: lenny-dialogue-resume-not-open');
      if (!Array.isArray(entryStatus?.guide?.done))
        throw new Error('oracle-invalid: guide-done-unexposed');
      dialogueOpened = true;
      await record({stage: 'lenny-dialogue-resumed', typing: entryUi.dialogue.typing ?? null,
        optionsVisible: entryUi.dialogue.optionsVisible ?? null});
      await onState?.('dialogue-resumed', {});
    } else {
      const entryUi = await readUi();
      const menu = evaluateLennyMenu(entryUi);
      if (!menu.ok) throw new Error(menu.reason);
      const dom = await readDom();
      const target = findLennySpeakTarget(dom, menu.optionId);
      if (target) {
        const receipt = await tap({x: target.x, y: target.y, role: 'open'});
        if (receipt?.delivered !== true || receipt?.released !== true)
          throw new Error('input-invalid: lenny-speak-tap-unverified');
        await record({stage: 'lenny-speak-tap', menuId: menu.menuId, optionId: target.optionId,
          x: target.x, y: target.y, delivered: true});
      } else if (overlay && typeof overlay.act === 'function') {
        const receipt = await overlay.act({action: 'ctl.interact', args: {menu: menu.menuId, option: menu.optionId}});
        if (receipt?.sent !== true) throw new Error('input-invalid: lenny-speak-interface-unverified');
        await record({stage: 'lenny-speak-interface', menuId: menu.menuId, optionId: menu.optionId});
      } else throw new Error('input-invalid: lenny-speak-rect-unexposed');

      for (let poll = 0; poll < o.maxPolls && !dialogueOpened; poll++) {
        const ui = await readUi();
        if (ui?.dialogue?.open === true) {
          dialogueOpened = true;
          await onState?.('dialogue-open', {menuId: menu.menuId, optionId: menu.optionId});
          break;
        }
        await sleep(o.pollMs);
      }
      if (!dialogueOpened) throw new Error('biz-fail: lenny-dialogue-not-opened');
    }

    const turns = await runDialogueTurns({
      readUi, readStatus, readDom, tap, record, sleep, onState,
      isTerminal: ({status}) => Array.isArray(status?.guide?.done) &&
        status.guide.done.includes(LENNY_TALK_STEP) ? 'task-state-advanced' : null,
      reasons: TURN_REASONS,
      options: {maxSteps: o.maxDialogueSteps, pollMs: o.pollMs, settleMs: o.settleMs,
        maxPolls: o.maxPolls, answerPolls: o.answerPolls},
    });
    ({terminal, steps, textInfos, afterUi, afterStatus} = turns);

    for (let poll = 0; poll < o.maxPolls; poll++) {
      afterUi = await readUi();
      afterStatus = await readStatus();
      if (afterUi?.dialogue?.open === false) break;
      await sleep(o.pollMs);
    }
    const outcome = evaluateLennyOutcome({beforeStatus, afterStatus, afterUi, dialogueOpened,
      advances: textInfos.length, minSegments: o.minSegments});
    await onState?.(outcome.ok ? 'dialogue-advanced' : 'dialogue-failed', {terminal, outcome});
    return {
      ok: outcome.ok, status: outcome.ok ? 'passed' : outcome.status,
      reason: outcome.ok ? null : outcome.reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [],
        added: outcome.evidence.lennyTalk ? [LENNY_TALK_STEP] : [],
        lennyStartOracle: outcome.evidence.lennyStartOracle},
      textInfo: textInfos, evidence: outcome.evidence,
    };
  } catch (error) {
    const reason = reasonOf(error?.message);
    await record({stage: 'lenny-dialogue-error', reason, error: sanitizeError(error)});
    await onState?.('dialogue-failed', {reason});
    return {ok: false, status: reason.split(': ')[0], reason, terminal, steps,
      taskState: {before: Array.isArray(beforeStatus?.guide?.done) ? beforeStatus.guide.done : [],
        after: Array.isArray(afterStatus?.guide?.done) ? afterStatus.guide.done : [], added: [],
        lennyStartOracle: 'oracle-invalid: lenny-start-unexposed'},
      textInfo: textInfos, evidence: null};
  }
}
