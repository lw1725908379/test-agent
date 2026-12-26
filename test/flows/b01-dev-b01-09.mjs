/**
 * b01-dev-b01-09：ROW-175（RN-1127-0366~0368）地图建筑信息卡原子能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 地图面板：`ui/panels/map.ts:1942-1964` registerPanel("map")（M 键打开，menu.map=KeyM）；
 *     局部地图默认半屏停靠 `data-form="city-map-dock"`，点击 `.rn-pc-cm-size-toggle` 切全屏
 *     （ui/panels.ts:520-529；pubgmRail.ts:78；map.ts:1106-1124）。
 *   - 缩放：`ui/mapView.ts:17,39-48`（MAP_ZOOM 1–5.5，start 0.5；norm≥0.2 显示 level-1 建筑标记）；
 *     缩放滑杆 `input.rn-pc-cm-pubgm-zoom-range` value=norm*1000，缩放按钮 `.rn-pc-cm-pubgm-zoom-key`
 *     （pubgmRail.ts:83-90,107-120）；偏好 `localStorage["robrun.mapObjectives.v1"]`（ui/mapPrefs.ts）。
 *   - 建筑标记：`zone:<zone.id>`，`data-bldg="1"`，`aria-label=zone.name`，选中态 class `is-selected`
 *     （ui/panels/map.ts:565-593,1030-1067；city-map-view/markers.ts:144-170,299,371-376）。
 *   - 信息卡：`#ui .panel[data-panel="map"] .rn-pc-cm-info-card`，标题 `.rn-pc-cm-info-title`、
 *     规模 `.rn-pc-cm-info-size`、描述 `.rn-pc-cm-info-desc`、统计 `.rn-pc-cm-info-stats`、
 *     提示 `.rn-pc-cm-info-notice`、临时投放 `.rn-pc-cm-info-trial-text`；
 *     奖励区为含 `.rn-pc-cm-info-reward-grid` 的 `.rn-pc-cm-info-rewards` section，
 *     表头 `.rn-pc-cm-info-sec-head`，条目 `img.rn-pc-cm-info-reward-img[alt]`
 *     （city-map-view/infoCard.ts:19-130,150-170；ui/panels/mapInfo.ts:31-55）。
 *   - 数据真源：`core/data/mapBuildings.ts:42-330`（MAP_BUILDINGS / MAP_SIZE_TEXT）、:367-378 mapRewardItems；
 *     `shared/dictionaries/items-weapons.json`；`core/locations/miami-gameplay.gen.json`（zone 名称/infoRoot）。
 */
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";
import { gmIdentity } from "./gm.mjs";
import { readMaskState, restoreIdentity } from "./mask.mjs";

const MAP_PANEL = '#ui .panel[data-panel="map"]';
const MAP_OBJECTIVES_KEY = "robrun.mapObjectives.v1";

/**
 * 建筑信息卡硬断言 Oracle（zone id → 期望卡内容；由 MAP_BUILDINGS + items-weapons.json 静态推导，2026-12-18）：
 *   miami_1  infoRoot Cafe_02 → city_cafe_pier（small→小型商户；rewards 映射 alcohol_3/alcohol_1=2）
 *   miami_3  infoRoot ElectronicsStore → city_electronics_store_west（medium→中型商户；stream_lapel_mic/laptop_4=2）
 *   grandhotel infoRoot GrandHotel → city_hotel_grand（large→大型商户；4 条奖励）
 *   miami_19 infoRoot StripClub_01 → city_strip_club（large→大型商户；cash_1/gold_casino_chips=2）
 *   miami_27 infoRoot Cottage_05 → city_house_6（building→建筑物；comics_3/journal_5=2）
 * 说明：zoneInfo 在 zone.infoRoot 存在时把 title 覆写为 zone.name（mapInfoData.ts:205-234），故期望标题取 zone.name。
 */
