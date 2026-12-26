/**
 * b01-dev-b01-07：ROW-173 冲突键/聊天输入E/窄屏布局只读能力 flow（DEV-B01-07 独占）。
 *
 * 复用：键位 UI 读取/捕获/冲突确认/恢复默认/基线恢复直接复用本代理 DEV-B01-06 的 flow（b01-dev-b01-06.mjs），不重复造壳；
 * 聊天读取/输入复用 flows/chat.mjs；世界交互菜单读取复用 flows/multi-option.mjs；站位复用 flows/stand.mjs::resolveStand。
 *
 * 产品契约（D:\codes\redname）：
 * - 键位冲突 confirmDialog（ui-shared/controlBindings.ts:7-33）与 localStorage['robrun.keymap.v1']（ui-shared/keymap.ts）。
 * - 聊天：`[data-panel="chat"]` + input[aria-label="聊天输入"]（flows/chat.mjs 双端解析）；render/input.ts typing()/panels.isOpen 屏蔽世界输入。
 * - 世界交互菜单：`__loop.input.interaction`（render/input.ts）+ `[data-rn-component="interaction-menu"]`（ui/panels/map.ts? 实测 panel-state/multi-option 契约）。
 * - 警局前台：`policedesk` 交互点（core/systems/police/index.ts:2432-2503；Miami 生成数据 miami-gameplay.gen.json 1 个，label 拉美西斯）。
 * - 面板：`#ui .panel[data-panel=*]`（ui/panels.ts:324+ PanelManager）；`window.__panels.has/close`。
 * - 设置「其他」页危险操作（ui/panels/settings.ts:33-58 + settingsView.ts:223-266）打开 `confirmDialog`（与成交确认同组件），仅记录布局后 Esc 取消。
 * - 视口：CDP 页面 innerWidth/innerHeight（flows/identity.mjs:78-83），page.setViewportSize 调整并回读。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readInteractable, resolveStand } from "./stand.mjs";
import { readChatState, typeChat } from "./chat.mjs";
import { readWorldMenuState, readMenuPrompt } from "./multi-option.mjs";
import { KEYMAP_STORE_KEY, readKeymapState } from "./b01-dev-b01-06.mjs";

export { KEYMAP_STORE_KEY, readKeymapState };
export { openSettingsControls, startKeyCapture, capturePress, confirmConflictReset, clickResetAllKeybinds, closeSettings, applyKeymapBaseline, keyOfCode } from "./b01-dev-b01-06.mjs";

/** 列出当前场景可交互点（优先指定 kind 顺序）。 */
export async function listInteractableCandidates(page, preferredKinds = []) {
  const rows = await page.evaluate((kinds) => {
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc ?? null;
    if (!loc) return [];
    const arr = Array.isArray(loc.inter) ? loc.inter : [];
    const out = [];
    for (const it of arr) {
      if (!it || it.hidden || it.enabled === false) continue;
      if (kinds.length && !kinds.includes(it.kind)) continue;
      out.push({
        id: String(it.id ?? ""), kind: String(it.kind ?? ""), label: String(it.label ?? ""),
        x: Number(it.x), z: Number(it.z), radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : (it.r ?? 2.2),
      });
    }
    const rank = (k) => { const i = kinds.indexOf(k); return i < 0 ? 999 : i; };
    out.sort((a, b) => rank(a.kind) - rank(b.kind));
    return out;
  }, Array.isArray(preferredKinds) ? preferredKinds : []).catch(() => []);
  return rows.filter((r) => r.id);
}

/** 依次尝试站位到候选交互点（resolveStand：TP 落点/朝向/prompt 校验，不写死坐标）。 */
export async function standAtFirstInteractable(page, candidates, { dists = [1.2, 1.6, 2.2, 2.8], maxTries = 3 } = {}) {
  const tried = [];
  for (const cand of candidates.slice(0, maxTries)) {
    const target = (await readInteractable(page, cand.id)) ?? cand;
    const stand = await resolveStand(page, target, { dists, strict: false });
    tried.push({ id: cand.id, kind: cand.kind, label: cand.label, ok: Boolean(stand.ok), reason: stand.ok ? null : (stand.reason ?? "unknown") });
    if (stand.ok) return { ok: true, target, stand, tried };
  }
  return { ok: false, target: null, stand: null, tried };
}

