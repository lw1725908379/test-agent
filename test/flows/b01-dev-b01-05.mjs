/**
 * b01-dev-b01-05：ROW-171 地图只读能力 flow（DEV-B01-05 独占）。
 *
 * 职责：只读地图面板状态、通过真实按键/面板控件开图例/切筛选/滚轮缩放、记录覆盖与可读性数据、恢复本机看图偏好。
 * 契约（产品源码 D:\codes\redname）：
 * - 面板：`registerPanel("map")`（ui/panels/map.ts:1942）→ `#ui .panel[data-panel="map"]` + `[data-rn-component="city-map-view"]`（ui-components/web/navigation/city-map-view/index.ts:221）。
 * - 筛选：`.rn-pc-cm-filter`（objectivesRail.ts:266；顺序同 MAP_FILTERS: exit/trade/facility/shop/vehicle/pin，ui/localMap.ts:210）；
 *   隐藏分组由 `.rn-pc-cm-plane.is-hide-<id>` + 按钮 `aria-pressed`/`.is-off` 表达（city-map-view/index.ts:74-75、style.css:1244-1250）。
 * - 缩放：`input.rn-pc-cm-pubgm-zoom-range`（0..1000 = norm*1000，pubgmRail.ts:83-107）；地图 M 键（controls.ts:103）；
 *   `MAP_ZOOM {min:1,max:5.5,step:0.1,start:0.5}`、`zoomOf(norm)=1+4.5*norm`（ui/mapView.ts:17-33）。
 * - 本机偏好：`localStorage['robrun.mapObjectives.v1']`（ui/mapPrefs.ts:7）；图例开关 `.rn-pc-cm-expand`（aria-expanded）。
 *
 * 注意：面板打开后的 UI 交互不使用 guard.act（guard 的 clearOcclusion 会关闭可见面板）；仅开图 M 键经 guard.act(aliveProbe:false)。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";

export const MAP_FILTER_IDS = Object.freeze(["exit", "trade", "facility", "shop", "vehicle", "pin"]);
export const MAP_PREFS_KEY = "robrun.mapObjectives.v1";

export const MAP_SEL = Object.freeze({
  panel: '#ui .panel[data-panel="map"]',
  view: '[data-rn-component="city-map-view"]',
  wrap: ".rn-pc-cm-wrap",
  frame: ".rn-pc-cm-frame",
  plane: ".rn-pc-cm-plane",
  markers: ".rn-pc-cm-marker[data-marker-id]",
  filters: ".rn-pc-cm-filter",
  expand: ".rn-pc-cm-expand",
  rail: ".rn-pc-cm-rail",
  range: ".rn-pc-cm-pubgm-zoom-range",
  zoomKeys: ".rn-pc-cm-pubgm-zoom-controls button",
});

/** 读取地图面板/筛选/缩放/标点的产品结构状态（只读，无副作用）。 */
export async function readMapState(page) {
  return page.evaluate((cfg) => {
    const ids = cfg.ids;
    const sel = cfg.sel;
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
    };
    const visible = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0.5 && r.height > 0.5;
    };
    const g = window.__game?.link?.g ?? window.__game;
    const loc = g?.loc ?? null;
    const panel = [...document.querySelectorAll(sel.panel)].find(visible) ?? null;
    const view = panel ? panel.querySelector(sel.view) : null;
    const wrap = view ? view.querySelector(sel.wrap) : null;
    const frame = view ? view.querySelector(sel.frame) : null;
    const plane = view ? view.querySelector(sel.plane) : null;
    const range = view ? view.querySelector(sel.range) : null;
    const expandBtn = view ? view.querySelector(sel.expand) : null;
    const railEl = view ? view.querySelector(sel.rail) : null;
    const zoomBtns = view ? [...view.querySelectorAll(sel.zoomKeys)] : [];
    const zoomInBtn = zoomBtns.length >= 2 ? zoomBtns[0] : null;
    const zoomOutBtn = zoomBtns.length >= 2 ? zoomBtns[zoomBtns.length - 1] : null;
    const filterBtns = view ? [...view.querySelectorAll(sel.filters)] : [];

    const markerEls = plane ? [...plane.querySelectorAll(sel.markers)] : [];
    const markers = markerEls.map((el) => {
      const cls = String(el.className || "");
      const fm = cls.match(/is-f-(exit|trade|facility|shop|vehicle|pin)/);
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const eff = !el.hidden && cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0.5 && r.height > 0.5
        && !cls.includes("is-lv-hidden") && !cls.includes("is-decluttered");
      return {
        id: el.dataset.markerId || "",
        filter: fm ? fm[1] : null,
        label: tx(el.querySelector(".rn-pc-cm-mk-label")),
        hidden: Boolean(el.hidden),
        lvHidden: cls.includes("is-lv-hidden"),
        decluttered: cls.includes("is-decluttered"),
        building: el.dataset.bldg === "1",
        visible: Boolean(eff),
      };
    });
    const byFilter = {};
    const totalByFilter = {};
    for (const id of ids) { byFilter[id] = 0; totalByFilter[id] = 0; }
    let visibleTotal = 0;
    let groupedTotal = 0;
    for (const m of markers) {
      if (!m.filter) continue;
      groupedTotal += 1;
      if (Object.prototype.hasOwnProperty.call(totalByFilter, m.filter)) totalByFilter[m.filter] += 1;
      if (m.visible && Object.prototype.hasOwnProperty.call(byFilter, m.filter)) {
        byFilter[m.filter] += 1;
        visibleTotal += 1;
      }
    }

    const filters = filterBtns.map((btn, i) => ({
      index: i,
      id: ids[i] ?? null,
      label: tx(btn),
      pressed: btn.getAttribute("aria-pressed") === "true",
      off: String(btn.className || "").includes("is-off"),
      visible: visible(btn),
    }));
    const planeHide = [];
    for (const id of ids) {
      if (plane && plane.classList.contains(`is-hide-${id}`)) planeHide.push(id);
    }

    const rangeValue = range ? Number(range.value) : null;
    const wrapPctRaw = wrap ? String(wrap.style.getPropertyValue("--pct") || "").trim() : "";
    const wrapPct = parseFloat(wrapPctRaw);
    let norm = null;
    if (rangeValue !== null && Number.isFinite(rangeValue)) norm = rangeValue / 1000;
    else if (Number.isFinite(wrapPct)) norm = Math.max(0, Math.min(1, (wrapPct - 1) / 4.5));

    const frameRect = rectOf(frame);
    const planeRect = rectOf(plane);
    const labels = plane ? [...plane.querySelectorAll(".rn-pc-cm-district, .rn-pc-cm-mk-label")].filter(visible).map(tx).filter(Boolean).slice(0, 24) : [];

    return {
      locId: loc?.def?.id ?? null,
      panelOpen: Boolean(window.__panels?.has?.("map")) || Boolean(panel),
      panelVisible: Boolean(panel),
      viewPresent: Boolean(view),
      form: panel?.dataset?.form ?? null,
      titleKind: tx(view?.querySelector(".rn-pc-cm-title-kind")),
      titleName: tx(view?.querySelector(".rn-pc-cm-title-name")),
      markerCount: markerEls.length,
      groupedTotal,
      visibleTotal,
      byFilter,
      totalByFilter,
      markers,
      filters,
      filtersOffCount: filters.filter((f) => f.off || !f.pressed).length,
      planeHide,
      railOpen: Boolean(railEl && !railEl.hidden && visible(railEl)),
      expandExpanded: expandBtn ? expandBtn.getAttribute("aria-expanded") === "true" : false,
      zoom: {
        norm,
        pct: wrapPctRaw,
        rangeValue,
        zoomInDisabled: zoomInBtn ? Boolean(zoomInBtn.disabled) : null,
        zoomOutDisabled: zoomOutBtn ? Boolean(zoomOutBtn.disabled) : null,
        frameRect,
        planeRect,
        planeWidth: planeRect ? planeRect.w : 0,
        planeHeight: planeRect ? planeRect.h : 0,
      },
      labels,
      panelIds: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible).map((e) => e.dataset.panel),
    };
  }, { ids: MAP_FILTER_IDS, sel: MAP_SEL }).catch(() => null);
}