export const MAP_BUILDING_ORACLE = Object.freeze({
  miami_1: Object.freeze({ title: "海洋晨报咖啡馆", sizeText: "小型商户", rewardCount: 2, infoRoot: "Cafe_02", buildingId: "city_cafe_pier", source: "mapBuildings.ts:64-72 + miami-gameplay.gen.json miami_1" }),
  miami_3: Object.freeze({ title: "声浪海滩影音", sizeText: "中型商户", rewardCount: 2, infoRoot: "ElectronicsStore", buildingId: "city_electronics_store_west", source: "mapBuildings.ts:94-102 + miami-gameplay.gen.json miami_3" }),
  grandhotel: Object.freeze({ title: "枫丹湾大酒店", sizeText: "大型商户", rewardCount: 4, infoRoot: "GrandHotel", buildingId: "city_hotel_grand", source: "mapBuildings.ts:144-152 + miami-gameplay.gen.json grandhotel" }),
  miami_19: Object.freeze({ title: "九号霓虹夜总会", sizeText: "大型商户", rewardCount: 2, infoRoot: "StripClub_01", buildingId: "city_strip_club", source: "mapBuildings.ts:284-292 + miami-gameplay.gen.json miami_19" }),
  miami_27: Object.freeze({ title: "老椰林海螺木屋", sizeText: "建筑物", rewardCount: 2, infoRoot: "Cottage_05", buildingId: "city_house_6", source: "mapBuildings.ts:174-182 + miami-gameplay.gen.json miami_27" }),
});

export const REWARD_HEADER_RE = /可以找到|can be found/i;

/** 读取地图面板、缩放停靠、信息卡与选中标记状态（只读）。 */
export async function readMapState(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panel = document.querySelector('#ui .panel[data-panel="map"]');
    if (!panel) return { open: false, card: null, form: null, docked: false, zoomValue: null, markerCount: 0, buildingMarkerCount: 0, selectedMarkerId: null };
    const open = visible(panel);
    const form = panel.dataset.form || "";
    const range = panel.querySelector("input.rn-pc-cm-pubgm-zoom-range");
    const zoomValue = range ? Number(range.value) : null;
    const markers = [...panel.querySelectorAll("button.rn-pc-cm-marker")];
    const buildings = markers.filter((b) => b.dataset.bldg === "1");
    const selected = panel.querySelector("button.rn-pc-cm-marker.is-selected");
    const frame = panel.querySelector(".rn-pc-cm-frame");
    let frameRect = null;
    if (frame) {
      const fr = frame.getBoundingClientRect();
      frameRect = { left: fr.left, top: fr.top, width: fr.width, height: fr.height };
    }
    const cardEl = panel.querySelector(".rn-pc-cm-info-card");
    let card = null;
    if (cardEl) {
      const title = tx(cardEl.querySelector(".rn-pc-cm-info-title"));
      const size = tx(cardEl.querySelector(".rn-pc-cm-info-size"));
      const desc = tx(cardEl.querySelector(".rn-pc-cm-info-desc"));
      const stats = tx(cardEl.querySelector(".rn-pc-cm-info-stats"));
      const notice = tx(cardEl.querySelector(".rn-pc-cm-info-notice"));
      const trialText = tx(cardEl.querySelector(".rn-pc-cm-info-trial-text"));
      let rewardSection = null;
      for (const sec of cardEl.querySelectorAll(".rn-pc-cm-info-rewards")) {
        if (sec.querySelector(".rn-pc-cm-info-reward-grid")) { rewardSection = sec; break; }
      }
      const grid = rewardSection ? rewardSection.querySelector(".rn-pc-cm-info-reward-grid") : null;
      const imgs = grid ? [...grid.querySelectorAll("img.rn-pc-cm-info-reward-img")] : [];
      const rewardAlts = imgs.map((img) => img.getAttribute("alt") || "");
      card = {
        visible: visible(cardEl),
        title,
        size,
        desc,
        stats,
        notice,
        trialText,
        rewardsVisible: visible(rewardSection),
        rewardsHeader: rewardSection ? tx(rewardSection.querySelector(".rn-pc-cm-info-sec-head")) : "",
        rewardAlts,
        rewardCount: imgs.length,
      };
    }
    return {
      open,
      form,
      docked: form === "city-map-dock",
      zoomValue,
      frameRect,
      card,
      markerCount: markers.length,
      buildingMarkerCount: buildings.length,
      selectedMarkerId: selected ? (selected.dataset.markerId || null) : null,
      sizeToggleVisible: visible(panel.querySelector(".rn-pc-cm-size-toggle")),
    };
  }).catch(() => null);
}

