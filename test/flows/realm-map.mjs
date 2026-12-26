/**
 * realm-map：全局地图（州地图）只读状态与交互助手（ROW-179/180，DEV-B01-13/14 共用）。
 *
 * 产品锚点（D:\codes\redname）：
 * - 视图根 `[data-rn-component="realm-map-view"]`（ui-components/web/navigation/realm-map-view/index.ts:198-200）；
 *   层 `.rn-pc-rm-layer`（always/overview/detail 三层；markers.ts:252-255,288-307）。
 * - 标记：`.rn-pc-rm-sector`（分区，overview 层）、`.rn-pc-rm-pin`（目的地）、`.rn-pc-rm-cell`（据点格，detail 层，
 *   `is-mine|is-owned|is-unowned`，`aria-pressed`；markers.ts:135-180）、`.rn-pc-rm-facility[data-facility]`（always 层）。
 * - 信息卡 `.rn-pc-rm-info`（标题/ownerTags/购买据点/进入按钮/禁用原因；cards.ts:72-120,257-320；
 *   map.ts:1420-1545）、设施卡 `.rn-pc-rm-site-card`（sideCards.ts:39-53）、快捷卡 `.rn-pc-rm-card`（cards.ts:39-70）。
 * - 缩放条 `.rn-pc-rm-zoom-track[role="slider"][aria-label="缩放"]`（aria-valuemin 0 / max 100 / now；zoomBar.ts:11-92）。
 * - 悬停轮廓 `.rn-pc-rm-hover-svg` 两个 path：path[0]=region（湾区轮廓）、path[1]=cell（地块描边）
 *   （ui/realmHover.ts:8-16,20-21,43-48,112-114：stroke-width=4，命中 cell 时 region opacity=0.55 否则 1）。
 * - 输入绕过 guard.act：flows/input.mjs:105-110,150-152 把 loc=null 的州地图判为 stateMap blocked；本 WI 的被测对象
 *   就是全局地图 UI，故在 waitForReady(realm)+waitPendingClear+root 可见后直接发真实 page.mouse/keyboard 输入。
 * - 场景恢复统一 travel.go（flows/travel.mjs travelGo，服务端交接，不写死坐标）。
 */
import { pollUntil } from "./poll.mjs";
import { waitPendingClear } from "./pending.mjs";
import { travelGo } from "./travel.mjs";
import { closePanelSafe, leaveToRealmMap, readWorldState } from "./b01-dev-b01-11.mjs";

/** 源码 FACILITY_BENEFITS（ui/panels/map.ts:1269-1273；设施收益文本断言真源）。 */
export const FACILITY_BENEFITS_SOURCE = Object.freeze({
  farm: "额外收成概率 +50%",
  lab: "芯片车间生产速度 +20%",
  arms: "武器购买折扣 15%",
  gear: "装备购买折扣 10%",
  bunker: "基地建筑防御 +3",
  exchange: "提高珠宝箱贴标换封条收益",
  checkpoint: "据点外围设有检查站",
});

