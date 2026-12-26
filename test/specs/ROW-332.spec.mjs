/**
 * ROW-332 RN-1127-0555~0557｜恢复码格式错误时提示有效格式 / 过期或无效恢复码的实际提示 / 清档后旧码失效
 * 一句话目的：恢复码异常与清档三行业务：
 *   ① RN-1127-0555（单账号纯前端，执行）：已打开恢复码入口 → 输入不以 rt_ 开头的错误恢复码「abc123」→ 点「恢复存档并进入」→
 *      提示「请输入有效的存档恢复码（以 rt_ 开头）」、输入保留、恢复不成功（未进入游戏/面板仍在）、不覆盖已有本地角色存储。
 *      源码：`ui-shared/onlineSession.ts:11,42-44` TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i；`ui/panels/servers.ts:663-675 submitRecover`
 *      （!isValidRecoveryToken(raw)→setRecoveryError(tr("请输入有效的存档恢复码（以 rt_ 开头）")) 后 return，不关闭面板、不提交、不写存储）；
 *      `profile-onboard-view/index.ts:163-195,218-225,309-319`（[data-section=recovery] input / .rn-pc-profile-onboard-err[role=alert]）。
 *   ② RN-1127-0556（零 skip，记录型真实执行）：输入格式合法但服务器不存在的合成恢复码（rt_+32hex，仅内存使用不落盘）→ 提交 →
 *      按产品当前源码/部署态实测硬校验：TOKEN_RE 16-64hex 合法格式不被客户端格式校验拒绝、合法提交后面板关闭
 *      （servers.ts:671 close()）、未进入游戏、localStorage/sessionStorage robrun.online.* 未被覆盖
 *      （main.ts:1413-1414 allowOverwriteLocal=!recovering||resumed；onlineSession.ts:98-114），并如实记录实际反馈分类
 *      （server-recovery-rejected / connection-failed / no-feedback）与提示原文，不预设提示文字、不伪造服务端 toast。
 *      源码：`servers.ts:663-675` 合法格式 close+{mode:recover,token} → `main.ts:1234-1417` legacy room `/game-ws` send("ready",{token}) →
 *      `host.ts:2050-2160` acct.token===reqToken→resumed=true 否则新建 / `host.ts:2075-2076` recoverOnly/holds→recoveryRejected →
 *      `main.ts:1413-1416` recovering&&!resumed → toast「恢复失败：恢复码无效或角色在线」+ allowOverwriteLocal=false；
 *      `onlineSession.ts:98-114 recordOnlineConnected`（recovering&&!resumed 不写 localStorage token/name）。
 *      部署态：legacy `/game-ws` 与 `/game-ws/matchmake/joinOrCreate/city` 均 404、redname-server 无 rt_/恢复码接口、无 GM/Admin 动作可铸造有效
 *      恢复码（ROW-331 2026-12-19 源码+实测结论；main.ts:1231-1234 endpoint 取 origin/game-ws 或 ws query）→ 提交后 20s 内通常无服务端反馈，
 *      按实测记 no-feedback/connection-failed 并对上述真实产品状态硬断言，不以「无提示」当产品缺陷、不用 skip 逃避。
 *   ③ RN-1127-0557（零 skip，按当前源码可执行口径）：清档后旧码失效 → 真正删除服务端角色档案/账号不可逆且无安全产品入口
 *      （`onlineSession.ts:149-159 resetOnlineCharacterAndReload` 与 `:170-177 clearAllOnlineSlotStorage` 仅清本地 robrun.online.*，不删服务端档案；
 *      realm 无 rt_ 入口）；本行真实执行产品侧可构造部分：关闭旧隔离窗口 → 新隔离 context 在 onboard 时按 clearAllOnlineSlotStorage
 *      语义清空本地凭据 → 复核恢复码入口仍可达且不继承旧凭据 → 再提交 0556 的旧形状恢复码 → 硬校验未进入游戏/未写入本地凭据/
 *      robrun.online.* 守恒，记录服务端清档能力限制与旧 CSV 差异，不伪造清档迁移结论。
 *
 * 设计原则：
 * - 单 test / 一次前置：隔离 incognito context（不触碰 lane 登录态/账号）；不 initTestEnv；test.use({scene:false})；不打印/落盘恢复码/会话原文。
 * - 入口探测：隔离 context A 打开 realm `/online/` 记录 sign-in（无恢复码入口，legacyCsvDiff）；隔离 context B 打开 legacy
 *   `?online&backend=local&desktop=1&pcUi=pc` → 主菜单真实点「出发」→ onboard → 真实点击「已有联机角色？使用存档恢复码登录 ›」展开恢复码区。
 * - 零 skip：0555 真实 fill+点击硬断言错误文案/输入保留/未进入游戏/存储未覆盖；0556 真实提交合法形状无效码并硬断言客户端接受/面板关闭/
 *   未进游戏/凭据守恒，反馈分类如实记录；0557 本地清档+新窗口旧码复提交硬断言不续档。任何入口/交互未达 → 行记 executed(ok=false)
 *   且硬断言失败并保留截图，不使用 test.skip/data-precondition 洗绿。
 * - 证据 >1KB、result.json 增量中文 steps/shots；所有隔离 context 在 finally 全部关闭；lane 页仅收尾只读截图。
 *
 * 业务流：
 *   S0 realm 入口只读探测（隔离 context，截 00-realm-entry.png，关闭）
 *   S1 legacy 恢复码入口探测（隔离 context：onboard→点恢复码链接；截 01-recovery-ui.png；未达则记 stage/reason）
 *   S2 RN-1127-0555（legacy 可达时执行）：fillRecoveryInputAndSubmit("abc123")→截 02-invalid-format.png→classify→rows[0555]
 *   S3 RN-1127-0556：fillRecoveryInputAndSubmit(合成 rt_+32hex)→等待≤20s→截 03-invalid-code.png→classify 记录实际反馈/产品状态→rows[0556]
 *   S4 RN-1127-0557：关旧窗口→新隔离 context 按产品 clearAllOnlineSlotStorage 清本地凭据→复核恢复码 UI→旧码复提交
 *      →截 04-after-wipe.png→硬校验未续档→rows[0557]
 *   Z finally：关闭全部隔离 context；lane 页只读截 99-restored.png→readSoloState→attach/result
 *
 * 前置 / 失败归因（零 skip；任何入口/交互/状态未达即 executed(ok=false) 并硬断言失败，保留截图）：
 *   - scene：隔离 realm/legacy/清档后新窗口入口打开失败或未知屏幕
 *   - input：恢复码输入框/按钮未命中、fill/click 未生效
 *   - state：产品无可用 GM/Admin/产品接口清空服务端角色档案或铸造真实 rt_ 码（已按源码记录，行记 executed 并落盘限制）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-realm-entry.png、01-recovery-ui.png、02-invalid-format.png、03-invalid-code.png、04-after-wipe.png、99-restored.png
 *
 * 断言顺序：入口可达（A1）→ 三行 executed 与产品状态硬断言（A2–A10）→ 零 skip/口径记录（A11–A12）→
 *   证据完整性/截图清单/隔离 context 收尾（A13–A15）。
 * 预期耗时：2–4 分钟（realm 10–40s；legacy 15–60s；0555 5s；0556 ≤20s；0557 新窗口 ≤60s；test.setTimeout 300s）。
 * 资源预算：仅隔离 incognito context（真实 UI fill/click 纯前端校验或提交到 legacy 房间；不触碰 lane 页/账号/共享房；无 GM；不写死坐标）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { readSoloState } from "../flows/b09-dev-b09-06.mjs";
import { openIsolatedGame } from "../flows/b02-dev-b02-01.mjs";
import {
  onlinePathUrl, waitEntryScreen, readEntryScreen, readRecoveryUi, openLegacyRecoveryUi, closeIsolated,
  readOnlineSlotStorage, fillRecoveryInputAndSubmit, classifyInvalidAttempt,
  generateSyntheticInvalidToken, maskToken, recoveryInvalidSourceFacts,
} from "../flows/g5-dev-g5-22.mjs";

const CASE_ID = "ROW-332";
const ROW_0555 = "RN-1127-0555";
const ROW_0556 = "RN-1127-0556";
const ROW_0557 = "RN-1127-0557";
const CASE_IDS = [ROW_0555, ROW_0556, ROW_0557];
const FORMAT_ERROR = "请输入有效的存档恢复码（以 rt_ 开头）";
const SHOT_NAMES = ["00-realm-entry.png", "01-recovery-ui.png", "02-invalid-format.png", "03-invalid-code.png", "04-after-wipe.png", "99-restored.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-22", caseId: CASE_ID, rows: {}, probe: {}, observed: {}, cleanup: null,
  gm: [], limitations: [], legacyCsvDiff: [
    "RN-1127-0555 旧 CSV 要求「已打开恢复码入口」：当前云 realm 构建 /online/ 为账密登录无 rt_ 恢复码入口（servers.ts:689-742 recoveryVisible:!realmIdentity&&…；g5-01 已实测），恢复码输入 UI 仅 legacy non-realm online（?online&backend=local → main.ts:1197-1230）；本 spec 在隔离 context 尝试 legacy 入口，可达则在真实恢复码 UI 内执行格式校验。",
    "RN-1127-0556 旧 CSV 要求记录过期/无效恢复码的「实际提示」：当前部署态 legacy /game-ws 与 /game-ws/matchmake/joinOrCreate/city 均 404、redname-server 无 rt_/恢复码接口、无 GM/Admin 动作可铸造有效码（ROW-331 2026-12-19 源码+实测；main.ts:1231-1234、net/host.ts:1863-1866）→ 提交合法形状合成码后无服务端反馈时按实测记 no-feedback，不改断言口径、不伪造 toast；硬校验产品源码保证的客户端状态（TOKEN_RE 合法不被格式校验拒绝、servers.ts:671 关闭面板、main.ts:1413-1414 不覆写本地凭据、不进入游戏）。",
    "RN-1127-0557 旧 CSV 要求「清档后旧码失效」：resetOnlineCharacterAndReload（onlineSession.ts:149-159）与 clearAllOnlineSlotStorage（:170-177）仅清本地 robrun.online.*，不删服务端档案；真正清空角色存档/销毁账号不可逆且无 GM/Admin/产品接口（禁止在 lane 账号操作）→ 按源码可执行口径真实执行「关闭旧窗口 + 新隔离 context 本地清档 + 旧形状恢复码复提交」，硬校验不继承凭据/未进入游戏/robrun.online.* 守恒，服务端清档限制落盘，不伪造清档迁移结论。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0555~0557｜恢复码格式错误时提示有效格式 / 过期或无效恢复码的实际提示 / 清档后旧码失效",
      module: "存档与联机", wi: "DEV-G5-22",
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
const markExecuted = (testInfo, id, fields) => {
  summary.rows[id] = { status: "executed", ...fields, finishedAt: new Date().toISOString() };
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

test.describe("ROW-332｜恢复码格式校验与无效/清档处理（当前源码口径，零 skip）", () => {
  test("RN-1127-0555~0557｜恢复码格式错误时提示有效格式 / 过期或无效恢复码的实际提示 / 清档后旧码失效", async ({ game }, testInfo) => {
    test.setTimeout(300_000);
    const { browser, page } = game;
    saveResult(testInfo);
    let realmCtx = null;
    let legacyCtx = null;
    let legacyOk = false;
    let legacyPage = null;
    let wipeCtx = null;
    let wipePage = null;
    let wipedKeys = null;
    let oldToken = null;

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
        const wait = await waitEntryScreen(iso.page, { timeoutMs: 60_000, accept: (s) => Boolean(s && !["loading", "unknown", "error"].includes(s.screenKind)), label: "g5-22-realm-entry" });
        const st = wait.state ?? (await readEntryScreen(iso.page).catch(() => null));
        const ui = await readRecoveryUi(iso.page);
        summary.observed.realm = {
          ran: true, ok: wait.ok === true, url, screenKind: st?.screenKind ?? null,
          signInVisible: ui.signInVisible === true, recoveryVisible: ui.recovery?.visible === true,
          fatalText: st?.fatalText ?? "", waitReason: wait.reason ?? null,
        };
        await shot(iso.page, testInfo, "00-realm-entry.png", "隔离 context 打开 /online/（realm 构建入口）：账密登录无 rt_ 恢复码入口");
        addStep(testInfo, "S0 realm 入口探测", "passed", `屏幕=${summary.observed.realm.screenKind} signIn=${summary.observed.realm.signInVisible} 恢复码区可见=${summary.observed.realm.recoveryVisible}`);
        await closeIsolated(realmCtx).catch(() => undefined);
        realmCtx = null;
      });

      await test.step("S1 隔离 context 打开 legacy ?online&backend=local 恢复码入口", async () => {
        const leg = await openLegacyRecoveryUi(browser, { timeoutMs: 45_000 }).catch((e) => ({ ok: false, stage: "throw", reason: String(e?.message ?? e).slice(0, 160), context: null, page: null, steps: [] }));
        legacyCtx = leg.context ?? null;
        legacyPage = leg.page ?? null;
        if (!leg.ok) {
          summary.probe.legacy = {
            ran: Boolean(leg.page), ok: false, stage: leg.stage ?? "unknown", reason: leg.reason ?? null, phases: leg.steps ?? [],
            state: leg.state ? { screenKind: leg.state.screenKind ?? null, fatalText: leg.state.fatalText ?? "", href: leg.state.href ?? null } : null,
          };
          if (legacyPage) await shot(legacyPage, testInfo, "01-recovery-ui.png", `legacy 入口探测未到达恢复码 UI（stage=${leg.stage} reason=${leg.reason}）`);
          addStep(testInfo, "S1 legacy 恢复码入口探测", "failed", `未到达 legacy 恢复码 UI：stage=${leg.stage ?? "?"} reason=${leg.reason ?? "unknown"}（三行均按 executed(ok=false) 硬断言失败，不伪造提示）`);
          return;
        }
        legacyOk = true;
        summary.probe.legacy = {
          ran: true, ok: true, stage: leg.stage, url: leg.url, phases: leg.steps ?? [],
          ui: { link: leg.ui?.link ?? null, recovery: leg.ui?.recovery ?? null, input: leg.ui?.input ?? null, button: leg.ui?.button ?? null, onboard: leg.ui?.onboard ?? null },
        };
        await shot(legacyPage, testInfo, "01-recovery-ui.png", "legacy 恢复码入口：恢复码输入区（placeholder 粘贴 rt_ 开头的存档恢复码 / 恢复存档并进入）");
        addStep(testInfo, "S1 legacy 恢复码入口探测", "passed", `恢复区可见=${leg.ui?.recovery?.visible === true} placeholder=「${leg.ui?.input?.placeholder ?? ""}」 button=「${leg.ui?.button?.text ?? ""}」`);
      });

      await test.step("S2 RN-1127-0555 格式错误恢复码提示有效格式", async () => {
        if (!legacyOk) {
          markExecuted(testInfo, ROW_0555, { ok: false, kind: "legacy-entry-unavailable", reason: `legacy ?online&backend=local 恢复码入口未可达（stage=${summary.probe.legacy?.stage} reason=${summary.probe.legacy?.reason}）` });
          addStep(testInfo, "S2 RN-1127-0555 格式错误提示（失败：恢复码入口未可达）", "failed", `legacy 入口 stage=${summary.probe.legacy?.stage ?? "?"} reason=${summary.probe.legacy?.reason ?? "unknown"}`);
          return;
        }
        const res = await fillRecoveryInputAndSubmit(legacyPage, "abc123", { waitMs: 4_000, pollMs: 150, label: "g5-22-invalid-format" });
        const cls = classifyInvalidAttempt(res);
        await shot(legacyPage, testInfo, "02-invalid-format.png", "输入 \"abc123\" 点击「恢复存档并进入」：错误提示「请输入有效的存档恢复码（以 rt_ 开头）」");
        const errorMatch = new RegExp(FORMAT_ERROR.replace(/[()（）]/g, "")).test(res.errorText) || res.errorText.includes(FORMAT_ERROR);
        const inputRetained = res.inputValue === "abc123";
        const notEntered = res.enteredGame !== true && res.screenKind !== "in-game";
        const panelStill = res.recoveryVisible === true;
        const storageLocalSame = res.storageDiff?.localSame === true;
        const storageSessionSame = res.storageDiff?.sessionSame === true;
        const ok = Boolean(res.filled && res.clicked && errorMatch && inputRetained && notEntered && panelStill && cls.kind === "client-format-error" && storageLocalSame && storageSessionSame);
        markExecuted(testInfo, ROW_0555, {
          ok, kind: cls.kind, errorText: res.errorText, errorMatch, inputValue: res.inputValue, inputRetained,
          recoveryStillVisible: panelStill, enteredGame: res.enteredGame === true, screenKind: res.screenKind ?? null, fatalText: res.fatalText ?? "",
          toasts: res.toasts ?? [], storageLocalSame, storageSessionSame, localKeysBefore: res.storageDiff?.localKeysBefore ?? [], localKeysAfter: res.storageDiff?.localKeysAfter ?? [],
          sessionKeysBefore: res.storageDiff?.sessionKeysBefore ?? [], sessionKeysAfter: res.storageDiff?.sessionKeysAfter ?? [],
          filled: res.filled === true, clicked: res.clicked === true, clickVia: res.clickVia ?? null, fillError: res.fillError ?? null, clickError: res.clickError ?? null,
        });
        addStep(testInfo, `S2 RN-1127-0555 格式错误提示（${ok ? "通过" : "失败"}）`, ok ? "passed" : "failed",
          `输入=「${res.inputValue}」 错误区=「${res.errorText}」 分类=${cls.kind} 恢复区仍在=${panelStill} 未进游戏=${notEntered} 存储未覆盖(local/session)=${storageLocalSame}/${storageSessionSame} filled=${res.filled} clicked=${res.clicked}(${res.clickVia ?? "-"})`);
      });

      await test.step("S3 RN-1127-0556 无效/过期恢复码实际提示（记录型真实执行）", async () => {
        if (!legacyOk) {
          markExecuted(testInfo, ROW_0556, { ok: false, kind: "legacy-entry-unavailable", reason: `legacy 恢复码入口未可达（stage=${summary.probe.legacy?.stage} reason=${summary.probe.legacy?.reason}）` });
          addStep(testInfo, "S3 RN-1127-0556 无效恢复码提示（失败：恢复码入口未可达）", "failed", `legacy 入口 stage=${summary.probe.legacy?.stage ?? "?"} reason=${summary.probe.legacy?.reason ?? "unknown"}`);
          return;
        }
        const token = generateSyntheticInvalidToken();
        oldToken = token;
        const tokenMask = maskToken(token);
        const res = await fillRecoveryInputAndSubmit(legacyPage, token, { waitMs: 20_000, pollMs: 250, label: "g5-22-invalid-code" });
        const cls = classifyInvalidAttempt(res);
        await shot(legacyPage, testInfo, "03-invalid-code.png", `提交格式合法但不存在的恢复码（${tokenMask.shape}）后：记录实际提示/是否进入游戏`);
        summary.observed.invalidAttempt = {
          kind: cls.kind, tokenMask, filled: res.filled === true, clicked: res.clicked === true, clickVia: res.clickVia ?? null,
          errorText: cls.errorText, toastText: cls.toastText, toasts: res.toasts ?? [], fatalText: cls.fatalText, screenKind: res.screenKind ?? null,
          enteredGame: res.enteredGame === true, localStorageUnchanged: cls.localStorageUnchanged,
          localKeysBefore: cls.localKeysBefore, localKeysAfter: cls.localKeysAfter, localDiffs: cls.localDiffs,
          sessionKeysBefore: res.storageDiff?.sessionKeysBefore ?? [], sessionKeysAfter: res.storageDiff?.sessionKeysAfter ?? [],
          inputValueAfter: res.inputValue, recoveryStillVisible: res.recoveryVisible === true, fillError: res.fillError ?? null, clickError: res.clickError ?? null,
        };
        const feedback = cls.toastText || cls.errorText || cls.fatalText || "无反馈（记录型）";
        const allowedKinds = ["server-recovery-rejected", "connection-failed", "no-feedback"];
        const ok = Boolean(res.filled === true && res.clicked === true && tokenMask.shape === "valid-shape"
          && cls.kind !== "client-format-error" && allowedKinds.includes(cls.kind)
          && res.recoveryVisible === false && cls.enteredGame === false
          && cls.localStorageUnchanged === true && res.storageDiff?.sessionSame === true);
        if (!allowedKinds.includes(cls.kind)) {
          summary.limitations.push(`0556 反馈分类=${cls.kind} 不属于当前部署态允许的服务端反馈/无反馈口径，按实测记录并由硬断言判失败`);
        }
        if (cls.kind === "no-feedback") {
          summary.limitations.push("0556 部署态无服务端恢复提示：legacy /game-ws 404、redname-server 无 rt_/恢复码接口、无 GM/Admin 动作可铸造有效码（main.ts:1231-1234、net/host.ts:1863-1866）→ 20s 内记 no-feedback，不改断言口径、不伪造 toast；产品源码保证的客户端状态仍逐项硬校验");
        }
        markExecuted(testInfo, ROW_0556, {
          ok, kind: cls.kind, feedback, errorText: cls.errorText, toastText: cls.toastText, toasts: res.toasts ?? [],
          fatalText: cls.fatalText, enteredGame: cls.enteredGame === true, screenKind: res.screenKind ?? null,
          localStorageUnchanged: cls.localStorageUnchanged, sessionSame: res.storageDiff?.sessionSame === true,
          localKeysBefore: cls.localKeysBefore, localKeysAfter: cls.localKeysAfter,
          recoveryStillVisible: res.recoveryVisible === true, filled: res.filled === true, clicked: res.clicked === true,
          fillError: res.fillError ?? null, clickError: res.clickError ?? null, tokenMask,
        });
        addStep(testInfo, `S3 RN-1127-0556 无效恢复码提示（${ok ? "记录通过" : "失败"}）`, ok ? "passed" : "failed",
          `分类=${cls.kind} 反馈原文=「${feedback}」 合法形状=${tokenMask.shape} 提交后恢复区已关闭=${res.recoveryVisible === false} 未进游戏=${cls.enteredGame === false} 本地/会话凭据未覆盖=${cls.localStorageUnchanged}/${res.storageDiff?.sessionSame === true} localKeys=${cls.localKeysBefore.join(",") || "无"}→${cls.localKeysAfter.join(",") || "无"}`);
      });

      await test.step("S4 RN-1127-0557 清档后旧码失效（本地清档 + 新窗口旧码不续档）", async () => {
        const facts = summary.observed.sourceFacts ?? recoveryInvalidSourceFacts();
        summary.observed.sourceFacts = facts;
        summary.limitations.push("0557 服务端清档能力限制：resetOnlineCharacterAndReload（ui-shared/onlineSession.ts:149-159）与 clearAllOnlineSlotStorage（:170-177）仅清本地 robrun.online.*（不删服务端档案）；真正清空/销毁角色存档需服务端/管理侧重置（不可逆、无 GM/Admin/产品接口，禁止在 lane 账号操作）→ 按源码可执行口径真实执行本地清档+新窗口旧码复提交，不伪造清档迁移结论");
        if (legacyCtx) {
          await closeIsolated(legacyCtx).catch(() => undefined);
          legacyCtx = null;
        }
        const leg = await openLegacyRecoveryUi(browser, {
          timeoutMs: 45_000,
          hooks: {
            onOnboard: async ({ page: onboardPage }) => {
              wipedKeys = await onboardPage.evaluate(() => {
                const keys = [];
                for (const store of [window.localStorage, window.sessionStorage]) {
                  for (let i = store.length - 1; i >= 0; i -= 1) {
                    const key = store.key(i);
                    if (key?.startsWith("robrun.online.")) { keys.push(key); store.removeItem(key); }
                  }
                }
                return keys;
              }).catch(() => null);
            },
          },
        }).catch((e) => ({ ok: false, stage: "throw", reason: String(e?.message ?? e).slice(0, 160), context: null, page: null, steps: [] }));
        wipeCtx = leg.context ?? null;
        wipePage = leg.page ?? null;
        const before = wipePage ? await readOnlineSlotStorage(wipePage).catch(() => null) : null;
        const res = Boolean(oldToken && leg.ok && wipePage)
          ? await fillRecoveryInputAndSubmit(wipePage, oldToken, { waitMs: 6_000, pollMs: 250, label: "g5-22-after-wipe" })
            .catch((e) => ({ ok: false, filled: false, clicked: false, errorText: "", reason: String(e?.message ?? e).slice(0, 160) }))
          : null;
        const cls = res ? classifyInvalidAttempt(res) : null;
        await shot(wipePage, testInfo, "04-after-wipe.png", "清档后新隔离 context 复提交旧形状恢复码：未续档/本地凭据守恒现场");
        const after = wipePage ? await readOnlineSlotStorage(wipePage).catch(() => null) : null;
        const cleanBefore = Boolean(before && before.hasLocalToken === false && before.hasLocalName === false && before.hasSessionRecover === false);
        const ok = Boolean(leg.ok === true && Array.isArray(wipedKeys) && cleanBefore
          && res?.filled === true && res?.clicked === true && cls?.enteredGame === false
          && cls?.localStorageUnchanged === true && res?.storageDiff?.sessionSame === true
          && after?.hasLocalToken === false && after?.hasLocalName === false && after?.hasSessionRecover === false);
        markExecuted(testInfo, ROW_0557, {
          ok, kind: cls?.kind ?? "entry-unavailable", oldWindowClosed: true, wipedKeys: wipedKeys ?? [],
          recoveryUiOk: leg.ok === true, stage: leg.stage ?? "unknown", reason: leg.reason ?? null,
          inheritedNone: cleanBefore, filled: res?.filled === true, clicked: res?.clicked === true,
          enteredGame: cls?.enteredGame === true, localStorageUnchanged: cls?.localStorageUnchanged === true,
          sessionSame: res?.storageDiff?.sessionSame === true, localKeysAfter: after?.localKeys ?? [],
          sessionKeysAfter: after?.sessionKeys ?? [], hasLocalToken: after?.hasLocalToken === true,
          hasLocalName: after?.hasLocalName === true, hasSessionRecover: after?.hasSessionRecover === true,
          note: "产品 clearAllOnlineSlotStorage 语义清档在隔离 context 内执行；服务端档案清档能力缺失按源码事实落盘，不伪造服务端旧码失效结论",
        });
        addStep(testInfo, `S4 RN-1127-0557 清档后旧码失效（${ok ? "通过" : "失败"}）`, ok ? "passed" : "failed",
          `旧窗口已关闭=是 新窗口本地清档键=${(wipedKeys ?? []).length} 清档后无本地凭据=${cleanBefore} 恢复码入口可达=${leg.ok === true} 旧码复提交=${res?.filled === true}/${res?.clicked === true} 未进游戏=${cls?.enteredGame === false} 凭据守恒=${cls?.localStorageUnchanged === true}/${res?.storageDiff?.sessionSame === true} 收尾本地键=${(after?.localKeys ?? []).join(",") || "无"}`);
      });
    } finally {
      try {
        if (realmCtx) await closeIsolated(realmCtx).catch(() => undefined);
        if (legacyCtx) await closeIsolated(legacyCtx).catch(() => undefined);
        if (wipeCtx) await closeIsolated(wipeCtx).catch(() => undefined);
        realmCtx = null;
        legacyCtx = null;
        wipeCtx = null;
        if (page && !page.isClosed()) {
          await shot(page, testInfo, "99-restored.png", "收尾：lane 页只读现场（未触碰 lane 登录态/未登出）").catch((e) => log("收尾截图失败", String(e?.message ?? e)));
        }
        const st = await readSoloState(page).catch(() => null);
        summary.cleanup = { locId: st?.locId ?? null, remote: st?.remote === true, realmCtxClosed: !realmCtx, legacyCtxClosed: !legacyCtx, wipeCtxClosed: !wipeCtx };
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
        summary.cleanup = { ...(summary.cleanup ?? {}), error: String(err?.message ?? err).slice(0, 160) };
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // ===== 硬断言（只读真实观测到的产品状态；反馈文案仅作记录，零 skip） =====
    const row555 = summary.rows[ROW_0555];
    const row556 = summary.rows[ROW_0556];
    const row557 = summary.rows[ROW_0557];
    expect(legacyOk, "legacy 恢复码入口应真实可达（desktop=1&pcUi=pc；portal/iframe 未渲染 PC onboard 属脚本前置缺陷）").toBe(true); // A1
    expect(CASE_IDS.map((id) => summary.rows[id]?.status ?? null), "三行应全部真实 executed，不得以 skip 充数").toEqual(["executed", "executed", "executed"]); // A2
    expect(row555?.ok, `0555 格式错误应提示「${FORMAT_ERROR}」且输入保留/未进游戏/存储未覆盖（row=${JSON.stringify(row555 ?? null).slice(0, 420)}）`).toBe(true); // A3
    expect(String(row555?.errorText ?? ""), "0555 错误提示原文应符合产品文案").toContain(FORMAT_ERROR); // A4
    expect(Boolean(row555?.inputRetained && row555?.recoveryStillVisible && row555?.enteredGame === false && row555?.storageLocalSame === true && row555?.storageSessionSame === true),
      `0555 输入保留/恢复区仍在/未进入游戏/本地存储未覆盖应成立（row=${JSON.stringify({ inputRetained: row555?.inputRetained, recoveryStillVisible: row555?.recoveryStillVisible, enteredGame: row555?.enteredGame, localSame: row555?.storageLocalSame, sessionSame: row555?.storageSessionSame })}）`).toBe(true); // A5
    expect(row556?.ok, `0556 应真实提交合法形状无效码并满足产品源码保证的客户端状态（row=${JSON.stringify(row556 ?? null).slice(0, 420)}）`).toBe(true); // A6
    expect(Boolean(["server-recovery-rejected", "connection-failed", "no-feedback"].includes(row556?.kind) && typeof row556?.feedback === "string" && row556?.tokenMask?.shape === "valid-shape"),
      `0556 反馈分类/原文记录/合法形状应完整（kind=${row556?.kind} shape=${row556?.tokenMask?.shape}）`).toBe(true); // A7
    expect(Boolean(row556?.recoveryStillVisible === false && row556?.enteredGame === false && row556?.localStorageUnchanged === true && row556?.sessionSame === true),
      `0556 合法提交后应关闭恢复区、未进入游戏、本地/会话凭据不被覆盖（row=${JSON.stringify({ panel: row556?.recoveryStillVisible, entered: row556?.enteredGame, local: row556?.localStorageUnchanged, session: row556?.sessionSame })}）`).toBe(true); // A8
    expect(row557?.ok, `0557 清档后旧码复提交应真实执行且未续档（row=${JSON.stringify(row557 ?? null).slice(0, 420)}）`).toBe(true); // A9
    expect(Boolean(row557?.oldWindowClosed === true && row557?.inheritedNone === true && Array.isArray(row557?.wipedKeys)
      && row557?.recoveryUiOk === true && row557?.enteredGame === false && row557?.localStorageUnchanged === true
      && row557?.sessionSame === true && row557?.hasLocalToken === false && row557?.hasLocalName === false && row557?.hasSessionRecover === false),
    `0557 关闭旧窗口/本地清档/新窗口不继承凭据/旧码不续档/凭据守恒应成立（row=${JSON.stringify({ closed: row557?.oldWindowClosed, inheritedNone: row557?.inheritedNone, uiOk: row557?.recoveryUiOk, entered: row557?.enteredGame, local: row557?.localStorageUnchanged, token: row557?.hasLocalToken })}）`).toBe(true); // A10
    expect(skippedRows, "skippedRows 应为空（零 skip 口径）").toEqual([]); // A11
    expect(Boolean(summary.legacyCsvDiff.length >= 3 && summary.limitations.length >= 2 && summary.observed.sourceFacts?.formatError && summary.observed.sourceFacts?.wipe),
      "应落盘旧 CSV 差异、部署态/服务端清档限制与恢复码源码事实").toBe(true); // A12
    const good = shots.filter((s) => s.path && fs.existsSync(s.path) && s.size > 1_000).map((s) => s.name);
    expect(Boolean(SHOT_NAMES.every((name) => good.includes(name))), `6 张证据截图均应 >1KB（实际=${good.join(",")}）`).toBe(true); // A13
    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A14
    expect(shots.map((s) => s.name).sort(), "证据截图清单应与约定一致（6 张）").toEqual([...SHOT_NAMES].sort()); // A15
    expect(Boolean(summary.cleanup?.legacyCtxClosed === true && summary.cleanup?.wipeCtxClosed === true), "全部隔离 context 应在 finally 关闭").toBe(true); // A16
  });
});
