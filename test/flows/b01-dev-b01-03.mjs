/**
 * b01-dev-b01-03（ROW-169）专属 flow：设置「画面」页快照 / 控件操作 / 画布渲染像素读取。
 *
 * 产品契约（settingsView.ts:76-168,154-167,390-409）：
 * - 页签 `[role=tab][data-tab="graphics"]`；区块 `section[data-section-id="gfx-preset|gfx-post|gfx-reset"]`；
 * - 分段：`[role="group"][aria-label]` 内 `button[data-option-id][aria-pressed]`（segmented-control/index.ts:60-95）；
 * - 开关：`button[role="checkbox"][aria-checked][data-on]`（toggle-switch/index.ts:29-67）；
 * - 滑杆：`input[type="range"][aria-label]` + `.rn-pc-range-output`（range-slider/index.ts:113-135）；
 * - 恢复默认：`gfx-reset` 区块 `[data-rn-component="action-button"]`（label「恢复默认画质」）。
 * 分组按 option id 签名识别（语言无关），aria-label 仅记录 info。
 *
 * 画布即时表现：`canvas#game`（game/index.html；render/engine.ts:1453 + graphicsSettings.ts:24-67）。
 */
import { act } from "./guard.mjs";

const PANEL_SEL = '#ui .panel[data-panel="settings"]';

export const PRESET_TOGGLE_KEYS = Object.freeze(["dynamicShadowsAndWind", "grassEnabled", "showFPS"]);
export const POST_TOGGLE_KEYS = Object.freeze(["smaa", "ao", "gi", "ssr", "aerial", "vol", "bloom", "dof"]);
export const GRAPHICS_TIER_OPTIONS = Object.freeze(["low", "medium", "high", "ultra"]);
export const MSAA_OPTIONS = Object.freeze(["0", "2", "4", "8"]);

/** 读取当前画布绘制像素与视口。 */
export async function readCanvas(page) {
  try {
    return await page.evaluate(() => {
      const c = document.querySelector("canvas#game") ?? document.querySelector("canvas");
      if (!c) return { present: false };
      const w = Number(c.width);
      const h = Number(c.height);
      return {
        present: true,
        width: w,
        height: h,
        pixels: w * h,
        cssW: Number(c.clientWidth),
        cssH: Number(c.clientHeight),
        dpr: Number(window.devicePixelRatio) || 1,
        innerW: Number(window.innerWidth),
        innerH: Number(window.innerHeight),
      };
    });
  } catch {
    return { present: false };
  }
}

