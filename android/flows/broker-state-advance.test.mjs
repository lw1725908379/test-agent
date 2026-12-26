/**
 * Offline deterministic tests for the state-only (text-as-info) dialogue
 * advancement mode of flows/prison-broker.mjs: no answer label / speaker /
 * entry text is compared; entry is chosen by QA state ids, answers by
 * `first-enabled` policy (visible + enabled + unlocked + lowest index), and
 * advancement is verified only by product state (dialogue open/closed, answer
 * structure, guide.done task-state delta). Text is arbitrary and only recorded
 * as textInfo.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateBrokerEntry, evaluateBrokerDialogueOpen, evaluateDialogueAnswerSelection,
  runBrokerDialogueTurn, BROKER_DIALOGUE_DEFAULTS,
} from './prison-broker.mjs';

const sceneToken = 'a'.repeat(32);
const viewport = {cssW: 1188, cssH: 540, dpr: 2, widthPx: 2376, heightPx: 1080};
const displayMapping = {ok: true, viewport: {width: 2376, height: 1080, dpr: 2}, display: {width: 2376, height: 1080}, rotation: 0};
const answerRect = {x: 800, y: 400, w: 300, h: 60, cx: 950, cy: 430, devCx: 1900, devCy: 860};
const answer = (index, text, over = {}) => {
  const {rect: rectOver = {}, ...rest} = over;
  return {
    index, id: `opt-${index}`, text, hint: null, disabled: false, locked: false, selected: false,
    visible: true, clickable: true, obscured: null, rect: {...answerRect, ...rectOver}, ...rest,
  };
};
const makeClock = (start = 1000) => {
  let t = start;
  return {now: () => t, sleep: async ms => { t += Math.max(0, ms); }, advance: ms => { t += ms; }};
};
const reach = () => ({
  ok: true, walkStatus: 'arrived-at-stand-point', arrivedAtStand: true, liveReach: 'reachable',
  targetId: 'tattooist', inputReleased: true, playerStable: true,
  binding: {sceneToken, connectionId: 'wire:7:init:2', sceneInstance: 'prison:wire:7:init:2',
    actorId: 42, sceneLocId: 'prison', accountMatch: true, connectionStable: true,
    agentGenerationStable: true, statusReady: true},
});
const qaEntrySnapshot = (mutate = null) => {
  const snap = {
    ok: true, sceneToken, binding: {sceneToken}, viewport, displayMapping,
    conflicts: [], panelsOpen: false, topPanel: null, sources: {qaUi: true, dom: false},
    dialogue: {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [],
      sources: {qa: true, dom: false}, conflicts: []},
    // Deliberately arbitrary title/option text: state-only must ignore them.
    hud: {menu: {id: 'inter:tattooist', title: 'Arbitrary-Title-文字', selectedIndex: 0,
      options: [{index: 0, id: 'speak', targetId: null, text: 'Arbitrary-Speak-文字', blocked: null}]}, targets: []},
    entryControls: [],
  };
  if (mutate) mutate(snap);
  return snap;
};
const qaDialogueSnapshot = ({answers = [], line = 'Arbitrary-Line-任意台词'} = {}) => ({
  ok: true, sceneToken, binding: {sceneToken}, viewport, displayMapping,
  conflicts: [], panelsOpen: true, topPanel: 'dialogue', sources: {qaUi: true, dom: false},
  dialogue: {open: true, speaker: 'Arbitrary-Speaker-任意说话人', line, typing: false, optionsVisible: true,
    answers, sources: {qa: true, dom: false}, conflicts: []},
  hud: {menu: null, targets: []}, entryControls: [],
});
const qaClosedSnapshot = () => ({
  ok: true, sceneToken, binding: {sceneToken}, viewport, displayMapping,
  conflicts: [], panelsOpen: false, topPanel: null, sources: {qaUi: true, dom: false},
  dialogue: {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [],
    sources: {qa: true, dom: false}, conflicts: []},
  hud: {menu: null, targets: []}, entryControls: [],
});

/** Build a QA-state-driven harness: state changes only through overlay open and fake touch taps. */
function makeHarness({initialAnswers, onTap, guideDone = ['prison_talk'], guideDoneAfter = null, guideDoneAtMs = 60}) {
  const clock = makeClock(1000);
  let opened = false;
  let answers = [...initialAnswers];
  let open = true;
  let guide = [...guideDone];
  let guideSwitchAt = null;
  let seq = 0;
  const ui = async () => {
    seq += 1;
    const snap = !opened ? qaEntrySnapshot() : (open ? qaDialogueSnapshot({answers}) : qaClosedSnapshot());
    const cloned = structuredClone(snap);
    return {...cloned, sampleSeq: seq, sampledAtMonoMs: clock.now(), ageMsUpper: 5};
  };
  const readTaskState = async () => {
    if (guideSwitchAt !== null && clock.now() >= guideSwitchAt) guide = [...guideDoneAfter];
    return {ok: true, guideDone: [...guide], step: null, authority: 'fake-qa-guide-done'};
  };
  const actions = [];
  const panelCloses = [];
  const overlay = {
    async act(payload) {
      actions.push(structuredClone(payload));
      opened = true;
      return {sent: true, method: 'fake-overlay-act', origin: 'https://rn-ui.local', targetTag: 'sha256:test'};
    },
    async closePanel(panel) {
      panelCloses.push(panel);
      return {sent: true, method: 'fake-overlay-close-panel'};
    },
  };
  const taps = [];
  const touch = {
    async tap(request) {
      taps.push({...request});
      const count = taps.length;
      const result = onTap({
        count, clock, state: {setAnswers: next => { answers = next; }, close: () => { open = false; },
          scheduleGuideChange: atMs => { guideSwitchAt = atMs; }},
      });
      if (result !== undefined) answers = result;
      return {delivered: true, released: true, cancelled: false, touchRequests: 1, atMonoMs: clock.now(), method: 'fake-tap'};
    },
    async release() { return {released: true}; },
  };
  if (guideDoneAfter && guideDoneAtMs !== null) {
    // Let the harness schedule the guide switch on a specific tap via onTap.
  }
  return {clock, ui, readTaskState, overlay, actions, panelCloses, taps, touch};
}
const baseOptions = {pollMs: 5, tapTimeoutMs: 20, releaseTimeoutMs: 20, answerReadyTimeoutMs: 100,
  outcomeTimeoutMs: 400, maxIterations: 80, sameShapeSettleMs: 200, taskSyncGraceMs: 10, maxDialogueSteps: 4};
