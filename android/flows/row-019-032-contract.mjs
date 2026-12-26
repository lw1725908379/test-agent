/**
 * ROW-019-032 Android migration contract (flows layer: pure data + pure logic).
 *
 * Maps the PC merged chain (test/specs/ROW-019-032.spec.mjs S0-S8) onto the
 * Android fail-closed skeleton: stage capability gates, per-assertion
 * fail-closed reason codes, evidence requirements and the blocked result
 * envelope. No I/O, no device/lease/forward/reset/GM/TP/touch access and no
 * credentials; importable by specs and offline verifiers. Reason codes use the
 * framework vocabulary `<kind>: <code>` (kinds: env-block, oracle-invalid,
 * data-precondition, input-invalid, biz-fail, needs-human) so result.json and
 * classifyEntryError stay consistent with the other Android specs.
 */
export const CASE_ID = 'ROW-019-032';
export const PC_SPEC = 'test/specs/ROW-019-032.spec.mjs';
export const PC_CONTRACT = 'test/specs/ROW-019-032.assert.json';
export const MIGRATION_STATUS = 'blocked-provider-unavailable';
export const PLAN_PATH = 'android/.reports/pm/codebuddy-org-20261219/plans/AND-ROW-019-032.md';

const REASON_PATTERN = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/;

/**
 * Validate a framework reason code (`<kind>: <kebab-code>`). Used by the
 * envelope invariant so an unclassified failure can never be written into
 * result.json as if it were a known reason.
 * @param {*} value candidate reason string
 * @returns {boolean}
 */
export function isReasonCode(value) {
  return typeof value === 'string' && REASON_PATTERN.test(value);
}

/**
 * D1-D13 capability gaps frozen by the approved plan (AND-ROW-019-032 §4.2).
 * None of them is implemented here; each one keeps its stage/assertion
 * fail-closed until LD-approved capability work lands.
 */
export const CAPABILITY_GAPS = Object.freeze([
  {id:'D1', summary:'RESET_LENNY 重置 + travel.go 进 motel + ensureOnFoot + route/seat 就绪', impact:'S0', status:'unavailable', reason:'env-block: row019032-reset-lenny-scene-unavailable'},
  {id:'D2', summary:'/__qa/ui 与 /__qa/entities（含 vehicles/interactables）的 Android reader 与投影（含 rect→设备像素换算）', impact:'S2/S4/S5/S6', status:'unavailable', reason:'env-block: row019032-qa-ui-reader-unavailable', alsoReason:'env-block: row019032-qa-entities-reader-unavailable'},
  {id:'D3', summary:'guide.flags（lennyStart/pistol）与背包/装备读取', impact:'S1/S3/S4', status:'unavailable', reason:'oracle-invalid: row019032-guide-flags-unavailable', alsoReason:'oracle-invalid: row019032-pistol-inventory-oracle-unavailable'},
  {id:'D4', summary:'Unity 前台一次性 tap（rect→scrcpy DOWN/UP + 送达/列表变化校验）', impact:'S3/S4/S5/S6/S8', status:'unavailable', reason:'env-block: row019032-touch-tap-unavailable'},
  {id:'D5', summary:'motel 场景步行闭环真机验证（含 terrain/settle 1800ms）', impact:'S2/S5/S6', status:'unavailable', reason:'env-block: row019032-walk-coach-motel-unavailable'},
  {id:'D6', summary:'同场景 TP 兜底不可用（降级为走位优先）', impact:'S2/S5/S6', status:'unavailable-degraded', reason:'env-block: row019032-walk-coach-motel-unavailable'},
  {id:'D7', summary:'车辆可通行几何/路径规划 + 驾驶 joystick 闭环（油门/转向/手刹/脱困）', impact:'S7', status:'unavailable', reason:'env-block: row019032-drive-capability-unavailable'},
  {id:'D8', summary:'冲线长按分段推杆（≤3s 预算）+ 跨场景/州地图/roam 就绪与终态读回', impact:'S8', status:'unavailable', reason:'env-block: row019032-crossing-capability-unavailable'},
  {id:'D9', summary:'州地图 pin/进入按钮语义读取与点击', impact:'S8', status:'unavailable', reason:'env-block: row019032-crossing-capability-unavailable'},
  {id:'D10', summary:'截图取证（>1KB、脱敏水印不可见验证、同 run result.json 收口）', impact:'全部', status:'unavailable', reason:'env-block: row019032-evidence-capture-unavailable'},
  {id:'D11', summary:'场景切换（motel↔其它）、离开/进城/realm 模式状态读取', impact:'S0/S8', status:'unavailable', reason:'env-block: row019032-reset-lenny-scene-unavailable'},
  {id:'D12', summary:'移动端面板/菜单/终端在真机上的实际 DOM 与 rect 实测', impact:'S3/S4/S5/S6', status:'unverified', reason:'env-block: row019032-qa-ui-reader-unavailable'},
  {id:'D13', summary:'任务卡文本读取（taskOk 的 quest 兜底）', impact:'S8', status:'unavailable', reason:'oracle-invalid: row019032-quest-oracle-unavailable'},
]);

