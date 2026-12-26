/**
 * b09-dev-b09-14：ROW-439（语音依赖 GVoice 未测单列 / 设置选择 540P / 顶栏合并布局）专属能力 flow（DEV-B09-14 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 语音：同 b09-dev-b09-13（F6/voice HUD/CapsLock → window.__voice.snapshot()）。
 *   - 设置：`ui-shared/prefs.ts:29-37`（RESOLUTION_CAPS device/540p/720p/1080p/1.5k/2k/4k、540p→"540P"）；
 *     `ui/panels/settings.ts:49-72`（registerPanel/settings 菜单默认 KeyU）；`ui/panels/settingsView.ts:60-77,265-290`
 *     （`gfx:resCap` segmented，label「分辨率上限」，onSelect→pf.setGraphics({resolutionCap})；tabs graphics/audio/controls/other 默认 controls）；
 *     `ui-components/web/forms/settings-panel-view/index.ts:143-215`（`.rn-pc-settings-panel-view`、`[data-rn-component="tab-bar"] button.rn-pc-tab[data-tab-id]`）；
 *     `ui-components/web/forms/segmented-control/index.ts:75-131`（`.rn-pc-segmented[data-rn-component="segmented-control"][aria-label]`、
 *     `button.rn-pc-seg-option[data-option-id][aria-pressed]`）；`ui-components/web/forms/setting-row/index.ts:36-52`（`.rn-pc-setting-row[data-rn-component="setting-row"]`）。
 *   - 顶栏/布局：`ui/graphicsBar.ts:53-130`（`.graphics-bar .build-tag`：画质预设/分辨率上限 select、「实际分辨率」b、backend b、版本）；
 *     `main.ts:453-495`（mountGraphicsBar / graphicsBar.update(drawingBuffer) / gm-dock host）；`platform/pcHost.css:6-20,35-62,108`
 *     （`--game-dock-h:28px`、`#ui{inset:var(--game-dock-h) 0 0}`、`.graphics-bar{position:fixed;inset:0 0 auto;height:var(--game-dock-h)}`）；
 *     `ui/hud.ts:145-196` + `ui/ui.css:196-246`（`.hud-telemetry-slot`、`.hud-tl`、`.hud-tc` 罗盘、`.hud-tr`（minimap + clock）、`.hud-rm` 内 utility）；
 *     `ui-components/web/hud/minimap/index.ts:100-120`（`.rn-pc-minimap[data-rn-component="minimap"]`）；
 *     `ui-components/web/hud/utility/index.ts:65-120`（`.rn-pc-utility[data-rn-component="utility"] button.rn-pc-utility-item[data-utility-id]`）。
 *
 * 约束：只读读取；改分辨率选项记录原值并在调用方 finally 恢复；不写死坐标；等待全部 pollUntil。
 */
import { pollUntil } from "./poll.mjs";
import { readRuntimeKeymap, pressCode, readVoiceHudState } from "./b09-dev-b09-13.mjs";

export { readRuntimeKeymap, pressCode, readVoiceHudState };