/** 读取单个建筑标记的可点击性状态（可见/隐藏/遮挡/是否在视口内）。 */
export async function readMarkerState(page, markerId) {
  return page.evaluate((id) => {
    const panel = document.querySelector('#ui .panel[data-panel="map"]');
    if (!panel) return { exists: false, ok: false, reason: "map-panel-missing" };
    const frame = panel.querySelector(".rn-pc-cm-frame");
    let btn = null;
    for (const b of panel.querySelectorAll("button.rn-pc-cm-marker")) {
      if (b.dataset.markerId === id) { btn = b; break; }
    }
    if (!btn) return { exists: false, ok: false, reason: "marker-not-found" };
    const fr = frame ? frame.getBoundingClientRect() : { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const br = btn.getBoundingClientRect();
    const cs = getComputedStyle(btn);
    const lvHidden = btn.classList.contains("is-lv-hidden");
    const decluttered = btn.classList.contains("is-decluttered");
    const onBorder = btn.classList.contains("is-on-border");
    const hiddenAttr = btn.hidden === true;
    const displayNone = cs.display === "none" || cs.visibility === "hidden";
    const visible = !hiddenAttr && !lvHidden && !decluttered && !displayNone && br.width > 1 && br.height > 1;
    const cx = br.left + br.width / 2;
    const cy = br.top + br.height / 2;
    const inView = visible && fr.width > 10 && fr.height > 10
      && cx >= fr.left + 8 && cx <= fr.right - 8 && cy >= fr.top + 8 && cy <= fr.bottom - 8;
    return {
      exists: true,
      visible,
      lvHidden,
      decluttered,
      onBorder,
      hiddenAttr,
      selected: btn.classList.contains("is-selected"),
      ariaLabel: btn.getAttribute("aria-label") || "",
      label: (btn.innerText || "").replace(/\s+/g, " ").trim(),
      rect: { left: br.left, top: br.top, width: br.width, height: br.height, cx, cy },
      frame: { left: fr.left, top: fr.top, right: fr.right, bottom: fr.bottom, width: fr.width, height: fr.height },
      inView,
      ok: visible && inView,
      reason: visible ? (inView ? null : "marker-outside-frame") : (lvHidden ? "marker-lv-hidden" : (decluttered ? "marker-decluttered" : "marker-hidden")),
    };
  }, markerId).catch(() => ({ exists: false, ok: false, reason: "eval-failed" }));
}

/** 按 M 打开地图并等建筑标记出现；键门禁走 guard.act(aliveProbe:false)。 */
export async function openMapPanel(page, { testInfo, reason = "ROW-175" } = {}) {
  const already = await readMapState(page);
  if (already?.open && already.buildingMarkerCount > 0) return { ok: true, via: "already", state: already };
  await act(page, async () => { await page.keyboard.press("m"); }, {
    testInfo, reason: `${reason}:open-map`, aliveProbe: false, allowPromptMenu: true,
  });
  const opened = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.open && s.buildingMarkerCount > 0 && s.frameRect && s.frameRect.width > 100),
    { timeoutMs: 7_000, pollMs: 200, label: `${reason}:map-open` },
  );
  if (opened.ok) return { ok: true, via: "key:m", state: opened.value };
  await page.evaluate(() => {
    try { window.__panels?.open?.("map"); } catch { /* ignore */ }
  }).catch(() => undefined);
  const fallback = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.open && s.buildingMarkerCount > 0 && s.frameRect && s.frameRect.width > 100),
    { timeoutMs: 4_000, pollMs: 200, label: `${reason}:map-open-fallback` },
  );
  if (fallback.ok) return { ok: true, via: "panels-api", state: fallback.value };
  return { ok: false, via: "failed", state: fallback.last ?? opened.last ?? already ?? null };
}

