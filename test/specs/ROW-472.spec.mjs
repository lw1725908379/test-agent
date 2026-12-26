/**
 * ROW-472 RN-1127-0017｜对话弹窗未关闭时重复按E
 * 一句话目的：与烙印经纪人打开对话后保持弹窗打开，连续按 E 3 次，验证对话仍打开、不叠加多个对话窗口、场景交互未被穿透触发。WI DEV-B00-02 batch=B00。
 *
 * 设计原则：
 *   - preparePrisonStory(require:"talk") 自重置到红名号（kol<1），closeIntro/ensureInput 后走位到 tattooist（interact-walk --reach-only，录制路线 spawn_to_tattooist）；
 *   - 打开对话走产品交互命令 actMenu("inter:tattooist", 菜单可选项)；对话读取用 readDialogueUi/产品 data-panel=dialogue + 面板栈，不依赖 class 文案；
 *   - 连续按真实键盘 E 3 次，逐次记录对话 open 与可见面板列表并截图；硬断言：A1 三次每次对话均保持 open（openSeq===true,true,true）；A2 每次可见 dialogue 面板恰好 1 个；A3 每次可见面板仅 ["dialogue"]（防止关闭后被下一次 E 重新触发场景交互）；A4 仍在 prison；
 *   - 收尾关闭对话（产品面板关闭/closeIntro），落盘 result.json + steps + 截图。
 *
 * 业务流（单 test）：
 * S0 前置：preparePrisonStory(talk) → closeIntro → ensureInput → hasInter(tattooist) → 走位到 tattooist（--reach-only）；截 00-reach.png
 * S1 打开对话：readInteraction(tattooist) 取首个非 blocked 选项 → actMenu("inter:tattooist", option) → 等 dialogue open；记录 before 状态/面板；截 01-dialogue-open.png
 * S2 连续按 E 3 次：每次 press("e") + 等 450ms，读 readDialogueUi + 可见 #ui .panel[data-panel]；截 02/03/04-after-eN.png
 * S3 断言与记录：A1 openSeq===[true,true,true]；A2 dialogue 面板序列===[1,1,1]；A3 可见面板序列===[[dialogue],[dialogue],[dialogue]]；A4 locId==="prison"
 * Z 收尾：关闭对话（若仍开）→ 截 05-closed.png → attach(steps)+result.json
 *
 * 前置 / skip 条件：
 *   - scene：preparePrisonStory 失败（剧情重置/进红名号失败）
 *   - input：ensureInput 失败、无 tattooist 交互点、走位未到（interact-walk reach-only 失败）、产品菜单无可用选项或对话未打开
 *
 * 证据清单：00-reach.png、01-dialogue-open.png、02-after-e1.png、03-after-e2.png、04-after-e3.png、05-closed.png
 * 预期耗时：约 2–4 分钟（含 prison reset + direct intro boot；test.setTimeout 360s）。
 * 断言顺序：S0 前置 → S1 打开对话 → S2 连续按 E×3 → S3 断言记录（A1 三次对话均 open / A2 每次 dialogue 面板恰好 1 个 / A3 可见面板仅 [dialogue] / A4 仍在 prison）→ finally 关闭对话/截图 → 证据完整性 → skippedRows 守卫。
 * 资源预算：无 GM 物品/资金/锁血；仅 preparePrisonStory(talk) 重置剧情到红名号 + interact-walk 录制路线走到 tattooist + 真实按 E；不消耗一次性门/容器/账号物品；收尾关闭对话/closeIntro；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { preparePrisonStory } from "../flows/story.mjs";
import { closeIntro, hasInter, interact, readState } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { actMenu, readDialogueUi, readInteraction } from "../flows/ui-bridge.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-472";
const CASE_ROW = "RN-1127-0017";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B00-02", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "对话弹窗未关闭时重复按E", module: "进入与准备",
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

test.describe.configure({ retries: 0 });
test.use({ scene: false, trace: "off" });

test.describe("ROW-472｜监狱船红名号引导", () => {
  test("RN-1127-0017｜对话弹窗未关闭时重复按E", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    let lastDialogue = null;
    let lastPanels = [];
    let dialoguePanelCount = 0;
    let afterState = null;

    const shot = async (name, label) => {
      const file = testInfo.outputPath(name);
      let size = 0;
      for (let i = 0; i < 2; i += 1) {
        await page.screenshot({ path: file }).catch(() => undefined);
        try { size = fs.statSync(file).size; } catch { size = 0; }
        if (size > 1_000) break;
        await page.waitForTimeout(300);
      }
      shots.push({ name, label, path: file, size });
      if (size > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
      saveResult(testInfo);
      return size;
    };
    const waitFor = async (reader, predicate, timeoutMs = 6_000, intervalMs = 250) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const visiblePanels = () => page.evaluate(() => {
      return [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => e.dataset.panel);
    }).catch(() => []);
    const readDlg = async () => {
      const ui = await readDialogueUi(page).catch(() => null);
      return {
        open: Boolean(ui?.a11y?.open || ui?.product?.dom?.open),
        a11yOpen: Boolean(ui?.a11y?.open),
        productOpen: Boolean(ui?.product?.dom?.open),
        speaker: ui?.product?.dom?.speaker ?? ui?.a11y?.name ?? "",
        line: (ui?.product?.dom?.line ?? ui?.a11y?.line ?? "").slice(0, 80),
        answers: Array.isArray(ui?.a11y?.answers) ? ui.a11y.answers.length : 0,
      };
    };

    try {
      await test.step("红名号前置与对话打开", async () => {
        const prep = await preparePrisonStory(page, { require: "talk", testInfo });
        addStep(testInfo, "S0 剧情前置", prep.ok ? "passed" : "failed", `reset=${prep.reset} how=${prep.how} ms=${prep.ms} reason=${prep.reason ?? "-"}`);
        if (!prep.ok) throw new Error( `data-precondition: 剧情前置无法建立（${prep.reason ?? "unknown"}）`);
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        if (!(await hasInter(page, "tattooist"))) throw new Error( "data-precondition: 当前场景没有 tattooist 交互点");
        const reach = await Promise.resolve().then(() => interact("tattooist", ["--reach-only", "--route=spawn_to_tattooist"])).catch(() => null);
        const reachable = Boolean(reach && (reach.inReach === null || reach.prompt));
        addStep(testInfo, "S0 走位到烙印经纪人", reachable ? "passed" : "failed", `inReach=${JSON.stringify(reach?.inReach ?? null)} prompt=${reach?.prompt?.title ?? "-"} via=${reach?.via ?? "-"}`);
        await shot("00-reach.png", "走位到烙印经纪人");
        if (!reachable) throw new Error( `data-precondition: 走位未到 tattooist（inReach=${JSON.stringify(reach?.inReach ?? null)}）`);
        const menu = await readInteraction(page, "tattooist");
        const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? null;
        if (!opt) throw new Error( `data-precondition: tattooist 菜单无可用选项（menu=${JSON.stringify(menu)}）`);
        const openRes = await actMenu(page, "inter:tattooist", opt.id).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        const before = await waitFor(readDlg, (v) => v?.open === true, 5_000);
        const panelsBefore = await visiblePanels();
        summary.observed.open = { menuOption: opt, act: openRes, dialogue: before, panels: panelsBefore };
        await shot("01-dialogue-open.png", "对话打开");
        addStep(testInfo, "S1 产品交互打开对话", before?.open ? "passed" : "failed",
          `option=${opt.id} ack=${openRes?.ok === true} open=${before?.open ?? false} speaker=${before?.speaker || "-"} panels=${panelsBefore.join("|") || "-"}`);
        if (!before?.open) throw new Error( `data-precondition: 对话未打开（option=${opt.id}, act=${JSON.stringify(openRes)}）`);
      });

      await test.step("连续按 E 3 次并记录", async () => {
        const snaps = [];
        for (let i = 1; i <= 3; i += 1) {
          await page.keyboard.press("e");
          await page.waitForTimeout(450);
          const dlg = await readDlg();
          const panels = await visiblePanels();
          snaps.push({ i, ...dlg, panels });
          await shot(`0${i + 1}-after-e${i}.png`, `第 ${i} 次按 E 后`);
          addStep(testInfo, `S2 按 E 第 ${i} 次`, dlg.open ? "recorded" : "recorded",
            `open=${dlg.open} answers=${dlg.answers} panels=${panels.join("|") || "-"} line=${dlg.line || "-"}`);
        }
        lastDialogue = snaps.at(-1) ?? null;
        lastPanels = lastDialogue?.panels ?? [];
        dialoguePanelCount = lastPanels.filter((id) => id === "dialogue").length;
        const openSeq = snaps.map((s) => Boolean(s.open));
        const dialogueCountSeq = snaps.map((s) => s.panels.filter((id) => id === "dialogue").length);
        const panelSeq = snaps.map((s) => s.panels);
        const allOpen = openSeq.every(Boolean);
        const onlyDialogueEvery = panelSeq.every((p) => p.length === 1 && p[0] === "dialogue");
        afterState = await readState(page);
        summary.observed.after = { snaps, lastPanels, openSeq, dialogueCountSeq, panelSeq, afterState: { locId: afterState?.locId, kol: afterState?.guideFlags?.kol, done: afterState?.guideDone } };
        summary.rows[CASE_ROW] = { status: "executed", expected: "每次按 E 后对话保持打开、仅 1 个对话窗、未穿透", actual: { openSeq, dialogueCountSeq, panelSeq, locId: afterState?.locId } };
        saveResult(testInfo);
        addStep(testInfo, "S3 对话/面板/位置复核", allOpen && dialogueCountSeq.every((n) => n === 1) && onlyDialogueEvery && afterState?.locId === "prison" ? "passed" : "failed",
          `openSeq=${JSON.stringify(openSeq)} dialogueCounts=${JSON.stringify(dialogueCountSeq)} panels=${JSON.stringify(panelSeq)} locId=${afterState?.locId ?? "-"}`);
        expect(openSeq, `连续按 E 3 次后每一步对话弹窗都应保持打开（openSeq=${JSON.stringify(openSeq)}）`).toEqual([true, true, true]); // A1
        expect(dialogueCountSeq, `每一步可见 dialogue 面板都应恰好 1 个（counts=${JSON.stringify(dialogueCountSeq)}）`).toEqual([1, 1, 1]); // A2
        expect(panelSeq, `连续按 E 不应穿透/关闭再重开其他面板（panels=${JSON.stringify(panelSeq)}）`).toEqual([["dialogue"], ["dialogue"], ["dialogue"]]); // A3
        expect(afterState?.locId, "场景交互不应被穿透触发，应仍在红名号（prison）").toBe("prison"); // A4
      });
    } finally {
      try {
        await page.evaluate(() => { try { window.__panels?.close?.("dialogue"); } catch { /* ignore */ } }).catch(() => undefined);
        await closeIntro(page).catch(() => undefined);
        await shot("05-closed.png", "收尾关闭对话");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