/** 读设置面板状态（面板/视图/页签/设置行/分段控件选项与选中态）。 */
export function readSettingsPanelState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="settings"]')].find(vis) ?? null;
    const view = panel ? panel.querySelector(".rn-pc-settings-panel-view") : null;
    const tabs = panel ? [...panel.querySelectorAll('[data-rn-component="tab-bar"] button.rn-pc-tab')].map((b) => ({
      id: b.dataset.tabId || b.dataset.tab || "",
      label: tx(b.querySelector(".rn-pc-titem-label") || b),
      selected: b.getAttribute("aria-selected") === "true",
      visible: vis(b),
    })) : [];
    const rows = panel ? [...panel.querySelectorAll('.rn-pc-setting-row[data-rn-component="setting-row"]')].map((row) => {
      const label = tx(row.querySelector(".rn-pc-setting-label"));
      const segs = [...row.querySelectorAll('.rn-pc-segmented[data-rn-component="segmented-control"]')].map((seg) => ({
        ariaLabel: seg.getAttribute("aria-label") || "",
        options: [...seg.querySelectorAll("button.rn-pc-seg-option")].map((b) => ({
          id: b.dataset.optionId || "",
          text: tx(b),
          pressed: b.getAttribute("aria-pressed") === "true",
          disabled: b.disabled === true,
          visible: vis(b),
        })),
      }));
      const selects = [...row.querySelectorAll("select")].map((s) => ({
        ariaLabel: s.getAttribute("aria-label") || "",
        value: s.value,
        options: [...s.options].map((o) => ({ value: o.value, text: tx(o) })),
      }));
      const toggles = [...row.querySelectorAll('input[type="checkbox"], [role="switch"]')].map((c) => ({
        ariaLabel: c.getAttribute("aria-label") || "",
        checked: c.checked === true || c.getAttribute("aria-checked") === "true",
      }));
      return { label, visible: vis(row), disabled: row.getAttribute("aria-disabled") === "true", segs, selects, toggles };
    }) : [];
    const activeTabNode = tabs.find((tab) => tab.selected === true) ?? null;
    const resCapSeg = rows.flatMap((r) => r.segs).find((s) => /分辨率/.test(s.ariaLabel) || (s.options ?? []).some((o) => o.id === "540p" || o.id === "720p")) ?? null;
    return {
      panelVisible: Boolean(panel && vis(panel)),
      viewPresent: Boolean(view && vis(view)),
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
      tabs,
      activeTab: activeTabNode ? activeTabNode.id : null,
      rows: rows.map((r) => ({ label: r.label, visible: r.visible, disabled: r.disabled, segCount: r.segs.length, selectCount: r.selects.length })),
      resCap: resCapSeg ? {
        ariaLabel: resCapSeg.ariaLabel,
        options: resCapSeg.options,
        selected: (resCapSeg.options.find((o) => o.pressed) ?? {}).id ?? null,
        texts: resCapSeg.options.map((o) => o.text),
      } : null,
      rawRows: rows.filter((r) => (r.segs ?? []).some((s) => /分辨率/.test(s.ariaLabel) || (s.options ?? []).some((o) => o.id === "540p" || o.id === "720p"))),
      bodyText: tx(view).slice(0, 200),
    };
  }).catch((e) => ({ panelVisible: false, viewPresent: false, panelIds: [], tabs: [], activeTab: null, rows: [], resCap: null, error: String(e?.message ?? e).slice(0, 140) }));
}

/** 按运行期键位（menu.settings，默认 KeyU）真实按键打开设置面板并等面板可见。 */
export async function openSettingsByKey(page, keymap, { timeoutMs = 4_000 } = {}) {
  const code = keymap?.codes?.["menu.settings"] ?? "KeyU";
  const press = await pressCode(page, code);
  if (!press.ok) return { ok: false, code, reason: `press-failed:${press.reason ?? "unknown"}`, state: await readSettingsPanelState(page) };
  const hit = await pollUntil(() => readSettingsPanelState(page), (s) => Boolean(s?.panelVisible), { timeoutMs, pollMs: 140, label: "settings-open", log: false });
  const state = hit.value ?? await readSettingsPanelState(page);
  return { ok: Boolean(hit.ok && state.panelVisible), code, state, reason: hit.ok ? null : "settings-panel-not-open" };
}

/** 真实点击设置页签并轮询 aria-selected。 */
export async function clickSettingsTab(page, tabId, { timeoutMs = 3_500 } = {}) {
  const loc = page.locator(`#ui .panel[data-panel="settings"] [data-rn-component="tab-bar"] button.rn-pc-tab[data-tab-id="${tabId}"]`).first();
  if (!(await loc.count().catch(() => 0))) return { ok: false, tabId, reason: `tab-missing:${tabId}` };
  let err = null;
  await loc.click({ timeout: timeoutMs }).catch((e) => { err = String(e?.message ?? e).slice(0, 140); });
  if (err) return { ok: false, tabId, reason: `click-error:${err}` };
  const hit = await pollUntil(() => readSettingsPanelState(page), (s) => Boolean(s?.activeTab === tabId), { timeoutMs, pollMs: 140, label: `settings-tab-${tabId}`, log: false });
  return { ok: Boolean(hit.ok), tabId, state: hit.value ?? await readSettingsPanelState(page), reason: hit.ok ? null : `tab-not-selected:${tabId}` };
}