/** 快照地图偏好（停靠形态、缩放滑杆值、localStorage 原串）。 */
export async function captureMapPrefSnapshot(page) {
  const state = await readMapState(page);
  const storageRaw = await page.evaluate((key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  }, MAP_OBJECTIVES_KEY).catch(() => null);
  return {
    form: state?.form ?? null,
    docked: Boolean(state?.docked),
    zoomValue: state?.zoomValue ?? null,
    storageRaw,
  };
}

/**
 * 归一到可点击建筑的地图布局：必要时切全屏（停靠半屏可视范围过小），缩放滑杆值调到 [targetMin,targetMax]
 * （norm 0.28–0.42：保证 level-1 建筑可见且目标建筑落在视口内）。记录每次点击以便收尾逆序恢复。
 */
export async function ensureMapLayoutForCard(page, { targetMin = 280, targetMax = 420 } = {}) {
  const before = await captureMapPrefSnapshot(page);
  if (before.form === null) return { ok: false, reason: "map-not-open", before };
  let dockToggled = false;
  if (before.docked) {
    const toggle = page.locator(`${MAP_PANEL} .rn-pc-cm-size-toggle`).first();
    if (await toggle.count().catch(() => 0) && await toggle.isVisible().catch(() => false)) {
      await toggle.click({ timeout: 3_000 }).catch(() => undefined);
      dockToggled = true;
      await pollUntil(
        () => readMapState(page),
        (s) => Boolean(s && s.open && s.docked === false),
        { timeoutMs: 3_000, pollMs: 150, label: "map:fullscreen", log: false },
      );
    }
  }
  const zoomLog = [];
  const plus = page.locator(`${MAP_PANEL} .rn-pc-cm-pubgm-zoom-key`).nth(0);
  const minus = page.locator(`${MAP_PANEL} .rn-pc-cm-pubgm-zoom-key`).nth(1);
  let cur = (await readMapState(page))?.zoomValue ?? null;
  for (let i = 0; i < 12; i += 1) {
    if (!Number.isFinite(cur)) break;
    if (cur >= targetMin && cur <= targetMax) break;
    const dir = cur < targetMin ? "in" : "out";
    const btn = dir === "in" ? plus : minus;
    if (!(await btn.count().catch(() => 0))) break;
    if (await btn.isDisabled().catch(() => true)) break;
    await btn.click({ timeout: 2_500 }).catch(() => undefined);
    zoomLog.push(dir);
    const changed = await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && Number.isFinite(s.zoomValue) && s.zoomValue !== cur),
      { timeoutMs: 2_500, pollMs: 120, label: "map:zoom-step", log: false },
    );
    const next = changed.value?.zoomValue ?? (await readMapState(page))?.zoomValue ?? null;
    if (next === cur) break;
    cur = next;
  }
  // 动画防抖，不作为就绪判据（后续 ensureMarkerClickable 仍以产品标记状态轮询）
  await page.waitForTimeout(250);
  const after = await readMapState(page);
  return {
    ok: Boolean(after?.open) && Number.isFinite(cur) && cur >= targetMin && cur <= targetMax,
    before,
    after: { form: after?.form ?? null, docked: after?.docked ?? false, zoomValue: after?.zoomValue ?? cur },
    dockToggled,
    zoomLog,
  };
}