const stateContract = (over = {}) => ({stage: 'state-advance', stateOnly: true, answerPolicy: 'first-enabled', stopWhen: 'either', ...over});

test('state-only advance: arbitrary text ignored; first-enabled QA taps advance to next guide.done task state', async () => {
  const harness = makeHarness({
    initialAnswers: [answer(0, '任意选项甲'), answer(1, '任意选项乙')],
    guideDone: ['prison_talk'], guideDoneAfter: ['prison_talk', 'prison_spit'],
    onTap: ({count, clock, state}) => {
      if (count === 1) return [answer(0, '任意选项丙')];
      if (count === 2) {
        state.scheduleGuideChange(clock.now() + 55);
        return [answer(0, '任意选项丁')];
      }
      return undefined;
    },
  });
  const events = [];
  const result = await runBrokerDialogueTurn({
    contract: stateContract(),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    record: async event => events.push(event), options: baseOptions,
  });
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.ok, true);
  assert.equal(result.advance.mode, 'state-only');
  assert.equal(result.advance.textAsInfoOnly, true);
  assert.equal(result.advance.terminal, 'task-state-advanced');
  assert.equal(result.taskState.authority, 'fake-qa-guide-done');
  assert.deepEqual(result.taskState.before, ['prison_talk']);
  assert.deepEqual(result.taskState.after, ['prison_talk', 'prison_spit']);
  assert.deepEqual(result.taskState.added, ['prison_spit']);
  assert.deepEqual(result.taskState.removed, []);
  assert.equal(result.advance.steps.length, 2);
  assert.ok(result.advance.steps.every(step => step.action.via === 'touch' && step.action.receipt.released === true));
  assert.equal(result.touchRequests, 2);
  assert.equal(result.interfaceRequests, 1);
  assert.deepEqual(harness.actions.map(a => [a.role, a.action, a.args]),
    [['open', 'ctl.interact', {menu: 'inter:tattooist', option: 'speak'}]]);
  assert.equal(result.entry.source, 'qa-interface');
  assert.equal(result.entry.rect, null);
  assert.equal(result.open.via, 'interface');
  assert.equal(result.answer.candidate.index, 0);
  assert.equal(result.answer.candidate.text, '任意选项丙');
  assert.equal(result.advance.steps[1].textInfo.before.answers[0].text, '任意选项丙');
  assert.equal(result.advance.steps[1].textInfo.after.answers[0].text, '任意选项丁');
  assert.deepEqual(harness.panelCloses, ['dialogue']);
  assert.equal(result.cleanup.panelsClosedByThisFlow, 1);
  assert.equal(result.cleanup.dialogueLeftOpen, false);
  assert.equal(result.cleanup.touchRelease, 'verified');
  assert.ok(result.states.includes('task-state-advanced'));
  assert.equal(result.advance.steps[0].textInfo.before.line, 'Arbitrary-Line-任意台词');
  assert.ok(events.some(e => e.stage === 'answer-requested' && e.stateOnly === true && e.policy === 'first-enabled'));
});

test('state-only advance: exit closes dialogue with no task delta (stopWhen either accepts terminal close)', async () => {
  const harness = makeHarness({
    initialAnswers: [answer(0, '任意退出项')],
    onTap: ({state}) => { state.close(); },
  });
  const result = await runBrokerDialogueTurn({
    contract: stateContract({requireTaskAdvance: false}),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  });
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.advance.terminal, 'dialogue-closed');
  assert.deepEqual(result.taskState.added, []);
  assert.equal(result.touchRequests, 1);
  assert.deepEqual(harness.panelCloses, []);
  assert.equal(result.cleanup.panelsClosedByThisFlow, 0);
  assert.equal(result.cleanup.dialogueLeftOpen, false);
});