/** 读取本机地图看图偏好（localStorage 原值 + 解析对象）。 */
export async function readMapPrefsRaw(page) {
  return page.evaluate((key) => {
    let raw = null;
    try { raw = localStorage.getItem(key); } catch { raw = null; }
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
    return { raw, parsed };
  }, MAP_PREFS_KEY).catch(() => ({ raw: null, parsed: null }));
}

/** 恢复本机地图看图偏好原值（只恢复持久值；运行态缩放/图例由界面操作恢复）。 */
export async function restoreMapPrefsRaw(page, raw) {
  await page.evaluate((cfg) => {
    try {
      if (cfg.raw === null || cfg.raw === undefined) localStorage.removeItem(cfg.key);
      else localStorage.setItem(cfg.key, cfg.raw);
    } catch { /* 存储不可用忽略 */ }
  }, { key: MAP_PREFS_KEY, raw: raw ?? null }).catch(() => undefined);
}

/** 通过真实 M 键打开地图并等待视图/标点/缩放控件就绪。 */
export async function openMapByKey(page, { test, testInfo, reason = "map-open" } = {}) {
  const before = await readMapState(page);
  if (before && before.panelVisible && before.viewPresent) return { ok: true, already: true, state: before, ms: 0 };
  try { await page.bringToFront(); } catch { /* ignore */ }
  await act(page, () => page.keyboard.press("m"), {
    test, testInfo, reason, aliveProbe: false, allowPromptMenu: true,
  });
  const res = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.panelVisible && s.viewPresent && s.markerCount > 0 && s.zoom.rangeValue !== null),
    { timeoutMs: 15_000, pollMs: 200, label: "map-open-ready" },
  );
  return { ok: res.ok, already: false, state: res.last, ms: res.ms };
}