/** 真实鼠标拖拽平移地图，把目标标记拉向视口中心（起点避开 button）。 */
async function panTowardMarker(page, markerState) {
  const rect = markerState?.rect;
  const frame = markerState?.frame;
  if (!rect || !frame) return { ok: false, reason: "no-geometry" };
  const start = await page.evaluate((cfg) => {
    const panel = document.querySelector('#ui .panel[data-panel="map"]');
    const frameEl = panel ? panel.querySelector(".rn-pc-cm-frame") : null;
    if (!frameEl) return null;
    const fr = frameEl.getBoundingClientRect();
    const fracs = [[0.25, 0.3], [0.75, 0.3], [0.25, 0.75], [0.75, 0.75], [0.5, 0.22], [0.5, 0.78], [0.2, 0.5], [0.8, 0.5]];
    for (const f of fracs) {
      const x = fr.left + fr.width * f[0];
      const y = fr.top + fr.height * f[1];
      const el = document.elementFromPoint(x, y);
      if (!el) continue;
      if (el.closest && el.closest("button")) continue;
      return { x, y, frame: { left: fr.left, top: fr.top, right: fr.right, bottom: fr.bottom, width: fr.width, height: fr.height } };
    }
    return null;
  }, { markerId: markerState?.markerId ?? "" }).catch(() => null);
  if (!start) return { ok: false, reason: "no-drag-point" };
  const fcx = start.frame.left + start.frame.width / 2;
  const fcy = start.frame.top + start.frame.height / 2;
  let dx = fcx - rect.cx;
  let dy = fcy - rect.cy;
  const maxStep = Math.min(280, Math.max(60, Math.min(start.frame.width, start.frame.height) * 0.35));
  const mag = Math.hypot(dx, dy);
  if (mag < 4) return { ok: true, moved: 0 };
  const scale = Math.min(1, maxStep / mag);
  dx *= scale;
  dy *= scale;
  let tx = start.x + dx;
  let ty = start.y + dy;
  const pad = 16;
  tx = Math.max(start.frame.left + pad, Math.min(start.frame.right - pad, tx));
  ty = Math.max(start.frame.top + pad, Math.min(start.frame.bottom - pad, ty));
  await page.mouse.move(start.x, start.y).catch(() => undefined);
  await page.mouse.down().catch(() => undefined);
  for (let i = 1; i <= 4; i += 1) {
    await page.mouse.move(start.x + ((tx - start.x) * i) / 4, start.y + ((ty - start.y) * i) / 4).catch(() => undefined);
    await page.waitForTimeout(30);
  }
  await page.mouse.up().catch(() => undefined);
  return { ok: true, from: { x: start.x, y: start.y }, to: { x: tx, y: ty }, dx: tx - start.x, dy: ty - start.y };
}

/** 点一次缩放键并等待滑杆值变化（产品状态驱动，不固定 sleep）。 */
async function stepZoomOnce(page, dir) {
  const before = (await readMapState(page))?.zoomValue ?? null;
  if (!Number.isFinite(before)) return { ok: false, reason: "zoom-value-unavailable", before, after: null };
  const btn = page.locator(`${MAP_PANEL} .rn-pc-cm-pubgm-zoom-key`).nth(dir === "in" ? 0 : 1);
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: "zoom-button-missing", before, after: before };
  if (await btn.isDisabled().catch(() => true)) return { ok: false, reason: "zoom-button-disabled", before, after: before };
  await btn.click({ timeout: 2_500 }).catch(() => undefined);
  const changed = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && Number.isFinite(s.zoomValue) && s.zoomValue !== before),
    { timeoutMs: 2_000, pollMs: 100, label: `map:zoom:${dir}`, log: false },
  );
  const after = changed.value?.zoomValue ?? (await readMapState(page))?.zoomValue ?? before;
  return { ok: changed.ok && after !== before, before, after };
}