/** 读取全局地图完整只读状态（DOM 语义 + 悬停 svg 属性 + 缩放条 aria）。 */
export async function readRealmMapState(page) {
  return page.evaluate(() => {
    const vis = (e) => Boolean(e && e.getClientRects().length > 0 && !e.hidden);
    const tx = (e) => (e?.innerText || e?.textContent || "").replace(/\s+/g, " ").trim();
    const rnd = (v) => Math.round(v * 10) / 10;
    const rect = (e) => {
      const r = e?.getBoundingClientRect?.();
      if (!r) return null;
      return {
        x: rnd(r.x), y: rnd(r.y), w: rnd(r.width), h: rnd(r.height),
        right: rnd(r.right), bottom: rnd(r.bottom),
        cx: rnd(r.x + r.width / 2), cy: rnd(r.y + r.height / 2),
      };
    };
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const rootVis = vis(root);
    const layer = root?.querySelector(".rn-pc-rm-layer") ?? null;
    const layerRect = rect(layer);
    const overview = root?.querySelector(".rn-pc-rm-overview-layer") ?? null;
    const detail = root?.querySelector(".rn-pc-rm-detail-layer") ?? null;
    const always = root?.querySelector(".rn-pc-rm-always-layer") ?? null;
    const topAt = (r) => {
      if (!r) return null;
      if (r.cx < 0 || r.cy < 0 || r.cx > window.innerWidth || r.cy > window.innerHeight) return null;
      return document.elementFromPoint(r.cx, r.cy);
    };
    const hitSelf = (el, top) => Boolean(top && (top === el || el.contains(top)));
    const hiddenOf = (el) => Boolean(el.hidden) || !vis(el);
    const sectors = [...(root?.querySelectorAll(".rn-pc-rm-sector") ?? [])].map((el, index) => {
      const r = rect(el);
      const top = topAt(r);
      return {
        index,
        name: tx(el.querySelector(".rn-pc-rm-sector-name")),
        sub: tx(el.querySelector(".rn-pc-rm-sector-sub")),
        pressed: el.getAttribute("aria-pressed") === "true",
        hidden: hiddenOf(el),
        rect: r,
        topmost: hitSelf(el, top),
        hitClass: String(top?.className ?? "").slice(0, 48),
      };
    });
    const pins = [...(root?.querySelectorAll(".rn-pc-rm-pin") ?? [])].map((el, index) => {
      const r = rect(el);
      const top = topAt(r);
      return {
        index,
        name: el.getAttribute("aria-label") || el.getAttribute("title") || "",
        kind: el.dataset.kind || "",
        pressed: el.getAttribute("aria-pressed") === "true",
        hidden: hiddenOf(el),
        rect: r,
        topmost: hitSelf(el, top),
      };
    });
    const cells = [...(root?.querySelectorAll(".rn-pc-rm-cell") ?? [])].map((el, index) => {
      const r = rect(el);
      const top = topAt(r);
      const cls = String(el.className || "");
      const status = cls.includes("is-unowned") ? "unowned" : cls.includes("is-mine") ? "mine" : cls.includes("is-owned") ? "owned" : "unknown";
      return {
        index,
        ariaLabel: el.getAttribute("aria-label") || "",
        titleAttr: el.getAttribute("title") || "",
        pressed: el.getAttribute("aria-pressed") === "true",
        status,
        benefits: cls.includes("is-benefits"),
        hidden: hiddenOf(el),
        rect: r,
        topmost: hitSelf(el, top),
        hitClass: String(top?.className ?? "").slice(0, 48),
      };
    });
    const facilities = [...(root?.querySelectorAll(".rn-pc-rm-facility") ?? [])].map((el, index) => {
      const r = rect(el);
      const top = topAt(r);
      return {
        index,
        id: el.dataset.facility || "",
        ariaLabel: el.getAttribute("aria-label") || "",
        titleAttr: el.getAttribute("title") || "",
        pressed: el.getAttribute("aria-pressed") === "true",
        hidden: hiddenOf(el),
        rect: r,
        topmost: hitSelf(el, top),
        hitClass: String(top?.className ?? "").slice(0, 48),
      };
    });
    const shortcuts = [...(root?.querySelectorAll(".rn-pc-rm-card") ?? [])].map((el, index) => {
      const reasonEl = el.querySelector(".rn-pc-rm-card-reason");
      const r = rect(el);
      const top = topAt(r);
      const cls = String(el.className || "");
      return {
        index,
        label: tx(el.querySelector(".rn-pc-rm-card-label")),
        reason: tx(reasonEl),
        reasonVisible: Boolean(reasonEl && !reasonEl.hidden && vis(reasonEl)),
        unavailable: cls.includes("is-unavailable"),
        active: cls.includes("is-active"),
        disabled: Boolean(el.disabled),
        titleAttr: el.getAttribute("title") || "",
        hidden: hiddenOf(el),
        rect: r,
        topmost: hitSelf(el, top),
      };
    });
    const zoomTrack = root?.querySelector('.rn-pc-rm-zoom-track[role="slider"]') ?? null;
    const zoomBtns = [...(root?.querySelectorAll(".rn-pc-rm-zoom-btn") ?? [])];
    const zoomRoot = root?.querySelector(".rn-pc-rm-zoom") ?? null;
    const zoomValRaw = zoomTrack?.getAttribute("aria-valuenow");
    const zoomVal = zoomValRaw !== null && zoomValRaw !== undefined && zoomValRaw !== "" ? Number(zoomValRaw) : null;
    const infoEl = root?.querySelector(".rn-pc-rm-info") ?? null;
    const ownerTagsEl = infoEl?.querySelector(".rn-pc-rm-owner-tags") ?? null;
    const enterBtns = [...(infoEl?.querySelectorAll(".rn-pc-rm-enter") ?? [])];
    const buyBtn = enterBtns[0] ?? null;
    const enterBtn = enterBtns[1] ?? null;
    const enterReasonEl = infoEl?.querySelector(".rn-pc-rm-enter-reason") ?? null;
    const descEl = infoEl?.querySelector(".rn-pc-rm-info-desc") ?? null;
    const benefitEl = infoEl?.querySelector(".rn-pc-rm-benefit") ?? null;
    const infoCard = {
      visible: vis(infoEl),
      title: tx(infoEl?.querySelector(".rn-pc-rm-info-title")),
      level: tx(infoEl?.querySelector(".rn-pc-rm-lv")),
      capacity: tx(infoEl?.querySelector(".rn-pc-rm-capacity")),
      ownerTagsVisible: Boolean(ownerTagsEl && !ownerTagsEl.hidden && vis(ownerTagsEl)),
      ownerTags: [...(ownerTagsEl?.querySelectorAll(".rn-pc-rm-owner-tag") ?? [])].map((t) => ({
        text: tx(t), owned: String(t.className || "").includes("is-owned"),
      })),
      desc: tx(descEl),
      descVisible: Boolean(descEl && !descEl.hidden && vis(descEl)),
      benefit: tx(benefitEl),
      benefitVisible: Boolean(benefitEl && !benefitEl.hidden && vis(benefitEl)),
      buyVisible: Boolean(buyBtn && !buyBtn.hidden && vis(buyBtn)),
      buyLabel: tx(buyBtn),
      enterVisible: Boolean(enterBtn && !enterBtn.hidden && vis(enterBtn)),
      enterLabel: tx(enterBtn),
      enterDisabled: Boolean(enterBtn?.disabled),
      enterReason: tx(enterReasonEl),
      enterReasonVisible: Boolean(enterReasonEl && !enterReasonEl.hidden && vis(enterReasonEl)),
      closeLabel: infoEl?.querySelector(".rn-pc-rm-info-close")?.getAttribute("aria-label") || "",
    };
    const siteEl = root?.querySelector(".rn-pc-rm-site-card") ?? null;
    const siteCard = {
      visible: vis(siteEl),
      title: tx(siteEl?.querySelector(".rn-pc-rm-site-title")),
      desc: tx(siteEl?.querySelector(".rn-pc-rm-site-desc")),
      benefit: tx(siteEl?.querySelector(".rn-pc-rm-site-benefit")),
    };
    const hoverSvg = root?.querySelector(".rn-pc-rm-hover-svg") ?? null;
    const hoverPaths = [...(hoverSvg?.querySelectorAll("path") ?? [])];
    const hoverPathInfo = (p) => {
      if (!p) return null;
      const d = p.getAttribute("d") || "";
      return { dLen: d.length, opacity: p.getAttribute("opacity"), strokeWidth: p.getAttribute("stroke-width") };
    };
    const hover = {
      present: Boolean(hoverSvg),
      count: hoverPaths.length,
      region: hoverPathInfo(hoverPaths[0]),
      cell: hoverPathInfo(hoverPaths[1]),
    };
    const g = window.__game?.link?.g ?? window.__game;
    const settlements = Array.isArray(g?.s?.sys?.world?.settlements) ? g.s.sys.world.settlements : [];
    const visibleCells = cells.filter((c) => !c.hidden);
    const visibleFacilities = facilities.filter((f) => !f.hidden);
    const visibleSectors = sectors.filter((s) => !s.hidden);
    return {
      locId: g?.loc?.def?.id ?? null,
      rootVis,
      panelMap: Boolean([...document.querySelectorAll("#ui .panel[data-panel]")].some((e) => e.dataset.panel === "map" && vis(e))),
      layerRect,
      layers: {
        overviewHidden: Boolean(overview?.hidden),
        detailHidden: Boolean(detail?.hidden),
        alwaysHidden: Boolean(always?.hidden),
        overviewVis: vis(overview),
        detailVis: vis(detail),
        alwaysVis: vis(always),
      },
      zoom: {
        present: Boolean(zoomTrack),
        value: zoomVal,
        min: zoomTrack ? zoomTrack.getAttribute("aria-valuemin") : null,
        max: zoomTrack ? zoomTrack.getAttribute("aria-valuemax") : null,
        label: zoomTrack?.getAttribute("aria-label") || "",
        role: zoomTrack?.getAttribute("role") || "",
        zoomRootRect: rect(zoomRoot),
        trackRect: rect(zoomTrack),
        outLabel: zoomBtns[0]?.getAttribute("aria-label") || "",
        inLabel: zoomBtns[1]?.getAttribute("aria-label") || "",
        outDisabled: Boolean(zoomBtns[0]?.disabled),
        inDisabled: Boolean(zoomBtns[1]?.disabled),
      },
      sectors,
      pins,
      cells,
      facilities,
      shortcuts,
      infoCard,
      siteCard,
      hover,
      selection: {
        pressedCellLabels: cells.filter((c) => c.pressed).map((c) => c.ariaLabel),
        pressedSectorNames: sectors.filter((s) => s.pressed).map((s) => s.name),
        pressedPinNames: pins.filter((p) => p.pressed).map((p) => p.name),
        pressedFacilityIds: facilities.filter((f) => f.pressed).map((f) => f.id),
        infoVisible: infoCard.visible,
        infoTitle: infoCard.title,
        siteVisible: siteCard.visible,
        siteTitle: siteCard.title,
      },
      counts: {
        sectors: sectors.length,
        visibleSectors: visibleSectors.length,
        pins: pins.length,
        cells: cells.length,
        visibleCells: visibleCells.length,
        unownedCells: cells.filter((c) => c.status === "unowned").length,
        unownedVisibleCells: visibleCells.filter((c) => c.status === "unowned").length,
        facilities: facilities.length,
        visibleFacilities: visibleFacilities.length,
        settlements: settlements.length,
        unownedSettlements: settlements.filter((s) => s && !s.owner).length,
      },
    };
  }).catch(() => null);
}

