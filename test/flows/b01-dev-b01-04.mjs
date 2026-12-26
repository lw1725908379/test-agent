/**
 * b01-dev-b01-04（ROW-170）专属 flow：局内地图（场景图）状态读取 / 缩放滑杆 / 图例筛选 / 玩家朝向与箭头。
 *
 * 产品契约（只读）：
 * - 面板 `#ui .panel[data-panel="map"]`；根 `[data-rn-component="city-map-view"]`、`[data-map-role]`
 *   （panels/map.ts:1942-1962；city-map-view/index.ts:64-102,218-221,293-320）；
 * - 缩放滑杆 `[role="toolbar"] input[type="range"]`（pubgmRail.ts:59-107，0..1000 → norm）；
 * - 图例展开 `button[aria-expanded]`、筛选 `button[aria-pressed]`（objectivesRail.ts:218-336，顺序同 localMap.ts:210-217）；
 * - 标点 `button[data-marker-id]` + `.is-f-<group>`（markers.ts:120-180）；玩家标记 `[data-marker-id="player:me"]`
 *   的箭头 glyph `transform: rotate(-yaw rad)`（markers.ts:126-130,364-369；珊瑚覆盖层 coralMapOverlay.ts:186-190,543-556）；
 * - 朝向：`loc.player.yaw` / `window.__view.yaw`（input.ts:579-596,1665 → controls.ts:82-116 → location.ts:5091,5125）；
 * - 本机偏好 `localStorage['robrun.mapObjectives.v1']`（mapPrefs.ts:7-88）。
 */
import { act } from "./guard.mjs";

export const FILTER_GROUPS = Object.freeze(["exit", "trade", "facility", "shop", "vehicle", "pin"]);

const ROOT_SEL = '[data-rn-component="city-map-view"]';

/** 读菜单快捷键（`menu.map` 默认 m）。 */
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

/** 面板是否可见。 */
export async function panelVisible(page, id) {
  return page.evaluate((panelId) => {
    const el = document.querySelector(`#ui .panel[data-panel="${panelId}"]`);
    return Boolean(el && el.getClientRects().length > 0);
  }, id).catch(() => false);
}

/** 读地图本机偏好原始值。 */
export async function readMapPrefs(page) {
  try {
    return await page.evaluate(() => {
      let raw = null;
      try { raw = localStorage.getItem("robrun.mapObjectives.v1"); } catch { raw = null; }
      let parsed = null;
      try { parsed = raw ? JSON.parse(raw) : null; } catch { parsed = null; }
      return {
        raw,
        zoomNorm: parsed && typeof parsed.zoomNorm === "number" ? parsed.zoomNorm : null,
        objectivesOpen: parsed ? parsed.open === true : null,
        halfScreen: parsed && typeof parsed.halfScreen === "boolean" ? parsed.halfScreen : null,
      };
    });
  } catch {
    return { raw: null, zoomNorm: null, objectivesOpen: null, halfScreen: null };
  }
}

