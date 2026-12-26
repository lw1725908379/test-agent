/**
 * ROW-456 RN-1127-0056｜外观页点选项出现预览
 * 一句话目的：在 motel（火烈鸟礁）打开 ESC 菜单「外观定制」面板，选择启用槽位（优先面具）并点击一个未选中的已拥有外观选项，
 *             验证选项进入选中态（aria-pressed=true）、先出现「正在加载预览」、随后预览 stage 加载完成（status 移除 + backend 文本 + canvas + reset 可用），
 *             并以预览区关键截图留证外观表现。WI DEV-B11-01 batch=B11。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 一次前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) → closeIntro → ensureInput → 安装 DOM 时序 observer（先于点击）→ 打开外观面板；
 *   - 入口：ESC 菜单「外观定制」（ui-menu 共享 flow），兜底 window.__panels.open("skins") 并记录 method；面板根 #ui .panel[data-panel="skins"]，
 *     视图根 [data-rn-component="customization-view"][data-mode="character"]；槽位 button.rn-pc-custom-slot[data-look]，选项 button.rn-pc-custom-opt；
 *   - 只读试穿：点击选项只走 customizationView.ts onSelectLookOption（写 previews Map 并 refresh，不调用 shop.setLook）；绝不点击「应用」；
 *   - 状态驱动等待：加载提示/加载完成、选项选中态均 polling + MutationObserver 事件序列；固定等待只用于截图重试；
 *   - 硬断言：A1 目标选项 aria-pressed=true；A2 时序观察到「正在加载预览」；A3 stage 加载完成且无失败重试；A4 加载提示事件早于加载完成事件；
 *   - 视觉：角色模型呈现所选外观属画面表现，截图 02-option-preview.png 供人读，不用像素推断做通过判据；
 *   - 收尾：关闭外观面板/ESC 菜单，不应用外观、不改账号存档；写 steps/result.json 与 >1KB 成对截图。
 *
 * 业务流（单 test，一次前置）：
 *   S0 前置（一次）
 *      前置：initTestEnv(motel,{force:false,ensureOnFoot:true}) 成功（失败 → scene skip）；closeIntro；ensureInput 成功（失败 → input skip）；
 *            installAppearanceTimeline 成功；openSkinsPanel 成功（失败 → input skip）
 *      动作：读面板/角色视图状态；截 00-appearance-panel.png
 *      断言：面板标题=外观定制、mode=character、home=false（A0 记录后由硬断言兜底）
 *      证据：00-appearance-panel.png
 *      结果：summary.observed.panel 记录标题/组件/mode/槽位/选项数/stage 初始状态
 *   A 组：RN-1127-0056 外观页点选项出现预览
 *      前置：有启用槽位（优先 mask）且存在未选中可用选项；否则 state skip
 *      动作：点击槽位 → 等首次 stage 稳定 → 截 01-slot-selected.png → 清空时序 → 按 accessible name 点击目标选项 →
 *            轮询时序出现「正在加载预览」→ 轮询加载完成（选中态 + status 缺失 + backend 非空 + canvas 存在 + reset 可用 + retry 隐藏）→ 截 02-option-preview.png
 *      断言：A1 目标选项 aria-pressed=true；A2 时序含「正在加载预览」；A3 stage 加载完成；A4 加载提示早于加载完成
 *      证据：01-slot-selected.png、02-option-preview.png
 *      结果：summary.rows["RN-1127-0056"].status="executed"，记录槽位/选项/选中态/时序事件/stage/外观以截图为准
 *   Z 收尾（finally 必跑）
 *      动作：dispose observer → closeSkinsPanel → ensureCleanUi → 截 99-restored.png；attach steps/summary；saveResult
 *      断言：截图完整性（缺失/过小=[]）；若 skippedRows 非空 → data-precondition skip；A1–A4；skippedRows===[] 多行守卫
 *      证据：99-restored.png、result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败 / 不在 motel 场景（scene：场景未就绪）
 *   - input：ensureInput 失败；ESC 菜单/外观面板打不开；character 视图/选项未渲染；点击选项失败；stage 超时未完成（input：菜单/面板/option 交互未就绪）
 *   - state：无启用槽位或可选未选中外观（state：可选外观前置未满足）；（inventory：无）
 *   - 源码口径：CSV 模块名含「主菜单外观试穿」，本用例走 motel 局内「外观定制」面板（skins.ts lookBlocked 放行 motel/tavern），
 *     因其 character 视图使用非 char: 预览 key，必然走「正在加载预览」；主菜单 fromHome 首页 tile 用 char: key 的 smoothSwap 不显示加载提示，差异记入 summary。
 *
 * 资源预算：无 GM、无一次性世界资源；不消耗背包/容器/货币；不点「应用」不改账号外观存档；关闭面板即收尾。
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-appearance-panel.png、01-slot-selected.png、02-option-preview.png、99-restored.png
 *
 * 断言顺序：边执行边截图/落盘 → finally 收尾 → 若有 skippedRows 则 data-precondition skip → 截图完整性 → A1 选项选中态 →
 *           A2 加载提示出现 → A3 stage 加载完成 → A4 加载提示早于完成 → 多行守卫 skippedRows===[]。
 * 预期耗时：20–40 秒（init 10–20s + 面板 2–5s + 预览加载 2–10s + 截图/收尾 3s；test.setTimeout 180s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { pollUntil } from "../flows/poll.mjs";
import { ensureCleanUi } from "../flows/ui-menu.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";
import {
  APPEARANCE_PANEL_SEL, readAppearanceState, installAppearanceTimeline, disposeAppearanceTimeline,
  openSkinsPanel, closeSkinsPanel, selectLookOptionAndObserve,
} from "../flows/b11-dev-b11-01.mjs";

const CASE_ID = "ROW-456";
const CASE_ROW = "RN-1127-0056";
const SCENE_ID = "motel";
const steps = [];
const shots = [];
const skippedRows = [];
const summary = { wi: "DEV-B11-01", scene: SCENE_ID, rows: {}, observed: {}, gm: [], limitations: [] };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "RN-1127-0056｜外观页点选项出现预览", module: "进入与准备",
      wi: "DEV-B11-01",
      steps: steps.map((s, i) => ({ ...s, index: i + 1 })),
      shots: shots.filter((s) => s.path && fs.existsSync(s.path)), summary,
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
const markSkipped = (testInfo, row, kind, reason) => {
  summary.rows[row] = { status: "skipped", kind, reason };
  if (!skippedRows.some((r) => r.id === row)) skippedRows.push({ id: row, kind, reason });
  addStep(testInfo, `${row} 行前置不足`, "skipped", `data-precondition(${kind}): ${reason}`);
};

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-456｜主菜单外观试穿与菜单配乐", () => {
  test("RN-1127-0056｜外观页点选项出现预览", async ({ game }, testInfo) => {
    test.setTimeout(180_000);
    const { page } = game;
    saveResult(testInfo);
    let timelineInstalled = false;
    let selected = null;
    let panelBefore = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 3; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(280);
      }
      const rec = { name, label, path: file, size };
      const idx = shots.findIndex((s) => s.name === name);
      if (idx >= 0) shots[idx] = rec; else shots.push(rec);
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      log("shot", name, `${size}B`);
      if (size <= 1_000) throw new Error(`证据截图异常：${name}（size=${size}B）`);
      return { file, size };
    };

    try {
      await test.step("S0 场景、输入与外观面板前置", async () => {
        const init = await initTestEnv(page, SCENE_ID, { force: false, ensureOnFoot: true, testInfo, why: CASE_ID });
        if (!init.ok) {
          addStep(testInfo, "S0 场景初始化", "skipped", `initTestEnv(${SCENE_ID}) 失败：${init.reason ?? "unknown"}`);
          markSkipped(testInfo, CASE_ROW, "scene", `initTestEnv(${SCENE_ID}) 失败（${init.reason ?? "unknown"}）`);
          throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) {
          addStep(testInfo, "S0 输入可用", "skipped", `ensureInput 失败：${ub.reason ?? ub.overlay?.state ?? "unknown"}`);
          markSkipped(testInfo, CASE_ROW, "input", `ensureInput 失败（${ub.reason ?? "unknown"}）`);
          throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? "unknown"}）`);
        }
        const obs = await installAppearanceTimeline(page);
        timelineInstalled = obs.installed === true;
        if (!timelineInstalled) {
          markSkipped(testInfo, CASE_ROW, "input", `预览时序 observer 安装失败（${obs.reason ?? "unknown"}）`);
          throw new Error( `data-precondition: 预览时序 observer 安装失败（${obs.reason ?? "unknown"}）`);
        }
        const opened = await openSkinsPanel(page, { testInfo, reason: CASE_ID });
        panelBefore = opened.state ?? await readAppearanceState(page);
        summary.observed.panel = {
          openMethod: opened.method ?? null,
          panelVisible: panelBefore?.panelVisible === true,
          panelTitle: panelBefore?.panelTitle ?? null,
          component: panelBefore?.component ?? null,
          mode: panelBefore?.mode ?? null,
          home: panelBefore?.home ?? null,
          slotCount: panelBefore?.slots?.length ?? 0,
          optionCount: panelBefore?.options?.length ?? 0,
          stage: panelBefore?.stage ?? null,
        };
        if (!opened.ok || !panelBefore?.panelVisible || !panelBefore?.viewPresent || panelBefore?.mode !== "character") {
          addStep(testInfo, "S0 打开外观定制页", "skipped", `外观定制页未就绪（method=${opened.method ?? "无"} panel=${panelBefore?.panelVisible} mode=${panelBefore?.mode ?? "无"} reason=${opened.reason ?? "unknown"}）`);
          markSkipped(testInfo, CASE_ROW, "input", `外观定制页打不开/character 视图未渲染（${opened.reason ?? "状态不匹配"}）`);
          throw new Error( `data-precondition: 外观定制页未就绪（${opened.reason ?? "unknown"}）`);
        }
        if (panelBefore.home === "true") {
          summary.limitations.push("外观面板处于 fromHome 首页模式（tile 使用 char: key，smoothSwap 不显示加载提示）；本次按源码口径改用 motel 局内 character 视图");
        }
        await shot("00-appearance-panel.png", "外观定制页就绪（角色视图）");
        addStep(testInfo, "S0 场景与外观面板前置", "passed",
          `场景=motel 打开方式=${opened.method} 面板=${panelBefore.panelTitle} 组件=${panelBefore.component} mode=${panelBefore.mode} home=${panelBefore.home} 槽位=${panelBefore.slots?.length ?? 0} 选项=${panelBefore.options?.length ?? 0}`);
      });

      await test.step("A 组 RN-1127-0056 点击已拥有外观选项观察加载提示与预览", async () => {
        selected = await selectLookOptionAndObserve(page, { reason: CASE_ID, timeoutMs: 18_000 });
        summary.observed.selection = {
          stage: selected.stage, reason: selected.reason, slot: selected.slot, option: selected.option,
          triedSlots: selected.triedSlots, before: selected.before, after: selected.after,
          loadingObserved: selected.loadingObserved, stageLoaded: selected.stageLoaded,
          loadingBeforeLoaded: selected.loadingBeforeLoaded,
          timeline: selected.timeline,
          visualNote: "角色模型是否呈现所选外观以 02-option-preview.png 关键画面人读为准（不用像素推断做通过判据）",
        };
        if (!selected.slot || !selected.option || !selected.before) {
          markSkipped(testInfo, CASE_ROW, "state", `无可用槽位/可选外观（stage=${selected.stage} reason=${selected.reason ?? "unknown"} tried=${JSON.stringify(selected.triedSlots ?? []).slice(0, 200)}）`);
          return;
        }
        // 槽位选中后截图（选项点击前）
        await shot("01-slot-selected.png", "槽位选中与初始预览（点击选项前）");
        if (!selected.after || !selected.stageLoaded) {
          await shot("02-option-preview-failed.png", "选项点击后预览未完成");
          markSkipped(testInfo, CASE_ROW, "input", `点击选项后预览未在超时内完成（reason=${selected.reason ?? "unknown"} stage=${JSON.stringify(selected.after?.stage ?? null)}）`);
          return;
        }
        await shot("02-option-preview.png", "点击选项后角色模型预览与选中态");
        const optAfter = (selected.after?.selectedOptions ?? []).includes(selected.option);
        summary.rows[CASE_ROW] = {
          status: "executed",
          slot: selected.slot, option: selected.option,
          selectedOptionLabels: selected.after?.selectedOptions ?? [],
          optionPressed: optAfter,
          loadingObserved: selected.loadingObserved,
          stageLoaded: selected.stageLoaded,
          loadingBeforeLoaded: selected.loadingBeforeLoaded,
          timeline: selected.timeline,
          stage: selected.after?.stage ?? null,
          studioTitle: selected.after?.studioTitle ?? null,
          visualEvidence: "screenshot:02-option-preview.png",
          visualNote: "外观一致性/模型外观以关键截图人读为准；本 spec 只对 DOM 选中态/加载提示时序/stage 加载完成做硬断言",
        };
        addStep(testInfo, "0056 点击选项并观察加载提示与预览", optAfter && selected.loadingObserved && selected.stageLoaded && selected.loadingBeforeLoaded ? "passed" : "failed",
          `槽位=${selected.slot} 选项=${selected.option} 选中=${optAfter ? "是" : "否"} 加载提示=${selected.loadingObserved ? "已出现" : "未出现"} stage完成=${selected.stageLoaded ? "是" : "否"} 时序=${JSON.stringify(selected.timeline).slice(0, 260)}`);
        saveResult(testInfo);
      });
    } finally {
      try {
        if (timelineInstalled) await disposeAppearanceTimeline(page).catch(() => ({ ok: false }));
        const cleaned = await closeSkinsPanel(page, { reason: `${CASE_ID}-cleanup` }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        await ensureCleanUi(page).catch(() => undefined);
        summary.cleanup = { panelClosed: cleaned?.ok === true, note: "仅关闭面板；未点击应用，未调用 shop.setLook，不改账号外观存档" };
        if (!page.isClosed()) await shot("99-restored.png", "收尾关闭外观面板").catch((err) => log("收尾截图失败", String(err?.message ?? err)));
      } catch (err) {
        log("收尾异常", String(err?.message ?? err).slice(0, 160));
      }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }

    if (skippedRows.length) {
      // [全 skip 零容忍] 移除 test.skip 落地：行级缺口由末尾 expect(skippedRows).toEqual([]) 硬断言判失败
    }

    const badShots = shots.filter((s) => !s.path || !fs.existsSync(s.path) || s.size <= 1_000);
    addStep(testInfo, "Z 证据截图完整性", badShots.length ? "failed" : "passed", `截图 ${shots.length} 张，异常 ${badShots.length} 张`);
    await attachSteps(testInfo);
    saveResult(testInfo);
    expect(badShots.map((s) => s.name), `证据截图缺失或过小（>1KB）：${badShots.map((s) => s.name).join("、") || "无"}`).toEqual([]);
    expect(summary.observed.panel?.panelTitle ?? "", "外观面板标题应为外观定制（或试衣间）").toMatch(/外观定制|试衣间/);
    expect(summary.observed.panel?.mode ?? "", "角色定制视图 mode 应为 character").toBe("character");
    expect(summary.rows[CASE_ROW]?.optionPressed ?? false, `点击后目标选项应进入选中态（aria-pressed=true；selected=${JSON.stringify(summary.rows[CASE_ROW]?.selectedOptionLabels ?? [])}）`).toBe(true); // A1
    expect((summary.rows[CASE_ROW]?.timeline ?? []).some((e) => e.kind === "status" && /正在加载预览/.test(String(e.text ?? ""))), `应观察到「正在加载预览」加载提示（timeline=${JSON.stringify(summary.rows[CASE_ROW]?.timeline ?? [])}）`).toBe(true); // A2
    expect(summary.rows[CASE_ROW]?.stageLoaded ?? false, `加载完成后 stage 应可用（status 移除/backend 文本/canvas/reset 可用/retry 隐藏；stage=${JSON.stringify(summary.rows[CASE_ROW]?.stage ?? null)}）`).toBe(true); // A3
    expect(summary.rows[CASE_ROW]?.loadingBeforeLoaded ?? false, "加载提示应先于加载完成出现（时序事件顺序）").toBe(true); // A4
    expect(skippedRows, "单行应执行，不得以 skip 充数").toEqual([]);
  });
});
