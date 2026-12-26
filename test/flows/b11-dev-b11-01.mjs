/**
 * b11-dev-b11-01：ROW-456（RN-1127-0056 外观页点选项出现预览）独占能力 flow（DEV-B11-01）。
 *
 * 产品源码（D:\codes\redname，只读）：
 *   - 外观面板：`game/src/ui/panels/skins.ts:269` registerPanel("skins")，title「外观定制」，layout main；`skins.ts:112-122` lookBlocked
 *     （motel/tavern 放行）。ESC 菜单 `game/src/ui/panels/escMenu.ts:51` 项 id=skins 文案「外观定制」（新增 mall/商城为独立面板）。
 *   - 角色视图：`game/src/ui/panels/skins.ts:265-266` `buildCharacterModel` + `createCustomizationView({mode:"character"})`；
 *     根 `section.rn-pc-customization-view[data-rn-component="customization-view"][data-mode="character"]`
 *     （`ui-components/web/appearance/customization-view/index.ts:33-34`）。
 *   - 槽位/选项：`customization-view/characterMode.ts:89-107` 槽位按钮 `button.rn-pc-custom-slot[data-look][aria-label][aria-pressed][data-selected]`；
 *     `:129-152` 选项按钮 `button.rn-pc-custom-opt[aria-pressed][data-selected][data-locked][disabled]`，文案 `.rn-pc-custom-cap`；
 *     舞台 `.rn-pc-custom-stage`（`:279,300-330`）挂载 previewSlot。
 *   - 预览状态：`game/src/ui/panels/appearancePreview.ts:8-121` makeStage：canvas `aria-label="三维外观预览"`、
 *     `span.cz-stage-status[role=status]`、`.cz-backend`、`.cz-reset`、`.cz-retry`；select() 第 77 行 smoothSwap 仅当两次 key 都以 `char:` 开头，
 *     第 85-88 行 !smoothSwap 时写入「正在加载预览」并 append status；第 93-97 行 show 成功后写 backend、remove status、reset.disabled=false；
 *     第 98-103 行失败写「预览加载失败」并显示 retry。
 *   - 选项点击：`customizationView.ts:221-226` onSelectLookOption 只写 previews Map 并 refresh（`shop.setLook` 仅在 onApplyLook 应用时调用）。
 *
 * 约束：DOM 操作不经 guard.act；打开 ESC 菜单复用 ui-menu 共享 flow；时序 observer 只读 DOM，不修改产品。
 */
import { pollUntil } from "./poll.mjs";
import { openEscMenu, clickEscItem, ensureCleanUi, closeEscMenu, readMenuUi } from "./ui-menu.mjs";

export const APPEARANCE_PANEL_SEL = '#ui .panel[data-panel="skins"]';
export const APPEARANCE_VIEW_SEL = '[data-rn-component="customization-view"]';
export const APPEARANCE_TIMELINE_KEY = "__rnAppearanceTimeline";