/** 确保目标建筑标记可点击（隐藏→缩放兜底；遮挡/视口外→拖拽平移）；返回最终标记状态。 */
export async function ensureMarkerClickable(page, markerId, { maxPans = 4 } = {}) {
  const pans = [];
  let state = await readMarkerState(page, markerId);
  for (let i = 0; i <= maxPans; i += 1) {
    if (state?.ok) return { ok: true, state, pans };
    if (!state?.exists) return { ok: false, reason: "marker-not-found", state, pans };
    if (state.hiddenAttr || (state.exists && !state.visible && !state.lvHidden && !state.decluttered)) {
      return { ok: false, reason: state.reason ?? "marker-hidden-attr", state, pans };
    }
    if (state.lvHidden || state.decluttered) {
      // 等级隐藏/去拥挤（declutter）都靠放大（+）恢复；+ 到顶禁用才退回 −。
      let stepped = await stepZoomOnce(page, "in");
      if (!stepped.ok) stepped = await stepZoomOnce(page, "out");
      if (!stepped.ok) return { ok: false, reason: state.lvHidden ? "marker-lv-hidden" : "marker-decluttered", state, pans };
      state = await readMarkerState(page, markerId);
      continue;
    }
    const prevCx = state.rect?.cx ?? null;
    const prevCy = state.rect?.cy ?? null;
    const panned = await panTowardMarker(page, state);
    pans.push(panned);
    const moved = await pollUntil(
      () => readMarkerState(page, markerId),
      (s) => Boolean(
        s && (s.ok || !s.exists
          || Math.abs((s.rect?.cx ?? 0) - (prevCx ?? 0)) > 2
          || Math.abs((s.rect?.cy ?? 0) - (prevCy ?? 0)) > 2),
      ),
      { timeoutMs: 900, pollMs: 120, label: `marker:pan:${markerId}`, log: false },
    );
    state = moved.value ?? await readMarkerState(page, markerId);
    if (!panned.ok && !state.ok) return { ok: false, reason: state.reason ?? "pan-failed", state, pans };
  }
  return { ok: Boolean(state?.ok), reason: state?.ok ? null : (state?.reason ?? "marker-not-clickable"), state, pans };
}

/** 点击建筑标记并等待信息卡出现（选中该 marker + 卡片可见 + 标题非空）。 */
export async function clickBuildingMarker(page, markerId, { timeoutMs = 4_500 } = {}) {
  const markerBefore = await readMarkerState(page, markerId);
  const loc = page.locator(`${MAP_PANEL} button.rn-pc-cm-marker[data-marker-id="${markerId}"]`).first();
  let via = "click";
  let clicked = false;
  for (let attempt = 0; attempt < 2 && !clicked; attempt += 1) {
    if (attempt === 0) {
      clicked = await loc.click({ timeout: 3_500 }).then(() => true, () => false);
      if (!clicked) via = "click-force";
    } else {
      clicked = await loc.click({ force: true, timeout: 2_500 }).then(() => true, () => false);
      via = clicked ? "click-force" : "click-failed";
    }
    const waited = await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && s.open && s.selectedMarkerId === markerId && s.card && s.card.visible && s.card.title),
      { timeoutMs, pollMs: 120, label: `map:card:${markerId}`, log: false },
    );
    if (waited.ok) {
      const markerAfter = await readMarkerState(page, markerId);
      return { ok: true, via, markerBefore, markerAfter, card: waited.value.card, state: waited.value };
    }
  }
  const last = await readMapState(page);
  const markerAfter = await readMarkerState(page, markerId);
  return { ok: false, via, markerBefore, markerAfter, card: last?.card ?? null, state: last };
}

