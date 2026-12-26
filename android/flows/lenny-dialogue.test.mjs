/**
 * Offline tests for flows/lenny-dialogue.mjs: semantic menu gating, device-rect
 * answer selection, state-first advance with real-tap receipts, guide regression
 * and fail-closed behavior. Pure mocks only; no device or network access.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LENNY_MENU_ID, LENNY_TALK_STEP, evaluateLennyMenu, selectLennyAnswer, findLennySpeakTarget,
  evaluateLennyOutcome, advanceLennyDialogue,
} from './lenny-dialogue.mjs';

const rect = (x, y) => ({x, y, w: 40, h: 20, cx: x + 20, cy: y + 10, devCx: x + 20, devCy: y + 10});
const menuUi = (over = {}) => ({
  ok: true, panelsOpen: false,
  hudMenu: {id: LENNY_MENU_ID, title: '莱尼', options: [{id: 'speak', text: '交谈', blocked: null}]},
  dialogue: {open: false, answers: []},
  ...over,
});
const dom = (over = {}) => ({
  viewport: {cssW: 792, cssH: 360, dpr: 3, widthPx: 2376, heightPx: 1080},
  dialogue: {present: false, visible: false, answers: []},
  interact: {present: true, stackLabel: '', controls: [
    {menuId: LENNY_MENU_ID, optionId: 'speak', clickable: true, visible: true, rect: rect(100, 100)},
  ]},
  ...over,
});
const status = done => ({ok: true, player: {inVehicle: false}, guide: {done}});

test('semantic Lenny menu gate ignores display labels and rejects wrong menus', () => {
  const ui = menuUi({hudMenu: {id: LENNY_MENU_ID, options: [{id: 'speak', text: '任意文案', blocked: null}]}});
  assert.deepEqual(evaluateLennyMenu(ui), {ok: true, reason: null, menuId: LENNY_MENU_ID, optionId: 'speak', optionCount: 1});
  assert.equal(evaluateLennyMenu(menuUi({hudMenu: null})).reason, 'oracle-invalid: qa-hud-menu-unexposed');
  assert.equal(evaluateLennyMenu(menuUi({hudMenu: {id: 'inter:other', options: []}})).reason,
    'data-precondition: lenny-prompt-not-shown');
  assert.equal(evaluateLennyMenu({ok: false}).reason, 'oracle-invalid: qa-ui-unexposed');
});

test('DOM speak target and answer selection require clickable device rects', () => {
  const d = dom();
  assert.deepEqual(findLennySpeakTarget(d, 'speak'), {x: 120, y: 110, optionId: 'speak'});
  assert.equal(findLennySpeakTarget(dom({interact: {controls: []}}), 'speak'), null);
  const answerDom = dom({dialogue: {present: true, visible: true, answers: [
    {id: 'disabled', clickable: false, visible: true, rect: rect(10, 10)},
    {id: 'enabled', clickable: true, visible: true, rect: rect(200, 200)},
  ]}});
  assert.equal(selectLennyAnswer({qaUi: menuUi(), dom: answerDom}).candidate.id, 'enabled');
  assert.equal(selectLennyAnswer({qaUi: menuUi({dialogue: {open: true, answers: [
    {id: 'qa', disabled: false, locked: false, rect: rect(300, 300)}]}}), dom: null}).source, 'qa');
  assert.equal(selectLennyAnswer({qaUi: menuUi(), dom: null}).reason, 'oracle-invalid: lenny-answer-unexposed');
});

test('outcome requires >=3 dialogue segments, guide.done lenny_talk and clean side effects', () => {
  const afterUi = menuUi({dialogue: {open: false, answers: []}});
  const ok = evaluateLennyOutcome({beforeStatus: status([]), afterStatus: status([LENNY_TALK_STEP]),
    afterUi, dialogueOpened: true, advances: 4});
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.lennyStartOracle, 'oracle-invalid: lenny-start-unexposed');
  assert.equal(evaluateLennyOutcome({beforeStatus: status([]), afterStatus: status([LENNY_TALK_STEP]),
    afterUi, dialogueOpened: true, advances: 2}).reason, 'biz-fail: lenny-dialogue-segments-insufficient');
  assert.equal(evaluateLennyOutcome({beforeStatus: status([LENNY_TALK_STEP]),
    afterStatus: status([]), afterUi, dialogueOpened: true, advances: 4}).reason, 'oracle-invalid: task-state-regressed');
  assert.equal(evaluateLennyOutcome({beforeStatus: status([]), afterStatus: status([]),
    afterUi, dialogueOpened: true, advances: 4}).reason, 'biz-fail: lenny-talk-not-observed');
  assert.equal(evaluateLennyOutcome({beforeStatus: status([]), afterStatus: status([LENNY_TALK_STEP]),
    afterUi: menuUi({dialogue: {open: true, answers: []}}), dialogueOpened: true, advances: 4}).reason,
    'biz-fail: unexpected-side-effects');
});

test('state-first advance opens via real DOM tap and advances 3 segments to guide.done', async () => {
  // Product talks.ts builds exactly 3 first-conversation nodes before lenny_start.
  let segment = 0;
  let done = [];
  const taps = [], records = [], states = [];
  const readUi = async () => segment === 0 ? menuUi()
    : segment <= 3 ? menuUi({dialogue: {open: true, speaker: '莱尼', line: '任意台词',
      answers: [{id: `a${segment}`, text: '选项', disabled: false, locked: false, rect: rect(400, 400)}]}})
      : menuUi({dialogue: {open: false, answers: []}});
  const readDom = async () => segment >= 1 && segment <= 3
    ? dom({dialogue: {present: true, visible: true, answers: [
      {id: `a${segment}`, clickable: true, visible: true, rect: rect(400, 400), text: '选项'}]}})
    : dom();
  const result = await advanceLennyDialogue({
    readUi, readDom,
    readStatus: async () => status(done),
    tap: async ({x, y, role}) => {
      taps.push({x, y, role});
      if (role === 'open') segment = 1;
      else { segment += 1; if (segment > 3) done = [LENNY_TALK_STEP]; }
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    onState: async (name, context) => states.push({name, context}),
    options: {maxDialogueSteps: 4, maxPolls: 3},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.deepEqual(result.taskState.added, [LENNY_TALK_STEP]);
  assert.equal(taps.length, 4);
  assert.deepEqual(taps.map(item => item.role), ['open', 'answer', 'answer', 'answer']);
  assert.equal(result.textInfo.length, 4);
  assert.equal(result.evidence.advances, 4);
  assert.equal(result.evidence.minSegments, 3);
  assert.ok(records.some(event => event.stage === 'lenny-speak-tap'));
  assert.equal(records.filter(event => event.stage === 'dialogue-answer-tap').length, 3);
  assert.ok(states.some(item => item.name === 'dialogue-open'));
  assert.equal(result.textInfo.at(-1).speaker, null);
});

test('fail closed when guide.done advances in fewer than 3 dialogue segments', async () => {
  let segment = 0;
  let done = [];
  const result = await advanceLennyDialogue({
    readUi: async () => segment === 1
      ? menuUi({dialogue: {open: true, answers: [
        {id: 'a1', disabled: false, locked: false, rect: rect(400, 400)}]}})
      : menuUi({dialogue: {open: false, answers: []}}),
    readStatus: async () => status(done),
    readDom: async () => segment === 1
      ? dom({dialogue: {present: true, visible: true, answers: [
        {id: 'a1', clickable: true, visible: true, rect: rect(400, 400)}]}})
      : dom(),
    tap: async ({role}) => {
      if (role === 'open') segment = 1;
      else { segment = 2; done = [LENNY_TALK_STEP]; }
      return {delivered: true, released: true};
    },
    sleep: async () => {},
    options: {maxDialogueSteps: 4, maxPolls: 2},
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'biz-fail: lenny-dialogue-segments-insufficient');
  assert.equal(result.terminal, 'task-state-advanced');
  assert.equal(result.evidence.advances, 2);
  assert.equal(result.evidence.lennyTalk, true);
});

test('state machine waits for typewriter settle and never taps hidden options', async () => {
  let segment = 0, typing = false, settleIn = 0, done = [];
  const taps = [], records = [];
  const readUi = async () => {
    if (settleIn > 0) { settleIn -= 1; if (settleIn === 0) typing = false; }
    if (segment === 0 || segment > 3) return menuUi({dialogue: {open: false, answers: []}});
    return menuUi({dialogue: {open: true, typing, optionsVisible: !typing,
      answers: typing ? [] : [{id: `a${segment}`, disabled: false, locked: false, rect: rect(400, 400)}]}});
  };
  const readDom = async () => segment >= 1 && segment <= 3
    ? dom({dialogue: {present: true, visible: true, typingAttr: typing,
      optionsVisible: !typing, optionsWrapHidden: typing,
      answers: typing ? [] : [{id: `a${segment}`, clickable: true, visible: true, rect: rect(400, 400)}]}})
    : dom();
  const result = await advanceLennyDialogue({
    readUi, readDom,
    readStatus: async () => status(done),
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'open') { segment = 1; typing = true; settleIn = 3; }
      else { segment += 1; typing = true; settleIn = 3; if (segment > 3) { done = [LENNY_TALK_STEP]; typing = false; } }
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {maxDialogueSteps: 4, maxPolls: 3, answerPolls: 8},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.equal(taps.filter(role => role === 'answer').length, 3);
  assert.equal(result.textInfo.length, 4);
  assert.ok(records.filter(event => event.stage === 'dialogue-answer-settle-wait').length >= 1);
  assert.ok(records.every(event => event.stage !== 'dialogue-answer-settle-wait' || event.typing === true));
  assert.equal(result.steps.every(step => step.readyPolls >= 1), true);
});

test('resume from an open dialogue breakpoint reuses the state machine without a speak tap', async () => {
  let segment = 2, done = [];
  const taps = [], records = [];
  const readUi = async () => segment > 3 ? menuUi({dialogue: {open: false, answers: []}})
    : menuUi({dialogue: {open: true, typing: false, optionsVisible: true,
      answers: [{id: `a${segment}`, disabled: false, locked: false, rect: rect(400, 400)}]}});
  const result = await advanceLennyDialogue({
    readUi,
    readStatus: async () => status(done),
    readDom: async () => segment > 3 ? dom() : dom({dialogue: {present: true, visible: true,
      typingAttr: false, optionsVisible: true, answers: [
        {id: `a${segment}`, clickable: true, visible: true, rect: rect(400, 400)}]}}),
    tap: async ({role}) => {
      taps.push(role);
      if (role === 'answer') { segment += 1; if (segment > 3) done = [LENNY_TALK_STEP]; }
      return {delivered: true, released: true};
    },
    record: async event => records.push(event),
    sleep: async () => {},
    options: {resumeFromOpenDialogue: true, maxDialogueSteps: 3, maxPolls: 2, answerPolls: 2, minSegments: 2},
  });
  assert.equal(result.ok, true);
  assert.equal(result.terminal, 'task-state-advanced');
  assert.deepEqual(taps, ['answer', 'answer']);
  assert.ok(records.some(event => event.stage === 'lenny-dialogue-resumed'));
  assert.equal(records.some(event => event.stage === 'lenny-speak-tap'), false);
  assert.equal(result.textInfo.length, 3);
});

test('fail closed when dialogue options never settle', async () => {
  let opened = false;
  const taps = [];
  const result = await advanceLennyDialogue({
    readUi: async () => opened ? menuUi({dialogue: {open: true, typing: true, optionsVisible: false, answers: []}})
      : menuUi(),
    readStatus: async () => status([]),
    readDom: async () => opened ? dom({dialogue: {present: true, visible: true, typingAttr: true,
      optionsVisible: false, optionsWrapHidden: true, answers: []}}) : dom(),
    tap: async ({role}) => { taps.push(role); if (role === 'open') opened = true; return {delivered: true, released: true}; },
    sleep: async () => {},
    options: {maxDialogueSteps: 4, maxPolls: 2, answerPolls: 2},
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'biz-fail: lenny-answer-settle-timeout');
  assert.deepEqual(taps, ['open']);
});

test('fail closed when speak rect is missing or tap receipts are unverified', async () => {
  const base = {readUi: async () => menuUi(), readStatus: async () => status([]),
    readDom: async () => null, tap: async () => ({delivered: true, released: true}),
    sleep: async () => {}, options: {maxPolls: 2}};
  const noRect = await advanceLennyDialogue(base);
  assert.equal(noRect.ok, false);
  assert.equal(noRect.reason, 'input-invalid: lenny-speak-rect-unexposed');
  const badTap = await advanceLennyDialogue({...base, readDom: async () => dom(),
    tap: async () => ({delivered: false, released: false})});
  assert.equal(badTap.reason, 'input-invalid: lenny-speak-tap-unverified');
  const badArgs = await assert.rejects(advanceLennyDialogue({...base, tap: null}),
    /env-block: lenny-dialogue-arguments-invalid/);
  assert.equal(badArgs, undefined);
  const badOptions = await assert.rejects(advanceLennyDialogue({...base,
    options: {maxDialogueSteps: 4, maxPolls: 2, minSegments: 5}}),
  /env-block: lenny-dialogue-options-invalid/);
  assert.equal(badOptions, undefined);
});
