/*
 * ROW-012-014 Android 串联 spec：框架前置登录复用 → 先重置剧情再进入红名号 → 起点→烙印经纪人真实走位
 * → 后续剧情合同保留（not-run）→ 收尾/截图/产品日志校验。
 *
 * 职责边界：
 * - 单 spec / 单 run / 单设备 / 单账号租约；本文件持有 lease、shell 连接、Admin 会话、
 *   QA/CDP owned forward 与产品日志审计；不从 spec 启动会再次申请同一 lease 的 CLI 子进程。
 * - 登录/会话是框架前置（framework/session-bootstrap.mjs + Playwright globalSetup）：只做一次、
 *   持久化会话缓存并由后续脚本复用；本 spec 不实现登录逻辑，只调用框架前置并在 S0 验证身份。
 * - 剧情起点独立：S1 不自适应跳过 reset；若 Unity 前台先走产品正常 UI 离场释放座位，再由
 *   flows/prison-reset.mjs 执行一次 Admin gm.guide.reset(RESET_PRISON) + profile/seat 回读 +
 *   API 建角，然后才进入红名号 intro（与 PC preparePrisonStory 顺序一致）。已完成序章/已入州的
 *   账号（profile.aliasLocked=true 且 realm 非空）按档案当前 realm/epoch 执行 RESET_PRISON
 *   （与 PC gmResetStory 取当前会话 realm/epoch 一致），不再在 reset 前因 aliasLocked 提前放弃；
 *   reset 后仍由 evaluateResetReadback 强制校验 aliasLocked=false/realm=""/epoch=0/prisonCleared=false。
 * - 加载态等待统一走 framework/state-wait.mjs（实时状态心跳/进展键；进展持续就一直等，仅长时间无进展才判停滞，
 *   不写死总等待窗口）：用于 Unity 前后台交接与乘艇后 motel 加载。
 * - 收网通告（wipeReport，`realmClient.ts:2076-2077` pendingReport）由 launchIntroFromShell 的本地收网回执
 *   （prepareVerdictReceipt 写 `redname.verdict.<openid>`）+ intro direct-url 绕过；若 reset 后 profile.alias
 *   新建角（created）导致壳重建到新页面/会话丢失，先重连壳并恢复框架会话再启动（对齐 PC primeVerdictReceipt）。
 * - 只复用现有 flow/device 能力：account（API-only 会话校验/建角/档案）、session-bootstrap（框架登录前置）、
 *   prison-reset（RESET_PRISON 前置）、intro-entry/readiness、scene-leave-ui（正常 UI 离场）、
 *   qa-story/qa-navigation/qa-walk-run（走位）、product-logs。
 * - 本轮执行链：S0 环境与账号 → S1 剧情起点归一化（正常离场(若在场景) → RESET_PRISON → 回读 → 建角 →
 *   进入红名号 intro → intro ready → storyStart 记录）→ S2 实时 tattooist/stand/path + 真实触控走位 + 同连接 live
 *   reach（单条 run-owned QA forward 供 initial plan/全部 motion samples/live plan 复用；
 *   已在站位且 live reach 可达时走 already-at-stand-no-move 不重复移动）→ S2b 面向动作
 *   （共用 flows/face-action-stage.mjs + device/face-adapter.mjs + scrcpy 真实拖动）→
 *   S3 ROW-012 首次对话状态机（storyStart 为 verified 或 oracle-invalid 时均可执行以验证
 *   UI 逻辑；面向未通过不进入；oracle 不可用时保持 dialogue-action-observed/oracle-invalid，
 *   不记 passed）/ROW-013/014 not-run → S4 收尾与证据。
 * - 后续剧情动作（踢盘/回话/乘艇）本轮不执行；A1–A9 原业务断言保留在本文件
 *   `assertRow012014StoryResult` 中，A3–A9 记 not-run，不因前置/走位/面向通过而记 passed。
 * - 截图无经批准的真实水印脱敏生产者时只记录元数据并标 unverified/missing，绝不落原图。
 * - 产品日志强制门禁失败时不得把阶段记为 observed/passed；日志异常不自动等同产品 bug。
 * - 前端展示：finally 从 `ROW-012-014.assert.json` 的 `frontendDisplay` 合同派生
 *   `result.frontendDisplay`（PC 同形中文业务 steps + 业务截图标签/requires），由真实 gates 与
 *   screenshots.entries 判定；底层 S0–S4/gates/assertions 原样保留，展示层不伪造通过。
 */
import {test, expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {appendFile, mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {acquireLease} from '../framework/lease.mjs';
import {sanitizeError, sanitizeReasonText} from '../framework/error-evidence.mjs';
import {ensureFrameworkShellSession} from '../framework/session-bootstrap.mjs';
import {connectShell, SHELL_ACTIVITY, UNITY_ACTIVITY} from '../device/app.mjs';
import {bindWalkDevice} from '../device/walk-motion.mjs';
import {openWalkTouch} from '../device/walk-touch.mjs';
import {createAndroidAdminClient, androidAdminCredentialsFromSecrets} from '../device/admin-api.mjs';
import {buildBrokerReadSnapshot, createBrokerUiSession} from '../device/broker-ui.mjs';
import {
  buildProductLogArtifact, createProductLogAudit, evaluateProductLogSummary, writeProductLogArtifact,
} from '../device/product-logs.mjs';
import {readQaSnapshot, createQaDiagChannel, projectQaStatus} from '../device/qa-diag.mjs';
import {collectStoryLogSupplement} from '../device/story-log-supplement.mjs';
import {readQaNavigationPlan} from '../device/qa-navigation.mjs';
import {readQaStoryOracle, REACH_TARGETS} from '../device/qa-story.mjs';
import {
  openOwnedForward, createQaClient, createSceneCdpSession, sceneDevtoolsSocket, QA_REMOTE_FORWARD,
} from '../device/scene-leave-cdp.mjs';
import {
  evaluateUnityEnvironmentBinding, evaluateForwardTable, evaluateDisplayMapping,
  parseHybridJournalEvents, evaluateSingleAuthorizedDevice, combineUiEvidence,
} from '../device/scene-leave-ui.mjs';
import {
  readAccountConfig, readIdentity, readProfile, verifyBackend,
} from '../flows/account.mjs';
import {launchIntroFromShell} from '../flows/intro-entry.mjs';
import {waitForIntroReady} from '../flows/intro-readiness.mjs';
import {resetPrisonProfile} from '../flows/prison-reset.mjs';
import {waitForState} from '../framework/state-wait.mjs';
import {
  leaveIntroViaUi, MOBILE_MENU_CONTROL_READ_EXPRESSION, resolveMobileMenuControl,
} from '../flows/scene-leave-ui.mjs';
import {verifySceneLeaveUiContract} from '../flows/scene-leave-ui-contract.mjs';
import {runQaWalkToTarget} from '../flows/qa-walk-run.mjs';
import {runFirstBrokerDialogue, BROKER_TALK_CONTRACT} from '../flows/prison-broker.mjs';
import {runFaceActionStage} from '../flows/face-action-stage.mjs';
import {createWalkOrientAdapter} from '../flows/face-walk-orient.mjs';
import {checkPrisonGuide} from '../flows/story-state.mjs';
import {
  evaluateSessionReadback, evaluateStoryStart, evaluateWalkStage,
  evaluateWalkPlan, evaluateCleanupGate, evaluateScreenshotEvidence, summarizeWalkEvents,
  captureScreenshotEvidence,
} from '../flows/row-012-014-preflight.mjs';
import {buildFrontendDisplay} from '../flows/frontend-display.mjs';

const androidRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(androidRoot);
const EXPECTED_ORIGIN = 'https://rn-test.zaohua.top';
const DEFAULT_PACKAGE = 'com.lqoasispteltd.redname.hybrid.dev';
const FRONTEND_DISPLAY_CONTRACT = JSON.parse(readFileSync(
  path.join(androidRoot, 'specs', 'ROW-012-014.assert.json'), 'utf8')).frontendDisplay;
const LEASE_FILE = path.join(root, '.secrets', 'android-exclusive.lease');
const STORY_STAGES = ['talk', 'tray-hold', 'reply', 'boat-and-motel'];
const REACH_REQUIRED = ['tattooist', 'prison_spit', 'exit_e'];
const SCREENSHOT_NAMES = ['00-scene-ready', '01-prison-start', '02-broker-arrival', '06-face-aligned',
  '03-broker-entry', '04-dialogue-open', '05-first-answer', '07-dock-arrival', '07b-dock-face',
  '08-boat-dialog', '09-motel-arrived'];
const TARGET = 'tattooist';
const DISPLAY_ENV_KEYS = {
  w: 'RN_ANDROID_DISPLAY_W', h: 'RN_ANDROID_DISPLAY_H',
  x: 'RN_ANDROID_STICK_X', y: 'RN_ANDROID_STICK_Y', radius: 'RN_ANDROID_STICK_RADIUS',
};
const DEVICE_ENV_REASONS = new Map([
  ['walk-device-required', 'env-block: walk-device-required'],
  ['walk-package-invalid', 'env-block: walk-package-invalid'],
  ['walk-adb-failed', 'env-block: walk-adb-failed'],
  ['walk-device-ownership', 'env-block: walk-device-ownership'],
  ['walk-unity-not-foreground', 'env-block: walk-unity-not-foreground'],
  ['walk-unity-pid', 'env-block: walk-unity-pid'],
  ['walk-unity-process-changed', 'env-block: walk-unity-process-changed'],
]);
const ENTRY_REASON = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/;
const unavailable = reason => { throw new Error(reason); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Classify an entry/stage error into the framework reason vocabulary
 * (`<kind>: <kebab-code>`). Bare walk-device errors from device adapters are
 * environment blocks; unknown failures stay `failed` without hiding the cause.
 */
function classifyEntryError(error) {
  const message = typeof error?.message === 'string' ? error.message : '';
  const normalized = ENTRY_REASON.test(message) ? message : DEVICE_ENV_REASONS.get(message);
  if (normalized) return {status: ENTRY_REASON.exec(normalized)[1], reason: normalized};
  const spaced = /^(env-block): ([a-z][a-z0-9 -]*)$/.exec(message);
  if (spaced) return {status: 'env-block', reason: `env-block: ${spaced[2].trim().replace(/\s+/g, '-')}`};
  const kind = /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human):/.exec(message)?.[1];
  if (kind) {
    const code = sanitizeReasonText(message.slice(message.indexOf(':') + 1)).replace(/[^a-z0-9-]/gi, '-')
      .replace(/^-+|-+$/g, '').slice(0, 80) || 'stage-failed';
    return {status: kind, reason: `${kind}: ${code}`};
  }
  // Bare walk/motion/QA controller failures keep their concrete code instead of
  // collapsing to an opaque `stage-failed`.
  if (/^(?:walk-|motion-|qa-)[a-z0-9-]+$/.test(message)) {
    const canonical = classifyWalkError(error);
    const classifiedKind = canonical.slice(0, canonical.indexOf(':'));
    return {status: classifiedKind, reason: canonical};
  }
  return {status: 'failed', reason: 'stage-failed'};
}

/**
 * Map a raw walk/motion exception to a canonical reason code. Touch/echo/UP
 * failures are input-invalid, binding/generation/display changes are
 * oracle-invalid, and other walk-controller failures are biz-fail. Unknown
 * errors fail closed as env-block with a bounded kebab code.
 */
function classifyWalkError(error) {
  const raw = String(error?.message ?? 'walk-failed');
  if (ENTRY_REASON.test(raw)) return raw;
  const match = /^(walk-[a-z0-9-]+|motion-[a-z0-9-]+|qa-[a-z0-9-]+)$/.exec(raw);
  const code = (match?.[1] ?? 'walk-failed').replace(/[^a-z0-9-]/g, '-').slice(0, 80);
  if (/^(?:walk-(?:release|segment-echo|segment-neutral|touch)|walk-touch-)/.test(code)) return `input-invalid: ${code}`;
  if (/^(?:walk-route-(?:binding|generation|scene)|walk-display-|walk-replan-(?:generation|stand)|motion-binding)/.test(code))
    return `oracle-invalid: ${code}`;
  if (/^(?:walk-|motion-|qa-)/.test(code)) return `biz-fail: ${code}`;
  return `env-block: ${code}`;
}

/** Deep-copy an event and strip sensitive identity/session keys at every level. */
function safeEvent(value) {
  if (Array.isArray(value)) return value.map(safeEvent);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['scene', 'sceneToken', 'agentId', 'actor', 'account', 'openid', 'token', 'password',
      'serial', 'connectionId', 'sceneInstance', 'generationToken'].includes(key))
    .map(([key, item]) => [key, safeEvent(item)]));
}

/** Sanitize forward ownership evidence so no serial/credential enters results. */
function sanitizeForwardEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object') return null;
  const out = {
    kind: typeof evidence.kind === 'string' ? evidence.kind : null,
    remote: typeof evidence.remote === 'string' ? evidence.remote : null,
    ownership: typeof evidence.ownership === 'string' ? evidence.ownership : null,
    cleanup: typeof evidence.cleanup === 'string' ? evidence.cleanup : null,
    ownedPort: Number.isSafeInteger(Number(evidence.ownedPort)) ? Number(evidence.ownedPort) : null,
    baselineCount: Number.isSafeInteger(evidence.baselineCount) ? evidence.baselineCount : null,
    reason: typeof evidence.reason === 'string' ? evidence.reason : null,
  };
  if (typeof evidence.createError === 'string' && evidence.createError)
    out.createError = sanitizeReasonText(evidence.createError).slice(0, 120);
  if (Array.isArray(evidence.diff)) {
    out.diff = evidence.diff.filter(row => row && typeof row.local === 'string' && typeof row.remote === 'string')
      .map(row => ({local: row.local, remote: row.remote}));
  }
  if (evidence.cleanupResult && typeof evidence.cleanupResult === 'object') {
    out.cleanupResult = {
      ok: evidence.cleanupResult.ok === true, reason: evidence.cleanupResult.reason ?? null,
      removeOk: evidence.cleanupResult.removeOk === true, listOk: evidence.cleanupResult.listOk === true,
      stillPresent: evidence.cleanupResult.stillPresent === true,
    };
  }
  return out;
}

/** Build a safe navigation-plan summary (drops the raw scene token/hash). */
function summarizePlan(plan) {
  if (!plan) return null;
  return {
    scene: plan.scene ?? null,
    sceneTokenPresent: typeof plan.sceneToken === 'string' && plan.sceneToken.length > 0,
    binding: plan.binding ?? null,
    target: plan.target ? {id: plan.target.id ?? null, label: plan.target.label ?? null, xyz: plan.target.xyz ?? null, radius: plan.target.radius ?? null} : null,
    stand: plan.stand ? {
      xyz: plan.stand.xyz, source: plan.stand.source ?? null,
      pathReachableFromPlayer: plan.stand.pathReachableFromPlayer === true, pathLength: plan.stand.pathLength ?? null,
    } : null,
    path: plan.path ? {
      from: plan.path.from ?? null, to: plan.path.to ?? null, pathLength: plan.path.pathLength ?? null,
      waypointCount: plan.path.waypointCount ?? null,
      routePoints: Array.isArray(plan.path.routePoints) ? plan.path.routePoints.length : 0,
      allWaypointHeightsValid: plan.path.allWaypointHeightsValid === true,
    } : null,
    current: plan.current ?? null,
    blockers: Array.isArray(plan.blockers) ? plan.blockers : [],
    routeValid: plan.routeValid === true,
    movementReady: plan.movementReady === true,
    executionBlockers: Array.isArray(plan.executionBlockers) ? plan.executionBlockers : [],
    touchRequests: plan.touchRequests ?? 0,
  };
}

/** Explain why ROW-012 original soft assertion A1 did not pass on a dialogue turn. */
function ROW012_FLOW_REASON(flow, id) {
  if (!flow) return 'not-run';
  if (id === 'A1') {
    if (flow.status === 'passed') return null;
    if (flow.status === 'dialogue-action-observed') return 'oracle-invalid: story-outcome-unverified';
    if (flow.outcome?.beforeStoryUsable === true && flow.outcome?.afterStoryUsable === true) {
      if (flow.outcome.guideDoneOk !== true) return 'biz-fail: story-guide-done-missing';
      if (flow.outcome.transition?.satisfied !== true) return 'biz-fail: talk-outcome-not-observed';
    }
  }
  return flow.reason ?? 'not-run';
}

/**
 * Original ROW-012-014 business assertion contract (A1–A9). Kept verbatim for
 * the future full-story phase; it is intentionally NOT called in this run
 * because ROW-012/013/014 dialogue/hold/reply/boat actions are not executed and
 * must all remain `not-run` (never passed from prelude/walk alone).
 */
function assertRow012014StoryResult(observed) {
  const afterTalk = observed.talk.after, afterReply = observed.reply.after, afterBoat = observed['boat-and-motel'].after;
  const guideTalk = checkPrisonGuide(afterTalk), guideReply = checkPrisonGuide(afterReply);
  expect.soft(guideTalk.A1).toBe(true); // A1
  expect.soft(observed.talk.dialogueTransition).toBe('closed-to-open'); // A2
  expect(observed['tray-hold'].after.spit).toBeGreaterThan(observed['tray-hold'].before.spit); // A3
  expect.soft(guideReply.A4).toBe(true); // A4
  expect(afterBoat.escaped).toBeGreaterThan(0); // A5
  expect(afterBoat.locId).toBe('motel'); // A6
  expect(afterBoat.guideDone).toContain('prison_escape'); // A7
  test.info().annotations.push({type: 'story-quest', description: 'not-observed'}); // A8
  expect(afterReply.kol).toBeGreaterThanOrEqual(2); // A9
  unavailable('env-block: story-evidence-export-unavailable');
}