/** 展开或收起图例/筛选侧栏（真实点击 .rn-pc-cm-expand）。 */
export async function ensureMapRail(page, open) {
  const before = await readMapState(page);
  if (!before || !before.panelVisible) return { ok: false, reason: "map-not-open", state: before };
  if (before.railOpen === open) return { ok: true, already: true, state: before };
  await page.locator(`${MAP_SEL.panel} ${MAP_SEL.expand}`).first().click({ timeout: 3000 }).catch(() => undefined);
  const res = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.railOpen === open && s.expandExpanded === open),
    { timeoutMs: 4_000, pollMs: 150, label: "map-rail" },
  );
  return { ok: res.ok, already: false, state: res.last, ms: res.ms };
}

/** 切换单个筛选分组显隐（按钮为开关：hidden=true 表示关闭该类型图层）。 */
export async function setFilterHidden(page, filterId, hidden) {
  const idx = MAP_FILTER_IDS.indexOf(filterId);
  if (idx < 0) return { ok: false, reason: `unknown-filter:${filterId}`, state: await readMapState(page) };
  const before = await readMapState(page);
  if (!before || !before.panelVisible) return { ok: false, reason: "map-not-open", state: before };
  const curFilter = before.filters.find((f) => f.id === filterId);
  const curHidden = before.planeHide.includes(filterId) || Boolean(curFilter && (curFilter.off || !curFilter.pressed));
  if (curHidden === hidden) return { ok: true, already: true, state: before };
  const btn = page.locator(`${MAP_SEL.panel} ${MAP_SEL.filters}`).nth(idx);
  await btn.click({ timeout: 3000 }).catch(() => undefined);
  const res = await pollUntil(
    () => readMapState(page),
    (s) => {
      if (!s) return false;
      const f = s.filters.find((x) => x.id === filterId);
      const isHidden = s.planeHide.includes(filterId);
      return Boolean(f) && isHidden === hidden && f.pressed === !hidden && f.off === hidden;
    },
    { timeoutMs: 4_000, pollMs: 120, label: `map-filter-${filterId}-${hidden ? "off" : "on"}` },
  );
  return { ok: res.ok, already: false, state: res.last, ms: res.ms };
}