/** 恢复 `robrun.mapObjectives.v1` 原始字符串（null=移除）。 */
export async function restoreMapPrefsRaw(page, raw) {
  return page.evaluate((value) => {
    try {
      if (value === null || value === undefined) localStorage.removeItem("robrun.mapObjectives.v1");
      else localStorage.setItem("robrun.mapObjectives.v1", String(value));
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }, raw).catch(() => ({ ok: false }));
}

/** 读局内地图完整状态（面板/场景图/缩放/筛选/标点/玩家箭头）。 */
export async function readMapState(page) {
  try {
    return await page.evaluate(() => {
      const visible = (e) => Boolean(e && e.getClientRects().length > 0);
      const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(visible);
      const panelIds = panels.map((e) => e.dataset.panel);
      const mapPanel = panels.find((e) => e.dataset.panel === "map") ?? null;
      const root = [...document.querySelectorAll('[data-rn-component="city-map-view"]')].find(visible) ?? null;
      const realmRoot = [...document.querySelectorAll('[data-rn-component="realm-map-view"]')].find(visible) ?? null;
      const wrap = root ? root.querySelector("[data-map-role]") : null;
      const frame = root ? root.querySelector(".rn-pc-cm-frame") : null;
      const plane = root ? root.querySelector(".rn-pc-cm-plane") : null;
      const toolbar = root ? root.querySelector('[role="toolbar"]') : null;
      const zoomInput = (toolbar ? toolbar.querySelector('input[type="range"]') : null) ?? (root ? root.querySelector(".rn-pc-cm-pubgm-zoom-range") : null);
      const zoomRange = zoomInput ? {
        value: Number(zoomInput.value),
        min: Number(zoomInput.min),
        max: Number(zoomInput.max),
        step: Number(zoomInput.step),
        orientation: zoomInput.getAttribute("aria-orientation") || null,
      } : null;
      const expandBtn = root ? root.querySelector("button[aria-expanded]") : null;
      const filterRow = root ? root.querySelector(".rn-pc-cm-filter-row") : null;
      let chipEls = filterRow ? [...filterRow.querySelectorAll("button")] : [];
      if (!chipEls.length && root) {
        const aside = root.querySelector("aside");
        chipEls = aside ? [...aside.querySelectorAll("button[aria-pressed]")] : [];
      }
      const filterChips = chipEls.map((b, i) => ({
        index: i,
        label: (b.innerText || "").trim(),
        pressed: b.getAttribute("aria-pressed") === "true",
        offClass: b.classList.contains("is-off"),
      }));
      const markers = root ? [...root.querySelectorAll("button[data-marker-id]")].filter((b) => !b.classList.contains("is-me")) : [];
      const isVisible = (b) => {
        const r = b.getBoundingClientRect();
        const cs = getComputedStyle(b);
        return !b.hidden && r.width > 0.5 && r.height > 0.5 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const groups = ["exit", "trade", "facility", "shop", "vehicle", "pin"];
      const byFilter = {};
      for (const g of groups) {
        const all = markers.filter((b) => b.classList.contains("is-f-" + g));
        const vis = all.filter((b) => isVisible(b));
        byFilter[g] = {
          total: all.length,
          visible: vis.length,
          lvHidden: all.filter((b) => b.classList.contains("is-lv-hidden")).length,
          decluttered: all.filter((b) => b.classList.contains("is-decluttered")).length,
        };
      }
      const planeEl = plane;
      const hideClasses = planeEl ? [...planeEl.classList].filter((c) => c.startsWith("is-hide-")) : [];
      const meBtn = root ? root.querySelector('[data-marker-id="player:me"]') : null;
      const meGlyph = meBtn ? (meBtn.querySelector(".rn-pc-cm-mk-glyph") ?? meBtn.firstElementChild) : null;
      const pl = window.__game?.loc?.player ?? null;
      let stored = null;
      try { stored = localStorage.getItem("robrun.mapObjectives.v1"); } catch { stored = null; }
      let parsed = null;
      try { parsed = stored ? JSON.parse(stored) : null; } catch { parsed = null; }
      const frameInfo = frame ? (() => {
        const r = frame.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, view: frame.dataset?.view ?? null };
      })() : null;
      return {
        panelIds,
        mapPanelOpen: Boolean(mapPanel),
        panelLocal: Boolean(mapPanel && mapPanel.classList.contains("local-map")),
        panelForm: mapPanel?.dataset?.form ?? null,
        hasCityMap: Boolean(root),
        realmMapVisible: Boolean(realmRoot),
        mapRole: wrap ? wrap.getAttribute("data-map-role") : null,
        frame: frameInfo,
        plane: planeEl ? { w: Number(planeEl.clientWidth), h: Number(planeEl.clientHeight), hideClasses } : null,
        zoomRange,
        zoomPersist: parsed && typeof parsed.zoomNorm === "number" ? parsed.zoomNorm : null,
        mapPrefsRaw: stored,
        objectivesOpen: parsed ? parsed.open === true : null,
        railOpen: expandBtn ? expandBtn.getAttribute("aria-expanded") === "true" : null,
        filterChips,
        markers: { total: markers.length, visible: markers.filter(isVisible).length, byFilter },
        player: pl ? {
          x: Number(pl.x),
          z: Number(pl.z),
          yaw: Number(pl.yaw),
          viewYaw: Number.isFinite(Number(window.__view?.yaw)) ? Number(window.__view.yaw) : null,
          grounded: pl.grounded ?? null,
          swimming: Boolean(pl.swimming),
          vehicle: Boolean(pl.vehicle),
        } : null,
        playerMarker: {
          exists: Boolean(meBtn),
          glyphTransform: meGlyph ? String(meGlyph.style.transform || "") : "",
          wx: meBtn?.dataset?.wx ?? null,
          wz: meBtn?.dataset?.wz ?? null,
        },
      };
    });
  } catch {
    return {
      panelIds: [], mapPanelOpen: false, panelLocal: false, panelForm: null, hasCityMap: false, realmMapVisible: false,
      mapRole: null, frame: null, plane: null, zoomRange: null, zoomPersist: null, mapPrefsRaw: null,
      objectivesOpen: null, railOpen: null, filterChips: [],
      markers: { total: 0, visible: 0, byFilter: {} },
      player: null, playerMarker: { exists: false, glyphTransform: "", wx: null, wz: null },
    };
  }
}

/** 解析 `rotate(Xrad)` / `rotate(Xdeg)` 为角度（deg）。 */
export function parseRotateDeg(transform) {
  const s = String(transform || "");
  const rad = s.match(/rotate\(\s*(-?[\d.eE+-]+)\s*rad\s*\)/);
  if (rad) return Number((Number(rad[1]) * 180 / Math.PI).toFixed(3));
  const deg = s.match(/rotate\(\s*(-?[\d.eE+-]+)\s*deg\s*\)/);
  if (deg) return Number(Number(deg[1]).toFixed(3));
  return null;
}

/** 角度归一到 (-180, 180]。 */
export function normDeg(deg) {
  let x = Number(deg) % 360;
  if (x > 180) x -= 360;
  if (x <= -180) x += 360;
  return Number(x.toFixed(3));
}

/** 角度差（rad，最短弧）。 */
export function angleDiffRad(a, b) {
  let d = (Number(a) - Number(b)) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return Number(d.toFixed(4));
}

/** 写入玩家朝向（沿用 stand.faceTarget 模式：__view.yaw + loc.player.yaw；由轮询回读确认）。 */
export async function setPlayerYaw(page, yawRad) {
  return page.evaluate((want) => {
    const g = window.__game;
    const pl = g?.loc?.player ?? null;
    if (!pl) return { ok: false, reason: "no-player" };
    if (window.__view && "yaw" in window.__view) window.__view.yaw = want;
    pl.yaw = want;
    return { ok: true, wrote: want };
  }, yawRad).catch(() => ({ ok: false, reason: "eval-err" }));
}

/** 读当前玩家朝向与地图箭头。 */
export async function readHeading(page) {
  try {
    return await page.evaluate(() => {
      const root = [...document.querySelectorAll('[data-rn-component="city-map-view"]')].find((e) => e.getClientRects().length > 0) ?? null;
      const meBtn = root ? root.querySelector('[data-marker-id="player:me"]') : null;
      const glyph = meBtn ? (meBtn.querySelector(".rn-pc-cm-mk-glyph") ?? meBtn.firstElementChild) : null;
      const pl = window.__game?.loc?.player ?? null;
      return {
        mapOpen: Boolean(root),
        plYaw: pl ? Number(pl.yaw) : null,
        viewYaw: Number.isFinite(Number(window.__view?.yaw)) ? Number(window.__view.yaw) : null,
        pos: pl ? { x: Number(pl.x), z: Number(pl.z) } : null,
        markerExists: Boolean(meBtn),
        glyphTransform: glyph ? String(glyph.style.transform || "") : "",
      };
    });
  } catch {
    return { mapOpen: false, plYaw: null, viewYaw: null, pos: null, markerExists: false, glyphTransform: "" };
  }
}

/** 展开/收起图例（aria-expanded 与目标一致）。 */
export async function setMapRailOpen(page, open) {
  const btn = page.locator(`${ROOT_SEL} button[aria-expanded]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "expand-missing" };
  const cur = await btn.getAttribute("aria-expanded").catch(() => null);
  if ((cur === "true") === Boolean(open)) return { ok: true, already: true };
  await btn.click({ timeout: 4000 }).catch(() => undefined);
  const t0 = Date.now();
  while (Date.now() - t0 < 3000) {
    const now = await page.evaluate(() => {
      const root = [...document.querySelectorAll('[data-rn-component="city-map-view"]')].find((e) => e.getClientRects().length > 0);
      const b = root ? root.querySelector("button[aria-expanded]") : null;
      return b ? b.getAttribute("aria-expanded") === "true" : null;
    }).catch(() => null);
    if (now === Boolean(open)) return { ok: true };
    await page.waitForTimeout(120);
  }
  return { ok: false, reason: "rail-state-timeout" };
}

/** 点击第 index 个筛选按钮（顺序同 MAP_FILTERS），返回点击前/后状态。 */
export async function clickFilterChip(page, index) {
  const chips = page.locator(`${ROOT_SEL} .rn-pc-cm-filter-row button, ${ROOT_SEL} aside button[aria-pressed]`);
  const count = await chips.count().catch(() => 0);
  if (index < 0 || index >= count) return { ok: false, reason: "chip-missing", count };
  const chip = chips.nth(index);
  const before = await chip.getAttribute("aria-pressed").catch(() => null);
  await chip.click({ timeout: 4000 }).catch(() => undefined);
  return { ok: true, before, count };
}

/** 通过缩放滑杆 input 事件设置归一化缩放（0..1；仅恢复/归一用途，滚轮测试用真实鼠标滚轮）。 */
export async function setMapZoomNorm(page, norm) {
  return page.evaluate((n) => {
    const root = [...document.querySelectorAll('[data-rn-component="city-map-view"]')].find((e) => e.getClientRects().length > 0);
    const toolbar = root ? root.querySelector('[role="toolbar"]') : null;
    const input = (toolbar ? toolbar.querySelector('input[type="range"]') : null) ?? (root ? root.querySelector(".rn-pc-cm-pubgm-zoom-range") : null);
    if (!input) return { ok: false, reason: "zoom-input-missing" };
    const v = String(Math.round(Math.max(0, Math.min(1, n)) * 1000));
    input.value = v;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, value: Number(input.value) };
  }, norm).catch(() => ({ ok: false, reason: "eval-err" }));
}

/** 关闭地图面板（真实 Esc → 轮询 → 产品面板 API 兜底）。 */
export async function closeMap(page, { testInfo = null } = {}) {
  if (!(await panelVisible(page, "map"))) return true;
  await act(page, () => page.keyboard.press("Escape"), {
    keepPanels: true, allowPromptMenu: true, aliveProbe: false, reason: "close-map", testInfo,
  }).catch(() => undefined);
  const t0 = Date.now();
  while (Date.now() - t0 < 2500) {
    if (!(await panelVisible(page, "map"))) return true;
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => {
    try { window.__panels?.close?.("map"); } catch { /* ignore */ }
  }).catch(() => undefined);
  await page.waitForTimeout(350);
  return !(await panelVisible(page, "map"));
}