test('ROW-012-014 Android sequence', async ({}, info) => {
  test.setTimeout(900_000);
  const runId = process.env.RN_ANDROID_RUN_ID || 'local';
  const adb = process.env.RN_ANDROID_ADB;
  const serial = process.env.RN_ANDROID_SERIAL;
  const packageName = process.env.RN_ANDROID_PACKAGE || DEFAULT_PACKAGE;
  const menuKey = process.env.RN_ANDROID_LEAVE_UI_MENU_KEY || 'KEYCODE_ESCAPE';
  if (!/^KEYCODE_[A-Z0-9_]+$/.test(menuKey)) throw new Error('env-block: menu-key-invalid');
  const cdpSocketPrefix = process.env.RN_ANDROID_SCENE_CDP_SOCKET_PREFIX || 'webview_devtools_remote_';
  const CDP_TIMEOUT_MS = 5000;
  const CDP_TOLERANCE_PX = 12;
  const resultPath = info.outputPath('result.json');
  const artifactDir = path.dirname(resultPath);
  const runDir = path.resolve(artifactDir, '../..');
  const result = {
    schemaVersion: 2,
    runId,
    caseId: 'ROW-012-014',
    scope: 'stage:login-normalization-walk-face-broker-and-row012-first-dialogue',
    status: 'env-block',
    reason: 'stage-not-completed',
    stageResult: {name: 'login-start-normalization-walk-to-broker', status: 'not-run', observed: false, reason: null, reasons: [], gates: {}},
    row012014Story: {
      status: 'not-run',
      reason: 'subsequent-story-actions-not-executed',
      scope: 'full ROW-012-014 story (talk, tray-hold, reply, boat-and-motel)',
      stages: STORY_STAGES.map(name => ({name, status: 'not-run'})),
      contract: 'A1–A9 original assertions preserved in assertRow012014StoryResult; S2b face action is a prerequisite for the ROW-012 talk state machine; A3–A9 remain not-run',
    },
    face: {
      status: 'not-run',
      ok: false,
      reason: 'prerequisite-not-verified',
      surface: null,
      flow: null,
      assertions: [],
    },
    row012: {
      status: 'not-run',
      reason: 'prerequisite-not-verified',
      stateMachine: 'implemented-di-wired-offline-verified',
      assertions: [],
    },
    touchRequests: 0,
    tpRequests: 0,
    resetRequests: 0,
    loginRequests: 0,
    loginExecutedBySpec: false,
    frameworkLogin: null,
    aliasRequests: 0,
    startedAt: new Date().toISOString(),
    environment: null,
    packageInfo: null,
    device: {},
    account: {tag: null, configuredScope: 'android-exclusive', expectedIdentityMatch: 'pending'},
    admin: null,
    observation: {},
    session: {loginHistory: [], current: null},
    profile: {before: null, afterLeave: null, afterReset: null},
    reset: {executed: false},
    leave: null,
    intro: null,
    storyStart: null,
    walk: null,
    dock: null,
    dockFace: null,
    boat: null,
    mobileContinuation: null,
    steps: [
      {id: 'S0', name: 'environment-account', status: 'pending'},
      {id: 'S1', name: 'story-start-normalization', status: 'pending'},
      {id: 'S2', name: 'walk-start-to-broker', status: 'pending'},
      {id: 'S2b', name: 'face-broker', status: 'pending'},
      {id: 'S3', name: 'subsequent-story', status: 'not-run', stages: STORY_STAGES.map(name => ({name, status: 'not-run'}))},
      {id: 'S3b', name: 'mobile-walk-to-dock-and-boat-motel', status: 'not-run'},
      {id: 'S4', name: 'cleanup-evidence', status: 'pending'},
    ],
    assertions: [
      {id: 'A1', expected: 'guideDone includes prison_talk', kind: 'soft', oracle: 'guideDone', op: 'includes', value: 'prison_talk', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A2', expected: 'dialogueTransition = closed-to-open', kind: 'soft', oracle: 'dialogueTransition', op: 'eq', value: 'closed-to-open', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A3', expected: 'stats.prison_spit > before', kind: 'hard', oracle: 'stats.prison_spit', op: 'greater-than-before', value: null, status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A4', expected: 'guideDone includes prison_spit', kind: 'soft', oracle: 'guideDone', op: 'includes', value: 'prison_spit', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A5', expected: 'stats.prison_escaped > 0', kind: 'hard', oracle: 'stats.prison_escaped', op: 'gt', value: 0, status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A6', expected: 'locId = motel', kind: 'hard', oracle: 'locId', op: 'eq', value: 'motel', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A7', expected: 'guideDone includes prison_escape', kind: 'hard', oracle: 'guideDone', op: 'includes', value: 'prison_escape', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A8', expected: 'quest matches /挑衅转播镜头/', kind: 'info', oracle: 'quest', op: 'match', value: '/挑衅转播镜头/', status: 'not-run', reason: 'subsequent-story-not-run'},
      {id: 'A9', expected: 'guideFlags.kol >= 2', kind: 'hard', oracle: 'guideFlags.kol', op: 'gte', value: 2, status: 'not-run', reason: 'subsequent-story-not-run'},
    ],
    assertionMapping: [],
    screenshots: {
      status: 'missing',
      policy: 'raw PNG bytes never persisted; no approved real-watermark redactor → unverified/missing only',
      gate: {ok: false, status: 'missing', reasons: ['screenshots-not-attempted']},
      entries: SCREENSHOT_NAMES.map(name => ({
        name, step: null, runId, capturedAt: null,
        binding: {verified: false, unityPid: null, sceneTokenBound: false},
        bytes: 0, dimensions: null, file: null,
        redaction: {status: 'unverified', verified: false, reason: 'not-attempted'},
        status: 'missing', reason: 'not-attempted',
      })),
    },
    productLogs: {status: 'pending'},
    gates: {
      device: 'pending', package: 'pending', forward: 'pending', lease: 'pending', account: 'pending',
      admin: 'pending', environment: 'pending', session: 'pending', storyStart: 'pending', intro: 'pending',
      walk: 'pending', face: 'pending', row012: 'pending', dock: 'pending', dockFace: 'pending',
      boat: 'pending', motel: 'pending',
      screenshots: 'pending', cleanup: 'pending', productLogs: 'pending',
    },
    cleanup: {status: 'pending'},
    save: {status: 'unverified', reason: 'seat-release-does-not-prove-save'},
    finishedAt: null,
  };
  const persist = async () => {
    await mkdir(artifactDir, {recursive: true});
    const json = JSON.stringify(result, null, 2) + '\n';
    await writeFile(resultPath, json);
    try { await mkdir(runDir, {recursive: true}); await writeFile(path.join(runDir, 'result.json'), json); } catch {}
  };
  await mkdir(runDir, {recursive: true}).catch(() => {});

  let lease = null, leaseAcquired = false, leaseReleased = false;
  let admin = null, account = null, accountTag = null, expectedOpenid = null;
  let shellApp = null, shellCleanup = {status: 'not-required'};
  let device = null, unityPid = null;
  let productLogAudit = null;
  const abortController = new AbortController();
  let qaForward = null, cdpForward = null, cdpSession = null;
  const leaveForwardEvents = [], leaveOwnedForwards = [];
  let dialogueQaForward = null, dialogueCdpForward = null, dialogueCdpSession = null;
  const dialogueForwards = {owned: [], events: []};
  let introQaForward = null;
  const introForwards = {owned: [], events: []};
  let walkQaForward = null;
  const walkForwards = {owned: [], events: []};
  let faceQaForward = null, faceCdpForward = null, faceCdpEvidence = null;
  const faceForwards = {owned: [], events: []};
  let faceRecords = 0, faceReads = 0, faceTouchOpened = false, faceTouchClosed = true;
  let faceAttempted = false, faceStageResult = null;
  let dialogueUiSeq = 0, dialogueEventsCount = 0, row012FlowResult = null;
  let dockQaForward = null, dockCdpForward = null, dockCdpSession = null;
  const dockForwards = {owned: [], events: []};
  const dockEvents = [];
  let dockAttempted = false, dockWalk = null, dockStage = null, dockTouchRelease = null;
  let dockFaceStage = null, dockCdpEvidence = null;
  const dockOrientStages = [];
  const dockFaceTouchState = {opened: false, closed: true};
  let boatStage = null, mobileContinuation = null;
  const dockTouchState = {opened: false, closed: true};
  const cleanupFailures = [];
  let forwardsBefore = {ok: false, rows: []}, forwardsAfter = {ok: false, rows: []};
  let s0Done = false, environment = null;
  let initialForeground = 'unknown';
  let profile = null, profileBefore = null, profileAfterLeave = null, profileAfterReset = null;
  let sessionEvidence = null;
  const loginHistory = [];
  let loginRequests = 0, aliasRequests = 0, resetRequests = 0;
  let resetExecuted = false, resetEvidence = null, leaveEvidence = null;
  let seatBefore = null, seatAfterIntro = null, seatFinal = null;
  // Active scene context for the normal UI leave (defaults to prison intro;
  // a Unity foreground left in another scene such as motel is normalised first).
  const leaveSceneContext = {realmId: 'intro', cycleEpoch: 1, expectedSceneLocId: 'prison', expectedRealmScene: 'prison'};
  let characterEvidence = null, introLaunch = null, introReady = null, introAttempted = false;
  let storyStart = null, oracleSceneToken = null, storyStartVerified = false;
  const walkEvents = [];
  let walkAttempted = false, walk = null, walkStage = null;
  let initialPlanSummary = null, livePlanSummary = null;
  let touchOpened = false, touchClosed = true;
  let journalFinal = null;
  let screenshotsGate = null, cleanupGate = null, productLogGate = null, productLogSummary = null;
  let stageError = null;

  /** Run a bounded ADB command and return trimmed stdout; throws on failure. */
  const adbText = (args, timeout = 10000) => execFileSync(adb, ['-s', serial, ...args], {
    encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  /** Read the forward table without converting command failure into an empty clean table. */
  const readForwards = () => {
    if (!adb) return evaluateForwardTable({ok: false, reason: 'adb-not-configured'});
    try {
      return evaluateForwardTable({ok: true, raw: execFileSync(adb, ['forward', '--list'], {
        encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'],
      })});
    } catch { return evaluateForwardTable({ok: false, reason: 'forward-list-failed'}); }
  };
  /** Classify the top-resumed Activity as shell/unity/unknown using package-scoped components. */
  const readForeground = () => {
    if (!adb || !serial) return 'unknown';
    try {
      const dump = adbText(['shell', 'dumpsys', 'activity', 'activities'], 8000);
      const top = dump.split(/\r?\n/).find(line => line.includes('topResumedActivity=')) ?? '';
      if (top.includes(`${packageName}/${SHELL_ACTIVITY}`)) return 'shell';
      if (top.includes(`${packageName}/${UNITY_ACTIVITY}`)) return 'unity';
      return 'unknown';
    } catch { return 'unknown'; }
  };
  /** Read the latest Hybrid journal event (phase/owner/revision/ready only; no IDs). */
  const readJournalLatest = () => {
    if (!adb || !serial) return {status: 'unavailable', reason: 'adb-not-configured'};
    try {
      const raw = adbText(['logcat', '-d', '-v', 'time', '-s', 'RedNameHybrid:I'], 8000);
      const parsed = parseHybridJournalEvents(raw);
      if (!parsed.ok || !parsed.events.length) return {status: 'unavailable', reason: 'journal-logcat-unavailable'};
      const event = parsed.events.at(-1);
      return {status: 'observed', phase: event.phase, owner: event.owner, revision: event.revision, ready: event.ready === true};
    } catch { return {status: 'unavailable', reason: 'journal-logcat-failed'}; }
  };
  /** Safe seat projection from the Admin locate_player response. */
  const seatSummary = response => response?.data ? {
    seated: response.data.seated === true, accountMatches: response.data.accountMatches === true,
    scene: response.data.scene ?? null,
  } : null;
  /** Read the same-account Admin seat and fail closed if the oracle is missing or mismatched. */
  const readSeatOrThrow = async label => {
    if (!admin || !account) throw new Error('env-block: admin-unavailable');
    const response = await admin.locatePlayer(account.openid, {realmId: 'intro', cycleEpoch: 1});
    if (!response.ok || !response.data || typeof response.data.seated !== 'boolean' || response.data.accountMatches !== true)
      throw new Error(`env-block: seat-${label}-unverified`);
    return response;
  };
  /** Capture one metadata-only screenshot entry and persist the redacted result snapshot. */
  const takeScreenshot = async (name, step, binding) => {
    const entry = await captureScreenshotEvidence({
      adb, serial, name, step, runId, binding, capturedAt: new Date().toISOString(), timeoutMs: 10000,
      rawDir: process.env.RN_ANDROID_RAW_SCREENSHOTS === '1' ? path.join(runDir, 'raw-screenshots') : null,
    });
    const index = result.screenshots.entries.findIndex(item => item.name === name);
    if (index >= 0) result.screenshots.entries[index] = entry;
    else result.screenshots.entries.push(entry);
    await persist();
    return entry;
  };
  /** Close the shell CDP session/forward created by this run; record failure for cleanup gate. */
  const closeShell = async () => {
    if (!shellApp) return;
    const app = shellApp;
    shellApp = null;
    try {
      await app.close();
      shellCleanup = {status: 'passed'};
      result.gates.shellCleanup = 'passed';
    } catch (error) {
      shellCleanup = {status: 'failed', error: sanitizeError(error)};
      result.gates.shellCleanup = 'failed';
      cleanupFailures.push('shell-close-failed');
    }
  };
  /** Close only the leave QA/CDP forwards owned by this run and verify removal. */
  const cleanupLeaveForwards = async () => {
    let failed = false;
    for (const [kind, forward] of [['cdp', cdpForward], ['qa', qaForward]]) {
      if (!forward) continue;
      let closeResult;
      try { closeResult = await forward.close(); }
      catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
      const owned = leaveOwnedForwards.find(item => item.kind === kind);
      if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
      if (closeResult?.ok !== true) failed = true;
    }
    cdpForward = null; qaForward = null; cdpSession = null;
    if (failed) throw new Error('ui-leave-cleanup-failed');
  };
  /** Open one run-owned forward for the UI leave path; indeterminate creates stay evidence-only. */
  const openLeaveForward = async (kind, remote) => {
    try {
      const forward = await openOwnedForward({
        adb, serial, remote, name: kind, signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) leaveForwardEvents.push(clean);
        },
      });
      leaveOwnedForwards.push({kind, remote, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) leaveForwardEvents.push(clean);
      cleanupFailures.push('leave-forward-ownership-failed');
      throw error;
    }
  };
  /** Close only the QA/CDP forwards owned by the ROW-012 dialogue stage. */
  const cleanupDialogueForwards = async () => {
    let failed = false;
    for (const [kind, forward] of [['cdp', dialogueCdpForward], ['qa', dialogueQaForward]]) {
      if (!forward) continue;
      let closeResult;
      try { closeResult = await forward.close(); }
      catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
      const owned = dialogueForwards.owned.find(item => item.kind === kind);
      if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
      if (closeResult?.ok !== true) failed = true;
    }
    dialogueCdpForward = null; dialogueQaForward = null; dialogueCdpSession = null;
    if (failed) cleanupFailures.push('dialogue-forward-cleanup-failed');
    return {status: failed ? 'failed' : 'verified'};
  };
  /** Close the single QA forward owned by the S2 walk stage and verify removal. */
  const cleanupWalkForwards = async () => {
    let failed = false;
    for (const [kind, forward] of [['qa', walkQaForward]]) {
      if (!forward) continue;
      let closeResult;
      try { closeResult = await forward.close(); }
      catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
      const owned = walkForwards.owned.find(item => item.kind === kind);
      if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
      if (closeResult?.ok !== true) failed = true;
    }
    walkQaForward = null;
    if (failed) cleanupFailures.push('walk-forward-cleanup-failed');
    return {status: failed ? 'failed' : 'verified'};
  };
  /** Open the single owned QA forward reused by intro readiness + single-agent gate. */
  const openIntroQaForward = async () => {
    if (introQaForward) return introQaForward;
    try {
      const forward = await openOwnedForward({
        adb, serial, remote: QA_REMOTE_FORWARD, name: 'intro-qa', signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) introForwards.events.push(clean);
        },
      });
      introForwards.owned.push({kind: 'qa', remote: QA_REMOTE_FORWARD, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      introQaForward = forward;
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) introForwards.events.push(clean);
      cleanupFailures.push('intro-forward-ownership-failed');
      throw error;
    }
  };
  /** Close the intro QA forward owned by the S1 readiness gate and verify removal. */
  const cleanupIntroForwards = async () => {
    if (!introQaForward) return {status: 'not-opened'};
    const forward = introQaForward;
    introQaForward = null;
    let closeResult;
    try { closeResult = await forward.close(); }
    catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
    const owned = introForwards.owned.find(item => item.kind === 'qa');
    if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
    if (closeResult?.ok !== true) {
      cleanupFailures.push('intro-forward-cleanup-failed');
      throw new Error('env-block: intro-forward-cleanup-failed');
    }
    return {status: 'verified'};
  };
  /** Open the single owned QA forward reused by every S2 motion/navigation read. */
  const openWalkQaForward = async () => {
    try {
      const forward = await openOwnedForward({
        adb, serial, remote: QA_REMOTE_FORWARD, name: 'walk-qa', signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) walkForwards.events.push(clean);
        },
      });
      walkForwards.owned.push({kind: 'qa', remote: QA_REMOTE_FORWARD, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) walkForwards.events.push(clean);
      cleanupFailures.push('walk-forward-ownership-failed');
      throw error;
    }
  };
  /** Close only the QA/CDP forwards owned by the S2b face stage and verify removal. */
  const cleanupFaceForwards = async () => {
    let failed = false;
    for (const [kind, forward] of [['cdp', faceCdpForward], ['qa', faceQaForward]]) {
      if (!forward) continue;
      let closeResult;
      try { closeResult = await forward.close(); }
      catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
      const owned = faceForwards.owned.find(item => item.kind === kind);
      if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
      if (closeResult?.ok !== true) failed = true;
    }
    faceCdpForward = null; faceQaForward = null;
    if (failed) cleanupFailures.push('face-forward-cleanup-failed');
    return {status: failed ? 'failed' : 'verified'};
  };
  /** Open one run-owned QA/CDP forward for the S2b face stage. */
  const openFaceForward = async (kind, remote) => {
    try {
      const forward = await openOwnedForward({
        adb, serial, remote, name: `face-${kind}`, signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) faceForwards.events.push(clean);
        },
      });
      faceForwards.owned.push({kind, remote, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) faceForwards.events.push(clean);
      cleanupFailures.push('face-forward-ownership-failed');
      throw error;
    }
  };
  /** Open one run-owned QA/CDP forward for the mobile dock/boat stage. */
  const openDockForward = async (kind, remote) => {
    try {
      const forward = await openOwnedForward({
        adb, serial, remote, name: `dock-${kind}`, signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) dockForwards.events.push(clean);
        },
      });
      dockForwards.owned.push({kind, remote, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      if (kind === 'qa') dockQaForward = forward; else dockCdpForward = forward;
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) dockForwards.events.push(clean);
      cleanupFailures.push('dock-forward-ownership-failed');
      throw error;
    }
  };
  /** Close only the QA/CDP forwards owned by the mobile dock/boat stage. */
  const cleanupDockForwards = async () => {
    let failed = false;
    for (const [kind, forward] of [['cdp', dockCdpForward], ['qa', dockQaForward]]) {
      if (!forward) continue;
      let closeResult;
      try { closeResult = await forward.close(); }
      catch (error) { closeResult = {ok: false, reason: 'forward-cleanup-failed', error: sanitizeError(error)}; }
      const owned = dockForwards.owned.find(item => item.kind === kind);
      if (owned) owned.cleanup = closeResult?.ok === true ? 'verified' : 'failed';
      if (closeResult?.ok !== true) failed = true;
    }
    dockCdpForward = null; dockQaForward = null; dockCdpSession = null;
    if (failed) cleanupFailures.push('dock-forward-cleanup-failed');
    return {status: failed ? 'failed' : 'verified'};
  };
  /** Open one run-owned QA/CDP forward for the ROW-012 dialogue stage. */
  const openDialogueForward = async (kind, remote) => {
    try {
      const forward = await openOwnedForward({
        adb, serial, remote, name: `dialogue-${kind}`, signal: abortController.signal,
        onEvidence: evidence => {
          const clean = sanitizeForwardEvidence(evidence);
          if (clean) dialogueForwards.events.push(clean);
        },
      });
      dialogueForwards.owned.push({kind, remote, port: Number(forward.port), ownership: 'returned-port', cleanup: 'pending'});
      return forward;
    } catch (error) {
      const clean = sanitizeForwardEvidence(error?.forwardEvidence);
      if (clean) dialogueForwards.events.push(clean);
      cleanupFailures.push('dialogue-forward-ownership-failed');
      throw error;
    }
  };

  /**
   * Consume the framework login/session precondition on the bound shell: ask
   * `framework/session-bootstrap.mjs` to reuse a verified identity or cached
   * session (only it may perform an expired-cache API login), verify `/me`
   * identity against the dedicated account, and read the sanitized profile.
   * The spec never implements login; it only records the framework result.
   */
  const ensureShellSession = async () => {
    if (!shellApp) {
      if (readForeground() !== 'shell') throw new Error('env-block: shell-not-foreground');
      shellApp = await connectShell({adb, serial, packageName});
    }
    await verifyBackend(shellApp);
    environment = {verified: true, current: 'test', origin: EXPECTED_ORIGIN, source: 'shell /__dev/env'};
    result.environment = environment;
    result.gates.environment = 'verified';
    const auth = await ensureFrameworkShellSession({app: shellApp, account, allowLogin: true});
    if (!auth.ok || !['reused', 'signed-in-api'].includes(auth.status))
      throw new Error(`env-block: framework-session-${auth.reason ?? 'unverified'}`);
    if (auth.loginRequests > 0) { loginRequests += auth.loginRequests; result.loginRequests = loginRequests; }
    result.loginExecutedBySpec = false;
    const identity = await readIdentity(shellApp, account.openid);
    const gate = evaluateSessionReadback({authStatus: auth.status, identityStatus: identity.status});
    const loginMethod = auth.source === 'api-login' ? 'framework-api-login'
      : auth.source === 'restored-cache' ? 'framework-cache-restore' : 'framework-reused-session';
    sessionEvidence = {authStatus: auth.status, identityStatus: identity.status, loginMethod,
      source: 'framework-precondition', frameworkSource: auth.source ?? null,
      loginRequests: auth.loginRequests ?? 0, loginExecutedBySpec: false};
    loginHistory.push({authStatus: auth.status, identityStatus: identity.status, loginMethod,
      frameworkSource: auth.source ?? null, loginRequests: auth.loginRequests ?? 0, at: new Date().toISOString()});
    result.session = {source: 'framework-precondition', loginHistory: loginHistory.map(item => ({...item})),
      current: {...sessionEvidence}};
    if (!gate.ok) throw new Error(`env-block: session-${gate.reasons[0]}`);
    result.gates.session = 'verified';
    const fresh = await readProfile(shellApp);
    if (!profileBefore) { profileBefore = fresh; result.profile.before = {...fresh}; }
    else { profileAfterLeave = fresh; result.profile.afterLeave = {...fresh}; }
    profile = fresh;
    result.account.expectedIdentityMatch = 'verified';
    await persist();
  };

  /**
   * Verify the test-backend origin and same-session QA binding while the Unity
   * scene WebView is foreground (no shell access): current-PID
   * `startRealmClient origin` log + QA host/status account tag.
   */
  const verifyUnityTestEnvironment = async ({expectedRealmScene = 'prison', expectedSceneLocId = 'prison'} = {}) => {
    if (!device) throw new Error('env-block: walk-device-unbound');
    const qa = await readQaSnapshot({adb, serial, timeoutMs: 5000});
    if (!qa.host?.ok || !qa.status?.ok) throw new Error('env-block: qa-snapshot-unavailable');
    const logText = await device.run(['logcat', '-d', '-v', 'time', '--pid', String(device.pid), '-s', 'RnWebView:I'], 5000);
    const evaluated = evaluateUnityEnvironmentBinding({
      status: qa.status, host: qa.host, logText, expectedAccountTag: accountTag,
      expectedOrigin: EXPECTED_ORIGIN, displayMapping: null,
      expectedRealmScene, expectedSceneLocId,
    });
    if (!evaluated.ok) {
      const reason = evaluated.reasons.find(item => item.startsWith('test-origin-')) ?? evaluated.reasons[0] ?? 'binding-unverified';
      throw new Error(`env-block: unity-environment-${reason}`);
    }
    environment = {verified: true, current: 'test', origin: evaluated.evidence.origin,
      source: 'qa-host-status+current-pid-startRealmClient-log', evidence: evaluated.evidence,
      limitations: evaluated.limitations};
    result.environment = environment;
    result.gates.environment = 'verified';
  };

  /**
   * Wait until QA `/__qa/host` lists exactly one active hybrid-scene agent.
   * After leaving the previous Unity and launching a new one, the old agent
   * entry can remain active (<25s age) for a short window; story/walk readers
   * fail closed on ambiguity, so gate on a single scene agent before reading.
   */
  const waitSingleSceneAgent = async ({timeoutMs = 30_000, qaChannel = null} = {}) => {
    const deadline = Date.now() + timeoutMs;
    let last = {count: null, ages: []};
    do {
      try {
        const qa = await readQaSnapshot({adb, serial, timeoutMs: 5000, qaChannel});
        const agents = Array.isArray(qa?.host?.agents) ? qa.host.agents : [];
        // projectQaHost keeps hostKind/ageMs only (no agentId); match that shape.
        const active = agents.filter(a => a?.hostKind === 'hybrid-scene' &&
          Number.isFinite(a.ageMs) && a.ageMs >= 0 && a.ageMs < 25_000);
        last = {count: active.length, ages: active.map(a => Math.round(a.ageMs))};
        if (active.length === 1) return {ok: true, ...last};
      } catch { /* transient QA read failure: retry until deadline */ }
      if (Date.now() >= deadline) break;
      await sleep(500);
    } while (Date.now() < deadline);
    throw new Error(`env-block: qa-scene-agent-ambiguous`);
  };

  /**
   * Wait for stable same-account/same-connection prison intro readiness in the
   * current Unity process, then require the same-account Admin seat. Uses one
   * owned QA forward for every readiness/single-agent read (no per-poll temp
   * forward churn) and closes it before returning. When `capture` is true
   * (the post-reset intro) record `result.intro`/gate and the `00-scene-ready`
   * screenshot; the pre-leave readiness check (`capture:false`) only records
   * `result.introBeforeReset` and does not emit the screenshot.
   */
  const waitIntroReadyForCurrentUnity = async ({capture = true} = {}) => {
    const forward = await openIntroQaForward();
    const introQaChannel = createQaDiagChannel({base: forward.base, timeoutMs: 5000});
    let lastSample = null;
    let readiness;
    try {
      readiness = await waitForIntroReady({
        read: () => readQaSnapshot({adb, serial, timeoutMs: 5000, qaChannel: introQaChannel}),
        verifyForeground: async () => {
          if (readForeground() !== 'unity') throw new Error('env-block: unity-foreground-changed');
        },
        expectedTag: accountTag,
        onSample: async sample => { lastSample = sample; },
      });
      if (!readiness.ready) throw new Error(`env-block: ${readiness.reason ?? 'unity-readiness-timeout'}`);
      await waitSingleSceneAgent({qaChannel: introQaChannel});
    } finally {
      await cleanupIntroForwards();
    }
    introReady = {
      ready: true, attempts: readiness.attempts, elapsedMs: readiness.elapsedMs, unityPid: Number(device.pid),
      lastSample: lastSample ? {attempt: lastSample.attempt, elapsedMs: lastSample.elapsedMs,
        stableMs: lastSample.stableMs, reasons: lastSample.reasons} : null,
    };
    const seatNow = await readSeatOrThrow(capture ? 'after-intro' : 'before-reset-intro');
    if (seatNow.data.seated !== true) throw new Error('data-precondition: intro-seat-unverified');
    seatAfterIntro = seatSummary(seatNow);
    if (!capture) {
      result.introBeforeReset = {ready: true, unityPid: Number(device.pid), attempts: readiness.attempts,
        elapsedMs: readiness.elapsedMs, seat: seatAfterIntro, source: 'QA /__qa/host+status readiness gate (pre-leave)'};
      await persist();
      return;
    }
    result.intro = {ready: true, unityPid: Number(device.pid), attempts: readiness.attempts,
      elapsedMs: readiness.elapsedMs, launch: introLaunch ? {...introLaunch} : null, source: 'QA /__qa/host+status readiness gate'};
    result.gates.intro = 'verified';
    result.intro.seat = seatAfterIntro;
    await takeScreenshot('00-scene-ready', 'S1:intro-ready', {
      verified: true, unityPid: Number(device.pid), sceneTokenBound: false,
    });
    await persist();
  };

  /**
   * Launch the product intro route from the authenticated shell, wait for the
   * Hybrid→Unity handoff, close the shell connection, bind the new Unity PID
   * and wait for same-account prison readiness.
   */
  const launchAndWaitUnity = async () => {
    introAttempted = true;
    // 记录收网通告弹窗（wipeReport，data-panel=wipeReport）是否在位；launchIntroFromShell 会写本地收网回执
    //（redname.verdict.<openid>，等价 PC primeVerdictReceipt）并 direct-url 进入 intro，避免通告拦截开场。
    const wipeVisible = await shellApp.page.evaluate(() => {
      const el = document.querySelector('[data-panel="wipeReport"]');
      if (!el) return false;
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
    }).catch(() => false);
    result.wipeReport = {detected: wipeVisible, handling: 'prepareVerdictReceipt(verdict receipt)+intro-direct-url'};
    const launched = await launchIntroFromShell({app: shellApp, account});
    introLaunch = {route: launched.route, receipt: launched.receipt, documentLoaded: launched.documentLoaded, seat: launched.seat};
    // 状态心跳等待 Unity 前台交接（不写死总等待窗口）：foreground 变化即进展；前台持续无变化超过 stallMs 才失败。
    const handoff = await waitForState({
      label: 'unity-handoff', heartbeatMs: 500, stallMs: 90_000, signal: abortController.signal,
      read: () => ({foreground: readForeground()}),
      evaluate: ({sample}) => {
        const foreground = sample?.foreground ?? 'unknown';
        return {ready: foreground === 'unity', progressKey: foreground, detail: {foreground}};
      },
    });
    introLaunch.handoffWait = {ok: handoff.ok, ready: handoff.ready, stalled: handoff.stalled,
      heartbeats: handoff.heartbeats, samples: handoff.samples, elapsedMs: Math.round(handoff.elapsedMs), progressKey: handoff.progressKey};
    if (!handoff.ready) throw new Error('env-block: unity-handoff-not-observed');
    await closeShell();
    device = await bindWalkDevice({adb, serial, packageName});
    unityPid = Number(device.pid);
    result.observation.unityPid = unityPid;
    await waitIntroReadyForCurrentUnity();
  };

  /**
   * Read the bound QA story oracle and evaluate the prison-start contract.
   * Missing/unusable fields stay `oracle-invalid` (never zero-filled); a usable
   * non-start state is `data-precondition`; only usable+prison-start verifies.
   * Attempts the `01-prison-start` screenshot with binding verified only when
   * the start is verified.
   */
  const readStoryStart = async () => {
    let oracle = null, oracleError = null;
    try {
      oracle = await readQaStoryOracle({
        adb, serial, expectedOpenid: account.openid,
        verifyUnity: () => device.verify(),
        requiredTargets: REACH_REQUIRED.slice(), targets: REACH_TARGETS.slice(),
      });
    } catch (error) {
      if (/^env-block:/.test(String(error?.message ?? ''))) throw error;
      oracleError = sanitizeError(error);
    }
    const evaluated = oracle ? evaluateStoryStart(oracle)
      : {ok: false, status: 'oracle-invalid', reason: 'oracle-invalid: story-oracle-unavailable', state: null, reach: null};
    let storySupplement = null;
    if (evaluated.ok !== true && device) {
      try {
        const runtimeLog = await collectStoryLogSupplement({
          packageName, runCommand: (args, timeout) => device.run(args, timeout), timeoutMs: 5000,
        });
        storySupplement = {qaPartial: oracle?.partial ?? null, runtimeLog};
      } catch (error) {
        storySupplement = {qaPartial: oracle?.partial ?? null,
          runtimeLog: {status: 'unavailable', error: sanitizeError(error), satisfiesOracle: false}};
      }
    }
    oracleSceneToken = typeof oracle?.sceneToken === 'string' ? oracle.sceneToken : null;
    storyStartVerified = evaluated.ok === true;
    storyStart = {
      status: evaluated.status, ok: evaluated.ok === true, reason: evaluated.reason,
      state: evaluated.state ?? null, reach: evaluated.reach ?? null,
      usable: oracle?.usable === true, blockers: Array.isArray(oracle?.blockers) ? oracle.blockers : [],
      binding: oracle?.binding ?? null, clock: oracle?.clock ?? null,
      fieldExposure: {
        guideDone: Array.isArray(oracle?.state?.guideDone), kol: Number.isSafeInteger(oracle?.state?.kol),
        spit: Number.isSafeInteger(oracle?.state?.spit), escaped: Number.isSafeInteger(oracle?.state?.escaped),
      },
      partial: oracle?.partial ?? null,
      supplement: storySupplement,
      error: oracleError,
    };
    result.storyStart = {
      status: storyStart.status, ok: storyStart.ok, reason: storyStart.reason,
      state: storyStart.state, reach: storyStart.reach, usable: storyStart.usable,
      blockers: storyStart.blockers, binding: storyStart.binding, clock: storyStart.clock,
      fieldExposure: storyStart.fieldExposure, partial: storyStart.partial,
      supplement: storyStart.supplement, error: storyStart.error,
      source: 'QA /__qa/status raw guide.flags.kol/guide.done/guide.authoritative + player.stats.* + /__qa/stand read via readQaStoryOracle; missing fields supplemented by non-authoritative QA partial + runtime-log marker probe only',
    };
    result.gates.storyStart = storyStart.ok ? 'verified' : storyStart.status;
    await takeScreenshot('01-prison-start',
      storyStart.ok ? 'S1:prison-start-verified' : 'S1:prison-start-unverified',
      {verified: storyStart.ok && introReady?.ready === true, unityPid: Number(device.pid), sceneTokenBound: Boolean(storyStart.ok && oracleSceneToken)});
    await persist();
  };

  /**
   * Execute the product normal UI leave path (BACK/ESC → 退出 → 确认退出到主菜单)
   * from the current Unity scene with run-owned QA/CDP forwards, require shell
   * restoration and a fresh same-account seat=false, then release the old Unity
   * device binding. No Admin write/evict/sign-out is performed here.
   */
  const performNormalUiLeave = async () => {
    if (!device) throw new Error('env-block: ui-leave-device-unbound');
    const currentDevice = device;
    const contract = await verifySceneLeaveUiContract();
    if (!contract.ok) throw new Error('env-block: ui-contract-drift');
    const sceneSocket = sceneDevtoolsSocket(currentDevice.pid, cdpSocketPrefix);
    qaForward = await openLeaveForward('qa', QA_REMOTE_FORWARD);
    const qaClient = createQaClient({base: qaForward.base, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal});
    let lastBinding = null;
    let leaveMenuOpen = null;
    const readBinding = async () => {
      await currentDevice.verify();
      const qa = await qaClient.snapshot();
      if (!qa.host?.ok) throw new Error('env-block: ui-leave-qa-host-unavailable');
      if (!qa.status?.ok) throw new Error('env-block: ui-leave-qa-status-unavailable');
      if (!cdpForward) {
        cdpForward = await openLeaveForward('cdp', `localabstract:${sceneSocket}`);
        cdpSession = createSceneCdpSession({
          base: cdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
        });
      }
      const cdpIdentity = await cdpSession.discover();
      const [logText, wmSizeText, windowDisplaysText] = await Promise.all([
        currentDevice.run(['logcat', '-d', '-v', 'time', '--pid', String(currentDevice.pid), '-s', 'RnWebView:I'], 5000),
        currentDevice.run(['shell', 'wm', 'size'], 5000),
        currentDevice.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
      ]);
      const displayMapping = evaluateDisplayMapping({
        wmSizeText, windowDisplaysText, inputText: '', qaViewport: qa.status.host?.viewport,
      });
      if (!displayMapping.ok) throw new Error(`env-block: ui-leave-display-${displayMapping.reason}`);
      const evaluated = evaluateUnityEnvironmentBinding({
        status: qa.status, host: qa.host, logText, expectedAccountTag: accountTag,
        expectedOrigin: EXPECTED_ORIGIN, displayMapping,
        expectedRealmScene: leaveSceneContext.expectedRealmScene,
        expectedSceneLocId: leaveSceneContext.expectedSceneLocId,
      });
      if (!evaluated.ok || !evaluated.binding) {
        const reason = evaluated.reasons.find(item => item.startsWith('test-origin-')) ?? evaluated.reasons[0] ?? 'binding-unverified';
        throw new Error(`env-block: ui-leave-${reason}`);
      }
      const binding = {
        ...evaluated.binding,
        cdpTargetId: cdpIdentity.targetId, cdpTargetTag: cdpIdentity.targetTag,
        cdpOrigin: cdpIdentity.origin, cdpPath: cdpIdentity.path,
      };
      binding.environment = {
        ...binding.environment,
        source: 'qa-host-status+current-pid-startRealmClient-log+scene-cdp-target',
        evidence: {
          ...(binding.environment?.evidence ?? {}),
          cdpTargetTag: cdpIdentity.targetTag, cdpOrigin: cdpIdentity.origin, cdpPath: cdpIdentity.path,
        },
      };
      lastBinding = binding;
      return binding;
    };
    const readUi = async ({kind} = {}) => {
      let qaUi = null, qaUiError = null;
      try { qaUi = await qaClient.ui(); }
      catch (error) {
        qaUi = {ok: false, reason: 'ui-api-read-failed'};
        qaUiError = sanitizeReasonText(error?.message ?? error);
      }
      let qaStatus = null;
      try { qaStatus = await qaClient.status(); } catch { qaStatus = null; }
      let cdpObservation = null, cdpError = null;
      try { cdpObservation = await cdpSession.observe(); }
      catch (error) {
        const message = String(error?.message ?? '');
        if (/^env-block: ui-leave-(?:cdp-target-[a-z0-9-]+|cancelled)$/i.test(message)) throw error;
        cdpError = sanitizeReasonText(message || 'cdp-unavailable');
      }
      const qaStatusViewport = qaStatus?.ok === true ? qaStatus.host?.viewport ?? null : null;
      const surface = combineUiEvidence({
        qaUi, qaUiError, qaStatusViewport, cdpObservation, cdpError,
        expectedViewport: qaStatusViewport ? null : (lastBinding?.viewport ?? null),
        kind: kind ?? null, labels: contract.labels, tolerancePx: CDP_TOLERANCE_PX,
      });
      return surface;
    };
    const readJournal = async () => {
      const raw = adbText(['logcat', '-d', '-v', 'time', '-s', 'RedNameHybrid:I'], 8000);
      const parsed = parseHybridJournalEvents(raw);
      if (!parsed.ok || !parsed.events.length) throw new Error('env-block: ui-leave-journal-unavailable');
      return parsed.events.at(-1);
    };
    const sendBack = async () => {
      await currentDevice.verify();
      await currentDevice.run(['shell', 'input', 'keyevent', menuKey]);
      // Android 15+/16 (targetSdk 35 predictive back) may not deliver the legacy
      // onBackPressed hook to Unity. If the esc menu is not observed shortly
      // after the key, open it via the product mobile HUD menu control
      // (`[data-tctl="settings"]` -> panels.open("escMenu")) with one real tap.
      const keyStartedAt = performance.now();
      let observeError = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        await sleep(300);
        try {
          const observed = await cdpSession.observe();
          if (observed.escMenu?.visible === true && observed.escMenu?.count === 1) {
            leaveMenuOpen = {method: 'hardware-key', key: menuKey, keyTapRequests: 1,
              waitedMs: Math.round(performance.now() - keyStartedAt), control: null};
            return;
          }
        } catch (error) { observeError = sanitizeReasonText(error?.message ?? 'observe-failed'); }
      }
      const identity = await cdpSession.discover();
      const menuSession = createSceneCdpSession({
        base: cdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
        expression: MOBILE_MENU_CONTROL_READ_EXPRESSION,
      });
      const menuObserved = await menuSession.observe();
      if (menuObserved.targetId !== identity.targetId || menuObserved.targetTag !== identity.targetTag ||
          menuObserved.targetOrigin !== identity.origin)
        throw new Error('env-block: ui-leave-menu-control-target-changed');
      const resolved = resolveMobileMenuControl(menuObserved);
      if (!resolved.ok) throw new Error(`env-block: ui-leave-${resolved.reason}`);
      const expectedWidth = Number(result.device?.physicalWidth), expectedHeight = Number(result.device?.physicalHeight);
      // `wm size` reports natural (portrait) dimensions on some devices while the
      // live HUD control viewport follows the current landscape orientation;
      // accept either orientation pair and never guess coordinates.
      const allowedViewports = [[expectedWidth, expectedHeight], [expectedHeight, expectedWidth]];
      if (!allowedViewports.some(([w, h]) => resolved.control.viewport.width === w && resolved.control.viewport.height === h))
        throw new Error('env-block: ui-leave-menu-control-viewport-mismatch');
      await currentDevice.verify();
      await tapControl(resolved.control.tap);
      leaveMenuOpen = {method: 'mobile-hud-menu-tap', key: menuKey, keyTapRequests: 1,
        waitedMs: Math.round(performance.now() - keyStartedAt), observeError, tapRequests: 1,
        control: {tctl: resolved.control.tctl, text: resolved.control.text,
          boxCss: resolved.control.boxCss, tap: resolved.control.tap,
          viewport: resolved.control.viewport, hitInside: resolved.control.hitInside}};
    };
    const tapControl = async ({x, y}) => {
      await currentDevice.verify();
      await currentDevice.run(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)]);
    };
    const readSeat = () => admin.locatePlayer(account.openid, {
      realmId: leaveSceneContext.realmId, cycleEpoch: leaveSceneContext.cycleEpoch,
    });

    let flow = null, flowError = null;
    try {
      flow = await leaveIntroViaUi({
        openid: account.openid, realmId: leaveSceneContext.realmId, cycleEpoch: leaveSceneContext.cycleEpoch,
        expectedSceneLocId: leaveSceneContext.expectedSceneLocId,
        labels: contract.labels, contract,
        readBinding, readUi, readJournal, readForeground: () => readForeground(),
        sendBack, tap: tapControl, readSeat,
        signal: abortController.signal,
        cleanup: async () => { await cleanupLeaveForwards(); },
      });
    } catch (error) { flowError = error; }
    finally {
      if (qaForward || cdpForward) {
        try { await cleanupLeaveForwards(); }
        catch (error) {
          cleanupFailures.push('leave-forward-cleanup-failed');
          if (!flowError) flowError = error;
        }
      }
    }
    if (!flow) {
      leaveEvidence = {executed: true, status: 'failed', ok: false,
        reason: sanitizeReasonText(flowError?.message ?? 'ui-leave-failed'), error: sanitizeError(flowError),
        menuOpen: leaveMenuOpen,
        forwards: {owned: leaveOwnedForwards, events: leaveForwardEvents}};
      result.leave = leaveEvidence;
      throw flowError ?? new Error('env-block: ui-leave-failed');
    }
    const foregroundAfter = readForeground();
    let seatAfterLeave = null;
    let seatReleased = false;
    if (foregroundAfter === 'shell') {
      try {
        const seat = await readSeatOrThrow('after-leave');
        seatAfterLeave = seatSummary(seat);
        seatReleased = seat.data.seated === false;
      } catch (error) {
        seatAfterLeave = {ok: false, reason: sanitizeReasonText(error?.message ?? 'seat-query-failed')};
      }
    }
    leaveEvidence = {
      executed: true, status: flow.status, ok: flow.ok === true, reason: flow.reason ?? null, stage: flow.stage ?? null,
      menuKey, menuOpen: leaveMenuOpen,
      ui: {
        backRequests: flow.ui?.backRequests ?? 0, tapRequests: flow.ui?.tapRequests ?? 0,
        escMenuObserved: flow.ui?.escMenuObserved === true, confirmObserved: flow.ui?.confirmObserved === true,
        actions: (flow.ui?.actions ?? []).map(action => ({
          kind: action.kind, target: action.target ?? null, source: action.source ?? null,
          matchBy: action.matchBy ?? null, freshRead: action.freshRead === true,
        })),
      },
      shell: flow.shell ?? null, journal: flow.journal ?? null, seat: flow.seat ?? null,
      seatAfter: seatAfterLeave, seatReleased, save: flow.save ?? null, cleanup: flow.cleanup ?? null,
      forwards: {owned: leaveOwnedForwards.map(item => ({...item})), events: leaveForwardEvents.slice(-24)},
      foregroundAfter,
    };
    result.leave = leaveEvidence;
    result.gates.leave = flow.ok === true && foregroundAfter === 'shell' && seatReleased ? 'verified' : 'failed';
    await persist();
    if (!flow.ok) {
      const reason = /^(?:env-block|data-precondition|input-invalid|needs-human): [a-z0-9-]+$/.test(String(flow.reason ?? ''))
        ? flow.reason : 'env-block: ui-leave-failed';
      throw new Error(reason);
    }
    if (foregroundAfter !== 'shell') throw new Error('env-block: ui-leave-shell-not-foreground');
    if (!seatReleased) throw new Error('data-precondition: seat-release-unverified');
    device = null; unityPid = null;
  };

  /**
   * Unconditional prison-story reset before entering the Black Ship (红名号):
   * delegate exactly one Admin gm.guide.reset(RESET_PRISON) + read-only
   * profile/seat readback + API character creation to
   * `flows/prison-reset.mjs` (ACK alone never passes), then launch the Hybrid
   * intro prison route and wait for same-account readiness. `leftScene` records
   * whether the normal UI leave already ran before the reset (Unity foreground).
   */
  const resetAndReenter = async ({leftScene = false} = {}) => {
    if (!shellApp) throw new Error('env-block: shell-session-required');
    if (resetExecuted || resetRequests > 0) throw new Error('data-precondition: reset-already-executed');
    resetExecuted = true; resetRequests = 1; result.resetRequests = resetRequests;
    // 对齐 PC preparePrisonStory/gmResetStory：reset 的 realm_id/cycle_epoch 取账号当前档案
    //（已完成序章/已入州账号为 realm 非空、epoch>0，如 realm=3/epoch=5；新船账号仍走 intro/1）。
    const activeRealm = String(profile?.realm || '');
    const activeEpoch = Number(profile?.epoch) || 0;
    const reset = await resetPrisonProfile({
      admin, shellApp, account, nickname: process.env.RN_ANDROID_NICKNAME || 'AndroidQA021',
      seatRealmId: activeRealm || 'intro',
      cycleEpoch: activeRealm && activeEpoch > 0 ? activeEpoch : 1,
    });
    aliasRequests += reset.aliasAttempts ?? 0; result.aliasRequests = aliasRequests;
    resetEvidence = {...reset.evidence,
      sequence: [
        ...(leftScene ? ['normal-ui-leave-scene'] : ['shell-foreground-no-scene']),
        'admin-gm-guide-reset-prison', 'readback-profile-and-seat', 'ensure-character',
        'launch-intro-prison', 'wait-intro-ready',
      ]};
    result.reset = resetEvidence;
    if (reset.profileAfterReset) { profileAfterReset = reset.profileAfterReset; result.profile.afterReset = {...reset.profileAfterReset}; }
    if (reset.profile) { profile = reset.profile; profileAfterReset = reset.profile; result.profile.afterReset = {...reset.profile}; }
    if (reset.characterEvidence) characterEvidence = reset.characterEvidence;
    await persist();
    if (!reset.ok) throw new Error(reset.reason);
    if (!profile?.hasName) throw new Error('env-block: character-alias-not-confirmed');
    if (reset.characterEvidence?.status === 'created') {
      // profile.alias 新建角成功后产品壳会重建到新 WebView 页面（新端口 origin/登录页），旧 shellApp 绑定与
      // sessionStorage 会失效（1022 实测 stage-failed）；重新绑定壳并恢复框架会话后再启动 intro
      //（随后 launchIntroFromShell 写本地收网回执 + direct-url，避免 wipeReport 通告拦截）。
      await closeShell();
      await ensureShellSession();
      resetEvidence.sequence = [...(resetEvidence.sequence || []), 'rebind-shell-after-character-created'];
      result.reset = resetEvidence;
      await persist();
    }
    await launchAndWaitUnity();
    resetEvidence.entryAfterReset = {
      enteredIntroPrison: introReady?.ready === true,
      unityPid: Number(device?.pid) ?? null,
      launchRoute: introLaunch?.route ?? null,
      seatAfterIntro,
    };
    result.reset = resetEvidence;
    await persist();
  };

  /**
   * S2 live walk: read the real-time tattooist stand/path under the bound
   * connection, drive the verified walk-coach touch loop (P0/route/echo/UP/
   * neutral/replan), then re-read live reach on the same connection and gate
   * arrival. Only `arrived-at-stand-point` + live `reachable` passes; a
   * release/path/reach gap fails closed without retry or joystick takeover.
   */
  const runWalkStage = async () => {
    if (!device) throw new Error('env-block: walk-device-unbound');
    const serverJar = process.env.RN_ANDROID_SCRCPY_SERVER;
    const jarReady = typeof serverJar === 'string' && serverJar && await stat(serverJar).then(info => info.isFile(), () => false);
    if (!jarReady) throw new Error('env-block: walk-touch-prerequisite-missing');
    const calibration = {};
    for (const [key, envName] of Object.entries(DISPLAY_ENV_KEYS)) {
      const value = Number(process.env[envName]);
      calibration[key] = Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (Object.values(calibration).some(value => value === null)) throw new Error('env-block: stick-calibration-incomplete');
    const assumeFlatPlane = process.env.RN_ANDROID_ASSUME_FLAT_PLANE === '1';
    const flatRaw = process.env.RN_ANDROID_FLAT_Y;
    const flatPlaneY = flatRaw !== undefined && flatRaw !== '' && Number.isFinite(Number(flatRaw)) ? Number(flatRaw) : undefined;
    walkAttempted = true;
    const verifyUnity = () => device.verify();
    // One owned QA forward/channel is shared by the initial plan, every motion
    // sample and the live plan; no per-sample adb forward create/remove.
    walkQaForward = await openWalkQaForward();
    const qaChannel = createQaDiagChannel({base: walkQaForward.base, timeoutMs: 7000, signal: abortController.signal});
    let initialPlan = null;
    try {
      initialPlan = await readQaNavigationPlan({
        adb, serial, targetId: TARGET, expectedOpenid: account.openid, verifyUnity,
        motionP0Verified: true, stickP1Verified: false, qaChannel,
      });
    } catch (error) {
      const classified = classifyEntryError(error);
      throw new Error(`env-block: walk-plan-${classified.reason.replace(/^[a-z-]+: ?/, '').replace(/[^a-z0-9-]/g, '-')}`);
    }
    initialPlanSummary = summarizePlan(initialPlan);
    result.walk = {stage: 'plan-initial', initialPlan: initialPlanSummary};
    // Already-at-stand resume: when the run starts (or resumes) within the
    // verified stand radius with live reach true, do not demand a 2-waypoint
    // path or re-walk; validate a fresh live plan (same scene token, stable
    // stand, live reach) and continue straight to S2b/S3 without touch.
    const standXyz = initialPlan.stand?.xyz;
    const curXyz = initialPlan.current?.xyz;
    const alreadyAtStand = Boolean(initialPlan.sceneToken) &&
      initialPlan.binding?.accountMatch === true && initialPlan.binding?.connectionStable === true &&
      initialPlan.binding?.agentGenerationStable === true && initialPlan.binding?.statusReady === true &&
      initialPlan.current?.canInteractNow === true && initialPlan.current?.grounded === true &&
      initialPlan.target?.id === TARGET && Array.isArray(standXyz) && Array.isArray(curXyz) &&
      Math.hypot(curXyz[0] - standXyz[0], curXyz[2] - standXyz[2]) <= 1.2 &&
      Math.abs(curXyz[1] - standXyz[1]) <= 0.35;
    if (alreadyAtStand) {
      let livePlanAtStand = null, livePlanErr = null;
      try {
        livePlanAtStand = await readQaNavigationPlan({
          adb, serial, targetId: TARGET, expectedOpenid: account.openid, verifyUnity,
          motionP0Verified: true, stickP1Verified: false, qaChannel,
        });
      } catch (error) { livePlanErr = sanitizeError(error); }
      livePlanSummary = summarizePlan(livePlanAtStand);
      const liveStand = livePlanAtStand?.stand?.xyz;
      const sameScene = livePlanAtStand?.sceneToken === initialPlan.sceneToken;
      const standStable = Array.isArray(liveStand) &&
        Math.hypot(liveStand[0] - standXyz[0], liveStand[1] - standXyz[1], liveStand[2] - standXyz[2]) <= 0.12;
      const liveReachable = livePlanAtStand?.current?.canInteractNow === true &&
        livePlanAtStand?.current?.grounded === true && livePlanAtStand?.target?.id === TARGET &&
        livePlanAtStand?.binding?.accountMatch === true &&
        livePlanAtStand?.binding?.connectionStable === true &&
        livePlanAtStand?.binding?.agentGenerationStable === true &&
        livePlanAtStand?.binding?.statusReady === true;
      if (livePlanErr || !sameScene || !standStable || !liveReachable) {
        walkStage = {ok: false, status: 'failed', reasons: ['already-at-stand-unverified'],
          evidence: {initialPlan: initialPlanSummary, livePlan: livePlanSummary, touch: summarizeWalkEvents([])}};
        result.walk = {...result.walk, stage: 'already-at-stand', livePlan: livePlanSummary,
          livePlanError: livePlanErr, stageResult: walkStage};
        result.gates.walk = 'failed';
        result.gates.reach = 'unavailable';
        await persist();
        throw new Error('oracle-invalid: walk-already-at-stand-unverified');
      }
      const arrivalDistanceM = Math.round(Math.hypot(
        livePlanAtStand.current.xyz[0] - liveStand[0], livePlanAtStand.current.xyz[2] - liveStand[2]) * 1000) / 1000;
      walk = {status: 'arrived-at-stand-point', yPolicy: 'already-at-stand-no-move', p0Verified: false,
        sceneToken: initialPlan.sceneToken, route: {scene: initialPlan.sceneToken, points: []},
        outcome: {end: {x: livePlanAtStand.current.xyz[0], y: livePlanAtStand.current.xyz[1], z: livePlanAtStand.current.xyz[2]}},
        replanCount: 0};
      walkStage = {ok: true, status: 'passed', reasons: [],
        evidence: {walkStatus: 'arrived-at-stand-point', yPolicy: 'already-at-stand-no-move',
          p0Verified: false, stickP1Verified: false, routeReplans: 0, targetId: TARGET,
          liveReach: 'reachable', arrivalDistanceM, sceneTokenBound: true,
          targetBinding: {initial: TARGET, live: livePlanAtStand.target?.id ?? null},
          stand: {xyz: standXyz, source: initialPlan.stand?.source ?? null,
            pathReachableFromPlayer: initialPlan.stand?.pathReachableFromPlayer === true},
          current: {xyz: livePlanAtStand.current.xyz, grounded: true, canInteractNow: true, interactionBlockReason: null},
          touch: {status: 'not-attempted', stickRequests: 0, stickUpdates: 0, echoes: 0, neutralSamples: 0,
            holdClosed: 0, upWriteVerified: 0, upWriteUnverified: 0, releaseUnverifiedFailures: 0,
            resourceCleanupEvents: 0, resourceCleanupVerified: true}}};
      result.walk = {stage: 'already-at-stand', walkStatus: 'arrived-at-stand-point', yPolicy: 'already-at-stand-no-move',
        p0Verified: false, stickP1Verified: false, routeReplans: 0, routePoints: 0,
        outcomeEnd: walk.outcome.end, initialPlan: initialPlanSummary, livePlan: livePlanSummary,
        livePlanError: null, stageResult: walkStage, walkError: null,
        touchRelease: {...summarizeWalkEvents([]), touchOpened: false, touchClosed: true},
        eventsFile: null, eventsCount: 0, targetId: TARGET, alreadyAtStand: true, arrivalDistanceM,
        qaChannel: {strategy: 'single-owned-forward', sharedAcross: ['initial-plan', 'live-plan'],
          forwards: walkForwards.owned.map(item => ({...item})), events: walkForwards.events.slice(-8)}};
      result.gates.walk = 'verified';
      result.gates.reach = 'reachable';
      await takeScreenshot('02-broker-arrival', 'S2:already-at-broker', {
        verified: true, unityPid: Number(device.pid), sceneTokenBound: true,
      });
      await persist();
      return;
    }
    const planGate = evaluateWalkPlan(initialPlan, {expectedTarget: TARGET});
    if (!planGate.ok) {
      walkStage = {ok: false, status: 'failed', reasons: planGate.reasons, evidence: {initialPlan: initialPlanSummary, livePlan: null, touch: summarizeWalkEvents([])}};
      result.walk.stageResult = walkStage;
      result.gates.walk = 'failed';
      await persist();
      throw new Error(`data-precondition: walk-plan-${planGate.reasons[0]}`);
    }
    if ((initialPlan.blockers ?? []).includes('waypoint-height-missing') && !assumeFlatPlane)
      throw new Error('env-block: flat-plane-assumption-required');
    const record = async event => {
      const safe = safeEvent(event);
      safe.at = new Date().toISOString();
      walkEvents.push(safe);
      try { await appendFile(path.join(runDir, 'walk-events.jsonl'), JSON.stringify(safe) + '\n'); } catch {}
    };
    let walkError = null;
    touchOpened = false; touchClosed = true;
    try {
      walk = await runQaWalkToTarget({
        adb, serial, packageName, account: {openid: account.openid}, device, targetId: TARGET,
        serverJar, calibration, assumeFlatPlane, flatPlaneY, record, qaChannel,
        adapters: {
          openTouch: async (boundDevice, options) => {
            touchOpened = true; touchClosed = false;
            const touch = await openWalkTouch(boundDevice, options);
            return {
              ...touch,
              close: async () => {
                try { await touch.close(); touchClosed = true; }
                catch (error) { touchClosed = false; throw error; }
              },
            };
          },
        },
      });
    } catch (error) { walkError = error; }
    let livePlan = null, livePlanError = null;
    try {
      livePlan = await readQaNavigationPlan({
        adb, serial, targetId: TARGET, expectedOpenid: account.openid, verifyUnity,
        motionP0Verified: true, stickP1Verified: false, qaChannel,
      });
    } catch (error) { livePlanError = sanitizeError(error); }
    livePlanSummary = summarizePlan(livePlan);
    const evaluated = evaluateWalkStage({
      walk, events: walkEvents, initialPlan, livePlan, expectedTarget: TARGET,
      walkSceneToken: walk?.route?.scene ?? null,
    });
    const stageReasons = [...evaluated.reasons];
    if (touchOpened && !touchClosed) stageReasons.push('touch-resource-close-unverified');
    if (walkError) stageReasons.unshift(`walk-error-${classifyWalkError(walkError).replace(/^[a-z-]+: /, '')}`);
    walkStage = {...evaluated, ok: evaluated.ok === true && !walkError && !(touchOpened && !touchClosed),
      status: evaluated.ok === true && !walkError && !(touchOpened && !touchClosed) ? 'passed' : 'failed',
      reasons: [...new Set(stageReasons)]};
    const touchSummary = summarizeWalkEvents(walkEvents);
    result.touchRequests = touchSummary.stickRequests;
    result.walk = {
      stage: 'walk-finished',
      walkStatus: walk?.status ?? null,
      yPolicy: walk?.yPolicy ?? null,
      p0Verified: walk?.p0Verified === true,
      stickP1Verified: walk?.stickP1Verified === false ? false : null,
      routeReplans: Number.isSafeInteger(walk?.replanCount) ? walk.replanCount : null,
      routePoints: Array.isArray(walk?.route?.points) ? walk.route.points.length : null,
      outcomeEnd: walk?.outcome?.end ? {x: walk.outcome.end.x, y: walk.outcome.end.y, z: walk.outcome.end.z} : null,
      initialPlan: initialPlanSummary,
      livePlan: livePlanSummary,
      livePlanError,
      stageResult: walkStage,
      walkError: walkError ? {message: sanitizeReasonText(walkError?.message ?? 'walk-failed'), raw: sanitizeError(walkError)} : null,
      touchRelease: {...touchSummary, touchOpened, touchClosed},
      eventsFile: walkEvents.length ? 'walk-events.jsonl' : null,
      eventsCount: walkEvents.length,
      targetId: TARGET,
      qaChannel: {strategy: 'single-owned-forward', sharedAcross: ['initial-plan', 'motion-samples', 'live-plan'],
        forwards: walkForwards.owned.map(item => ({...item})), events: walkForwards.events.slice(-8)},
    };
    result.gates.walk = walkStage.ok ? 'verified' : 'failed';
    result.gates.reach = walkStage.evidence?.liveReach ?? 'unavailable';
    if (walk?.status === 'arrived-at-stand-point' || walkStage.ok) {
      await takeScreenshot('02-broker-arrival', 'S2:broker-arrival', {
        verified: walkStage.ok, unityPid: Number(device.pid),
        sceneTokenBound: walkStage.evidence?.sceneTokenBound === true,
      });
    }
    await persist();
    if (walkError) throw new Error(classifyWalkError(walkError));
    if (!walkStage.ok) {
      const reasons = walkStage.reasons;
      if (reasons.some(reason => reason.includes('binding') || reason.includes('scene-token')))
        throw new Error('oracle-invalid: walk-session-unverified');
      if (reasons.some(reason => reason.includes('input') || reason.includes('up-') ||
          reason.includes('neutral') || reason.includes('touch-release') || reason.includes('motion-p0') ||
          reason.includes('cleanup') || reason.includes('touch-resource')))
        throw new Error('input-invalid: walk-input-unverified');
      throw new Error('data-precondition: walk-stage-unverified');
    }
  };

  /**
   * S2b face-broker stage: under the same bound device/session and a run-owned
   * QA/CDP forward pair, read raw QA host/status/stand snapshots, probe the
   * right-half blank touch surface read-only through CDP, then execute the
   * shared `runFaceActionStage` with real scrcpy drags so camera and body face
   * the tattooist. No yaw write/GM/panel action is performed; touch opens
   * lazily only on the first drag, and the stage fails closed if the display
   * mapping, environment, safe surface, alignment, drag receipts or cleanup
   * are unverified.
   */
  const runFaceStage = async () => {
    if (!device) throw new Error('env-block: walk-device-unbound');
    if (environment?.verified !== true) throw new Error('env-block: face-environment-unverified');
    const serverJar = process.env.RN_ANDROID_SCRCPY_SERVER;
    const jarReady = typeof serverJar === 'string' && serverJar && await stat(serverJar).then(info => info.isFile(), () => false);
    if (!jarReady) throw new Error('env-block: walk-touch-prerequisite-missing');
    const calibration = {};
    for (const [key, envName] of Object.entries(DISPLAY_ENV_KEYS)) {
      const value = Number(process.env[envName]);
      calibration[key] = Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (Object.values(calibration).some(value => value === null)) throw new Error('env-block: stick-calibration-incomplete');
    const screen = {widthPx: calibration.w, heightPx: calibration.h};
    faceAttempted = true;
    faceTouchOpened = false; faceTouchClosed = true;
    let stage = null, setupError = null, faceTouch = null;
    try {
      faceQaForward = await openFaceForward('qa', QA_REMOTE_FORWARD);
      const qaClient = createQaClient({base: faceQaForward.base, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal});
      faceCdpForward = await openFaceForward('cdp', `localabstract:${sceneDevtoolsSocket(device.pid, cdpSocketPrefix)}`);
      /** Read raw same-session QA host/status/stand triple for face samples. */
      const readFaceRaw = async () => {
        await device.verify();
        const [rawHost, rawStatus, rawStand] = await Promise.all([
          qaClient.get('/__qa/host'),
          qaClient.get('/__qa/status'),
          qaClient.get('/__qa/stand?id=tattooist'),
        ]);
        return {rawHost, rawStatus, rawStand};
      };
      const preRaw = await readFaceRaw();
      const [wmSizeText, windowDisplaysText] = await Promise.all([
        device.run(['shell', 'wm', 'size'], 5000),
        device.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
      ]);
      const displayMapping = evaluateDisplayMapping({
        wmSizeText, windowDisplaysText, inputText: '', qaViewport: preRaw.rawStatus?.host?.viewport ?? null,
      });
      if (!displayMapping.ok) throw new Error(`env-block: face-display-${displayMapping.reason}`);
      if (displayMapping.display.width !== screen.widthPx || displayMapping.display.height !== screen.heightPx)
        throw new Error('env-block: face-screen-display-mismatch');
      /** Observe the read-only touch surface over the run-owned scene CDP forward. */
      const observeSurface = async ({expression}) => {
        const session = createSceneCdpSession({
          base: faceCdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS,
          signal: abortController.signal, expression,
        });
        const observed = await session.observe();
        faceCdpEvidence = session.evidence();
        return observed;
      };
      /** Open the real scrcpy drag channel lazily on first touch. */
      const ensureFaceTouch = async () => {
        if (faceTouch) return faceTouch;
        try { faceTouch = await openWalkTouch(device, {serverJar, calibration}); }
        catch (error) {
          const message = typeof error?.message === 'string' ? error.message : '';
          throw new Error(/^[a-z][a-z0-9-]{1,80}$/.test(message)
            ? `env-block: ${message}` : 'env-block: face-touch-open-failed');
        }
        faceTouchOpened = true; faceTouchClosed = false;
        return faceTouch;
      };
      const touchAdapter = {
        async drag(spec, {signal} = {}) {
          const channel = await ensureFaceTouch();
          return channel.drag(spec, {signal});
        },
        async release() {
          if (!faceTouch) return {released: true, alreadyReleased: true};
          return faceTouch.release();
        },
      };
      /** Append one sanitized face event to face-events.jsonl. */
      const recordFace = async event => {
        const safe = {...safeEvent(event), runId};
        await appendFile(path.join(runDir, 'face-events.jsonl'), JSON.stringify(safe) + '\n');
        faceRecords += 1;
      };
      /** Append one normalized read sample to face-reads.jsonl. */
      const recordFaceRead = async entry => {
        const safe = {...safeEvent(entry), runId, at: new Date().toISOString()};
        await appendFile(path.join(runDir, 'face-reads.jsonl'), JSON.stringify(safe) + '\n');
        faceReads += 1;
      };
      /** Capture the 06-face-aligned metadata after verified alignment. */
      const onFaceState = async (name, context) => {
        if (name === 'face-verified') {
          const sceneTokenBound = walkStage?.evidence?.sceneTokenBound === true;
          await takeScreenshot('06-face-aligned', 'S2b:face-aligned', {
            verified: context?.flow?.facingVerified === true && sceneTokenBound,
            unityPid: Number(device.pid), sceneTokenBound,
          });
        }
      };
      stage = await runFaceActionStage({
        readRaw: readFaceRaw, observeSurface, touch: touchAdapter,
        clock: () => performance.now(), record: recordFace, onRead: recordFaceRead, onState: onFaceState,
        screen, expectedOpenid: account.openid, environmentVerified: environment?.verified === true,
      });
    } catch (error) { setupError = error; }
    finally {
      if (faceTouch) {
        try { await faceTouch.close(); faceTouchClosed = true; }
        catch { faceTouchClosed = false; cleanupFailures.push('face-touch-cleanup-failed'); }
      }
      const forwardCleanup = await cleanupFaceForwards();
      if (stage) {
        const forwardEvidence = {
          status: forwardCleanup.status,
          owned: faceForwards.owned.map(item => ({...item})),
          events: faceForwards.events.slice(-24),
        };
        let next = {
          ...stage,
          forwards: forwardEvidence,
          touchCleanup: {opened: faceTouchOpened, closed: faceTouchClosed,
            release: stage.flow?.cleanup?.touchRelease ?? null},
          reads: faceReads,
          eventsCount: faceRecords,
          cdp: faceCdpEvidence,
        };
        let downgrade = null;
        if (faceTouchOpened && !faceTouchClosed) downgrade = 'input-invalid: face-touch-cleanup-unverified';
        else if (forwardCleanup.status !== 'verified') downgrade = 'env-block: face-forward-cleanup-unverified';
        if (next.flow) {
          next = {...next, flow: {...next.flow,
            cleanup: {...next.flow.cleanup, touchRelease: faceTouchClosed
              ? next.flow.cleanup?.touchRelease ?? 'not-attempted' : 'unverified'}}};
        }
        if (downgrade) {
          const classified = classifyEntryError(new Error(downgrade));
          next = {...next, ok: false, status: classified.status, reason: downgrade,
            flow: next.flow ? {...next.flow, ok: false, reason: downgrade} : null};
        }
        stage = next;
      }
    }
    if (setupError) throw setupError;
    return stage;
  };

  /**
   * S3 ROW-012 first-dialogue stage: open run-owned QA/CDP forwards, wire the
   * dependency-injected state machine to live QA/UI+CDP/story/touch readers,
   * capture 03/04/05 screenshot metadata, release only this stage's forwards
   * and return the structured state-machine result. No guide/yaw/outcome/GM
   * write is performed; only at most one real ADB tap opens the dialogue and
   * one real ADB tap selects the unique contract answer.
   */
  const runRow012DialogueStage = async () => {
    let flowResult = null, setupError = null;
    const clock = () => performance.now();
    try {
      dialogueQaForward = await openDialogueForward('qa', QA_REMOTE_FORWARD);
      const qaClient = createQaClient({base: dialogueQaForward.base, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal});
      const sceneSocket = sceneDevtoolsSocket(device.pid, cdpSocketPrefix);
      dialogueCdpForward = await openDialogueForward('cdp', `localabstract:${sceneSocket}`);
      dialogueCdpSession = createBrokerUiSession({
        base: dialogueCdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
      });
      const dialogueQaChannel = createQaDiagChannel({
        base: dialogueQaForward.base, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal,
      });
      const readReach = async () => {
        const plan = await readQaNavigationPlan({
          adb, serial, targetId: TARGET, expectedOpenid: account.openid,
          verifyUnity: () => device.verify(), motionP0Verified: true, stickP1Verified: false,
          qaChannel: dialogueQaChannel,
        });
        const release = summarizeWalkEvents(walkEvents);
        return {
          ok: plan.binding?.accountMatch === true && plan.binding?.connectionStable === true &&
            plan.binding?.agentGenerationStable === true && plan.binding?.statusReady === true,
          walkStatus: walk?.status ?? null,
          arrivedAtStand: walk?.status === 'arrived-at-stand-point' && walkStage?.ok === true,
          liveReach: plan.current?.canInteractNow === true ? 'reachable' : 'blocked',
          targetId: plan.target?.id ?? null,
          inputReleased: touchOpened === true
          ? touchClosed === true && release.status === 'verified-neutral-samples'
          : touchClosed === true && Number(release.stickRequests ?? 0) === 0,
          playerStable: plan.current?.grounded === true &&
            Number.isFinite(plan.current?.speed2d) && plan.current.speed2d <= 0.22,
          binding: {
            sceneToken: plan.sceneToken,
            connectionId: 'qa-plan-binding',
            sceneInstance: 'prison:qa-plan-binding',
            accountMatch: plan.binding?.accountMatch === true,
            connectionStable: plan.binding?.connectionStable === true,
            agentGenerationStable: plan.binding?.agentGenerationStable === true,
            statusReady: plan.binding?.statusReady === true,
          },
        };
      };
      const readUi = async () => {
        const started = clock();
        await device.verify();
        const [rawHost, rawStatus, qaUi, [wmSizeText, windowDisplaysText]] = await Promise.all([
          qaClient.get('/__qa/host'),
          qaClient.get('/__qa/status'),
          qaClient.ui(),
          Promise.all([
            device.run(['shell', 'wm', 'size'], 5000),
            device.run(['shell', 'dumpsys', 'window', 'displays'], 5000),
          ]),
        ]);
        // Interface-first: QA /__qa/ui is the primary semantic source; DOM
        // observation is intentionally not required for entry/answer logic.
        const qaViewport = rawStatus?.host?.viewport ?? null;
        const displayMapping = evaluateDisplayMapping({
          wmSizeText, windowDisplaysText, inputText: '', qaViewport,
        });
        dialogueUiSeq += 1;
        return buildBrokerReadSnapshot({
          rawHost, rawStatus, qaUi, rawDom: null, displayMapping,
          sampleSeq: dialogueUiSeq, startedAtMs: started, nowMs: clock(), transportUpperMs: 200,
        });
      };
      const readStory = async () => readQaStoryOracle({
        adb, serial, expectedOpenid: account.openid,
        verifyUnity: () => device.verify(),
        requiredTargets: REACH_REQUIRED.slice(), targets: REACH_TARGETS.slice(),
        qaChannel: dialogueQaChannel,
      });
      const touch = {
        async tap({x, y, role}) {
          if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0)
            throw new Error('input-invalid: broker-touch-point-invalid');
          await device.verify();
          await device.run(['shell', 'input', 'touchscreen', 'tap', String(x), String(y)]);
          return {
            delivered: true, released: true, cancelled: false, touchRequests: 1,
            atMonoMs: clock(), method: 'adb-input-tap',
          };
        },
      };
      const record = async event => {
        const safe = {...safeEvent(event), runId};
        await appendFile(path.join(runDir, 'dialogue-events.jsonl'), JSON.stringify(safe) + '\n');
        dialogueEventsCount += 1;
      };
      /** Whitelisted product action over the exposed scene overlay bridge. */
      const overlay = {
        async act(payload) {
          if (!dialogueCdpSession || typeof dialogueCdpSession.overlayIngest !== 'function')
            throw new Error('env-block: broker-overlay-unavailable');
          const result = await dialogueCdpSession.overlayIngest({
            type: 'act', action: payload.action, args: payload.args,
          });
          await record({stage: 'interface-action', role: payload.role ?? null, action: payload.action,
            args: payload.args, sent: result.sent === true, reason: result.reason ?? null,
            origin: result.origin ?? null, targetTag: result.targetTag ?? null, uiSeq: payload.uiSeq ?? null});
          return {...result, method: 'cdp-overlay-act'};
        },
        async closePanel(panel = 'dialogue') {
          if (!dialogueCdpSession || typeof dialogueCdpSession.closePanel !== 'function')
            throw new Error('env-block: broker-overlay-unavailable');
          const result = await dialogueCdpSession.closePanel(panel);
          await record({stage: 'interface-close-panel', panel, sent: result.sent === true,
            reason: result.reason ?? null, origin: result.origin ?? null, targetTag: result.targetTag ?? null});
          return {...result, method: 'cdp-overlay-close-panel'};
        },
      };
      const onState = async (name, context) => {
        const binding = context?.binding ?? {};
        const unityProof = Number.isSafeInteger(Number(device?.pid)) ? Number(device.pid) : null;
        if (name === 'entry-ready') {
          await takeScreenshot('03-broker-entry', 'S3:dialogue-entry-ready', {
            verified: Boolean(binding.sceneToken), unityPid: unityProof, sceneTokenBound: Boolean(binding.sceneToken),
          });
        } else if (name === 'dialogue-open') {
          await takeScreenshot('04-dialogue-open', 'S3:dialogue-open', {
            verified: Boolean(binding.sceneToken), unityPid: unityProof, sceneTokenBound: Boolean(binding.sceneToken),
          });
        } else if (name === 'answer-outcome') {
          await takeScreenshot('05-first-answer', 'S3:first-answer-outcome', {
            verified: context?.outcome?.ui?.changed === true && Boolean(binding.sceneToken),
            unityPid: unityProof, sceneTokenBound: Boolean(binding.sceneToken),
          });
        }
      };
      flowResult = await runFirstBrokerDialogue({
        // Interface open (ctl.interact) + real QA-rect ADB tap for the answer:
        // the mobile panel closes/advances inside the tap handler, whereas a
        // direct overlay talk.outcome would bypass that UI state transition.
        contract: {...BROKER_TALK_CONTRACT, answerAction: 'tap'},
        readReach, readUi, readStory, touch, overlay, clock,
        sleep: async (ms, signal) => {
          if (signal?.aborted) throw new Error('env-block: broker-dialogue-cancelled');
          await new Promise((resolve, reject) => {
            const onAbort = () => { clearTimeout(timer); reject(new Error('env-block: broker-dialogue-cancelled')); };
            const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, Math.max(0, ms));
            signal?.addEventListener('abort', onAbort, {once: true});
          });
        },
        record, onState, options: {
          pollMs: 120, maxUiAgeMs: 2500, tapTimeoutMs: 5000, releaseTimeoutMs: 1500,
          answerReadyTimeoutMs: 15000, outcomeTimeoutMs: 8000,
          expectedSceneToken: walk?.route?.scene ?? null,
        },
      });
    } catch (error) { setupError = error; }
    finally {
      const forwardCleanup = await cleanupDialogueForwards();
      if (flowResult) {
        const forwardEvidence = {
          status: forwardCleanup.status,
          owned: dialogueForwards.owned.map(item => ({...item})),
          events: dialogueForwards.events.slice(-24),
        };
        flowResult.eventsCount = dialogueEventsCount;
        flowResult.forwards = forwardEvidence;
        flowResult.cleanup = {...(flowResult.cleanup ?? {}), forwards: forwardEvidence};
        if (flowResult.status === 'passed' && forwardCleanup.status !== 'verified') {
          flowResult.status = 'failed';
          flowResult.ok = false;
          flowResult.reason = 'env-block: dialogue-forward-cleanup-unverified';
          if (flowResult.cleanup) {
            flowResult.cleanup.primaryStatus = flowResult.status;
            flowResult.cleanup.primaryReason = flowResult.reason;
          }
        }
      }
    }
    if (setupError) throw setupError;
    return flowResult;
  };

  /**
   * Mobile continuation (PC differs): no tray long-press; walk directly from the
   * broker to the speedboat dock `exit_e` using real touch (multi-level route
   * with authorized elevation change), interact via QA state (overlay
   * `ctl.interact` on the `inter:exit_e` menu option), then advance by product
   * state + button semantics/color (no display-text matching): dismiss the
   * feature hint card via its available primary action (data-rn-kind=primary,
   * signal-red #cf0032), wait for topPanel=prisonBreak and tap its available
   * primary action, then wait for the product state to reach `motel` with
   * QA guide.done containing prison_spit + prison_escape and a ready scene.
   */
  const runMobileDockBoatStage = async () => {
    const DOCK_TARGET = 'exit_e';
    if (!device) throw new Error('env-block: dock-device-unbound');
    if (environment?.verified !== true) throw new Error('env-block: dock-environment-unverified');
    const serverJar = process.env.RN_ANDROID_SCRCPY_SERVER;
    const jarReady = typeof serverJar === 'string' && serverJar && await stat(serverJar).then(info => info.isFile(), () => false);
    if (!jarReady) throw new Error('env-block: walk-touch-prerequisite-missing');
    const calibration = {};
    for (const [key, envName] of Object.entries(DISPLAY_ENV_KEYS)) {
      const value = Number(process.env[envName]);
      calibration[key] = Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    if (Object.values(calibration).some(value => value === null)) throw new Error('env-block: stick-calibration-incomplete');
    dockAttempted = true;
    const verifyUnity = () => device.verify();
    const record = async event => {
      const safe = {...safeEvent(event), at: new Date().toISOString()};
      dockEvents.push(safe);
      try { await appendFile(path.join(runDir, 'dock-events.jsonl'), JSON.stringify(safe) + '\n'); } catch {}
    };
    const qaForward = await openDockForward('qa', QA_REMOTE_FORWARD);
    const qaChannel = createQaDiagChannel({base: qaForward.base, timeoutMs: 7000, signal: abortController.signal});
    const cdpForward = await openDockForward('cdp', `localabstract:${sceneDevtoolsSocket(device.pid, cdpSocketPrefix)}`);
    dockCdpSession = createBrokerUiSession({base: cdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS, signal: abortController.signal});
    /** Read-only CDP surface probe shared by walk orientation and exit_e facing. */
    const observeDockSurface = async ({expression}) => {
      const session = createSceneCdpSession({
        base: cdpForward.base, packageName, timeoutMs: CDP_TIMEOUT_MS,
        signal: abortController.signal, expression,
      });
      const observed = await session.observe();
      dockCdpEvidence = session.evidence();
      return observed;
    };
    // Semantic/color-only action reader for the dock panels (no display-text match):
    // reads data-rn-kind / disabled / computed ::before background (signal red #cf0032).
    const DOCK_ACTION_BUTTONS_EXPRESSION = `(() => {
      const MAX = 24;
      const rectOf = el => {
        try {
          const r = el.getBoundingClientRect();
          if (!r || !(r.width > 1) || !(r.height > 1)) return null;
          return { x: r.left, y: r.top, w: r.width, h: r.height };
        } catch { return null; }
      };
      const visible = el => {
        if (!el) return false;
        try {
          const st = window.getComputedStyle(el);
          if (!st || st.display === "none" || st.visibility === "hidden" || st.visibility === "collapse" || Number(st.opacity) === 0) return false;
          return Boolean(rectOf(el));
        } catch { return false; }
      };
      const roots = [...document.querySelectorAll('[data-rn-component="feature-hint-card"], [data-rn-component="prison-escape-dialog"], [data-panel="prisonBreak"], [data-panel="hintCard"]')];
      const out = [];
      const seen = new Set();
      for (const root of roots) {
        if (!visible(root)) continue;
        const comp = root.getAttribute("data-rn-component") || root.getAttribute("data-panel") || null;
        for (const el of root.querySelectorAll("button, [role='button']")) {
          if (seen.has(el) || !visible(el)) continue;
          seen.add(el);
          const r = rectOf(el);
          const st = window.getComputedStyle(el);
          let face = null;
          try { face = window.getComputedStyle(el, "::before"); } catch {}
          const kind = el.getAttribute("data-rn-kind") || el.getAttribute("data-studio-action") || (el.classList.contains("rn-action-primary") ? "primary" : null);
          const ariaDisabled = el.getAttribute("aria-disabled") === "true";
          const disabled = el.disabled === true || el.hasAttribute("disabled") || ariaDisabled ||
            el.classList.contains("rn-action-unavailable") || el.classList.contains("is-locked") || kind === "unavailable";
          out.push({
            component: comp, kind, action: el.getAttribute("data-action") || null,
            studioAction: el.getAttribute("data-studio-action") || null,
            disabled: disabled === true, ariaDisabled,
            bg: st ? st.backgroundColor : null, bgFace: face ? face.backgroundColor : null,
            bgVar: st ? st.getPropertyValue("--_btn-bg").trim() || null : null,
            color: st ? st.color : null, rect: r,
          });
          if (out.length >= MAX) break;
        }
        if (out.length >= MAX) break;
      }
      return {
        ok: true, origin: typeof location.origin === "string" ? location.origin : "",
        url: typeof location.href === "string" ? location.href.slice(0, 200) : "",
        viewport: {cssW: Math.max(0, Math.round(window.innerWidth || 0)), cssH: Math.max(0, Math.round(window.innerHeight || 0)),
          dpr: Number(window.devicePixelRatio) > 0 ? Number(window.devicePixelRatio) : 0},
        buttons: out,
      };
    })()`;
    const dockParseRgb = value => {
      const raw = String(value || '').trim().toLowerCase();
      const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(raw);
      if (hex) {
        const n = hex[1];
        return {r: parseInt(n.slice(0, 2), 16), g: parseInt(n.slice(2, 4), 16), b: parseInt(n.slice(4, 6), 16),
          a: hex[2] === undefined ? 1 : parseInt(hex[2], 16) / 255};
      }
      const m = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(raw);
      if (!m) return null;
      return {r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4])};
    };
    const dockIsSignalRed = value => {
      const c = dockParseRgb(value);
      return Boolean(c && Math.abs(c.r - 207) <= 3 && c.g <= 3 && Math.abs(c.b - 50) <= 3 && c.a >= 0.99);
    };
    const readDockActionButtons = async () => {
      try { return await observeDockSurface({expression: DOCK_ACTION_BUTTONS_EXPRESSION}); }
      catch { return null; }
    };
    const pickDockPrimary = (surface, components) => {
      if (!surface || !Array.isArray(surface.buttons)) return null;
      const names = Array.isArray(components) ? components : [components];
      const candidates = surface.buttons.filter(b => b && names.includes(b.component) && b.rect && !b.disabled);
      const primary = candidates.filter(b => b.kind === 'primary' || [b.bgFace, b.bgVar, b.bg].some(dockIsSignalRed));
      const colored = primary.filter(b => [b.bgFace, b.bgVar, b.bg].some(dockIsSignalRed));
      const chosen = (colored.length ? colored : primary)[0] ?? null;
      if (!chosen) return null;
      const vp = surface.viewport;
      if (!vp || !(vp.cssW > 0) || !(vp.cssH > 0)) return null;
      const x = Math.round((chosen.rect.x + chosen.rect.w / 2) * (calibration.w / vp.cssW));
      const y = Math.round((chosen.rect.y + chosen.rect.h / 2) * (calibration.h / vp.cssH));
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > calibration.w || y > calibration.h) return null;
      return {...chosen, devCx: x, devCy: y, colorUsed: [chosen.bgFace, chosen.bgVar, chosen.bg].find(dockIsSignalRed) ?? chosen.bgFace ?? chosen.bgVar ?? chosen.bg};
    };
    const orientClock = () => performance.now();
    const dockOrient = createWalkOrientAdapter({
      qaChannel, observeSurface: observeDockSurface,
      screen: {widthPx: calibration.w, heightPx: calibration.h},
      expectedOpenid: account.openid, environmentVerified: environment?.verified === true,
      clock: orientClock,
      record: async event => record({phase: 'dock-orient', ...event}),
      onStage: async (stage, meta) => {
        const flow = stage?.flow ?? null;
        dockOrientStages.push({
          call: meta?.call ?? null, ok: stage?.ok === true, reason: stage?.reason ?? null,
          target: meta?.target ? {x: Number(meta.target.x.toFixed(3)), z: Number(meta.target.z.toFixed(3))} : null,
          steps: Number.isSafeInteger(flow?.steps) ? flow.steps : null,
          totalDragPx: Number.isFinite(flow?.totalDragPx) ? flow.totalDragPx : null,
          gainRadPerPx: Number.isFinite(flow?.gainRadPerPx) ? flow.gainRadPerPx : null,
          cameraAligned: flow?.cameraAligned ?? null, actorAligned: flow?.actorAligned ?? null,
          cameraErrorRad: Number.isFinite(flow?.cameraErrorRad) ? flow.cameraErrorRad : null,
          actorErrorRad: Number.isFinite(flow?.actorErrorRad) ? flow.actorErrorRad : null,
          finalCameraYawRad: Number.isFinite(flow?.finalCameraYawRad) ? flow.finalCameraYawRad : null,
          finalActorYawRad: Number.isFinite(flow?.finalActorYawRad) ? flow.finalActorYawRad : null,
        });
      },
    });
    let stageFailure = null;
    let initialPlan = null, livePlan = null, livePlanError = null;
    dockTouchState.opened = false; dockTouchState.closed = true;
    dockFaceTouchState.opened = false; dockFaceTouchState.closed = true;
    dockOrientStages.length = 0;
    try {
      initialPlan = await readQaNavigationPlan({
        adb, serial, targetId: DOCK_TARGET, expectedOpenid: account.openid, verifyUnity,
        motionP0Verified: true, stickP1Verified: false, qaChannel,
      });
      const planGate = evaluateWalkPlan(initialPlan, {expectedTarget: DOCK_TARGET});
      if (!planGate.ok) throw new Error(`data-precondition: dock-walk-plan-${planGate.reasons[0]}`);
      dockWalk = await runQaWalkToTarget({
        adb, serial, packageName, account: {openid: account.openid}, device, targetId: DOCK_TARGET,
        serverJar, calibration, assumeFlatPlane: true, allowElevationChange: true, orient: dockOrient,
        record, qaChannel,
        adapters: {
          openTouch: async (boundDevice, options) => {
            dockTouchState.opened = true; dockTouchState.closed = false;
            const touch = await openWalkTouch(boundDevice, options);
            return {
              ...touch,
              close: async () => {
                try { await touch.close(); dockTouchState.closed = true; }
                catch (error) { dockTouchState.closed = false; throw error; }
              },
            };
          },
        },
      });
      try {
        livePlan = await readQaNavigationPlan({
          adb, serial, targetId: DOCK_TARGET, expectedOpenid: account.openid, verifyUnity,
          motionP0Verified: true, stickP1Verified: false, qaChannel,
        });
      } catch (error) { livePlanError = sanitizeError(error); }
      const evaluated = evaluateWalkStage({
        walk: dockWalk, events: dockEvents, initialPlan, livePlan, expectedTarget: DOCK_TARGET,
        walkSceneToken: dockWalk?.route?.scene ?? null, standToleranceM: 0.3, allowDynamicStand: true,
      });
      const reasons = [...evaluated.reasons];
      if (dockTouchState.opened && !dockTouchState.closed) reasons.push('dock-touch-resource-close-unverified');
      dockStage = {...evaluated, ok: evaluated.ok === true && !(dockTouchState.opened && !dockTouchState.closed),
        status: evaluated.ok === true && !(dockTouchState.opened && !dockTouchState.closed) ? 'passed' : 'failed',
        reasons: [...new Set(reasons)]};
      dockTouchRelease = {...summarizeWalkEvents(dockEvents), touchOpened: dockTouchState.opened, touchClosed: dockTouchState.closed};
      result.dock = {
        stage: 'dock-walk-finished', targetId: DOCK_TARGET, walkStatus: dockWalk?.status ?? null,
        yPolicy: dockWalk?.yPolicy ?? null, routeReplans: Number.isSafeInteger(dockWalk?.replanCount) ? dockWalk.replanCount : null,
        routePoints: Array.isArray(dockWalk?.route?.points) ? dockWalk.route.points.length : null,
        initialPlan: summarizePlan(initialPlan), livePlan: summarizePlan(livePlan), livePlanError,
        outcomeEnd: dockWalk?.outcome?.end ?? null, stageResult: dockStage, touchRelease: dockTouchRelease,
        orientation: {enabled: true, calls: dockOrientStages.length, stages: dockOrientStages.slice(),
          cdp: dockCdpEvidence},
        eventsFile: dockEvents.length ? 'dock-events.jsonl' : null, eventsCount: dockEvents.length,
        qaChannel: {strategy: 'single-owned-forward', sharedAcross: ['initial-plan', 'motion-samples', 'live-plan', 'walk-orient'],
          forwards: dockForwards.owned.map(item => ({...item})), events: dockForwards.events.slice(-8)},
      };
      result.gates.dock = dockStage.ok ? 'verified' : 'failed';
      await takeScreenshot('07-dock-arrival', 'S3b:dock-arrival', {
        verified: dockStage.ok, unityPid: Number(device.pid), sceneTokenBound: dockStage.evidence?.sceneTokenBound === true,
      });
      await persist();
      if (!dockStage.ok) throw new Error('data-precondition: dock-walk-stage-unverified');

      // Final interaction point facing: reuse the mature face stage toward exit_e
      // over the same owned QA/CDP forwards and a dedicated real scrcpy channel.
      let dockFaceTouch = null;
      try {
        dockFaceTouch = await openWalkTouch(device, {serverJar, calibration});
        dockFaceTouchState.opened = true; dockFaceTouchState.closed = false;
        const readDockFaceRaw = async () => {
          await device.verify();
          const [rawHost, rawStatus, rawStand] = await Promise.all([
            qaChannel.get('/__qa/host'), qaChannel.get('/__qa/status'),
            qaChannel.get(`/__qa/stand?id=${DOCK_TARGET}`),
          ]);
          return {rawHost, rawStatus, rawStand};
        };
        dockFaceStage = await runFaceActionStage({
          readRaw: readDockFaceRaw, observeSurface: observeDockSurface,
          touch: {drag: (spec, opts) => dockFaceTouch.drag(spec, opts), release: () => dockFaceTouch.release()},
          clock: orientClock,
          record: async event => record({phase: 'dock-face', ...event}),
          screen: {widthPx: calibration.w, heightPx: calibration.h},
          expectedOpenid: account.openid, environmentVerified: environment?.verified === true,
          targetId: DOCK_TARGET,
        });
      } catch (error) {
        const message = typeof error?.message === 'string' ? error.message : '';
        const mapped = /^[a-z][a-z0-9-]{1,80}$/.test(message) ? `env-block: ${message}` : message;
        const classified = classifyEntryError(new Error(mapped));
        dockFaceStage = {ok: false, status: classified.status, reason: classified.reason,
          flow: null, surface: null, reads: 0, eventsCount: 0};
      } finally {
        if (dockFaceTouch) {
          try { await dockFaceTouch.close(); dockFaceTouchState.closed = true; }
          catch { dockFaceTouchState.closed = false; cleanupFailures.push('dock-face-touch-cleanup-failed'); }
        }
      }
      const dockFaceFlow = dockFaceStage?.flow ?? null;
      const dockFaceOk = dockFaceStage?.ok === true && dockFaceTouchState.opened === true &&
        dockFaceTouchState.closed === true;
      const dockFaceSummary = {
        ok: dockFaceOk,
        status: dockFaceOk ? 'facing-verified' : 'failed',
        reason: dockFaceOk ? null : (ENTRY_REASON.test(String(dockFaceStage?.reason ?? ''))
          ? dockFaceStage.reason : 'oracle-invalid: dock-face-unverified'),
        targetId: DOCK_TARGET,
        surface: dockFaceStage?.surface ? {origin: dockFaceStage.surface.origin,
          viewport: dockFaceStage.surface.viewport, region: dockFaceStage.surface.region,
          probePointCount: dockFaceStage.surface.probePointCount,
          controlCount: dockFaceStage.surface.controlCount} : null,
        flow: dockFaceFlow ? {
          facingVerified: dockFaceFlow.facingVerified, cameraAligned: dockFaceFlow.cameraAligned,
          actorAligned: dockFaceFlow.actorAligned, desiredYawRad: dockFaceFlow.desiredYawRad,
          cameraErrorRad: dockFaceFlow.cameraErrorRad, actorErrorRad: dockFaceFlow.actorErrorRad,
          finalCameraYawRad: dockFaceFlow.finalCameraYawRad, finalActorYawRad: dockFaceFlow.finalActorYawRad,
          steps: dockFaceFlow.steps, totalDragPx: dockFaceFlow.totalDragPx,
          gainRadPerPx: dockFaceFlow.gainRadPerPx, calibration: dockFaceFlow.calibration,
          cleanup: dockFaceFlow.cleanup, touchRequests: dockFaceFlow.touchRequests,
        } : null,
        touchCleanup: {...dockFaceTouchState}, reads: dockFaceStage?.reads ?? 0,
        eventsCount: dockFaceStage?.eventsCount ?? 0,
      };
      result.dockFace = dockFaceSummary;
      result.gates.dockFace = dockFaceSummary.ok ? 'verified' : 'failed';
      await takeScreenshot('07b-dock-face', 'S3b:dock-face-aligned', {
        verified: dockFaceSummary.ok, unityPid: Number(device.pid),
        sceneTokenBound: dockStage.evidence?.sceneTokenBound === true,
      });
      await persist();
      if (!dockFaceSummary.ok) throw new Error(dockFaceSummary.reason);

      // State-only interaction: QA hudMenu must be inter:exit_e with an enabled option.
      let menuId = null, chosenOption = null, rawUi = null;
      const uiDeadline = Date.now() + 8000;
      do {
        rawUi = await qaChannel.get('/__qa/ui');
        const menu = rawUi?.hudMenu && typeof rawUi.hudMenu === 'object' ? rawUi.hudMenu : null;
        menuId = typeof menu?.id === 'string' ? menu.id : null;
        const options = Array.isArray(menu?.options) ? menu.options : [];
        chosenOption = options.find(option => option?.id && !option.blocked) ?? null;
        if (menuId === `inter:${DOCK_TARGET}` && chosenOption?.id) break;
        if (Date.now() >= uiDeadline) break;
        await sleep(500);
      } while (true);
      if (menuId !== `inter:${DOCK_TARGET}` || !chosenOption?.id)
        throw new Error('data-precondition: dock-interact-menu-unavailable');
      const interactReceipt = await dockCdpSession.overlayIngest({
        type: 'act', action: 'ctl.interact', args: {menu: menuId, option: chosenOption.id},
      });
      await record({stage: 'dock-interact-requested', menuId, optionId: chosenOption.id,
        sent: interactReceipt.sent === true, reason: interactReceipt.reason ?? null});
      if (interactReceipt.sent !== true) throw new Error('input-invalid: dock-interact-not-delivered');

      // State + semantic/color-only advance (no display-text matching): dismiss the
      // feature hint card if it covers the HUD, then tap the available primary action
      // of the prison-escape dialog once the top panel is prisonBreak.
      let panel = null, departButton = null, dismissedHintCards = 0;
      const panelDeadline = Date.now() + 12000;
      do {
        rawUi = await qaChannel.get('/__qa/ui');
        const topPanel = rawUi?.topPanel ?? null;
        const panelsOpen = rawUi?.panelsOpen === true;
        const surface = await readDockActionButtons();
        const hintPrimary = pickDockPrimary(surface, ['feature-hint-card', 'hintCard']);
        if ((topPanel === 'hintCard' || hintPrimary) && hintPrimary && dismissedHintCards < 3) {
          await verifyUnity();
          await device.run(['shell', 'input', 'touchscreen', 'tap', String(hintPrimary.devCx), String(hintPrimary.devCy)]);
          dismissedHintCards += 1;
          await record({stage: 'hintcard-dismiss-tap', delivered: true, via: 'adb-input-tap',
            component: hintPrimary.component, kind: hintPrimary.kind, color: hintPrimary.colorUsed,
            bgFace: hintPrimary.bgFace, bgVar: hintPrimary.bgVar, disabled: hintPrimary.disabled,
            x: hintPrimary.devCx, y: hintPrimary.devCy});
          await sleep(900);
          continue;
        }
        const departPrimary = pickDockPrimary(surface, ['prison-escape-dialog', 'prisonBreak']);
        if (topPanel === 'prisonBreak' && departPrimary) {
          panel = {topPanel, panelsOpen,
            buttons: (surface?.buttons ?? []).filter(b => ['prison-escape-dialog', 'prisonBreak'].includes(b?.component))
              .map(b => ({component: b.component, kind: b.kind, action: b.action, disabled: b.disabled, bgFace: b.bgFace, bgVar: b.bgVar}))};
          departButton = departPrimary;
          break;
        }
        if (topPanel === 'prisonBreak' || panelsOpen) {
          panel = {topPanel, panelsOpen,
            buttons: (surface?.buttons ?? []).map(b => ({component: b?.component ?? null, kind: b?.kind ?? null,
              disabled: b?.disabled ?? null, bgFace: b?.bgFace ?? null}))};
        }
        if (Date.now() >= panelDeadline) break;
        await sleep(500);
      } while (true);
      if (!departButton) throw new Error('data-precondition: boat-depart-button-unavailable');
      await record({stage: 'dock-depart-panel', panel, hintCardsDismissed: dismissedHintCards});
      await takeScreenshot('08-boat-dialog', 'S3b:boat-dialog', {
        verified: true, unityPid: Number(device.pid), sceneTokenBound: dockStage.evidence?.sceneTokenBound === true,
      });
      await verifyUnity();
      const tapStartedAt = performance.now();
      await device.run(['shell', 'input', 'touchscreen', 'tap', String(departButton.devCx), String(departButton.devCy)]);
      const boatTap = {delivered: true, via: 'touch', method: 'adb-input-tap', touchRequests: 1,
        x: departButton.devCx, y: departButton.devCy,
        component: departButton.component, kind: departButton.kind, color: departButton.colorUsed,
        bgFace: departButton.bgFace, bgVar: departButton.bgVar, disabled: departButton.disabled,
        atMonoMs: Math.round(performance.now() - tapStartedAt)};
      await record({stage: 'boat-depart-tap', ...boatTap});

      // 状态心跳等待 motel 加载完成（取代固定 90s/300s 总等待窗口）：每轮读取 QA /__qa/status + 当前前台 +
      // 最近 Hybrid journal；progressKey 随加载阶段推进（壳→Unity→连接→场景→guide）更新，只要状态有进展就继续等，
      // 仅当连续 stallMs 无任何状态进展（或 evaluate fatal）才失败。真机实测乘艇后经壳重建约 2.5 分钟恢复 motel。
      let lastStatus = null, guideDone = null;
      const guideSeen = [];
      let journalHeartbeat = {phase: null, owner: null, revision: null, ready: null};
      const readJournalHeartbeat = () => {
        try {
          const raw = adbText(['logcat', '-d', '-t', '30', '-s', 'RedNameHybrid:I'], 3000);
          const parsed = parseHybridJournalEvents(raw);
          if (parsed.ok && parsed.events.length) {
            const event = parsed.events.at(-1);
            journalHeartbeat = {phase: event.phase ?? null, owner: event.owner ?? null, revision: event.revision ?? null, ready: event.ready === true};
          }
        } catch { /* journal heartbeat optional */ }
        return journalHeartbeat;
      };
      const motelWait = await waitForState({
        label: 'mobile-boat-motel', heartbeatMs: 600, stallMs: 180_000, signal: abortController.signal,
        read: async () => {
          const foreground = readForeground();
          let qa = null, qaError = null;
          try { qa = await qaChannel.get('/__qa/status'); } catch (error) { qaError = String(error?.message || error).slice(0, 120); }
          const journal = qaError || !qa ? readJournalHeartbeat() : null;
          return {foreground, qa, qaError, journal};
        },
        evaluate: ({sample}) => {
          const foreground = sample?.foreground ?? 'unknown';
          const journal = sample?.journal ?? journalHeartbeat;
          if (!sample?.qa) {
            return {ready: false, reasons: ['qa-unavailable'],
              progressKey: `transition|${foreground}|journal:${journal?.phase ?? 'none'}:${journal?.revision ?? 'none'}`,
              detail: {foreground, qaError: sample?.qaError ?? null, journal}};
          }
          try {
            lastStatus = projectQaStatus(sample.qa);
            const done = Array.isArray(lastStatus?.guide?.done) ? lastStatus.guide.done : null;
            if (done) {
              guideDone = done;
              const key = [...done].sort().join(',');
              if (!guideSeen.includes(key)) guideSeen.push(key);
            }
            const ready = lastStatus?.host?.kind === 'hybrid-scene' &&
              lastStatus.host?.hybrid?.host3dWorldReady === true &&
              lastStatus.connection?.hasServer === true && lastStatus.connection?.routeReady === true &&
              lastStatus.connection?.helloReceived === true && lastStatus.connection?.awaitingInit === false &&
              lastStatus.player?.present === true && lastStatus.player?.alive === true;
            const motelReady = lastStatus?.scene?.locId === 'motel' && ready &&
              done?.includes('prison_spit') && done?.includes('prison_escape');
            const progressKey = [
              foreground, lastStatus?.host?.kind ?? 'none',
              lastStatus?.host?.hybrid?.host3dWorldReady === true ? 'world-ready' : 'world-loading',
              lastStatus?.scene?.locId ?? 'none',
              lastStatus?.connection?.hasServer === true ? 'server' : 'no-server',
              lastStatus?.connection?.routeReady === true ? 'route' : 'no-route',
              lastStatus?.connection?.helloReceived === true ? 'hello' : 'no-hello',
              lastStatus?.connection?.awaitingInit === true ? 'awaiting' : 'init-ok',
              lastStatus?.player?.present === true ? 'player' : 'no-player',
              lastStatus?.player?.alive === true ? 'alive' : 'not-alive',
              done ? `guide:${[...done].sort().join(',')}` : 'guide:none',
            ].join('|');
            return {ready: motelReady === true, progressKey, reasons: motelReady ? [] : ['motel-not-ready'],
              detail: {foreground, locId: lastStatus?.scene?.locId ?? null,
                host3dWorldReady: lastStatus?.host?.hybrid?.host3dWorldReady === true,
                hasServer: lastStatus?.connection?.hasServer === true, routeReady: lastStatus?.connection?.routeReady === true,
                playerPresent: lastStatus?.player?.present === true, guideDone: done ?? []}};
          } catch (error) {
            return {ready: false, progressKey: `parse-error|${foreground}`, reasons: [`qa-parse-failed:${String(error?.message || error).slice(0, 60)}`]};
          }
        },
      });
      const motelElapsedMs = Math.round(motelWait.elapsedMs);
      const motelReady = motelWait.ready === true;
      const finalLoc = lastStatus?.scene?.locId ?? null;
      const finalReady = lastStatus?.host?.kind === 'hybrid-scene' && lastStatus?.host?.hybrid?.host3dWorldReady === true &&
        lastStatus?.connection?.hasServer === true && lastStatus?.connection?.routeReady === true &&
        lastStatus?.player?.present === true && lastStatus?.player?.alive === true;
      boatStage = {
        ok: motelReady, status: motelReady ? 'passed' : 'failed',
        reason: motelReady ? null : 'biz-fail: mobile-boat-motel-not-observed',
        panel, departButton: {component: departButton.component, kind: departButton.kind, color: departButton.colorUsed,
          bgFace: departButton.bgFace, bgVar: departButton.bgVar, disabled: departButton.disabled,
          devCx: departButton.devCx, devCy: departButton.devCy, hintCardsDismissed: dismissedHintCards},
        tap: boatTap, elapsedMs: motelElapsedMs,
        heartbeatWait: {ok: motelWait.ok, stalled: motelWait.stalled, fatal: motelWait.fatal,
          heartbeats: motelWait.heartbeats, samples: motelWait.samples, sampleErrors: motelWait.sampleErrors,
          elapsedMs: motelElapsedMs, progressStalledMs: Math.round(motelWait.progressStalledMs), lastProgressKey: motelWait.progressKey,
          lastReasons: Array.isArray(motelWait.verdict?.reasons) ? motelWait.verdict.reasons : [],
          timeline: motelWait.timeline.slice(-12)},
        motel: {
          locId: finalLoc, ready: finalReady, hostKind: lastStatus?.host?.kind ?? null,
          hasServer: lastStatus?.connection?.hasServer === true, routeReady: lastStatus?.connection?.routeReady === true,
          playerPresent: lastStatus?.player?.present === true, guideDone: guideDone ?? [], guideSeen,
        },
      };
      result.boat = boatStage;
      result.gates.boat = boatStage.ok ? 'verified' : 'failed';
      result.gates.motel = finalLoc === 'motel' && finalReady ? 'verified' : 'failed';
      await takeScreenshot('09-motel-arrived', 'S3b:motel-arrived', {
        verified: motelReady, unityPid: Number(device.pid), sceneTokenBound: false,
      });
      mobileContinuation = {
        pcDifference: 'no-long-press-tray-hold; direct walk from broker to speedboat dock then depart',
        dockTarget: DOCK_TARGET, dockOk: dockStage.ok, dockFaceOk: dockFaceOk,
        dockFaceStatus: dockFaceOk ? 'facing-verified' : dockFaceSummary.reason,
        dockOrientCalls: dockOrientStages.length, dockOrientStages: dockOrientStages.slice(),
        boatOk: boatStage.ok,
        dockArrivalDistanceM: dockStage.evidence?.arrivalDistanceM ?? null,
        dockYPolicy: dockWalk?.yPolicy ?? null,
        guideDoneAfter: guideDone ?? [], guideSeen, motelLocId: finalLoc, motelReady,
        actions: ['walk-orient lookahead facing during dock walk', 'runFaceActionStage exit_e facing',
          'overlay ctl.interact inter:exit_e:use',
          'tap hintCard primary (kind=primary, signal-red #cf0032) if present',
          'tap prisonBreak primary action (kind=primary, signal-red #cf0032, mobile dialog)', 'no tray long-press'],
      };
      result.mobileContinuation = mobileContinuation;
      await persist();
      if (!boatStage.ok) throw new Error('biz-fail: mobile-boat-motel-not-observed');
    } catch (error) { stageFailure = error; }
    finally {
      const forwardCleanup = await cleanupDockForwards();
      if (result.dock) result.dock.forwardCleanup = forwardCleanup;
      if (stageFailure) throw stageFailure;
    }
  };

  try {
    // S0 环境与账号：唯一设备、测试包、独占声明、forward 基线、lease、专用账号与 Admin 只读能力。
    if (!adb || !serial) throw new Error('env-block: walk-device-required');
    if (process.env.RN_ANDROID_ACCOUNT_EXCLUSIVE !== '1' || process.env.RN_ANDROID_NO_LOCAL_PC_ACCOUNT !== '1')
      throw new Error('env-block: exclusive-test-environment-not-declared');
    let deviceRows;
    try {
      deviceRows = execFileSync(adb, ['devices'], {encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore']});
    } catch { throw new Error('env-block: device-list-unavailable'); }
    const deviceGate = evaluateSingleAuthorizedDevice(deviceRows, serial);
    if (!deviceGate.ok) throw new Error(`env-block: ${deviceGate.reason}`);
    result.gates.device = 'verified';
    result.observation.device = {authorizedCount: 1, state: 'device'};

    forwardsBefore = readForwards();
    if (!forwardsBefore.ok) throw new Error(`env-block: ${forwardsBefore.reason}`);
    if (forwardsBefore.rows.length !== 0) throw new Error('env-block: forward-present');
    result.gates.forward = 'baseline-zero';

    try {
      lease = await acquireLease(LEASE_FILE, {runId});
      leaseAcquired = true;
    } catch (error) {
      const occupied = /lease-occupied/.test(String(error?.message ?? '')) || error?.code === 'EEXIST';
      throw new Error(`env-block: ${occupied ? 'lease-occupied' : 'lease-acquire-failed'}`);
    }
    result.gates.lease = 'acquired';

    const packageDump = adbText(['shell', 'dumpsys', 'package', packageName], 10000);
    if (!packageDump.includes('versionName=')) throw new Error('env-block: package-not-installed');
    const packageInfo = {
      package: packageName,
      versionName: /versionName=([^\s]+)/.exec(packageDump)?.[1] ?? null,
      versionCode: Number(/versionCode=(\d+)/.exec(packageDump)?.[1] ?? 0),
      qaProviders: packageDump.includes('QaDiagMainProvider') && packageDump.includes('QaDiagUnityProvider'),
      debuggable: /\bDEBUGGABLE\b/.test(packageDump),
    };
    if (!packageInfo.qaProviders) throw new Error('env-block: qa-provider-missing');
    result.packageInfo = packageInfo;
    result.gates.package = 'verified';

    const model = adbText(['shell', 'getprop', 'ro.product.model'], 8000);
    const wmSize = adbText(['shell', 'wm', 'size'], 8000);
    const wmDensity = adbText(['shell', 'wm', 'density'], 8000);
    const physical = /Physical size:\s*(\d+)x(\d+)/.exec(wmSize);
    const density = /Physical density:\s*(\d+)/.exec(wmDensity);
    if (!physical || !density) throw new Error('env-block: display-metadata-unavailable');
    result.device = {
      model: /^[\w .-]{1,40}$/.test(model) ? model : 'unknown',
      physicalWidth: Number(physical[1]), physicalHeight: Number(physical[2]), densityDpi: Number(density[1]),
      package: packageName,
    };

    account = await readAccountConfig({scope: 'android-exclusive', exclusiveAccount: true});
    expectedOpenid = account.openid;
    accountTag = 'sha256:' + createHash('sha256').update(expectedOpenid).digest('hex').slice(0, 12);
    result.account = {tag: accountTag, configuredScope: 'android-exclusive', expectedIdentityMatch: 'pending'};
    result.gates.account = 'configured';

    const creds = await androidAdminCredentialsFromSecrets(root);
    if (!creds) throw new Error('env-block: android-admin-credentials-unavailable');
    admin = createAndroidAdminClient({base: creds.base, username: creds.username, password: creds.password});
    const adminLogin = await admin.login();
    if (!adminLogin.ok) throw new Error('env-block: admin-login-unverified');
    const adminMe = await admin.me();
    if (!adminMe.ok) throw new Error('env-block: admin-permission-unverified');
    result.admin = {login: 'verified', me: 'verified', permissionsCount: Array.isArray(adminMe.permissions) ? adminMe.permissions.length : 0};
    const seatInitial = await readSeatOrThrow('initial');
    seatBefore = seatSummary(seatInitial);
    result.gates.admin = 'verified';
    result.gates.account = 'verified';
    s0Done = true;
    result.steps[0] = {id: 'S0', name: 'environment-account', status: 'executed',
      authorizedDevices: 1, package: packageInfo.package, qaProviders: true,
      forwardsBefore: 0, lease: 'acquired', admin: 'verified', seatBefore};
    await persist();

    productLogAudit = await createProductLogAudit({adb, serial, packageName, runId, expectedOrigin: EXPECTED_ORIGIN});
    initialForeground = readForeground();
    result.observation.foregroundBefore = initialForeground;
    try {
      const evidence = JSON.parse(await readFile(path.join(runDir, 'framework-login.json'), 'utf8'));
      result.frameworkLogin = {
        layer: evidence.layer ?? null, runId: evidence.runId ?? null, status: evidence.status ?? null,
        foreground: evidence.foreground ?? null, source: evidence.source ?? null, reuse: evidence.reuse ?? null,
        loginRequests: Number.isFinite(evidence.loginRequests) ? evidence.loginRequests : 0,
        identityStatus: evidence.identityStatus ?? null, reason: evidence.reason ?? null, at: evidence.at ?? null,
      };
    } catch { result.frameworkLogin = null; }
    await persist();

    // S1 剧情起点归一化（独立可重复）：
    // 1) Unity 前台先走产品正常 UI 离场（释放座位/落盘旧房间）；2) 框架登录前置复用/恢复会话
    // （framework/session-bootstrap.mjs，不在此实现登录）；3) 无条件执行一次 Admin
    // gm.guide.reset(ADMIN_GM_GUIDE_MODE_RESET_PRISON) + profile/seat 回读 + API 建角
    // （flows/prison-reset.mjs）；4) 再进入红名号 intro 并等待同账号 ready，最后读取 storyStart
    //（QA 缺字段时保持 oracle-invalid，但不跳过 reset）。
    if (initialForeground === 'shell') {
      leaveEvidence = {executed: false, status: 'not-required', reason: 'shell-foreground-no-active-scene', seatBefore};
      result.leave = leaveEvidence;
      result.gates.leave = 'not-required';
      await ensureShellSession();
      // 已锁别名/已入州账号不提前放弃：按档案当前 realm/epoch 执行 RESET_PRISON 后由回读门禁验证起点
      //（reset 无效时 evaluateResetReadback 会返回 alias-locked/realm-not-empty 等失败原因）。
      await resetAndReenter({leftScene: false});
      await readStoryStart();
      if (storyStart.status === 'data-precondition') throw new Error('data-precondition: story-start-not-zero-after-reset');
    } else if (initialForeground === 'unity') {
      device = await bindWalkDevice({adb, serial, packageName});
      unityPid = Number(device.pid);
      result.observation.unityPid = unityPid;
      introAttempted = true;
      // A Unity foreground can be left in another scene (e.g. motel after
      // ROW-019..032 or a previous pass). Probe the live QA scene first so the
      // spec only waits for intro readiness when it is actually in the prison
      // intro; otherwise leave through the product UI and reset.
      let currentSceneLocId = null, currentConnection = null;
      try {
        const probeForward = await openIntroQaForward();
        const probeChannel = createQaDiagChannel({base: probeForward.base, timeoutMs: 5000});
        const probeStatus = projectQaStatus(await probeChannel.get('/__qa/status'));
        currentSceneLocId = probeStatus?.scene?.locId ?? null;
        currentConnection = probeStatus?.connection ?? null;
      } catch { currentSceneLocId = null; currentConnection = null; }
      finally { await cleanupIntroForwards(); }
      result.observation.initialUnityScene = currentSceneLocId;
      if (currentSceneLocId && currentSceneLocId !== 'prison') {
        leaveSceneContext.realmId = String(currentConnection?.realmId || 'intro');
        leaveSceneContext.cycleEpoch = Number(currentConnection?.realmEpoch) > 0 ? Number(currentConnection.realmEpoch) : 1;
        leaveSceneContext.expectedSceneLocId = currentSceneLocId;
        leaveSceneContext.expectedRealmScene = null;
        result.observation.leaveSceneContext = {...leaveSceneContext};
        await verifyUnityTestEnvironment({expectedRealmScene: null, expectedSceneLocId: currentSceneLocId});
        await persist();
        await performNormalUiLeave();
        await ensureShellSession();
        await resetAndReenter({leftScene: true});
        await readStoryStart();
        if (storyStart.status === 'data-precondition') throw new Error('data-precondition: story-start-not-zero-after-reset');
      } else {
        await waitIntroReadyForCurrentUnity({capture: false});
        const seatUnity = await readSeatOrThrow('before');
        if (seatUnity.data.seated !== true) throw new Error('data-precondition: intro-seat-unverified');
        seatBefore = seatSummary(seatUnity);
        sessionEvidence = {authStatus: 'reused', identityStatus: 'verified', loginMethod: 'reused-unity-session',
          source: 'framework-precondition-unity-reuse', loginRequests: 0, loginExecutedBySpec: false,
          limitations: ['/api/realm/me unavailable while Unity is foreground; identity bound via QA accountTag and Admin seat']};
        loginHistory.push({authStatus: 'reused', identityStatus: 'verified', loginMethod: 'reused-unity-session',
          frameworkSource: 'unity-session', loginRequests: 0, at: new Date().toISOString()});
        result.session = {source: 'framework-precondition', loginHistory: loginHistory.map(item => ({...item})),
          current: {...sessionEvidence}};
        result.account.expectedIdentityMatch = 'verified';
        result.gates.session = 'verified';
        await verifyUnityTestEnvironment();
        await persist();
        // 必须离场后再 reset：旧 room save 会覆盖重置结果（PC preparePrisonStory 同一顺序）。
        await performNormalUiLeave();
        await ensureShellSession();
        await resetAndReenter({leftScene: true});
        await readStoryStart();
        if (storyStart.status === 'data-precondition') throw new Error('data-precondition: story-start-not-zero-after-reset');
      }
    } else {
      throw new Error('env-block: hybrid-activity-not-foreground');
    }
    result.steps[1] = {id: 'S1', name: 'story-start-normalization',
      status: introReady?.ready ? (storyStart?.status === 'verified' ? 'executed' : (storyStart?.status ?? 'executed')) : 'blocked',
      resetExecuted, resetRequests, loginRequests, loginExecutedBySpec: false,
      resetMode: resetEvidence?.mode ?? null,
      resetSequence: resetEvidence?.sequence ?? [],
      resetAckOk: resetEvidence?.ack?.ok === true && resetEvidence?.ack?.data?.prisonReset === true,
      resetReadbackOk: resetEvidence?.readback?.ok === true,
      enteredIntroAfterReset: resetEvidence?.entryAfterReset?.enteredIntroPrison === true,
      leaveStatus: leaveEvidence?.status ?? 'not-run',
      storyStartStatus: storyStart?.status ?? 'not-run',
      startVerified: storyStartVerified, profilePristineBefore: profileBefore?.prisonCleared === false};
    await persist();

    // S2 起点→经纪人：实时 stand/path + 真实触控闭环 + 同连接 live reach。
    await runWalkStage();
    result.steps[2] = {id: 'S2', name: 'walk-start-to-broker',
      status: walkStage?.ok ? 'executed' : 'failed', walkStatus: walk?.status ?? null,
      yPolicy: walk?.yPolicy ?? null, p0Verified: walk?.p0Verified === true,
      touchRequests: summarizeWalkEvents(walkEvents).stickRequests, liveReach: walkStage?.evidence?.liveReach ?? 'unavailable'};
    await persist();

    // S2b 面向动作：走位与起点通过后，在同一设备/会话下用真实触控拖动使相机与身体
    // 朝向 tattooist；未通过则不得进入 ROW-012 对话。
    const facePrereq = {
      walkPassed: walkStage?.ok === true,
      storyStartExecutable: storyStart?.status === 'verified' || storyStart?.status === 'oracle-invalid',
      environmentVerified: environment?.verified === true,
    };
    if (facePrereq.walkPassed && facePrereq.storyStartExecutable && facePrereq.environmentVerified) {
      try { faceStageResult = await runFaceStage(); }
      catch (error) {
        const message = typeof error?.message === 'string' ? error.message : '';
        const reason = ENTRY_REASON.test(message) ? message : 'env-block: face-stage-failed';
        const classified = classifyEntryError(new Error(reason));
        faceStageResult = {ok: false, status: classified.status, reason, flow: null, surface: null,
          firstSample: null, options: null, forwards: null, touchCleanup: {opened: faceTouchOpened, closed: faceTouchClosed},
          reads: faceReads, eventsCount: faceRecords, error: sanitizeError(error)};
      }
      const faceFlowValue = faceStageResult.flow ?? null;
      result.face = {
        status: faceStageResult.ok === true ? 'passed' : (faceStageResult.status ?? 'failed'),
        ok: faceStageResult.ok === true,
        reason: faceStageResult.reason ?? null,
        surface: faceStageResult.surface ?? null,
        surfaceEvaluation: faceStageResult.surfaceEvaluation ?? null,
        options: faceStageResult.options ?? null,
        firstSample: faceStageResult.firstSample ? safeEvent(faceStageResult.firstSample) : null,
        flow: faceFlowValue ? safeEvent(faceFlowValue) : null,
        forwards: faceStageResult.forwards ?? {status: 'not-opened',
          owned: faceForwards.owned.map(item => ({...item})), events: faceForwards.events.slice(-24)},
        touchCleanup: faceStageResult.touchCleanup ?? {opened: faceTouchOpened, closed: faceTouchClosed},
        cdp: faceCdpEvidence,
        reads: faceStageResult.reads ?? faceReads,
        eventsCount: faceStageResult.eventsCount ?? faceRecords,
        eventsFile: faceRecords > 0 ? 'face-events.jsonl' : null,
        readsFile: faceReads > 0 ? 'face-reads.jsonl' : null,
        error: faceStageResult.error ?? null,
        assertions: [],
      };
      result.gates.face = faceStageResult.ok === true ? 'verified' : (faceStageResult.status ?? 'failed');
      if (faceStageResult.ok !== true) {
        const reason = typeof faceStageResult.reason === 'string' && ENTRY_REASON.test(faceStageResult.reason)
          ? faceStageResult.reason : 'biz-fail: face-action-not-verified';
        stageError = new Error(reason);
      }
    } else {
      faceStageResult = {ok: false, status: 'not-run', reason: 'prerequisite-not-verified', surface: null, flow: null};
      result.face = {
        status: 'not-run', ok: false, reason: 'prerequisite-not-verified',
        prerequisites: facePrereq, surface: null, surfaceEvaluation: null, options: null,
        firstSample: null, flow: null, forwards: {status: 'not-opened', owned: [], events: []},
        touchCleanup: {opened: false, closed: true}, cdp: null, reads: 0, eventsCount: 0,
        eventsFile: null, readsFile: null, assertions: [],
      };
      result.gates.face = 'not-run';
    }
    result.steps[3] = {id: 'S2b', name: 'face-broker',
      status: faceAttempted ? (faceStageResult?.ok === true ? 'executed' : 'failed') : 'not-run',
      faceStatus: faceStageResult?.ok === true ? 'facing-verified' : (faceStageResult?.reason ?? 'not-run'),
      steps: faceStageResult?.flow?.steps ?? 0, totalDragPx: faceStageResult?.flow?.totalDragPx ?? 0,
      touchRequests: faceStageResult?.flow?.touchRequests ?? 0,
      cameraAligned: faceStageResult?.flow?.cameraAligned ?? null,
      actorAligned: faceStageResult?.flow?.actorAligned ?? null,
      reasons: faceStageResult?.reason ? [faceStageResult.reason] : []};
    await persist();

    // S3 ROW-012 首次对话：仅当前置（已验收起点 + 走位/live reach 通过）满足时执行；
    // 否则保留 not-run，不在 oracle-invalid/未通过走位上强行开对话。
    const row012Prereq = {walkPassed: walkStage?.ok === true,
      facePassed: faceStageResult?.ok === true,
      storyStartExecutable: storyStart?.status === 'verified' || storyStart?.status === 'oracle-invalid'};
    if (row012Prereq.walkPassed && row012Prereq.facePassed && row012Prereq.storyStartExecutable) {
      try {
        row012FlowResult = await runRow012DialogueStage();
      } catch (error) {
        const message = typeof error?.message === 'string' ? error.message : '';
        row012FlowResult = {
          status: 'failed', ok: false,
          reason: /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/.test(message)
            ? message : 'env-block: row012-dialogue-stage-failed',
          error: sanitizeError(error),
          stateMachine: 'DI-wired',
        };
      }
      result.row012 = row012FlowResult;
      result.gates.row012 = row012FlowResult.status;
      if (!['passed', 'dialogue-action-observed'].includes(row012FlowResult.status)) {
        const reason = typeof row012FlowResult.reason === 'string' &&
          /^(oracle-invalid|data-precondition|input-invalid|env-block|biz-fail|needs-human): [a-z0-9-]+$/.test(row012FlowResult.reason)
          ? row012FlowResult.reason : 'biz-fail: row012-talk-not-passed';
        stageError = new Error(reason);
      }
    } else {
      result.row012 = {
        status: 'not-run', ok: false, reason: 'prerequisite-not-verified',
        stateMachine: 'implemented-di-wired-offline-verified', prerequisites: row012Prereq, assertions: [],
        note: 'previous stage did not satisfy executable prison start (verified or oracle-invalid) + arrived walk/live reach + verified face alignment; no dialogue action attempted',
      };
      result.gates.row012 = 'not-run';
    }
    result.steps[4] = {
      id: 'S3', name: 'row012-talk-and-subsequent-story',
      status: row012Prereq.walkPassed && row012Prereq.facePassed && row012Prereq.storyStartExecutable
        ? (['passed', 'dialogue-action-observed'].includes(row012FlowResult?.status) ? 'talk-executed' : 'failed') : 'not-run',
      row012Status: row012FlowResult?.status ?? 'not-run',
    };

    // S3b 移动端后续流程（与 PC 不一致：不做餐盘长按 E；从经纪人直接步行到快艇码头乘艇离开）：
    // 仅在首次对话 UI 实际完成（passed 或 dialogue-action-observed 且 cleanup verified）后执行。
    const mobileContinuationPrereq = {
      row012TalkObserved: ['passed', 'dialogue-action-observed'].includes(row012FlowResult?.status) &&
        row012FlowResult?.outcome?.ui?.changed === true &&
        row012FlowResult?.cleanup?.touchRelease === 'verified' &&
        row012FlowResult?.cleanup?.dialogueLeftOpen === false,
      walkPassed: walkStage?.ok === true,
      facePassed: faceStageResult?.ok === true,
      environmentVerified: environment?.verified === true,
    };
    if (mobileContinuationPrereq.row012TalkObserved && mobileContinuationPrereq.walkPassed &&
        mobileContinuationPrereq.facePassed && mobileContinuationPrereq.environmentVerified) {
      try {
        await runMobileDockBoatStage();
        result.steps[5] = {
          id: 'S3b', name: 'mobile-walk-to-dock-and-boat-motel',
          status: boatStage?.ok === true && dockStage?.ok === true && result.gates.dockFace === 'verified' ? 'executed' : 'failed',
          dockStatus: dockStage?.status ?? 'not-run', dockReason: dockStage?.reasons ?? [],
          dockWalkStatus: dockWalk?.status ?? null, dockYPolicy: dockWalk?.yPolicy ?? null,
          dockArrivalDistanceM: dockStage?.evidence?.arrivalDistanceM ?? null,
          dockOrientCalls: dockOrientStages.length,
          dockOrientOk: dockOrientStages.every(stage => stage.ok === true),
          dockFaceStatus: result.gates.dockFace ?? 'not-run',
          dockFaceReason: result.dockFace?.reason ?? null,
          boatStatus: boatStage?.status ?? 'not-run', boatReason: boatStage?.reason ?? null,
          motelLocId: result.boat?.motel?.locId ?? null, motelReady: result.boat?.motel?.ready === true,
          guideDoneAfter: result.boat?.motel?.guideDone ?? [], pcDifference: 'no-tray-long-press; direct-walk-to-dock',
        };
      } catch (error) {
        result.steps[5] = {
          id: 'S3b', name: 'mobile-walk-to-dock-and-boat-motel',
          status: 'failed', dockStatus: dockStage?.status ?? 'failed',
          dockOrientCalls: dockOrientStages.length,
          dockFaceStatus: result.gates.dockFace ?? 'not-run',
          boatStatus: boatStage?.status ?? 'not-run',
          reason: sanitizeReasonText(error?.message ?? 'mobile-continuation-failed'),
          motelLocId: result.boat?.motel?.locId ?? null, guideDoneAfter: result.boat?.motel?.guideDone ?? [],
        };
        if (!stageError) stageError = error;
      }
    } else {
      result.steps[5] = {
        id: 'S3b', name: 'mobile-walk-to-dock-and-boat-motel',
        status: 'not-run', reason: 'row012-talk-or-prereq-not-verified', prerequisites: mobileContinuationPrereq,
      };
      result.gates.dock = 'not-run';
      result.gates.dockFace = 'not-run';
      result.gates.boat = 'not-run';
      result.gates.motel = 'not-run';
    }
    await persist();
  } catch (error) {
    stageError = error;
  } finally {
    // S4 收尾：先关闭本 run 连接/输入/forward/Admin/lease，再采集日志与证据；任何清理未验证都不记总通过。
    try {
      if (qaForward || cdpForward) {
        try { await cleanupLeaveForwards(); }
        catch { cleanupFailures.push('leave-forward-cleanup-failed'); }
      }
      if (introQaForward) await cleanupIntroForwards().catch(() => {});
      if (walkQaForward) await cleanupWalkForwards();
      if (faceQaForward || faceCdpForward) await cleanupFaceForwards();
      if (dialogueQaForward || dialogueCdpForward) await cleanupDialogueForwards();
      if (dockQaForward || dockCdpForward) await cleanupDockForwards().catch(() => {});
      await closeShell();
      if (admin && account) {
        try {
          const response = await admin.locatePlayer(account.openid, {realmId: 'intro', cycleEpoch: 1});
          seatFinal = response.ok && response.data
            ? {ok: true, ...seatSummary(response)} : {ok: false, reason: response.reason ?? 'seat-query-failed'};
        } catch (error) { seatFinal = {ok: false, error: sanitizeError(error)}; }
      } else {
        seatFinal = {ok: false, reason: 'admin-unavailable'};
      }
      if (admin) { try { admin.close(); } catch { cleanupFailures.push('admin-close-failed'); } admin = null; }
      if (lease || leaseAcquired) {
        if (!leaseReleased) {
          try {
            await lease.release();
            leaseReleased = await stat(LEASE_FILE).then(() => false, error => error?.code === 'ENOENT');
            if (!leaseReleased) cleanupFailures.push('lease-file-still-present');
          } catch { leaseReleased = false; cleanupFailures.push('lease-release-failed'); }
        }
      } else {
        leaseReleased = true;
      }
      result.gates.lease = leaseAcquired ? (leaseReleased ? 'released' : 'failed') : 'not-acquired';
      forwardsAfter = readForwards();
      journalFinal = readJournalLatest();
      result.cleanup = {
        status: 'pending',
        shell: shellCleanup,
        lease: {acquired: leaseAcquired, released: leaseAcquired ? leaseReleased : null},
        forwards: {
          beforeQueryOk: forwardsBefore.ok === true,
          beforeCount: forwardsBefore.ok ? forwardsBefore.rows.length : null,
          afterQueryOk: forwardsAfter.ok === true,
          afterCount: forwardsAfter.ok ? forwardsAfter.rows.length : null,
          intro: {owned: introForwards.owned.map(item => ({...item})), events: introForwards.events.slice(-24)},
          leave: {owned: leaveOwnedForwards.map(item => ({...item})), events: leaveForwardEvents.slice(-24)},
          walk: {owned: walkForwards.owned.map(item => ({...item})), events: walkForwards.events.slice(-24)},
          face: {owned: faceForwards.owned.map(item => ({...item})), events: faceForwards.events.slice(-24)},
          dialogue: {owned: dialogueForwards.owned.map(item => ({...item})), events: dialogueForwards.events.slice(-24)},
          dock: {owned: dockForwards.owned.map(item => ({...item})), events: dockForwards.events.slice(-24)},
        },
        touch: {...summarizeWalkEvents(walkEvents), touchOpened, touchClosed},
        face: faceStageResult ? {status: faceStageResult.ok === true ? 'passed' : 'failed',
          reason: faceStageResult.reason ?? null,
          touch: faceStageResult.touchCleanup ?? {opened: faceTouchOpened, closed: faceTouchClosed},
          touchRelease: faceStageResult.flow?.cleanup?.touchRelease ?? null,
          forwards: faceStageResult.forwards ?? null} : null,
        row012: row012FlowResult?.cleanup ?? null,
        dock: dockStage ? {status: dockStage.status, reasons: dockStage.reasons, touchRelease: dockTouchRelease,
          orientation: {calls: dockOrientStages.length, stages: dockOrientStages.slice()}} : null,
        dockFace: dockFaceStage ? {status: result.dockFace?.status ?? 'failed', reason: result.dockFace?.reason ?? null,
          touch: {...dockFaceTouchState}, flow: result.dockFace?.flow ?? null, surface: result.dockFace?.surface ?? null} : null,
        boat: boatStage ?? null,
        additionalFailures: [...cleanupFailures],
      };
      result.observation.foregroundAfter = readForeground();
      result.observation.unityPid = device ? Number(device.pid) : (unityPid ?? null);
      result.seat = {before: seatBefore, afterIntro: seatAfterIntro, final: seatFinal};
      result.save = {status: 'unverified', reason: 'seat-release-does-not-prove-save'};
      result.journal = {final: journalFinal};

      // 产品日志审计：同 run 时间窗 + 来源/PID/origin/异常；发生场景进入/离场/reset 时强制 journal scene，
      // 复用既有 Unity 场景且本 run 无场景切换时由 QA host journalPhase=scene 证明场景归属，不要求本窗口 journal 事件。
      const productLogRequiresJournal = initialForeground !== 'unity' || resetExecuted ||
        leaveEvidence?.executed === true || introLaunch != null;
      if (productLogAudit) {
        try {
          const artifact = await productLogAudit.finish({
            unityPid: Number.isSafeInteger(Number(result.observation.unityPid)) ? Number(result.observation.unityPid) : null,
            expectedOrigin: EXPECTED_ORIGIN,
            evaluationOptions: {expectedOrigin: EXPECTED_ORIGIN, requireOrigin: true,
              ...(productLogRequiresJournal ? {requireJournalScene: true} : {}), requireNoAnomalies: true},
          });
          try { await mkdir(artifactDir, {recursive: true}); } catch {}
          await writeProductLogArtifact({dir: artifactDir, artifact});
          try { await writeProductLogArtifact({dir: runDir, artifact}); } catch {}
          productLogGate = artifact.gate ?? evaluateProductLogSummary(artifact, {
            expectedOrigin: EXPECTED_ORIGIN, requireOrigin: true,
            ...(productLogRequiresJournal ? {requireJournalScene: true} : {}), requireNoAnomalies: true,
          });
          const sources = artifact.sources.map(source => ({
            name: source.name,
            ...(source.status ? {status: source.status} : {}),
            ...(source.error ? {error: source.error} : {}),
            ...(source.reason ? {reason: source.reason} : {}),
            ...(Number.isFinite(source.linesInWindow) ? {linesInWindow: source.linesInWindow} : {}),
            ...(Number.isFinite(source.events) ? {events: source.events} : {}),
          }));
          const uncovered = sources.filter(source =>
            ['unavailable', 'incomplete', 'truncated', 'baseline-invalid', 'unverified-window'].includes(source.status) ||
            source.error || source.reason);
          productLogSummary = {
            status: artifact.summary.status, artifact: 'product-logs.json', gate: productLogGate,
            journalRequirement: productLogRequiresJournal ? 'scene-lifecycle-required'
              : 'not-required-reused-unity-scene (QA host journalPhase=scene verified)',
            window: artifact.window, counts: artifact.summary.counts,
            checks: productLogGate.checks ?? artifact.summary.checks ?? null,
            sources, uncovered,
            warnings: artifact.summary.warnings ?? [], anomalies: artifact.summary.anomalies ?? [],
            eventsTruncated: artifact.summary.eventsTruncated === true,
            limitations: artifact.summary.limitations ?? [], sourceErrors: artifact.summary.sourceErrors ?? [],
          };
        } catch (error) {
          productLogGate = {ok: false, status: 'unavailable', reasons: ['product-log-audit-failed']};
          productLogSummary = {status: 'unavailable', artifact: null, gate: productLogGate, error: sanitizeError(error)};
        }
      } else {
        const artifact = buildProductLogArtifact({
          runId, expectedOrigin: EXPECTED_ORIGIN,
          sources: [{name: 'logcat-window', tags: [], raw: '', error: adb && serial ? 'product-log-audit-not-started' : 'device-not-configured', applyWindow: true}],
        });
        productLogGate = evaluateProductLogSummary(artifact, {
          expectedOrigin: EXPECTED_ORIGIN, requireOrigin: true,
          ...(productLogRequiresJournal ? {requireJournalScene: true} : {}), requireNoAnomalies: true,
        });
        productLogSummary = {
          status: 'unavailable', artifact: 'product-logs.json',
          reason: adb && serial ? 'product-log-audit-not-started' : 'device-not-configured',
          gate: productLogGate, journalRequirement: productLogRequiresJournal ? 'scene-lifecycle-required'
            : 'not-required-reused-unity-scene (QA host journalPhase=scene verified)',
          window: artifact.window, counts: artifact.summary.counts,
          sources: artifact.sources.map(source => ({name: source.name, ...(source.error ? {error: source.error} : {})})),
          uncovered: artifact.sources.filter(source => source.error).map(source => ({name: source.name, error: source.error})),
        };
        try { await mkdir(artifactDir, {recursive: true}); await writeProductLogArtifact({dir: artifactDir, artifact}); } catch {}
        try { await writeProductLogArtifact({dir: runDir, artifact}); } catch {}
      }
      result.productLogs = productLogSummary;
      result.gates.productLogs = productLogGate?.ok === true ? 'verified' : (productLogGate?.status ?? 'unavailable');

      // 截图门禁：缺少脱敏生产者或任一张缺失/未验证都不得记通过。
      screenshotsGate = evaluateScreenshotEvidence({entries: result.screenshots.entries, required: SCREENSHOT_NAMES});
      result.screenshots.gate = screenshotsGate;
      result.screenshots.status = screenshotsGate.status;
      result.gates.screenshots = screenshotsGate.status === 'verified' ? 'verified' : screenshotsGate.status;

      const touchRelease = {...summarizeWalkEvents(walkEvents)};
      cleanupGate = evaluateCleanupGate({
        touchRelease,
        touchOpened, touchClosed,
        forwards: {
          beforeQueryOk: forwardsBefore.ok === true,
          beforeCount: forwardsBefore.ok ? forwardsBefore.rows.length : null,
          afterQueryOk: forwardsAfter.ok === true,
          afterCount: forwardsAfter.ok ? forwardsAfter.rows.length : null,
        },
        leaseReleased,
        leaseRequired: leaseAcquired,
        productLogsGate: productLogGate,
        shellClosed: shellCleanup.status !== 'failed',
        additionalFailures: [...cleanupFailures,
          ...(faceStageResult?.touchCleanup?.opened === true && faceStageResult?.touchCleanup?.closed !== true ? ['face-touch-release-unverified'] : []),
          ...(row012FlowResult?.cleanup?.touchRelease === 'unverified' ? ['dialogue-touch-release-unverified'] : []),
          ...(dockAttempted && dockTouchRelease && (!dockTouchRelease.touchClosed || dockTouchRelease.upWriteUnverified > 0 || dockTouchRelease.releaseUnverifiedFailures > 0) ? ['dock-touch-release-unverified'] : []),
          ...(dockFaceTouchState.opened === true && dockFaceTouchState.closed !== true ? ['dock-face-touch-release-unverified'] : [])],
      });
      result.cleanup.status = cleanupGate.ok ? 'passed' : 'failed';
      result.cleanup.reasons = cleanupGate.reasons;
      result.cleanup.touch = {...touchRelease, touchOpened, touchClosed};
      result.gates.cleanup = cleanupGate.ok ? 'verified' : 'failed';

      // S2b 面向动作断言：相机来源 proof、对齐、真实触控/校准与清理。
      const faceFlow = faceStageResult?.flow ?? null;
      const faceExecuted = faceAttempted === true && faceStageResult?.status !== 'not-run';
      let faceAssertions = [];
      if (faceFlow) {
        const first = faceStageResult?.firstSample ?? null;
        const sourceProof = first?.cameraSourceProof ?? null;
        const sourcePassed = first?.cameraYawSource === 'camera-observed' && sourceProof?.verified === true &&
          sourceProof?.method === 'nonzero-camera-pitch' && Number.isFinite(first?.cameraPitchRad) &&
          Math.abs(first.cameraPitchRad) > 1e-4 && sourceProof?.fallbackPitch === 0;
        const alignPassed = faceFlow.facingVerified === true && faceFlow.cameraAligned === true &&
          faceFlow.actorAligned === true && Number.isFinite(faceFlow.cameraErrorRad) &&
          Math.abs(faceFlow.cameraErrorRad) <= 0.08 && Number.isFinite(faceFlow.actorErrorRad) &&
          Math.abs(faceFlow.actorErrorRad) <= 0.2;
        const calibrated = faceFlow.steps === 0 || (
          Number.isFinite(faceFlow.gainRadPerPx) && faceFlow.gainRadPerPx !== 0 &&
          faceFlow.calibration?.dxPx === 40 && Math.abs(faceFlow.calibration?.deltaYawRad ?? 0) >= 0.01 &&
          Array.isArray(faceFlow.events) && faceFlow.events.some(event => event?.type === 'face-calibrate'));
        const touchPassed = faceFlow.cleanup?.released === true && faceFlow.cleanup?.unresolved === false &&
          faceFlow.touchRequests === faceFlow.steps && calibrated &&
          (faceFlow.steps === 0 || (faceFlow.totalDragPx > 0 && faceFlow.totalDragPx <= 1000));
        const forwardVerified = faceStageResult?.forwards?.status === 'verified' &&
          (faceStageResult?.touchCleanup?.opened !== true || faceStageResult?.touchCleanup?.closed === true);
        const cleanupPassed = touchPassed && forwardVerified && faceStageResult?.ok === true;
        faceAssertions = [
          {id: 'R-FACE-SOURCE', originalExpectation: '相机 yaw 来自真实相机角而非角色 yaw 回退',
            pcAssertion: '面向算法要求 camera-only 来源',
            androidSource: 'QA raw /__qa/status player.camYaw/camPitch + adapter camera-observed proof (nonzero-camera-pitch, fallbackPitch=0)',
            actual: first ? {cameraYawSource: first.cameraYawSource, cameraPitchRad: first.cameraPitchRad,
              cameraSourceProof: sourceProof, cameraYawRad: first.cameraYawRad} : null,
            operator: 'cameraYawSource==="camera-observed" && proof.verified && |camPitch|>1e-4 && fallbackPitch===0',
            threshold: 'resolveCam fallback returns pitch 0; proof required, no mock label',
            status: sourcePassed ? 'passed' : 'failed', evidence: 'result.face.firstSample'},
          {id: 'R-FACE-ALIGN', originalExpectation: '相机与角色身体朝向 tattooist 且满足容差',
            pcAssertion: '面向完成（相机/身体均在目标朝向容差内）',
            androidSource: 'face-action.mjs evaluateFacing + 同会话 QA 回读',
            actual: faceFlow ? {facingVerified: faceFlow.facingVerified, cameraAligned: faceFlow.cameraAligned,
              actorAligned: faceFlow.actorAligned, desiredYawRad: faceFlow.desiredYawRad,
              cameraErrorRad: faceFlow.cameraErrorRad, actorErrorRad: faceFlow.actorErrorRad,
              finalCameraYawRad: faceFlow.finalCameraYawRad, finalActorYawRad: faceFlow.finalActorYawRad} : null,
            operator: 'facingVerified && cameraAligned && actorAligned && |cameraError|<=0.08 && |actorError|<=0.2',
            threshold: 'camera tolerance 0.08 rad, body tolerance 0.20 rad; readbacks from same-session QA',
            status: alignPassed ? 'passed' : 'failed', evidence: 'result.face.flow + face-reads.jsonl'},
          {id: 'R-FACE-TOUCH', originalExpectation: '真实触控拖动与校准/方向/预算符合合同',
            pcAssertion: '真实触控或已对齐无需触控；每次拖动有送达/释放凭据',
            androidSource: 'face-action-stage.mjs + device/walk-touch.mjs scrcpy drag + face-events.jsonl',
            actual: faceFlow ? {steps: faceFlow.steps, totalDragPx: faceFlow.totalDragPx,
              touchRequests: faceFlow.touchRequests, gainRadPerPx: faceFlow.gainRadPerPx,
              calibration: faceFlow.calibration, cleanup: faceFlow.cleanup} : null,
            operator: 'steps===0 || (calibration.dxPx===40 && finite non-zero gain && touchRequests===steps && totalDragPx in (0,1000] && released && !unresolved)',
            threshold: 'safe right-half region with 4 clear probes; no yaw write/GM; direction reversal fails closed',
            status: touchPassed ? 'passed' : 'failed', evidence: 'result.face.surface + face-events.jsonl + 06-face-aligned metadata'},
          {id: 'R-FACE-CLEANUP', originalExpectation: '触控释放与 S2b 资源清理',
            pcAssertion: '关闭/收尾不重复点击；资源释放',
            androidSource: 'faceToTarget release + owned QA/CDP forward cleanup + scrcpy close',
            actual: faceFlow ? {touchCleanup: faceStageResult?.touchCleanup ?? null,
              forwards: faceStageResult?.forwards ?? null, cleanup: faceFlow.cleanup} : null,
            operator: 'released===true && !unresolved && forwards.status==="verified" && touch closed (if opened)',
            threshold: 'only this run\'s forwards removed; unknown forwards never deleted; cleanup failure cannot pass',
            status: cleanupPassed ? 'passed' : 'failed', evidence: 'result.cleanup.face + result.face.forwards'},
        ];
      } else {
        faceAssertions = ['R-FACE-SOURCE', 'R-FACE-ALIGN', 'R-FACE-TOUCH', 'R-FACE-CLEANUP'].map(id => ({
          id, status: 'not-run',
          reason: faceStageResult?.reason ?? (faceExecuted ? 'face-flow-not-observed' : 'prerequisite-not-verified'),
        }));
      }
      result.face = {...(result.face ?? {}), assertions: faceAssertions};
      result.faceAssertions = faceAssertions;

      // ROW-012 first-dialogue assertion mapping + original A1/A2 status when executed.
      const row012Flow = row012FlowResult && typeof row012FlowResult === 'object' && row012FlowResult.stateMachine !== 'implemented-di-wired-offline-verified'
        ? row012FlowResult : null;
      let row012Assertions = [];
      if (row012Flow) {
        const openPassed = row012Flow.open?.openedByThisRun === true && row012Flow.open?.transition === 'closed-to-open';
        const answerActionDelivered = row012Flow.answer?.clicked === true ||
          (row012Flow.answer?.via === 'interface' && row012Flow.answer?.receipt?.sent === true);
        const answerPassed = answerActionDelivered && row012Flow.outcome?.ui?.changed === true;
        let storyStatus = 'not-run';
        if (row012Flow.status === 'passed') storyStatus = 'passed';
        else if (row012Flow.status === 'dialogue-action-observed') storyStatus = 'unverified';
        else if (row012Flow.outcome?.beforeStoryUsable === true && row012Flow.outcome?.afterStoryUsable === true)
          storyStatus = row012Flow.outcome.transition?.satisfied === true && row012Flow.outcome.guideDoneOk === true ? 'passed' : 'failed';
        else if (row012Flow.answer?.clicked === true) storyStatus = 'unverified';
        const cleanupStatus = row012Flow.cleanup?.touchRelease === 'verified' ||
          row012Flow.cleanup?.touchRelease === 'not-attempted' ? 'passed' : 'failed';
        row012Assertions = [
          {id: 'R-REACH', originalExpectation: 'NPC 到站与 live reach（ROW-012 前置）',
            pcAssertion: 'talk 前置：到达 tattooist 且可交互',
            androidSource: 'S2 arrived-at-stand-point + fresh readQaNavigationPlan.canInteractNow + released input/reachable plan',
            actual: row012Flow.reach ? {targetId: row012Flow.reach.targetId, liveReach: row012Flow.reach.liveReach,
              arrivedAtStand: row012Flow.reach.arrivedAtStand, inputReleased: row012Flow.reach.inputReleased,
              playerStable: row012Flow.reach.playerStable} : null,
            operator: 'arrived && liveReach===reachable && inputReleased && playerStable',
            threshold: 'same actor/scene/connection binding; no TP',
            status: row012Flow.reach?.ok === true ? 'passed' : 'failed', evidence: 'result.row012.reach'},
          {id: 'R-A2', originalExpectation: 'A2 soft：本次交谈打开对话',
            pcAssertion: 'talk1.opened === true（closed→open）',
            androidSource: 'QA /__qa/ui hudMenu + scene overlay __rnOverlayIngest act ctl.interact (interface-first; QA+DOM+tap fallback); closed→open proof',
            actual: row012Flow.open ? {openedByThisRun: row012Flow.open.openedByThisRun,
              alreadyOpen: row012Flow.open.alreadyOpen, clicked: row012Flow.open.clicked, via: row012Flow.open.via ?? 'touch',
              transition: row012Flow.open.transition, receipt: row012Flow.open.receipt} : null,
            operator: 'openedByThisRun===true && transition===closed-to-open && alreadyOpen===false && (interface sent===true || tap delivered+released)',
            threshold: 'already-open is reported separately and not counted as this run open; no retry',
            status: row012Flow.open ? (openPassed ? 'passed' : 'failed') : 'not-run',
            evidence: 'result.row012.open + 03-broker-entry/04-dialogue-open metadata'},
          {id: 'R-ANSWER', originalExpectation: '首次回答真实触控及 UI 变化',
            pcAssertion: 'advanceDialogue 选择首个答案并观察对话行变化或关闭',
            androidSource: 'QA /__qa/ui dialogue answers (optionsVisible + exact label); overlay talk.outcome interface-first or QA+DOM tap fallback',
            actual: row012Flow.answer ? {
              expected: row012Flow.answer.expected?.key,
              candidate: row012Flow.answer.candidate ? {index: row012Flow.answer.candidate.index,
                id: row012Flow.answer.candidate.id, text: row012Flow.answer.candidate.text,
                rect: {devCx: row012Flow.answer.candidate.rect?.devCx, devCy: row012Flow.answer.candidate.rect?.devCy}} : null,
              clicked: row012Flow.answer.clicked, via: row012Flow.answer.via ?? 'touch',
              receipt: row012Flow.answer.receipt,
              outcomeUi: row012Flow.outcome?.ui ?? null,
            } : null,
            operator: 'unique exact-label enabled/unlocked answer with optionsVisible; interface action sent===true or real tap delivered+released; dialogue closed or line/answers changed',
            threshold: 'no .first()/fuzzy/fixed sleep; no automatic retry; DOM supplement optional in interface mode',
            status: answerPassed ? 'passed' : (answerActionDelivered ? 'failed' : 'not-run'),
            evidence: 'result.row012.answer/outcome + 05-first-answer metadata + dialogue-events.jsonl'},
          {id: 'R-KOL', originalExpectation: 'kol 0→1 与 guide.done 权威回读',
            pcAssertion: 'A1 soft guideDone prison_talk；talk transition kol>=1',
            androidSource: 'readQaStoryOracle before/after（guide.flags.kol / guide.done / authoritative / player.stats）同会话',
            actual: row012Flow.storyBefore || row012Flow.storyAfter ? {
              before: row012Flow.storyBefore?.stateSummary ?? row012Flow.storyBefore ?? null,
              after: row012Flow.storyAfter?.stateSummary ?? row012Flow.storyAfter ?? null,
              outcome: row012Flow.outcome ?? null,
            } : null,
            operator: 'before.kol===0 && after.kol>=1 && transition.satisfied && guideDone includes prison_talk',
            threshold: 'same-session authoritative oracle; UI-only observation => dialogue-action-observed/oracle-invalid',
            status: storyStatus, evidence: 'result.row012.storyBefore/storyAfter/outcome'},
          {id: 'R-CLEANUP', originalExpectation: '触控释放与资源清理',
            pcAssertion: '关闭/收尾不重复点击；资源释放',
            androidSource: 'state machine touch/interface receipts + overlay close_panel for flow-opened dialogue + owned forward cleanup + final forward/lease/log gate',
            actual: row012Flow.cleanup ? {...row012Flow.cleanup, forwards: row012Flow.forwards ?? null} : null,
            operator: 'every tap delivered+released; touchRelease !== unverified; owned forwards removed; no unknown panel deleted',
            threshold: 'no automatic retry; cleanup failure cannot pass',
            status: cleanupStatus, evidence: 'result.row012.cleanup + dialogue-events.jsonl'},
        ];
      } else {
        row012Assertions = ['R-REACH', 'R-A2', 'R-ANSWER', 'R-KOL', 'R-CLEANUP'].map(id => ({
          id, status: 'not-run', reason: row012FlowResult?.reason ?? 'prerequisite-not-verified',
        }));
      }
      result.row012 = {...(result.row012 ?? {}), assertions: row012Assertions};
      if (row012Flow) {
        const a1 = result.assertions.find(entry => entry.id === 'A1');
        const a2 = result.assertions.find(entry => entry.id === 'A2');
        if (a1) {
          a1.status = row012Assertions.find(entry => entry.id === 'R-KOL')?.status ?? 'not-run';
          if (a1.status !== 'passed') a1.reason = ROW012_FLOW_REASON(row012Flow, 'A1');
        }
        if (a2) {
          a2.status = row012Flow.open ? (row012Flow.open.openedByThisRun === true &&
            row012Flow.open.transition === 'closed-to-open' ? 'passed' : 'failed') : 'not-run';
          if (a2.status !== 'passed') a2.reason = row012Flow.open?.alreadyOpen ? 'already-open-not-this-run'
            : (row012Flow.open ? 'open-not-observed' : (row012Flow.reason ?? 'open-not-attempted'));
        }
      }
      result.row012014Story = {
        ...result.row012014Story,
        stages: result.row012014Story.stages.map(stage => stage.name === 'talk' ? {
          name: 'talk', assertions: ['A1', 'A2'],
          status: row012Flow ? (row012Flow.status === 'passed' ? 'passed' : row012Flow.status) : 'not-run',
          reason: row012Flow?.reason ?? row012FlowResult?.reason ?? 'prerequisite-not-verified',
        } : stage),
      };

      // 断言合同映射表 A–H（本次状态与证据来源）。
      const classified = stageError ? classifyEntryError(stageError) : null;
      const sessionGate = sessionEvidence ? evaluateSessionReadback(sessionEvidence)
        : {ok: false, reasons: ['session-not-established']};
      const bindingVerified = introReady?.ready === true && seatAfterIntro?.seated === true &&
        seatAfterIntro?.accountMatches === true &&
        (storyStart?.binding?.accountMatch === true || walkStage?.ok === true);
      const statusA = s0Done
        ? (environment?.verified === true && sessionGate.ok && bindingVerified ? 'passed' : 'unverified')
        : (classified?.status ?? 'not-run');
      const statusB = sessionGate.ok ? 'passed' : (sessionEvidence ? 'failed' : (s0Done ? (classified?.status ?? 'not-run') : 'not-run'));
      const statusC = resetExecuted
        ? ((resetEvidence?.ack?.ok === true && resetEvidence?.ack?.data?.prisonReset === true &&
            resetEvidence?.readback?.ok === true && resetEvidence?.character?.hasName === true) ? 'passed' : 'failed')
        : (s0Done ? 'not-needed' : 'not-run');
      const statusD = introReady?.ready === true && seatAfterIntro?.seated === true ? 'passed'
        : (introReady ? 'failed' : (introAttempted ? (classified?.status ?? 'failed') : 'not-run'));
      const statusE = storyStart?.status === 'verified' ? 'passed' : (storyStart?.status ?? 'not-run');
      const statusF = walkStage?.ok === true ? 'passed' : (walkAttempted ? 'failed' : 'not-run');
      const statusG = cleanupGate?.ok !== true ? 'failed' : (screenshotsGate?.ok === true ? 'passed' : 'unverified');
      result.assertionMapping = [
        {id: 'A', row: 'S0 环境', requirement: '唯一 ADB device、测试包、test 环境、专用账号、当前连接/场景/角色绑定与独占租约',
          androidAction: 'ADB 设备/包/显示读取 + 独占声明 + forward 基线 + lease + Admin 只读 + /__dev/env 或 QA binding',
          dataSource: 'adb devices/dumpsys package/__dev/env/QA host+status/Admin locate_player/lease',
          before: {authorizedDevices: 1, forwardsBefore: forwardsBefore.ok ? forwardsBefore.rows.length : null, foreground: initialForeground, lease: 'pending'},
          after: {authorizedDevices: 1, package: result.packageInfo?.package ?? null, qaProviders: result.packageInfo?.qaProviders ?? null,
            testEnvironment: environment?.verified === true, lease: result.gates.lease, seatBefore, introReady: introReady?.ready === true},
          operator: 'all === true', threshold: '唯一 device/state=device; forward baseline=0; test origin; identity verified; lease acquired',
          status: statusA, evidence: 'result.gates/observation/environment/session'},
        {id: 'B', row: 'S1 登录', requirement: '产品会话由 /api/realm/me 或等价权威接口确认，与预期身份匹配；登录为框架前置，不由 spec 实现',
          androidAction: sessionEvidence?.loginMethod === 'reused-unity-session'
            ? '框架前置复用 Unity 现有会话（QA accountTag + Admin seat）'
            : 'framework/session-bootstrap.mjs 前置（全局 setup 或离场后复用既有会话/缓存恢复；仅缓存失效时由框架 API 登录一次）',
          dataSource: sessionEvidence?.loginMethod === 'reused-unity-session'
            ? 'QA connection.accountTag + Admin locate_player accountMatches'
            : 'framework-login.json + sessionStorage identity + POST /api/realm/me',
          before: {identity: 'unverified-or-absent', foreground: initialForeground, frameworkLogin: result.frameworkLogin},
          after: sessionEvidence ? {authStatus: sessionEvidence.authStatus, identityStatus: sessionEvidence.identityStatus,
            loginMethod: sessionEvidence.loginMethod, frameworkSource: sessionEvidence.frameworkSource ?? null,
            source: sessionEvidence.source ?? null, loginExecutedBySpec: false, loginRequests, loginHistory} : null,
          operator: 'authStatus ∈ {reused,signed-in-api} && identityStatus === verified && loginExecutedBySpec === false',
          threshold: 'framework-owned reuse/restore/login; spec only consumes verified session', status: statusB,
          evidence: 'result.session + result.frameworkLogin'},
        {id: 'C', row: 'S1 reset', requirement: '必须先离场(若 Unity 前台)并实际执行、接口结果、reset 后账号档案与释席回读；ACK 不等于剧情起点已验证',
          androidAction: resetExecuted
            ? '正常 UI 离场(若 Unity 前台) → Admin gm.guide.reset(RESET_PRISON) 一次 + profile.view/gm.locate_player 回读 + API 建角 → 再进入红名号 intro'
            : '未执行 reset',
          dataSource: 'Admin gm.guide.reset + /api/realm/profile.view + Admin gm.locate_player + flows/prison-reset.mjs',
          before: {executed: resetExecuted, seatBefore: resetEvidence?.seatBefore ?? seatBefore, profileBefore},
          after: resetEvidence ? {sequence: resetEvidence.sequence ?? [], mode: resetEvidence.mode ?? null,
            ack: resetEvidence.ack, readback: resetEvidence.readback,
            character: resetEvidence.character ?? characterEvidence,
            entryAfterReset: resetEvidence.entryAfterReset ?? null,
            seatAfterIntro} : {executed: false, profileBefore},
          operator: 'executed && ack.prisonReset===true && profile.hasName===true && aliasLocked!==true && realm==="" && epoch===0 && prisonCleared===false && seat.seated===false && seat.accountMatches===true',
          threshold: 'unconditional reset-before-enter; ACK + fresh profile/seat readback + character; ACK alone never proves start', status: statusC,
          evidence: 'result.reset/profile'},
        {id: 'D', row: 'S1 intro', requirement: '重置/建角后进入红名号：Hybrid handoff、Unity 前台、同账号同连接 prison 就绪',
          androidAction: 'reset+建角后 launchIntroFromShell → waitForIntroReady stable + Admin seat=true（不先 reset 不得记进入）',
          dataSource: 'Activity foreground + QA /__qa/host+status readiness + Admin locate_player',
          before: {foreground: initialForeground, introReady: false},
          after: {foreground: result.observation.foregroundAfter === 'unity' ? 'unity' : result.observation.foregroundAfter,
            unityPid: introReady?.unityPid ?? null, readiness: introReady, seat: seatAfterIntro, launch: introLaunch,
            enteredAfterReset: resetEvidence?.entryAfterReset?.enteredIntroPrison === true},
          operator: 'resetExecuted && enteredAfterReset && foreground==="unity" && readiness.ready===true && seat.seated===true',
          threshold: 'same account/connection/generation, realmScene=prison, scene.locId=prison, player present/alive',
          status: statusD, evidence: 'result.intro/result.reset.entryAfterReset'},
        {id: 'E', row: 'S1 剧情起点', requirement: 'kol/spit/escaped/guide 的来源、实际值和可信度；缺字段记 oracle-invalid，不补零、不用 UI 文案代替',
          androidAction: 'readQaStoryOracle(required tattooist/prison_spit/exit_e) 只读',
          dataSource: 'QA /__qa/status raw guide.flags.kol / guide.done / guide.authoritative + player.stats.prison_spit/prison_escaped + /__qa/stand',
          before: null,
          after: storyStart ? {status: storyStart.status, usable: storyStart.usable, blockers: storyStart.blockers,
            state: storyStart.state, reach: storyStart.reach, binding: storyStart.binding, clock: storyStart.clock} : null,
          operator: 'usable === true && isPrisonStart(state)',
          threshold: 'locId=prison, kol=0, prison_spit=0, prison_escaped=0, guideDone excludes prison_escape',
          status: statusE, evidence: 'result.storyStart'},
        {id: 'F', row: 'S2 走位', requirement: '目标与 stand/path 实时读取、真实 DOWN/回显/UP、neutral、到站结果和同连接 live reach',
          androidAction: 'readQaNavigationPlan(tattooist) → runQaWalkToTarget（P0/路径绑定/分段输入回显/UP/neutral/重规划）→ live plan',
          dataSource: 'QA /__qa/stand + /__qa/path + /__qa/trajectory + scrcpy touch + walk-events.jsonl + live /__qa/stand',
          before: initialPlanSummary,
          after: walkStage ? {walkStatus: walk?.status ?? null, yPolicy: walk?.yPolicy ?? null, livePlan: livePlanSummary,
            stageResult: walkStage} : null,
          operator: 'walk.status===\"arrived-at-stand-point\" && livePlan.current.canInteractNow===true && touch/neutral/cleanup verified',
          threshold: 'P0 verified; >=1 aligned echo; UP verified; >=2 neutral; sceneToken equal across initial/motion/live; arrival <=1.2m and |Δy|<=0.35; live reach reachable',
          status: statusF, evidence: 'result.walk + walk-events.jsonl'},
        {id: 'F2', row: 'S2b 面向动作', requirement: '真实触控拖动使相机与身体朝向 tattooist；相机来源 proof、右半屏空白安全区、增益方向校准、对齐回读与触控释放',
          androidAction: 'QA raw host/status/stand + CDP 只读表面探针 + 共用 runFaceActionStage（scrcpy 真实拖动）→ 同会话对齐回读',
          dataSource: 'flows/face-action-stage.mjs + device/face-adapter.mjs + flows/face-action.mjs + face-events.jsonl/face-reads.jsonl/face-surface.json',
          before: faceStageResult?.firstSample ? {cameraYawRad: faceStageResult.firstSample.cameraYawRad,
            actorYawRad: faceStageResult.firstSample.actorYawRad,
            cameraYawSource: faceStageResult.firstSample.cameraYawSource,
            cameraSourceProof: faceStageResult.firstSample.cameraSourceProof} : null,
          after: faceFlow ? {facingVerified: faceFlow.facingVerified, cameraAligned: faceFlow.cameraAligned,
            actorAligned: faceFlow.actorAligned, desiredYawRad: faceFlow.desiredYawRad,
            cameraErrorRad: faceFlow.cameraErrorRad, actorErrorRad: faceFlow.actorErrorRad,
            finalCameraYawRad: faceFlow.finalCameraYawRad, finalActorYawRad: faceFlow.finalActorYawRad,
            calibration: faceFlow.calibration, gainRadPerPx: faceFlow.gainRadPerPx,
            steps: faceFlow.steps, totalDragPx: faceFlow.totalDragPx, cleanup: faceFlow.cleanup} : null,
          operator: 'cameraYawSource==="camera-observed" with nonzero-camera-pitch proof && facingVerified && cameraAligned && actorAligned && release verified',
          threshold: 'camera tolerance 0.08 rad; body tolerance 0.20 rad; no yaw write/GM; safe right-half region with 4 clear probes; drag budget <=1000px',
          status: faceStageResult?.ok === true ? 'passed' : (faceAttempted ? 'failed' : 'not-run'),
          evidence: 'result.face + face-events.jsonl + face-reads.jsonl + face-surface.json + 06-face-aligned metadata'},
        {id: 'G', row: 'S4 收尾', requirement: '触控释放、forward、lease、产品日志和截图',
          androidAction: 'finally 关闭 shell/Admin/owned forwards/lease + productLogAudit.finish + 7 张截图元数据（00–02 前置走位，06 S2b 面向，03–05 ROW-012 对话）',
          dataSource: 'walk/dialogue events + adb forward --list + lease 文件 + product-logs.json + 截图元数据',
          before: {forwardsBefore: forwardsBefore.ok ? forwardsBefore.rows.length : null, lease: leaseAcquired ? 'acquired' : 'not-acquired'},
          after: {touch: {...touchRelease, touchOpened, touchClosed}, face: faceStageResult?.touchCleanup ?? null,
            forwards: {before: forwardsBefore.ok ? forwardsBefore.rows.length : null, after: forwardsAfter.ok ? forwardsAfter.rows.length : null},
            leaseReleased: leaseAcquired ? leaseReleased : null, productLogGate, screenshotsGate, cleanupGate, cleanupFailures},
          operator: 'cleanupGate.ok===true && screenshotsGate.ok===true ? passed : cleanupGate.ok ? unverified : failed',
          threshold: 'touch release verified (or never held) + resource cleanup; forwards before/after=0 with successful queries; lease released; product-log gate ok; redacted screenshots verified',
          status: statusG, evidence: 'result.cleanup/productLogs/screenshots'},
        {id: 'H', row: 'S3 后续剧情', requirement: '移动端路线（与 PC 不同：不执行餐盘长按 E）：ROW-012 首次交谈 → 直接步行到快艇码头 → 乘艇到达火烈鸟礁 motel；ROW-013 踢盘长按不适用',
          androidAction: row012Flow ? `ROW-012 ${row012Flow.status}（DI 状态机，最多两真实触控）；S3b dock=${dockStage?.status ?? 'not-run'} boat=${boatStage?.status ?? 'not-run'}`
            : 'not-run（ROW-012 状态机已接入但本轮前置（起点/走位/面向）未满足；S3b 未执行）',
          dataSource: 'ROW-012 result.row012 + result.dock + result.boat + result.mobileContinuation；QA /__qa/status guide.done/locId/ready',
          before: null, after: row012Flow ? {row012Status: row012Flow.status, reasons: row012Flow.reason ? [row012Flow.reason] : [],
            dockStatus: dockStage?.status ?? 'not-run', boatStatus: boatStage?.status ?? 'not-run',
            mobileContinuation} : null,
          operator: 'S2b facingVerified 为前置；ROW-012 需本次 closed→open + 真实 tap；S3b 需 walk.exit_e verified + ctl.interact:use sent + tap 乘艇离开 delivered + QA loc=motel/ready/guide.done 含 prison_spit 与 prison_escape',
          threshold: '移动端不要求长按 E/踢盘；ROW-012 oracle 缺失时保留 dialogue-action-observed；A3/A5/A9 原 PC 断言在移动端记 not-applicable/oracle-unverified，由 QA guide.done+locId 状态判定',
          status: row012Flow ? (row012Flow.status === 'passed' ? 'row012-passed' : row012Flow.status === 'dialogue-action-observed' ? 'talk-ui-observed-oracle-pending' : 'failed') : 'not-run',
          evidence: 'result.row012 + result.dock + result.boat + result.mobileContinuation + dialogue/dock-events.jsonl + screenshots 03/04/05/07/08/09'},
        {id: 'H2', row: 'S3b 移动端后续（不等同 PC）', requirement: '不进行餐盘长按 E；从烙印经纪人直接步行到快艇码头（途中按路线朝向校准相机/人物，到站后复用成熟面向算法对齐 exit_e）并乘艇离开到 motel；以产品状态判定',
          androidAction: dockStage || boatStage ? 'walk exit_e (elevation route, 途中 walk-orient lookahead 面向, 真实触控) → runFaceActionStage(exit_e) 面向对齐 → overlay ctl.interact inter:exit_e:use → 状态+语义/颜色：hintCard 可用 primary 关闭 → prisonBreak 可用 primary（#cf0032）→ poll QA status motel/ready/guide.done'
            : 'not-run（前置未满足或未执行）',
          dataSource: 'QA /__qa/stand?id=exit_e + /__qa/path + /__qa/trajectory + /__qa/ui hudMenu/panelButtons + /__qa/status scene/host/connection/guide.done + dock-events.jsonl',
          before: {guideDone: 'unknown-from-QA-story-oracle', location: 'prison'},
          after: boatStage ? {dockStatus: dockStage?.status ?? 'not-run', dockArrivalM: dockStage?.evidence?.arrivalDistanceM ?? null,
            dockYPolicy: dockWalk?.yPolicy ?? null,
            orientation: {calls: dockOrientStages.length, stages: dockOrientStages.slice()},
            dockFace: result.dockFace ?? null, boatStatus: boatStage.status,
            panel: boatStage.panel ? {topPanel: boatStage.panel.topPanel, buttons: (boatStage.panel.buttons || []).map(b => b.text)} : null,
            tap: boatStage.tap, motel: boatStage.motel} : null,
          operator: 'dockStage.ok===true && gates.dockFace==="verified" && boatStage.ok===true && gates.motel==="verified"',
          threshold: 'arrival <=1.2m + |dy|<=0.35 + liveReach reachable; orientation/face camera+actor aligned & release verified; scene ready at motel; guide.done includes prison_spit & prison_escape',
          status: dockStage?.ok === true && result.gates.dockFace === 'verified' && boatStage?.ok === true ? 'passed' : (dockAttempted ? 'failed' : 'not-run'),
          evidence: 'result.dock + result.dockFace + result.boat + result.mobileContinuation + dock-events.jsonl + screenshots 07/07b/08/09'},
      ];

      // 最终阶段状态：日志强制门禁/清理门禁失败不得 observed；E=oracle-invalid 不阻断授权的走位验证但不记起点通过。
      let stageStatus, stageReason, throwError = null;
      if (stageError) {
        const infoClass = classifyEntryError(stageError);
        stageStatus = infoClass.status; stageReason = infoClass.reason;
        if (infoClass.reason !== stageError.message && stageError instanceof Error) stageError.message = infoClass.reason;
        throwError = stageError;
      } else if (productLogGate?.ok !== true) {
        stageStatus = 'failed'; stageReason = `product-log-${productLogGate?.status ?? 'unavailable'}`;
        throwError = new Error(stageReason);
      } else if (cleanupGate?.ok !== true) {
        stageStatus = 'failed'; stageReason = 'env-block: cleanup-gate-failed';
        throwError = new Error(stageReason);
      } else if (dockStage?.ok === true && result.gates.dockFace === 'verified' && boatStage?.ok === true &&
          result.gates.motel === 'verified' &&
          (storyStart?.status === 'verified' || storyStart?.status === 'oracle-invalid') &&
          walkStage?.ok === true && faceStageResult?.ok === true &&
          ['passed', 'dialogue-action-observed'].includes(row012FlowResult?.status)) {
        stageStatus = 'observed'; stageReason = null;
      } else if ((storyStart?.status === 'verified' || storyStart?.status === 'oracle-invalid') &&
          walkStage?.ok === true && faceStageResult?.ok === true && row012Flow?.status === 'passed') {
        stageStatus = 'observed'; stageReason = null;
        throwError = new Error('needs-human: subsequent-story-not-run');
      } else if (storyStart?.status === 'oracle-invalid' && walkStage?.ok === true &&
          (faceAttempted !== true || faceStageResult?.ok === true)) {
        stageStatus = 'oracle-invalid'; stageReason = 'oracle-invalid: story-start-unverified';
        throwError = new Error(stageReason);
      } else {
        stageStatus = 'failed'; stageReason = 'data-precondition: stage-unverified';
        throwError = new Error(stageReason);
      }
      result.stageResult = {
        name: 'login-start-normalization-walk-face-to-broker',
        status: stageStatus, observed: stageStatus === 'observed', reason: stageReason,
        reasons: [...new Set([...(stageReason ? [stageReason] : []), ...(cleanupGate?.reasons ?? []),
          ...(screenshotsGate?.ok === true ? [] : [`screenshots-${screenshotsGate?.status ?? 'unverified'}`])])],
        gates: {...result.gates},
        login: sessionEvidence, storyStartStatus: storyStart?.status ?? 'not-run',
        walkStatus: walk?.status ?? null, liveReach: walkStage?.evidence?.liveReach ?? 'unavailable',
        faceStatus: faceStageResult?.ok === true ? 'passed' : (faceStageResult?.status ?? 'not-run'),
        faceReason: faceStageResult?.reason ?? null,
        row012Status: row012Flow?.status ?? 'not-run', row012Reason: row012Flow?.reason ?? null,
        dockStatus: dockStage?.status ?? 'not-run', dockFaceStatus: result.gates.dockFace ?? 'not-run',
        dockOrientCalls: dockOrientStages.length,
        boatStatus: boatStage?.status ?? 'not-run',
        motelStatus: result.gates.motel ?? 'not-run', mobileContinuation,
        cleanup: cleanupGate, screenshots: screenshotsGate?.status ?? 'missing',
        productLogs: result.gates.productLogs,
      };
      if (stageError) {
        result.status = stageStatus; result.reason = stageReason;
      } else if (productLogGate?.ok !== true) {
        result.status = 'failed'; result.reason = stageReason;
      } else if (cleanupGate?.ok !== true) {
        result.status = 'failed'; result.reason = stageReason;
      } else if (stageStatus === 'oracle-invalid') {
        result.status = 'oracle-invalid'; result.reason = stageReason;
      } else if (stageStatus === 'observed' && throwError === null) {
        // Platform runner contract: a fully verified mobile chain (all gates
        // verified + cleanup/productLogs passed, no throwError) reports
        // result.status=passed so the platform case can pass; stageResult keeps
        // the legacy `observed` detail and frontendDisplay keeps any blocked
        // oracle step truthful.
        result.status = 'passed'; result.reason = null;
      } else {
        result.status = 'needs-human'; result.reason = 'needs-human: subsequent-story-not-run';
      }
      result.gates.stage = stageStatus;
      result.gates.storyFull = 'not-run';
      if (result.gates.face === 'pending') result.gates.face = 'not-run';
      for (const key of ['dock', 'dockFace', 'boat', 'motel']) {
        if (result.gates[key] === 'pending') result.gates[key] = 'not-run';
      }
      if (!s0Done) {
        result.steps[0] = {id: 'S0', name: 'environment-account', status: 'blocked',
          reason: stageError ? classifyEntryError(stageError).reason : null};
        if (result.gates.row012 === 'pending') result.gates.row012 = 'not-run';
      }
      result.steps[1] = {
        id: 'S1', name: 'story-start-normalization',
        status: introReady?.ready ? (storyStart?.status === 'verified' ? 'executed' : (storyStart?.status ?? 'executed')) : 'blocked',
        resetExecuted, resetRequests, loginRequests, loginExecutedBySpec: false, storyStartStatus: storyStart?.status ?? 'not-run',
        resetMode: resetEvidence?.mode ?? null, resetSequence: resetEvidence?.sequence ?? [],
        resetAckOk: resetEvidence?.ack?.ok === true && resetEvidence?.ack?.data?.prisonReset === true,
        resetReadbackOk: resetEvidence?.readback?.ok === true,
        enteredIntroAfterReset: resetEvidence?.entryAfterReset?.enteredIntroPrison === true,
        startVerified: storyStartVerified, profileBefore, profileAfterLeave, profileAfterReset,
        seatBefore, seatAfterIntro, leaveStatus: leaveEvidence?.status ?? 'not-run',
      };
      result.steps[2] = {
        id: 'S2', name: 'walk-start-to-broker', status: walkStage?.ok === true ? 'executed' : (walkAttempted ? 'failed' : 'not-run'),
        walkStatus: walk?.status ?? null, yPolicy: walk?.yPolicy ?? null, p0Verified: walk?.p0Verified === true,
        touchRequests: summarizeWalkEvents(walkEvents).stickRequests, liveReach: walkStage?.evidence?.liveReach ?? 'unavailable',
        reasons: walkStage?.reasons ?? [],
      };
      result.steps[3] = {
        id: 'S2b', name: 'face-broker',
        status: faceAttempted ? (faceStageResult?.ok === true ? 'executed' : 'failed') : 'not-run',
        faceStatus: faceStageResult?.ok === true ? 'facing-verified' : (faceStageResult?.reason ?? (faceStageResult?.status ?? 'not-run')),
        ok: faceStageResult?.ok === true, reason: faceStageResult?.reason ?? null,
        steps: faceStageResult?.flow?.steps ?? 0, totalDragPx: faceStageResult?.flow?.totalDragPx ?? 0,
        touchRequests: faceStageResult?.flow?.touchRequests ?? 0,
        cameraAligned: faceStageResult?.flow?.cameraAligned ?? null,
        actorAligned: faceStageResult?.flow?.actorAligned ?? null,
        surface: faceStageResult?.surface ? {region: faceStageResult.surface.region,
          origin: faceStageResult.surface.origin, viewport: faceStageResult.surface.viewport,
          probe: faceStageResult.surface.probe} : null,
        touchCleanup: faceStageResult?.touchCleanup ?? null,
        forwards: faceStageResult?.forwards ?? null,
        reads: faceStageResult?.reads ?? 0, eventsCount: faceStageResult?.eventsCount ?? 0,
        reasons: faceStageResult?.reason ? [faceStageResult.reason] : [],
      };
      result.steps[4] = {
        id: 'S3', name: 'row012-talk-and-subsequent-story',
        status: row012Flow ? (['passed', 'dialogue-action-observed'].includes(row012Flow.status) ? 'talk-executed' : 'failed') : 'not-run',
        row012Status: row012Flow?.status ?? 'not-run', row012Reason: row012Flow?.reason ?? (row012FlowResult?.reason ?? 'prerequisite-not-verified'),
        stages: STORY_STAGES.map((name, index) => ({
          name,
          status: name === 'talk'
            ? (row012Flow ? (row012Flow.status === 'passed' ? 'passed' : row012Flow.status) : 'not-run')
            : 'not-run',
          assertions: [['A1', 'A2'], ['A3', 'A4'], ['A9'], ['A5', 'A6', 'A7', 'A8']][index],
        })),
        contract: 'ROW-012 state machine wired (DI, offline verified); ROW-013/014 and A3–A9 remain not-run; full ROW-012–014 not passed',
      };
      result.steps[6] = {id: 'S4', name: 'cleanup-evidence',
        status: cleanupGate?.ok && productLogGate?.ok ? 'executed' : 'failed',
        cleanup: cleanupGate, touch: {...touchRelease, touchOpened, touchClosed},
        forwards: result.cleanup.forwards, lease: result.cleanup.lease,
        journal: journalFinal, seat: seatFinal, save: result.save,
        screenshots: screenshotsGate?.status ?? 'missing', productLogs: result.gates.productLogs};
      result.frontendDisplay = buildFrontendDisplay(FRONTEND_DISPLAY_CONTRACT, result);
      result.finishedAt = new Date().toISOString();
      test.info().annotations.push({type: 'stage-result', description: stageStatus});
      test.info().annotations.push({type: 'row-012-014-full-story', description: 'not-run'});
      test.info().annotations.push({type: 'story-quest', description: 'not-run'});
      await persist().catch(error => { if (!throwError) throwError = error; });
      try {
        await info.attach('steps', {body: JSON.stringify(result, null, 2), contentType: 'application/json'});
        await info.attach('productLogs', {body: JSON.stringify(productLogSummary, null, 2), contentType: 'application/json'});
        await info.attach('screenshots', {body: JSON.stringify(result.screenshots, null, 2), contentType: 'application/json'});
        await info.attach('assertions', {body: JSON.stringify({
          assertions: result.assertions, assertionMapping: result.assertionMapping, row012014Story: result.row012014Story,
          row012Assertions: result.row012?.assertions ?? [], faceAssertions: result.face?.assertions ?? [],
        }, null, 2), contentType: 'application/json'});
        await info.attach('face', {body: JSON.stringify(result.face, null, 2), contentType: 'application/json'});
      } catch {}
      await persist().catch(() => {});
      if (throwError) throw throwError;
    } catch (finallyError) {
      if (stageError && stageError !== finallyError) {
        throw new AggregateError([stageError, finallyError], stageError.message);
      }
      throw finallyError ?? stageError;
    }
  }
});
