/**
 * ROW-187 RN-1127-0068~0070｜代号为中文 / 代号为纯数字 / 代号含首尾空格
 * 一句话目的：在隔离 incognito 建角页用专用已激活账号（产品 GM 复位未建角）真实键盘输入 红名测试 / 123456 / 「 RedName 」，分别确认中文代号被「只能使用拉丁字母、数字和空格」规则拦截且不进入加载页不建档、纯数字代号被「不能只由数字组成」规则拦截且不进入加载页不建档、首尾空格代号按当前源码先 trim 成 RedName 通过并进入监狱船（旧 edgeSpace 规则在建角页不可达，记 info）。
 *
 * 设计原则：
 *   - 单 test 串行三行，每行独立隔离前置 `openIsolatedOnboard(browser,{provisionAccount:6+idx})`：新 incognito context（空存储）
 *     + Admin `gm.guide.reset(RESET_PRISON)` 把专用已激活账号复位为未建角 → 同源 `POST /api/realm/login` 换会话（凭据/token 仅内存，不打印不落盘）
 *     → 确认档案未建角（profile.view 角色名为空、alias_locked=false）→ `?realm-online=1&pcUi=pc` 直抵 PC 建角页；
 *   - 真实键盘输入并回读输入框原样值（含中文与首尾空格）；等待全部 `pollUntil` 产品状态驱动；
 *   - 拦截行：点击「出发」后 1.3 秒观察窗确认 loading 未出现、错误节点 `.rn-pc-profile-onboard-err[role=alert]` 可见且命中
 *     对应规则（nickname.ts:9-31：symbols / digitsOnly）、仍停留建角页、locId=null、URL 未变，并 `/api/realm/profile.view`
 *     权威确认未建档（name 为空、alias_locked=false）；
 *   - 0070 按当前源码口径（servers.ts:252-257 `checkCallsign` 先 `raw.trim()` 再校验；服务端 progress.go:34-40 不自动 trim
 *     但收到的是已 trim 值）：输入框显示「 RedName 」，点击出发后提交 `RedName` 成功 → 加载页 `prison`/`ship.webp` → 监狱船，
 *     服务端生效代号=RedName；旧 CSV「记录实际提示并与规则核对（首尾空格）」与 nickname.ts:26 edgeSpace 规则不可达只记 info；
 *   - 硬断言只读产品状态/DOM 契约/服务端档案；每行操作前后成对截图（>1KB）；`result.json` 增量写中文 steps/shots，日志 `[chain]` ISO 行首。
 *
 * 业务流（单 test 一次前置，逐行隔离）：
 *   S0 公共说明：无 initTestEnv / 账号前置仅用 Admin gm.guide.reset(RESET_PRISON) / 无 travel.go / 无 TP（selfScene: `test.use({scene:false})` + cases.json `selfScene:true`）。
 *   ── 行 1 RN-1127-0068：中文代号 红名测试（应拦截）──
 *      前置：隔离 context + 专用已激活账号经 GM 复位后未建角档案；realm 入口建角页可见；否则 skipRow(state/scene/input)
 *      动作：真实键入 `红名测试` → 回读 → 截 00-0068-onboard-filled.png → 安装采样器 → 点击「出发」→ 1.3s 观察窗
 *            → 截 01-0068-after-submit.png → profile.view 权威回读
 *      断言：输入值=红名测试；仍停留建角页；错误提示可见且归类为 symbols（只能使用拉丁字母、数字和空格）；loading 未出现
 *            （采样为空）；locId=null；服务端未建档
 *      证据：00-0068-onboard-filled.png、01-0068-after-submit.png
 *      结果：记录实际提示与规则一致；关闭 context
 *   ── 行 2 RN-1127-0069：纯数字 123456（应拦截）──
 *      前置：另起隔离 context + 另一专用已激活账号经 GM 复位后未建角；否则 skipRow
 *      动作：真实键入 `123456` → 回读 → 截 02-0069-onboard-filled.png → 安装采样器 → 点击「出发」→ 1.3s 观察窗
 *            → 截 03-0069-after-submit.png → profile.view 权威回读
 *      断言：输入值=123456；仍停留建角页；错误提示可见且归类为 digitsOnly（不能只由数字组成）；loading 未出现（采样为空）；
 *            locId=null；服务端未建档
 *      证据：02-0069-onboard-filled.png、03-0069-after-submit.png
 *      结果：记录实际提示与规则一致；关闭 context
 *   ── 行 3 RN-1127-0070：首尾空格「 RedName 」（当前源码 trim 后通过）──
 *      前置：另起隔离 context + 第三专用已激活账号经 GM 复位后未建角；否则 skipRow
 *      动作：真实键入 ` RedName `（前后各一空格）→ 回读输入框原样值 → 截 04-0070-onboard-filled.png → 安装采样器
 *            → 点击「出发」→ 加载页可见即截 05-0070-loading.png → 等 locId=prison 且 loading 隐藏 → 截 06-0070-prison.png
 *            → profile.view 权威回读生效代号
 *      断言：输入框回读值=「 RedName 」（保留首尾空格）；点击后进入加载页（prison→ship.webp）并到达监狱船；
 *            服务端生效代号=RedName（trim 后）；旧 edgeSpace 规则不可达差异写入 legacyCsvDiff（info）
 *      证据：04-0070-onboard-filled.png、05-0070-loading.png、06-0070-prison.png
 *      结果：记录实际结果（通过并建档为 RedName）；关闭 context
 *   Z 收尾（finally）：关闭孤立 context 并 `cleanup()` 复位专用账号基线；attach(steps) + 写 result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：隔离页面/裸入口主菜单/建角页加载失败，或加载页/监狱场景未就绪（scene：场景/加载/建角页）
 *   - input：真实键盘输入回读失败、真实点击主菜单/建角页「出发」未命中或被遮挡（input：loading/menu/焦点/option 前置未就绪）
 *   - state：专用账号 GM 复位/登录/激活态失败、档案已建角，或提交被内容安全审核/限流持续拒绝（state：身份/档案/专用账号 前置未满足）
 *   - inventory：不消耗（无背包/道具/物品操作）
 *
 * 资源预算：每行 1 个专用已激活账号（rn_qa_386/387/379，共 3 个；仅内存凭据，不落盘不打印）；不触碰 lane 账号与其它用例账号槽；
 *   不消耗游戏内物品/容器/存档槽；GM 仅做账号级前置与 finally 基线复位；每行独立 incognito context，结束关闭。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-0068-onboard-filled.png、01-0068-after-submit.png、
 *   02-0069-onboard-filled.png、03-0069-after-submit.png、
 *   04-0070-onboard-filled.png、05-0070-loading.png、06-0070-prison.png
 *
 * 断言顺序：逐行截图/落盘（增量 result.json）→ skippedRows 非空则 data-precondition skip（skip 不算 passed）→ 证据截图完整性
 *   → 0068（输入值/错误符号规则/停留建角页/无 loading/未建档）→ 0069（输入值/错误纯数字规则/停留建角页/无 loading/未建档）
 *   → 0070（输入原样含首尾空格/加载图/到达监狱/服务端生效代号 RedName）→ skippedRows 为空。
 * 预期耗时：2 个拦截行（各 ~15–25 秒）+ 1 个通过行（~40–90 秒）+ 7 张截图 ≈ 1.5–3 分钟（test.setTimeout 420 秒）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import { closeIsolated } from "../flows/b02-dev-b02-01.mjs";
import {
  openIsolatedOnboard, enterCallsignAndRead,
  submitExpectPass, submitExpectReject, callsignLegacyDiff,
} from "../flows/b02-dev-b02-05.mjs";

const CASE_ID = "ROW-187";
const WI = "DEV-B02-07";
const ROWS = [
  {
    id: "RN-1127-0068", expect: "reject", text: "红名测试", rule: "symbols",
    shots: { filled: "00-0068-onboard-filled.png", after: "01-0068-after-submit.png" },
  },
  {
    id: "RN-1127-0069", expect: "reject", text: "123456", rule: "digitsOnly",
    shots: { filled: "02-0069-onboard-filled.png", after: "03-0069-after-submit.png" },
  },
  {
    id: "RN-1127-0070", expect: "pass", text: " RedName ", alias: "RedName",
    shots: { filled: "04-0070-onboard-filled.png", loading: "05-0070-loading.png", prison: "06-0070-prison.png" },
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
  notes: [
    "0070 首尾空格：旧 CSV 要求记录实际提示并与规则核对；当前源码 servers.ts:252-254 checkCallsign 先 raw.trim() 再 nicknameError，故「 RedName 」提交 RedName 通过并建档，无提示；nickname.ts:26 edgeSpace「首尾字符不能是空格」在建角页不可达（服务端 progress.go:34-40 不自动 trim，但收到已 trim 值）→ 只记 info，不按旧文案硬判。",
  ],
};

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID,
      name: "RN-1127-0068~0070｜代号为中文 / 代号为纯数字 / 代号含首尾空格",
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

test.describe("ROW-187｜角色代号校验", () => {
  test("RN-1127-0068~0070｜代号为中文 / 代号为纯数字 / 代号含首尾空格", async ({ game }, testInfo) => {
    test.setTimeout(420_000);
    const browser = game.browser;
    saveResult(testInfo);

    try {
      for (const row of ROWS) {
        const opened = await openIsolatedOnboard(browser, { provisionAccount: 6 + ROWS.indexOf(row) });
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

    const r0 = summary.rows["RN-1127-0068"] || {};
    const r1 = summary.rows["RN-1127-0069"] || {};
    const r2 = summary.rows["RN-1127-0070"] || {};

    expect(badShots, `证据截图缺失或过小（>1KB）：${badShots.join("、") || "无"}`).toEqual([]); // A22
    expect(r0.inputValueBefore, `0068 输入框回读值应为 红名测试（实际=${r0.inputValueBefore ?? "无"}）`).toBe("红名测试"); // A1
    expect(r0.errorShown, `0068 代号输入处应显示非空校验提示（实际=${r0.errorText ?? "无"}）`).toBe(true); // A2
    expect(r0.errorRule?.rule, `0068 错误提示应归类为符号规则 symbols（实际=${r0.errorText ?? "无"}）`).toBe("symbols"); // A3
    expect(r0.stillOnboard, "0068 校验失败后应仍停留在建角页").toBe(true); // A4
    expect(r0.loadingSeen, "0068 校验失败后不得进入加载页").toBe(false); // A5
    expect(r0.loadingSamples, `0068 加载页采样应为空（实际=${r0.loadingSamples ?? "无"} 条）`).toBe(0); // A6
    expect(r0.locIdAfter, "0068 校验失败后 locId 应为空").toBeNull(); // A7
    expect(r0.noCreation, `0068 校验失败后服务端档案应保持未建档（name=${r0.profileAfter?.name ?? "无"}，aliasLocked=${r0.profileAfter?.aliasLocked ?? "无"}）`).toBe(true); // A8

    expect(r1.inputValueBefore, `0069 输入框回读值应为 123456（实际=${r1.inputValueBefore ?? "无"}）`).toBe("123456"); // A9
    expect(r1.errorShown, `0069 代号输入处应显示非空校验提示（实际=${r1.errorText ?? "无"}）`).toBe(true); // A10
    expect(r1.errorRule?.rule, `0069 错误提示应归类为纯数字规则 digitsOnly（实际=${r1.errorText ?? "无"}）`).toBe("digitsOnly"); // A11
    expect(r1.stillOnboard, "0069 校验失败后应仍停留在建角页").toBe(true); // A12
    expect(r1.loadingSeen, "0069 校验失败后不得进入加载页").toBe(false); // A13
    expect(r1.loadingSamples, `0069 加载页采样应为空（实际=${r1.loadingSamples ?? "无"} 条）`).toBe(0); // A14
    expect(r1.locIdAfter, "0069 校验失败后 locId 应为空").toBeNull(); // A15
    expect(r1.noCreation, `0069 校验失败后服务端档案应保持未建档（name=${r1.profileAfter?.name ?? "无"}，aliasLocked=${r1.profileAfter?.aliasLocked ?? "无"}）`).toBe(true); // A16

    expect(r2.inputValue, `0070 输入框应原样显示带首尾空格的「 RedName 」（实际=「${r2.inputValue ?? "无"}」）`).toBe(" RedName "); // A17
    expect(r2.loadingMatched, `0070 加载页应为 prison 且背景图命中 ship*.webp（实际=${r2.loadingLocation ?? "无"}/${r2.loadingBackground ?? "无"}）`).toBe(true); // A18
    expect(r2.reached, `0070 提交后应到达监狱船（实际 locId=${r2.locIdAfter ?? "无"}）`).toBe(true); // A19
    expect(r2.serverAliasMatched, `0070 服务端生效代号应为 trim 后的 RedName（实际=${r2.effectiveName ?? "无"}）`).toBe(true); // A20
    expect(r2.effectiveName, `0070 服务端生效代号应为 RedName（实际=${r2.effectiveName ?? "无"}）`).toBe("RedName"); // A21
    expect(skippedRows, "三行业务均应真实执行，不得以 data-precondition skip 充数").toEqual([]); // A23
  });
});