/** 读外观面板/角色定制视图/预览 stage 的产品 DOM 状态（只读）。 */
export function readAppearanceState(page) {
  return page.evaluate(({ panelSel, viewSel }) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden";
    };
    const panel = [...document.querySelectorAll(panelSel)].find(vis) ?? document.querySelector(panelSel);
    const view = panel?.querySelector(viewSel) ?? null;
    const charRoot = panel?.querySelector(".rn-pc-custom-char") ?? null;
    const stageSlot = panel?.querySelector(".rn-pc-custom-stage") ?? null;
    const czStage = panel?.querySelector(".cz-stage") ?? null;
    const statusEl = panel?.querySelector(".cz-stage-status") ?? null;
    const backendEl = panel?.querySelector(".cz-backend") ?? null;
    const resetEl = czStage?.querySelector(".cz-reset:not(.cz-retry)") ?? null;
    const retryEl = czStage?.querySelector(".cz-retry") ?? null;
    const canvasEl = czStage?.querySelector("canvas") ?? null;
    const slots = panel ? [...panel.querySelectorAll("button.rn-pc-custom-slot[data-look]")].map((b) => ({
      id: b.dataset.look || "",
      label: b.getAttribute("aria-label") || tx(b.querySelector(".rn-pc-custom-cap")),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      disabled: Boolean(b.disabled),
      visible: vis(b),
      text: tx(b),
    })) : [];
    const options = panel ? [...panel.querySelectorAll("button.rn-pc-custom-opt")].map((b, i) => ({
      index: i,
      label: tx(b.querySelector(".rn-pc-custom-cap")) || tx(b),
      pressed: b.getAttribute("aria-pressed") === "true",
      selected: b.dataset.selected === "true",
      locked: b.dataset.locked === "true",
      disabled: Boolean(b.disabled),
      visible: vis(b),
    })) : [];
    return {
      panelVisible: vis(panel),
      panelTitle: panel ? (panel.getAttribute("aria-label") || tx(panel.querySelector(".panel-head h2")) || tx(panel.querySelector("h2"))) : null,
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
      viewPresent: Boolean(view),
      component: view?.getAttribute("data-rn-component") ?? null,
      mode: view?.dataset?.mode ?? null,
      home: charRoot?.dataset?.home ?? null,
      slots,
      options,
      selectedOptions: options.filter((o) => o.pressed || o.selected),
      studioTitle: tx(panel?.querySelector(".rn-pc-custom-studio-title")),
      studioKind: tx(panel?.querySelector(".rn-pc-custom-kind")),
      pickerReason: tx(panel?.querySelector(".rn-pc-custom-reason")),
      applyDisabled: Boolean(panel?.querySelector(".rn-pc-custom-studio .rn-pc-action")?.disabled),
      stage: {
        present: Boolean(czStage),
        inStageSlot: Boolean(stageSlot && czStage && czStage.parentElement === stageSlot),
        statusPresent: Boolean(statusEl),
        statusText: statusEl ? tx(statusEl) : "",
        backendText: backendEl ? tx(backendEl) : "",
        canvasCount: panel ? panel.querySelectorAll("canvas").length : 0,
        canvasLabel: canvasEl?.getAttribute("aria-label") ?? null,
        resetDisabled: resetEl ? Boolean(resetEl.disabled) : null,
        retryHidden: retryEl ? retryEl.hidden === true || !vis(retryEl) : null,
      },
    };
  }, { panelSel: APPEARANCE_PANEL_SEL, viewSel: APPEARANCE_VIEW_SEL }).catch(() => null);
}

/** 安装只读时序 observer：记录 status 出现/文本/消失、backend 文本、选中项变化（先于点击安装）。 */
export function installAppearanceTimeline(page) {
  return page.evaluate((key) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const prev = window[key];
    if (prev?.observer) prev.observer.disconnect();
    const state = { events: [], observer: null, lastStatus: null, lastBackend: "", lastSelected: "", startedAt: Date.now() };
    window[key] = state;
    const read = () => {
      const panel = document.querySelector('#ui .panel[data-panel="skins"]');
      const statusEl = panel?.querySelector(".cz-stage-status") ?? null;
      const backendEl = panel?.querySelector(".cz-backend") ?? null;
      const selected = panel ? [...panel.querySelectorAll("button.rn-pc-custom-opt[aria-pressed='true']")]
        .map((b) => tx(b.querySelector(".rn-pc-custom-cap")) || tx(b)).join("|") : "";
      return {
        statusPresent: Boolean(statusEl),
        statusText: statusEl ? tx(statusEl) : "",
        backend: backendEl ? tx(backendEl) : "",
        selected,
      };
    };
    const push = (ev) => {
      if (state.events.length < 240) state.events.push({ t: Date.now() - state.startedAt, ...ev });
    };
    const sync = () => {
      const s = read();
      if (s.statusPresent && s.statusText && s.statusText !== state.lastStatus) {
        state.lastStatus = s.statusText;
        push({ kind: "status", text: s.statusText });
      }
      if (!s.statusPresent && state.lastStatus !== null) {
        push({ kind: "status-gone", text: state.lastStatus });
        state.lastStatus = null;
      }
      if (s.backend && s.backend !== state.lastBackend) {
        state.lastBackend = s.backend;
        push({ kind: "backend", text: s.backend });
      }
      if (s.selected && s.selected !== state.lastSelected) {
        state.lastSelected = s.selected;
        push({ kind: "selected", text: s.selected });
      }
    };
    state.sync = sync;
    const observer = new MutationObserver((records) => {
      // 先读新增/移除节点里的 status 文本（避免极短加载提示在 DOM 读取前已移除时漏记）
      for (const r of records) {
        for (const n of r.addedNodes ?? []) {
          if (!n || n.nodeType !== 1) continue;
          const s = n.matches?.(".cz-stage-status") ? n : n.querySelector?.(".cz-stage-status");
          if (s) {
            const text = tx(s);
            if (text && text !== state.lastStatus) {
              state.lastStatus = text;
              push({ kind: "status", text });
            }
          }
        }
        for (const n of r.removedNodes ?? []) {
          if (!n || n.nodeType !== 1) continue;
          const s = n.matches?.(".cz-stage-status") ? n : n.querySelector?.(".cz-stage-status");
          if (s) {
            const text = tx(s) || state.lastStatus || "";
            if (state.lastStatus !== null) {
              push({ kind: "status-gone", text });
              state.lastStatus = null;
            }
          }
        }
      }
      sync();
    });
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ["aria-pressed", "data-selected", "class", "disabled"],
    });
    state.observer = observer;
    sync();
    return { installed: true };
  }, APPEARANCE_TIMELINE_KEY).catch((e) => ({ installed: false, reason: String(e?.message ?? e) }));
}

