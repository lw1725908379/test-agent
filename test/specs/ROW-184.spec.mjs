/**
 * ROW-184 RN-1127-0010｜代号输入框为空时点出发
 * 一句话目的：用隔离 incognito 页面 + 一次性随机 dev 账号进入 realm 建角页，真实键鼠清空「角色代号」输入框（回读为空）后点击「出发」，硬断言仍停留建角页、代号输入处错误提示可见且非空、加载页未出现、未进入场景且 URL 未变化（按钮未进入「连接中…」锁定）；旧 CSV 的「服务器大区」/默认 Drifter 差异仅记 legacyCsvDiff info，不硬判旧 UI。
 *
 * 产品源码依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 空名校验：`core/data/nickname.ts:9-31`（NICKNAME_MIN=3；nicknameError("")=「昵称至少需要 3 个字符」）；
 *   `ui/panels/servers.ts:252-257`（checkCallsign：trimmed=raw.trim() → nicknameError → setError → null）；
 * - 提交拦截：`ui/panels/servers.ts:604-616`（submitCreate：trimmed===null 直接 return，不设 submitting、不调用 onSubmit、不关面板、不连接场景）；
 * - 输入回调：`ui/panels/servers.ts:703-713`（onCallsignInput 清空时清错，提交时才显示长度错误）；
 * - 错误节点：`ui-components/web/launch/profile-onboard-view/index.ts:248-249,447`（callsignField 内 `.rn-pc-profile-onboard-err[role="alert"]`，setCallsignError 写文本）；
 *   `ui-components/web/launch/profile-onboard-view/style.css:268-283`（`:empty{display:none}`）；
 * - 建角页打开与默认输入：`realmClient.ts:1509-1595,1866-1884`；`servers.ts:665-742`；新档案 `profile.name=""`（`redname-server/services/lobby/internal/repo/realmstore/profile_progress.go:683`）；
 * - 未提交成功不会进入加载/场景：`realmClient.ts:1869-1884,1976-1989,2115-2143` 仅在 runRealmAliasCreation resolve 后继续；
 * - 一次性 dev 账号：`redname-server/services/lobby/internal/ingress/http.go:235-250` → `repo/account/mysql.go:204-224`（Development + dev_login 自动建号）；凭据/token 只内存注入隔离页 sessionStorage，不打印/不落盘/不碰 lane 池账号。
 *
 * 业务流（单 test，一次前置，隔离 incognito context）：
 *   S0 隔离建角页前置
 *      前置：隔离页裸 `/game/?realm-online=1` + 一次性 dev 账号 + profile.view 未建角 + 点击主菜单「出发」进入建角页（失败→state/input/scene skip）
 *      动作：读建角页状态 → 截 00-onboard.png
 *      断言：A1 可见面板 includes onlineOnboard；A2 profile-onboard-view/角色名输入可见
 *   S1 清空角色代号
 *      前置：S0 建角页就绪
 *      动作：真实点击输入框 → Ctrl+A → Backspace → pollUntil 输入值为空（≤3s）→ 截 01-empty-before-submit.png
 *      断言：A3 清空后输入框回读为空
 *   S2 空代号点出发（负面观察 1.2s）
 *      前置：S1 输入为空；真实点击「出发」命中（失败→input skip）
 *      动作：点击前安装页面侧 80ms 加载采样器 → 真实点击 [data-role=run] → 观察 1.2s 期间轮询 loading 与错误提示 → 截 02-empty-after-submit.png → 停采样器
 *      断言：A4 仍停留建角页（面板 includes onlineOnboard）；A5 loading 不可见；A6 代号错误提示可见且文本非空；
 *            A7 未发生跳转/未进场景（loadingSeen=false、locId 空、URL 未变、出发按钮未进入「连接中…」）；
 *            A8(info) legacyCsvDiff 记录旧大区/默认代号差异
 *      证据：00-onboard.png、01-empty-before-submit.png、02-empty-after-submit.png
 *   Z 收尾（finally 必跑）：关闭隔离 context → attach steps + result.json；若行前置跳过则 data-precondition skip；
 *          证据 >1KB 与截图清单（A9）→ 单行守卫 skippedRows 为空。
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离 context 创建失败 / 主菜单或建角页未可见 / 页面致命错误
 *   - input：真实键盘清空未命中或焦点被遮挡、点击建角页「出发」未命中
 *   - state：一次性 dev 账号登录失败（dev_login 未开启/注册关闭/需激活）、档案非未建角、点击主菜单出发未进入建角页
 *
 * 资源预算：无 GM、无 travel.go、无 TP、不读/不改背包/现金/任务/身份；本用例不提交建角（仅留 1 个一次性空档案 dev 账号，已获总控授权；不碰 lane/池账号）；finally 关闭隔离 context。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-onboard.png、01-empty-before-submit.png、02-empty-after-submit.png
 *
 * 断言顺序：已执行行硬断言（A1–A8）→ 若有 skippedRows 先 data-precondition skip → 证据 >1KB 与截图清单（A9）→ 单行守卫 skippedRows 为空。
 * 预期耗时：30–60 秒（主菜单启动 10–30s；一次性账号登录/建角页 5–20s；清空/点击/观察 3s；截图 ~3s；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { prepareIsolatedOnboard, closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import { clearCallsignToEmpty, submitEmptyAndObserve } from "../flows/b02-dev-b02-04.mjs";

const CASE_ID = "ROW-184";
const SCENE_ID = "motel";
const ROW_EMPTY = "RN-1127-0010";
const CASE_IDS = [ROW_EMPTY];
const SHOT_NAMES = ["00-onboard.png", "01-empty-before-submit.png", "02-empty-after-submit.png"];

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: "DEV-B02-04", scene: SCENE_ID, targetSceneNote: "本用例只验证 realm 建角页空代号拦截，不进入场景（motel 仅 cases.json 登记）",
  rows: {}, gm: [], observed: {}, legacyCsvDiff: null, account: null,
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseIds: CASE_IDS,
      name: "RN-1127-0010｜代号输入框为空时点出发",
      module: "进入与准备", wi: "DEV-B02-04",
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
const onboardBrief = (st) => ({
  panelOpen: st?.panelOpen === true, viewVisible: st?.viewVisible === true,
  callsignPresent: st?.callsignPresent === true, callsignVisible: st?.callsignVisible === true,
  callsignAriaLabel: st?.callsignAriaLabel ?? "", callsignValue: st?.callsignValue ?? null,
  labels: Array.isArray(st?.labels) ? st.labels : [],
  regionGroupPresent: st?.regionGroupPresent === true,
  runBtn: st?.runBtn ? { visible: st.runBtn.visible === true, text: st.runBtn.text ?? "", busy: st.runBtn.busy === true, ariaBusy: st.runBtn.ariaBusy ?? "", disabled: st.runBtn.disabled ?? null } : null,
  errorVisible: st?.errorVisible === true, errorText: st?.errorText ?? "",
  loadingVisible: st?.loadingVisible === true, locId: st?.locId ?? null,
});

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-184｜空代号点出发拦截", () => {
  test("RN-1127-0010｜代号输入框为空时点出发", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { browser } = game;
    saveResult(testInfo);

    let prep = null;
    let cleared = null;
    let submit = null;

    try {
      prep = await prepareIsolatedOnboard(browser, { menuTimeoutMs: 60_000, onboardTimeoutMs: 30_000, allowLegacyNoAccount: true });
      if (!prep.ok) {
        if (prep.page && prep.stage === "onboard") {
          await shot(prep.page, testInfo, "00-onboard.png", "点击出发后未进入建角页现场");
        }
        markRowSkipped(testInfo, ROW_EMPTY, prep.kind ?? "state", prep.reason ?? "隔离建角页前置未就绪");
      } else {
        const page = prep.page;
        summary.account = { tagPrefix: prep.tagPrefix, via: prep.via, profile: prep.profile };
        summary.legacyCsvDiff = prep.legacyCsvDiff;
        summary.observed.onboardBefore = {
          ...onboardBrief(prep.onboardState), panels: prep.onboardFlow.panels,
          profile: prep.profile, legacyCsvDiff: prep.legacyCsvDiff,
        };
        await shot(page, testInfo, "00-onboard.png", "建角页（角色名/性别/出发可见，初始空档案）");

        // S1 清空角色代号
        cleared = await clearCallsignToEmpty(page);
        await shot(page, testInfo, "01-empty-before-submit.png", "清空角色代号后（输入框为空）");
        summary.observed.cleared = { ok: cleared.ok === true, reason: cleared.reason ?? null, callsignValue: cleared.after?.callsignValue ?? null };
        if (!cleared.ok) {
          markRowSkipped(testInfo, ROW_EMPTY, "input", `真实键鼠清空角色代号未命中（${cleared.reason ?? "unknown"}）`);
        } else {
          addStep(testInfo, "S1 清空角色代号", "passed", `点击输入框并全选删除后回读：${cleared.after?.callsignValue === "" ? "空" : `仍有内容（${cleared.after?.callsignValue ?? "无"}）`}`);

          // S2 空代号点出发并观察
          submit = await submitEmptyAndObserve(page, { observeMs: 1_200, settlePollMs: 120 });
          await shot(page, testInfo, "02-empty-after-submit.png", "空代号点出发后（仍停留建角页并显示错误提示）");
          const after = submit.after;
          const flowAfter = submit.flowAfter;
          const flowBefore = submit.flowBefore;
          summary.observed.submit = {
            clickOk: submit.click?.ok === true, clickReason: submit.click?.reason ?? null,
            loadingSeen: submit.loadingSeen === true, loadingSample: submit.loadingSample ?? null,
            loadingBeforeVisible: submit.loadingBefore?.visible === true,
            loadingAfterVisible: submit.loadingAfter?.visible === true,
            errorVisibleDuring: submit.errorVisibleDuring === true, errorTextDuring: submit.errorTextDuring ?? "",
            before: onboardBrief(submit.before), after: onboardBrief(after),
            flowBefore: flowBefore ? { panels: flowBefore.panels, loadingVisible: flowBefore.loadingVisible, locId: flowBefore.locId, urlPath: flowBefore.urlPath, href: flowBefore.href } : null,
            flowAfter: flowAfter ? { panels: flowAfter.panels, loadingVisible: flowAfter.loadingVisible, locId: flowAfter.locId, urlPath: flowAfter.urlPath, href: flowAfter.href, fatalText: flowAfter.fatalText || "" } : null,
            observeMs: submit.observeMs, elapsedMs: submit.elapsedMs,
            loadingSamples: Array.isArray(submit.loadingSamples) ? submit.loadingSamples.slice(0, 4) : [],
          };
          if (!submit.click?.ok) {
            markRowSkipped(testInfo, ROW_EMPTY, "input", `真实点击建角页「出发」未命中（${submit.click?.reason ?? "unknown"}）`);
          } else {
            const staysOnboard = Boolean(after?.panelOpen && after?.viewVisible && flowAfter?.panels?.includes("onlineOnboard"));
            const loadingHidden = submit.loadingSeen === false && after?.loadingVisible !== true && submit.loadingAfter?.visible !== true && flowAfter?.loadingVisible !== true;
            const errorShown = Boolean(after?.errorVisible && String(after?.errorText ?? "").trim().length > 0);
            const noNav = Boolean(submit.loadingSeen === false && !flowAfter?.locId && flowBefore?.urlPath === flowAfter?.urlPath
              && after?.runBtn?.ariaBusy !== "true" && after?.runBtn?.busy !== true && !/连接中/.test(String(after?.runBtn?.text ?? "")));
            summary.rows[ROW_EMPTY] = {
              status: "executed",
              clearedValue: cleared.after?.callsignValue ?? null,
              staysOnboard, panelOpen: after?.panelOpen === true, viewVisible: after?.viewVisible === true,
              panels: flowAfter?.panels ?? [],
              loadingSeen: submit.loadingSeen === true, loadingAfterVisible: submit.loadingAfter?.visible === true,
              flowLoadingVisible: flowAfter?.loadingVisible === true,
              locId: flowAfter?.locId ?? null, urlSame: flowBefore?.urlPath === flowAfter?.urlPath,
              errorVisible: after?.errorVisible === true, errorText: after?.errorText ?? "",
              errorVisibleDuring: submit.errorVisibleDuring === true,
              runBtnText: after?.runBtn?.text ?? "", runBtnAriaBusy: after?.runBtn?.ariaBusy ?? "", runBtnBusy: after?.runBtn?.busy === true,
              legacyCsvDiff: prep.legacyCsvDiff,
            };
            addStep(testInfo, `${ROW_EMPTY} 提交空代号并观察`, staysOnboard && loadingHidden && errorShown && noNav ? "passed" : "failed",
              `仍停留建角页：${staysOnboard ? "是" : "否"}；加载页出现：${submit.loadingSeen ? "是" : "否"}；场景：${flowAfter?.locId ?? "无"}；地址未变化：${flowBefore?.urlPath === flowAfter?.urlPath ? "是" : "否"}；错误提示：${errorShown ? `可见（${after?.errorText ?? ""}）` : "未显示"}；出发按钮：${after?.runBtn?.visible ? `${after?.runBtn?.text ?? ""}（忙碌=${after?.runBtn?.busy ? "是" : "否"}）` : "不可见"}`);
          }
        }
      }
    } finally {
      await closeIsolated(prep?.context);
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    // 已执行行硬断言（行级 skip 不掩盖其余判定）
    if (summary.rows[ROW_EMPTY]?.status === "executed") {
      expect(prep.onboardFlow.panels.includes("onlineOnboard"), "建角页可见面板应包含 onlineOnboard").toBe(true); // A1
      expect(Boolean(prep.onboardState?.panelOpen && prep.onboardState?.viewVisible && prep.onboardState?.callsignPresent && prep.onboardState?.callsignVisible && String(prep.onboardState?.callsignAriaLabel ?? "").includes("角色名")), `建角页应显示 profile-onboard-view 与角色名输入（面板=${prep.onboardState?.panelOpen} 视图=${prep.onboardState?.viewVisible} 输入=${{ present: prep.onboardState?.callsignPresent, visible: prep.onboardState?.callsignVisible }} aria=${prep.onboardState?.callsignAriaLabel ?? ""}）`).toBe(true); // A2
      expect(cleared.after?.callsignValue, "真实键鼠清空后角色代号输入框回读应为空").toBe(""); // A3
      expect(submit.flowAfter?.panels?.includes("onlineOnboard") ?? false, "空代号点出发后仍应停留建角页（可见面板 includes onlineOnboard）").toBe(true); // A4
      expect(submit.loadingAfter?.visible, "空代号点出发后加载页应不可见").toBe(false); // A5
      expect(Boolean(submit.after?.errorVisible && String(submit.after?.errorText ?? "").trim().length > 0), `代号输入处应显示可见且非空的错误提示（可见=${submit.after?.errorVisible} 文本=${submit.after?.errorText || "无"}）`).toBe(true); // A6
      expect(Boolean(submit.loadingSeen === false && !submit.flowAfter?.locId && submit.flowBefore?.urlPath === submit.flowAfter?.urlPath && submit.after?.runBtn?.ariaBusy !== "true" && submit.after?.runBtn?.busy !== true && !/连接中/.test(String(submit.after?.runBtn?.text ?? ""))), `空代号点出发不应进入加载页/场景，URL 不应变化且按钮不应锁定（loadingSeen=${submit.loadingSeen} loc=${submit.flowAfter?.locId ?? "无"} 地址前=${submit.flowBefore?.urlPath} 地址后=${submit.flowAfter?.urlPath} 按钮=${submit.after?.runBtn?.text ?? "无"} busy=${submit.after?.runBtn?.busy} ariaBusy=${submit.after?.runBtn?.ariaBusy ?? ""}）`).toBe(true); // A7
      expect(Boolean(summary.legacyCsvDiff?.regionControl?.source && summary.legacyCsvDiff?.defaultCallsign?.source), "旧 CSV 的服务器大区/默认代号差异应写入 legacyCsvDiff 并附源码依据").toBe(true); // A8 info
    }

    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((id) => `${id}:${summary.rows[id]?.kind ?? "state"}:${summary.rows[id]?.reason ?? ""}`).join("；")}）`);
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常或过小 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]); // A9
    expect(shots.map((s) => s.name), "证据截图清单应与约定一致").toEqual(SHOT_NAMES); // A10
    expect(skippedRows, "单行应执行，不得以 skip 充数").toEqual([]); // 单行守卫
  });
});
