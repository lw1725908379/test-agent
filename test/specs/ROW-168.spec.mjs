/**
 * ROW-168 RN-1127-0083｜在设置中依次切换中、英、泰、印尼语
 * 一句话目的：打开 U 设置「其他 → 语言」，依次选择简体中文 / English / ไทย / Bahasa Indonesia，记录每次实际显示语言、选中态与缺译异常数；只记录四语走查，不写「四语通过」。WI DEV-B01-02 batch=B01。
 *
 * 设计原则：
 *   - 真实设置 UI：按 U 打开设置 → 点 [role=tab][data-tab="other"] → 点击 [data-option-id="zh|en|th|id"]；
 *   - 每次切换等运行时生效：localStorage['robrun.lang.v1'] + documentElement.lang（zh→zh-CN）；读取设置面板文本、当前语言按钮 aria-pressed、四个语言选项标签；
 *   - 缺译/占位符异常按实际显示统计（正则 {var}/undefined/NaN + 空文本），只记录不判四语质量；
 *   - 硬断言：A1 四语依次切换均生效（switched===["zh","en","th","id"]）；A2 四语均记录到非空设置文本与缺译数字（coverage===4）；A3 结果只记 recorded-only（不写四语通过）。
 *   - 收尾恢复进入时语言。
 *
 * 业务流（单 test）：
 * S0 场景与前置：initTestEnv(motel,force:false) → closeIntro → ensureInput → 记录原语言；截 00-start.png
 * S1 打开设置其他页：按 U → 等设置面板 → 点 [role=tab][data-tab="other"] → 读语言分段选项（zh/en/th/id 均存在且可选）；截 01-language-options.png
 * S2 依次切换四语：每个语言点击 [data-option-id] → 等 localStorage/documentElement.lang 生效 → 记录实际 lang、selected、optionLabels、textLen、missingCount → 截图 lang-<id>.png
 * S3 断言与记录：switched 四语；coverage=4；verdict=recorded-only；summary.rows 记录样本
 * Z 收尾：切换回原语言 → 关设置 → 截 99-restored.png → attach(steps)+result.json
 *
 * 前置 / skip 条件：
 *   - scene：initTestEnv(motel) 失败
 *   - input：ensureInput !ok 或设置面板/语言分段无法打开
 *
 * 证据清单：00-start.png、01-language-options.png、lang-zh.png、lang-en.png、lang-th.png、lang-id.png、99-restored.png
 * 预期耗时：约 30–60 秒（test.setTimeout 240s）。
 * 断言顺序：S0 场景/原语言 → S1 打开设置「其他」语言选项 → S2 依次切换四语并记录/截图 → S3 断言（A1 四语均生效 / A2 四语记录与缺译统计 / A3 recorded-only）→ finally 切回原语言/关设置/截图 → 证据完整性 → skippedRows 守卫。
 * 资源预算：无 GM 物品/资金/刷敌/锁血；真实 U 设置面板切四语（zh/en/th/id），仅改 localStorage lang 与 documentElement.lang，收尾切回原语言并关设置；不改背包/身份/任务/存档；不改 lane/账号/共享房。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

const CASE_ID = "ROW-168";
const CASE_ROW = "RN-1127-0083";
const LANGS = ["zh", "en", "th", "id"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B01-02", rows: {}, observed: { records: [] }, coverage: 0, verdict: "recorded-only" };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "在设置中依次切换中、英、泰、印尼语", module: "进入与准备",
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

test.describe("ROW-168｜多语言切换", () => {
  test("RN-1127-0083｜在设置中依次切换中、英、泰、印尼语", async ({ game }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = game;
    saveResult(testInfo);
    let originalLang = "zh";
    const switchedLangs = [];
    let coverageCount = 0;
    let optionsSeen = [];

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
      const closed = await waitFor(() => panelVisible(id), (v) => v === false, 2_500);
      if (closed) return true;
      await page.evaluate((panelId) => { try { window.__panels?.close?.(panelId); } catch { /* ignore */ } }, id).catch(() => undefined);
      await page.waitForTimeout(300);
      return !(await panelVisible(id));
    };
    const openLanguagePanel = async () => {
      if (!(await panelVisible("settings"))) {
        await page.keyboard.press("u");
        const opened = await waitFor(() => panelVisible("settings"), Boolean, 6_000);
        if (!opened) return false;
      }
      await page.locator('#ui .panel[data-panel="settings"] [role="tab"][data-tab="other"]').first().click({ timeout: 3_000 }).catch(() => undefined);
      const ready = await waitFor(() => page.evaluate(() => {
        const p = document.querySelector('#ui .panel[data-panel="settings"]');
        return Boolean(p && p.querySelector('[data-option-id="zh"]') && p.querySelector('[data-option-id="id"]'));
      }).catch(() => false), Boolean, 5_000);
      return Boolean(ready);
    };
    const readLangPanel = (lang = null) => page.evaluate((want) => {
      const p = document.querySelector('#ui .panel[data-panel="settings"]');
      if (!p) return null;
      const tx = (p.innerText || "").replace(/\s+/g, " ").trim();
      const opts = [...p.querySelectorAll("[data-option-id]")]
        .filter((e) => e.getClientRects().length > 0)
        .map((e) => ({ id: e.getAttribute("data-option-id"), label: (e.innerText || "").trim(), pressed: e.getAttribute("aria-pressed") === "true" }));
      const selected = opts.find((o) => o.pressed)?.id ?? null;
      const stored = (() => { try { return localStorage.getItem("robrun.lang.v1"); } catch { return null; } })();
      const htmlLang = String(document.documentElement.lang || "");
      const match = want ? (want === "zh" ? htmlLang.startsWith("zh") : htmlLang.startsWith(want)) : null;
      const ph = tx.match(/\{[A-Za-z_][\w.:-]*\}|\{\d+\}|\bundefined\b|\bNaN\b/g) ?? [];
      return { text: tx.slice(0, 260), textLen: tx.length, opts, selected, stored, htmlLang, match, placeholderHits: [...new Set(ph)].slice(0, 8), missingCount: ph.length + (tx.length ? 0 : 1) };
    }, lang).catch(() => null);

    try {
      await test.step("场景与设置语言页前置", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-168", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
        if (!init.ok) throw new Error(`data-precondition: 场景初始化失败（${init.reason ?? "unknown"}）`);
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) throw new Error(`data-precondition: 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`);
        for (const id of ["settings", "confirmDialog"]) await closePanel(id);
        originalLang = await page.evaluate(() => {
          try { const l = localStorage.getItem("robrun.lang.v1"); return ["zh", "en", "th", "id"].includes(l) ? l : "zh"; } catch { return "zh"; }
        }).catch(() => "zh").then((l) => (LANGS.includes(l) ? l : "zh"));
        summary.observed.originalLang = originalLang;
        await shot("00-start.png", "走查起点");
        const ready = await openLanguagePanel();
        if (!ready) throw new Error("data-precondition: 设置「其他→语言」分段无法打开");
        const options = await readLangPanel();
        optionsSeen = options?.opts ?? [];
        const ids = optionsSeen.map((o) => o.id).filter(Boolean);
        addStep(testInfo, "S1 设置其他→语言选项", LANGS.every((l) => ids.includes(l)) ? "passed" : "failed", `options=${JSON.stringify(optionsSeen)}`);
        await shot("01-language-options.png", "设置-其他-语言");
        if (!LANGS.every((l) => ids.includes(l))) throw new Error(`data-precondition: 语言选项不完整（ids=${ids.join("|")}）`);
      });

      await test.step("依次切换四语并记录显示/缺译", async () => {
        for (const lang of LANGS) {
          const ready = await openLanguagePanel();
          if (!ready) {
            addStep(testInfo, `S2 切换语言 ${lang}`, "failed", "设置语言面板不可用");
            continue;
          }
          await page.locator(`#ui .panel[data-panel="settings"] [data-option-id="${lang}"]`).first().click({ timeout: 4_000 }).catch(() => undefined);
          const state = await waitFor(() => readLangPanel(lang), (v) => v?.match === true && v?.selected === lang, 6_000);
          const rec = state ?? { text: "", textLen: 0, selected: null, stored: null, htmlLang: "", match: false, placeholderHits: [], missingCount: 1 };
          const ok = Boolean(rec.ok !== false && rec.match && rec.selected === lang && rec.textLen > 0);
          if (ok) {
            switchedLangs.push(lang);
            coverageCount += 1;
          }
          summary.observed.records.push({
            lang, ok, stored: rec.stored, htmlLang: rec.htmlLang, selected: rec.selected,
            optionLabels: (rec.opts ?? []).map((o) => `${o.id}:${o.label}${o.pressed ? "*" : ""}`),
            textLen: rec.textLen, missingCount: rec.missingCount, placeholderHits: rec.placeholderHits, sample: rec.text,
          });
          await shot(`lang-${lang}.png`, `语言 ${lang} 设置页`);
          addStep(testInfo, `S2 切换语言 ${lang}`, ok ? "passed" : "failed",
            `selected=${rec.selected ?? "-"} htmlLang=${rec.htmlLang || "-"} stored=${rec.stored ?? "-"} textLen=${rec.textLen} missing=${rec.missingCount} sample=${String(rec.text || "-").slice(0, 60)}`);
        }
        summary.coverage = coverageCount;
        summary.rows[CASE_ROW] = { status: "executed", switched: switchedLangs.slice(), coverage: coverageCount, records: summary.observed.records.map((r) => ({ lang: r.lang, ok: r.ok, missingCount: r.missingCount, htmlLang: r.htmlLang })), verdict: "recorded-only" };
        saveResult(testInfo);
        addStep(testInfo, "S3 四语记录汇总", coverageCount === 4 ? "passed" : "failed",
          `switched=${JSON.stringify(switchedLangs)} coverage=${coverageCount} missing=${summary.observed.records.map((r) => `${r.lang}:${r.missingCount}`).join("/")} verdict=${summary.verdict}`);
      });

      expect(switchedLangs, `设置中四语应依次切换生效（实际=${JSON.stringify(switchedLangs)}）`).toEqual(["zh", "en", "th", "id"]); // A1
      expect(coverageCount, `四语均应记录实际显示与缺译数（coverage=${coverageCount}）`).toBe(4); // A2
      expect(summary.verdict, "只记录四语走查，不写「四语通过」").toBe("recorded-only"); // A3
    } finally {
      try {
        const ready = await openLanguagePanel().catch(() => false);
        if (ready) {
          await page.locator(`#ui .panel[data-panel="settings"] [data-option-id="${originalLang}"]`).first().click({ timeout: 3_000 }).catch(() => undefined);
          const restored = await waitFor(() => readLangPanel(originalLang), (v) => v?.match === true && v?.selected === originalLang, 4_000);
          addStep(testInfo, "Z 收尾恢复语言", restored ? "passed" : "failed", `lang=${originalLang} selected=${restored?.selected ?? "-"} htmlLang=${restored?.htmlLang ?? "-"}`);
        }
        await closePanel("settings");
        await shot("99-restored.png", "收尾恢复语言");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再 test.skip 落地。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};
