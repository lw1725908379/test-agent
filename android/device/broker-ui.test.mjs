/**
 * Offline tests for device/broker-ui.mjs: QA+DOM normalization, cross-check
 * conflicts, viewport/device-coordinate conversion, read-only CDP expression
 * boundaries and bound snapshot construction. No device/CDP is contacted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BROKER_UI_READ_EXPRESSION, projectBrokerRect, projectBrokerDomObservation, normalizeBrokerUi,
  buildBrokerReadSnapshot, brokerRectVisible,
} from './broker-ui.mjs';
import {projectQaUi} from './qa-diag.mjs';

const viewport = {cssW: 1188, cssH: 540, dpr: 2};
const displayMapping = {ok: true, viewport: {width: 2376, height: 1080, dpr: 2}, display: {width: 2376, height: 1080}, rotation: 0};
const entryBox = {x: 700, y: 300, w: 280, h: 70};
const answerBox = {x: 800, y: 400, w: 300, h: 60};
const rawHost = () => ({ok: true, agents: [{hostKind: 'hybrid-scene', agentId: 'agent-1', ageMs: 80}], journalPhase: 'scene', journalOwner: 'scene'});
const rawStatus = () => ({
  ok: true, timestampMs: 1700000000000,
  host: {kind: 'hybrid-scene', hybrid: {mode: 'online', host3dWorldReady: true}, viewport: {...viewport}, loadingHidden: true},
  connection: {hasServer: true, remote: true, openid: 'account-secret-value', realmId: null, realmScene: 'prison',
    wireEpoch: 7, initLoadGen: 2, locSeq: 3, routeReady: true, awaitingInit: false, helloReceived: true,
    podId: 'pod-1', serverGeneration: 'gen-1'},
  scene: {locId: 'prison'},
  player: {id: 42, alive: true, grounded: true, x: 64, y: 8.4, z: 18.2, speed2d: 0, stats: {}},
  guide: {step: null, done: []},
});
const rawQa = ({dialogueOpen = false, optionsVisible = false, answers = null, hudMenu = 'default'} = {}) => ({
  ok: true, panelsOpen: dialogueOpen, topPanel: dialogueOpen ? 'dialogue' : null, privateField: 'drop-me',
  dialogue: dialogueOpen ? {
    open: true, speaker: '烙印经纪人', line: '瞧瞧这是谁！', typing: false, optionsVisible,
    answers: answers ?? [{index: 0, id: 'opt-0', text: '行吧……', hint: null, disabled: false, locked: false, selected: false, rect: {x: 800, y: 400, w: 300, h: 60, cx: 950, cy: 430, devCx: 1900, devCy: 860}}],
    subtitleRect: {x: 100, y: 800, w: 900, h: 200, cx: 550, cy: 900, devCx: 1100, devCy: 1800},
  } : {open: false, speaker: null, line: null, typing: false, optionsVisible: false, answers: [], subtitleRect: null},
  hudMenu: hudMenu === null ? null : hudMenu === 'other'
    ? {id: 'inter:prison_spit', title: '餐盘', selectedIndex: 0, options: [{index: 0, id: 'use', text: '使用', blocked: null}]}
    : {id: 'inter:tattooist', title: '烙印经纪人', selectedIndex: 0, options: [{index: 0, id: 'speak', text: '交谈', blocked: null}]},
  hudTargets: [],
  touchControls: {interactRects: []},
});
const rawDom = ({dialogueOpen = false, optionsVisible = false, answers = null, buttons = null, dpr = 2} = {}) => ({
  ok: true, origin: 'https://rn-test.zaohua.top', url: 'https://rn-test.zaohua.top/scene', viewport: {cssW: 1188, cssH: 540, dpr},
  dialogue: dialogueOpen ? {
    present: true, visible: true, typingAttr: optionsVisible ? 'false' : 'true', speaker: '烙印经纪人',
    line: '瞧瞧这是谁！', optionsWrapHidden: !optionsVisible, optionsVisible,
    answers: answers ?? [{index: 0, id: 'opt-0', text: '行吧……', hint: null, disabled: false, locked: false, selected: false, clickable: true, visible: true, obscured: false, boxCss: {...answerBox}}],
    affordance: {present: true, visible: !optionsVisible, boxCss: optionsVisible ? null : {x: 100, y: 100, w: 120, h: 44}},
  } : {present: false, visible: false, typingAttr: null, speaker: '', line: '', optionsWrapHidden: null, optionsVisible: false, answers: [], affordance: {present: false, visible: false, boxCss: null}},
  interact: {present: true, stackLabel: '烙印经纪人', buttons: buttons ?? [{
    menuId: 'inter:tattooist', optionId: 'speak', targetId: null,
    rawOptionId: '["inter:tattooist","speak",null]', label: '烙印经纪人 交谈', ariaLabel: '烙印经纪人 交谈',
    state: 'use', disabled: false, busy: false, clickable: true, visible: true, obscured: false, boxCss: {...entryBox},
  }]},
});

test('rect projection converts CSS center to device pixels and checks viewport bounds', () => {
  const rect = projectBrokerRect(entryBox, 2);
  assert.equal(rect.devCx, 1680);
  assert.equal(rect.devCy, 670);
  const vp = {cssW: 1188, cssH: 540, widthPx: 2376, heightPx: 1080};
  assert.equal(brokerRectVisible(rect, vp), true);
  assert.equal(brokerRectVisible({...rect, devCx: 2400}, vp), false);
  assert.equal(projectBrokerRect({x: 0, y: 0, w: 0, h: 10}, 2), null);
});

test('normalizeBrokerUi merges QA semantics and DOM supplement with device rects', () => {
  const qaUi = projectQaUi(rawQa({dialogueOpen: true, optionsVisible: true}));
  const result = normalizeBrokerUi({qaUi, rawDom: rawDom({dialogueOpen: true, optionsVisible: true}), viewport, displayMapping});
  assert.equal(result.ok, true);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.dialogue.open, true);
  assert.equal(result.dialogue.speaker, '烙印经纪人');
  assert.equal(result.dialogue.optionsVisible, true);
  assert.equal(result.dialogue.typing, false);
  assert.equal(result.dialogue.answers[0].text, '行吧……');
  assert.equal(result.dialogue.answers[0].rect.devCx, 1900);
  assert.equal(result.dialogue.answers[0].rect.devCy, 860);
  assert.equal(result.dialogue.answers[0].obscured, false);
  assert.equal(result.sources.qaUi, true);
  assert.equal(result.sources.dom, true);
});

test('entry control merge uses DOM state/geometry and cross-checks QA values', () => {
  const result = normalizeBrokerUi({qaUi: projectQaUi(rawQa()), rawDom: rawDom(), viewport, displayMapping});
  assert.equal(result.hud.menu.id, 'inter:tattooist');
  assert.equal(result.entryControls.length, 1);
  assert.equal(result.entryControls[0].menuId, 'inter:tattooist');
  assert.equal(result.entryControls[0].optionId, 'speak');
  assert.equal(result.entryControls[0].state, 'use');
  assert.equal(result.entryControls[0].clickable, true);
  assert.equal(result.entryControls[0].obscured, false);
  assert.equal(result.entryControls[0].rect.devCx, 1680);
  assert.equal(result.entryControls[0].rect.devCy, 670);
  const locked = rawDom();
  locked.interact.buttons[0] = {...locked.interact.buttons[0], state: 'locked', disabled: true, clickable: false};
  const lockedResult = normalizeBrokerUi({qaUi: projectQaUi(rawQa()), rawDom: locked, viewport, displayMapping});
  assert.equal(lockedResult.entryControls[0].disabled, true);
  assert.equal(lockedResult.entryControls[0].clickable, false);
});

test('normalizeBrokerUi reports explicit conflicts for mismatched QA/DOM facts', () => {
  const qaUi = projectQaUi(rawQa({dialogueOpen: true, optionsVisible: true}));
  const dom = rawDom({dialogueOpen: true, optionsVisible: true});
  dom.dialogue.answers[0] = {...dom.dialogue.answers[0], text: '别的话'};
  assert.ok(normalizeBrokerUi({qaUi, rawDom: dom, viewport, displayMapping}).conflicts.includes('answer-semantics-mismatch'));
  const moved = rawDom({dialogueOpen: true, optionsVisible: true});
  moved.dialogue.answers[0] = {...moved.dialogue.answers[0], boxCss: {x: 840, y: 400, w: 300, h: 60}};
  assert.ok(normalizeBrokerUi({qaUi, rawDom: moved, viewport, displayMapping}).conflicts.includes('answer-coordinate-mismatch'));
  const speaker = rawDom({dialogueOpen: true, optionsVisible: true});
  speaker.dialogue.speaker = '另一个人';
  assert.ok(normalizeBrokerUi({qaUi, rawDom: speaker, viewport, displayMapping}).conflicts.includes('dialogue-speaker-mismatch'));
  const visibility = rawDom({dialogueOpen: true, optionsVisible: false});
  const visUi = projectQaUi(rawQa({dialogueOpen: true, optionsVisible: true}));
  assert.ok(normalizeBrokerUi({qaUi: visUi, rawDom: visibility, viewport, displayMapping}).conflicts.includes('dialogue-options-visibility-mismatch'));
  const dpr = rawDom({dialogueOpen: true, optionsVisible: true, dpr: 1.5});
  assert.ok(normalizeBrokerUi({qaUi, rawDom: dpr, viewport, displayMapping}).conflicts.includes('viewport-mismatch'));
  const badMapping = normalizeBrokerUi({qaUi, rawDom: rawDom({dialogueOpen: true, optionsVisible: true}), viewport,
    displayMapping: {ok: false, reason: 'viewport-display-mismatch'}});
  assert.ok(badMapping.conflicts.includes('display-mapping-viewport-display-mismatch'));
});

test('normalizeBrokerUi fails closed on viewport/mapping gaps and drops unknown fields', () => {
  const noVpDom = rawDom();
  noVpDom.viewport = null;
  const missing = normalizeBrokerUi({qaUi: projectQaUi(rawQa()), rawDom: noVpDom, viewport: null, displayMapping: null});
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'viewport-unverified');
  const qaUi = projectQaUi(rawQa());
  assert.equal(JSON.stringify(qaUi).includes('privateField'), false);
  assert.equal(JSON.stringify(qaUi).includes('drop-me'), false);
  assert.equal(projectQaUi(rawQa({hudMenu: 'other'})).hudMenu.id, 'inter:prison_spit');
  assert.equal(projectQaUi({ok: false, reason: 'off'}).ok, false);
});

test('buildBrokerReadSnapshot binds agent/account/scene/clock and rejects invalid inputs', () => {
  const snapshot = buildBrokerReadSnapshot({
    rawHost: rawHost(), rawStatus: rawStatus(), qaUi: projectQaUi(rawQa()), rawDom: rawDom(),
    displayMapping, sampleSeq: 5, startedAtMs: 1000, nowMs: 1080, transportUpperMs: 200,
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.sampleSeq, 5);
  assert.equal(snapshot.ageMsUpper, 280);
  assert.match(snapshot.sceneToken, /^[a-f0-9]{32}$/);
  assert.equal(snapshot.binding.sceneToken, snapshot.sceneToken);
  assert.equal(snapshot.binding.accountTag.startsWith('sha256:'), true);
  assert.equal(snapshot.binding.wireEpoch, 7);
  assert.equal(snapshot.binding.actorId, 42);
  assert.equal(snapshot.binding.sceneLocId, 'prison');
  assert.equal(JSON.stringify(snapshot).includes('account-secret-value'), false);
  assert.equal(buildBrokerReadSnapshot({rawHost: rawHost(), rawStatus: rawStatus(), qaUi: projectQaUi(rawQa()), rawDom: rawDom(),
    displayMapping, sampleSeq: 0, startedAtMs: 1000, nowMs: 1080}).ok, false);
  const ambiguous = rawHost();
  ambiguous.agents.push({hostKind: 'hybrid-scene', agentId: 'agent-2', ageMs: 50});
  assert.equal(buildBrokerReadSnapshot({rawHost: ambiguous, rawStatus: rawStatus(), qaUi: projectQaUi(rawQa()), rawDom: rawDom(),
    displayMapping, sampleSeq: 1, startedAtMs: 1000, nowMs: 1080}).ok, false);
  const notReady = rawStatus();
  notReady.connection.awaitingInit = true;
  assert.equal(buildBrokerReadSnapshot({rawHost: rawHost(), rawStatus: notReady, qaUi: projectQaUi(rawQa()), rawDom: rawDom(),
    displayMapping, sampleSeq: 1, startedAtMs: 1000, nowMs: 1080}).ok, false);
});

test('CDP expression is read-only and covers dialogue/interact DOM anchors', () => {
  assert.equal(typeof BROKER_UI_READ_EXPRESSION, 'string');
  assert.ok(BROKER_UI_READ_EXPRESSION.includes('dialogue-choice-view'));
  assert.ok(BROKER_UI_READ_EXPRESSION.includes('scene-interact'));
  assert.ok(BROKER_UI_READ_EXPRESSION.includes('rn-dialogue-option'));
  assert.ok(BROKER_UI_READ_EXPRESSION.includes('data-option-id'));
  for (const forbidden of ['localStorage', 'sessionStorage', '.click(', 'dispatchEvent', 'fetch(',
    'innerHTML', 'appendChild', 'removeChild', 'setAttribute', 'removeAttribute', '.value =']) {
    assert.equal(BROKER_UI_READ_EXPRESSION.includes(forbidden), false, `expression must not contain ${forbidden}`);
  }
  assert.equal(projectBrokerDomObservation({ok: true, viewport: null}), null);
  assert.equal(projectBrokerDomObservation({ok: false}), null);
});
