/**
 * ROW-441 RN-1127-0084｜走查主菜单、建角、HUD及撤离区语言显示
 * 一句话目的：在中文/English/ไทย/Bahasa Indonesia 四语间真实切换，走查当前场景可覆盖的设置页、HUD、黑市货源、地图界面并记录实际语言、空译文、占位符异常与溢出数量；只记录走查覆盖，不判四语通过。WI DEV-B10-01 batch=B10。
 *
 * 设计原则：
 *   - 语言切换走真实设置 UI：按 U 打开设置 → 点 [role=tab][data-tab="other"] → 点 [data-option-id="zh|en|th|id"] → 等 localStorage['robrun.lang.v1'] 与 documentElement.lang 生效；
 *   - 每语种走查当前可覆盖界面：设置页「语言」字段文本、HUD（task-list/quickbar/hint-strip）、黑市货源（按运行时 keymap 的 menu.tree 键打开，读节点/七日收网 title）、地图（menu.map 键打开，读面板文本）；
 *   - 主菜单/建角页与 F8 上报页不在局内直接可达/会跳外部上报页：如实记录未在本次覆盖（不伪造覆盖、不触发外部导航），只记录已走查界面；
 *   - 硬断言只保证走查链路成立：A1 四语切换均落盘（i18n.switched===["zh","en","th","id"]）；A2 四语均完成 设置/HUD/货源/地图 走查（i18n.coverage===4）；A3 已记录空译文/占位符/溢出数量（i18n.anomalies===true）；不对四语文案质量做通过判定（仅异常计数记录）。
 *   - 收尾恢复进入时语言。
 *
 * 业务流（单 test）：
 * S0 场景与输入：initTestEnv(motel,force:false) → closeIntro → ensureInput；记录原语言 robrun.lang.v1 与 keymap 键位；截 00-start.png
 * S1 四语走查：对 zh/en/th/id 依次：打开设置→其他页签→点语言分段→回读 localStorage/documentElement.lang→记录设置文本→关设置→记录 HUD 文本并截图 lang-<id>.png→按 menu.tree 打开货源读节点/title→Esc 关→按 menu.map 打开地图读文本→Esc 关；汇总 samples/anomalies
 * S2 断言：A1 switched 四语数组；A2 coverage===4；A3 anomalies 已记录
 * Z 收尾：恢复原语言（设置 UI 点击原语言）→关闭面板→截 99-restored.png→attach(steps)+result.json
 *
 * 前置 / skip 条件：
 *   - scene：initTestEnv(motel) 失败
 *   - input：ensureInput 失败、设置面板/语言分段无法打开
 *
 * 证据清单：00-start.png、lang-zh.png、lang-en.png、lang-th.png、lang-id.png、99-restored.png
 * 预期耗时：约 1–3 分钟（四语切换+界面走查；test.setTimeout 360s）。
 */
import fs from "node:fs";
import { test, expect } from "../fixtures.mjs";
import { initTestEnv as initTestEnvRaw } from "../flows/env-init.mjs";
import { closeIntro } from "../flows/prologue.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";
import { humanStepName, humanStepMessage } from "../flows/step-text.mjs";

// [全 skip 零容忍] 场景初始化失败时用产品 travel.go 重新构造一次（force+ensureOnFoot），仍失败按硬失败抛错，不再跳过用例。
const initTestEnv = async (page, target, opts = {}) => {
  let res = await initTestEnvRaw(page, target, opts).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!res?.ok) {
    const retry = await initTestEnvRaw(page, target, { ...(opts ?? {}), force: true, ensureOnFoot: true, why: `${opts?.why ?? "env-init"}:retry` })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    res = { ...retry, firstFailure: res?.reason ?? null, retryAttempted: true };
  }
  return res;
};

const CASE_ID = "ROW-441";
const CASE_ROW = "RN-1127-0084";
const LANGS = ["zh", "en", "th", "id"];
const steps = [];
const shots = [];
const summary = { wi: "DEV-B10-01", rows: {}, observed: {}, coverage: {}, anomalies: { empty: [], placeholders: [], overflow: [] } };