/** 读取悬停 svg 两个 path 的 d 长度 / opacity / stroke-width（RealmHover 每帧更新）。 */
export async function readRealmHover(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const svg = root?.querySelector(".rn-pc-rm-hover-svg") ?? null;
    const paths = [...(svg?.querySelectorAll("path") ?? [])];
    const one = (p) => {
      if (!p) return null;
      const d = p.getAttribute("d") || "";
      return { dLen: d.length, opacity: p.getAttribute("opacity"), strokeWidth: p.getAttribute("stroke-width") };
    };
    return {
      present: Boolean(svg),
      count: paths.length,
      region: one(paths[0]),
      cell: one(paths[1]),
    };
  }).catch(() => null);
}

/** 轻量读取缩放条 aria 值（poll 用）。 */
export async function readRealmZoom(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const track = root?.querySelector('.rn-pc-rm-zoom-track[role="slider"]') ?? null;
    const raw = track?.getAttribute("aria-valuenow");
    return {
      present: Boolean(track),
      value: raw !== null && raw !== undefined && raw !== "" ? Number(raw) : null,
      min: track?.getAttribute("aria-valuemin") ?? null,
      max: track?.getAttribute("aria-valuemax") ?? null,
      label: track?.getAttribute("aria-label") ?? "",
      focused: Boolean(track && document.activeElement === track),
    };
  }).catch(() => null);
}

