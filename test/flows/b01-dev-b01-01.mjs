/**
 * b01-dev-b01-01（ROW-167）专属 flow：加载画面采样 / 音频运行时读取 / 主菜单与设置音频页控件。
 *
 * 判据全部只读产品运行时与稳定语义 DOM：
 * - 加载画面：`[data-rn-component="loading-screen"]`（loadingView.ts:108-121；loading-screen/index.ts:149-216,219-242）；
 *   背景图由 CSS `[data-location="motel"]` → reef.webp（loading-screen/style.css:29-45）；
 * - 音频：`window.__rednameAudioBridge.inst`（audio.ts:272-286,558）与 `window.__loop.audio` 的 `music`
 *   （backgroundMusic.ts:128-205：current{id,gain,fromVal,toVal,fromT,toT} / activeTrack）；
 * - 主输出增益：`window.__rednameSfxNodes.preLimiter.gain`（sfx.ts:367-419,633-637,758-766）；
 * - 设置音频页：`#ui .panel[data-panel="settings"]` → tab `audio` → `section[data-section-id="audio-core"]`
 *   （voicePanel.ts:22-58；controls.ts:28-41；range-slider/index.ts:113-135）。
 *
 * 用法：spec 只消费返回值与做业务断言；输入动作在 spec/flow 内均通过 guard.act（面板打开时 keepPanels:true）。
 */
import { act } from "./guard.mjs";

const MENU_KEY_ACTION = "menu.settings";
const LOADING_ROOT_SEL = '[data-rn-component="loading-screen"]';

/** 读取菜单快捷键字母（`robrun.keymap.v1` 覆盖 → KeyX；否则回退默认值）。 */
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

/** 读取设置菜单键（默认 U）。 */
export async function readSettingsKey(page) {
  return readMenuKey(page, MENU_KEY_ACTION, "u");
}

/** 加载画面采样（导航期 evaluate 失败返回 null，由调用方继续轮询）。 */
export async function readLoadingScreen(page) {
  try {
    return await page.evaluate((sel) => {
      const root = document.querySelector(sel);
      if (!root) return { present: false, visible: false, hidden: null, location: "", state: null, backgroundImage: "", logoSrc: null, logoAlt: "", logoComplete: false, logoNaturalWidth: 0, brandScript: null, brandCnSrc: null, statusText: "", tipText: "", progress: null };
      const cs = getComputedStyle(root);
      const rect = root.getBoundingClientRect();
      const visible = root.hidden !== true && cs.display !== "none" && cs.visibility !== "hidden" && rect.width > 2 && rect.height > 2;
      const logo = root.querySelector(".rn-pc-loading-logo");
      const brand = root.querySelector(".rn-pc-loading-brand");
      const cnLogo = root.querySelector(".rn-pc-loading-brand-cn img");
      const progress = root.querySelector("progress");
      const tx = (el) => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
      return {
        present: true,
        visible,
        hidden: root.hidden === true,
        location: String(root.dataset?.location ?? ""),
        state: root.dataset?.state ?? null,
        backgroundImage: cs.backgroundImage || "",
        logoSrc: logo ? String(logo.getAttribute("src") || "") : null,
        logoAlt: logo ? String(logo.getAttribute("alt") || "") : "",
        logoComplete: Boolean(logo?.complete),
        logoNaturalWidth: Number(logo?.naturalWidth || 0),
        brandScript: brand?.dataset?.script ?? null,
        brandCnSrc: cnLogo ? String(cnLogo.getAttribute("src") || "") : null,
        statusText: tx(root.querySelector(".rn-pc-loading-status")).slice(0, 80),
        tipText: tx(root.querySelector(".rn-pc-loading-tip")).slice(0, 120),
        progress: progress ? { value: progress.getAttribute("value"), max: progress.getAttribute("max") } : null,
      };
    }, LOADING_ROOT_SEL);
  } catch {
    return null;
  }
}

/** 读主菜单状态（`?main-menu=1` 落地后等待 `main-menu-view`）。 */
export async function readMainMenu(page) {
  try {
    return await page.evaluate(() => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="mainMenu"]')].find((e) => e.getClientRects().length > 0) ?? null;
      const view = [...document.querySelectorAll('[data-rn-component="main-menu-view"]')].find((e) => e.getClientRects().length > 0) ?? null;
      const g = window.__game;
      const tx = (el) => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
      return {
        hasGame: Boolean(g),
        locId: g?.loc?.def?.id ?? null,
        panelOpen: Boolean(panel),
        viewVisible: Boolean(view),
        viewText: tx(view).slice(0, 160),
        url: String(location.pathname || "") + String(location.search || ""),
      };
    });
  } catch {
    return { hasGame: false, locId: null, panelOpen: false, viewVisible: false, viewText: "", url: "" };
  }
}