/** 点击信息卡关闭按钮清除选中与信息卡（真实 UI 点击；失败返回 false 由调用方尝试其它方式）。 */
export async function clearInfoCard(page) {
  const before = await readMapState(page);
  if (!before?.open || !before.card?.visible) return { ok: true, already: true };
  const closeBtn = page.locator(`${MAP_PANEL} .rn-pc-cm-info-card .rn-pc-cm-info-close`).first();
  if (!(await closeBtn.count().catch(() => 0))) return { ok: false, reason: "close-button-missing" };
  await closeBtn.click({ timeout: 3_000 }).catch(() => undefined);
  const gone = await pollUntil(
    () => readMapState(page),
    (s) => Boolean(s && s.open && s.card && s.card.visible === false),
    { timeoutMs: 3_000, pollMs: 120, label: "map:card-clear", log: false },
  );
  return { ok: gone.ok, via: "close-button" };
}

/** 恢复地图偏好：逆序点击缩放按钮回到原滑杆值、必要时切回原停靠形态、回写 localStorage 快照（面板保持打开）。 */
export async function restoreMapLayout(page, restoreInfo, snapshot) {
  const log = [];
  let st = await readMapState(page);
  if (!st?.open) return { ok: false, reason: "map-not-open", log };
  if (restoreInfo?.dockToggled && snapshot?.form && st.form !== snapshot.form) {
    const toggle = page.locator(`${MAP_PANEL} .rn-pc-cm-size-toggle`).first();
    if (await toggle.count().catch(() => 0) && await toggle.isVisible().catch(() => false)) {
      await toggle.click({ timeout: 3_000 }).catch(() => undefined);
      log.push("toggle-dock-back");
      await pollUntil(
        () => readMapState(page),
        (s) => Boolean(s && s.open && s.form === snapshot.form),
        { timeoutMs: 3_000, pollMs: 150, label: "map:dock-restore", log: false },
      );
    }
  }
  const plus = page.locator(`${MAP_PANEL} .rn-pc-cm-pubgm-zoom-key`).nth(0);
  const minus = page.locator(`${MAP_PANEL} .rn-pc-cm-pubgm-zoom-key`).nth(1);
  const steps = [...(restoreInfo?.zoomLog ?? [])].reverse();
  for (const dir of steps) {
    const btn = dir === "in" ? minus : plus;
    if (!(await btn.count().catch(() => 0)) || await btn.isDisabled().catch(() => true)) continue;
    const before = (await readMapState(page))?.zoomValue ?? null;
    await btn.click({ timeout: 2_500 }).catch(() => undefined);
    log.push(dir === "in" ? "zoom-out" : "zoom-in");
    await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && Number.isFinite(s.zoomValue) && s.zoomValue !== before),
      { timeoutMs: 2_500, pollMs: 120, label: "map:zoom-restore-step", log: false },
    );
  }
  st = await readMapState(page);
  const wantZoom = snapshot?.zoomValue;
  if (Number.isFinite(wantZoom) && st?.zoomValue !== wantZoom) {
    const applied = await page.locator(`${MAP_PANEL} input.rn-pc-cm-pubgm-zoom-range`).first().evaluate((el, cfg) => {
      el.value = String(cfg.value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return { value: el.value };
    }, { value: Math.round(wantZoom) }).catch(() => null);
    if (applied) log.push("range-input-fallback");
    await pollUntil(
      () => readMapState(page),
      (s) => Boolean(s && s.zoomValue === wantZoom),
      { timeoutMs: 2_500, pollMs: 150, label: "map:zoom-restore-range", log: false },
    );
    st = await readMapState(page);
  }
  if (snapshot?.storageRaw === null || snapshot?.storageRaw === undefined) {
    await page.evaluate((key) => { try { localStorage.removeItem(key); } catch { /* ignore */ } }, MAP_OBJECTIVES_KEY).catch(() => undefined);
  } else {
    await page.evaluate((cfg) => { try { localStorage.setItem(cfg.key, cfg.raw); } catch { /* ignore */ } }, { key: MAP_OBJECTIVES_KEY, raw: snapshot.storageRaw }).catch(() => undefined);
  }
  const storageAfter = await page.evaluate((key) => {
    try { return localStorage.getItem(key); } catch { return null; }
  }, MAP_OBJECTIVES_KEY).catch(() => null);
  const storageOk = (snapshot?.storageRaw === null || snapshot?.storageRaw === undefined)
    ? storageAfter === null
    : storageAfter === snapshot.storageRaw;
  return {
    ok: Boolean(st?.open) && (snapshot?.form === null || snapshot?.form === undefined || st?.form === snapshot.form),
    form: st?.form ?? null,
    zoomValue: st?.zoomValue ?? null,
    wantForm: snapshot?.form ?? null,
    wantZoom: wantZoom ?? null,
    storageOk,
    log,
  };
}

