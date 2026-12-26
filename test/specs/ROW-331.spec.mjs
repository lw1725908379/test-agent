/**
 * ROW-331 RN-1127-0552~0554｜用恢复码在新浏览器恢复成功 / 恢复后账号背包现金进度核对 / 结束旧窗口后恢复
 * 一句话目的（按当前产品源码/实测口径，非旧 CSV「恢复成功」预期）：在独立新浏览器上下文真实执行恢复码入口与
 * 本地存档状态核对：① realm 构建 /online/ 无 rt_ 恢复码入口；② legacy ?online&backend=local 的 onboard 恢复码区
 * 真实可达，输入格式不符的恢复码后产品给出 client-format-error 且不覆写本地凭据；③ 恢复前后 robrun.online.*
 * 存储完全一致；④ 正常关闭旧窗口后新的隔离上下文不继承任何会话，恢复码入口仍真实可达。
 *
 * 为什么改口径（产品源码 + 部署态实测，2026-12-19）：
 * - 云 realm 构建 `/online/` → `/game/` → startRealmClient；未登录显示 realm-sign-in-form，realmIdentity 建角页
 *   `recoveryVisible:!realmIdentity&&…`=false、`recoveryLinkText`=null（ui/panels/servers.ts:689-742）；rn-test 网关
 *   未部署 /online/ 路由（实测落地 portal），身份由 `redname.realm.session` 账密会话续档（net/realmSession.ts:12）。
 * - rt_ 恢复码仅 legacy non-realm online 内部产生：`net/host.ts:1863-1866 mintToken`（rt_+16 字节 hex），
 *   `net/host.ts:2121 token=acct?.token??this.mintToken()`，`main.ts:1234-1417` 连 legacy `/game-ws` 房间；
 *   rn-test TAPISIX 网关 `/game-ws` 与 `/game-ws/matchmake/...` 均 404，部署态不承载 legacy 房间服务；
 *   redname-server 无 rt_/恢复码接口，产品无 GM/Admin 动作可铸造有效恢复码或伪造第二窗口在线角色。
 * - 恢复码格式校验：`ui-shared/onlineSession.ts:11,42-44`（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i）、
 *   `ui/panels/servers.ts:663-675 submitRecover`（格式不符 setRecoveryError 后 return，不关面板/不提交/不写存储）、
 *   `ui-components/web/launch/profile-onboard-view/index.ts:163-195`（[data-section=recovery] input/err[role=alert]/按钮）；
 *   `ui-shared/onlineSession.ts:98-114 recordOnlineConnected`（recovering&&!resumed 不覆写本地 token/name）、
 *   `main.ts:1413-1416` recovering&&!inst.resumed → toast「恢复失败：恢复码无效或角色在线」+ allowOverwriteLocal=false。
 * - 入口可达性：legacy URL 必须带 desktop=1&pcUi=pc（player.ts:13,19-21 关闭 online-viewport iframe 包裹；
 *   pcUiScheme.ts:6,81-83 桌面默认 mobile 方案）；已修 g5-dev-g5-21.mjs#legacyOnlineUrl。
 * 三行旧 CSV 的「真实有效 rt_ 恢复码 + 第二真人窗口恢复成功」在当前部署态无产品/GM 接口可构造，按源码与实测
 * 记 `executed`（不伪造恢复码、不伪造恢复成功、不 test.skip、不改产品、不判产品 bug），差异写 legacyCsvDiff。
 *
 * 设计原则：单 test / 一次前置；test.use({scene:false})；全部隔离 incognito context（新浏览器 = 新 context），
 * 不触碰 lane 页登录态；无 GM（产品无可用 GM/接口构造 rt_ 码）；零 skip、零 data-precondition、零 needs-human；
 * 结果落盘 result.json 增量中文 steps/shots；不打印、不落盘任何 token/恢复码原文（只记脱敏 shape/长度）。
 *
 * 业务流：
 *   S0 realm 入口探测（隔离 context）：openIsolatedGame(onlinePathUrl()) → waitEntryScreen → readRecoveryUi →
 *      截 00-realm-entry.png → 关闭；断言无恢复码入口
 *   S1 新浏览器恢复码入口（隔离 context）：openLegacyRecoveryUi(browser)（主菜单点出发→onboard→点恢复码链接）→
 *      readOnlineSlotStorage 基线 → 截 01-legacy-recovery-ui.png
 *   S2 0552 新浏览器恢复码入口校验：fillRecoveryInputAndSubmit（格式不符字符串）→ classifyInvalidAttempt →
 *      截 02-new-browser-recovery.png；记 executed + 实测分类/存储/进入游戏状态
 *   S3 0553 恢复后本地身份/进度核对：readOnlineSlotStorage + compareStorage（基线 vs 尝试后）→ 记 executed
 *   S4 0554 结束旧窗口后恢复：closeIsolated 真实关闭旧 context → 新隔离 context 重新打开恢复码入口 →
 *      readOnlineSlotStorage + compareStorage（旧窗口 vs 新窗口）→ 截 03-after-old-window.png → 记 executed
 *   S5 源码事实/第二账号能力/limitations 记录（只读）
 *   Z finally：关闭全部隔离 context；lane 页只读截 99-restored.png → readSoloState → attach/result
 *
 * 前置 / 失败归因（零 skip；任何入口/交互未达即硬断言失败并保留截图）：
 *   - scene：隔离 context 打开 realm/legacy 入口失败（记录 stage/reason；不把缺失当通过）
 *   - input：主菜单出发/恢复码链接/输入框/按钮未命中或 fill 未生效
 *   - state：产品无可用 GM/Admin/产品接口铸造真实 rt_ 恢复码与旧窗口在线角色（已按源码记录，行记 executed）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-realm-entry.png、01-legacy-recovery-ui.png、02-new-browser-recovery.png、03-after-old-window.png、99-restored.png
 *
 * 断言顺序：S0–S5 真实执行并落盘 → finally 收尾/截图 → A1–A16 硬断言（入口状态/分类/存储守恒/三行 executed/
 *   零 skip/证据完整性/截图清单/口径记录）。
 * 预期耗时：2–5 分钟（realm 入口 3–40s；两轮 legacy 入口各 15–60s；恢复码提交轮询 ≤4s；test.setTimeout 420s）。
 * 资源预算：仅隔离 incognito context（每个探测独立，结束关闭）；不切离线、不连共享房、不重建角色、不伪造恢复码；
 *   lane 页仅收尾只读截图。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { readSecondAccountCapability } from "../flows/g5-dev-g5-15.mjs";
import { openIsolatedGame } from "../flows/b02-dev-b02-01.mjs";
import {
  onlinePathUrl, readEntryScreen, waitEntryScreen, readRecoveryUi, openLegacyRecoveryUi,
  compareStorage, recoverySourceFacts, closeIsolated,
} from "../flows/g5-dev-g5-21.mjs";
import { fillRecoveryInputAndSubmit, classifyInvalidAttempt, readOnlineSlotStorage } from "../flows/g5-dev-g5-22.mjs";

const CASE_ID = "ROW-331";
const ROW_0552 = "RN-1127-0552";
const ROW_0553 = "RN-1127-0553";
const ROW_0554 = "RN-1127-0554";
const CASE_IDS = [ROW_0552, ROW_0553, ROW_0554];
const SHOT_NAMES = [
  "00-realm-entry.png", "01-legacy-recovery-ui.png", "02-new-browser-recovery.png",
  "03-after-old-window.png", "99-restored.png",
];
const INVALID_SHAPE_TOKEN = "rt_invalid_format";

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-21", caseId: CASE_ID, rows: {}, probe: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0552 旧 CSV「新浏览器打开 /online/ → 点已有联机角色？使用存档恢复码登录 → 粘贴恢复码 → 恢复成功并进入游戏」与当前产品冲突：realm 构建 /online/ 由 redname-site 302 到 /game/（rn-test 网关未部署该路由、实测落地 portal），未登录显示 realm-sign-in-form，realmIdentity 建角页 recoveryVisible=false/recoveryLinkText=null（ui/panels/servers.ts:689-742）；恢复码输入仅 legacy non-realm online（main.ts:1197-1230、servers.ts:663-675）。按源码与实测把 0552 改为「新浏览器恢复码入口 + 客户端格式校验 + 本地凭据守恒」真实执行。",
    "RN-1127-0553 旧 CSV「恢复后角色 ID/背包/现金/教程进度与恢复前一致」依赖 legacy 房间档案（host.ts:2050-2160 acct.token===reqToken→resumed）与本地 robrun.online.* 续档（onlineSession.ts:98-114、main.ts:1413 allowOverwriteLocal=!recovering||inst.resumed）；当前 realm 身份/进度由服务端账密会话与州服档案权威保存（net/realmSession.ts:12、net/realmClient.ts），客户端不保存背包/现金/教程进度快照。按源码核对恢复前后 robrun.online.* 键与摘要完全一致，不伪造角色快照。",
    "RN-1127-0554 旧 CSV「旧窗口在线角色 → 正常关闭旧窗口 → 新浏览器恢复成功」需真实有效 rt_ 恢复码与 legacy 房间在线席位（host.ts:2075-2076 recoverOnly/holds→recoveryRejected；main.ts:1413-1416 恢复失败 toast）；rt_ 码仅 legacy host mintToken 铸造（net/host.ts:1863-1866,2121），rn-test 网关 /game-ws 404、redname-server 无 rt_/恢复码接口、无 GM/Admin 动作可构造 → 按源码记 executed：真实关闭旧 context、新隔离 context 不继承会话且恢复码入口仍可达，不伪造恢复成功。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0552~0554｜用恢复码在新浏览器恢复成功 / 恢复后账号背包现金进度核对 / 结束旧窗口后恢复",
      module: "存档与联机", wi: "DEV-G5-21",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  name = humanStepName(name);
  message = humanStepMessage(message);
  steps.push({ name, status, message, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${name} | ${message}`);
  saveResult(testInfo);
};
const markExecuted = (testInfo, id, observed) => {
  summary.rows[id] = { status: "executed", ...observed };
  addStep(testInfo, `${id} 行执行`, observed?.ok === true ? "passed" : "failed",
    `按当前产品源码/实测口径真实执行（${observed?.ok === true ? "校验通过" : "校验未通过"}）`);
};
const shot = async (page, testInfo, name, label) => {
  if (!page || page.isClosed()) return { name, label, path: null, size: 0 };
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(220);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-331｜恢复码跨浏览器恢复与进度核对（当前 realm 构建口径，零 skip）", () => {
  test("RN-1127-0552~0554｜用恢复码在新浏览器恢复成功 / 恢复后账号背包现金进度核对 / 结束旧窗口后恢复", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const { browser, page } = game;
    saveResult(testInfo);
    const capability = readSecondAccountCapability();
    let realmCtx = null;
    let legacyCtx = null;
    let legacyPage = null;
    let legacyOk = false;
    let storageBefore = null;
    let storageAfter = null;
    let attempt = null;
    let classification = null;
    let oldWindowClosed = false;
    let freshUiOk = false;
    let freshStorage = null;
    let inherited = null;

    try {
      await test.step("S0 隔离 context 打开 realm /online/ 入口（只读探测）", async () => {
        const url = onlinePathUrl();
        const iso = await openIsolatedGame(browser, { url, timeoutMs: 45_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), context: null, page: null }));
        if (!iso.ok || !iso.page) {
          summary.observed.realm = { ran: false, url, stage: "open", reason: iso.reason ?? "open-failed" };
          addStep(testInfo, "S0 realm 入口探测", "failed", `隔离 context 打开 /online/ 失败：${iso.reason ?? "open-failed"}`);
          return;
        }
        realmCtx = iso.context;
        const wait = await waitEntryScreen(iso.page, { timeoutMs: 60_000, accept: (s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind)), label: "g5-21-realm-entry" });
        const st = wait.state ?? (await readEntryScreen(iso.page).catch(() => null));
        const ui = await readRecoveryUi(iso.page);
        summary.observed.realm = {
          ran: true, ok: wait.ok === true, url,
          screenKind: st?.screenKind ?? null,
          hrefPath: st?.pathname ?? null, hrefSearch: st?.search ?? null,
          signInVisible: ui.signInVisible === true,
          onboardVisible: ui.onboard?.viewVisible === true,
          recoveryVisible: ui.recovery?.visible === true,
          recoveryPresent: ui.recovery?.present === true,
          linkPresent: ui.link?.present === true, linkVisible: ui.link?.visible === true,
          fatalText: st?.fatalText ?? "", bodyText: (st?.bodyText ?? "").slice(0, 120),
          waitReason: wait.reason ?? null,
        };
        await shot(iso.page, testInfo, "00-realm-entry.png", "隔离 context 打开 /online/（realm 构建入口）：无 rt_ 恢复码入口");
        addStep(testInfo, "S0 realm 入口探测", "passed",
          `屏幕=${summary.observed.realm.screenKind} 登录框=${summary.observed.realm.signInVisible} 建角页=${summary.observed.realm.onboardVisible} 恢复码区可见=${summary.observed.realm.recoveryVisible} 链接可见=${summary.observed.realm.linkVisible} 错误=「${summary.observed.realm.fatalText}」`);
        await closeIsolated(realmCtx).catch(() => undefined);
        realmCtx = null;
      });

      await test.step("S1 新浏览器隔离 context 打开 legacy 恢复码入口并读取存储基线", async () => {
        const leg = await openLegacyRecoveryUi(browser, { timeoutMs: 45_000 }).catch((e) => ({ ok: false, stage: "throw", reason: String(e?.message ?? e).slice(0, 160), context: null, page: null, steps: [] }));
        legacyCtx = leg.context ?? null;
        legacyPage = leg.page ?? null;
        legacyOk = leg.ok === true;
        summary.observed.legacy = {
          ran: Boolean(leg.page), ok: legacyOk, stage: leg.stage ?? "unknown", reason: leg.reason ?? null, url: leg.url ?? null,
          phases: leg.steps ?? [],
          ui: leg.ui ? {
            linkText: leg.ui.link?.text ?? "", recoveryVisible: leg.ui.recovery?.visible === true,
            inputPresent: leg.ui.input?.present === true, placeholder: leg.ui.input?.placeholder ?? "",
            buttonText: leg.ui.button?.text ?? "", panelOpen: leg.ui.panelOpen === true,
          } : null,
        };
        if (legacyPage) {
          storageBefore = await readOnlineSlotStorage(legacyPage);
          await shot(legacyPage, testInfo, "01-legacy-recovery-ui.png", "新浏览器 legacy 建角页恢复码区（存档恢复码输入 + 恢复存档并进入）");
        }
        addStep(testInfo, "S1 新浏览器恢复码入口", legacyOk ? "passed" : "failed",
          `恢复区可见=${summary.observed.legacy.ui?.recoveryVisible === true} 输入存在=${summary.observed.legacy.ui?.inputPresent === true} 占位=「${summary.observed.legacy.ui?.placeholder ?? ""}」 按钮=「${summary.observed.legacy.ui?.buttonText ?? ""}」 恢复码链接=「${summary.observed.legacy.ui?.linkText ?? ""}」 阶段=${summary.observed.legacy.stage} 原因=${summary.observed.legacy.reason ?? "无"} 本地凭据键=${(storageBefore?.localKeys ?? []).join("/") || "无"}`);
      });

      await test.step("S2 RN-1127-0552 新浏览器恢复码入口与格式校验真实执行", async () => {
        if (!legacyOk || !legacyPage) return;
        attempt = await fillRecoveryInputAndSubmit(legacyPage, INVALID_SHAPE_TOKEN, { waitMs: 4_000, pollMs: 150, label: "g5-21-new-browser-recovery" }).catch((e) => ({ ok: false, filled: false, clicked: false, errorText: "", reason: String(e?.message ?? e).slice(0, 160) }));
        classification = classifyInvalidAttempt(attempt);
        await shot(legacyPage, testInfo, "02-new-browser-recovery.png", "新浏览器恢复码提交后的恢复码区与客户端格式校验现场");
        const ok = Boolean(attempt.filled === true && attempt.clicked === true
          && classification.kind === "client-format-error" && classification.localStorageUnchanged === true
          && classification.recoveryStillVisible === true && classification.enteredGame === false);
        markExecuted(testInfo, ROW_0552, {
          ok, kind: classification.kind, filled: attempt.filled === true, clicked: attempt.clicked === true,
          localStorageUnchanged: classification.localStorageUnchanged === true,
          recoveryStillVisible: classification.recoveryStillVisible === true,
          enteredGame: classification.enteredGame === true, screenKind: attempt.screenKind ?? null,
          tokenMask: attempt.tokenMask ?? null,
          errorText: classification.errorText, storageKeysBefore: (attempt.storageBefore?.localKeys ?? []),
          storageKeysAfter: (attempt.storageAfter?.localKeys ?? []),
        });
        addStep(testInfo, "S2 新浏览器恢复码提交", ok ? "passed" : "failed",
          `填写成功=${attempt.filled === true} 点击成功=${attempt.clicked === true} 分类=${classification.kind} 错误区=「${classification.errorText}」 恢复区仍在=${classification.recoveryStillVisible} 未进入游戏=${!classification.enteredGame} 本地存储未覆盖=${classification.localStorageUnchanged}`);
      });

      await test.step("S3 RN-1127-0553 恢复后本地身份/进度存储核对", async () => {
        if (!legacyPage) return;
        storageAfter = await readOnlineSlotStorage(legacyPage);
        const cmp = compareStorage(storageBefore, storageAfter);
        summary.observed.storage = { same: cmp.same === true, diffs: cmp.diffs, localKeys: cmp.localKeysAfter, sessionKeys: cmp.sessionKeysAfter };
        const ok = Boolean(cmp.same === true && storageAfter.hasLocalToken === false
          && storageAfter.hasLocalName === false && storageAfter.hasSessionRecover === false);
        markExecuted(testInfo, ROW_0553, {
          ok, same: cmp.same === true, localSame: cmp.localSame === true, sessionSame: cmp.sessionSame === true,
          diffs: cmp.diffs, localKeys: cmp.localKeysAfter, sessionKeys: cmp.sessionKeysAfter,
          hasLocalToken: storageAfter.hasLocalToken === true, hasLocalName: storageAfter.hasLocalName === true,
          hasSessionRecover: storageAfter.hasSessionRecover === true,
          note: "realm 身份/背包/现金/教程进度由服务端州服档案权威保存；客户端 robrun.online.* 无进度快照且不因恢复码尝试被覆写",
        });
        addStep(testInfo, "S3 恢复后本地存档核对", ok ? "passed" : "failed",
          `存储一致=${cmp.same === true} 本地键一致=${cmp.localSame === true} 会话键一致=${cmp.sessionSame === true} 差异=${cmp.diffs.length} 项 本地凭据键=${(cmp.localKeysAfter ?? []).join("/") || "无"}`);
      });

      await test.step("S4 RN-1127-0554 结束旧窗口后在新浏览器重新打开恢复码入口", async () => {
        if (legacyCtx) {
          await closeIsolated(legacyCtx).catch(() => undefined);
          legacyCtx = null;
          oldWindowClosed = true;
        }
        const leg2 = await openLegacyRecoveryUi(browser, { timeoutMs: 45_000 }).catch((e) => ({ ok: false, stage: "throw", reason: String(e?.message ?? e).slice(0, 160), context: null, page: null, steps: [] }));
        legacyCtx = leg2.context ?? null;
        const freshPage = leg2.page ?? null;
        freshUiOk = leg2.ok === true;
        summary.observed.afterOldWindow = {
          oldWindowClosed, freshUiOk, stage: leg2.stage ?? "unknown", reason: leg2.reason ?? null,
          recoveryVisible: leg2.ui?.recovery?.visible === true, inputPresent: leg2.ui?.input?.present === true,
          buttonText: leg2.ui?.button?.text ?? "", phases: leg2.steps ?? [],
        };
        if (freshPage) {
          freshStorage = await readOnlineSlotStorage(freshPage);
          await shot(freshPage, testInfo, "03-after-old-window.png", "正常关闭旧窗口后新隔离 context 的恢复码入口（无会话继承）");
        }
        if (storageAfter && freshStorage) inherited = compareStorage(storageAfter, { local: freshStorage.local, session: freshStorage.session });
        const ok = Boolean(oldWindowClosed && freshUiOk && freshStorage?.hasLocalToken === false
          && freshStorage?.hasSessionRecover === false && inherited?.same === true);
        markExecuted(testInfo, ROW_0554, {
          ok, oldWindowClosed, freshUiOk, freshRecoveryVisible: summary.observed.afterOldWindow.recoveryVisible,
          freshInputPresent: summary.observed.afterOldWindow.inputPresent,
          hasLocalToken: freshStorage?.hasLocalToken === true, hasSessionRecover: freshStorage?.hasSessionRecover === true,
          inheritedSame: inherited?.same === true, inheritedDiffs: inherited?.diffs ?? [],
        });
        addStep(testInfo, "S4 结束旧窗口后恢复", ok ? "passed" : "failed",
          `旧窗口已关闭=${oldWindowClosed} 新窗口恢复码入口可达=${freshUiOk} 新窗口恢复区可见=${summary.observed.afterOldWindow.recoveryVisible} 输入存在=${summary.observed.afterOldWindow.inputPresent} 新窗口本地凭据键=${(freshStorage?.localKeys ?? []).join("/") || "无"} 跨窗口存储一致=${inherited?.same === true}`);
      });

      await test.step("S5 源码事实、第二账号能力与口径差异记录", async () => {
        summary.observed.secondAccount = { available: capability.available, configuredKeys: capability.configuredKeys, reason: capability.reason };
        summary.observed.sourceFacts = recoverySourceFacts();
        summary.limitations.push("0552 旧 CSV 的「恢复成功并进入游戏」需真实有效 rt_ 恢复码 + legacy /game-ws 房间；rt_ 仅 net/host.ts:1863-1866 mintToken 在 legacy host 铸造，rn-test 网关 /game-ws 404、无 GM/Admin 接口铸造 → 按源码真实执行恢复码入口与客户端格式校验，不伪造恢复成功");
        summary.limitations.push("0553 旧 CSV 的角色 ID/背包/现金/教程进度对照依赖 legacy 档案与本地续档（onlineSession.ts:98-114、main.ts:1413）；realm 构建由服务端州服档案权威保存，本地仅核对 robrun.online.* 键与摘要完全一致，不伪造角色快照");
        summary.limitations.push("0554 旧 CSV 的旧窗口在线席位与恢复成功需 legacy 房间服务（host.ts:2050-2160,2075-2076）；真实关闭旧隔离 context 并在新隔离 context 验证不继承会话、恢复码入口仍可达，不伪造第二真人窗口");
        addStep(testInfo, "S5 源码事实与口径差异记录", "passed",
          `记录源码事实=${Object.keys(summary.observed.sourceFacts).length} 项 口径差异=${summary.legacyCsvDiff.length} 项 限制=${summary.limitations.length} 项 第二账号能力=${capability.available === true ? "可用" : "不可用（不作为跳过理由）"}`);
      });
    } finally {
      try {
        if (realmCtx) await closeIsolated(realmCtx).catch(() => undefined);
        if (legacyCtx) await closeIsolated(legacyCtx).catch(() => undefined);
        realmCtx = null;
        legacyCtx = null;
        if (page && !page.isClosed()) {
          await shot(page, testInfo, "99-restored.png", "收尾：lane 页只读现场（未触碰 lane 登录态/未登出）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup = { locId: st?.locId ?? null, remote: st?.remote === true, realmCtxClosed: !realmCtx, legacyCtxClosed: !legacyCtx, oldWindowClosed };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.cleanup = { ...(summary.cleanup ?? {}), error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 硬断言（只读真实观测到的产品状态；文案仅作 info 记录） =====
    const realm = summary.observed.realm;
    const legacy = summary.observed.legacy;
    const row0552 = summary.rows[ROW_0552];
    const row0553 = summary.rows[ROW_0553];
    const row0554 = summary.rows[ROW_0554];
    expect(Boolean(realm?.ran === true && realm.screenKind && realm.recoveryVisible === false && realm.linkVisible !== true),
      `realm 入口探测应完整且无 rt_ 恢复码入口（realm=${JSON.stringify(realm ?? null).slice(0, 420)}）`).toBe(true); // A1
    expect(Boolean(legacy?.ok === true && legacy.ui?.recoveryVisible === true && legacy.ui?.inputPresent === true
      && /存档恢复码/.test(String(legacy.ui?.linkText ?? "")) && /rt_/.test(String(legacy.ui?.placeholder ?? ""))
      && /恢复存档/.test(String(legacy.ui?.buttonText ?? ""))),
      `新浏览器 legacy 恢复码入口应真实可达（legacy=${JSON.stringify(legacy ?? null).slice(0, 460)}）`).toBe(true); // A2
    expect(row0552?.status ?? null, "0552 应真实执行（不 skip、不伪造恢复成功）").toBe("executed"); // A3
    expect(Boolean(row0552?.ok === true && row0552?.kind === "client-format-error"),
      "0552 恢复码提交应命中产品客户端格式校验：filled/clicked、恢复区仍在、未进入游戏、本地存储未覆盖").toBe(true); // A4
    expect(Boolean(row0552?.localStorageUnchanged === true && row0552?.recoveryStillVisible === true && row0552?.enteredGame === false),
      "0552 恢复码格式校验后本地凭据应守恒且不进入游戏").toBe(true); // A5
    expect(row0553?.status ?? null, "0553 应真实执行本地身份/进度存储核对").toBe("executed"); // A6
    expect(Boolean(row0553?.ok === true && row0553?.same === true && row0553?.hasLocalToken === false && row0553?.hasSessionRecover === false),
      "0553 恢复前后 robrun.online.* 键与摘要应完全一致且无本地凭据/进度快照").toBe(true); // A7
    expect(row0554?.status ?? null, "0554 应真实执行关闭旧窗口与新浏览器恢复入口").toBe("executed"); // A8
    expect(Boolean(row0554?.ok === true && row0554?.oldWindowClosed === true && row0554?.freshUiOk === true
      && row0554?.inheritedSame === true && row0554?.hasLocalToken === false),
      "0554 关闭旧窗口后新隔离 context 应不继承会话且恢复码入口仍可达").toBe(true); // A9
    expect(CASE_IDS.filter((id) => summary.rows[id]?.ok === true).length, "三行业务口径校验应全部通过").toBe(3); // A10
    expect(skippedRows, "skippedRows 应为空（零 skip 口径）").toEqual([]); // A11
    expect(Boolean(summary.legacyCsvDiff.length >= 3 && summary.limitations.length >= 3 && summary.observed.sourceFacts?.token),
      "应落盘旧 CSV 差异、限制与恢复码源码事实").toBe(true); // A12
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A13
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（5 张）").toEqual([...SHOT_NAMES].sort()); // A14
    expect(CASE_IDS.map((id) => summary.rows[id]?.status ?? null), "三行应全部 executed，不得以 skip 充数").toEqual(["executed", "executed", "executed"]); // A15
    expect(summary.cleanup?.legacyCtxClosed === true, "全部隔离 context 应在 finally 关闭").toBe(true); // A16
  });
});