test('state-only advance: requireTaskAdvance fails closed when dialogue closes without new guide.done', async () => {
  const harness = makeHarness({
    initialAnswers: [answer(0, '任意退出项')],
    onTap: ({state}) => { state.close(); },
  });
  const result = await runBrokerDialogueTurn({
    contract: stateContract({stopWhen: 'task-state-advanced'}),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  });
  assert.equal(result.status, 'state-mismatch', JSON.stringify(result));
  assert.equal(result.reason, 'biz-fail: task-state-not-advanced');
  assert.equal(result.ok, false);
});

test('state-only advance: first-enabled skips disabled/locked answers and picks lowest enabled index', async () => {
  const harness = makeHarness({
    initialAnswers: [
      answer(0, '禁用项', {disabled: true, rect: {devCx: 1700}}),
      answer(1, '锁定项', {locked: true, rect: {devCx: 1800}}),
      answer(2, '可用项', {rect: {devCx: 1950}}),
    ],
    onTap: ({state}) => { state.close(); },
  });
  const result = await runBrokerDialogueTurn({
    contract: stateContract(),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  });
  assert.equal(result.status, 'passed', JSON.stringify(result));
  assert.equal(result.answer.candidate.index, 2);
  assert.equal(result.advance.steps[0].action.answerIndex, 2);
  assert.deepEqual(harness.taps.map(t => [t.x, t.y]), [[1950, answerRect.devCy]]);
});

test('state-only advance: task-state regression (guide.done shrinks) fails as oracle-invalid', async () => {
  const harness = makeHarness({
    initialAnswers: [answer(0, '任意项')],
    onTap: ({clock, state}) => { state.scheduleGuideChange(clock.now() + 5); return [answer(0, '下一项')]; },
    guideDone: ['prison_talk'], guideDoneAfter: [], // regression
  });
  const result = await runBrokerDialogueTurn({
    contract: stateContract(),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  });
  assert.equal(result.status, 'oracle-invalid', JSON.stringify(result));
  assert.equal(result.reason, 'oracle-invalid: task-state-regressed');
  assert.equal(result.ok, false);
});

test('state-only advance: all answers disabled fails closed before any tap', async () => {
  const harness = makeHarness({
    initialAnswers: [answer(0, '禁用项', {disabled: true}), answer(1, '锁定项', {locked: true})],
    onTap: () => undefined,
  });
  const result = await runBrokerDialogueTurn({
    contract: stateContract(),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  });
  assert.equal(result.status, 'state-mismatch', JSON.stringify(result));
  assert.equal(result.reason, 'data-precondition: answer-disabled-or-locked');
  assert.equal(result.touchRequests, 0);
  assert.equal(harness.taps.length, 0);
  assert.equal(result.cleanup.touchRelease, 'not-attempted');
});

test('state-only contract validation: missing readTaskState or invalid policy fails closed', async () => {
  const harness = makeHarness({initialAnswers: [answer(0, '任意项')], onTap: () => undefined});
  await assert.rejects(() => runBrokerDialogueTurn({
    contract: stateContract(),
    readReach: async () => reach(), readUi: harness.ui,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  }), /env-block: broker-dialogue-arguments-invalid/);
  await assert.rejects(() => runBrokerDialogueTurn({
    contract: stateContract({answerPolicy: 'label'}),
    readReach: async () => reach(), readUi: harness.ui, readTaskState: harness.readTaskState,
    touch: harness.touch, overlay: harness.overlay, clock: harness.clock.now, sleep: harness.clock.sleep,
    options: baseOptions,
  }), /env-block: broker-dialogue-contract-invalid/);
});

test('state-only pure evaluators ignore candidate labels; default label mode still validates', () => {
  const entry = qaEntrySnapshot();
  assert.equal(evaluateBrokerEntry(entry, {allowInterfaceOnly: true}).ok, false, 'default mode rejects arbitrary title/speak text');
  const stateEntry = evaluateBrokerEntry(entry, {allowInterfaceOnly: true, stateOnly: true});
  assert.equal(stateEntry.ok, true);
  assert.equal(stateEntry.candidate.menuId, 'inter:tattooist');
  assert.equal(stateEntry.candidate.optionId, 'speak');

  const dlg = qaDialogueSnapshot({answers: [answer(0, '任意文本'), answer(1, '另一个文本')]});
  assert.equal(evaluateBrokerDialogueOpen(dlg).ok, false, 'default mode requires known speaker label');
  assert.equal(evaluateBrokerDialogueOpen(dlg, {stateOnly: true}).ok, true);
  assert.equal(evaluateDialogueAnswerSelection(dlg, {allowInterfaceOnly: true, expectedLabels: ['不存在的选项']}).ok, false);
  const picked = evaluateDialogueAnswerSelection(dlg, {allowInterfaceOnly: true, answerPolicy: 'first-enabled'});
  assert.equal(picked.ok, true);
  assert.equal(picked.candidate.index, 0);
  assert.equal(picked.candidate.source, 'qa-interface');
  assert.ok(BROKER_DIALOGUE_DEFAULTS.maxDialogueSteps >= 1);
});
