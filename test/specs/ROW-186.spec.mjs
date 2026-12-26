/**
 * ROW-186 RN-1127-0063~0065｜代号为字母与数字混合 / 代号为2个字符 / 代号为3个字符
 * 一句话目的：在隔离 incognito 建角页用专用已激活账号（产品 GM 复位未建角）真实键盘输入 Red2026 / AB / ABC，分别确认字母数字混合代号通过并可继续出发（加载页→监狱船、服务端生效代号一致）、2 字符代号被 nickname.ts 长度规则拦截且不进入加载页不建档、3 字符代号通过并可继续出发。
 *
 * 设计原则：
 *   - 单 test 串行三行，每行独立隔离前置 `openIsolatedOnboard(browser,{provisionAccount:3+idx})`：新 incognito context（空存储）
 *     + Admin `gm.guide.reset(RESET_PRISON)` 把专用已激活账号复位为未建角 → 同源 `POST /api/realm/login` 换会话（凭据/token 仅内存，不打印不落盘）
 *     → 确认档案未建角（profile.view 角色名为空、alias_locked=false）→ `?realm-online=1&pcUi=pc` 直抵 PC 建角页；
 *   - 真实键盘输入并回读 `input.rn-pc-profile-onboard-input` 值；等待全部 `pollUntil` 产品状态驱动；
 *   - 通过行：页面侧 80ms 加载采样器先于点击「出发」安装 → 轮询加载页/到达 `prison`（`ship.webp`），
 *     ACE/限流报错退避重试 ≤4 次，最后 `/api/realm/profile.view` 权威回读生效代号；
 *   - 失败行：点击后 1.3 秒观察窗确认 loading 未出现、`.rn-pc-profile-onboard-err[role=alert]` 可见且命中长度规则
 *     （当前源码文案「昵称至少需要 3 个字符」，旧 CSV「代号至少 3 个字符」只记 info）、仍停留建角页、locId=null、URL 未变，
 *     并 `/api/realm/profile.view` 权威确认未建档；
 *   - 硬断言只读产品状态/DOM 契约/服务端档案；每行操作前后成对截图（>1KB）；`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首。
 *
 * 业务流（单 test 一次前置，逐行隔离）：
 *   S0 公共说明：无 initTestEnv / 账号前置仅用 Admin gm.guide.reset(RESET_PRISON) / 无 travel.go / 无 TP（selfScene: `test.use({scene:false})` + cases.json `selfScene:true`）。
 *   ── 行 1 RN-1127-0063：字母与数字混合 Red2026 ──
 *      前置：隔离 context + 专用已激活账号经 GM 复位后未建角档案；realm 入口建角页可见；否则 skipRow(state/scene/input)
 *      动作：真实键入 `Red2026` → 回读 → 截 00-0063-onboard-filled.png → 安装采样器 → 点击「出发」
 *            → 加载页可见即截 01-0063-loading.png → 等 locId=prison 且 loading 隐藏 → 截 02-0063-prison.png → profile.view 回读
 *      断言：输入值=Red2026；加载页 location=prison 且背景图命中 ship*.webp；到达监狱；服务端生效代号=Red2026
 *      证据：00-0063-onboard-filled.png、01-0063-loading.png、02-0063-prison.png
 *      结果：记录实际校验通过并可继续出发；关闭 context
 *   ── 行 2 RN-1127-0064：2 个字符 AB（应拦截）──
 *      前置：另起隔离 context + 另一专用已激活账号经 GM 复位后未建角；否则 skipRow
 *      动作：真实键入 `AB` → 回读 → 截 03-0064-onboard-filled.png → 安装采样器 → 点击「出发」→ 1.3s 观察窗
 *            → 截 04-0064-after-submit.png → profile.view 权威回读
 *      断言：输入值=AB；仍停留建角页；错误提示可见且归类为 length；loading 未出现（采样为空）；locId=null；服务端未建档
 *      证据：03-0064-onboard-filled.png、04-0064-after-submit.png
 *      结果：不进入加载页，提示至少 3 字符规则；关闭 context
 *   ── 行 3 RN-1127-0065：3 个字符 ABC ──
 *      前置：另起隔离 context + 第三专用已激活账号经 GM 复位后未建角；否则 skipRow
 *      动作：真实键入 `ABC` → 回读 → 截 05-0065-onboard-filled.png → 安装采样器 → 点击「出发」
 *            → 加载页可见即截 06-0065-loading.png → 等 locId=prison 且 loading 隐藏 → 截 07-0065-prison.png → profile.view 回读
 *      断言：输入值=ABC；加载页 location=prison 且背景图命中 ship*.webp；到达监狱；服务端生效代号=ABC
 *      证据：05-0065-onboard-filled.png、06-0065-loading.png、07-0065-prison.png
 *      结果：记录实际校验通过并可继续出发；关闭 context
 *   Z 收尾（finally）：关闭孤立 context 并 `cleanup()` 复位专用账号基线；attach(steps) + 写 result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离页面/裸入口主菜单/建角页加载失败，或加载页/监狱场景未就绪（scene：场景/加载/建角页）
 *   - input：真实键盘输入回读失败、真实点击主菜单/建角页「出发」未命中或被遮挡（input：loading/menu/焦点/option 前置未就绪）
 *   - state：专用账号 GM 复位/登录/激活态失败、档案已建角，或提交被内容安全审核/限流持续拒绝（state：身份/档案/专用账号 前置未满足）
 *   - inventory：不消耗（无背包/道具/物品操作）
 *
 * 资源预算：每行 1 个专用已激活账号（rn_qa_383/384/385，共 3 个；仅内存凭据，不落盘不打印）；不触碰 lane 账号与其它用例账号槽；
 *   不消耗游戏内物品/容器/存档槽；GM 仅做账号级前置与 finally 基线复位；每行独立 incognito context，结束关闭。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-0063-onboard-filled.png、01-0063-loading.png、02-0063-prison.png、
 *   03-0064-onboard-filled.png、04-0064-after-submit.png、
 *   05-0065-onboard-filled.png、06-0065-loading.png、07-0065-prison.png
 *
 * 断言顺序：逐行截图/落盘（增量 result.json）→ skippedRows 非空则 data-precondition skip（skip 不算 passed）→ 证据截图完整性
 *   → 0063（输入值/加载图/到达监狱/服务端代号）→ 0064（输入值/错误长度规则/停留建角页/无 loading/未建档）
 *   → 0065（输入值/加载图/到达监狱/服务端代号）→ skippedRows 为空。
 * 预期耗时：2 个通过行（各 ~40–90 秒）+ 1 个拦截行（~15–25 秒）+ 8 张截图 ≈ 2.5–4 分钟（test.setTimeout 480 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openIsolatedOnboard, enterCallsignAndRead,
  submitExpectPass, submitExpectReject, callsignLegacyDiff,
} from "../flows/b02-dev-b02-05.mjs";

const CASE_ID = "ROW-186";
const WI = "DEV-B02-06";
const ROWS = [
  {
    id: "RN-1127-0063", expect: "pass", text: "Red2026", alias: "Red2026",
    shots: { filled: "00-0063-onboard-filled.png", loading: "01-0063-loading.png", prison: "02-0063-prison.png" },
  },
  {
    id: "RN-1127-0064", expect: "reject", text: "AB", rule: "length",
    shots: { filled: "03-0064-onboard-filled.png", after: "04-0064-after-submit.png" },
  },
  {
    id: "RN-1127-0065", expect: "pass", text: "ABC", alias: "ABC",
    shots: { filled: "05-0065-onboard-filled.png", loading: "06-0065-loading.png", prison: "07-0065-prison.png" },
  },
];
const EXPECTED_SHOTS = ROWS.flatMap((r) => Object.values(r.shots));

const steps = [];
const shots = [];
const skippedRows = [];
const summary = {
  wi: WI,
  gm: ["Admin gm.guide.reset(RESET_PRISON) 复位三行专用已激活账号为未建角档案；admin/internal/service/gm/guide.go:124-140 → lobby progress.go:283；实测 name 清空、alias_locked=false"],
  rows: {},
  legacyCsvDiff: callsignLegacyDiff(),
  notes: ["0064 旧 CSV 提示文案「代号至少 3 个字符」为旧称；当前源码 nickname.ts:12 为「昵称至少需要 3 个字符」，按规则语义断言，原文只记 info。"],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0063~0065｜代号为字母与数字混合 / 代号为2个字符 / 代号为3个字符",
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

test.describe("ROW-186｜角色代号校验", () => {
  test("RN-1127-0063~0065｜代号为字母与数字混合 / 代号为2个字符 / 代号为3个字符", async ({ game }, testInfo) => {
    test.setTimeout(480_000);
    const browser = game.browser;
    saveResult(testInfo);

    try {
      for (const row of ROWS) {
        const opened = await openIsolatedOnboard(browser, { provisionAccount: 3 + ROWS.indexOf(row) });
        if (!opened.ok) {
          recordSkip(testInfo, row.id, opened.reasonKind, opened.reason);
          continue;
        }
        const page = opened.page;
        try {
          addStep(testInfo, `${row.id} 前置建角页`, "passed", "隔离 incognito 专用已激活账号经 GM 复位后档案未建角，realm 入口建角页已就绪");
          const enter = await enterCallsignAndRead(page, row.text);
          if (!enter.ok) {
            await shot(page, testInfo, row.shots.filled, `${row.id} 输入失败现场`).catch(() => undefined);
            recordSkip(testInfo, row.id, "input", `代号输入回读失败：${enter.reason}`);
            continue;
          }
          await shot(page, testInfo, row.shots.filled, `${row.id} 输入代号后、提交前建角页`);
          addStep(testInfo, `${row.id} 输入代号`, "passed", `输入框回读值「${row.text}」（长度 ${[...row.text].length} 字符）`);

          if (row.expect === "pass") {
            let loadingShotTaken = false;
            const res = await submitExpectPass(page, opened.session, {
              expectedAlias: row.alias,
              timeoutMs: 120_000,
              onLoadingSample: async () => {
                if (loadingShotTaken) return;
                loadingShotTaken = true;
                await shot(page, testInfo, row.shots.loading, `${row.id} 提交通过后的加载页`).catch((err) => log("加载页截图失败", String(err?.message ?? err)));
              },
            });
            if (!res.click?.ok) {
              recordSkip(testInfo, row.id, "input", `点击建角页「出发」未命中：${res.click?.reason || "unknown"}`);
              continue;
            }
            if (res.retryableError) {
              if (!loadingShotTaken) await shot(page, testInfo, row.shots.loading, `${row.id} 提交被审核/限流拒绝现场`).catch(() => undefined);
              recordSkip(testInfo, row.id, "state", `提交被内容安全审核/限流持续拒绝：${res.errorText}`);
              continue;
            }
            if (res.reached) {
              await shot(page, testInfo, row.shots.prison, `${row.id} 进入监狱船场景`);
            } else if (!loadingShotTaken) {
              await shot(page, testInfo, row.shots.loading, `${row.id} 未到达监狱船时的现场`).catch(() => undefined);
            }
            summary.rows[row.id] = {
              status: "executed",
              rowType: "pass",
              text: row.text,
              aliasExpected: row.alias,
              inputValue: enter.value,
              reached: res.reached,
              locIdAfter: res.finalFlow?.locId ?? null,
              loadingMatched: res.loadingMatched,
              loadingLocation: res.loading?.location ?? "",
              loadingBackground: res.loading?.backgroundImage ?? "",
              loadingSamples: res.loadingSamples.length,
              attempts: res.attempts,
              errorText: res.errorText || null,
              profileAfter: res.profileAfter,
              effectiveName: res.effectiveName,
              serverAliasMatched: res.serverAliasMatched,
              loadingShotTaken,
              prisonShotTaken: res.reached,
            };
            const passOk = Boolean(res.reached && res.loadingMatched && res.serverAliasMatched);
            addStep(testInfo, `${row.id} 提交并进入监狱`, passOk ? "passed" : "failed",
              `点击出发尝试 ${res.attempts} 次；到达监狱=${res.reached ? "是" : "否"}；加载页场景=${res.loading?.location || "无"}；服务端生效代号=${res.effectiveName || "无"}`);
          } else {
            const res = await submitExpectReject(page, opened.session, { observeMs: 1_300 });
            await shot(page, testInfo, row.shots.after, `${row.id} 提交被代号校验拦截后的建角页`);
            if (!res.click?.ok) {
              recordSkip(testInfo, row.id, "input", `点击建角页「出发」未命中：${res.click?.reason || "unknown"}`);
              continue;
            }
            const noCreation = Boolean(res.profileAfter?.ok && res.profileAfter.name === "" && res.profileAfter.aliasLocked === false);
            summary.rows[row.id] = {
              status: "executed",
              rowType: "reject",
              text: row.text,
              expectedRule: row.rule,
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
              runBtnText: res.after?.runBtn?.text ?? "",
              runBtnBusy: Boolean(res.after?.runBtn?.busy),
              profileAfter: res.profileAfter,
              noCreation,
            };
            const rejectOk = Boolean(res.stillOnboard && res.errorShown && res.errorRule?.rule === row.rule && !res.loadingSeen && res.loadingSamples.length === 0 && res.locIdAfter === null && noCreation);
            addStep(testInfo, `${row.id} 提交被校验拦截`, rejectOk ? "passed" : "failed",
              `停留建角页=${res.stillOnboard ? "是" : "否"}；错误提示「${res.errorText || "无"}」规则=${res.errorRule?.rule || "无"}；看到加载页=${res.loadingSeen ? "是" : "否"}；未建档=${noCreation ? "是" : "否"}`);
          }
        } finally {
          await closeIsolated(opened.context);
          await opened.cleanup?.();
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

    const r0 = summary.rows["RN-1127-0063"] || {};
    const r1 = summary.rows["RN-1127-0064"] || {};
    const r2 = summary.rows["RN-1127-0065"] || {};

    expect(badShots, `证据截图缺失或过小（>1KB）：${badShots.join("、") || "无"}`).toEqual([]); // A19
    expect(r0.inputValue, `0063 输入框回读值应为 Red2026（实际=${r0.inputValue ?? "无"}）`).toBe("Red2026"); // A1
    expect(r0.loadingMatched, `0063 加载页应为 prison 且背景图命中 ship*.webp（实际=${r0.loadingLocation ?? "无"}/${r0.loadingBackground ?? "无"}）`).toBe(true); // A2
    expect(r0.reached, `0063 提交后应到达监狱船（实际 locId=${r0.locIdAfter ?? "无"}）`).toBe(true); // A3
    expect(r0.serverAliasMatched, `0063 服务端生效代号应与提交一致（实际=${r0.effectiveName ?? "无"}）`).toBe(true); // A4
    expect(r0.effectiveName, `0063 服务端生效代号应为 Red2026（实际=${r0.effectiveName ?? "无"}）`).toBe("Red2026"); // A5

    expect(r1.inputValueAfter, `0064 提交后输入框应仍显示 2 个字符 AB（实际=${r1.inputValueAfter ?? "无"}）`).toBe("AB"); // A6
    expect(r1.errorShown, `0064 代号输入处应显示非空校验提示（实际=${r1.errorText ?? "无"}）`).toBe(true); // A7
    expect(r1.errorRule?.rule, `0064 错误提示应归类为长度至少 3 规则（实际=${r1.errorText ?? "无"}）`).toBe("length"); // A8
    expect(r1.stillOnboard, "0064 校验失败后应仍停留在建角页").toBe(true); // A9
    expect(r1.loadingSeen, "0064 校验失败后不得进入加载页").toBe(false); // A10
    expect(r1.loadingSamples, `0064 加载页采样应为空（实际=${r1.loadingSamples ?? "无"} 条）`).toBe(0); // A11
    expect(r1.locIdAfter, "0064 校验失败后 locId 应为空").toBeNull(); // A12
    expect(r1.noCreation, `0064 校验失败后服务端档案应保持未建档（name=${r1.profileAfter?.name ?? "无"}，aliasLocked=${r1.profileAfter?.aliasLocked ?? "无"}）`).toBe(true); // A13

    expect(r2.inputValue, `0065 输入框回读值应为 ABC（实际=${r2.inputValue ?? "无"}）`).toBe("ABC"); // A14
    expect(r2.loadingMatched, `0065 加载页应为 prison 且背景图命中 ship*.webp（实际=${r2.loadingLocation ?? "无"}/${r2.loadingBackground ?? "无"}）`).toBe(true); // A15
    expect(r2.reached, `0065 提交后应到达监狱船（实际 locId=${r2.locIdAfter ?? "无"}）`).toBe(true); // A16
    expect(r2.serverAliasMatched, `0065 服务端生效代号应与提交一致（实际=${r2.effectiveName ?? "无"}）`).toBe(true); // A17
    expect(r2.effectiveName, `0065 服务端生效代号应为 ABC（实际=${r2.effectiveName ?? "无"}）`).toBe("ABC"); // A18
    expect(skippedRows, "三行业务均应真实执行，不得以 data-precondition skip 充数").toEqual([]); // A20
  });
});
