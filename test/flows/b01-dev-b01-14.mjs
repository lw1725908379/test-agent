/**
 * b01-dev-b01-14：ROW-180（RN-1127-0392）地块描边与湾区轮廓透明度变化助手（DEV-B01-14 独占）。
 *
 * 产品事实（D:\codes\redname）：
 * - RealmHover（ui/realmHover.ts:8-16,20-21）region/cell 均 outline(4)（stroke-width=4）；
 *   hover.update（:95-115）：region 命中湾区轮廓 → region opacity 默认 "1"；命中 cell 时 region opacity="0.55"，
 *   且仅当 realmCellHoverEnabled(zoomLevel, viewDistance)（ui/realmGeometry.ts:61-63：goalZoom≈1 且实际 distance≤minDistance*1.001）
 *   才绘制 cell 描边（cellEdges=outlines[i]）。
 * - 因此「地块描边」必须在最大缩放（End / aria=100）且镜头实际收敛到 minDistance 后悬停地块中心才会出现；
 *   本 flow 先验证总览态 region opacity=1（无 cell），再进入分区并缩放到最大悬停 cell，记录 opacity 0.55 / stroke-width 4。
 */
import { pollUntil } from "./poll.mjs";
import {
  readRealmMapState, readRealmHover, readRealmZoom, trackKeyZoom, waitCameraStable, clickRealmPoint,
  pickCleanMarker, wheelRealmZoom,
} from "./realm-map.mjs";

/** 总览态悬停湾区（sector 按钮中心）记录 region 轮廓（opacity=1、cell 未启用）。 */
export async function sampleOverviewRegionHover(page) {
  const state = await readRealmMapState(page);
  const sectors = (state?.sectors ?? []).filter((s) => !s.hidden && s.topmost && s.rect);
  const tried = [];
  for (const sector of sectors.slice(0, 5)) {
    const x = Math.round(sector.rect.cx);
    const y = Math.round(sector.rect.cy);
    await page.mouse.move(Math.max(1, x - 2), Math.max(1, y - 2));
    await page.mouse.move(x, y);
    const hit = await pollUntil(() => readRealmHover(page), (h) => Boolean(h?.region && h.region.dLen > 0), {
      timeoutMs: 2_000, pollMs: 120, label: "realm-overview-region-hover", log: false,
    });
    const hover = hit.value ?? (await readRealmHover(page));
    tried.push({
      sector: sector.name, x, y, ok: hit.ok,
      regionLen: hover?.region?.dLen ?? 0, cellLen: hover?.cell?.dLen ?? 0,
      opacity: hover?.region?.opacity ?? null, strokeWidth: hover?.region?.strokeWidth ?? null,
    });
    if (hit.ok) return { ok: true, sector: sector.name, point: { x, y }, hover, tried };
    await page.waitForTimeout(120);
  }
  return { ok: false, reason: "overview-region-hover-not-observed", tried, lastHover: await readRealmHover(page) };
}

/** 在当前 detail 视图缩放到最大（End→aria 100，必要时滚轮兜底），等镜头稳定并悬停可见地块中心，等 cell 描边出现。 */
export async function hoverCellAtRealmMaxZoom(page, { excludeLabels = [], timeoutMs = 6_000 } = {}) {
  const z = await trackKeyZoom(page, "End", 100, { timeoutMs: 6_000 });
  let zoomRes = { ok: z.ok, via: "key:End", value: z.after ?? null, before: z.before ?? null };
  if (!z.ok) {
    const wheel = await wheelRealmZoom(page, { direction: "in", wheels: 2, target: "layer" });
    const wHit = await pollUntil(() => readRealmZoom(page), (r) => Boolean(r && Number(r.value) >= 100), { timeoutMs: 3_000, pollMs: 150, label: "realm-zoom-max-wheel", log: false });
    const stW = await readRealmMapState(page);
    zoomRes = { ok: wHit.ok || stW?.zoom?.value === 100, via: `wheel:${wheel.ok ? "ok" : wheel.reason}`, value: stW?.zoom?.value ?? null, keyFail: z.reason ?? null };
    if (!zoomRes.ok) return { ok: false, reason: "zoom-max-failed", z, zoomRes };
  }
  const stable = await waitCameraStable(page, { stableSamples: 2, intervalMs: 250, timeoutMs: 8_000, minMarkers: 1 });
  const state0 = await readRealmMapState(page);
  const selectionBefore = state0?.selection ?? null;
  const lr = state0?.layerRect ?? { cx: 0, cy: 0 };
  const cells = (state0?.cells ?? []).filter((c) => !c.hidden && c.topmost && c.rect && !excludeLabels.includes(c.ariaLabel));
  cells.sort((a, b) => Math.hypot(a.rect.cx - lr.cx, a.rect.cy - lr.cy) - Math.hypot(b.rect.cx - lr.cx, b.rect.cy - lr.cy));
  const tried = [];
  for (const cell of cells.slice(0, 8)) {
    const x = Math.round(cell.rect.cx);
    const y = Math.round(cell.rect.cy);
    await page.mouse.move(Math.max(1, x - 3), Math.max(1, y - 3));
    await page.mouse.move(x, y);
    const hit = await pollUntil(() => readRealmHover(page), (h) => Boolean(h
      && h.region && h.region.dLen > 0 && h.cell && h.cell.dLen > 0
      && h.region.opacity === "0.55"), {
      timeoutMs, pollMs: 150, label: "realm-cell-outline-hover", log: false,
    });
    const hover = hit.value ?? (await readRealmHover(page));
    const stateAfter = await readRealmMapState(page);
    const entry = {
      ariaLabel: cell.ariaLabel, x, y, ok: hit.ok,
      regionLen: hover?.region?.dLen ?? 0, cellLen: hover?.cell?.dLen ?? 0,
      regionOpacity: hover?.region?.opacity ?? null, cellOpacity: hover?.cell?.opacity ?? null,
      regionStrokeWidth: hover?.region?.strokeWidth ?? null, cellStrokeWidth: hover?.cell?.strokeWidth ?? null,
      pressedBefore: selectionBefore?.pressedCellLabels ?? [], pressedAfter: stateAfter?.selection?.pressedCellLabels ?? [],
      infoVisibleBefore: Boolean(selectionBefore?.infoVisible), infoVisibleAfter: Boolean(stateAfter?.selection?.infoVisible),
      titleBefore: selectionBefore?.infoTitle ?? "", titleAfter: stateAfter?.selection?.infoTitle ?? "",
    };
    tried.push(entry);
    if (hit.ok) {
      return {
        ok: true, cell, point: { x, y }, hover, state: stateAfter,
        selectionBefore, selectionAfter: stateAfter?.selection ?? null,
        zoom: stateAfter?.zoom ?? null, zoomRes, stable, tried,
      };
    }
    await page.waitForTimeout(350);
  }
  return {
    ok: false, reason: "cell-outline-not-observed", tried, zoomRes, stable,
    state: await readRealmMapState(page), hover: await readRealmHover(page), selectionBefore,
  };
}

