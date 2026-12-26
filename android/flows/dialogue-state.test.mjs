/**
 * Offline tests for the shared flows/dialogue-state.mjs component: pure state
 * predicates, semantic answer selection and the injected two-phase turn runner.
 * Pure mocks only; no device, network, product or display-text assertions.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DIALOGUE_REASONS, dialogueTextInfo, dialogueAnswerKey, dialogueSettled, dialogueConsumed,
  selectDialogueAnswer, runDialogueTurns,
} from './dialogue-state.mjs';

const rect = (x, y) => ({x, y, w: 40, h: 20, cx: x + 20, cy: y + 10, devCx: x + 20, devCy: y + 10});
const ui = (over = {}) => ({
  ok: true, panelsOpen: true,
  dialogue: {open: true, typing: false, optionsVisible: true, speaker: '任意说话人', line: '任意台词',
    answers: [{id: 'opt-0', disabled: false, locked: false, rect: rect(100, 100)}]},
  ...over,
});
const dom = (over = {}) => ({
  dialogue: {present: true, visible: true, typingAttr: false, optionsVisible: true,
    answers: [{id: 'opt-0', clickable: true, visible: true, rect: rect(100, 100)}]},
  ...over,
});

test('state predicates never depend on display text', () => {
  const a = ui();
  const b = ui({dialogue: {...a.dialogue, speaker: '另一个', line: '完全不同的台词'}});
  assert.equal(dialogueSettled(a), true);
  assert.equal(dialogueSettled(b), true);
  assert.equal(dialogueAnswerKey(a), dialogueAnswerKey(b));
  assert.equal(dialogueSettled(ui({dialogue: {...a.dialogue, typing: true}})), false);
  assert.equal(dialogueSettled(ui({dialogue: {...a.dialogue, optionsVisible: false}})), false);
  assert.equal(dialogueSettled(ui({dialogue: {...a.dialogue, open: false}})), false);
  assert.equal(dialogueConsumed({ui: a, dom: dom(), tappedKey: dialogueAnswerKey(a)}), false);
  assert.equal(dialogueConsumed({ui: ui({dialogue: {...a.dialogue, typing: true}}), tappedKey: dialogueAnswerKey(a)}), true);
  assert.equal(dialogueConsumed({ui: a, dom: dom({dialogue: {typingAttr: true}}), tappedKey: dialogueAnswerKey(a)}), true);
  assert.equal(dialogueConsumed({tappedKey: null}), true);
  assert.equal(dialogueAnswerKey(ui({dialogue: {...a.dialogue, answers: []}})), '[]');
  assert.deepEqual(dialogueTextInfo(a).answers, ['']);
});

test('answer selection requires a semantic id/rect and is fail-closed', () => {
  assert.equal(selectDialogueAnswer({qaUi: ui(), dom: dom()}).source, 'dom');
  assert.equal(selectDialogueAnswer({qaUi: ui(), dom: null}).source, 'qa');
  assert.equal(selectDialogueAnswer({qaUi: ui(), dom: null}).candidate.x, 120);
  const unexposed = selectDialogueAnswer({qaUi: ui({dialogue: {open: true, answers: []}}), dom: null});
  assert.equal(unexposed.ok, false);
  assert.equal(unexposed.reason, DIALOGUE_REASONS.answerUnexposed);
});

test('shared turn runner advances by state only and uses generic reason codes', async () => {
  let segment = 0, done = false;
  const taps = [], records = [];
  const readUi = async () => segment < 3 ? ui({dialogue: {open: true, typing: false,
    optionsVisible: true, speaker: '任意', line: `任意-${segment}`,
    answers: [{id: `opt-${segment}`, disabled: false, locked: false, rect: rect(100, 100)}]}})
    : ui({dialogue: {open: false, answers: []}});
  const readDom = async () => segment < 3 ? dom({dialogue: {present: true, visible: true,
    typingAttr: false, optionsVisible: true,
    answers: [{id: `opt-${segment}`, clickable: true, visible: true, rect: rect(100, 100)}]}}) : dom();
  const base = {
    readUi, readDom,
    readStatus: async () => ({guide: {done: done ? ['task_advanced'] : []}}),
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'answer') { segment += 1; if (segment >= 3) done = true; }
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    isTerminal: ({status}) => status?.guide?.done?.includes('task_advanced') ? 'task-state-advanced' : null,
    options: {maxSteps: 4, answerPolls: 2},
  };
  const turns = await runDialogueTurns(base);
  assert.equal(turns.terminal, 'task-state-advanced');
  assert.equal(taps.length, 3);
  assert.equal(turns.steps.length, 3);
  assert.equal(turns.textInfos.length, 4);
  assert.ok(records.some(event => event.stage === 'dialogue-answer-tap'));
  await assert.rejects(runDialogueTurns({...base, tap: null}),
    /env-block: dialogue-arguments-invalid/);
});

test('shared turn runner fails closed with injectable canonical reasons', async () => {
  const base = {
    readUi: async () => ui({dialogue: {open: true, typing: true, optionsVisible: false, answers: []}}),
    readStatus: async () => ({guide: {done: []}}),
    readDom: async () => dom({dialogue: {typingAttr: true, optionsVisible: false, answers: []}}),
    tap: async () => ({delivered: true, released: true}),
    sleep: async () => {},
    options: {maxSteps: 2, answerPolls: 1},
  };
  await assert.rejects(runDialogueTurns(base), /biz-fail: dialogue-answer-settle-timeout/);
  await assert.rejects(runDialogueTurns({...base, reasons: {answerSettleTimeout: 'biz-fail: custom-timeout'}}),
    /biz-fail: custom-timeout/);
  await assert.rejects(runDialogueTurns({...base, options: {maxSteps: 99, answerPolls: 1}}),
    /env-block: dialogue-options-invalid/);
});