export function clearAppearanceTimeline(page) {
  return page.evaluate((key) => {
    const state = window[key];
    if (!state) return { ok: false };
    state.events = [];
    state.lastStatus = null;
    state.lastBackend = "";
    state.lastSelected = "";
    state.startedAt = Date.now();
    if (typeof state.sync === "function") state.sync();
    return { ok: true };
  }, APPEARANCE_TIMELINE_KEY).catch(() => ({ ok: false }));
}

export function readAppearanceTimeline(page) {
  return page.evaluate((key) => {
    const state = window[key];
    if (!state) return { ok: false, events: [] };
    if (typeof state.sync === "function") state.sync();
    return { ok: true, events: [...state.events] };
  }, APPEARANCE_TIMELINE_KEY).catch(() => ({ ok: false, events: [] }));
}

export function disposeAppearanceTimeline(page) {
  return page.evaluate((key) => {
    const state = window[key];
    if (state?.observer) state.observer.disconnect();
    delete window[key];
    return { ok: true };
  }, APPEARANCE_TIMELINE_KEY).catch(() => ({ ok: false }));
}

/** 等待外观面板 + 角色定制视图就绪；返回 {ok, state, method, reason}。 */
export async function openSkinsPanel(page, { testInfo = null, reason = "ROW-456", timeoutMs = 8_000 } = {}) {
  const panelReady = async () => {
    const s = await readAppearanceState(page);
    return Boolean(s?.panelVisible && s?.viewPresent && s?.mode === "character");
  };
  if (await panelReady()) return { ok: true, method: "already-open", state: await readAppearanceState(page) };
  await openEscMenu(page);
  let clicked = await clickEscItem(page, "外观定制").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let waited = await pollUntil(() => readAppearanceState(page), (s) => Boolean(s?.panelVisible && s?.viewPresent && s?.mode === "character"), {
    timeoutMs: 4_000, pollMs: 150, label: `${reason}:skins-panel`, log: false,
  });
  let method = "esc-menu";
  if (!waited.ok) {
    // 兜底：产品面板 API（显式 tab=character；当前 skins.ts:269-278 / pickInitialTab 支持 tab 参数，仍校验真实面板与视图渲染）
    await page.evaluate(() => {
      try { window.__panels?.open?.("skins", { tab: "character" }); return { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
    }).catch(() => undefined);
    waited = await pollUntil(() => readAppearanceState(page), (s) => Boolean(s?.panelVisible && s?.viewPresent && s?.mode === "character"), {
      timeoutMs: 4_000, pollMs: 150, label: `${reason}:skins-panel-api`, log: false,
    });
    method = "panel-api";
  }
  const state = waited.value ?? await readAppearanceState(page);
  return { ok: Boolean(waited.ok), method, state, escClick: clicked, reason: waited.ok ? null : "skins-panel-not-ready" };
}

/** 关闭外观面板并清 ESC 菜单；返回 {ok, state}。 */
export async function closeSkinsPanel(page, { reason = "ROW-456-cleanup" } = {}) {
  const visible = async () => Boolean((await readAppearanceState(page))?.panelVisible);
  if (await visible()) {
    const closeBtn = page.locator('#ui .panel[data-panel="skins"] button.rn-pc-close-button').first();
    if (await closeBtn.count().catch(() => 0)) await closeBtn.click({ force: true, timeout: 2_000 }).catch(() => undefined);
    let closed = await pollUntil(() => readAppearanceState(page), (s) => !s?.panelVisible, { timeoutMs: 2_500, pollMs: 120, label: `${reason}:close`, log: false });
    if (!closed.ok) {
      await page.keyboard.press("Escape").catch(() => undefined);
      closed = await pollUntil(() => readAppearanceState(page), (s) => !s?.panelVisible, { timeoutMs: 2_000, pollMs: 120, label: `${reason}:close-esc`, log: false });
    }
    if (!closed.ok) {
      await page.evaluate(() => { try { window.__panels?.close?.("skins"); } catch { /* ignore */ } }).catch(() => undefined);
      closed = await pollUntil(() => readAppearanceState(page), (s) => !s?.panelVisible, { timeoutMs: 2_000, pollMs: 120, label: `${reason}:close-api`, log: false });
    }
  }
  const menu = await readMenuUi(page).catch(() => ({ menuOpen: false }));
  if (menu?.menuOpen) await closeEscMenu(page).catch(() => undefined);
  await ensureCleanUi(page).catch(() => undefined);
  return { ok: !(await visible()), state: await readAppearanceState(page) };
}

function optionLocator(page, label) {
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  return panel.getByRole("button", { name: label, exact: true }).first();
}

/**
 * 选一个启用槽位（优先 mask）并点击一个未选中的可用选项；返回点击前后的状态、时序事件与最终 stage 状态。
 * 调用前必须已安装 observer（installAppearanceTimeline）。
 */
export async function selectLookOptionAndObserve(page, { reason = "ROW-456", timeoutMs = 18_000 } = {}) {
  const out = { ok: false, stage: "init", reason: null, slot: null, option: null, before: null, afterClick: null, after: null, timeline: [], loadingObserved: false, loadingBeforeLoaded: false, triedSlots: [] };
  const panel = page.locator(APPEARANCE_PANEL_SEL).first();
  const read = () => readAppearanceState(page);
  const initial = await read();
  if (!initial?.panelVisible || !initial?.viewPresent) return { ...out, stage: "panel", reason: "panel-not-ready" };
  if (initial.mode !== "character" || initial.home === "true") return { ...out, stage: "mode", reason: `mode=${initial.mode ?? "none"} home=${initial.home ?? "none"}` };
  if (!/外观定制|试衣间/.test(String(initial.panelTitle ?? ""))) return { ...out, stage: "title", reason: `unexpected-title:${initial.panelTitle ?? ""}` };
  const slotPrefs = ["mask", "bag", "upper", "lower", "feet", "head", "hair", "body", "keychain"];
  const slots = [...(initial.slots ?? [])].filter((s) => !s.disabled).sort((a, b) => {
    const ia = slotPrefs.indexOf(a.id); const ib = slotPrefs.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  let chosen = null;
  for (const slot of slots) {
    const slotLoc = panel.locator(`button.rn-pc-custom-slot[data-look="${slot.id}"]`).first();
    if (!(await slotLoc.count().catch(() => 0)) || await slotLoc.isDisabled().catch(() => true)) {
      out.triedSlots.push({ slot: slot.id, reason: "slot-unavailable" });
      continue;
    }
    await slotLoc.click({ timeout: 3_000 }).catch(() => undefined);
    const ready = await pollUntil(() => read(), (s) => Boolean(s?.panelVisible
      && s?.slots?.some((x) => x.id === slot.id && x.selected)
      && (s?.options ?? []).some((o) => o.visible)), { timeoutMs: 4_000, pollMs: 130, label: `${reason}:slot-${slot.id}`, log: false });
    if (!ready.ok) { out.triedSlots.push({ slot: slot.id, reason: "slot-click-no-refresh" }); continue; }
    // 等槽位切换触发的首次预览稳定（status 消失 + backend 非空 或 无 stage）
    const settled = await pollUntil(() => read(), (s) => {
      const st = s?.stage ?? {};
      if (!st.present) return true;
      return !st.statusPresent && Boolean(st.backendText) && st.canvasCount > 0 && st.resetDisabled === false;
    }, { timeoutMs: 12_000, pollMs: 180, label: `${reason}:slot-stage`, log: false });
    if (!settled.ok) { out.triedSlots.push({ slot: slot.id, reason: `slot-stage-not-loaded(${JSON.stringify(settled.last?.stage ?? null)})` }); continue; }
    const st = await read();
    const picks = (st?.options ?? []).filter((o) => o.visible && !o.disabled && !o.pressed && !o.selected && o.label);
    if (!picks.length) { out.triedSlots.push({ slot: slot.id, reason: "no-unselected-enabled-option" }); continue; }
    const pick = picks[0];
    chosen = { slot: slot.id, label: pick.label, before: st };
    break;
  }
  if (!chosen) return { ...out, stage: "pick", reason: "no-selectable-option", triedSlots: out.triedSlots };
  out.slot = chosen.slot;
  out.option = chosen.label;
  out.before = {
    slot: chosen.slot,
    selectedOption: chosen.before.selectedOptions?.map((o) => o.label) ?? [],
    stage: chosen.before.stage,
    optionCount: chosen.before.options?.length ?? 0,
    selectedSlot: chosen.before.slots?.find((s) => s.selected)?.id ?? null,
  };
  // 清空时序后再点击目标选项（事件仅覆盖这一次点击）
  await clearAppearanceTimeline(page);
  const optLoc = optionLocator(page, chosen.label);
  if (!(await optLoc.count().catch(() => 0))) {
    // 同名按钮可能不止一个（槽位/选项同文案）：退回按选项按钮文案过滤
    const fallback = panel.locator("button.rn-pc-custom-opt", { hasText: chosen.label }).filter({ has: page.locator(":scope:not([disabled])") }).first();
    if (!(await fallback.count().catch(() => 0))) return { ...out, stage: "click", reason: `option-locator-missing:${chosen.label}` };
    await fallback.click({ timeout: 3_000 }).catch((e) => out.clickError = String(e?.message ?? e));
  } else {
    await optLoc.click({ timeout: 3_000 }).catch((e) => out.clickError = String(e?.message ?? e));
  }
  const loadingHit = await pollUntil(async () => ({
    state: await read(),
    timeline: await readAppearanceTimeline(page),
  }), (x) => Boolean(x?.timeline?.events?.some((e) => e.kind === "status" && /正在加载预览/.test(String(e.text ?? "")))), {
    timeoutMs: 3_000, pollMs: 60, label: `${reason}:loading-status`, log: false,
  });
  const loadedHit = await pollUntil(async () => ({
    state: await read(),
    timeline: await readAppearanceTimeline(page),
  }), (x) => {
    const st = x?.state?.stage ?? {};
    const selectedNow = (x?.state?.options ?? []).some((o) => o.label === chosen.label && o.pressed);
    return Boolean(selectedNow && st.present && !st.statusPresent && Boolean(st.backendText) && st.canvasCount > 0
      && st.resetDisabled === false && st.retryHidden === true);
  }, { timeoutMs, pollMs: 180, label: `${reason}:preview-loaded`, log: false });
  const after = loadedHit.value?.state ?? await read();
  const timeline = (loadedHit.value?.timeline ?? await readAppearanceTimeline(page))?.events ?? [];
  const loadingIdx = timeline.findIndex((e) => e.kind === "status" && /正在加载预览/.test(String(e.text ?? "")));
  const loadedIdx = timeline.findIndex((e, i) => i > loadingIdx && (e.kind === "backend" || e.kind === "status-gone"));
  out.afterClick = { state: loadingHit.last?.state ?? null, timelineAtLoading: loadingHit.last?.timeline?.events ?? [] };
  out.after = {
    selectedOptions: after.selectedOptions?.map((o) => o.label) ?? [],
    studioTitle: after.studioTitle,
    stage: after.stage,
    optionCount: after.options?.length ?? 0,
  };
  out.timeline = timeline;
  out.loadingObserved = loadingIdx >= 0 || Boolean(loadingHit.ok);
  out.loadingBeforeLoaded = loadingIdx >= 0 && (loadedIdx > loadingIdx || Boolean(loadedHit.ok));
  out.stageLoaded = Boolean(loadedHit.ok);
  out.ok = Boolean(out.loadingObserved && out.stageLoaded && out.loadingBeforeLoaded);
  out.reason = out.ok ? null : `loadingObserved=${out.loadingObserved} stageLoaded=${out.stageLoaded} timeline=${JSON.stringify(timeline).slice(0, 300)}`;
  out.stage = "done";
  return out;
}

export default {
  APPEARANCE_PANEL_SEL, APPEARANCE_VIEW_SEL, APPEARANCE_TIMELINE_KEY,
  readAppearanceState, installAppearanceTimeline, clearAppearanceTimeline, readAppearanceTimeline, disposeAppearanceTimeline,
  openSkinsPanel, closeSkinsPanel, selectLookOptionAndObserve,
};