/** 读取画面页完整快照（默认口径/控件状态/画布/脚注）。 */
export async function readGraphicsSnapshot(page) {
  try {
    return await page.evaluate(() => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find((e) => e.getClientRects().length > 0) ?? null;
      if (!panel) return { open: false };
      const activeTab = panel.querySelector('[role="tab"][data-tab][aria-selected="true"]')?.dataset?.tab ?? null;
      const preset = panel.querySelector('[data-section-id="gfx-preset"]');
      const post = panel.querySelector('[data-section-id="gfx-post"]');
      const resetSec = panel.querySelector('[data-section-id="gfx-reset"]');
      const groupInfo = (g) => ({
        label: g.getAttribute("aria-label") || "",
        selected: [...g.querySelectorAll("[data-option-id]")].find((b) => b.getAttribute("aria-pressed") === "true")?.getAttribute("data-option-id") ?? null,
        options: [...g.querySelectorAll("[data-option-id]")].map((b) => ({
          id: b.getAttribute("data-option-id"),
          disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
        })),
      });
      const groupsOf = (sec) => (sec ? [...sec.querySelectorAll('[role="group"]')].map(groupInfo) : []);
      const presetGroups = groupsOf(preset);
      const isTier = (g) => g.options.some((o) => o.id === "ultra");
      const capIds = ["1080p", "2k", "4k", "540p", "720p", "1.5k", "device"];
      const isCap = (g) => !isTier(g) && g.options.some((o) => capIds.includes(o.id));
      const isShadow = (g) => !isTier(g) && !isCap(g) && g.options.length === 3 && g.options.every((o) => ["low", "medium", "high"].includes(o.id));
      const isGrass = (g) => g.options.length === 2 && g.options.every((o) => ["0.5", "1"].includes(o.id));
      const tier = presetGroups.find(isTier) ?? null;
      const resCap = presetGroups.find(isCap) ?? null;
      const shadow = presetGroups.find(isShadow) ?? null;
      const grassDen = presetGroups.find(isGrass) ?? null;
      const sliders = preset ? [...preset.querySelectorAll('input[type="range"]')].map((i) => ({
        label: i.getAttribute("aria-label") || "",
        value: Number(i.value),
        output: (i.parentElement?.querySelector(".rn-pc-range-output")?.textContent || "").trim(),
        min: Number(i.min),
        max: Number(i.max),
        step: Number(i.step),
        disabled: i.disabled === true,
      })) : [];
      const presetToggles = preset ? [...preset.querySelectorAll('button[role="checkbox"]')].map((b) => ({
        label: b.getAttribute("aria-label") || "",
        checked: b.getAttribute("aria-checked") === "true",
        disabled: b.disabled === true,
      })) : [];
      const postGroups = groupsOf(post);
      const msaa = postGroups.find((g) => g.options.some((o) => o.id === "8") || g.options.some((o) => o.id === "0")) ?? postGroups[0] ?? null;
      const postToggles = post ? [...post.querySelectorAll('button[role="checkbox"]')].map((b) => ({
        label: b.getAttribute("aria-label") || "",
        checked: b.getAttribute("aria-checked") === "true",
        disabled: b.disabled === true,
      })) : [];
      const resetBtn = resetSec ? resetSec.querySelector('[data-rn-component="action-button"]') : null;
      const notes = [...panel.querySelectorAll(".rn-pc-settings-note")].map((n) => (n.innerText || "").trim()).filter(Boolean);
      const canvas = document.querySelector("canvas#game") ?? document.querySelector("canvas");
      const cw = canvas ? Number(canvas.width) : 0;
      const ch = canvas ? Number(canvas.height) : 0;
      let legacyStore = null;
      try { legacyStore = localStorage.getItem("robrun.graphics.v2"); } catch { legacyStore = null; }
      const q = location.search ? new URLSearchParams(location.search) : null;
      const forcedArr = q ? ["scale", "dpr", "budget"].filter((k) => Number(q.get(k)) > 0) : [];
      const presetSec = panel.querySelector('[data-section-id="gfx-preset"]');
      const inlineCaps = presetSec ? [...presetSec.querySelectorAll(".rn-pc-settings-inline-wrap")].map((n) => (n.innerText || "").replace(/\s+/g, " ").trim()) : [];
      return {
        open: true,
        activeTab,
        hasForcedQuery: forcedArr.length > 0,
        forcedKeys: forcedArr,
        tier: tier ? { selected: tier.selected, options: tier.options, label: tier.label } : null,
        resCap: resCap ? { selected: resCap.selected, options: resCap.options, label: resCap.label } : null,
        renderScale: sliders[0] ?? null,
        shadow: shadow ? { selected: shadow.selected, options: shadow.options, label: shadow.label } : null,
        grassEnabled: presetToggles[1] ? { checked: presetToggles[1].checked, label: presetToggles[1].label } : null,
        grassDen: grassDen ? { selected: grassDen.selected, options: grassDen.options, label: grassDen.label } : null,
        showFPS: presetToggles[2] ? { checked: presetToggles[2].checked, label: presetToggles[2].label } : null,
        presetToggles,
        msaa: msaa ? { selected: msaa.selected, options: msaa.options, label: msaa.label } : null,
        postToggles,
        resetBtn: resetBtn ? { present: true, disabled: resetBtn.disabled === true, label: (resetBtn.innerText || "").trim() } : { present: false },
        notes,
        inlineCaps,
        canvas: canvas ? {
          width: cw, height: ch, pixels: cw * ch,
          cssW: Number(canvas.clientWidth), cssH: Number(canvas.clientHeight),
          dpr: Number(window.devicePixelRatio) || 1, innerW: Number(window.innerWidth), innerH: Number(window.innerHeight),
        } : null,
        legacyGraphicsStore: legacyStore,
      };
    });
  } catch {
    return { open: false };
  }
}