/**
 * S0-S8 stage gates. `requires` lists capability ids that a future provider
 * must supply; `evaluateStageGate` refuses a stage unless every required
 * capability is strictly `true`. `failClosed` is the reason code emitted when
 * any capability is missing. `decisions` names the pending LD decisions
 * (D-1..D8) that must be adjudicated before the stage may be implemented.
 */
export const STAGES = Object.freeze([
  {id:'S0', name:'环境初始化（RESET_LENNY + 回 motel + ensureOnFoot + 输入就绪）', pcSteps:'add 1', gaps:['D1','D11','D12'], decisions:['D-7'], requires:['resetLenny','travelToMotel','ensureOnFoot','inputReady'], failClosed:'env-block: row019032-reset-lenny-scene-unavailable'},
  {id:'S1', name:'重置后状态（lennyStart=0 基线）', pcSteps:'add 2', gaps:['D3'], decisions:['D-1'], requires:['qaStatusReader','guideFlagsOracle'], failClosed:'oracle-invalid: row019032-guide-flags-unavailable'},
  {id:'S2', name:'到莱尼并读提示（prompt.title=莱尼）', pcSteps:'add 3-4', gaps:['D2','D5','D6','D12'], decisions:[], requires:['qaEntitiesReader','qaUiReader','walkCoachMotel'], failClosed:'env-block: row019032-walk-coach-motel-unavailable'},
  {id:'S3', name:'莱尼对话推进（lennyStart=1 且 lenny_talk）', pcSteps:'add 5', gaps:['D2','D3','D4','D12'], decisions:['D-1'], requires:['qaUiReader','touchTap','guideFlagsOracle'], failClosed:'env-block: row019032-qa-ui-reader-unavailable'},
  {id:'S4', name:'黑市面板与领枪（shop 打开；pistol=1 或已持枪不重复发放）', pcSteps:'add 6-7', gaps:['D2','D3','D4','D12'], decisions:['D-1','D-2','D-3'], requires:['qaUiReader','touchTap','inventoryOracle'], failClosed:'env-block: row019032-touch-tap-unavailable'},
  {id:'S5', name:'停车终端并租车/召唤（出现 owner=player 车辆）', pcSteps:'add 8-9', gaps:['D2','D4','D5','D6','D12'], decisions:[], requires:['qaEntitiesReader','qaUiReader','touchTap','walkCoachMotel'], failClosed:'env-block: row019032-qa-entities-reader-unavailable'},
  {id:'S6', name:'到车门并上车（boardDist ≤2.0m，inCar=true）', pcSteps:'add 10-11', gaps:['D2','D4','D5','D12'], decisions:[], requires:['qaEntitiesReader','seatEntryOracle','touchTap','walkCoachMotel','faceTargetMotel'], failClosed:'oracle-invalid: row019032-seat-entry-oracle-unavailable'},
  {id:'S7', name:'驾驶到桥中段 [138,40] 与桥出口 [138,30]（plan.ok && ok）', pcSteps:'add 12-13', gaps:['D7'], decisions:['D-4'], requires:['vehicleGeometry','drivePlanner','driveJoystickClosedLoop'], failClosed:'env-block: row019032-drive-capability-unavailable'},
  {id:'S8', name:'冲线闭环与证据（crossed.ok / arrivedOk / taskOk / ≥9 张 >1KB 截图）', pcSteps:'add 14-16', gaps:['D8','D9','D10','D13'], decisions:['D-5','D-8'], requires:['longPressForwardBudget','crossSceneReadback','realmMapReader','touchTap','redactedScreenshot'], failClosed:'env-block: row019032-crossing-capability-unavailable'},
]);