/**
 * 读场景配乐基线上下文（只读）：身份/通缉/倒地/战争决定 `BackgroundMusic.scoreFor` 是否偏离默认场景曲
 * （backgroundMusic.ts:46-65：criminal+wanted>0→ambush/interloper/full-on；down→long-note-two；war→full-on）。
 */
export async function readScoreContext(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game ?? null;
      const loc = g?.loc ?? null;
      const pl = loc?.player ?? null;
      const seatRun = g?.seat?.sys?.cityRun ?? null;
      const sysRun = g?.s?.sys?.city?.run ?? null;
      const wanted = Number(seatRun?.wanted ?? sysRun?.wanted ?? 0) || 0;
      return {
        hasGame: Boolean(g),
        locKind: loc?.def?.kind ?? null,
        locId: loc?.def?.id ?? null,
        identity: g?.p?.identity ?? null,
        wanted,
        down: pl ? (!pl.alive || pl.action?.kind === "downed") : null,
        war: Boolean(loc?.def?.id && String(loc.def.id).startsWith("war:")),
        inVehicle: Boolean(pl?.vehicle),
        swimming: Boolean(pl?.swimming),
      };
    });
  } catch {
    return { hasGame: false, locKind: null, locId: null, identity: null, wanted: 0, down: null, war: false, inVehicle: false, swimming: false };
  }
}

/** 读音频运行时：菜单/场景曲目、淡入排程、AudioContext 与主增益。 */
export async function readAudioState(page) {
  try {
    return await page.evaluate(() => {
      const bridge = window.__rednameAudioBridge ?? null;
      const inst = bridge?.inst ?? window.__loop?.audio ?? null;
      const music = inst?.music ?? null;
      const cur = music?.current ?? null;
      const nodes = window.__rednameSfxNodes ?? null;
      const fromT = Number(cur?.fromT);
      const toT = Number(cur?.toT);
      const gainVal = cur?.gain?.gain ? Number(cur.gain.gain.value) : null;
      return {
        hasAudio: Boolean(inst),
        hasMusic: Boolean(music),
        activeTrack: music?.activeTrack ?? null,
        currentTrack: cur?.id ?? null,
        gain: Number.isFinite(gainVal) ? gainVal : null,
        fromVal: Number.isFinite(Number(cur?.fromVal)) ? Number(cur.fromVal) : null,
        toVal: Number.isFinite(Number(cur?.toVal)) ? Number(cur.toVal) : null,
        fadeSec: Number.isFinite(fromT) && Number.isFinite(toT) ? +(toT - fromT).toFixed(3) : null,
        hasSfxNodes: Boolean(nodes),
        ctxState: nodes?.ctx?.state ?? null,
        preGain: nodes?.preLimiter ? Number(nodes.preLimiter.gain.value) : null,
        outGain: nodes?.master ? Number(nodes.master.gain.value) : null,
      };
    });
  } catch {
    return { hasAudio: false, hasMusic: false, activeTrack: null, currentTrack: null, gain: null, fromVal: null, toVal: null, fadeSec: null, hasSfxNodes: false, ctxState: null, preGain: null, outGain: null };
  }
}

/** 安装页面侧音频采样器（60ms，采样曲目/增益/淡入排程；仅观察，不改音频状态）。 */
export async function startAudioSampler(page) {
  return page.evaluate(() => {
    const read = () => {
      const bridge = window.__rednameAudioBridge ?? null;
      const inst = bridge?.inst ?? window.__loop?.audio ?? null;
      const music = inst?.music ?? null;
      const cur = music?.current ?? null;
      const nodes = window.__rednameSfxNodes ?? null;
      const fromT = Number(cur?.fromT);
      const toT = Number(cur?.toT);
      const g = cur?.gain?.gain ? Number(cur.gain.gain.value) : null;
      return {
        t: Math.round(performance.now()),
        active: music?.activeTrack ?? null,
        track: cur?.id ?? null,
        gain: Number.isFinite(g) ? +g.toFixed(4) : null,
        toVal: Number.isFinite(Number(cur?.toVal)) ? +Number(cur.toVal).toFixed(4) : null,
        fromVal: Number.isFinite(Number(cur?.fromVal)) ? Number(cur.fromVal) : null,
        fadeSec: Number.isFinite(fromT) && Number.isFinite(toT) ? +(toT - fromT).toFixed(3) : null,
        ctx: nodes?.ctx?.state ?? null,
      };
    };
    const old = window.__rnAudioSampler;
    if (old?.timer) clearInterval(old.timer);
    const store = { samples: [], timer: 0 };
    window.__rnAudioSampler = store;
    store.samples.push(read());
    store.timer = setInterval(() => {
      try {
        store.samples.push(read());
        if (store.samples.length > 400) store.samples.splice(0, 100);
      } catch { /* ignore */ }
    }, 60);
    return { ok: true };
  }).catch(() => ({ ok: false }));
}

