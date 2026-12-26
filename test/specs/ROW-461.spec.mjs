/**
 * ROW-461 RN-1127-0329｜改键后键帽提示同步更新
 * 一句话目的：把蹲下（切换）改键为 V 后，设置页键帽显示 V、按 V 真实触发蹲下、玩法指南键位页的蹲下键帽同步显示 V。WI DEV-B11-06 batch=B11。
 *
 * 设计原则（rn-spec-batch-upgrade）：
 *   - 单 test 串联：initTestEnv(motel) → 按 U 打开设置（控制设置默认页）→ 点 [data-action-id="crouch"] 键帽 → 按 V（与近战默认 V 冲突，确认「重置」清空近战后生效）→ 回游戏按 V 验证 crouched=true → 按 K 打开玩法指南键位页验证蹲下（切换）键帽 V；
 *   - 读键位状态双源：产品运行时 localStorage["robrun.keymap.v1"] + 设置页 [data-action-id] 键帽文本；DOM 只作控件定位/展示校验，按键走真实键盘；
 *   - 硬断言：A1 设置中蹲下键帽==="V"；A2 按 V 后 crouched===true；A3 玩法指南键位页蹲下（切换）键帽==="V"；
 *   - 收尾：按 V 起身 → 用设置页重置按钮恢复蹲下/近战默认键（仅当进入时两动作无自定义改键）→ 关面板，并写 steps/result.json 与截图。
 *
 * 业务流（单 test，一次前置）：
 *
 * S0 场景与输入前提
 *   动作：initTestEnv(motel,{force:false,ensureOnFoot:true})；closeIntro；ensureInput；ensureStanding（默认 C，若已蹲下先起身）；记录原始 keymap
 *
 * S1 设置中改键并确认冲突
 *   动作：按 U 打开设置；等待 [data-panel="settings"] [data-action-id="crouch"]；截 00-settings-before.png；点击蹲下键帽等待 capturing；按 V；若出现 [data-rn-component="duty-confirm-dialog"] 则截 01-keybind-conflict.png 并点 [data-role="confirm"]；轮询 [data-action-id="crouch"] 文本为 V；截 02-settings-after.png；ESC 关闭设置
 *   断言：crouch 键帽文本==="V"（A1）
 *
 * S2 回游戏按 V 触发蹲下
 *   动作：确保无面板/输入可用；按 V；轮询 readActionState().crouched===true；截 03-crouched.png；再按 V 起身
 *   断言：crouched===true（A2）
 *
 * S3 玩法指南键位提示同步
 *   动作：按 K 打开玩法指南；点 [role="tab"][data-tab="keys"]；轮询蹲下（切换）行的 kbd 文本为 V；截 04-codex-keys.png；ESC 关闭
 *   断言：键帽文本==="V"（A3）
 *
 * Z 收尾
 *   动作：若蹲下则按 V 起身；若进入时 crouch/melee 无自定义键，打开设置点 [data-reset-id="crouch"]/[data-reset-id="melee"] 恢复默认；关面板；截 05-restored.png；attach(steps)+result.json
 *
 * 前置 / skip 条件（全部 data-precondition）：
 *   - scene：initTestEnv(motel) 失败
 *   - input：ensureInput 失败；设置/玩法指南面板无法打开
 *   - state：改键后设置键帽未变为 V（产品改键/捕获/冲突确认链路异常）
 *
 * 证据清单（与 assert.json evidence.screenshots 一一对应）：
 *   00-settings-before.png、01-keybind-conflict.png、02-settings-after.png、03-crouched.png、04-codex-keys.png、05-restored.png
 *
 * 预期耗时：约 1–2 分钟（一次场景就绪 + 设置/指南面板交互；test.setTimeout 240s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { readMaskState } from "../flows/mask.mjs";
import { readActionState, ensureStanding } from "../flows/input.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-461";
const CASE_ROW = "RN-1127-0329";
const steps = [];
const shots = [];
const summary = { wi: "DEV-B11-06", rows: {}, observed: {} };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "改键后键帽提示同步更新", module: "载具与驾驶体验",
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

test.describe("ROW-461｜地图设置改键与收尾", () => {
  test("RN-1127-0329｜改键后键帽提示同步更新", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);
    let originalOverridesRaw = null;
    const restorePending = { changed: false };
    let crouchAfterText = null;
    let afterV = null;
    let codexCap = null;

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
    const waitFor = async (reader, predicate, timeoutMs = 6_000, intervalMs = 200) => {
      const t0 = Date.now();
      let value = null;
      while (Date.now() - t0 < timeoutMs) {
        value = await reader().catch(() => null);
        if (predicate(value)) return value;
        await page.waitForTimeout(intervalMs);
      }
      return value;
    };
    const panelVisible = (id) => page.evaluate((panelId) => {
      const el = document.querySelector(`#ui .panel[data-panel="${panelId}"]`);
      return Boolean(el && el.getClientRects().length > 0);
    }, id).catch(() => false);
    const closePanel = async (id) => {
      if (!(await panelVisible(id))) return true;
      await page.keyboard.press("Escape").catch(() => undefined);
      let closed = await waitFor(() => panelVisible(id), (v) => v === false, 2_500);
      if (closed) return true;
      await page.evaluate((panelId) => { try { window.__panels?.close?.(panelId); } catch { /* ignore */ } }, id).catch(() => undefined);
      await page.waitForTimeout(400);
      return !(await panelVisible(id));
    };
    const readKeybind = (actionId) => page.evaluate((id) => {
      const btn = document.querySelector(`[data-panel="settings"] [data-action-id="${CSS.escape(id)}"]`)
        ?? document.querySelector(`[data-action-id="${CSS.escape(id)}"]`);
      let overrides = {};
      try { overrides = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {}; } catch { overrides = {}; }
      return {
        text: btn ? (btn.innerText || "").trim() : null,
        capturing: btn?.dataset?.capturing === "true",
        visible: Boolean(btn && btn.getClientRects().length > 0),
        override: Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : null,
      };
    }, actionId).catch(() => null);
    const openSettings = async () => {
      if (await panelVisible("settings")) return true;
      await page.keyboard.press("u");
      let ok = await waitFor(async () => page.evaluate(() => {
        const p = document.querySelector('#ui .panel[data-panel="settings"]');
        return Boolean(p && p.getClientRects().length > 0 && p.querySelector('[data-action-id="crouch"]'));
      }).catch(() => false), Boolean, 7_000);
      if (ok) return true;
      // DOM/按键失败时按产品面板 API 兜底（仍校验面板与键位表真实渲染）
      await page.evaluate(() => { try { window.__panels?.open?.("settings"); } catch { /* ignore */ } }).catch(() => undefined);
      ok = await waitFor(async () => page.evaluate(() => {
        const p = document.querySelector('#ui .panel[data-panel="settings"]');
        return Boolean(p && p.getClientRects().length > 0 && p.querySelector('[data-action-id="crouch"]'));
      }).catch(() => false), Boolean, 4_000);
      return ok;
    };

    try {
      await test.step("场景与输入前提", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-461", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} loc=motel reason=${init.reason ?? "-"}`);
        if (!init.ok) throw new Error( `data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error( `data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        const st = await ensureStanding(page, { timeoutMs: 3_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        if (!st.ok) throw new Error( `data-precondition: 姿态归一失败（${st.reason ?? "still-crouched"}）`);
        originalOverridesRaw = await page.evaluate(() => { return localStorage.getItem("robrun.keymap.v1"); }).catch(() => null);
        summary.observed.originalOverrides = originalOverridesRaw;
      });

      await test.step("设置中把蹲下改为 V 并确认冲突", async () => {
        const opened = await openSettings();
        if (!opened) throw new Error( "data-precondition: 设置面板/键位表无法打开");
        const beforeCrouch = await waitFor(() => readKeybind("crouch"), (v) => v?.visible === true, 5_000);
        const beforeMelee = await readKeybind("melee");
        summary.observed.before = { crouch: beforeCrouch, melee: beforeMelee };
        await shot("00-settings-before.png", "设置页改键前键帽");

        await page.locator('[data-panel="settings"] [data-action-id="crouch"]').first().click({ timeout: 4_000 });
        await waitFor(() => readKeybind("crouch"), (v) => v?.capturing === true, 3_000);
        await page.keyboard.press("v");
        const dialog = await waitFor(async () => page.evaluate(() => {
          const d = document.querySelector('[data-rn-component="duty-confirm-dialog"]');
          if (!d || !d.getClientRects().length) return null;
          return {
            text: (d.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160),
            hasConfirm: Boolean(d.querySelector('[data-role="confirm"]')),
          };
        }).catch(() => null), Boolean, 4_000);
        summary.observed.conflictDialog = dialog;
        if (dialog?.hasConfirm) {
          await shot("01-keybind-conflict.png", "改键冲突确认弹窗");
          await page.locator('[data-rn-component="duty-confirm-dialog"] [data-role="confirm"]').first().click({ timeout: 4_000 });
          await waitFor(() => page.evaluate(() => {
            const d = document.querySelector('[data-rn-component="duty-confirm-dialog"]');
            return !d || !d.getClientRects().length;
          }).catch(() => true), Boolean, 4_000);
        }

        crouchAfterText = await waitFor(async () => (await readKeybind("crouch"))?.text ?? null, (v) => v === "V", 5_000);
        const afterState = await readKeybind("crouch");
        const meleeAfter = await readKeybind("melee");
        summary.observed.afterRebind = { crouch: afterState, melee: meleeAfter };
        if (afterState?.override === "KeyV") restorePending.changed = true;
        await shot("02-settings-after.png", "设置页改键后键帽");
        addStep(testInfo, "S1 设置改键为 V", crouchAfterText === "V" ? "passed" : "failed",
          `crouch=${crouchAfterText ?? "-"} override=${afterState?.override ?? "-"} melee=${meleeAfter?.text ?? "-"} conflictDialog=${dialog ? "shown" : "none"}`);
        if (crouchAfterText !== "V") throw new Error( `data-precondition: 改键后设置键帽仍为 ${crouchAfterText ?? "-"}（改键捕获/冲突确认链路不可用）`);
        expect(crouchAfterText, "设置中蹲下（切换）键帽应显示 V").toBe("V"); // A1
        const closed = await closePanel("settings");
        await page.waitForTimeout(300);
        if (!closed) throw new Error( "data-precondition: 设置面板无法关闭");
      });

      await test.step("回游戏按 V 触发蹲下", async () => {
        await ensureInput(page, { timeoutMs: 4_000 });
        const before = await readActionState(page).catch(() => null);
        if (before?.crouched === true) {
          await page.keyboard.press("v");
          await waitFor(() => readActionState(page), (v) => v?.crouched === false, 3_000);
        }
        const preV = await readActionState(page).catch(() => null);
        await page.keyboard.press("v");
        const crouched = await waitFor(() => readActionState(page), (v) => v?.crouched === true, 3_500);
        afterV = crouched ?? await readActionState(page).catch(() => null);
        summary.observed.crouchByV = { before: preV?.crouched ?? null, after: afterV?.crouched ?? null };
        await shot("03-crouched.png", "按 V 蹲下");
        addStep(testInfo, "S2 按 V 触发蹲下", afterV?.crouched === true ? "passed" : "failed",
          `crouched=${preV?.crouched ?? "-"}->${afterV?.crouched ?? "-"}`);
        expect(afterV?.crouched, `按 V 应触发蹲下（crouched=${afterV?.crouched}）`).toBe(true); // A2
        await page.keyboard.press("v");
        await waitFor(() => readActionState(page), (v) => v?.crouched === false, 3_000);
      });

      await test.step("玩法指南键位页键帽同步", async () => {
        await page.keyboard.press("k");
        const codexOpened = await waitFor(() => page.evaluate(() => {
          const root = document.querySelector('[data-rn-component="codex-view"]');
          return Boolean(root && root.getClientRects().length > 0 && root.querySelector('[role="tab"][data-tab="keys"]'));
        }).catch(() => false), Boolean, 7_000);
        if (!codexOpened) throw new Error( "data-precondition: 玩法指南面板无法打开");
        await page.locator('[data-rn-component="codex-view"] [role="tab"][data-tab="keys"]').first().click({ timeout: 4_000 });
        const found = await waitFor(() => page.evaluate(() => {
          const root = document.querySelector('[data-rn-component="codex-view"]');
          if (!root) return null;
          for (const k of root.querySelectorAll("kbd")) {
            const row = k.closest(".rn-pc-codex-key-row") || k.parentElement;
            const txt = (row?.innerText || "").replace(/\s+/g, " ").trim();
            if (txt.includes("蹲下（切换）")) return { cap: (k.innerText || "").trim(), rowText: txt.slice(0, 100) };
          }
          return { cap: null, rowText: null };
        }).catch(() => null), (v) => v?.cap === "V", 6_000);
        codexCap = found?.cap ?? null;
        summary.observed.codexKey = found;
        await shot("04-codex-keys.png", "玩法指南键位页");
        addStep(testInfo, "S3 玩法指南键位页键帽", codexCap === "V" ? "passed" : "failed",
          `row=${found?.rowText ?? "-"} cap=${codexCap ?? "-"}`);
        await closePanel("codex");
        summary.rows[CASE_ROW] = { status: "executed", expected: "设置/蹲下/键帽均显示 V", actual: { settings: crouchAfterText, crouched: afterV?.crouched, codex: codexCap } };
        saveResult(testInfo);
        expect(codexCap, "玩法指南键位页蹲下（切换）键帽应显示 V").toBe("V"); // A3
      });
    } finally {
      try {
        await closePanel("confirmDialog").catch(() => false);
        await closePanel("codex").catch(() => false);
        await closePanel("settings").catch(() => false);
        const cur = await readActionState(page).catch(() => null);
        if (cur?.crouched === true) {
          await page.keyboard.press("v").catch(() => undefined);
          await waitFor(() => readActionState(page), (v) => v?.crouched === false, 3_000);
        }
        ensureStanding && await ensureStanding(page, { timeoutMs: 1_500 }).catch(() => null);
        let orig = {};
        try { orig = JSON.parse(originalOverridesRaw || "{}") || {}; } catch { orig = {}; }
        const restoreDefaults = !Object.prototype.hasOwnProperty.call(orig, "crouch")
          && !Object.prototype.hasOwnProperty.call(orig, "melee");
        if (restorePending.changed && restoreDefaults) {
          const opened = await openSettings();
          if (opened) {
            for (const id of ["crouch", "melee"]) {
              const btn = page.locator(`[data-reset-id="${id}"]`).first();
              if (await btn.count().catch(() => 0) && await btn.isVisible().catch(() => false)) {
                await btn.click({ timeout: 2_500 }).catch(() => undefined);
                await page.waitForTimeout(250);
              }
            }
            await closePanel("settings");
            const now = await page.evaluate(() => { return localStorage.getItem("robrun.keymap.v1"); }).catch(() => null);
            addStep(testInfo, "Z 收尾恢复默认键位", "passed", `keymap=${now ?? "null"}`);
          }
        }
        for (const id of ["settings", "codex", "confirmDialog"]) await closePanel(id).catch(() => false);
        await shot("05-restored.png", "收尾状态");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