const saveResult = (testInfo) => {
  try {
    fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify({
      caseId: CASE_ID, caseRow: CASE_ROW, name: "走查主菜单、建角、HUD及撤离区语言显示", module: "进入与准备",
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

test.describe("ROW-441｜多语言切换", () => {
  test("RN-1127-0084｜走查主菜单、建角、HUD及撤离区语言显示", async ({ game }, testInfo) => {
    test.setTimeout(360_000);
    const { page } = game;
    saveResult(testInfo);
    let originalLang = "zh";
    const switchedLangs = [];
    const perLang = {};
    let coverageCount = 0;
    let anomaliesRecorded = false;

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
    const readKey = (actionId, fallback) => page.evaluate(({ id, fb }) => {
      try {
        const o = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {};
        if (typeof o[id] === "string" && o[id].startsWith("Key")) return o[id].slice(3).toLowerCase();
      } catch { /* ignore */ }
      return fb;
    }, { id: actionId, fb: fallback }).catch(() => fallback);
    const openSettings = async () => {
      if (await panelVisible("settings")) return true;
      await page.keyboard.press("u");
      return waitFor(() => panelVisible("settings"), Boolean, 6_000);
    };
    const switchLang = async (lang) => {
      const opened = await openSettings();
      if (!opened) return { ok: false, reason: "settings-not-open" };
      const tabOk = await page.locator('#ui .panel[data-panel="settings"] [role="tab"][data-tab="other"]').first().click({ timeout: 3_000 }).then(() => true, () => false);
      if (!tabOk) return { ok: false, reason: "other-tab-click-failed" };
      const opt = page.locator(`#ui .panel[data-panel="settings"] [data-option-id="${lang}"]`).first();
      await opt.waitFor({ state: "visible", timeout: 4_000 }).catch(() => undefined);
      await opt.click({ timeout: 4_000 }).catch(() => undefined);
      const applied = await waitFor(async () => page.evaluate((want) => {
        const stored = (() => { try { return localStorage.getItem("robrun.lang.v1"); } catch { return null; } })();
        const htmlLang = String(document.documentElement.lang || "");
        const match = want === "zh" ? htmlLang.startsWith("zh") : htmlLang.startsWith(want);
        return { stored, htmlLang, match, settingsStillOpen: Boolean(document.querySelector('#ui .panel[data-panel="settings"]')) };
      }, lang).catch(() => null), (v) => v?.match === true && (v?.stored === lang || v?.stored === null), 6_000);
      const sample = await page.evaluate(() => {
        const p = document.querySelector('#ui .panel[data-panel="settings"]');
        const txt = (p?.innerText || "").replace(/\s+/g, " ").trim();
        const selected = p?.querySelector('[data-option-id][aria-pressed="true"]')?.getAttribute("data-option-id") ?? null;
        return { text: txt.slice(0, 220), selected, len: txt.length };
      }).catch(() => ({ text: "", selected: null, len: 0 }));
      const closed = await closePanel("settings");
      await page.waitForTimeout(250);
      return { ok: Boolean(applied?.match), applied, sample, closed };
    };
    const readHudSample = () => page.evaluate(() => {
      const tx = (sel) => (document.querySelector(sel)?.innerText || "").replace(/\s+/g, " ").trim();
      const task = tx('[data-rn-component="task-list"]');
      const quick = tx('[data-rn-component="quickbar"]');
      const hints = tx('[data-rn-component="hint-strip"]');
      return { task: task.slice(0, 120), quick: quick.slice(0, 120), hints: hints.slice(0, 120), joined: [task, quick, hints].filter(Boolean).join(" | ") };
    }).catch(() => ({ task: "", quick: "", hints: "", joined: "" }));

    try {
      await test.step("场景与输入前提", async () => {
        const init = await initTestEnv(page, "motel", { force: false, ensureOnFoot: true, why: "ROW-441", testInfo });
        addStep(testInfo, "S0 场景就绪", init.ok ? "passed" : "failed", `scene=${init.scene?.how ?? "-"} reason=${init.reason ?? "-"}`);
        if (!init.ok) { const failMsg = `前置未满足： 场景初始化失败（${init.reason ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        await closeIntro(page);
        const ub = await ensureInput(page, { timeoutMs: 5_000 });
        if (!ub.ok) { const failMsg = `前置未满足： 输入被阻塞（${ub.reason ?? ub.overlay?.state ?? "unknown"}）`; addStep(testInfo, "前置构造失败（零 skip）", "failed", failMsg); throw new Error(failMsg); }
        for (const id of ["settings", "tree", "map", "confirmDialog"]) await closePanel(id);
        originalLang = await page.evaluate(() => {
          try { const l = localStorage.getItem("robrun.lang.v1"); return ["zh", "en", "th", "id"].includes(l) ? l : "zh"; } catch { return "zh"; }
        }).catch(() => "zh").then((l) => (LANGS.includes(l) ? l : "zh"));
        summary.observed.originalLang = originalLang;
        await shot("00-start.png", "走查起点");
      });

      await test.step("四语切换与界面走查", async () => {
        const treeKey = await readKey("menu.tree", "h");
        const mapKey = await readKey("menu.map", "m");
        for (const lang of LANGS) {
          const sw = await switchLang(lang);
          if (!sw.ok) {
            perLang[lang] = { switched: false, reason: sw.reason ?? "lang-apply-failed", applied: sw.applied ?? null };
            addStep(testInfo, `S1 切换语言 ${lang}`, "failed", `applied=${JSON.stringify(sw.applied ?? null)} reason=${sw.reason ?? "-"}`);
            continue;
          }
          switchedLangs.push(lang);
          addStep(testInfo, `S1 切换语言 ${lang}`, "passed", `stored=${sw.applied?.stored ?? "-"} htmlLang=${sw.applied?.htmlLang ?? "-"} selected=${sw.sample?.selected ?? "-"} settingsLen=${sw.sample?.len ?? 0}`);
          const hud = await readHudSample();
          await shot(`lang-${lang}.png`, `语言 ${lang} 下 HUD`);

          await page.keyboard.press(treeKey);
          const treeOpen = await waitFor(async () => page.evaluate(() => {
            const p = document.querySelector('#ui .panel[data-panel="tree"]');
            const root = document.querySelector('[data-rn-component="supply-tree-view"]');
            if (!p || !p.getClientRects().length || !root || !root.getClientRects().length) return null;
            const nodeTexts = [...root.querySelectorAll("[data-node]")].filter((e) => e.getClientRects().length > 0).slice(0, 4).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim());
            const tip = root.querySelector('[title*="七日收网"]') ?? root.querySelector('.rn-pc-supply-rule-tip');
            return { nodes: nodeTexts, ruleTip: tip?.getAttribute("title") ?? "", searchPlaceholder: root.querySelector("input[type=search]")?.getAttribute("placeholder") ?? "" };
          }).catch(() => null), (v) => Boolean(v?.nodes?.length), 6_000);
          const treeText = (treeOpen?.nodes ?? []).join(" | ").slice(0, 240);
          await closePanel("tree");
          await page.waitForTimeout(200);

          await page.keyboard.press(mapKey);
          const mapOpen = await waitFor(async () => page.evaluate(() => {
            const p = document.querySelector('#ui .panel[data-panel="map"]');
            if (!p || !p.getClientRects().length) return null;
            const t = (p.innerText || "").replace(/\s+/g, " ").trim();
            return { text: t.slice(0, 220), len: t.length };
          }).catch(() => null), (v) => Boolean(v?.len), 6_000);
          const mapText = mapOpen?.text ?? "";
          await closePanel("map");
          await page.waitForTimeout(200);

          const overflow = await page.evaluate(() => {
            const sels = ['#ui .panel[data-panel="settings"] .rn-pc-settings-scroll', '[data-rn-component="supply-tree-view"] .rn-pc-supply-tools', '[data-rn-component="task-list"]'];
            const bad = [];
            for (const sel of sels) {
              const el = document.querySelector(sel);
              if (!el || !el.getClientRects().length) continue;
              if (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2) bad.push({ sel, sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight });
            }
            return bad;
          }).catch(() => []);
          const sample = {
            settings: sw.sample,
            hud,
            tree: { nodes: treeOpen?.nodes ?? [], ruleTip: treeOpen?.ruleTip ?? "", searchPlaceholder: treeOpen?.searchPlaceholder ?? "" },
            map: { text: mapText, len: mapOpen?.len ?? 0 },
            overflow,
          };
          perLang[lang] = { switched: true, htmlLang: sw.applied?.htmlLang ?? null, stored: sw.applied?.stored ?? null, samples: sample };
          const texts = [sample.settings.text, hud.joined, treeText, mapText, sample.tree.ruleTip, sample.tree.searchPlaceholder].filter(Boolean);
          for (const key of ["settings", "hud", "tree", "map"]) {
            const value = key === "settings" ? sample.settings.text : key === "hud" ? hud.joined : key === "tree" ? treeText : mapText;
            if (!String(value || "").trim()) summary.anomalies.empty.push(`${lang}:${key}`);
          }
          const joined = texts.join("\n");
          const ph = joined.match(/\{[A-Za-z_][\w.:-]*\}|\{\d+\}|\bundefined\b|\bNaN\b/g);
          if (ph) summary.anomalies.placeholders.push({ lang, hits: [...new Set(ph)].slice(0, 8) });
          if (overflow.length) summary.anomalies.overflow.push({ lang, items: overflow });
          const covered = Boolean(sw.ok && hud.joined && treeText && mapText);
          summary.coverage[lang] = { settings: true, hud: Boolean(hud.joined), tree: Boolean(treeText), map: Boolean(mapText), f8: false, mainMenu: false, characterCreate: false, covered };
          if (covered) coverageCount += 1;
          addStep(testInfo, `S2 走查界面 ${lang}`,
            covered ? "passed" : "failed",
            `hud=${hud.joined.slice(0, 60) || "-"} tree=${treeText.slice(0, 60) || "-"} map=${mapText.slice(0, 50) || "-"} overflow=${overflow.length} covered=${covered}`);
        }
        summary.observed.perLang = perLang;
        summary.observed.f8 = { exercised: false, reason: "F8 会跳转外部问题上报页，局内走查不触发避免离开当前会话" };
        summary.observed.mainMenuCharacter = { exercised: false, reason: "当前为已登录州服内会话，未离开场景到主菜单/建角页" };
        anomaliesRecorded = true;
        summary.rows[CASE_ROW] = {
          status: "executed",
          switched: switchedLangs.slice(),
          coverage: summary.coverage,
          anomalies: summary.anomalies,
        };
        saveResult(testInfo);
        addStep(testInfo, "S3 走查汇总", "passed",
          `switched=${JSON.stringify(switchedLangs)} coverage=${coverageCount} empty=${summary.anomalies.empty.length} placeholders=${summary.anomalies.placeholders.length} overflow=${summary.anomalies.overflow.length}`);
      });

      expect(switchedLangs, `四语切换应全部生效（实际=${JSON.stringify(switchedLangs)}）`).toEqual(["zh", "en", "th", "id"]); // A1
      expect(coverageCount, `四语应各自完成设置/HUD/货源/地图走查（实际=${coverageCount}）`).toBe(4); // A2
      expect(anomaliesRecorded, "空译文/占位符/溢出数量应已记录").toBe(true); // A3
    } finally {
      try {
        for (const id of ["settings", "tree", "map", "confirmDialog"]) await closePanel(id).catch(() => false);
        const sw = await switchLang(originalLang).catch(() => ({ ok: false }));
        if (sw?.ok) addStep(testInfo, "Z 收尾恢复语言", "passed", `lang=${originalLang} stored=${sw.applied?.stored ?? "-"}`);
        await shot("99-restored.png", "收尾恢复语言");
      } catch { /* cleanup best-effort */ }
      await attachSteps(testInfo);
      saveResult(testInfo);
    }
  });
});