/** 停止采样并返回样本。 */
export async function stopAudioSampler(page) {
  return page.evaluate(() => {
    const store = window.__rnAudioSampler;
    if (!store) return { samples: [] };
    if (store.timer) clearInterval(store.timer);
    store.timer = 0;
    return { samples: (store.samples || []).slice(-400) };
  }).catch(() => ({ samples: [] }));
}

/** 读本机偏好存储（`robrun.prefs.v1`）：raw 字符串 + master 数值（缺省 null，默认按产品 PREF_DEFS=1）。 */
export async function readAudioPrefs(page) {
  try {
    return await page.evaluate(() => {
      let raw = null;
      let parsed = {};
      try {
        raw = localStorage.getItem("robrun.prefs.v1");
        parsed = raw ? JSON.parse(raw) : {};
      } catch { parsed = {}; }
      return { raw, master: typeof parsed.master === "number" ? parsed.master : null };
    });
  } catch {
    return { raw: null, master: null };
  }
}

/** 面板是否可见（`#ui .panel[data-panel=id]` 有布局盒）。 */
export async function panelVisible(page, id) {
  return page.evaluate((panelId) => {
    const el = document.querySelector(`#ui .panel[data-panel="${panelId}"]`);
    return Boolean(el && el.getClientRects().length > 0);
  }, id).catch(() => false);
}

/** 关闭面板（先真实 Esc，再产品面板 API 兜底），返回是否关闭。 */
export async function closePanel(page, id, { testInfo = null } = {}) {
  if (!(await panelVisible(page, id))) return true;
  await act(page, () => page.keyboard.press("Escape"), {
    keepPanels: true, allowPromptMenu: true, aliveProbe: false, reason: `close-${id}`, testInfo,
  }).catch(() => undefined);
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    if (!(await panelVisible(page, id))) return true;
    await page.waitForTimeout(120);
  }
  await page.evaluate((panelId) => {
    try { window.__panels?.close?.(panelId); } catch { /* ignore */ }
  }, id).catch(() => undefined);
  await page.waitForTimeout(350);
  return !(await panelVisible(page, id));
}

/** 打开设置面板（真实 U 键 → 轮询；失败用产品面板 API 兜底）。 */
export async function openSettings(page, { testInfo = null } = {}) {
  if (await panelVisible(page, "settings")) return { ok: true, via: "already", ms: 0 };
  const started = Date.now();
  const key = await readSettingsKey(page);
  let keyError = null;
  try {
    await act(page, () => page.keyboard.press(key), {
      aliveProbe: false, allowPromptMenu: true, reason: "open-settings", testInfo,
    });
  } catch (err) {
    keyError = String(err?.message ?? err).slice(0, 120);
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 6000) {
    if (await panelVisible(page, "settings")) return { ok: true, via: "key", key, ms: Date.now() - started };
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => {
    try { window.__panels?.open?.("settings"); } catch { /* ignore */ }
  }).catch(() => undefined);
  const t1 = Date.now();
  while (Date.now() - t1 < 4000) {
    if (await panelVisible(page, "settings")) return { ok: true, via: "panel-api", key, keyError, ms: Date.now() - started };
    await page.waitForTimeout(120);
  }
  return { ok: false, via: null, key, keyError, ms: Date.now() - started };
}

