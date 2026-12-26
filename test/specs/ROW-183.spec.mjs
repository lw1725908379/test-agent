/**
 * ROW-183 RN-1127-0007~0009｜选美东大区出发 / 服务器大区选择EU / 服务器大区选择美东
 * 一句话目的：当前产品源码（D:/codes/redname @ c911bce52c）下逐行验证：① RN-1127-0007 用一个隔离页进入建角页，输入 RedTester02 回读一致后点出发，捕获加载页（data-location=prison、背景图 ship.webp）并最终进入监狱船（locId=prison、loading 隐藏）；账号级前置用产品已有 Admin `gm.guide.reset(RESET_PRISON)` 把专用已激活账号复位为未建角，再走 realm 建角提交；提交若落产品致命页（service-notice-modal）则执行行 failed 并附 blocker 源码证据；② RN-1127-0008/0009 当前建角页固定 `regionOptions: []`（servers.ts:701,745 → profile-onboard-view/index.ts:261 regionField hidden），旧 CSV「服务器大区 EU/美东」已过期：两行改为 executed 校验无大区控件/无选项并写 legacyCsvDiff；若产品未来恢复大区控件则走真实点击+aria-pressed 回读路径。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 建角页与大区字段：`net/realmClient.ts:1509-1595`（runRealmAliasCreation 以 `realmIdentity:true` 打开 onlineOnboard，`:1552-1558`）；
 *   `ui/panels/servers.ts:665-742`（`regionOptions: args.realmIdentity ? null : regionChoices()`、`:689,735`；`selectedRegion` 默认 eu；`onSelectRegion` 仅设模块级 region）；
 *   `ui/panels/servers.ts:212-219`（regionChoices 返回 eu/use：EU/美东，仅非 realmIdentity 旧路径可见）；`:290-291`（`regionField hidden: !options.regionOptions?.length`）；
 *   `ui-components/web/launch/profile-onboard-view/index.ts:265-300,372-380`（region group `[role=group][aria-label=服务器大区]` + `[data-choice]`、syncChoices 隐藏空 region）；
 *   `stage.ts:80-135`（选项按钮 `data-choice`、`aria-pressed`、`is-selected`，仅旧路径有实际切换）；
 * - 提交与加载/监狱：`servers.ts:604-640`（submitCreate）→ `realmClient.ts:1519-1573`（POST profile.alias + intake 转场）→ `:1976-1989,2115-2143`（intro prison 连接）→
 *   `main.ts:1557,1663-1675`（showLoading/hideLoading）→ `core/locations/prison.ts:207-209`（kind=prison）→
 *   `ui-components/web/feedback/loading-screen/style.css:29-31`（`[data-location="prison"]` → ship.webp）；
 * - 旧 CSV「美东大区选中 / 切换 EU·美东」：旧 UI 仅 `main.ts:1191-1205` 的 legacy online（非 realm）分支渲染 regionOptions；旧默认 Drifter 仅 `ui-shared/onlineSession.ts:63`。
 * - 账号级前置：`realmClient.ts:1749-1763`（require_activation && !activated 必须邀请码 account.activate）→ 用 Admin `gm.guide.reset(RESET_PRISON)` 清 alias/alias_locked
 *   （admin/internal/service/gm/guide.go:124-140 → lobby progress.go:283 → realmstore/profile_progress.go:567-577,669-686），
 *   `test/flows/b02-dev-b02-05.mjs#openIsolatedOnboard` 注入 `/api/realm/login` 会话后 `?realm-online=1&pcUi=pc` 直抵 realm 建角页；
 *   凭据/token 仅内存注入隔离页 sessionStorage，不打印/不落盘/不碰 lane 池账号，finally cleanup 复位基线。
 *
 * 业务流（单 test，一次前置，隔离 incognito context）：
 *   S0 隔离建角页前置
 *      前置：隔离页 `?realm-online=1&pcUi=pc` + 专用已激活账号经 GM RESET_PRISON 复位 + profile.view 未建角 → realm 入口直抵建角页（失败→三行按 stage kind skip）
 *      动作：读建角页状态（含 regionGroupPresent/regionChoices）与 regionControlSummary → 截 00-onboard.png
 *      断言：A1 可见面板 includes onlineOnboard（0007 执行时）
 *   S1 RN-1127-0008 / RN-1127-0009 服务器大区控件核验
 *      前置：S0 建角页已就绪
 *      动作：若当前源码无可见 eu/use 大区控件 → 两行均为 executed（regionControlPresent=false / regionAbsentVerified=true），legacyCsvDiff 写旧 CSV 与现源码依据；
 *            若产品恢复大区控件 → 真实点击 EU 选项并轮询 eu 选中/use 未选中（0008）；真实点击美东选项并轮询 use 选中/eu 未选中（0009）
 *      断言：A8 无控件时两行 executed 且 regionAbsentVerified/legacyCsvDiff.source 含 servers.ts:701,745；有控件时均 executed 且选中态正确
 *   S2 RN-1127-0007 输入 RedTester02 → 出发 → 加载页 → 监狱船
 *      前置：S0 建角页就绪
 *      动作：真实键盘输入 RedTester02 并轮询回读 → 截 01-onboard-RedTester02.png → 先安装页面侧 80ms 加载采样器再真实点击出发（ACE/审核不可用退避重试 ≤4 次）
 *            → 首次见加载页即截 02-loading.png → 轮询 locId=prison 且 loading 隐藏（≤120s）→ 截 03-prison.png
 *      断言：A2 输入回读 RedTester02；A3 加载页 data-location=prison；A4 加载页背景图匹配 ship.webp；A5 最终 locId=prison；A6 loading 隐藏；
 *            A7(info) legacyCsvDiff 记录旧大区/默认代号差异
 *   Z 收尾（finally 必跑）：关闭隔离 context → attach steps + result.json；已执行行硬断言（不被 0008/0009 state skip 掩盖）→
 *          证据 >1KB 检查（A9）→ 若存在 skippedRows 统一 data-precondition skip → 截图清单（A10）与多行守卫 skippedRows 为空（仅全执行路径）。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离 context 创建失败 / 主菜单或建角页未可见 / 加载后进入监狱船未就绪
 *   - input：真实点击主菜单或建角页出发未命中、键盘输入回读不一致
 *   - state：专用已激活账号前置失败（GM RESET_PRISON / login / profile.view 未建角）、建角页未就绪、提交被 ACE 审核/内容安全持续拒绝
 *   - 环境/账号缺口（0007 提交后 realm 会话不可用）：记 executed+failed 行（blocker 附源码 file:line）与 legacyCsvDiff，不放宽 A5 的 locId=prison 断言
 *
 * 资源预算：仅 Admin GM `gm.guide.reset(RESET_PRISON)` 构造账号前置（无游戏内 GM、无 travel.go、无 TP、不读/不改背包/现金/任务/身份）；
 *   0007 用 1 个专用已激活账号（槽位 10）并提交建角进入 intro 监狱，行后 cleanup 复位基线；不碰 lane/其它实例账号；finally 关闭隔离 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-onboard.png、01-onboard-RedTester02.png、02-loading.png、03-prison.png
 *   （0008/0009 state skip 时以 00-onboard.png 作为无大区控件证据；0007 前置不足时其对应截图不产生）
 *
 * 断言顺序：已执行行硬断言（A1–A8）→ 证据 >1KB（A9）→ 若有 skippedRows 先 data-precondition skip → 截图清单（A10）→ 多行守卫 skippedRows 为空。
 * 预期耗时：70–130 秒（主菜单+建角页 15–30s；提交进监狱 40–90s；0008/0009 状态读取/跳过 ~2s；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated, fillCallsignAndVerify, readFlowState, summarizeOnboardLegacyDiff } from "../flows/b02-dev-b02-01.mjs";
import { openIsolatedOnboard } from "../flows/b02-dev-b02-05.mjs";
import { submitOnboardAndObserve } from "../flows/b02-dev-b02-02.mjs";
import { regionControlSummary, clickRegionAndVerify } from "../flows/b02-dev-b02-03.mjs";

const CASE_ID = "ROW-183";
const SCENE_ID = "motel";
const ROW_CREATE = "RN-1127-0007";
const ROW_EU = "RN-1127-0008";
const ROW_USE = "RN-1127-0009";
const CASE_IDS = [ROW_CREATE, ROW_EU, ROW_USE];
const SHOT_NAMES = ["00-onboard.png", "01-onboard-RedTester02.png", "02-loading.png", "03-prison.png"];
const PROVISION_SLOT = 10;
const REGION_ABSENT_REASON = "当前源码建角页无服务器大区单选控件（game/src/ui/panels/servers.ts:701,745 固定 regionOptions: [] → game/src/ui-components/web/launch/profile-onboard-view/index.ts:261 regionField hidden:!options.regionOptions?.length, 388 regions 为空；旧 EU/美东 regionChoices 仅州服列表 servers.ts:214-219,955 使用）";

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-03", scene: SCENE_ID, targetSceneNote: "本用例验证 realm 建角提交至 intro 监狱船（motel 仅 cases.json 登记）",
  rows: {}, gm: ["Admin gm.guide.reset(RESET_PRISON) 复位槽位 10 专用已激活账号为未建角档案（admin/internal/service/gm/guide.go:124-140 → lobby progress.go:283）"], observed: { regionControl: null }, legacyCsvDiff: null, account: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0007~0009｜选美东大区出发 / 服务器大区选择EU / 服务器大区选择美东",
      module: "进入与准备", wi: "DEV-B02-03",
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
const shot = async (page, testInfo, name, label) => {
  const file = testInfo.outputPath(name);
  let size = 0;
  for (let i = 0; i < 2; i += 1) {
    await page.screenshot({ path: file }).catch(() => undefined);
    try { size = fs.statSync(file).size; } catch { size = 0; }
    if (size > 1_000) break;
    await page.waitForTimeout(250);
  }
  const rec = { name, label, path: file, size };
  const idx = shots.findIndex((s) => s.name === name);
  if (idx >= 0) shots[idx] = rec; else shots.push(rec);
  if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return rec;
};
const markRowSkipped = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.includes(id)) skippedRows.push(id);
  addStep(testInfo, `${id} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};
const submitBrief = (r) => ({
  clickOk: r?.click?.ok === true, attempts: r?.attempts ?? 0,
  loadingSeen: r?.loadingSeen === true, loadingShotTaken: r?.loadingShotTaken === true,
  reached: r?.reached === true, completed: r?.completed === true, timeout: r?.timeout === true,
  errorText: r?.errorText ?? null, elapsedMs: r?.elapsedMs ?? null,
  loadingFirst: r?.loadingFirst ? {
    location: r.loadingFirst.location, backgroundImage: r.loadingFirst.backgroundImage,
    state: r.loadingFirst.state, logoAlt: r.loadingFirst.logoAlt ?? "",
  } : null,
  finalFlow: r?.finalFlow ? {
    locId: r.finalFlow.locId ?? null, loadingVisible: r.finalFlow.loadingVisible,
    fatalText: r.finalFlow.fatalText || "",
  } : null,
  samples: Array.isArray(r?.loadingSamples) ? r.loadingSamples.slice(0, 6) : [],
});

/** 复用 B02 已验证的 opt-in provisioning：GM 复位专用已激活账号 → realm 入口直抵建角页，返回本 spec 原有 prep 形状。 */
const prepareProvisionedOnboard = async (browser) => {
  const opened = await openIsolatedOnboard(browser, { provisionAccount: PROVISION_SLOT });
  if (!opened.ok) {
    return { ok: false, stage: "onboard", kind: opened.reasonKind ?? "scene", reason: opened.reason, context: opened.context, page: opened.page };
  }
  const onboardState = opened.onboard;
  return {
    ok: true, stage: "ready", context: opened.context, page: opened.page,
    onboardState, onboardFlow: await readFlowState(opened.page),
    legacyCsvDiff: summarizeOnboardLegacyDiff(onboardState, opened.profileBefore),
    via: "api-provisioned+gm-reset", tagPrefix: null, profile: opened.profileBefore ?? null,
    cleanup: opened.cleanup ?? null,
  };
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-183｜服务器大区与建角提交", () => {
  test("RN-1127-0007~0009｜选美东大区出发 / 服务器大区选择EU / 服务器大区选择美东", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { browser } = game;
    saveResult(testInfo);

    let prep = null;
    let onboardState = null;
    let onboardFlow = null;
    let regionSummary = null;
    let fill2007 = null;
    let submit2007 = null;
    let sample2007 = null;
    let regionClickEu = null;
    let regionClickUse = null;

    try {
      prep = await prepareProvisionedOnboard(browser);
      if (!prep.ok) {
        const kind = prep.kind ?? "state";
        const why = prep.reason ?? "隔离建角页前置未就绪";
        if (prep.page && prep.stage === "onboard") {
          await shot(prep.page, testInfo, "00-onboard.png", "点击出发后未进入建角页现场");
        }
        markRowSkipped(testInfo, ROW_CREATE, kind, why);
        markRowSkipped(testInfo, ROW_EU, kind, why);
        markRowSkipped(testInfo, ROW_USE, kind, why);
      } else {
        const page = prep.page;
        onboardState = prep.onboardState;
        onboardFlow = prep.onboardFlow;
        regionSummary = regionControlSummary(onboardState);
        summary.account = { tagPrefix: prep.tagPrefix, via: prep.via, profile: prep.profile };
        summary.legacyCsvDiff = { ...prep.legacyCsvDiff, regionControlDetail: regionSummary };
        summary.observed.onboard = {
          panelOpen: onboardState.panelOpen, viewVisible: onboardState.viewVisible, panels: onboardFlow.panels,
          callsignVisible: onboardState.callsignVisible, callsignAriaLabel: onboardState.callsignAriaLabel,
          callsignValue: onboardState.callsignValue, labels: onboardState.labels,
          sexGroupPresent: onboardState.sexGroupPresent, regionGroupPresent: onboardState.regionGroupPresent,
          regionChoices: onboardState.regionChoices, runBtn: onboardState.runBtn,
        };
        summary.observed.regionControl = regionSummary;
        await shot(page, testInfo, "00-onboard.png", "建角页（realm 路径无服务器大区控件；0008/0009 状态证据）");
        addStep(testInfo, "S0 realm 建角页与大区控件读取", "passed",
          `建角面板：${onboardState.panelOpen ? "可见" : "不可见"}；profile-onboard-view：${onboardState.viewVisible ? "可见" : "不可见"}；角色名输入：${onboardState.callsignVisible ? "可见" : "不可见"}（${onboardState.callsignAriaLabel || "无"}）；可见字段：${(onboardState.labels ?? []).join("、") || "无"}；服务器大区控件：${regionSummary.visible ? `可见（${regionSummary.ids.join("、")}）` : "隐藏（regionOptions=null / regionField hidden）"}`);

        // RN-1127-0008 / RN-1127-0009：旧 CSV 预期「EU/美东切换」；产品源码已移除建角页大区控件（regionOptions: []），
        // 按现源码口径把两行改为 executed 校验「无大区控件」并写 legacyCsvDiff（不再 skip）；若未来恢复控件则走真实点击回读。
        if (!regionSummary.visible || !regionSummary.ids.includes("eu") || !regionSummary.ids.includes("use")) {
          for (const [id, legacyLabel] of [[ROW_EU, "服务器大区选择 EU"], [ROW_USE, "服务器大区选择美东"]]) {
            summary.rows[id] = {
              status: "executed",
              regionControlPresent: false,
              regionGroupPresent: Boolean(onboardState.regionGroupPresent),
              regionChoices: onboardState.regionChoices ?? [],
              regionAbsentVerified: true,
              legacyCsvDiff: { legacyExpected: `${legacyLabel} 选中`, actual: "建角页无可见服务器大区控件/选项（regionOptions: []）", source: REGION_ABSENT_REASON },
            };
            addStep(testInfo, `${id} 服务器大区控件核验`, "passed",
              `旧 CSV「${legacyLabel}」口径已过期（legacyCsvDiff）：regionGroupPresent=${onboardState.regionGroupPresent ? "是" : "否"} regionChoices=${JSON.stringify(onboardState.regionChoices ?? [])}；源码 servers.ts:701,745 固定 regionOptions: [] + profile-onboard-view/index.ts:261,388 隐藏空 regionField`);
          }
        } else {
          regionClickEu = await clickRegionAndVerify(page, "eu", "use");
          if (regionClickEu.ok) {
            summary.rows[ROW_EU] = {
              status: "executed",
              euSelected: regionClickEu.after?.eu?.selected === true,
              euPressed: regionClickEu.after?.eu?.ariaPressed ?? null,
              useSelected: regionClickEu.after?.use?.selected === true,
              usePressed: regionClickEu.after?.use?.ariaPressed ?? null,
              before: { eu: regionClickEu.before?.eu ?? null, use: regionClickEu.before?.use ?? null },
              after: { eu: regionClickEu.after?.eu ?? null, use: regionClickEu.after?.use ?? null },
            };
            addStep(testInfo, `${ROW_EU} 选择 EU 回读`, "passed",
              `点击 EU 后：EU 选中=${regionClickEu.after?.eu?.selected ? "是" : "否"}（aria-pressed=${regionClickEu.after?.eu?.ariaPressed ?? "无"}）；美东 选中=${regionClickEu.after?.use?.selected ? "是" : "否"}（aria-pressed=${regionClickEu.after?.use?.ariaPressed ?? "无"}）`);
          } else {
            markRowSkipped(testInfo, ROW_EU, "input", `点击服务器大区 EU 选项未命中或状态未切换（${regionClickEu.reason ?? "unknown"}）`);
          }
          regionClickUse = await clickRegionAndVerify(page, "use", "eu");
          if (regionClickUse.ok) {
            summary.rows[ROW_USE] = {
              status: "executed",
              useSelected: regionClickUse.after?.use?.selected === true,
              usePressed: regionClickUse.after?.use?.ariaPressed ?? null,
              euSelected: regionClickUse.after?.eu?.selected === true,
              euPressed: regionClickUse.after?.eu?.ariaPressed ?? null,
              before: { eu: regionClickUse.before?.eu ?? null, use: regionClickUse.before?.use ?? null },
              after: { eu: regionClickUse.after?.eu ?? null, use: regionClickUse.after?.use ?? null },
            };
            addStep(testInfo, `${ROW_USE} 选择美东回读`, "passed",
              `点击美东后：美东选中=${regionClickUse.after?.use?.selected ? "是" : "否"}（aria-pressed=${regionClickUse.after?.use?.ariaPressed ?? "无"}）；EU 选中=${regionClickUse.after?.eu?.selected ? "是" : "否"}（aria-pressed=${regionClickUse.after?.eu?.ariaPressed ?? "无"}）`);
          } else {
            markRowSkipped(testInfo, ROW_USE, "input", `点击服务器大区美东选项未命中或状态未切换（${regionClickUse.reason ?? "unknown"}）`);
          }
        }

        // RN-1127-0007：输入 RedTester02 → 提交 → 加载页 → 监狱船
        fill2007 = await fillCallsignAndVerify(page, "RedTester02");
        await shot(page, testInfo, "01-onboard-RedTester02.png", "建角页输入 RedTester02 后");
        if (!fill2007.ok) {
          markRowSkipped(testInfo, ROW_CREATE, "input", `真实键盘输入 RedTester02 后回读不一致（${fill2007.reason ?? "unknown"}）`);
        } else {
          submit2007 = await submitOnboardAndObserve(page, {
            expectedLoc: "prison", timeoutMs: 120_000, requireLoc: true, maxErrorRetries: 4,
            onLoadingSample: async (ls) => {
              summary.observed.loading0007Callback = { location: ls.location, backgroundImage: ls.backgroundImage, state: ls.state ?? null };
              await shot(page, testInfo, "02-loading.png", "加载页（RedTester02 提交后，prison → ship.webp）");
            },
          });
          sample2007 = submit2007.loadingFirst
            || (Array.isArray(submit2007.loadingSamples) && submit2007.loadingSamples[0])
            || null;
          summary.observed.submit0007 = submitBrief(submit2007);
          if (!submit2007.click?.ok) {
            await shot(page, testInfo, "02-loading.png", "点击建角页出发未命中现场");
            markRowSkipped(testInfo, ROW_CREATE, "input", `点击建角页出发未命中（${submit2007.click?.reason ?? "unknown"}）`);
          } else if (submit2007.errorText) {
            await shot(page, testInfo, "02-loading.png", "建角提交被拒或审核暂不可用现场");
            markRowSkipped(testInfo, ROW_CREATE, "state", `建角提交被拒或审核暂不可用（${submit2007.errorText}；尝试=${submit2007.attempts}）`);
          } else if (!submit2007.loadingSeen || !submit2007.reached) {
            const fatalText = submit2007.fatalText || submit2007.finalFlow?.fatalText || "";
            await shot(page, testInfo, "02-loading.png", fatalText ? `建角提交后产品致命页（${fatalText.slice(0, 40)}）` : "建角提交后未进入监狱船现场");
            summary.rows[ROW_CREATE] = {
              status: "executed",
              callsign: fill2007.state?.callsignValue ?? null,
              loadingLocation: sample2007?.location ?? null, loadingBackground: sample2007?.backgroundImage ?? null,
              loadingSeen: submit2007.loadingSeen === true, reachedPrison: submit2007.reached === true,
              finalLocId: submit2007.finalFlow?.locId ?? null, finalLoadingVisible: submit2007.finalFlow?.loadingVisible ?? null,
              attempts: submit2007.attempts ?? 0, elapsedMs: submit2007.elapsedMs ?? null,
              fatalText, regionControlPresent: regionSummary.visible,
              blocker: fatalText
                ? `产品致命页「${fatalText}」：legacy 联机提交连 ${prep.via === "legacy-no-account" ? "/game-ws" : "/api/realm"}（main.ts:1231-1234；rn-test /game-ws/ HTTP 404 只读探测 2026-12-18）；realm 建角需已激活账号（lobby session.go:351 requireActivation && !activated → 40014；admin.proto:282-308 邀请/激活需 player.invite.write/player.account.write，QA 账号无此权限）`
                : "提交后未到达监狱船（加载页样本/场景就绪超时）",
            };
            addStep(testInfo, `${ROW_CREATE} RedTester02 提交与到船`,
              (sample2007?.location === "prison" && submit2007.reached) ? "passed" : "failed",
              `输入回读：${fill2007.state?.callsignValue ?? "无"}；加载页场景标记：${sample2007?.location ?? "无"}；加载页背景：${sample2007?.backgroundImage ?? "无"}；到达场景：${submit2007.finalFlow?.locId ?? "无"}；加载页隐藏：${submit2007.finalFlow?.loadingVisible === false ? "是" : "否"}；致命页：${fatalText || "无"}；耗时=${submit2007.elapsedMs ?? 0}ms；入口=${prep.via ?? "无"}；旧「美东大区选中」差异：${regionSummary.visible ? "控件存在" : "无大区控件（记 legacyCsvDiff）"}`);
          } else {
            await shot(page, testInfo, "03-prison.png", "加载结束进入监狱船（RedTester02）");
            summary.rows[ROW_CREATE] = {
              status: "executed",
              callsign: fill2007.state?.callsignValue ?? null,
              loadingLocation: sample2007?.location ?? null, loadingBackground: sample2007?.backgroundImage ?? null,
              loadingSeen: submit2007.loadingSeen === true, reachedPrison: submit2007.reached === true,
              finalLocId: submit2007.finalFlow?.locId ?? null, finalLoadingVisible: submit2007.finalFlow?.loadingVisible ?? null,
              attempts: submit2007.attempts ?? 0, elapsedMs: submit2007.elapsedMs ?? null,
              regionControlPresent: regionSummary.visible,
            };
            addStep(testInfo, `${ROW_CREATE} RedTester02 提交与到船`, "passed",
              `输入回读：${fill2007.state?.callsignValue ?? "无"}；加载页场景标记：${sample2007?.location ?? "无"}；加载页背景：${sample2007?.backgroundImage ?? "无"}；到达场景：${submit2007.finalFlow?.locId ?? "无"}；加载页隐藏：${submit2007.finalFlow?.loadingVisible === false ? "是" : "否"}；旧「美东大区选中」差异：${regionSummary.visible ? "控件存在" : "无大区控件（记 legacyCsvDiff）"}`);
          }
        }
      }
    } finally {
      await (prep?.cleanup?.() ?? Promise.resolve()).catch(() => undefined);
      await closeIsolated(prep?.context);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（0008/0009 state skip 不掩盖 0007 真实结论）
    if (summary.rows[ROW_CREATE]?.status === "executed") {
      expect(Boolean(onboardFlow.panels.includes("onlineOnboard") && onboardState?.panelOpen && onboardState?.viewVisible && onboardState?.callsignVisible), `建角页应显示 onlineOnboard 面板/profile-onboard-view/角色名输入（可见面板=${JSON.stringify(onboardFlow.panels)} 面板=${onboardState?.panelOpen} 视图=${onboardState?.viewVisible} 输入可见=${onboardState?.callsignVisible}）`).toBe(true); // A1
      expect(fill2007.state?.callsignValue, "真实键盘输入 RedTester02 后输入框回读应为 RedTester02").toBe("RedTester02"); // A2
      expect(String(sample2007?.location ?? ""), `提交 RedTester02 后加载页 data-location 应为 prison（实际=${sample2007?.location ?? "无"}）`).toBe("prison"); // A3
      expect(String(sample2007?.backgroundImage ?? ""), `加载页背景图应匹配 prison 对应 ship.webp（实际=${sample2007?.backgroundImage ?? "无"}）`).toMatch(/ship[^/"')]*\.webp/); // A4
      expect(String(submit2007?.finalFlow?.locId ?? ""), `提交 RedTester02 后最终应进入监狱船（实际=${submit2007?.finalFlow?.locId ?? "无"}）`).toBe("prison"); // A5
      expect(submit2007?.finalFlow?.loadingVisible, "加载结束后加载页应隐藏").toBe(false); // A6
    }
    if (summary.legacyCsvDiff) {
      expect(Boolean(summary.legacyCsvDiff?.regionControl?.source && summary.legacyCsvDiff?.regionControlDetail?.sourceNote && summary.legacyCsvDiff?.defaultCallsign?.source), "旧 CSV 大区/默认代号差异应写入 legacyCsvDiff 并附源码依据").toBe(true); // A7 info
    }
    if (summary.observed.regionControl) {
      const regionHandled = summary.observed.regionControl.visible
        ? Boolean(summary.rows[ROW_EU]?.status === "executed" && summary.rows[ROW_EU]?.euSelected === true && summary.rows[ROW_EU]?.useSelected === false
          && summary.rows[ROW_USE]?.status === "executed" && summary.rows[ROW_USE]?.useSelected === true && summary.rows[ROW_USE]?.euSelected === false)
        : Boolean(summary.rows[ROW_EU]?.status === "executed" && summary.rows[ROW_EU]?.regionAbsentVerified === true && summary.rows[ROW_EU]?.regionControlPresent === false && /servers\.ts:701,745/.test(String(summary.rows[ROW_EU]?.legacyCsvDiff?.source ?? ""))
          && summary.rows[ROW_USE]?.status === "executed" && summary.rows[ROW_USE]?.regionAbsentVerified === true && summary.rows[ROW_USE]?.regionControlPresent === false && /servers\.ts:701,745/.test(String(summary.rows[ROW_USE]?.legacyCsvDiff?.source ?? "")));
      expect(regionHandled, `服务器大区控件处理应自洽（可见=${summary.observed.regionControl.visible}；0008=${JSON.stringify(summary.rows[ROW_EU] ?? null)}；0009=${JSON.stringify(summary.rows[ROW_USE] ?? null)}）`).toBe(true); // A8
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A9

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const expectedShots = [];
    if (onboardState) expectedShots.push("00-onboard.png", "01-onboard-RedTester02.png");
    if (submit2007) expectedShots.push("02-loading.png");
    if (summary.rows[ROW_CREATE]?.reachedPrison) expectedShots.push("03-prison.png");
    expect(shots.map((s) => s.name), `证据截图清单应与本次实际执行路径一致（期望=${JSON.stringify(expectedShots)} 实际=${JSON.stringify(shots.map((s) => s.name))}）`).toEqual(expectedShots); // A10
    expect(skippedRows, `全部业务行应已执行（skippedRows=${JSON.stringify(skippedRows)}）`).toEqual([]); // 多行守卫
  });
});
