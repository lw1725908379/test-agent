/**
 * Shared, business-agnostic Android dialogue state machine (flows layer).
 *
 * Pure predicates plus one dependency-injected two-phase turn runner:
 * settled-answer-ready -> real tap -> consumed -> next settled state. Only
 * authoritative QA/DOM states are consulted: `dialogue.open`, `typing`,
 * `optionsVisible`, `optionsWrapHidden`, `guide`-like terminal callback,
 * semantic answer ids, disabled/locked flags and device-pixel rects. Display
 * text is never compared, guessed or asserted; `dialogueTextInfo` is info-only.
 *
 * Product oracles: `game/src/ui-mobile/panels/dialogue.ts` hides options while
 * the typewriter settles (`optionsVisible = st.settled`, `typing = !settled`),
 * `game/src/ui-shared/prefs.ts:577` bounds that settle by msPerChar, and
 * `game/src/ui-mobile/panels/dialogue.ts` `use()` either plays `a.next` or
 * closes the panel. This is the same state-driven, no-fixed-sleep shape as
 * `flows/prison-broker.mjs:1310` (`typing -> answer-ready`) and its
 * `waitAfterTap` guard, but without any story/sceneToken/text contract so that
 * already-verified specs are not coupled to this module.
 *
 * No I/O, no DOM/game writes and no credentials: every read, tap, sleep,
 * evidence record and terminal predicate is injected by the caller.
 */
/** Bounded, validated budgets for the shared state machine. */
export const DIALOGUE_STATE_DEFAULTS = Object.freeze({
  maxSteps: 6, pollMs: 150, settleMs: 150, maxPolls: 40, answerPolls: 40,
});
/** Canonical reasons; callers may override with their own business vocabulary. */
export const DIALOGUE_REASONS = Object.freeze({
  argumentsInvalid: 'env-block: dialogue-arguments-invalid',
  optionsInvalid: 'env-block: dialogue-options-invalid',
  answerUnexposed: 'oracle-invalid: dialogue-answer-unexposed',
  answerSettleTimeout: 'biz-fail: dialogue-answer-settle-timeout',
  consumeTimeout: 'biz-fail: dialogue-consume-timeout',
  stepLimit: 'biz-fail: dialogue-step-limit',
  tapUnverified: 'input-invalid: dialogue-answer-tap-unverified',
});