/** 在「分辨率上限」分段控件中真实点击指定选项并轮询 aria-pressed。 */
export async function selectResolutionCap(page, optionId, { timeoutMs = 4_000 } = {}) {
  const segSel = '#ui .panel[data-panel="settings"] .rn-pc-setting-row .rn-pc-segmented[data-rn-component="segmented-control"]';
  const loc = page.locator(`${segSel} button.rn-pc-seg-option[data-option-id="${optionId}"]`).first();
  if (!(await loc.count().catch(() => 0))) return { ok: false, optionId, reason: `option-missing:${optionId}`, state: await readSettingsPanelState(page) };
  let err = null;
  await loc.click({ timeout: timeoutMs }).catch((e) => { err = String(e?.message ?? e).slice(0, 140); });
  if (err) return { ok: false, optionId, reason: `click-error:${err}` };
  const hit = await pollUntil(() => readSettingsPanelState(page), (s) => Boolean(s?.resCap && s.resCap.selected === optionId), { timeoutMs, pollMs: 140, label: `rescap-${optionId}`, log: false });
  return { ok: Boolean(hit.ok), optionId, state: hit.value ?? await readSettingsPanelState(page), reason: hit.ok ? null : `option-not-selected:${optionId}` };
}

/** 读顶栏（.graphics-bar / .build-tag / .gm-dock）与 #ui 视口几何及选项。 */
export function readGraphicsBarState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10 };
    };
    const bar = document.querySelector(".graphics-bar");
    const ui = document.querySelector("#ui");
    const cs = bar ? getComputedStyle(bar) : null;
    const items = bar ? [...bar.querySelectorAll(".build-tag > *")].map((el) => {
      const sel = el.querySelector("select");
      const bolds = [...el.querySelectorAll("b")].map((x) => tx(x));
      return {
        text: tx(el).slice(0, 120),
        ariaLabel: sel ? sel.getAttribute("aria-label") : null,
        selectValue: sel ? sel.value : null,
        selectOptions: sel ? [...sel.options].map((o) => ({ value: o.value, text: tx(o) })) : null,
        selectDisabled: sel ? sel.disabled === true : null,
        bolds,
      };
    }) : [];
    const selects = bar ? [...bar.querySelectorAll("select")].map((s) => ({
      ariaLabel: s.getAttribute("aria-label") || "",
      value: s.value,
      disabled: s.disabled === true,
      options: [...s.options].map((o) => ({ value: o.value, text: tx(o) })),
    })) : [];
    const sizeItem = items.find((it) => /实际分辨率/.test(it.text)) ?? null;
    const backendItem = items.filter((it) => it.bolds && it.bolds.length && !/实际分辨率/.test(it.text) && !/版本/.test(it.text) && it.bolds[0] && /^[a-z]+$/i.test(it.bolds[0])).slice(-1)[0] ?? null;
    const gmDock = document.querySelector(".gm-dock");
    const dockToggle = document.querySelector(".gm-dock-toggle");
    const canvas = document.querySelector("canvas");
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      barPresent: Boolean(bar),
      barVisible: vis(bar),
      barHiddenAttr: bar ? bar.hidden === true : null,
      barRect: rect(bar),
      barStyle: cs ? { position: cs.position, height: cs.height, zIndex: cs.zIndex, top: cs.top } : null,
      dockHeightVar: rootStyle.getPropertyValue("--game-dock-h").trim() || null,
      uiRect: rect(ui),
      buildTag: { itemCount: items.length, items, selects },
      actualResolution: sizeItem ? (sizeItem.bolds[0] ?? null) : null,
      backend: backendItem ? backendItem.bolds[0] : null,
      versionText: tx(bar?.querySelector(".build-tag-ver")).slice(0, 80),
      gmDock: {
        present: Boolean(gmDock),
        visible: vis(gmDock),
        inBar: Boolean(gmDock && bar && bar.contains(gmDock)),
        togglePresent: Boolean(dockToggle),
        toggleVisible: vis(dockToggle),
        toggleText: tx(dockToggle).slice(0, 40),
        controls: gmDock ? [...gmDock.querySelectorAll(".gm-dock-controls button")].map((b) => ({ text: tx(b).slice(0, 40), title: b.getAttribute("title") || "", visible: vis(b) })) : [],
      },
      canvas: canvas ? { width: canvas.width, height: canvas.height, rect: rect(canvas) } : null,
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      uiClasses: ui ? String(ui.className || "") : "",
      rootClasses: String(document.documentElement.className || ""),
    };
  }).catch((e) => ({ barPresent: false, barVisible: false, error: String(e?.message ?? e).slice(0, 140), buildTag: { items: [], selects: [] }, gmDock: {}, viewport: {} }));
}