/** Stage ids in execution order (S0..S8); convenience for verifiers. */
export const STAGE_IDS = Object.freeze(STAGES.map(stage => stage.id));

/**
 * A1-A15 assertion metadata mirrored from the approved plan §1.2. The Android
 * spec owns the matcher/gate lines for these ids; this table only carries the
 * fail-closed classification that seeds the blocked result envelope.
 */
export const ASSERTIONS = Object.freeze([
  {id:'A1', kind:'hard', failClosed:'oracle-invalid: row019032-guide-flags-unavailable', gaps:['D3'], decisions:['D-1']},
  {id:'A2', kind:'hard', failClosed:'env-block: row019032-qa-ui-reader-unavailable', gaps:['D2','D12'], decisions:[]},
  {id:'A3', kind:'hard', failClosed:'oracle-invalid: row019032-guide-flags-unavailable', gaps:['D3'], decisions:['D-1']},
  {id:'A4', kind:'hard', failClosed:'env-block: row019032-touch-tap-unavailable', gaps:['D2','D4','D5','D12'], decisions:[]},
  {id:'A5', kind:'hard', failClosed:'env-block: row019032-qa-ui-reader-unavailable', gaps:['D2','D4','D12'], decisions:[]},
  {id:'A6', kind:'hard', failClosed:'oracle-invalid: row019032-pistol-inventory-oracle-unavailable', gaps:['D2','D3','D4'], decisions:['D-1','D-2','D-3']},
  {id:'A7', kind:'hard', failClosed:'env-block: row019032-qa-entities-reader-unavailable', gaps:['D2','D4','D5'], decisions:[]},
  {id:'A8', kind:'hard', failClosed:'oracle-invalid: row019032-seat-entry-oracle-unavailable', gaps:['D2','D5'], decisions:[]},
  {id:'A9', kind:'hard', failClosed:'env-block: row019032-touch-tap-unavailable', gaps:['D2','D4','D5'], decisions:[]},
  {id:'A10', kind:'hard', failClosed:'env-block: row019032-drive-capability-unavailable', gaps:['D7'], decisions:['D-4']},
  {id:'A11', kind:'hard', failClosed:'env-block: row019032-drive-capability-unavailable', gaps:['D7'], decisions:['D-4']},
  {id:'A12', kind:'hard', failClosed:'env-block: row019032-crossing-capability-unavailable', gaps:['D8'], decisions:['D-5']},
  {id:'A13', kind:'hard', failClosed:'env-block: row019032-crossing-capability-unavailable', gaps:['D8','D9'], decisions:['D-5']},
  {id:'A14', kind:'hard', failClosed:'oracle-invalid: row019032-quest-oracle-unavailable', gaps:['D8','D13'], decisions:['D-5']},
  {id:'A15', kind:'hard', failClosed:'env-block: row019032-evidence-capture-unavailable', gaps:['D10'], decisions:['D-8']},
]);