/** Coerce a finite integer device-pixel coordinate, or null. Pure. */
function devicePx(value) {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Safe text-as-info projection; never used as an assertion. Pure.
 * @param {Object} ui projected QA UI
 */
export function dialogueTextInfo(ui) {
  return {
    speaker: typeof ui?.dialogue?.speaker === 'string' ? ui.dialogue.speaker.slice(0, 80) : null,
    line: typeof ui?.dialogue?.line === 'string' ? ui.dialogue.line.slice(0, 400) : null,
    answers: (Array.isArray(ui?.dialogue?.answers) ? ui.dialogue.answers : [])
      .slice(0, 16).map(item => typeof item?.text === 'string' ? item.text.slice(0, 120) : ''),
  };
}

/**
 * Semantic identity of the current answer state: ids, device rects and enabled
 * flags only. No display text. Detects a consumed/next dialogue state without
 * guessing labels or comparing lines. Pure.
 * @param {Object} ui projected QA UI
 * @returns {string}
 */
export function dialogueAnswerKey(ui) {
  const answers = Array.isArray(ui?.dialogue?.answers) ? ui.dialogue.answers.slice(0, 32) : [];
  return JSON.stringify(answers.map(item => [
    item?.id ?? null, item?.rect?.devCx ?? null, item?.rect?.devCy ?? null,
    item?.disabled === true, item?.locked === true,
  ]));
}

/** Authoritative QA settle state of the dialogue choice view. Pure. */
export function dialogueSettled(ui) {
  const d = ui?.dialogue;
  if (!d || d.open !== true || d.typing === true) return false;
  // `optionsVisible` is authoritative when exposed; an unexposed field falls
  // back to the rect-based answer gate in selectDialogueAnswer, never to text.
  return d.optionsVisible === true || d.optionsVisible === null || d.optionsVisible === undefined;
}

/** True once a real tap is provably consumed by the product state machine. Pure. */
export function dialogueConsumed({ui = null, dom = null, tappedKey = null} = {}) {
  if (tappedKey === null) return true;
  return ui?.dialogue?.typing === true || ui?.dialogue?.optionsVisible === false ||
    dom?.dialogue?.typingAttr === true || dom?.dialogue?.optionsVisible === false ||
    dom?.dialogue?.optionsWrapHidden === true || dialogueAnswerKey(ui) !== tappedKey;
}

/**
 * Pick the first visible, enabled dialogue answer with a real device rect.
 * DOM answers (projectBrokerDomObservation) are preferred; QA `/__qa/ui`
 * answers are a read-only fallback. Pure and fail-closed: a missing/questionable
 * answer never becomes a guessed tap target.
 * @param {{qaUi:Object, dom:Object|null}} snapshots
 * @returns {{ok:boolean, reason:string|null, candidate:Object|null, source:string|null}}
 */
export function selectDialogueAnswer({qaUi = null, dom = null} = {}) {
  const domAnswers = Array.isArray(dom?.dialogue?.answers) ? dom.dialogue.answers : [];
  const domCandidate = domAnswers.find(item => item?.clickable === true && item?.visible === true &&
    devicePx(item?.rect?.devCx) !== null && devicePx(item?.rect?.devCy) !== null);
  if (domCandidate) return {ok: true, reason: null, candidate: {
    x: devicePx(domCandidate.rect.devCx), y: devicePx(domCandidate.rect.devCy),
    id: domCandidate.id ?? null, text: domCandidate.text ?? '', disabled: false, locked: false,
  }, source: 'dom'};
  const qaAnswers = Array.isArray(qaUi?.dialogue?.answers) ? qaUi.dialogue.answers : [];
  const qaCandidate = qaAnswers.find(item => item?.disabled !== true && item?.locked !== true &&
    devicePx(item?.rect?.devCx) !== null && devicePx(item?.rect?.devCy) !== null);
  if (qaCandidate) return {ok: true, reason: null, candidate: {
    x: devicePx(qaCandidate.rect.devCx), y: devicePx(qaCandidate.rect.devCy),
    id: qaCandidate.id ?? null, text: qaCandidate.text ?? '', disabled: false, locked: false,
  }, source: 'qa'};
  return {ok: false, reason: DIALOGUE_REASONS.answerUnexposed, candidate: null, source: null};
}

/**
 * Run the shared two-phase dialogue turn state machine over injected adapters.
 *
 * `isTerminal({ui, status})` returns a terminal name (never display text) for
 * business-specific task advancement; `ui.dialogue.open !== true` is always a
 * `dialogue-closed` terminal. `options.maxSteps` bounds real answer taps and
 * `options.answerPolls` bounds each settle/consume wait. Throws only canonical
 * `<kind>: <kebab-code>` reasons; returns observed turns, info-only segments
 * and the last authoritative snapshots for the caller's outcome evaluation.
 *
 * @returns {{terminal:string, steps:Object[], textInfos:Object[], afterUi:Object|null, afterStatus:Object|null}}
 */
export async function runDialogueTurns({
  readUi, readStatus, readDom = async () => null, tap,
  record = async () => {}, sleep = async () => {}, onState = null,
  isTerminal = null, reasons = {}, options = {},
} = {}) {
  for (const [name, fn] of Object.entries({readUi, readStatus, readDom, tap, record, sleep}))
    if (typeof fn !== 'function') throw new Error(DIALOGUE_REASONS.argumentsInvalid);
  if (onState !== null && typeof onState !== 'function') throw new Error(DIALOGUE_REASONS.argumentsInvalid);
  const o = {...DIALOGUE_STATE_DEFAULTS, ...options};
  if (!Number.isSafeInteger(o.maxSteps) || o.maxSteps < 1 || o.maxSteps > 20 ||
      !Number.isSafeInteger(o.maxPolls) || o.maxPolls < 1 || o.maxPolls > 200 ||
      !Number.isSafeInteger(o.answerPolls) || o.answerPolls < 0 || o.answerPolls > 200 ||
      !Number.isSafeInteger(o.pollMs) || o.pollMs < 1 || o.pollMs > 5000 ||
      !Number.isSafeInteger(o.settleMs) || o.settleMs < 0 || o.settleMs > 10000)
    throw new Error(DIALOGUE_REASONS.optionsInvalid);
  const r = {...DIALOGUE_REASONS, ...reasons};
  const terminalOf = ({ui, status}) => {
    // A caller-injected business terminal is more specific than the generic
    // closed-panel terminal (the product may close the panel and advance the
    // task in the same observed frame).
    const business = typeof isTerminal === 'function' ? isTerminal({ui, status}) : null;
    if (business) return business;
    return ui?.dialogue?.open !== true ? 'dialogue-closed' : null;
  };
  let terminal = null, tappedKey = null, consumed = true, afterUi = null, afterStatus = null;
  const steps = [], textInfos = [];
  for (let step = 1; step <= o.maxSteps; step++) {
    let ui = null, status = null, selection = null, readyPolls = 0, consumePolls = 0;
    // Phase A: wait until the previous tap is consumed by the product state
    // machine (typewriter restart, hidden options, new answer state or
    // terminal). This prevents tapping the same settled answer twice.
    while (tappedKey !== null && !consumed && consumePolls <= o.answerPolls) {
      ui = await readUi(); status = await readStatus();
      afterUi = ui; afterStatus = status;
      terminal = terminalOf({ui, status});
      if (terminal) break;
      if (dialogueConsumed({ui, dom: await readDom(), tappedKey})) { consumed = true; break; }
      if (consumePolls === o.answerPolls) break;
      consumePolls++;
      await record({stage: 'dialogue-consume-wait', step, poll: consumePolls,
        typing: ui?.dialogue?.typing ?? null, optionsVisible: ui?.dialogue?.optionsVisible ?? null});
      await sleep(o.pollMs);
    }
    if (!terminal && !consumed) throw new Error(r.consumeTimeout);

    // Phase B: wait for the next settled answer state (product typewriter
    // finished + a real device rect), then tap once. Text is never consulted.
    if (!terminal) for (let poll = 0; poll <= o.answerPolls; poll++) {
      ui = await readUi(); status = await readStatus();
      afterUi = ui; afterStatus = status;
      readyPolls = poll;
      terminal = terminalOf({ui, status});
      if (terminal) break;
      const domState = dialogueSettled(ui) ? await readDom() : null;
      if (dialogueSettled(ui) && domState?.dialogue?.typingAttr !== true) {
        selection = selectDialogueAnswer({qaUi: ui, dom: domState});
        if (selection.ok) break;
      }
      if (poll === o.answerPolls) break;
      await record({stage: 'dialogue-answer-settle-wait', step, poll: poll + 1,
        typing: ui?.dialogue?.typing ?? null, optionsVisible: ui?.dialogue?.optionsVisible ?? null,
        reason: selection?.reason ?? 'dialogue-not-settled'});
      await sleep(o.pollMs);
    }
    textInfos.push(dialogueTextInfo(ui));
    if (terminal) break;
    if (!selection?.ok) throw new Error(r.answerSettleTimeout);
    const receipt = await tap({x: selection.candidate.x, y: selection.candidate.y, role: 'answer'});
    if (receipt?.delivered !== true || receipt?.released !== true) throw new Error(r.tapUnverified);
    steps.push({step, via: 'touch', answerIndex: selection.candidate.id, x: selection.candidate.x,
      y: selection.candidate.y, source: selection.source, readyPolls, consumePolls,
      textInfo: textInfos.at(-1)});
    await record({stage: 'dialogue-answer-tap', step, x: selection.candidate.x, y: selection.candidate.y,
      answerId: selection.candidate.id, source: selection.source, readyPolls, consumePolls,
      textInfo: textInfos.at(-1)});
    await onState?.('answer-observed', {step, answerId: selection.candidate.id});
    tappedKey = dialogueAnswerKey(ui);
    consumed = false;
    await sleep(o.settleMs);
  }
  if (!terminal) throw new Error(r.stepLimit);
  return {terminal, steps, textInfos, afterUi, afterStatus};
}