/** 读世界交互菜单（产品 state + DOM 结构/rect；不依赖全页文本）。 */
export async function readWorldMenuLayout(page) {
  const state = await readWorldMenuState(page).catch(() => ({ open: false, title: "", options: [] }));
  const prompt = await readMenuPrompt(page).catch(() => ({ open: false, title: "", options: [] }));
  const dom = await page.evaluate(() => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const el = [...document.querySelectorAll('[data-rn-component="interaction-menu"]')].find(vis)
      ?? [...document.querySelectorAll(".hud-prompt.on, .rn-pc-interaction-group, .rn-pc-interaction")].find(vis)
      ?? null;
    if (!el) return { found: false, rect: null, options: 0, title: "", text: "" };
    const r = el.getBoundingClientRect();
    const options = [...el.querySelectorAll("[data-action], .world-menu-option, .rn-pc-interaction-option")].filter(vis).length;
    const title = el.getAttribute("aria-label") || tx(el.querySelector(".world-menu-title, .rn-pc-interaction-title")) || tx(el).slice(0, 40);
    return {
      found: true,
      rect: { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) },
      options, title, text: tx(el).slice(0, 200),
    };
  }).catch(() => ({ found: false, rect: null, options: 0, title: "", text: "" }));
  return { open: Boolean(state.open || prompt.open), state, prompt, dom };
}

/** 读交互对象语义快照（对象状态字段 + 菜单/面板/动作），用于「聊天输入 E 不触发交互」对照。 */
export async function readInteractionSnapshot(page, targetId) {
  return page.evaluate((id) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const it = loc?.getInter?.(id) ?? (Array.isArray(loc?.inter) ? loc.inter.find((o) => o.id === id) : null) ?? null;
    const obj = {};
    if (it) {
      const keys = ["id", "kind", "enabled", "hidden", "opened", "looted", "locked", "state", "used", "doorOpen"];
      for (const k of keys) if (Object.prototype.hasOwnProperty.call(it, k)) obj[k] = it[k];
    }
    const inputMenu = window.__loop?.input?.interaction ?? window.__loop?.hud?.interaction?.menu ?? null;
    const menuOptions = Array.isArray(inputMenu?.options) ? inputMenu.options.map((o) => String(o?.id ?? "")) : [];
    const promptEl = [...document.querySelectorAll('[data-rn-component="interaction-menu"], .hud-prompt.on, .rn-pc-interaction-group')].find(vis) ?? null;
    const promptTitle = String(inputMenu?.title ?? "") || (promptEl ? (promptEl.getAttribute("aria-label") || tx(promptEl.querySelector(".world-menu-title, .rn-pc-interaction-title"))) : "");
    const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    return {
      locId: loc?.def?.id ?? null,
      identity: g?.p?.identity ?? null,
      targetId: id,
      object: obj,
      objectFingerprint: JSON.stringify(obj),
      promptTitle,
      menuIds: menuOptions,
      actionKind: pl?.action?.kind ?? null,
      panelIds,
      pos: pl ? { x: +Number(pl.x).toFixed(2), z: +Number(pl.z).toFixed(2) } : null,
      interactionBlock: (() => {
        try {
          if (!loc?.interactionBlock || !it || !pl) return "no-fn";
          return loc.interactionBlock(pl, it, false, true) ?? null;
        } catch { return "eval-error"; }
      })(),
    };
  }, targetId).catch(() => null);
}

/** 读可见面板标志（visible DOM / __panels.has / 可见面板 id 列表）。 */
export async function readPanelFlags(page, panelId) {
  return page.evaluate((id) => {
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const els = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis);
    const hit = els.find((e) => e.dataset.panel === id) ?? null;
    let has = false;
    try { has = Boolean(window.__panels?.has?.(id)); } catch { has = false; }
    return { panelId: id, visible: Boolean(hit), has, panelIds: els.map((e) => e.dataset.panel) };
  }, panelId).catch(() => ({ panelId, visible: false, has: false, panelIds: [] }));
}