/** DOM 聚焦缩放条（不点击改变值；zoomBar.ts:56 keydown 监听）。 */
export async function focusRealmZoomTrack(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const track = root?.querySelector('.rn-pc-rm-zoom-track[role="slider"]') ?? null;
    if (!track) return { ok: false, reason: "no-zoom-track" };
    try { track.focus({ preventScroll: true }); } catch { try { track.focus(); } catch { /* ignore */ } }
    return {
      ok: document.activeElement === track,
      activeTag: document.activeElement?.tagName ?? null,
      activeClass: String(document.activeElement?.className ?? "").slice(0, 60),
    };
  }).catch(() => ({ ok: false, reason: "eval-error" }));
}

/** 真实按键（全局地图不用 guard.act，见文件头）。 */
export async function pressRealmKey(page, key) {
  await page.keyboard.press(key);
  return true;
}

/** 轮询缩放条 aria 值满足条件（默认 6s）；返回最终读数。 */
export async function waitRealmZoom(page, predicate, { timeoutMs = 6_000, pollMs = 120, label = "realm-zoom" } = {}) {
  const hit = await pollUntil(() => readRealmZoom(page), (z) => Boolean(z && z.present && predicate(Number(z.value), z)), {
    timeoutMs, pollMs, label, log: false,
  });
  const state = hit.value ?? (await readRealmZoom(page));
  return { ok: Boolean(hit.ok), state, value: state?.value ?? null };
}