/** 读 HUD 顶栏/罗盘/小地图/工具入口布局几何（只读；含重叠计算）。 */
export function readHudLayoutState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const render = (sel) => {
      const el = [...document.querySelectorAll(sel)].find(vis) ?? document.querySelector(sel) ?? null;
      if (!el) return { present: false, visible: false, rect: null };
      const r = el.getBoundingClientRect();
      return {
        present: true,
        visible: vis(el),
        rect: { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10 },
      };
    };
    const overlap = (a, b) => {
      if (!a || !b || !a.rect || !b.rect || !a.visible || !b.visible) return { overlap: false, area: 0, w: 0, h: 0 };
      const w = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const h = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      const ow = Math.max(0, Math.round(w * 10) / 10);
      const oh = Math.max(0, Math.round(h * 10) / 10);
      return { overlap: ow > 0 && oh > 0, w: ow, h: oh, area: Math.round(ow * oh * 10) / 10 };
    };
    const els = {
      bar: render(".graphics-bar"),
      hud: render(".hud"),
      hudTr: render(".hud-tr"),
      hudTc: render(".hud-tc"),
      hudTl: render(".hud-tl"),
      telemetrySlot: render(".hud-telemetry-slot"),
      hudRm: render(".hud-rm"),
      hudBr: render(".hud-br"),
      hudComms: render(".hud-comms"),
      minimap: render('[data-rn-component="minimap"]'),
      compass: render('[data-rn-component="compass"]'),
      clock: render(".hud-clock"),
      utility: render('[data-rn-component="utility"]'),
      voiceSlot: render(".rn-pc-voice-hud"),
    };
    const utilityItems = [...document.querySelectorAll('.rn-pc-utility[data-rn-component="utility"] button.rn-pc-utility-item')].map((b) => ({
      id: b.dataset.utilityId || "",
      key: tx(b.querySelector(".rn-pc-utility-key")),
      label: tx(b.querySelector(".rn-pc-utility-label")),
      title: b.getAttribute("title") || b.getAttribute("aria-label") || "",
      visible: vis(b),
      disabled: b.disabled === true,
    }));
    const overlaps = {
      barVsHudTr: overlap(els.bar, els.hudTr),
      barVsHudTc: overlap(els.bar, els.hudTc),
      barVsMinimap: overlap(els.bar, els.minimap),
      barVsCompass: overlap(els.bar, els.compass),
      barVsTelemetrySlot: overlap(els.bar, els.telemetrySlot),
      hudTrVsHudTc: overlap(els.hudTr, els.hudTc),
      minimapVsCompass: overlap(els.minimap, els.compass),
      minimapVsHudTc: overlap(els.minimap, els.hudTc),
      compassVsMinimap: overlap(els.compass, els.minimap),
      barVsHud: overlap(els.bar, els.hud),
    };
    return {
      els,
      utilityItems,
      utilityCount: utilityItems.length,
      overlaps,
      gapBarHudTr: els.bar.rect && els.hudTr.rect ? Math.round((els.hudTr.rect.top - els.bar.rect.bottom) * 10) / 10 : null,
      viewport: { w: window.innerWidth, h: window.innerHeight },
      minimapLabel: document.querySelector('[data-rn-component="minimap"]')?.getAttribute("aria-label") ?? "",
      compassLabel: document.querySelector('[data-rn-component="compass"]')?.getAttribute("aria-label") ?? "",
    };
  }).catch((e) => ({ els: {}, utilityItems: [], utilityCount: 0, overlaps: {}, error: String(e?.message ?? e).slice(0, 140), viewport: {} }));
}

export default {
  readSettingsPanelState,
  openSettingsByKey,
  clickSettingsTab,
  selectResolutionCap,
  readGraphicsBarState,
  readHudLayoutState,
};