/** 通过按键（经 guard.act：清遮挡/松键/pending 守护）打开面板并轮询可见。 */
export async function openPanelByKey(page, key, panelId, { test, testInfo, reason = "open-panel", timeoutMs = 6_000 } = {}) {
  const before = await readPanelFlags(page, panelId);
  if (before.visible) return { ok: true, already: true, state: before };
  await act(page, () => page.keyboard.press(key), {
    test, testInfo, reason, aliveProbe: false, allowPromptMenu: true,
  });
  const res = await pollUntil(() => readPanelFlags(page, panelId), (f) => Boolean(f && (f.visible || f.has)), { timeoutMs, pollMs: 150, label: `open-${panelId}` });
  return { ok: res.ok, already: false, state: res.last };
}

/** Escape 关闭指定面板（失败用产品面板 API 兜底并记 via；返回是否误开 escMenu）。 */
export async function closePanelByEscape(page, panelId, { timeoutMs = 3_500 } = {}) {
  let f = await readPanelFlags(page, panelId);
  if (!f.visible && !f.has) return { ok: true, already: true, via: "already-closed", state: f, escMenu: f.panelIds.includes("escMenu") };
  await page.keyboard.press("Escape").catch(() => undefined);
  let res = await pollUntil(() => readPanelFlags(page, panelId), (x) => Boolean(x && !x.visible && !x.has), { timeoutMs, pollMs: 150, label: `close-${panelId}` });
  let via = "escape";
  if (!res.ok) {
    await page.evaluate((id) => {
      try { window.__panels?.close?.(id); } catch { /* ignore */ }
    }, panelId).catch(() => undefined);
    via = "panels-close";
    res = await pollUntil(() => readPanelFlags(page, panelId), (x) => Boolean(x && !x.visible && !x.has), { timeoutMs: 2_500, pollMs: 150, label: `close-${panelId}-fallback` });
  }
  const last = res.last ?? (await readPanelFlags(page, panelId));
  return { ok: res.ok, already: false, via, state: last, escMenu: last.panelIds.includes("escMenu") };
}

/** Enter 打开聊天（经 guard.act；聊天输入框自动聚焦），轮询 [data-panel=chat] 与输入框就绪。 */
export async function openChatGuarded(page, { test, testInfo, reason = "chat-open" } = {}) {
  await act(page, () => page.keyboard.press("Enter"), {
    test, testInfo, reason, aliveProbe: false, allowPromptMenu: true,
  });
  const res = await pollUntil(
    () => readChatState(page),
    (s) => Boolean(s && s.open && s.exists),
    { timeoutMs: 6_000, pollMs: 150, label: "chat-open" },
  );
  return { ok: res.ok, state: res.last };
}

/** 在聊天输入框键入文本（不按 Enter 发送）；失败/未聚焦由 chat.mjs 兜底 focus。 */
export async function typeChatGuarded(page, text, { delay = 80 } = {}) {
  return typeChat(page, text, { delay });
}

/** 读视口（CDP 连接以 innerWidth/innerHeight 为准）。 */
export async function readViewport(page) {
  return page.evaluate(() => {
    return {
      w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1,
      scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
    };
  }).catch(() => null);
}

/** 调整视口到指定尺寸并回读 innerWidth/Height（失败回退 window.resizeTo 并记录 via）。 */
export async function resizeViewport(page, width, height, { timeoutMs = 4_000 } = {}) {
  const before = await readViewport(page);
  let via = "page.setViewportSize";
  try {
    await page.setViewportSize({ width, height });
  } catch (err) {
    via = `resize-error:${String(err?.message ?? err).slice(0, 60)}`;
    await page.evaluate((cfg) => {
      try { window.resizeTo(cfg.w, cfg.h); } catch { /* ignore */ }
    }, { w: width, h: height }).catch(() => undefined);
  }
  const res = await pollUntil(
    () => readViewport(page),
    (v) => Boolean(v && v.w === width && v.h === height),
    { timeoutMs, pollMs: 150, label: `resize-${width}x${height}` },
  );
  return { ok: res.ok, before, after: res.last, wanted: { width, height }, via };
}