/** 聚焦缩放条 + 按方向键/Home/End，并等待 aria 值到目标（返回前后值）。 */
export async function trackKeyZoom(page, key, expectedValue, { timeoutMs = 6_000 } = {}) {
  const before = await readRealmZoom(page);
  const focused = await focusRealmZoomTrack(page);
  if (!focused.ok) return { ok: false, reason: `focus:${focused.reason ?? focused.activeTag ?? "failed"}`, before, focused };
  await pressRealmKey(page, key);
  const hit = await waitRealmZoom(page, (v) => v === expectedValue, { timeoutMs, label: `realm-zoom-${key}` });
  return { ok: hit.ok, key, before: before?.value ?? null, after: hit.value, state: hit.state, focused };
}

/** 在缩放条/图层区域发真实滚轮（州地图不走 guard）；deltaY<0 放大，>0 缩小（realm-map-view/index.ts:229-236）。 */
export async function wheelRealmZoom(page, { direction = "in", wheels = 2, target = "zoom" } = {}) {
  const st = await readRealmMapState(page);
  const r = target === "layer" ? st?.layerRect : st?.zoom?.zoomRootRect;
  if (!r) return { ok: false, reason: "no-target-rect", state: st };
  const x = Math.round(r.cx);
  const y = Math.round(r.cy);
  const deltaY = direction === "in" ? -120 : 120;
  await page.mouse.move(x, y);
  for (let i = 0; i < wheels; i += 1) {
    await page.mouse.wheel(0, deltaY);
    await page.waitForTimeout(90);
  }
  return { ok: true, point: { x, y }, wheels, direction };
}

/** 相机稳定采样签名（可见 marker transform + 缩放条 aria 值；DOM 观测，不读产品内部时钟）。 */
export async function readCameraSignature(page) {
  return page.evaluate(() => {
    const root = document.querySelector('[data-rn-component="realm-map-view"]');
    const layer = root?.querySelector(".rn-pc-rm-layer") ?? null;
    if (!layer) return { key: "", count: 0 };
    const els = [...layer.querySelectorAll("button")].filter((b) => !b.hidden && b.getClientRects().length > 0);
    const parts = els.map((b) => `${String(b.className || "").replace(/\s+/g, ".")}:${b.style.transform || ""}`);
    const track = root.querySelector('.rn-pc-rm-zoom-track[role="slider"]');
    const aria = track ? track.getAttribute("aria-valuenow") : "";
    return { key: `aria=${aria}|${parts.join("|")}`, count: els.length };
  }).catch(() => ({ key: "", count: 0 }));
}

/** 轮询相机稳定（可见 marker transform 串连续 stableSamples 次相同，间隔 intervalMs）。 */
export async function waitCameraStable(page, { stableSamples = 2, intervalMs = 250, timeoutMs = 9_000, minMarkers = 1 } = {}) {
  const t0 = Date.now();
  let samples = 0;
  let stable = 0;
  let last = "";
  let lastCount = 0;
  while (Date.now() - t0 < timeoutMs) {
    const sig = await readCameraSignature(page);
    samples += 1;
    lastCount = sig?.count ?? 0;
    const key = sig?.key ?? "";
    if (lastCount >= minMarkers && key && key === last) stable += 1;
    else stable = lastCount >= minMarkers && key ? 1 : 0;
    last = key;
    if (stable >= stableSamples) return { ok: true, samples, stableCount: stable, markerCount: lastCount, key };
    await page.waitForTimeout(intervalMs);
  }
  return { ok: false, samples, stableCount: stable, markerCount: lastCount, key: last, reason: "camera-not-stable" };
}