/**
 * PC skip/throw preconditions mapped to Android fail-closed codes. Android
 * never skips the case: every PC data-precondition row stops the case with the
 * listed reason instead of being treated as passed.
 */
export const PRECONDITIONS = Object.freeze([
  {id:'P-S0', when:'reset/scene/onFoot/input 未验证', pcAction:'pc-skip-data-precondition', reason:'env-block: row019032-reset-lenny-scene-unavailable', gaps:['D1','D11'], decisions:['D-7']},
  {id:'P-S2', when:"!hasInter('lenny')", pcAction:'pc-skip-data-precondition', reason:'data-precondition: row019032-lenny-interactable-unavailable', gaps:['D2','D12'], decisions:[]},
  {id:'P-S4A', when:'黑市面板未打开 shop', pcAction:'throw', reason:'input-invalid: row019032-black-market-open-unverified', gaps:['D2','D4','D12'], decisions:['D-3']},
  {id:'P-S4B', when:'关闭黑市面板失败', pcAction:'throw', reason:'input-invalid: row019032-panel-close-unavailable', gaps:['D2','D4'], decisions:[]},
  {id:'P-S5A', when:'找不到停车终端', pcAction:'throw', reason:'data-precondition: row019032-parking-terminal-unavailable', gaps:['D2','D12'], decisions:[]},
  {id:'P-S5B', when:'终端无 rent/summon 且场景无玩家车辆', pcAction:'pc-skip-data-precondition', reason:'data-precondition: row019032-terminal-no-spawn-and-no-player-car', gaps:['D2','D4'], decisions:['D-2']},
  {id:'P-S6', when:'按 carDef 找不到玩家车辆', pcAction:'throw', reason:'data-precondition: row019032-player-vehicle-unavailable', gaps:['D2','D5'], decisions:[]},
  {id:'P-S8A', when:'冲线后加载失败', pcAction:'throw', reason:'biz-fail: row019032-crossing-load-failure', gaps:['D8','D11'], decisions:[]},
]);

/** Same-run evidence contract copied in spirit from the PC chain (9 shots). */
export const EVIDENCE = Object.freeze({
  attach:'steps',
  result:'result.json (steps S0-S8 + assertions block + screenshot state)',
  screenshots:Object.freeze([
    '01-reset.png','02-lenny.png','03-dialogue.png','04-market-claim.png','05-terminal.png',
    '06-car.png','07-bridge.png','08-near.png','09-cross.png',
  ]),
  minShotBytes:1001,
  redactionRequired:true,
  screenshotStatus:'missing',
});

/** Pending LD decisions (plan §6.4) that block choosing any equivalence. */
export const PENDING_DECISIONS = Object.freeze(['D-1','D-2','D-3','D-4','D-5','D-6','D-7','D-8']);

/**
 * Fail-closed capability gate for one stage. Returns `{allowed:false, reason,
 * missing}` unless every capability in `stage.requires` is strictly `true`;
 * unknown stage ids also fail closed. Pure function: it never reads a device
 * and never mutates the capability map.
 * @param {string} stageId one of STAGE_IDS
 * @param {Object<string, boolean>} [capabilities] verified capability flags
 * @returns {{allowed:boolean, reason:string|null, missing:string[]}}
 */
export function evaluateStageGate(stageId, capabilities = {}) {
  const stage = STAGES.find(item => item.id === stageId);
  if (!stage) return {allowed:false, reason:'env-block: row019032-stage-unknown', missing:['unknown-stage']};
  if (!capabilities || typeof capabilities !== 'object')
    return {allowed:false, reason:stage.failClosed, missing:[...stage.requires]};
  const missing = stage.requires.filter(key => capabilities[key] !== true);
  return {allowed:missing.length === 0, reason:missing.length === 0 ? null : stage.failClosed, missing};
}