/**
 * 总览（Home→aria 0 镜头稳定）→ 依次点击分区进入 detail → 最大缩放悬停地块；
 * 若当前分区没有可悬停 cell 则返回总览换下一个分区。
 */
export async function hoverOutlineAcrossSectors(page, { maxSectors = 6, testInfo = null } = {}) {
  const tried = [];
  let lastOverview = null;
  for (let i = 0; i < maxSectors; i += 1) {
    const zMin = await trackKeyZoom(page, "Home", 0, { timeoutMs: 6_000 });
    if (!zMin.ok) return { ok: false, reason: zMin.reason ?? "zoom-min-failed", zMin, tried };
    const stableMin = await waitCameraStable(page, { stableSamples: 2, intervalMs: 220, timeoutMs: 7_000, minMarkers: 1 });
    const overviewState = await readRealmMapState(page);
    lastOverview = { zoom: overviewState?.zoom ?? null, stableMin, layers: overviewState?.layers ?? null };
    const sector = pickCleanMarker(overviewState, "sectors", {
      exclude: tried.map((t) => t.sector),
      requireTopmost: true,
    });
    if (!sector) {
      tried.push({ sector: "_scan", reason: `no-clean-sector(visible=${overviewState?.counts?.visibleSectors ?? 0})` });
      break;
    }
    const entry = { sector: sector.name, rect: sector.rect };
    tried.push(entry);
    await clickRealmPoint(page, sector.rect.cx, sector.rect.cy);
    const detailHit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.layers?.detailVis && (s?.counts?.visibleCells ?? 0) > 0), {
      timeoutMs: 5_000, pollMs: 180, label: "realm-detail-cells", log: false,
    });
    if (!detailHit.ok) {
      entry.result = "detail-cells-not-visible";
      continue;
    }
    const stableDetail = await waitCameraStable(page, { stableSamples: 2, intervalMs: 220, timeoutMs: 7_000, minMarkers: 1 });
    const hoverRes = await hoverCellAtRealmMaxZoom(page);
    if (hoverRes.ok) {
      return {
        ok: true, sector: sector.name, sectorRect: sector.rect,
        overview: lastOverview, stableDetail, tried,
        ...hoverRes,
      };
    }
    entry.result = hoverRes.reason ?? "hover-failed";
    entry.hoverTried = (hoverRes.tried ?? []).slice(0, 3);
  }
  return { ok: false, reason: "no-cell-outline-across-sectors", tried, overview: lastOverview, state: await readRealmMapState(page) };
}

/** 鼠标移出 layer（到缩放条）触发 pointerleave，记录悬停轮廓清空状态。 */
export async function sampleRealmHoverLeave(page) {
  const st = await readRealmMapState(page);
  const r = st?.zoom?.zoomRootRect ?? null;
  if (!r) return { ok: false, reason: "no-zoom-rect", hover: await readRealmHover(page) };
  await page.mouse.move(Math.round(r.cx), Math.round(r.cy));
  await page.waitForTimeout(320);
  const hover = await readRealmHover(page);
  return {
    ok: true, point: { x: Math.round(r.cx), y: Math.round(r.cy) },
    regionLen: hover?.region?.dLen ?? 0, cellLen: hover?.cell?.dLen ?? 0,
    regionOpacity: hover?.region?.opacity ?? null, hover,
  };
}