/** 切到设置页签（role=tab + data-tab），轮询 aria-selected。 */
export async function selectSettingsTab(page, tabId) {
  const tab = page.locator(`#ui .panel[data-panel="settings"] [role="tab"][data-tab="${tabId}"]`).first();
  if (!(await tab.count().catch(() => 0))) return { ok: false, reason: "tab-missing" };
  await tab.click({ timeout: 4000 }).catch(() => undefined);
  const t0 = Date.now();
  while (Date.now() - t0 < 4000) {
    const selected = await page.evaluate((tid) => {
      const el = document.querySelector(`#ui .panel[data-panel="settings"] [role="tab"][data-tab="${tid}"]`);
      return el?.getAttribute("aria-selected") === "true";
    }, tabId).catch(() => false);
    if (selected) return { ok: true };
    await page.waitForTimeout(120);
  }
  return { ok: false, reason: "tab-not-selected" };
}

/** 读设置音频页与主音量滑杆、偏好、主输出增益。 */
export async function readAudioSettings(page) {
  try {
    return await page.evaluate(() => {
      const panel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find((e) => e.getClientRects().length > 0) ?? null;
      if (!panel) return { open: false };
      const tabs = [...panel.querySelectorAll('[role="tab"][data-tab]')].map((t) => ({ id: t.dataset.tab, selected: t.getAttribute("aria-selected") === "true" }));
      const activeTab = tabs.find((t) => t.selected)?.id ?? null;
      const section = panel.querySelector('[data-section-id="audio-core"]');
      const inputs = section ? [...section.querySelectorAll('input[type="range"]')] : [];
      const named = inputs.find((i) => i.getAttribute("aria-label") === "主音量") ?? inputs[0] ?? null;
      const sliders = inputs.map((input) => ({
        label: input.getAttribute("aria-label") || "",
        value: Number(input.value),
        min: Number(input.min),
        max: Number(input.max),
        step: Number(input.step),
        output: (input.parentElement?.querySelector(".rn-pc-range-output")?.textContent || "").trim(),
        disabled: input.disabled === true,
      }));
      const toggles = section ? [...section.querySelectorAll('button[role="checkbox"]')].map((b) => ({
        label: b.getAttribute("aria-label") || "",
        checked: b.getAttribute("aria-checked") === "true",
      })) : [];
      let raw = null;
      let parsed = {};
      try {
        raw = localStorage.getItem("robrun.prefs.v1");
        parsed = raw ? JSON.parse(raw) : {};
      } catch { parsed = {}; }
      const nodes = window.__rednameSfxNodes ?? null;
      const masterInput = named;
      return {
        open: true,
        activeTab,
        tabs,
        sectionPresent: Boolean(section),
        sliderCount: inputs.length,
        master: masterInput ? {
          label: masterInput.getAttribute("aria-label") || "",
          value: Number(masterInput.value),
          min: Number(masterInput.min),
          max: Number(masterInput.max),
          step: Number(masterInput.step),
          output: (masterInput.parentElement?.querySelector(".rn-pc-range-output")?.textContent || "").trim(),
        } : null,
        sliders,
        toggles,
        storedMaster: typeof parsed.master === "number" ? parsed.master : null,
        rawPrefs: raw,
        hasSfxNodes: Boolean(nodes),
        ctxState: nodes?.ctx?.state ?? null,
        preGain: nodes?.preLimiter ? Number(nodes.preLimiter.gain.value) : null,
        outGain: nodes?.master ? Number(nodes.master.gain.value) : null,
      };
    });
  } catch {
    return { open: false };
  }
}

/** 在音频页对主音量滑杆发送真实按键（Home=0 / End=max / ArrowRight=+step），走 guard.act keepPanels。 */
export async function pressMasterSlider(page, key, { times = 1, testInfo = null } = {}) {
  const input = page.locator('#ui .panel[data-panel="settings"] [data-section-id="audio-core"] input[type="range"]').first();
  if (!(await input.count().catch(() => 0))) return { ok: false, reason: "master-slider-missing" };
  const master = page.locator('#ui .panel[data-panel="settings"] [data-section-id="audio-core"] input[aria-label="主音量"]').first();
  const target = (await master.count().catch(() => 0)) ? master : input;
  await target.focus({ timeout: 3000 }).catch(() => undefined);
  const n = Math.max(1, Number(times) || 1);
  await act(page, async () => {
    for (let i = 0; i < n; i += 1) {
      await page.keyboard.press(key);
      if (n > 1) await page.waitForTimeout(25);
    }
  }, { keepPanels: true, allowPromptMenu: true, aliveProbe: false, reason: `master-slider-${key}`, testInfo }).catch(() => undefined);
  return { ok: true, key, times: n };
}