/** 关闭地图面板与信息卡（Escape 最多 3 次；失败用面板 API 兜底；顺带收回 esc-menu）。 */
export async function closeMapPanel(page, { timeoutMs = 2_500 } = {}) {
  for (let i = 0; i < 3; i += 1) {
    const st = await readMapState(page);
    if (!st?.open) return true;
    await page.keyboard.press("Escape").catch(() => undefined);
    const gone = await pollUntil(() => readMapState(page), (s) => Boolean(s && s.open === false), {
      timeoutMs: 900, pollMs: 150, label: `map:close:${i}`, log: false,
    });
    if (gone.ok) break;
  }
  let st = await readMapState(page);
  if (st?.open) {
    await page.evaluate(() => {
      try { window.__panels?.close?.("map"); } catch { /* ignore */ }
    }).catch(() => undefined);
    await pollUntil(() => readMapState(page), (s) => Boolean(s && s.open === false), {
      timeoutMs, pollMs: 150, label: "map:close:api", log: false,
    });
  }
  const escOpen = await page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    return visible(document.querySelector('#ui .panel[data-panel="escMenu"]'))
      || visible(document.querySelector(".rn-pc-esc-menu-view"))
      || visible(document.querySelector(".esc-menu"));
  }).catch(() => false);
  if (escOpen) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await pollUntil(() => page.evaluate(() => {
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width <= 2 || r.height <= 2) return false;
        const cs = getComputedStyle(el);
        return cs.display !== "none" && cs.visibility !== "hidden";
      };
      return visible(document.querySelector('#ui .panel[data-panel="escMenu"]'))
        || visible(document.querySelector(".rn-pc-esc-menu-view"))
        || visible(document.querySelector(".esc-menu"));
    }).catch(() => false), (open) => open === false, { timeoutMs: 1_200, pollMs: 150, label: "map:close:escMenu", log: false });
  }
  st = await readMapState(page);
  return Boolean(st && st.open === false);
}

/** 若身份为 police（源码会清空建筑 rewards），用 GM 切 civilian 作 setup（记录）；返回 before 供 finally 恢复。 */
export async function ensureCivilianForMap(page, { timeoutMs = 12_000 } = {}) {
  const before = await readMaskState(page);
  if (!before) return { ok: false, changed: false, before: null, reason: "mask-state-unavailable" };
  if (before.identity !== "police") return { ok: true, changed: false, before, after: before };
  const gm = await gmIdentity(page, "civilian");
  const waited = await pollUntil(
    () => readMaskState(page),
    (s) => Boolean(s && s.identity === "civilian"),
    { timeoutMs, pollMs: 250, label: "map:identity-civilian", log: false },
  );
  return { ok: waited.ok, changed: true, before, after: waited.value ?? await readMaskState(page), gm };
}

/** 恢复身份到进入时值（仅当 ensureCivilianForMap 改过；否则 already）。 */
export async function restoreMapIdentity(page, beforeIdentity) {
  const target = beforeIdentity || "civilian";
  return restoreIdentity(page, target);
}