/** 在指定区块内按 option id 签名找分组索引。 */
async function findGroupIndex(page, sectionId, kind) {
  return page.evaluate(({ secId, k }) => {
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find((e) => e.getClientRects().length > 0) ?? null;
    const sec = panel ? panel.querySelector(`[data-section-id="${secId}"]`) : null;
    const groups = sec ? [...sec.querySelectorAll('[role="group"]')] : [];
    const idsOf = (g) => [...g.querySelectorAll("[data-option-id]")].map((b) => b.getAttribute("data-option-id"));
    const capIds = ["1080p", "2k", "4k", "540p", "720p", "1.5k", "device"];
    const tests = {
      tier: (a) => a.includes("ultra"),
      resCap: (a) => !a.includes("ultra") && a.some((x) => capIds.includes(x)),
      shadow: (a) => a.length === 3 && a.every((x) => ["low", "medium", "high"].includes(x)),
      grassDen: (a) => a.length === 2 && a.every((x) => ["0.5", "1"].includes(x)),
      msaa: (a) => a.includes("8") || a.includes("0"),
    };
    return groups.findIndex((g) => (tests[k] ? tests[k](idsOf(g)) : false));
  }, { secId: sectionId, k: kind }).catch(() => -1);
}

/** 点击分段选项（tier/resCap/shadow/grassDen/msaa）。 */
export async function clickGraphicsOption(page, kind, optionId) {
  const sectionId = kind === "msaa" ? "gfx-post" : "gfx-preset";
  const idx = await findGroupIndex(page, sectionId, kind);
  if (idx < 0) return { ok: false, reason: "group-missing" };
  const group = page.locator(`${PANEL_SEL} [data-section-id="${sectionId}"] [role="group"]`).nth(idx);
  const opt = group.locator(`[data-option-id="${optionId}"]`).first();
  if (!(await opt.count().catch(() => 0))) return { ok: false, reason: "option-missing" };
  const disabled = await opt.isDisabled().catch(() => false);
  if (disabled) return { ok: false, reason: "option-disabled" };
  await opt.click({ timeout: 4000 }).catch(() => undefined);
  return { ok: true };
}

/** 点击指定区块内第 index 个 toggle（preset: 0=动态阴影与风动,1=立体草叶,2=显示帧率；post: 0..7 见 POST_TOGGLE_KEYS）。 */
export async function clickGraphicsToggle(page, sectionId, index) {
  const boxes = page.locator(`${PANEL_SEL} [data-section-id="${sectionId}"] button[role="checkbox"]`);
  const count = await boxes.count().catch(() => 0);
  if (index < 0 || index >= count) return { ok: false, reason: "toggle-missing", count };
  const box = boxes.nth(index);
  const disabled = await box.isDisabled().catch(() => false);
  if (disabled) return { ok: false, reason: "toggle-disabled", count };
  await box.click({ timeout: 4000 }).catch(() => undefined);
  return { ok: true, count };
}

/** 聚焦指定区块内第 index 个 range 滑杆并按真实键（Home/End/ArrowLeft/ArrowRight）。 */
export async function pressGraphicsSliderKey(page, sectionId, index, key, { testInfo = null } = {}) {
  const inputs = page.locator(`${PANEL_SEL} [data-section-id="${sectionId}"] input[type="range"]`);
  const count = await inputs.count().catch(() => 0);
  if (index < 0 || index >= count) return { ok: false, reason: "slider-missing", count };
  await inputs.nth(index).focus({ timeout: 3000 }).catch(() => undefined);
  await act(page, () => page.keyboard.press(key), {
    keepPanels: true, allowPromptMenu: true, aliveProbe: false, reason: `gfx-slider-${key}`, testInfo,
  }).catch(() => undefined);
  return { ok: true };
}

