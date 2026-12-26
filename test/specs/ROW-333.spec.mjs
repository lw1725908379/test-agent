/**
 * ROW-333 RN-1127-0558~0559｜错误恢复码提示文案 / 同角色另一窗口在线的冲突
 * 一句话目的：在隔离 incognito context 中真实打开 legacy non-realm online 恢复码入口（`?online&backend=local` → 主菜单真实点「出发」→
 *            `onlineOnboard`（无 realmIdentity）→ 点击「已有联机角色？使用存档恢复码登录 ›」链接），输入 rt_000000 并点击「恢复存档并进入」：
 *            按当前源码客户端校验 `isValidRecoveryToken`（/^rt_[0-9a-f]{16,64}$/i）应拒绝并显示「请输入有效的存档恢复码（以 rt_ 开头）」，
 *            输入框保留 rt_000000、恢复未成功（仍停留 onboard、不写在线会话 token/recover）。
 *            RN-1127-0559（同角色另一窗口在线冲突）保持第一窗口现场，另开第二个隔离 incognito context 作为「第二窗口」，在同一
 *            legacy onlineOnboard 恢复码入口填入格式合法（rt_+32 hex）但服务端不存在的恢复码并真实点击「恢复存档并进入」：
 *            按当前源码 `servers.ts:664-673`（格式通过才 close 面板并 onSubmit({mode:"recover"})）与 `main.ts:1413-1416`
 *            （recovering&&!resumed 时 persistLocal=false 不覆盖本地主凭证）记录两端会话状态/提示原文，CSV 不预设冲突处理方式、
 *            不伪造同角色在线结论、不接管 lane 主会话；零 skip 真实执行。
 *
 * 产品源码口径（D:/codes/redname @ e33eb722bb，只读）：
 *   - 恢复码校验：`ui-shared/onlineSession.ts:1-30,140-147`（TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i，isValidRecoveryToken；
 *     switchOnlineTokenAndReload 失败文案「请输入有效的存档恢复码（以 rt_ 开头）」）；`ui/panels/servers.ts:612-668 createOnlineOnboardActions.submitRecover`：
 *     !isValidRecoveryToken(raw) → getHandle()?.setRecoveryError(tr("请输入有效的存档恢复码（以 rt_ 开头）")) 并 return（不 onSubmit/不连接/不覆盖会话）；
 *     rt_000000 = rt_+6 位 hex（6<16）必被拒，输入保留。
 *   - 恢复码入口 UI：`ui/panels/servers.ts:684-760 mountOnlineOnboard`（legacy non-realm online，!args.realmIdentity）：secondary link
 *     「已有联机角色？使用存档恢复码登录 ›」→ `showOnlineRecover=true` → recoveryVisible；输入区 `[data-section="recovery"]`
 *     （label「存档恢复码（跨浏览器 / 换设备续档）」、input aria-label「存档恢复码」placeholder「粘贴 rt_ 开头的存档恢复码」、
 *     错误 `.rn-pc-profile-onboard-err[role=alert]`、按钮「恢复存档并进入」）由 `profile-onboard-view/index.ts:163-195` 渲染；realmIdentity 建角页不显示恢复码入口。
 *   - 入口可达性：正式 realm 入口走 realmClient 登录/建角（桌面 realm-sign-in-form 无 rt_ 恢复码，ROW-311 已记录）；legacy non-realm online 分支
 *     `main.ts:1148-1149,1206-1228`（isOnlineEntry && !realmMode；`factory.ts:14-23` 显式 `?backend=local`）且空 online 存储（!autoConnect）→
 *     waitForStartMenu（main-menu-view）→ 真实点「出发」→ panels.open("onlineOnboard",{defaultName,onSubmit,onRecover})。记 legacyCsvDiff 说明入口为 legacy 分支。
 *   - 0559 冲突/第二窗口源码：`main.ts:1200-1240,1413-1416`：recovering=true 连接后 inst.resumed=false（恢复码无效或角色在线）→
 *     toast「恢复失败：恢复码无效或角色在线」，persistLocal=false 不覆盖本地主凭证；`onlineSession.ts:56-91,98-114`
 *     pendingRecover 自动连接与 recordOnlineConnected 写入条件；`servers.ts:664-673` 合法形状码 close 面板并 onSubmit；
 *     `net/host.ts:1863-1866,2050-2160,2075-2076` rt_ 仅 legacy host mintToken 铸造；部署态 `main.ts:1231-1234` endpoint
 *     `${origin}/game-ws` 无服务（实测 404），无 GM/Admin/产品接口可构造同角色第二在线席位 → 服务端冲突裁定不可构造，
 *     按 CSV「记录两端状态及提示原文，不预设冲突处理方式」执行可达的客户端路径并落盘限制（非产品缺陷、不 skip）。
 *
 * 业务流（单 test，零 skip 真实执行）：
 *   S0 隔离入口（隔离 context，不触碰 lane 会话/凭据）
 *      前置：openEntryIsolated(browser,{url: legacyRecoveryEntryUrl()})（失败/fatal → failed step + 硬断言失败）
 *      动作：若入口为主菜单 → 真实点击「出发」（clickHomeRun，失败 data-role=run 兜底）；读 readEntryScreen
 *      结果：obs.iso / obs.entryScreen
 *   S1 RN-1127-0558 错误恢复码提示文案
 *      前置：到达 onlineOnboard（profile-onboard-view）且恢复码链接可见
 *      动作：openLegacyRecoveryEntry：真实点击恢复码链接 → 等 `[data-section="recovery"]` 输入框可见 → 截 00-recovery-entry.png
 *            → submitRecoveryCode("rt_000000")：真实 fill 输入框 → 点击「恢复存档并进入」→ 轮询错误文案出现 → 截 01-recovery-error.png
 *      断言：A1 入口加载成功、A2 恢复入口打开（link→box）、A3 恢复区可见、A4 提交成功点击、A5 输入框保留 rt_000000、
 *            A6 错误文案严格匹配「请输入有效的存档恢复码（以 rt_ 开头）」、A7 错误可见、A8 仍停留 onboard（未恢复）、
 *            A9 未写入 robrun.online.session/token/recover、A10 0558 executed；problems=[]
 *   S2 RN-1127-0559 同角色另一窗口在线的冲突
 *      动作：第二个隔离 context 打开同一入口 → openLegacyRecoveryEntry → 截 02-second-window-recovery.png
 *            → generateSyntheticInvalidToken（仅内存、不落盘/不打印）→ fillRecoveryInputAndSubmit 真实 fill+点击
 *            → 截 03-second-window-after-recover.png → 读两窗口屏幕/错误区/在线存储与 classifyInvalidAttempt 结果
 *      断言：A11 第二窗口入口/恢复区、A12 恢复码合法形状、A13 真实 fill+点击、A14 无客户端格式错误、
 *            A15 面板关闭且未进游戏、A16 两窗口凭据守恒、A17 第一窗口错误现场保留、A18 0559 executed
 *   Z 收尾（finally 必跑）
 *      动作：截 99-restored.png（第一窗口）→ closeIsolated 两个 context
 *      断言：A19 problems=[]、A20 badShots=[]、A21 截图清单一致、A22 skippedRows=[]
 *
 * 前置 / 口径：无 data-precondition skip 出口；隔离入口、恢复码链接、输入框/按钮未就绪一律 failed step + 硬断言失败
 *      （全 skip 零容忍）；服务端冲突裁定不可构造的限制写入 limitations/legacyCsvDiff，不冒充真实冲突结论。
 *
 * 资源预算/清理：两个隔离 incognito context（openEntryIsolated）；不触碰 lane 页面/令牌/账号；不保存/打印任何 token 值；结束关闭全部隔离 context。
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：00-recovery-entry.png、01-recovery-error.png、
 *            02-second-window-recovery.png、03-second-window-after-recover.png、99-restored.png
 * 断言顺序：S0–S2 动作/截图/落盘 → finally 截图+关 context → 证据/硬断言 A1–A22（零 skip）。
 * 预期耗时：<2 分钟（两个隔离页加载各 10–30s；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { openEntryIsolated, readEntryScreen } from "../flows/g5-dev-g5-01.mjs";
import {
  legacyRecoveryEntryUrl, openLegacyRecoveryEntry, submitRecoveryCode, readLegacyRecoveryState,
  readOnlineTokenStorage, recoverySourceFacts, closeIsolated,
} from "../flows/g5-dev-g5-23.mjs";
import {
  generateSyntheticInvalidToken, maskToken, fillRecoveryInputAndSubmit, classifyInvalidAttempt, readOnlineSlotStorage,
} from "../flows/g5-dev-g5-22.mjs";

const CASE_ID = "ROW-333";
const ROW_0558 = "RN-1127-0558";
const ROW_0559 = "RN-1127-0559";
const ROWS = [ROW_0558, ROW_0559];
const SHOT_NAMES = ["00-recovery-entry.png", "01-recovery-error.png", "02-second-window-recovery.png", "03-second-window-after-recover.png", "99-restored.png"];
const CONFLICT_LIMITATION = "0559 服务端同角色在线冲突裁定不可构造：rt_ 仅 legacy host mintToken 铸造（net/host.ts:1863-1866,2050-2160,2075-2076）、部署态 main.ts:1231-1234 endpoint /game-ws 404，且无 GM/Admin/产品接口可铸造有效恢复码或第二在线席位；按当前源码/CSV 记录型口径真实执行第二隔离窗口恢复并硬校验两端会话状态与凭据守恒，不伪造冲突结论";

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-G5-23", rows: {}, observed: {}, gm: [], limitations: [],
  legacyCsvDiff: {
    entryPath: "旧 CSV 前提「已打开恢复码入口」：当前正式 realm 入口（realmClient 登录/建角）桌面无 rt_ 存档恢复码入口（ROW-311 已记录）；legacy non-realm online 分支（main.ts isOnlineEntry && !realmMode；显式 ?backend=local）的 onlineOnboard 仍暴露「已有联机角色？使用存档恢复码登录 ›」与客户端校验（servers.ts:664-668 / onlineSession.ts:140-147）。本 spec 在隔离 context 走 ?online&backend=local 真实打开该入口验证文案与未恢复语义；若构建/站点未保留该分支则 0558 按 state skip 并记录实际屏幕。",
    conflictRule: "RN-0559 CSV 为记录型「记录第二窗口恢复结果、两端会话状态及提示原文，不预设冲突处理方式；不把并发角色当新号」；当前源码 servers.ts:664-673 格式合法码才 close 面板并 onSubmit({mode:'recover'})，main.ts:1413-1416 recovering&&!resumed 时 persistLocal=false 不覆盖本地凭证；部署态 /game-ws 无服务（main.ts:1231-1234），服务端 resumed/角色在线裁定不可构造，故以第二隔离窗口真实恢复 + 两端状态/凭据守恒硬断言落盘，不伪造冲突结论",
  },
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: ROWS,
      name: "RN-1127-0558~0559｜错误恢复码提示文案 / 同角色另一窗口在线的冲突",
      module: "存档与联机", wi: "DEV-G5-23",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)),
      summary,
    }, null, 2));
  } catch { /* ignore */ }
};
const attachSteps = async (testInfo) => {
  await testInfo.attach("steps", {
    body: Buffer.from(JSON.stringify({ steps, summary, skippedRows, shots: shots.map((s) => ({ name: s.name, size: s.size })) }, null, 2)),
    contentType: "application/json",
  }).catch(() => undefined);
};
const log = (...a) => console.log(new Date().toISOString(), "[chain]", ...a);
const addStep = (testInfo, name, status, message) => {
  const safeName = humanStepName(name);
  const safeMessage = humanStepMessage(message);
  steps.push({ name: safeName, status, message: safeMessage, durationMs: null });
  log(`步骤 ${steps.length} ${status} ${safeName} | ${safeMessage}`);
  saveResult(testInfo);
};
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 3; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(280);
  }
  const existing = shots.findIndex((s) => s.name === name);
  const rec = { name, label, path: file, size };
  if (existing >= 0) shots[existing] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  log("shot", name, `${size}B`);
  saveResult(testInfo);
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
  return rec;
};
test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-333｜联机掉线恢复与角色续档", () => {
  test("RN-1127-0558~0559｜错误恢复码提示文案 / 同角色另一窗口在线的冲突", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { browser } = game;
    saveResult(testInfo);
    const obs = { url: legacyRecoveryEntryUrl(), iso: null, entryScreen: null, open: null, submit: null, second: null, facts: recoverySourceFacts(), problems: [] };
    summary.observed = obs;
    let iso = null;
    let iso2 = null;

    try {
      await test.step("S0 隔离 context 打开 legacy 恢复码入口", async () => {
        iso = await openEntryIsolated(browser, { url: obs.url });
        obs.iso = { ok: iso.ok === true, stage: iso.stage ?? null, reason: iso.reason ?? null, screenKind: iso.state?.screenKind ?? null, href: iso.state?.href ?? null };
        if (!iso.ok || !iso.page) {
          obs.problems.push(`隔离入口未就绪（${iso.stage ?? "?"}:${iso.reason ?? "unknown"}）`);
          addStep(testInfo, "S0 隔离恢复码入口", "failed", `隔离入口/页面未就绪（${iso.stage ?? "?"}:${iso.reason ?? "unknown"}）`);
          return;
        }
        obs.entryScreen = { screenKind: iso.state?.screenKind ?? null, href: iso.state?.href ?? null, title: iso.state?.title ?? "" };
        addStep(testInfo, "S0 隔离恢复码入口", "passed", `入口地址=${obs.url} 屏幕=${iso.state?.screenKind ?? "无"} 标题=${iso.state?.title || "无"}`);
      });

      if (obs.problems.length) return;

      await test.step("S1 RN-1127-0558 错误恢复码提示文案", async () => {
        const page = iso.page;
        const opened = await openLegacyRecoveryEntry(page).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.open = {
          ok: opened.ok === true, stage: opened.stage ?? null, reason: opened.reason ?? null,
          entry: opened.entry ?? null, clickRun: opened.clickRun ?? null, afterRun: opened.afterRun ?? null,
          linkText: opened.linkText ?? "", linkTextAfter: opened.linkTextAfter ?? "",
          state: opened.state ? {
            onboardVisible: opened.state.onboardVisible === true,
            link: opened.state.link, recoveryBox: opened.state.recoveryBox, recoveryLabel: opened.state.recoveryLabel,
            input: opened.state.input, buttons: opened.state.buttons, bodyText: opened.state.bodyText,
          } : null,
        };
        if (!opened.ok) {
          obs.problems.push(`legacy onlineOnboard 恢复码入口未就绪（${opened.stage ?? "?"}:${opened.reason ?? "unknown"}）`);
          addStep(testInfo, "S1 错误恢复码提示文案", "failed", `恢复码入口/链接/恢复区未就绪（${opened.stage ?? "?"}:${opened.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "00-recovery-entry.png", "legacy onlineOnboard 已展开存档恢复码输入区（rt_ 入口）");
        const submitted = await submitRecoveryCode(page, "rt_000000").catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        obs.submit = {
          ok: submitted.ok === true, stage: submitted.stage ?? null, reason: submitted.reason ?? null,
          filled: submitted.filled === true, clicked: submitted.clicked === true,
          inputKept: submitted.inputKept === true, inputValue: submitted.inputValue ?? submitted.state?.input?.value ?? null,
          errorText: submitted.errorText ?? "", errorVisible: submitted.errorVisible === true,
          stillOnboard: submitted.stillOnboard === true, recoveryBoxVisible: submitted.recoveryBoxVisible === true,
          buttons: submitted.buttons ?? [], storage: submitted.storage ?? submitted.state?.storage ?? null,
          linkTextAfter: submitted.linkTextAfter ?? "",
        };
        if (!submitted.ok) {
          obs.problems.push(`恢复码输入/提交未完成（${submitted.stage ?? "?"}:${submitted.reason ?? "unknown"}）`);
          addStep(testInfo, "S1 错误恢复码提示文案", "failed", `恢复码输入/提交未完成（${submitted.stage ?? "?"}:${submitted.reason ?? "unknown"}）`);
          return;
        }
        await shot(page, testInfo, "01-recovery-error.png", "输入 rt_000000 点击恢复后的错误提示与输入保留");
        summary.rows[ROW_0558] = {
          status: "executed",
          url: obs.url,
          entryVia: opened.entry?.screenKind ?? null,
          clickRun: opened.clickRun ?? null,
          linkText: opened.linkText,
          inputValue: obs.submit.inputValue,
          inputKept: obs.submit.inputKept,
          errorText: obs.submit.errorText,
          errorMatchesSource: /请输入有效的存档恢复码（以 rt_ 开头）/.test(String(obs.submit.errorText ?? "")),
          errorVisible: obs.submit.errorVisible,
          stillOnboard: obs.submit.stillOnboard,
          storageAfter: obs.submit.storage,
          buttons: obs.submit.buttons,
          facts: obs.facts,
          problems: [],
          sourceMap: "ui-shared/onlineSession.ts:1-30,140-147；ui/panels/servers.ts:612-668,684-760；ui-components/web/launch/profile-onboard-view/index.ts:163-195；main.ts:1148-1149,1206-1228",
          visualEvidence: ["screenshot:00-recovery-entry.png", "screenshot:01-recovery-error.png"],
        };
        addStep(testInfo, "S1 错误恢复码提示文案", "passed", `输入框=${obs.submit.inputValue ?? "无"} 保留=${obs.submit.inputKept ? "是" : "否"} 错误文案=${obs.submit.errorText || "无"} 错误可见=${obs.submit.errorVisible ? "是" : "否"} 仍在建角/恢复页=${obs.submit.stillOnboard ? "是" : "否"} 在线会话已写入=${(obs.submit.storage?.hasLocalToken || obs.submit.storage?.hasSessionToken || obs.submit.storage?.hasSessionRecover) ? "是" : "否"}`);
      });

      await test.step("S2 RN-1127-0559 第二窗口恢复与两端会话状态", async () => {
        if (summary.rows?.[ROW_0558]?.status !== "executed") return;
        iso2 = await openEntryIsolated(browser, { url: obs.url }).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        const second = { isoOk: iso2.ok === true, openOk: false, stage: iso2.stage ?? null, reason: iso2.reason ?? null };
        obs.second = second;
        if (!second.isoOk || !iso2.page) {
          obs.problems.push(`第二隔离窗口入口未就绪（${second.stage}:${second.reason ?? "unknown"}）`);
          addStep(testInfo, "S2 第二窗口恢复", "failed", `第二隔离窗口入口未就绪（${second.stage}:${second.reason ?? "unknown"}）`);
          return;
        }
        const opened2 = await openLegacyRecoveryEntry(iso2.page).catch((e) => ({ ok: false, stage: "error", reason: String(e?.message ?? e).slice(0, 140) }));
        second.openOk = opened2.ok === true;
        second.openStage = opened2.stage ?? null;
        second.openReason = opened2.reason ?? null;
        second.linkText = opened2.linkText ?? "";
        second.recoveryBoxVisible = opened2.state?.recoveryBox?.visible === true;
        second.inputVisible = opened2.state?.input?.visible === true;
        if (!second.openOk) {
          obs.problems.push(`第二窗口恢复码入口未就绪（${second.openStage}:${second.openReason ?? "unknown"}）`);
          addStep(testInfo, "S2 第二窗口恢复", "failed", `第二窗口恢复码入口未就绪（${second.openStage}:${second.openReason ?? "unknown"}）`);
          return;
        }
        await shot(iso2.page, testInfo, "02-second-window-recovery.png", "第二隔离窗口：同一 legacy onlineOnboard 已展开存档恢复码输入区");
        const code = generateSyntheticInvalidToken();
        const res = await fillRecoveryInputAndSubmit(iso2.page, code, { waitMs: 6_000 }).catch((e) => ({ ok: false, filled: false, clicked: false, errorText: "", reason: String(e?.message ?? e).slice(0, 140) }));
        const cls = classifyInvalidAttempt(res);
        await shot(iso2.page, testInfo, "03-second-window-after-recover.png", "第二窗口提交合法形状恢复码后：面板关闭/无格式错误/未进游戏的现场");
        const secondScreen = await readEntryScreen(iso2.page).catch(() => null);
        const secondStorage = await readOnlineSlotStorage(iso2.page).catch(() => null);
        const firstState = await readLegacyRecoveryState(iso.page).catch(() => null);
        const firstScreen = await readEntryScreen(iso.page).catch(() => null);
        const firstStorage = await readOnlineTokenStorage(iso.page).catch(() => null);
        Object.assign(second, {
          mask: maskToken(code), filled: res.filled === true, clicked: res.clicked === true,
          kind: cls.kind, errorText: cls.errorText ?? "", toastText: cls.toastText ?? "", fatalText: cls.fatalText ?? "",
          recoveryVisibleAfter: res.recoveryVisible === true, enteredGame: cls.enteredGame === true || res.enteredGame === true,
          screenKind: res.screenKind ?? secondScreen?.screenKind ?? null,
          screenFatalText: secondScreen?.fatalText ?? "",
          storageBefore: res.storageBefore ?? null, storageAfter: res.storageAfter ?? secondStorage,
          storageDiff: res.storageDiff ?? null,
          firstScreenKind: firstScreen?.screenKind ?? null,
          firstOnboardVisible: firstState?.onboardVisible === true,
          firstErrorText: firstState?.errorText ?? "",
          firstStorage: firstState?.storage ?? firstStorage,
          sourceFailureToast: "恢复失败：恢复码无效或角色在线（main.ts:1415）",
          storageSecureRule: "recovering&&!resumed 时 persistLocal=false 不覆盖本地主凭证（main.ts:1413-1414；onlineSession.ts:98-114）",
        });
        summary.rows[ROW_0559] = {
          status: "executed",
          ok: second.openOk && second.filled && second.clicked && !/请输入有效的存档恢复码/.test(second.errorText)
            && second.recoveryVisibleAfter === false && !second.enteredGame
            && second.storageDiff?.localSame === true && second.storageDiff?.sessionSame === true
            && second.firstOnboardVisible === true,
          observed: second,
          note: summary.legacyCsvDiff.conflictRule,
          sourceMap: "ui/panels/servers.ts:664-673；main.ts:1200-1240,1231-1234,1413-1416；ui-shared/onlineSession.ts:56-91,98-114；net/host.ts:1863-1866,2050-2160,2075-2076",
          visualEvidence: ["screenshot:02-second-window-recovery.png", "screenshot:03-second-window-after-recover.png"],
        };
        summary.limitations.push(`0559：${CONFLICT_LIMITATION}`);
        summary.limitations.push(`legacyCsvDiff：${summary.legacyCsvDiff.entryPath}`);
        addStep(testInfo, "S2 第二窗口恢复与两端会话状态", "passed",
          `第二窗口入口=${second.openOk ? "就绪" : "未就绪"} 恢复区可见=${second.recoveryBoxVisible ? "是" : "否"} 恢复码形状=${second.mask.shape} 长度=${second.mask.len} 真实填写/点击=${second.filled ? "是" : "否"}/${second.clicked ? "是" : "否"} 结果分类=${second.kind} 客户端格式错误=${second.errorText || "无"} 提示原文=${second.toastText || second.fatalText || "无"} 面板已关闭=${second.recoveryVisibleAfter ? "否" : "是"} 未进游戏=${second.enteredGame ? "否" : "是"} 第二窗口凭据守恒=${second.storageDiff?.localSame === true && second.storageDiff?.sessionSame === true ? "是" : "否"} 第一窗口错误现场保留=${/请输入有效的存档恢复码/.test(second.firstErrorText) ? "是" : "否"}`);
        saveResult(testInfo);
      });
    } catch (err) {
      log("执行异常", String(err?.message ?? err).slice(0, 200));
      obs.error = String(err?.message ?? err).slice(0, 200);
      obs.problems.push(`执行异常：${obs.error}`);
    } finally {
      try {
        if (iso?.page && !iso.page.isClosed()) {
          await shot(iso.page, testInfo, "99-restored.png", "收尾：关闭隔离恢复码入口上下文前现场").catch((e) => log("收尾截图失败", String(e?.message ?? e).slice(0, 120)));
        }
        if (iso?.context) await closeIsolated(iso.context).catch(() => undefined);
        if (iso2?.context) await closeIsolated(iso2.context).catch(() => undefined);
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图=${shots.length} 张，异常=${badShots.length} 张；跳过行=${skippedRows.join("/") || "无"}`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    // ── 硬断言（0558 真实 UI 校验数据 + 0559 第二窗口真实恢复/两端状态）──
    expect(obs.iso?.ok === true, "隔离入口应加载到非 fatal 屏幕（legacy 恢复码入口）").toBe(true); // A1
    expect(obs.open?.ok === true, "应真实点击恢复码链接展开 [data-section=recovery] 输入区").toBe(true); // A2
    expect(obs.open?.state?.recoveryBox?.visible === true && Boolean(obs.open?.state?.input?.visible), "恢复码输入区应可见").toBe(true); // A3
    expect(obs.submit?.filled === true && obs.submit?.clicked === true, "应真实填写恢复码并点击「恢复存档并进入」").toBe(true); // A4
    expect(obs.submit?.inputKept === true && obs.submit?.inputValue === "rt_000000", "提交后输入框应保留 rt_000000").toBe(true); // A5
    expect(obs.submit?.errorText ?? "", "错误提示应严格匹配当前源码「请输入有效的存档恢复码（以 rt_ 开头）」").toMatch(/^请输入有效的存档恢复码（以 rt_ 开头）$/); // A6
    expect(obs.submit?.errorVisible === true, "恢复码错误提示应可见").toBe(true); // A7
    expect(obs.submit?.stillOnboard === true, "无效恢复码后应仍停留 onboard（恢复未成功、未进入连接/新号）").toBe(true); // A8
    expect(Boolean(obs.submit?.storage?.hasLocalToken || obs.submit?.storage?.hasSessionToken || obs.submit?.storage?.hasSessionRecover), "无效恢复码后不应写入 robrun.online.token/session/recover").toBe(false); // A9
    expect(summary.rows?.[ROW_0558]?.status ?? null, "RN-1127-0558 行应实际执行（executed）").toBe("executed"); // A10
    expect(obs.second?.isoOk === true && obs.second?.openOk === true && obs.second?.recoveryBoxVisible === true && obs.second?.inputVisible === true, "第二隔离窗口应到达同一 legacy 恢复码入口并展开输入区").toBe(true); // A11
    expect(obs.second?.mask?.shape ?? null, "第二窗口恢复码应符合当前源码 TOKEN_RE=/^rt_[0-9a-f]{16,64}$/i 的合法形状").toBe("valid-shape"); // A12
    expect(obs.second?.filled === true && obs.second?.clicked === true, "第二窗口应真实填写恢复码并点击「恢复存档并进入」").toBe(true); // A13
    expect(obs.second?.errorText ?? "", "格式合法恢复码不应被客户端 isValidRecoveryToken 拒绝（servers.ts:666-668）").toBe(""); // A14
    expect(obs.second?.recoveryVisibleAfter === false && obs.second?.enteredGame === false, "submitRecover 应 close 面板且未恢复进游戏/不生成重复角色（servers.ts:671,main.ts:1413-1416）").toBe(true); // A15
    expect(obs.second?.storageDiff?.localSame === true && obs.second?.storageDiff?.sessionSame === true && obs.second?.storageAfter?.hasLocalToken === false && obs.second?.firstStorage?.hasLocalToken === false, "两端 robrun.online.* 应守恒：recovering 未覆写本地主凭证（main.ts:1413-1414）").toBe(true); // A16
    expect(obs.second?.firstOnboardVisible === true && /^请输入有效的存档恢复码（以 rt_ 开头）$/.test(obs.second?.firstErrorText ?? ""), "第一窗口 0558 错误提示现场应在第二窗口恢复后保持不变").toBe(true); // A17
    expect(summary.rows?.[ROW_0559]?.status ?? null, "RN-1127-0559 第二窗口恢复与两端状态记录应实际执行（executed）").toBe("executed"); // A18
    expect(obs.problems, "执行基础设施问题列表应为空").toEqual([]); // A19
    expect(badShots.map((s) => s.name), "证据截图缺失或过小（>1KB）").toEqual([]); // A20
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A21
    expect(skippedRows, "零 skip：不应有任何 data-precondition 跳过行").toEqual([]); // A22
  });
});