/**
 * Build the initial blocked result envelope written by the fail-closed spec
 * entry. All stages are `not-run`, all assertions are `blocked` with their
 * reason codes, screenshots stay `missing`, and touch/TP request counters are
 * zero because this skeleton never talks to a device. `runId` falls back to
 * 'local' when it does not match the Playwright config whitelist.
 * @param {string} [runId] RN_ANDROID_RUN_ID value
 * @returns {Object} mutable envelope owned by the spec entry
 */
export function createBlockedEnvelope(runId = 'local') {
  const safeRunId = typeof runId === 'string' && /^[a-z0-9-]+$/.test(runId) ? runId : 'local';
  return {
    schemaVersion:1,
    runId:safeRunId,
    caseId:CASE_ID,
    status:'env-block',
    reason:'env-block: row019032-live-providers-unavailable',
    migrationStatus:MIGRATION_STATUS,
    touchRequests:0,
    tpRequests:0,
    sameRunEvidence:false,
    steps:STAGES.map((stage, index) => ({
      index,
      id:stage.id,
      name:stage.name,
      status:'not-run',
      reason:stage.failClosed,
      gaps:[...stage.gaps],
      requires:[...stage.requires],
    })),
    assertions:ASSERTIONS.map(item => ({
      id:item.id,
      kind:item.kind,
      status:'blocked',
      reason:item.failClosed,
      gaps:[...item.gaps],
    })),
    screenshots:{status:EVIDENCE.screenshotStatus, reason:'env-block: row019032-evidence-capture-unavailable', required:EVIDENCE.screenshots.length},
    summary:{blockedStages:STAGES.length, blockedAssertions:ASSERTIONS.length, verifiedAssertions:0},
  };
}

/**
 * Classify a thrown entry error into the envelope status/reason pair. A known
 * reason code keeps its kind (`env-block` etc.); any other error stays
 * `failed` and is never relabelled as a business pass or silently skipped.
 * @param {*} error thrown value from the spec entry
 * @returns {{status:string, reason:string}}
 */
export function classifyEntryError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const match = REASON_PATTERN.exec(message);
  return match ? {status:match[1], reason:message} : {status:'failed', reason:'row019032-unclassified-failure'};
}

/**
 * Offline invariant check for a fail-closed envelope: it must not claim
 * passed/executed/skipped stages or assertions, reasons must be valid reason
 * codes, touch/TP counters must stay zero and screenshots must not be marked
 * verified. Returns problems instead of throwing so verifiers can report them.
 * @param {Object} envelope result envelope built by createBlockedEnvelope
 * @returns {{ok:boolean, problems:string[]}}
 */
export function assertFailClosedEnvelope(envelope) {
  const problems = [];
  if (!envelope || typeof envelope !== 'object') return {ok:false, problems:['envelope-missing']};
  if (['passed','skipped'].includes(envelope.status)) problems.push('envelope-passed-or-skipped');
  if (!isReasonCode(envelope.reason)) problems.push('envelope-reason-invalid');
  if (envelope.touchRequests !== 0) problems.push('touch-requests-not-zero');
  if (envelope.tpRequests !== 0) problems.push('tp-requests-not-zero');
  for (const step of envelope.steps ?? []) {
    if (!isReasonCode(step.reason)) problems.push(`step-${step.id}-reason-invalid`);
    if (['passed','executed','skipped'].includes(step.status)) problems.push(`step-${step.id}-claimed-${step.status}`);
  }
  for (const item of envelope.assertions ?? []) {
    if (!isReasonCode(item.reason)) problems.push(`assertion-${item.id}-reason-invalid`);
    if (item.status === 'passed' || item.status === 'executed') problems.push(`assertion-${item.id}-claimed-${item.status}`);
  }
  if (!envelope.screenshots || envelope.screenshots.status === 'verified' || envelope.screenshots.status === 'passed')
    problems.push('screenshots-claimed-verified');
  return {ok:problems.length === 0, problems};
}
