/**
 * Offline deterministic tests for the ROW-012 broker first-dialogue state
 * machine and reusable ROW-013 turn contract. All readers, clock, sleep, touch
 * and log recording are injected; no device, network, game state or real
 * long-running timer is used. Covers reach/entry/open/typing/answer/outcome
 * happy path and every listed counterexample.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BROKER_TALK_CONTRACT, evaluateBrokerReach, evaluateBrokerEntry, validateBrokerUiSnapshot,
  evaluateBrokerDialogueOpen, evaluateDialogueAnswerSelection, evaluateBrokerStorySnapshot,
  runFirstBrokerDialogue, runBrokerDialogueTurn, BROKER_DIALOGUE_DEFAULTS,
} from './prison-broker.mjs';
import {buildBrokerReadSnapshot} from '../device/broker-ui.mjs';
import {projectQaUi} from '../device/qa-diag.mjs';

const sceneToken = 'a'.repeat(32);
const viewport = {cssW: 1188, cssH: 540, dpr: 2, widthPx: 2376, heightPx: 1080};
const displayMapping = {ok: true, viewport: {width: 2376, height: 1080, dpr: 2}, display: {width: 2376, height: 1080}, rotation: 0};
const entryRect = {x: 700, y: 300, w: 280, h: 70, cx: 840, cy: 335, devCx: 1680, devCy: 670};
const answerRect = {x: 800, y: 400, w: 300, h: 60, cx: 950, cy: 430, devCx: 1900, devCy: 860};
const state = (over = {}) => ({locId: 'prison', downstream: true, kol: 0, spit: 0, escaped: 0, guideDone: [], ...over});
const reach = (over = {}) => ({
  ok: true, walkStatus: 'arrived-at-stand-point', arrivedAtStand: true, liveReach: 'reachable',
  targetId: 'tattooist', inputReleased: true, playerStable: true,
  binding: {sceneToken, connectionId: 'wire:7:init:2', sceneInstance: 'prison:wire:7:init:2',
    actorId: 42, sceneLocId: 'prison', accountMatch: true, connectionStable: true,
    agentGenerationStable: true, statusReady: true},
  ...over,
});
const answer = (text, over = {}) => ({
  index: 0, id: 'opt-0', text, hint: null, disabled: false, locked: false, selected: false,
  visible: true, clickable: true, obscured: false, rect: {...answerRect}, ...over,
});
const entryUi = (mutate = null) => {
  const snap = {
    ok: true, sceneToken, binding: {sceneToken}, viewport, displayMapping,
    conflicts: [], panelsOpen: false, topPanel: null, sources: {qaUi: true, dom: true},
    dialogue: {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [],
      sources: {qa: true, dom: true}, conflicts: []},
    hud: {menu: {id: 'inter:tattooist', title: '烙印经纪人', selectedIndex: 0,
      options: [{index: 0, id: 'speak', targetId: null, text: '交谈', blocked: null}]}, targets: []},
    entryControls: [{menuId: 'inter:tattooist', optionId: 'speak', targetId: null, text: '烙印经纪人 交谈',
      ariaLabel: '烙印经纪人 交谈', state: 'use', disabled: false, busy: false, clickable: true,
      visible: true, obscured: false, rect: {...entryRect}, source: 'dom'}],
  };
  if (mutate) mutate(snap);
  return snap;
};
const dialogueUi = ({typing = false, answers = [answer('行吧……')], mutate = null} = {}) => {
  const snap = {
    ok: true, sceneToken, binding: {sceneToken}, viewport, displayMapping,
    conflicts: [], panelsOpen: true, topPanel: 'dialogue', sources: {qaUi: true, dom: true},
    dialogue: {
      open: true, speaker: '烙印经纪人', line: typing ? '瞧瞧这是谁！' : '瞧瞧这是谁！新面孔！',
      typing, optionsVisible: !typing, answers: typing ? [] : answers,
      domTyping: typing, domAffordance: {present: true, visible: typing, rect: null},
      sources: {qa: true, dom: true}, conflicts: [],
    },
    hud: {menu: null, targets: []}, entryControls: [],
  };
  if (mutate) mutate(snap);
  return snap;
};
const closedUi = (mutate = null) => {
  const snap = dialogueUi({typing: false, answers: [], mutate: s => {
    s.panelsOpen = false; s.topPanel = null;
    s.dialogue = {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [],
      domTyping: false, domAffordance: null, sources: {qa: true, dom: true}, conflicts: []};
  }});
  if (mutate) mutate(snap);
  return snap;
};
const story = (st, over = {}) => ({
  usable: true, reason: null, blockers: [], state: st, sceneToken,
  binding: {accountMatch: true, connectionStable: true, agentGenerationStable: true,
    actorStable: true, sceneStable: true, statusReady: true},
  clock: {afterMonoMs: null, outputAgeUpperMs: 20},
  ...over,
});
const makeClock = (start = 1000) => {
  let t = start;
  return {now: () => t, sleep: async ms => { t += Math.max(0, ms); }, advance: ms => { t += ms; }};
};
const scriptedUi = (clock, list) => {
  let i = 0;
  return async () => {
    const item = list[Math.min(i, list.length - 1)];
    i += 1;
    const base = typeof item === 'function' ? item(i) : item;
    const snapshot = structuredClone(base);
    return {
      ...snapshot,
      sampleSeq: snapshot.sampleSeq ?? i,
      sampledAtMonoMs: snapshot.sampledAtMonoMs ?? clock.now(),
      ageMsUpper: snapshot.ageMsUpper ?? 5,
    };
  };
};
const scriptedStory = (clock, list) => {
  let i = 0;
  return async () => {
    const item = list[Math.min(i, list.length - 1)];
    i += 1;
    const base = typeof item === 'function' ? item(i) : item;
    const out = structuredClone(base);
    if (out.clock && out.clock.afterMonoMs === null) out.clock.afterMonoMs = 100 + i * 10;
    return out;
  };
};
const fakeTouch = (clock, {onTap = null} = {}) => {
  const taps = [];
  let releaseCalls = 0;
  const touch = {
    async tap(request) {
      taps.push({...request});
      if (onTap) return onTap(request, taps.length, clock);
      return {delivered: true, released: true, cancelled: false, touchRequests: 1, atMonoMs: clock.now(), method: 'fake-tap'};
    },
    async release() { releaseCalls += 1; return {released: true}; },
  };
  return {touch, taps, get releaseCalls() { return releaseCalls; }};
};
const happyScript = ({answerText = '行吧……', finalStory = () => story(state({kol: 1, guideDone: ['prison_talk']}))} = {}) => {
  const clock = makeClock(1000);
  const ui = [
    entryUi(), entryUi(),
    dialogueUi({typing: true}),
    dialogueUi({typing: true}),
    dialogueUi({typing: false, answers: [answer(answerText)]}),
    dialogueUi({typing: false, answers: [answer(answerText)]}),
    closedUi(),
  ];
  const stories = [story(state()), story(state()), finalStory()];
  return {clock, ui, stories};
};
const run = (script, overrides = {}) => {
  const touchBundle = overrides.touchBundle ?? fakeTouch(script.clock);
  const events = [];
  const hooks = [];
  const getters = {
    readReach: overrides.readReach ?? (async () => reach()),
    readUi: overrides.readUi ?? scriptedUi(script.clock, script.ui),
    readStory: overrides.readStory ?? scriptedStory(script.clock, script.stories),
    touch: overrides.touch ?? touchBundle.touch,
    clock: overrides.clock ?? script.clock.now,
    sleep: overrides.sleep ?? script.clock.sleep,
    record: overrides.record ?? (async event => events.push(event)),
    onState: overrides.onState ?? (async (name, context) => hooks.push({name, context})),
    signal: overrides.signal,
    overlay: overrides.overlay ?? null,
    options: {pollMs: 5, tapTimeoutMs: 20, releaseTimeoutMs: 20, ...overrides.options},
  };
  const promise = (overrides.runner ?? runFirstBrokerDialogue)(getters);
  return {promise, touchBundle, events, hooks, getters};
};

test('happy path: reach -> entry -> one open tap -> typing -> unique answer tap -> kol 0->1 + guide', async () => {
  const script = happyScript();
  const {promise, touchBundle, events, hooks} = run(script);
  const result = await promise;
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.ok, true);
  assert.deepEqual(result.states, ['broker-reachable', 'entry-ready', 'open-requested', 'dialogue-open',
    'typing', 'answer-ready', 'answer-requested', 'outcome-observed']);
  assert.equal(result.open.openedByThisRun, true);
  assert.equal(result.open.transition, 'closed-to-open');
  assert.equal(result.open.alreadyOpen, false);
  assert.equal(result.open.receipt.released, true);
  assert.equal(result.answer.clicked, true);
  assert.equal(result.answer.candidate.text, '行吧……');
  assert.equal(result.answer.requested, true);
  assert.equal(result.answer.receipt.released, true);
  assert.equal(result.storyBefore.stateSummary.kol, 0);
  assert.equal(result.storyAfter.stateSummary.kol, 1);
  assert.deepEqual(result.storyAfter.stateSummary.guideDone, ['prison_talk']);
  assert.equal(result.outcome.ui.closed, true);
  assert.equal(result.outcome.storyVerified, true);
  assert.equal(result.outcome.guideDoneOk, true);
  assert.equal(result.touchRequests, 2);
  assert.deepEqual(touchBundle.taps.map(t => [t.role, t.x, t.y]), [
    ['open', entryRect.devCx, entryRect.devCy],
    ['answer', answerRect.devCx, answerRect.devCy],
  ]);
  assert.deepEqual(result.cleanup.receipts.map(r => [r.role, r.released, r.touchRequests]), [
    ['open', true, 1], ['answer', true, 1],
  ]);
  assert.equal(result.cleanup.touchRelease, 'verified');
  assert.equal(result.cleanup.panelsClosedByThisFlow, 0);
  assert.equal(result.cleanup.unknownPanelsTouched, false);
  assert.deepEqual(hooks.map(h => h.name), ['entry-ready', 'dialogue-open', 'answer-outcome']);
  assert.ok(events.some(e => e.stage === 'open-requested'));
  assert.ok(events.some(e => e.stage === 'answer-requested'));
  assert.ok(events.some(e => e.stage === 'cleanup'));
  assert.equal(/account-secret|openid|password|serial/i.test(JSON.stringify(result)), false);
});

test('localized exact answer label is accepted; near-miss punctuation is not', async () => {
  const en = happyScript({answerText: 'Alright...'});
  const enResult = await run(en).promise;
  assert.equal(enResult.status, 'passed', JSON.stringify(enResult));
  const near = happyScript({answerText: '行吧...'});
  const nearRun = run(near);
  const nearResult = await nearRun.promise;
  assert.equal(nearResult.ok, false);
  assert.ok(nearResult.reason.includes('expected-answer-not-found'), nearResult.reason);
  assert.equal(nearRun.touchBundle.taps.length, 1, 'no answer tap when label does not exactly match');
});

test('already-open is reported separately without tap or fake closed->open', async () => {
  const clock = makeClock(1000);
  const open = dialogueUi({typing: false, answers: [answer('行吧……')]});
  const {promise, touchBundle} = run({clock, ui: [open], stories: [story(state())]});
  const result = await promise;
  assert.equal(result.status, 'already-open');
  assert.equal(result.ok, false);
  assert.equal(result.open.alreadyOpen, true);
  assert.equal(result.open.clicked, false);
  assert.equal(result.open.openedByThisRun, false);
  assert.equal(touchBundle.taps.length, 0);
  assert.equal(result.cleanup.touchRelease, 'not-attempted');
});

test('unreachable, not-arrived, unreleased input or wrong target stop before any UI/touch', async () => {
  for (const override of [
    {liveReach: 'blocked'}, {arrivedAtStand: false}, {walkStatus: 'walk-stuck'},
    {inputReleased: false}, {playerStable: false}, {targetId: 'prison_spit'},
    {binding: {...reach().binding, accountMatch: false}},
    {binding: {...reach().binding, connectionStable: false}},
    {binding: {...reach().binding, sceneToken: 'b'.repeat(32)}},
  ]) {
    const script = happyScript();
    let uiCalls = 0, storyCalls = 0;
    const touch = fakeTouch(script.clock);
    const result = await run(script, {
      readReach: async () => reach(override),
      readUi: async () => { uiCalls += 1; return entryUi(); },
      readStory: async () => { storyCalls += 1; return story(state()); },
      touch: touch.touch,
      options: {expectedSceneToken: sceneToken},
    }).promise;
    assert.equal(result.ok, false);
    assert.ok(['precondition-failed', 'session-changed'].includes(result.status), `${result.status} ${result.reason}`);
    assert.equal(uiCalls, 0);
    assert.equal(storyCalls, 0);
    assert.equal(touch.taps.length, 0);
  }
  assert.equal(evaluateBrokerReach(reach({liveReach: 'blocked'})).ok, false);
  assert.equal(evaluateBrokerReach(reach()).status, 'broker-reachable');
});

test('entry gate rejects wrong NPC, missing/ambiguous candidates, disabled/locked/obscured and stale/moved controls', async () => {
  assert.equal(evaluateBrokerEntry(entryUi()).ok, true);
  const wrong = entryUi(s => { s.hud.menu.id = 'inter:prison_spit'; });
  assert.equal(evaluateBrokerEntry(wrong).reason, 'data-precondition: broker-entry-wrong-target');
  const noPrompt = entryUi(s => { s.hud.menu = null; });
  assert.equal(evaluateBrokerEntry(noPrompt).retriable, true);
  const noDom = entryUi(s => { s.sources.dom = false; s.entryControls = []; });
  assert.equal(evaluateBrokerEntry(noDom).reason, 'oracle-invalid: broker-entry-dom-unverified');
  const twoSpeak = entryUi(s => { s.hud.menu.options.push({index: 1, id: 'speak', text: '交谈', blocked: null}); });
  assert.equal(evaluateBrokerEntry(twoSpeak).reason, 'needs-human: broker-entry-ambiguous');
  const twoControls = entryUi(s => { s.entryControls.push({...s.entryControls[0], rect: {...entryRect, devCx: 1700}}); });
  assert.equal(evaluateBrokerEntry(twoControls).reason, 'needs-human: broker-entry-ambiguous');
  const blocked = entryUi(s => { s.hud.menu.options[0].blocked = '暂不可用'; });
  assert.equal(evaluateBrokerEntry(blocked).reason, 'data-precondition: broker-entry-speak-disabled');
  const locked = entryUi(s => { s.entryControls[0].state = 'locked'; s.entryControls[0].disabled = true; s.entryControls[0].clickable = false; });
  assert.equal(evaluateBrokerEntry(locked).reason, 'data-precondition: broker-entry-speak-disabled');
  const obscured = entryUi(s => { s.entryControls[0].obscured = true; });
  assert.equal(evaluateBrokerEntry(obscured).reason, 'data-precondition: broker-entry-obscured');
  const unverifiedObscure = entryUi(s => { s.entryControls[0].obscured = null; });
  assert.equal(evaluateBrokerEntry(unverifiedObscure).reason, 'data-precondition: broker-entry-control-unverifiable');
  const conflict = entryUi(s => { s.conflicts = ['answer-coordinate-mismatch']; });
  assert.equal(evaluateBrokerEntry(conflict).reason, 'oracle-invalid: broker-ui-conflict');
  const wrongTitle = entryUi(s => { s.hud.menu.title = '陌生人'; });
  assert.equal(evaluateBrokerEntry(wrongTitle).reason, 'data-precondition: broker-entry-title-unverified');

  // Flow: wrong target stops with zero taps.
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const result = await run({clock, ui: [entryUi(s => { s.hud.menu.id = 'inter:prison_spit'; })], stories: [story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'entry-unavailable');
    assert.equal(touch.taps.length, 0);
  }
  // Flow: control moved between entry-ready and fresh pre-tap read stops with zero taps.
  {
    const clock = makeClock(1000);
    const moved = entryUi(s => { s.entryControls[0].rect = {...entryRect, devCx: entryRect.devCx + 30}; });
    const touch = fakeTouch(clock);
    const result = await run({clock, ui: [entryUi(), moved], stories: [story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'data-precondition: broker-entry-control-moved');
    assert.equal(touch.taps.length, 0);
  }
});

test('stale sample, replayed sequence, connection change and viewport/rect gaps fail closed', async () => {
  const clock = makeClock(1000);
  const stale = entryUi(s => { s.sampledAtMonoMs = clock.now() - 5000; });
  const staleResult = await run({clock, ui: [stale], stories: [story(state())]}).promise;
  assert.equal(staleResult.ok, false);
  assert.equal(staleResult.status, 'sample-invalid');
  assert.ok(staleResult.reason.includes('broker-ui-sample-invalid'));

  const clock2 = makeClock(1000);
  const replay = entryUi(s => { s.sampleSeq = 2; });
  const touch = fakeTouch(clock2);
  const replayResult = await run({clock: clock2, ui: [replay, replay], stories: [story(state())]}, {touch: touch.touch}).promise;
  assert.equal(replayResult.ok, false);
  assert.equal(replayResult.status, 'sample-invalid');
  assert.equal(touch.taps.length, 0);

  const clock3 = makeClock(1000);
  const switched = entryUi(s => { s.binding = {sceneToken: 'b'.repeat(32)}; });
  const result3 = await run({clock: clock3, ui: [entryUi(), switched], stories: [story(state())]}).promise;
  assert.equal(result3.ok, false);
  assert.equal(result3.status, 'session-changed');
  assert.equal(result3.reason, 'oracle-invalid: broker-session-changed');

  assert.equal(validateBrokerUiSnapshot({...entryUi(), sampleSeq: 1, sampledAtMonoMs: 990, ageMsUpper: 10}, {nowMs: 1000}).ok, true);
  assert.equal(validateBrokerUiSnapshot(entryUi(s => { s.viewport = {...viewport, widthPx: 1000}; }), {nowMs: 1000}).ok, false);
  assert.equal(validateBrokerUiSnapshot(entryUi(s => { s.displayMapping = {ok: false, reason: 'x'}; }), {nowMs: 1000}).ok, false);
  const clipped = entryUi(s => { s.entryControls[0].rect = {...entryRect, devCx: 9999}; });
  assert.equal(evaluateBrokerEntry(clipped).reason, 'data-precondition: broker-entry-control-unverifiable');
});

test('UI not changing after open tap stops after one tap with no automatic retry', async () => {
  const clock = makeClock(1000);
  const touch = fakeTouch(clock);
  const {promise} = run({clock, ui: [entryUi(), entryUi(), entryUi()], stories: [story(state())]}, {touch: touch.touch, options: {dialogueOpenTimeoutMs: 25}});
  const result = await promise;
  assert.equal(result.ok, false);
  assert.equal(result.status, 'open-unverified');
  assert.equal(result.reason, 'data-precondition: dialogue-open-not-observed');
  assert.equal(touch.taps.length, 1);
  assert.equal(result.open.clicked, true);
  assert.equal(result.open.openedByThisRun, null);
  assert.equal(result.open.transition, null);
});

test('typing not finished or options not visible times out without answer tap', async () => {
  const clock = makeClock(1000);
  const touch = fakeTouch(clock);
  const ui = [entryUi(), entryUi(), dialogueUi({typing: true}), dialogueUi({typing: true})];
  const result = await run({clock, ui, stories: [story(state()), story(state())]},
    {touch: touch.touch, options: {answerReadyTimeoutMs: 30, pollMs: 5}}).promise;
  assert.equal(result.ok, false);
  assert.equal(result.status, 'timeout');
  assert.equal(result.reason, 'data-precondition: answer-options-timeout');
  assert.equal(touch.taps.length, 1, 'only the open tap');
  assert.equal(result.typing.observed, true);
  assert.equal(result.answer, null);

  const optionsHidden = dialogueUi({typing: false, mutate: s => { s.dialogue.optionsVisible = false; }});
  assert.equal(evaluateDialogueAnswerSelection(optionsHidden).status, 'typing');
});

test('disabled, locked, obscured, ambiguous, wrong and moved answers stop without tap or double tap', async () => {
  const cases = [
    [{answers: [answer('行吧……', {disabled: true, clickable: false})]}, 'answer-disabled-or-locked'],
    [{answers: [answer('行吧……', {locked: true, clickable: false})]}, 'answer-disabled-or-locked'],
    [{answers: [answer('行吧……', {obscured: true})]}, 'answer-obscured'],
    [{answers: [answer('行吧……', {obscured: null})]}, 'answer-obscured-unverified'],
    [{answers: [answer('行吧……', {clickable: false})]}, 'answer-not-clickable'],
    [{answers: [answer('行吧……', {rect: {...answerRect, devCx: 9999}})]}, 'answer-control-unverifiable'],
    [{answers: [answer('行吧……'), answer('Alright...', {index: 1, id: 'opt-1', rect: {...answerRect, y: 480, devCy: 1020}})]}, 'answer-ambiguous'],
    [{answers: [answer('别的话')]}, 'expected-answer-not-found'],
  ];
  for (const [opts, expectedReason] of cases) {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const ui = [entryUi(), entryUi(), dialogueUi({typing: true}), dialogueUi({typing: false, ...opts}),
      dialogueUi({typing: false, ...opts})];
    const result = await run({clock, ui, stories: [story(state()), story(state())]},
      {touch: touch.touch, options: {answerReadyTimeoutMs: 25}}).promise;
    assert.equal(result.ok, false, JSON.stringify({opts, result: result.reason}));
    assert.ok(String(result.reason).includes(expectedReason), `${JSON.stringify(opts)} => ${result.reason}`);
    assert.equal(touch.taps.length, 1, `no answer tap for ${expectedReason}`);
  }
  // Answer control moves between ready and fresh pre-tap read.
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const moved = dialogueUi({typing: false, answers: [answer('行吧……', {rect: {...answerRect, devCx: answerRect.devCx + 30}})]});
    const result = await run({clock, ui: [entryUi(), entryUi(), dialogueUi({typing: true}),
      dialogueUi({typing: false}), moved], stories: [story(state()), story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'data-precondition: answer-control-moved');
    assert.equal(touch.taps.length, 1);
  }
});

test('historical completion (kol>=1) and session/actor switch before answer stop closed', async () => {
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const uiCalls = [];
    const result = await run({clock, ui: [entryUi()], stories: [story(state({kol: 1, guideDone: ['prison_talk']}))]},
      {readUi: async () => { uiCalls.push(1); return entryUi(); }, touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'precondition-failed');
    assert.equal(result.reason, 'data-precondition: talk-stage-mismatch');
    assert.equal(result.storyInitial.stateSummary.kol, 1);
    assert.equal(uiCalls.length, 0);
    assert.equal(touch.taps.length, 0);
  }
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const switched = dialogueUi({typing: false, answers: [answer('行吧……')], mutate: s => { s.binding = {sceneToken: 'b'.repeat(32)}; }});
    const result = await run({clock, ui: [entryUi(), entryUi(), dialogueUi({typing: true}), switched],
      stories: [story(state()), story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'session-changed');
    assert.equal(result.reason, 'oracle-invalid: broker-session-changed');
    assert.equal(touch.taps.length, 1, 'answer tap prevented after binding change');
  }
  const storyBad = evaluateBrokerStorySnapshot(story(state(), {clock: {afterMonoMs: 10, outputAgeUpperMs: 99999}}), {binding: {sceneToken}});
  assert.equal(storyBad.ok, false);
  assert.equal(storyBad.reason, 'oracle-invalid: broker-story-stale');
});

test('click not delivered, timeout, UP failure and cancellation preserve failure and cleanup state', async () => {
  // Not delivered on open tap.
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock, {onTap: () => ({delivered: false, released: true, cancelled: false, touchRequests: 0, atMonoMs: clock.now()})});
    const result = await run({clock, ui: [entryUi(), entryUi()], stories: [story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'input-failed');
    assert.equal(result.reason, 'input-invalid: broker-touch-not-delivered');
    assert.equal(touch.taps.length, 1);
  }
  // Open tap receipt missing UP release -> unresolved + safety release attempted + no pass.
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock, {onTap: () => ({delivered: true, released: false, cancelled: false, touchRequests: 1, atMonoMs: clock.now()})});
    const result = await run({clock, ui: [entryUi(), entryUi()], stories: [story(state())]}, {touch: touch.touch}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'input-failed');
    assert.equal(result.reason, 'input-invalid: broker-touch-receipt-unverified');
    assert.equal(touch.releaseCalls, 1);
    assert.equal(result.cleanup.touchRelease, 'unverified');
    assert.equal(result.cleanup.unresolved, true);
  }
  // Answer tap timeout (never-resolving promise bounded by small tapTimeoutMs).
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock, {onTap: (request, n) => n === 2 ? new Promise(() => {}) : ({delivered: true, released: true, cancelled: false, touchRequests: 1, atMonoMs: clock.now()})});
    const script = happyScript();
    const result = await run(script, {touch: touch.touch, options: {tapTimeoutMs: 8}}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'input-failed');
    assert.equal(result.reason, 'input-invalid: broker-touch-timeout');
    assert.equal(touch.taps.length, 2);
    assert.equal(touch.releaseCalls, 1, 'bounded safety release attempted once after timeout');
    assert.equal(result.cleanup.touchRelease, 'unverified');
  }
  // Pre-aborted signal: no touch at all.
  {
    const controller = new AbortController();
    controller.abort();
    const script = happyScript();
    const touch = fakeTouch(script.clock);
    const result = await run(script, {touch: touch.touch, signal: controller.signal}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'cancelled');
    assert.equal(result.reason, 'env-block: broker-dialogue-cancelled');
    assert.equal(touch.taps.length, 0);
  }
  // Abort during dialogue-open hook: only open tap; answer tap prevented; cleanup verified.
  {
    const controller = new AbortController();
    const script = happyScript();
    const touch = fakeTouch(script.clock);
    const result = await run(script, {touch: touch.touch, signal: controller.signal,
      onState: async name => { if (name === 'dialogue-open') controller.abort(); }}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'cancelled');
    assert.equal(touch.taps.length, 1);
    assert.equal(result.cleanup.touchRelease, 'verified');
  }
});

test('UI changed but story oracle missing reports dialogue-action-observed / oracle-invalid', async () => {
  const script = happyScript();
  const missing = {usable: false, reason: 'oracle-invalid:kol-missing', blockers: ['kol-missing'], sceneToken};
  const result = await run(script, {readStory: scriptedStory(script.clock, [story(state()), story(state()), missing])}).promise;
  assert.equal(result.ok, false);
  assert.equal(result.status, 'dialogue-action-observed');
  assert.equal(result.reason, 'oracle-invalid: story-outcome-unverified');
  assert.equal(result.outcome.ui.changed, true);
  assert.equal(result.outcome.ui.closed, true);
  assert.equal(result.outcome.storyVerified, false);
  assert.equal(result.outcome.afterStoryUsable, false);
});

test('UI changed but kol not advanced or guide.done missing is state-mismatch, not passed', async () => {
  {
    const script = happyScript({finalStory: () => story(state({kol: 0, guideDone: []}))});
    const result = await run(script, {options: {outcomeTimeoutMs: 30, pollMs: 5}}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'state-mismatch');
    assert.equal(result.reason, 'biz-fail: talk-outcome-not-observed');
    assert.equal(result.outcome.storyVerified, false);
  }
  {
    const script = happyScript({finalStory: () => story(state({kol: 1, guideDone: []}))});
    const result = await run(script, {options: {outcomeTimeoutMs: 30, pollMs: 5}}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'state-mismatch');
    assert.equal(result.reason, 'biz-fail: story-guide-done-missing');
    assert.equal(result.outcome.transition.satisfied, true);
    assert.equal(result.outcome.guideDoneOk, false);
  }
  {
    const clock = makeClock(1000);
    const touch = fakeTouch(clock);
    const result = await run({clock, ui: [entryUi(), entryUi(), dialogueUi({typing: true}),
      dialogueUi({typing: false}), dialogueUi({typing: false}), dialogueUi({typing: false})],
      stories: [story(state()), story(state()), story(state())]},
    {touch: touch.touch, options: {outcomeTimeoutMs: 20, pollMs: 5}}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'biz-fail: talk-outcome-not-observed');
    assert.equal(result.outcome.ui.changed, false);
  }
});

test('record/log failure and evidence hook failure stop before tap or downgrade pass', async () => {
  {
    const script = happyScript();
    const touch = fakeTouch(script.clock);
    const result = await run(script, {touch: touch.touch,
      record: async () => { throw new Error('disk-full'); }}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'env-block');
    assert.equal(result.reason, 'env-block: evidence-record-failed');
    assert.equal(touch.taps.length, 0);
  }
  {
    const script = happyScript();
    const touch = fakeTouch(script.clock);
    const result = await run(script, {touch: touch.touch,
      record: async event => { if (event.stage === 'cleanup') throw new Error('log-gate'); }}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'failed');
    assert.equal(result.reason, 'env-block: evidence-record-failed');
    assert.equal(result.cleanup.recordFailed, true);
    assert.equal(touch.taps.length, 2);
  }
  {
    const script = happyScript();
    const touch = fakeTouch(script.clock);
    const result = await run(script, {touch: touch.touch,
      onState: async name => { if (name === 'entry-ready') throw new Error('screenshot-failed'); }}).promise;
    assert.equal(result.ok, false);
    assert.equal(result.status, 'env-block');
    assert.equal(result.reason, 'env-block: evidence-hook-failed');
    assert.equal(touch.taps.length, 0);
  }
});

test('reusable ROW-013 reply contract runs on the same turn engine with its own labels/precondition', async () => {
  const clock = makeClock(1000);
  const touchBundle = fakeTouch(clock);
  const before = state({kol: 1, spit: 1, guideDone: ['prison_talk']});
  const after = state({kol: 2, spit: 1, guideDone: ['prison_talk', 'prison_spit']});
  const replyContract = {
    stage: 'reply',
    expectedAnswerKey: '是我不对。',
    expectedAnswerSource: 'talks.json KOLSCHIK_TALK.spitAccept.reply placeholder for ROW-013',
    expectedAnswerLabels: ['是我不对。'],
    requiredGuideDone: ['prison_spit'],
    precondition: st => st.locId === 'prison' && st.kol === 1 && st.spit > 0,
    transition: (b, a) => ({atRequiredStage: b.kol === 1 && b.spit > 0 && a.locId === 'prison', hard: {kol: a.kol >= 2}, satisfied: a.locId === 'prison' && a.kol >= 2}),
  };
  const ui = [entryUi(), entryUi(), dialogueUi({typing: true}), dialogueUi({typing: false, answers: [answer('是我不对。')]}),
    dialogueUi({typing: false, answers: [answer('是我不对。')]}), closedUi()];
  const result = await runBrokerDialogueTurn({
    contract: replyContract, readReach: async () => reach(), readUi: scriptedUi(clock, ui),
    readStory: scriptedStory(clock, [story(before), story(before), story(after)]),
    touch: touchBundle.touch, clock: clock.now, sleep: clock.sleep,
    options: {pollMs: 5, tapTimeoutMs: 20},
  });
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.stage, 'reply');
  assert.equal(result.answer.candidate.text, '是我不对。');
  assert.equal(result.storyAfter.stateSummary.kol, 2);
  assert.ok(result.states.includes('outcome-observed'));
});

test('device adapter snapshots (QA UI + CDP DOM + raw status) feed the state machine end to end offline', async () => {
  const clock = makeClock(1000);
  const vp = {cssW: 1188, cssH: 540, dpr: 2};
  const displayMapping = {ok: true, viewport: {width: 2376, height: 1080, dpr: 2}, display: {width: 2376, height: 1080}, rotation: 0};
  const rawHost = () => ({ok: true, agents: [{hostKind: 'hybrid-scene', agentId: 'agent-1', ageMs: 50}], journalPhase: 'scene', journalOwner: 'scene'});
  const rawStatus = () => ({
    ok: true, host: {kind: 'hybrid-scene', hybrid: {mode: 'online', host3dWorldReady: true}, viewport: {...vp}, loadingHidden: true},
    connection: {hasServer: true, remote: true, openid: 'account-secret', realmId: null, realmScene: 'prison',
      wireEpoch: 7, initLoadGen: 2, locSeq: 3, routeReady: true, awaitingInit: false, helloReceived: true,
      podId: 'pod-1', serverGeneration: 'gen-1'},
    scene: {locId: 'prison'},
    player: {id: 42, alive: true, grounded: true, x: 64, y: 8.4, z: 18.2, speed2d: 0, stats: {}},
    guide: {step: null, done: []},
  });
  const entryRaw = () => ({
    qaUi: projectQaUi({
      ok: true, panelsOpen: false, topPanel: null,
      dialogue: {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: []},
      hudMenu: {id: 'inter:tattooist', title: '烙印经纪人', selectedIndex: 0,
        options: [{index: 0, id: 'speak', text: '交谈', blocked: null}]},
      hudTargets: [], touchControls: {interactRects: []},
    }),
    rawDom: {
      ok: true, viewport: {...vp},
      dialogue: {present: false, visible: false, typingAttr: null, speaker: '', line: '', optionsWrapHidden: null, optionsVisible: false, answers: [], affordance: {present: false, visible: false, boxCss: null}},
      interact: {present: true, stackLabel: '烙印经纪人', buttons: [{menuId: 'inter:tattooist', optionId: 'speak', targetId: null,
        rawOptionId: '["inter:tattooist","speak",null]', label: '烙印经纪人 交谈', ariaLabel: '烙印经纪人 交谈',
        state: 'use', disabled: false, busy: false, clickable: true, visible: true, obscured: false, boxCss: {x: 700, y: 300, w: 280, h: 70}}]},
    },
  });
  const dialogueRaw = ({typing = false, answers = null} = {}) => {
    const qaAnswers = typing ? [] : (answers ?? [{index: 0, id: 'opt-0', text: '行吧……', hint: null, disabled: false, locked: false, selected: false,
      rect: {x: 800, y: 400, w: 300, h: 60, cx: 950, cy: 430, devCx: 1900, devCy: 860}}]);
    return {
      qaUi: projectQaUi({
        ok: true, panelsOpen: true, topPanel: 'dialogue',
        dialogue: {open: true, speaker: '烙印经纪人', line: typing ? '瞧' : '完整台词', typing: false,
          optionsVisible: !typing, answers: qaAnswers, subtitleRect: null},
        hudMenu: null, hudTargets: [], touchControls: {interactRects: []},
      }),
      rawDom: {
        ok: true, viewport: {...vp},
        dialogue: {present: true, visible: true, typingAttr: typing ? 'true' : 'false', speaker: '烙印经纪人',
          line: typing ? '瞧' : '完整台词', optionsWrapHidden: typing, optionsVisible: !typing,
          answers: typing ? [] : [{index: 0, id: 'opt-0', text: '行吧……', hint: null, disabled: false, locked: false,
            selected: false, clickable: true, visible: true, obscured: false, boxCss: {x: 800, y: 400, w: 300, h: 60}}],
          affordance: {present: true, visible: typing, boxCss: null}},
        interact: {present: true, stackLabel: '', buttons: []},
      },
    };
  };
  const closedRaw = () => ({
    qaUi: projectQaUi({ok: true, panelsOpen: false, topPanel: null,
      dialogue: {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: []},
      hudMenu: {}, hudTargets: [], touchControls: {interactRects: []}}),
    rawDom: {ok: true, viewport: {...vp},
      dialogue: {present: false, visible: false, typingAttr: null, speaker: '', line: '', optionsWrapHidden: null, optionsVisible: false, answers: [], affordance: {present: false, visible: false, boxCss: null}},
      interact: {present: true, stackLabel: '', buttons: []}},
  });
  const probe = buildBrokerReadSnapshot({rawHost: rawHost(), rawStatus: rawStatus(), ...entryRaw(), displayMapping,
    sampleSeq: 1, startedAtMs: 1000, nowMs: 1000, transportUpperMs: 0});
  assert.equal(probe.ok, true);
  const boundToken = probe.sceneToken;
  const rawQueue = [entryRaw(), entryRaw(), dialogueRaw({typing: true}), dialogueRaw({typing: true}),
    dialogueRaw({typing: false}), dialogueRaw({typing: false}), closedRaw()];
  let uiSeq = 0;
  const readUi = async () => {
    const item = rawQueue[Math.min(uiSeq, rawQueue.length - 1)];
    uiSeq += 1;
    return buildBrokerReadSnapshot({rawHost: rawHost(), rawStatus: rawStatus(), qaUi: item.qaUi, rawDom: item.rawDom,
      displayMapping, sampleSeq: uiSeq, startedAtMs: clock.now(), nowMs: clock.now(), transportUpperMs: 0});
  };
  const touch = fakeTouch(clock);
  const stories = [story(state(), {sceneToken: boundToken}), story(state(), {sceneToken: boundToken}),
    story(state({kol: 1, guideDone: ['prison_talk']}), {sceneToken: boundToken})];
  const result = await runFirstBrokerDialogue({
    readReach: async () => reach({binding: {...reach().binding, sceneToken: boundToken}}),
    readUi, readStory: scriptedStory(clock, stories), touch: touch.touch,
    clock: clock.now, sleep: clock.sleep, options: {pollMs: 5, tapTimeoutMs: 20, expectedSceneToken: boundToken},
  });
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.entry.rect.devCx, 1680);
  assert.equal(result.answer.candidate.rect.devCx, 1900);
  assert.deepEqual(touch.taps.map(tap => [tap.role, tap.x, tap.y]), [['open', 1680, 670], ['answer', 1900, 860]]);
  assert.equal(result.cleanup.touchRelease, 'verified');
  assert.equal(JSON.stringify(result).includes('account-secret'), false);
});

test('pure evaluators cover open/answer/story counterexamples and defaults are bounded', () => {
  assert.equal(evaluateBrokerDialogueOpen(dialogueUi({typing: true})).ok, true);
  assert.equal(evaluateBrokerDialogueOpen(closedUi()).status, 'not-open');
  const wrongSpeaker = dialogueUi({mutate: s => { s.dialogue.speaker = '陌生人'; }});
  assert.equal(evaluateBrokerDialogueOpen(wrongSpeaker).reason, 'data-precondition: broker-dialogue-speaker-unverified');
  const conflictUi = dialogueUi({mutate: s => { s.conflicts = ['dialogue-open-mismatch']; }});
  assert.equal(evaluateBrokerDialogueOpen(conflictUi).status, 'conflict');
  const ready = dialogueUi({typing: false});
  assert.equal(evaluateDialogueAnswerSelection(ready).ok, true);
  const noDom = dialogueUi({typing: false, mutate: s => { s.sources.dom = false; }});
  assert.equal(evaluateDialogueAnswerSelection(noDom).reason, 'oracle-invalid: answer-dom-supplement-missing');
  const notStart = evaluateBrokerStorySnapshot(story(state({kol: 1}), {clock: {afterMonoMs: 100, outputAgeUpperMs: 20}}), {binding: {sceneToken}});
  assert.equal(notStart.ok, true);
  assert.equal(BROKER_TALK_CONTRACT.precondition(notStart.state), false);
  const badReason = evaluateDialogueAnswerSelection({...ready, viewport: {...viewport, widthPx: 100}});
  assert.equal(badReason.ok, false);
  assert.ok(BROKER_DIALOGUE_DEFAULTS.maxUiAgeMs > 0 && BROKER_DIALOGUE_DEFAULTS.maxTaps === 2);
  assert.ok(BROKER_DIALOGUE_DEFAULTS.pollMs > 0);
});

const qaOnlyEntryUi = () => entryUi(s => {
  s.sources = {qaUi: true, dom: false};
  s.entryControls = [];
  s.dialogue.sources = {qa: true, dom: false};
});
const qaOnlyDialogueUi = ({typing = false, answers = [answer('行吧……')]} = {}) => dialogueUi({
  typing, answers: answers.map(a => ({...a, visible: true, clickable: true, obscured: null})),
  mutate: s => {
    s.sources = {qaUi: true, dom: false};
    s.dialogue.sources = {qa: true, dom: false};
    s.dialogue.domTyping = null;
    s.dialogue.domAffordance = null;
    s.entryControls = [];
  },
});
const qaOnlyClosedUi = () => closedUi(s => {
  s.sources = {qaUi: true, dom: false};
  s.dialogue.sources = {qa: true, dom: false};
  s.dialogue.domTyping = null;
  s.dialogue.domAffordance = null;
  s.entryControls = [];
});

test('interface mode: QA-only entry/answers and whitelisted overlay act open/outcome with zero DOM and zero taps', async () => {
  const clock = makeClock(1000);
  const ui = [
    qaOnlyEntryUi(), qaOnlyEntryUi(),
    qaOnlyDialogueUi({typing: true}), qaOnlyDialogueUi({typing: true}),
    qaOnlyDialogueUi({typing: false}), qaOnlyDialogueUi({typing: false}),
    qaOnlyClosedUi(),
  ];
  const stories = [story(state()), story(state()), story(state({kol: 1, guideDone: ['prison_talk']}))];
  const actions = [];
  const overlay = {
    async act(payload) {
      actions.push(structuredClone(payload));
      return {sent: true, method: 'fake-overlay-act', origin: 'https://rn-ui.local', targetTag: 'sha256:test'};
    },
  };
  const {promise, touchBundle, events} = run({clock, ui, stories}, {overlay});
  const result = await promise;
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.entry.source, 'qa-interface');
  assert.equal(result.entry.rect, null);
  assert.equal(result.open.via, 'interface');
  assert.equal(result.open.clicked, false);
  assert.equal(result.open.receipt.sent, true);
  assert.equal(result.open.receipt.method, 'fake-overlay-act');
  assert.equal(result.answer.via, 'interface');
  assert.equal(result.answer.clicked, false);
  assert.equal(result.answer.receipt.sent, true);
  assert.equal(result.answer.candidate.source, 'qa-interface');
  assert.equal(result.touchRequests, 0);
  assert.equal(result.interfaceRequests, 2);
  assert.equal(touchBundle.taps.length, 0);
  assert.equal(result.cleanup.touchRelease, 'not-attempted');
  assert.equal(result.cleanup.interface.requests, 2);
  assert.deepEqual(actions.map(a => [a.role, a.action, a.args]), [
    ['open', 'ctl.interact', {menu: 'inter:tattooist', option: 'speak'}],
    ['answer', 'talk.outcome', {id: 'kol_quest'}],
  ]);
  assert.equal(result.outcome.ui.closed, true);
  assert.equal(result.outcome.storyVerified, true);
  assert.ok(events.some(e => e.stage === 'open-requested' && e.via === 'interface' && e.rect === null));
  assert.ok(events.some(e => e.stage === 'answer-requested' && e.via === 'interface' && e.outcomeId === 'kol_quest'));
});

test('interface mode fails closed when the overlay action is not delivered', async () => {
  const clock = makeClock(1000);
  const ui = [qaOnlyEntryUi(), qaOnlyEntryUi(), qaOnlyDialogueUi({typing: true})];
  const stories = [story(state()), story(state()), story(state())];
  const overlay = {async act() { return {sent: false, reason: 'overlay-bridge-unavailable'}; }};
  const result = await run({clock, ui, stories}, {overlay}).promise;
  assert.equal(result.ok, false);
  assert.equal(result.status, 'input-failed');
  assert.equal(result.reason, 'input-invalid: broker-action-not-delivered');
  assert.equal(result.touchRequests, 0);
  assert.equal(result.interface.receipts.length, 0);
});

test('interface mode with debug contract: overlay open + one QA-rect tap answer without DOM, no outcome command', async () => {
  const clock = makeClock(1000);
  const ui = [
    qaOnlyEntryUi(), qaOnlyEntryUi(),
    qaOnlyDialogueUi({typing: true}), qaOnlyDialogueUi({typing: true}),
    qaOnlyDialogueUi({typing: false, answers: [answer('我可不是听人摆布的跟班！')]}),
    qaOnlyDialogueUi({typing: false, answers: [answer('我可不是听人摆布的跟班！')]}),
    qaOnlyDialogueUi({typing: false, answers: [answer('那当然！')]}),
  ];
  const unavailable = () => story(state(), {
    usable: false, reason: 'oracle-invalid: guide-not-authoritative', blockers: ['kol-missing'],
  });
  const stories = [unavailable(), unavailable(), unavailable()];
  const actions = [];
  const panelCloses = [];
  const overlay = {
    async act(payload) {
      actions.push(structuredClone(payload));
      return {sent: true, method: 'fake-overlay-act', origin: 'https://rn-ui.local', targetTag: 'sha256:test'};
    },
    async closePanel(panel) {
      panelCloses.push(panel);
      return {sent: true, method: 'fake-overlay-close-panel'};
    },
  };
  const touchBundle = fakeTouch(clock);
  const events = [];
  const contract = {
    stage: 'debug-next', debugOnly: true, answerAction: 'tap',
    expectedAnswerKey: '我可不是听人摆布的跟班！', expectedAnswerLabels: ['我可不是听人摆布的跟班！'],
    requiredGuideDone: [], precondition: () => true,
    transition: () => ({atRequiredStage: false, satisfied: false, hard: {}}),
  };
  const result = await runBrokerDialogueTurn({
    contract,
    readReach: async () => reach(),
    readUi: scriptedUi(clock, ui),
    readStory: scriptedStory(clock, stories),
    touch: touchBundle.touch, overlay, clock: clock.now, sleep: clock.sleep,
    record: async event => events.push(event),
    options: {pollMs: 5, tapTimeoutMs: 20, releaseTimeoutMs: 20},
  });
  assert.equal(result.status, 'dialogue-action-observed', JSON.stringify(result));
  assert.equal(result.reason, 'oracle-invalid: story-outcome-unverified');
  assert.equal(result.entry.source, 'qa-interface');
  assert.equal(result.entry.rect, null);
  assert.equal(result.open.via, 'interface');
  assert.equal(result.open.clicked, false);
  assert.equal(result.open.receipt.sent, true);
  assert.equal(result.answer.via, 'touch');
  assert.equal(result.answer.clicked, true);
  assert.equal(result.answer.candidate.source, 'qa-interface');
  assert.equal(result.answer.candidate.text, '我可不是听人摆布的跟班！');
  assert.equal(result.answer.receipt.released, true);
  assert.equal(result.answer.receipt.touchRequests, 1);
  assert.equal(result.touchRequests, 1);
  assert.equal(result.interfaceRequests, 1);
  assert.deepEqual(touchBundle.taps.map(t => [t.role, t.x, t.y]), [['answer', answerRect.devCx, answerRect.devCy]]);
  assert.deepEqual(actions.map(a => [a.role, a.action, a.args]), [['open', 'ctl.interact', {menu: 'inter:tattooist', option: 'speak'}]]);
  assert.equal(result.outcome.ui.changed, true);
  assert.equal(result.outcome.ui.closed, false);
  assert.equal(result.outcome.storyVerified, false);
  assert.ok(events.some(e => e.stage === 'answer-requested' && e.via === 'touch' && e.outcomeId === null));
  assert.equal(result.cleanup.touchRelease, 'verified');
  assert.deepEqual(panelCloses, ['dialogue']);
  assert.equal(result.cleanup.panelsClosedByThisFlow, 1);
  assert.equal(result.cleanup.dialogueLeftOpen, false);
});