/** 点击「恢复默认画质」（gfx-reset 区块 action-button）。 */
export async function clickGraphicsReset(page) {
  const btn = page.locator(`${PANEL_SEL} [data-section-id="gfx-reset"] [data-rn-component="action-button"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "reset-missing" };
  const disabled = await btn.isDisabled().catch(() => false);
  if (disabled) return { ok: false, reason: "reset-disabled" };
  await btn.click({ timeout: 4000 }).catch(() => undefined);
  return { ok: true };
}

/** 面板是否可见。 */
export async function panelVisible(page, id) {
  return page.evaluate((panelId) => {
    const el = document.querySelector(`#ui .panel[data-panel="${panelId}"]`);
    return Boolean(el && el.getClientRects().length > 0);
  }, id).catch(() => false);
}

/** 读取菜单快捷键（默认 u）。 */
export async function readMenuKey(page, actionId, fallback) {
  return page.evaluate(({ id, fb }) => {
    try {
      const o = JSON.parse(localStorage.getItem("robrun.keymap.v1") || "{}") || {};
      const code = o[id];
      if (typeof code === "string" && /^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
    } catch { /* ignore */ }
    return fb;
  }, { id: actionId, fb: fallback }).catch(() => fallback);
}

/** 打开设置面板并切到画面页签。 */
export async function openGraphicsSettings(page, { testInfo = null } = {}) {
  if (!(await panelVisible(page, "settings"))) {
    const key = await readMenuKey(page, "menu.settings", "u");
    await act(page, () => page.keyboard.press(key), {
      aliveProbe: false, allowPromptMenu: true, reason: "open-settings", testInfo,
    }).catch(() => undefined);
    const t0 = Date.now();
    while (Date.now() - t0 < 6000) {
      if (await panelVisible(page, "settings")) break;
      await page.waitForTimeout(120);
    }
    if (!(await panelVisible(page, "settings"))) {
      await page.evaluate(() => {
        try { window.__panels?.open?.("settings"); } catch { /* ignore */ }
      }).catch(() => undefined);
      await page.waitForTimeout(400);
    }
  }
  if (!(await panelVisible(page, "settings"))) return { ok: false, reason: "settings-not-open" };
  const tab = page.locator(`${PANEL_SEL} [role="tab"][data-tab="graphics"]`).first();
  if (await tab.count().catch(() => 0)) await tab.click({ timeout: 4000 }).catch(() => undefined);
  const t1 = Date.now();
  while (Date.now() - t1 < 5000) {
    const ready = await page.evaluate(() => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find((e) => e.getClientRects().length > 0);
      if (!panel) return false;
      const tabEl = panel.querySelector('[role="tab"][data-tab="graphics"]');
      const selected = tabEl?.getAttribute("aria-selected") === "true";
      return Boolean(selected && panel.querySelector('[data-section-id="gfx-preset"]'));
    }).catch(() => false);
    if (ready) return { ok: true };
    await page.waitForTimeout(120);
  }
  return { ok: false, reason: "graphics-tab-not-ready" };
}

/** 关闭设置面板（真实 Esc → 轮询 → 产品面板 API 兜底）。 */
export async function closeSettings(page, { testInfo = null } = {}) {
  if (!(await panelVisible(page, "settings"))) return true;
  await act(page, () => page.keyboard.press("Escape"), {
    keepPanels: true, allowPromptMenu: true, aliveProbe: false, reason: "close-settings", testInfo,
  }).catch(() => undefined);
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    if (!(await panelVisible(page, "settings"))) return true;
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => {
    try { window.__panels?.close?.("settings"); } catch { /* ignore */ }
  }).catch(() => undefined);
  await page.waitForTimeout(350);
  return !(await panelVisible(page, "settings"));
}