/** 进入全局地图（复用 flow 11 leaveToRealmMap：leaveScene → ?resume&realm&epoch → waitForReady(realm)）。 */
export async function enterRealmMap(page, { testInfo = null } = {}) {
  const res = await leaveToRealmMap(page, { testInfo });
  if (!res.ok) return { ok: false, reason: res.reason ?? "enter-realm-failed", detail: res };
  const hit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.rootVis && s?.panelMap && s?.zoom?.present), {
    timeoutMs: 10_000, pollMs: 200, label: "realm-map-dom-ready", log: false,
  });
  const state = hit.value ?? (await readRealmMapState(page));
  if (!hit.ok) return { ok: false, reason: "realm-dom-not-ready", state, detail: res };
  return { ok: true, enter: res, state };
}

/** 退出全局地图并 travel.go 回指定场景（默认 motel，服务端交接）。 */
export async function restoreRealmToScene(page, { destId = "motel", testInfo = null } = {}) {
  await closePanelSafe(page, "map").catch(() => ({ ok: false }));
  const st0 = await readWorldState(page);
  if (st0?.locId) return { ok: true, already: true, locId: st0.locId };
  const tg = await travelGo(page, destId, { timeoutMs: 120_000, pollMs: 400 });
  if (!tg.ok) return { ok: false, reason: `travel:${tg.reason ?? "failed"}`, travel: tg };
  const hit = await pollUntil(() => readWorldState(page), (s) => s?.locId === destId, {
    timeoutMs: 30_000, pollMs: 300, label: `realm-restore-${destId}`, log: false,
  });
  if (hit.ok) await waitPendingClear(page, { testInfo, reason: `realm-restore-${destId}` }).catch(() => undefined);
  return { ok: Boolean(hit.ok), locId: hit.value?.locId ?? null, travel: tg, reason: hit.ok ? null : "scene-not-restored" };
}

/** 在全局地图坐标点真实鼠标点击（不经过 guard.act：州地图会被 stateMap 拦截）。 */
export async function clickRealmPoint(page, x, y) {
  await page.mouse.click(Math.round(x), Math.round(y));
  return { ok: true, x: Math.round(x), y: Math.round(y) };
}

/** 选择框内可见且 topmost 的 marker（纯函数，消费 readRealmMapState 结果）。 */
export function pickCleanMarker(state, kind, { exclude = [], requireTopmost = true, filter = null } = {}) {
  const list = state?.[kind] ?? [];
  return list.filter((m) => m && m.rect && !m.hidden && (!requireTopmost || m.topmost)
    && !exclude.includes(kind === "cells" ? m.ariaLabel : (kind === "sectors" ? m.name : kind === "facilities" ? m.id : m.name))
    && (!filter || filter(m))).sort((a, b) => {
    const la = Math.hypot(a.rect.cx - (state.layerRect?.cx ?? a.rect.cx), a.rect.cy - (state.layerRect?.cy ?? a.rect.cy));
    const lb = Math.hypot(b.rect.cx - (state.layerRect?.cx ?? b.rect.cx), b.rect.cy - (state.layerRect?.cy ?? b.rect.cy));
    return la - lb;
  })[0] ?? null;
}

/** 选择状态里可用于悬停采样/点击的点位（可见 marker 中心 + 图层内空白点）。 */
export function pickLayerPoints(state, { maxPoints = 8, blankCount = 2 } = {}) {
  const points = [];
  const seen = new Set();
  const push = (tag, x, y) => {
    const k = `${Math.round(x)},${Math.round(y)}`;
    if (seen.has(k)) return;
    seen.add(k);
    points.push({ tag, x: Math.round(x), y: Math.round(y) });
  };
  for (const kind of ["sectors", "cells", "pins", "facilities"]) {
    for (const m of state?.[kind] ?? []) {
      if (points.length >= maxPoints) break;
      if (m.hidden || !m.rect) continue;
      push(kind, m.rect.cx, m.rect.cy);
    }
  }
  const lr = state?.layerRect;
  if (lr) {
    const spots = [
      [0.28, 0.28], [0.72, 0.3], [0.3, 0.72], [0.7, 0.72], [0.5, 0.2], [0.2, 0.5],
    ];
    for (let i = 0; i < Math.min(blankCount, spots.length); i += 1) {
      push("blank", lr.x + lr.w * spots[i][0], lr.y + lr.h * spots[i][1]);
    }
  }
  return points;
}