/** 测量一组 DOM 根的布局/裁切指标（viewport、rect、clip 越界、scroll 溢出、子节点越界计数与样本）。 */
export async function measureLayout(page, selectors) {
  return page.evaluate((cfg) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const w = window.innerWidth;
    const h = window.innerHeight;
    const items = cfg.selectors.map((entry) => {
      const el = [...document.querySelectorAll(entry.sel)].find(vis) ?? null;
      if (!el) return { name: entry.name, sel: entry.sel, found: false };
      const r = el.getBoundingClientRect();
      const rect = { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
      const clip = { left: r.left < -1, top: r.top < -1, right: r.right > w + 1, bottom: r.bottom > h + 1 };
      const overflowX = el.scrollWidth > el.clientWidth + 1;
      const overflowY = el.scrollHeight > el.clientHeight + 1;
      const descendants = [...el.querySelectorAll("*")].filter(vis);
      let outside = 0;
      const samples = [];
      for (const d of descendants) {
        const dr = d.getBoundingClientRect();
        const out = dr.left < -1 || dr.top < -1 || dr.right > w + 1 || dr.bottom > h + 1;
        if (!out) continue;
        outside += 1;
        if (samples.length < 5) samples.push({ tag: d.tagName, cls: String(d.className || "").slice(0, 40), text: tx(d).slice(0, 24) });
      }
      const buttons = [...el.querySelectorAll("button")].filter(vis).length;
      return {
        name: entry.name, sel: entry.sel, found: true, rect, clip, overflowX, overflowY, outside, samples, buttons,
        textLen: tx(el).length, textSample: tx(el).slice(0, 120),
      };
    });
    return {
      viewport: { w, h, dpr: window.devicePixelRatio || 1 },
      doc: { scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight },
      items,
    };
  }, { selectors }).catch(() => null);
}

export const LAYOUT_SELECTORS = Object.freeze({
  hud: [
    { name: "hud", sel: ".hud" },
    { name: "hud-tl", sel: ".hud .hud-tl" },
    { name: "hud-tr", sel: ".hud .hud-tr" },
    { name: "hud-bc", sel: ".hud .hud-bc" },
    { name: "hud-br", sel: ".hud .hud-br" },
    { name: "hud-toasts", sel: ".hud .hud-toasts" },
  ],
  inventory: [
    { name: "inventory-panel", sel: '#ui .panel[data-panel="inventory"]' },
    { name: "inventory-root", sel: '#ui .panel[data-panel="inventory"] [data-rn-component]' },
  ],
  map: [
    { name: "map-panel", sel: '#ui .panel[data-panel="map"]' },
    { name: "map-view", sel: '#ui .panel[data-panel="map"] [data-rn-component="city-map-view"]' },
    { name: "map-controls", sel: '#ui .panel[data-panel="map"] .rn-pc-cm-controls' },
    { name: "map-zoom-rail", sel: '#ui .panel[data-panel="map"] .rn-pc-cm-pubgm-rail' },
    { name: "map-rail", sel: '#ui .panel[data-panel="map"] .rn-pc-cm-rail' },
  ],
  confirm: [
    { name: "confirm-panel", sel: '#ui .panel[data-panel="confirmDialog"]' },
    { name: "confirm-dialog", sel: '#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]' },
    { name: "confirm-action", sel: '#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]' },
  ],
  policeMenu: [
    { name: "police-interaction-menu", sel: '[data-rn-component="interaction-menu"]' },
  ],
  policePanel: [
    { name: "police-panel", sel: '#ui .panel[data-panel="policedesk"], #ui .panel[data-panel="policeEquip"], #ui .panel[data-panel="dialogue"]' },
  ],
});