/** 滚轮缩放到目标端（out → norm 0；in → norm 1）；每格 deltaY 120 = 3 档（step 0.1）。 */
export async function wheelZoomToEnd(page, direction, { maxSteps = 16 } = {}) {
  const targetNorm = direction === "out" ? 0 : 1;
  const deltaY = direction === "out" ? 120 : -120;
  let steps = 0;
  let last = await readMapState(page);
  if (!last || !last.panelVisible) return { ok: false, reason: "map-not-open", state: last, steps };
  for (let i = 0; i < maxSteps; i += 1) {
    if (last.zoom.norm !== null && Math.abs(last.zoom.norm - targetNorm) <= 0.0005) {
      return { ok: true, state: last, steps };
    }
    const fr = last.zoom.frameRect;
    if (!fr || fr.w <= 0 || fr.h <= 0) return { ok: false, reason: "no-frame-rect", state: last, steps };
    const prevNorm = last.zoom.norm;
    const cx = Math.round(fr.x + fr.w / 2);
    const cy = Math.round(fr.y + fr.h / 2);
    await page.mouse.move(cx, cy).catch(() => undefined);
    await page.mouse.wheel(0, deltaY).catch(() => undefined);
    steps += 1;
    let res = await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && s.zoom.norm !== null && prevNorm !== null && Math.abs(s.zoom.norm - prevNorm) > 0.0005),
      { timeoutMs: 1_500, pollMs: 100, log: false },
    );
    if (!res.ok) {
      // 页面失焦时滚轮可能丢失一次：重复一次并延长等待
      await page.bringToFront().catch(() => undefined);
      await page.mouse.move(cx, cy).catch(() => undefined);
      await page.mouse.wheel(0, deltaY).catch(() => undefined);
      steps += 1;
      res = await pollUntil(
        () => readMapState(page),
        (s) => Boolean(s && s.zoom.norm !== null && prevNorm !== null && Math.abs(s.zoom.norm - prevNorm) > 0.0005),
        { timeoutMs: 2_000, pollMs: 120, log: false },
      );
    }
    last = res.last ?? (await readMapState(page));
    if (!res.ok) return { ok: false, reason: `wheel-no-change@${prevNorm}`, state: last, steps };
  }
  const end = await readMapState(page);
  return { ok: Boolean(end && end.zoom.norm !== null && Math.abs(end.zoom.norm - targetNorm) <= 0.0005), reason: "max-steps", state: end, steps };
}

/** 通过产品缩放滑杆 input 事件设置归一缩放（用于前置归一/收尾恢复，不替代滚轮验证）。 */
export async function setZoomNorm(page, norm) {
  const clamped = Math.max(0, Math.min(1, Number(norm)));
  const val = String(Math.round(clamped * 1000));
  await page.locator(`${MAP_SEL.panel} ${MAP_SEL.range}`).first()
    .evaluate((el, v) => {
      const input = el;
      input.value = v;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, val).catch(() => undefined);
  const res = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.zoom.norm !== null && Math.abs(s.zoom.norm - clamped) <= 0.002),
    { timeoutMs: 4_000, pollMs: 120, label: "map-zoom-set" },
  );
  return { ok: res.ok, state: res.last, wanted: clamped };
}

/** 关闭地图面板（真实 Escape；失败用产品面板 API 兜底并记录 via）。 */
export async function closeMapByKey(page) {
  const before = await readMapState(page);
  if (!before || !before.panelVisible) return { ok: true, already: true, state: before, via: "already-closed" };
  await page.keyboard.press("Escape").catch(() => undefined);
  let res = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && !s.panelVisible && !s.panelOpen),
    { timeoutMs: 4_000, pollMs: 150, label: "map-close" },
  );
  let via = "escape";
  if (!res.ok) {
    await page.evaluate(() => {
      try { window.__panels?.close?.("map"); } catch { /* ignore */ }
    }).catch(() => undefined);
    via = "panels-close";
    res = await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && !s.panelVisible && !s.panelOpen),
      { timeoutMs: 3_000, pollMs: 150, label: "map-close-fallback" },
    );
  }
  return { ok: res.ok, already: false, state: res.last, via, ms: res.ms };
}

/** 筛选分组快照小工具：从 readMapState 输出提取用例关心的计数。 */
export function pickFilterSummary(state) {
  if (!state) return null;
  const visibleGroups = Object.entries(state.byFilter || {}).filter(([, n]) => n > 0).map(([id]) => id);
  return {
    visibleTotal: state.visibleTotal,
    groupedTotal: state.groupedTotal,
    byFilter: { ...(state.byFilter || {}) },
    totalByFilter: { ...(state.totalByFilter || {}) },
    visibleGroups,
    filtersOffCount: state.filtersOffCount,
    planeHide: [...(state.planeHide || [])],
    filters: (state.filters || []).map((f) => ({ id: f.id, label: f.label, pressed: f.pressed, off: f.off })),
  };
}
