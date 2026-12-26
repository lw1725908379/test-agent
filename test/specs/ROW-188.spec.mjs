/**
 * ROW-188 RN-1127-0071｜代号含连续空格
 * 一句话目的：在隔离 incognito 建角页用专用已激活账号（产品 GM 复位未建角）真实键盘输入「Red  Name」（中间两个连续空格），确认 nickname.ts 连续空格规则在代号输入处显示提示（当前源码「昵称不能包含两个或更多连续空格」），仍停留建角页、不进入加载页、服务端未建档，并记录实际提示与规则归类（旧 CSV 11.30 标记失败，不断言旧文案原文）。
 *
 * 设计原则：
 *   - 单 test 单行，独立隔离前置 `openIsolatedOnboard(browser,{provisionAccount:9})`：新 incognito context（空 localStorage/sessionStorage/cookies）
 *     + Admin `gm.guide.reset(RESET_PRISON)` 把槽位 9 专用已激活账号复位为未建角 → 同源 `POST /api/realm/login` 换会话（凭据/token 仅内存，不打印不落盘）
 *     → 确认档案未建角（profile.view 角色名为空、alias_locked=false）→ `?realm-online=1&pcUi=pc` 直抵 PC 建角页；
 *   - 真实键盘输入并回读输入框原样值（中间两个空格保留）；等待全部 `pollUntil` 产品状态驱动；
 *   - 点击「出发」后 1.3 秒观察窗：确认 loading 未出现（页面侧 80ms 采样器无样本）、错误节点
 *     `.rn-pc-profile-onboard-err[role=alert]` 可见且归类为 doubleSpace（nickname.ts:17「昵称不能包含两个或更多连续空格」；
 *     客户端 servers.ts:252-257 checkCallsign 先 trim 仍保留中间连续空格 → 拦截），仍停留建角页、locId=null、URL 未变，
 *     并 `/api/realm/profile.view` 权威确认未建档（name 为空、alias_locked=false）；
 *   - 硬断言只读产品状态/DOM 契约/服务端档案；提示原文按规则语义匹配，原文记 summary/result.json（旧 CSV 未给提示原文）；
 *   - 操作前后成对截图（>1KB）；`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首；结束复位账号基线并关闭孤立 context。
 *
 * 业务流（单 test 一次前置）：
 *   S0 公共说明：无 initTestEnv / 账号前置仅用 Admin gm.guide.reset(RESET_PRISON) / 无 travel.go / 无 TP（selfScene: `test.use({scene:false})` + cases.json `selfScene:true`）。
 *   ── RN-1127-0071：代号含连续空格 Red  Name ──
 *      前置：隔离 context + 槽位 9 专用已激活账号经 GM 复位后未建角；realm 入口 PC 建角页可见；否则 skipRow(state/scene/input)
 *      动作：真实键入 `Red  Name`（R-e-d-空格-空格-N-a-m-e）→ 回读输入框值 → 截 00-0071-onboard-filled.png
 *            → 安装加载采样器 → 真实点击「出发」→ 1.3s 观察窗 → 截 01-0071-after-submit.png → profile.view 权威回读
 *      断言：输入值=「Red  Name」；仍停留建角页；错误提示可见且归类为 doubleSpace；loading 未出现（采样为空）；
 *            locId=null、URL 未变；服务端档案 name 为空且 alias_locked=false（未建档）
 *      证据：00-0071-onboard-filled.png、01-0071-after-submit.png
 *      结果：记录实际提示原文与规则归类（写入 summary/legacyCsvDiff）；cleanup() 复位基线并关闭 context
 *   Z 收尾（finally）：cleanup() 复位专用账号基线并关闭孤立 context；attach(steps) + 写 result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离页面/realm 入口 PC 建角页加载失败（scene：场景/加载/建角页）
 *   - input：真实键盘输入回读失败、真实点击建角页「出发」未命中或被遮挡（input：loading/menu/焦点/option 前置未就绪）
 *   - state：专用账号 GM 复位/登录/激活态失败或档案已建角（state：身份/档案/专用账号 前置未满足）
 *   - inventory：不消耗（无背包/道具/物品操作）
 *
 * 资源预算：1 个专用已激活账号（槽位 9 → rn_qa_378；仅内存凭据，不落盘不打印）；不触碰 lane/其它实例账号；
 *   不消耗游戏内物品/容器/存档槽；仅 Admin gm.guide.reset(RESET_PRISON) 作账号前置，finally 复位基线；孤立 context 结束关闭。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-0071-onboard-filled.png、01-0071-after-submit.png
 *
 * 断言顺序：截图/落盘（增量 result.json）→ skippedRows 非空则 data-precondition skip（skip 不算 passed）→ 证据截图完整性
 *   → 0071（输入原样含连续空格/错误提示 doubleSpace 规则/停留建角页/无 loading/未建档/URL 未变）→ skippedRows 为空。
 * 预期耗时：隔离入口启动 10–30 秒 + 专用账号 GM 复位/登录/建角页 5–20 秒 + 输入/点击/观察 3 秒 + 2 张截图 ≈ 30–60 秒（test.setTimeout 240 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openIsolatedOnboard, enterCallsignAndRead,
  submitExpectReject, callsignLegacyDiff,
} from "../flows/b02-dev-b02-05.mjs";

const CASE_ID = "ROW-188";
const WI = "DEV-B02-08";
const ROW = {
  id: "RN-1127-0071", expect: "reject", text: "Red  Name", rule: "doubleSpace",
  shots: { filled: "00-0071-onboard-filled.png", after: "01-0071-after-submit.png" },
};
const EXPECTED_SHOTS = Object.values(ROW.shots);

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI,
  gm: ["Admin gm.guide.reset(RESET_PRISON) 复位槽位 9 专用已激活账号为未建角档案；admin/internal/service/gm/guide.go:124-140 → lobby progress.go:283；finally 复位回基线"],
  rows: {},
  legacyCsvDiff: {
    ...callsignLegacyDiff(),
    doubleSpace: "旧 CSV 11.30 结果标记失败且未给提示原文；当前源码 nickname.ts:17「昵称不能包含两个或更多连续空格」，servers.ts:252-257 checkCallsign 先 trim 仍保留中间双空格 → 建角页拦截并显示提示；只按规则语义断言，提示原文记 info。",
  },
  notes: ["输入值含两个连续空格原样保留；错误提示原文见 summary.rows['RN-1127-0071'].errorText。"],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0071｜代号含连续空格",
      module: "进入与准备",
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
    await page.waitForTimeout(300).catch(() => undefined);
  }
  if (size <= 1_000) throw new Error(`证据截图异常：${name}（${size} 字节）`);
  shots.push({ name, label, path: file, size });
  log("shot", name, `${size}B`, label);
  await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveResult(testInfo);
  return file;
};
const recordSkip = (testInfo, id, kind, reason) => {
  summary.rows[id] = { status: "skipped", kind, reason };
  if (!skippedRows.some((r) => r.id === id)) skippedRows.push({ id, kind, reason });
  addStep(testInfo, `${id} 前置跳过`, "skipped", `data-precondition(${kind})：${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-188｜角色代号校验", () => {
  test("RN-1127-0071｜代号含连续空格", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const browser = game.browser;
    saveResult(testInfo);

    try {
      const opened = await openIsolatedOnboard(browser, { provisionAccount: 9 });
      if (!opened.ok) {
        recordSkip(testInfo, ROW.id, opened.reasonKind, opened.reason);
      } else {
        const page = opened.page;
        try {
          addStep(testInfo, `${ROW.id} 前置建角页`, "passed", "隔离 incognito 专用已激活账号经 GM 复位后档案未建角，realm 入口建角页已就绪");
          const enter = await enterCallsignAndRead(page, ROW.text);
          if (!enter.ok) {
            await shot(page, testInfo, ROW.shots.filled, `${ROW.id} 输入失败现场`).catch(() => undefined);
            recordSkip(testInfo, ROW.id, "input", `代号输入回读失败：${enter.reason}`);
          } else {
            await shot(page, testInfo, ROW.shots.filled, `${ROW.id} 输入连续空格代号后、提交前建角页`);
            addStep(testInfo, `${ROW.id} 输入代号`, "passed", `输入框回读值「${ROW.text}」（共 ${[...ROW.text].length} 字符，中间两个连续空格）`);

            const res = await submitExpectReject(page, opened.session, { observeMs: 1_300 });
            await shot(page, testInfo, ROW.shots.after, `${ROW.id} 提交被代号校验拦截后的建角页`);
            if (!res.click?.ok) {
              recordSkip(testInfo, ROW.id, "input", `点击建角页「出发」未命中：${res.click?.reason || "unknown"}`);
            } else {
              const noCreation = Boolean(res.profileAfter?.ok && res.profileAfter.name === "" && res.profileAfter.aliasLocked === false);
              summary.rows[ROW.id] = {
                status: "executed",
                rowType: "reject",
                text: ROW.text,
                expectedRule: ROW.rule,
                inputValueBefore: enter.value,
                inputValueAfter: res.after?.callsignValue ?? null,
                stillOnboard: res.stillOnboard,
                errorShown: res.errorShown,
                errorText: res.errorText,
                errorRule: res.errorRule,
                loadingSeen: res.loadingSeen,
                loadingSamples: res.loadingSamples.length,
                locIdAfter: res.locIdAfter,
                urlBefore: res.urlBefore,
                urlAfter: res.urlAfter,
                urlUnchanged: res.urlBefore === res.urlAfter,
                runBtnText: res.after?.runBtn?.text ?? "",
                runBtnBusy: Boolean(res.after?.runBtn?.busy),
                profileAfter: res.profileAfter,
                noCreation,
              };
              const rejectOk = Boolean(res.stillOnboard && res.errorShown && res.errorRule?.rule === ROW.rule && !res.loadingSeen && res.loadingSamples.length === 0 && res.locIdAfter === null && noCreation);
              addStep(testInfo, `${ROW.id} 提交被校验拦截`, rejectOk ? "passed" : "failed",
                `停留建角页=${res.stillOnboard ? "是" : "否"}；错误提示「${res.errorText || "无"}」规则=${res.errorRule?.rule || "无"}；看到加载页=${res.loadingSeen ? "是" : "否"}；未建档=${noCreation ? "是" : "否"}`);
            }
          }
        } finally {
          await (opened.cleanup?.() ?? Promise.resolve()).catch(() => undefined); await closeIsolated(opened.context);
        }
      }
    } catch (err) {
      log("执行异常", String(err?.stack ?? err).slice(0, 600));
      addStep(testInfo, "执行异常", "failed", `未预期异常：${String(err?.message ?? err).slice(0, 200)}`);
      await attachSteps(testInfo);
      saveResult(testInfo);
      throw err;
    }

    await attachSteps(testInfo);
    saveResult(testInfo);
    if (skippedRows.length) {
      void (`data-precondition: 存在未执行行（${skippedRows.map((r) => `${r.id}:${r.kind}:${r.reason}`).join("；")}）`);
    }

    const shotByName = new Map(shots.map((s) => [s.name, s]));
    const badShots = EXPECTED_SHOTS.filter((name) => {
      const s = shotByName.get(name);
      return !s || !s.path || !fs.existsSync(s.path) || s.size <= 1_000;
    });
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `预期截图 ${EXPECTED_SHOTS.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);

    const r0 = summary.rows["RN-1127-0071"] || {};
    expect(badShots, `证据截图缺失或过小（>1KB）：${badShots.join("、") || "无"}`).toEqual([]); // A9
    expect(r0.inputValueBefore, `0071 输入框回读值应为「Red  Name」（实际=「${r0.inputValueBefore ?? "无"}」）`).toBe("Red  Name"); // A1
    expect(r0.errorShown, `0071 代号输入处应显示非空校验提示（实际=${r0.errorText ?? "无"}）`).toBe(true); // A2
    expect(r0.errorRule?.rule, `0071 错误提示应归类为连续空格规则 doubleSpace（实际=${r0.errorText ?? "无"}）`).toBe("doubleSpace"); // A3
    expect(r0.stillOnboard, "0071 校验失败后应仍停留在建角页").toBe(true); // A4
    expect(r0.loadingSeen, "0071 校验失败后不得进入加载页").toBe(false); // A5
    expect(r0.loadingSamples, `0071 加载页采样应为空（实际=${r0.loadingSamples ?? "无"} 条）`).toBe(0); // A6
    expect(r0.locIdAfter, "0071 校验失败后 locId 应为空").toBeNull(); // A7
    expect(r0.noCreation, `0071 校验失败后服务端档案应保持未建档（name=${r0.profileAfter?.name ?? "无"}，aliasLocked=${r0.profileAfter?.aliasLocked ?? "无"}）`).toBe(true); // A8
    expect(r0.urlUnchanged, `0071 校验失败后页面 URL 不应变化（前=${r0.urlBefore ?? "无"}，后=${r0.urlAfter ?? "无"}）`).toBe(true); // A11
    expect(skippedRows, "该行业务应真实执行，不得以 data-precondition skip 充数").toEqual([]); // A10
  });
});
