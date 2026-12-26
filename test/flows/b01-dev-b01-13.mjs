/**
 * b01-dev-b01-13：ROW-179（RN-1127-0388/0390/0391）全局地图业务助手（DEV-B01-13 独占）。
 *
 * 复用 realm-map.mjs 的通用只读/缩放/悬停助手，本文件只放本 WI 的业务组合：
 *   1) 扫描分区找到可见且 topmost 的无主据点格（map.ts:1345-1363 `.rn-pc-rm-cell.is-unowned`）；
 *   2) 极端缩放 + 快速鼠标移动悬停采样（只记录显示变化，不改选中）；
 *   3) 快捷卡/设施按钮点击（快捷卡点击仅选择或 toast，不写档；设施点击仅切换设施卡）；
 *   4) 返回场景归一（travel.go）。
 * 全局地图阶段不走 guard.act：flows/input.mjs:105-110,150-152 把 loc=null 判为 stateMap blocked。
 */
import { pollUntil } from "./poll.mjs";
import {
  readRealmMapState, readRealmHover, trackKeyZoom, waitCameraStable, clickRealmPoint,
  pickCleanMarker, pickLayerPoints,
} from "./realm-map.mjs";

/** 关闭当前全局地图信息卡/设施卡（若有）：发送真实 Escape（关卡片，不打开菜单）；无卡片不发键。 */
export async function dismissRealmCards(page, { timeoutMs = 3000 } = {}) {
  const st = await readRealmMapState(page);
  if (!st?.infoCard?.visible && !st?.siteCard?.visible) return { ok: true, already: true, state: st };
  await page.keyboard.press("Escape");
  const hit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s && !s.infoCard?.visible && !s.siteCard?.visible), {
    timeoutMs, pollMs: 150, label: "realm-dismiss-cards", log: false,
  });
  return { ok: Boolean(hit.ok), state: hit.value ?? (await readRealmMapState(page)), reason: hit.ok ? null : "cards-still-visible" };
}

/** 回到全局地图总览（缩放条 Home → aria 0 + 镜头稳定），返回状态与稳定采样。 */
export async function gotoRealmOverview(page) {
  const z = await trackKeyZoom(page, "Home", 0, { timeoutMs: 6_000 });
  if (!z.ok) return { ok: false, reason: z.reason ?? "zoom-home-failed", z };
  const stable = await waitCameraStable(page, { stableSamples: 2, intervalMs: 220, timeoutMs: 7_000, minMarkers: 1 });
  const state = await readRealmMapState(page);
  return { ok: Boolean(state?.rootVis), z, stable, state };
}

/**
 * 逐个分区寻找可见且 topmost 的无主据点格（is-unowned）。
 * 走产品交互：总览（Home）→ 真实点击分区按钮（focus 到 detailDistance）→ 等 detail 层可见格 + 镜头稳定 →
 * 扫描 `.rn-pc-rm-cell.is-unowned`（topmost 为中心 elementFromPoint 命中自身）。找不到继续下一个分区。
 */
export async function findUnownedCellBySectors(page, { maxSectors = 10 } = {}) {
  const tried = [];
  let lastState = null;
  for (let i = 0; i < maxSectors; i += 1) {
    const ov = await gotoRealmOverview(page);
    if (!ov.ok) return { ok: false, reason: ov.reason ?? "overview-failed", tried, ov, state: lastState };
    const state = ov.state;
    lastState = state;
    const sector = pickCleanMarker(state, "sectors", {
      exclude: tried.map((t) => t.name),
      requireTopmost: true,
    });
    if (!sector) {
      tried.push({ name: "_scan", result: `no-clean-sector(visible=${state?.counts?.visibleSectors ?? 0},overviewVis=${state?.layers?.overviewVis})` });
      break;
    }
    const entry = { name: sector.name, index: sector.index, rect: sector.rect };
    tried.push(entry);
    await clickRealmPoint(page, sector.rect.cx, sector.rect.cy);
    const detailHit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.layers?.detailVis && (s?.counts?.visibleCells ?? 0) > 0), {
      timeoutMs: 5_000, pollMs: 180, label: "realm-detail-cells", log: false,
    });
    if (!detailHit.ok) {
      entry.result = "detail-cells-not-visible";
      continue;
    }
    const stable = await waitCameraStable(page, { stableSamples: 2, intervalMs: 220, timeoutMs: 6_000, minMarkers: 1 });
    const st = await readRealmMapState(page);
    lastState = st;
    const unowned = pickCleanMarker(st, "cells", { requireTopmost: true, filter: (c) => c.status === "unowned" });
    if (unowned) {
      entry.result = "unowned-found";
      return { ok: true, sector, cell: unowned, tried, state: st, stable };
    }
    const anyUnowned = (st?.cells ?? []).find((c) => c.status === "unowned" && !c.hidden);
    entry.result = anyUnowned ? `unowned-not-topmost(${anyUnowned.ariaLabel})` : `no-visible-unowned(cellsVisible=${st?.counts?.visibleCells ?? 0})`;
  }
  return { ok: false, reason: "no-unowned-cell-selectable", tried, state: lastState };
}

/**
 * 极端缩放 + 快速移动鼠标悬停采样：先 0（Home）再 1（End）或仅当前缩放，多点快速移动并记录 hover svg 值。
 * 只改显示（RealmHover.update 设 path d/opacity），不发送点击，不改选中。
 */
export async function sweepRealmHover(page, { maxPoints = 8, dwellMs = 70, zoomMode = "current" } = {}) {
  const rounds = [];
  const zoomSteps = zoomMode === "both" ? ["min", "max"] : ["current"];
  for (const mode of zoomSteps) {
    if (mode === "min") {
      const z = await trackKeyZoom(page, "Home", 0, { timeoutMs: 6_000 });
      await waitCameraStable(page, { stableSamples: 2, intervalMs: 200, timeoutMs: 6_000, minMarkers: 1 });
      rounds.push({ zoomMode: "min", zoomOk: z.ok, zoomValue: z.after });
    } else if (mode === "max") {
      const z = await trackKeyZoom(page, "End", 100, { timeoutMs: 6_000 });
      await waitCameraStable(page, { stableSamples: 2, intervalMs: 200, timeoutMs: 6_000, minMarkers: 1 });
      rounds.push({ zoomMode: "max", zoomOk: z.ok, zoomValue: z.after });
    }
    const st = await readRealmMapState(page);
    const points = pickLayerPoints(st, { maxPoints, blankCount: 2 });
    const samples = [];
    for (const p of points) {
      await page.mouse.move(p.x, p.y);
      await page.waitForTimeout(dwellMs);
      const hover = await readRealmHover(page);
      samples.push({
        tag: p.tag, x: p.x, y: p.y,
        regionLen: hover?.region?.dLen ?? 0,
        cellLen: hover?.cell?.dLen ?? 0,
        opacity: hover?.region?.opacity ?? null,
        strokeWidth: hover?.region?.strokeWidth ?? null,
        cellStrokeWidth: hover?.cell?.strokeWidth ?? null,
      });
    }
    rounds.push({ zoomMode: mode, points: samples.length, samples });
  }
  const all = rounds.flatMap((r) => r.samples ?? []);
  return {
    ok: all.length > 0,
    rounds,
    moved: all.length,
    maxRegionLen: all.reduce((m, s) => Math.max(m, s.regionLen), 0),
    maxCellLen: all.reduce((m, s) => Math.max(m, s.cellLen), 0),
    opacities: [...new Set(all.map((s) => s.opacity).filter((v) => v !== null))],
    strokeWidths: [...new Set(all.map((s) => s.strokeWidth).filter((v) => v !== null))],
  };
}

/** 读取底部快捷卡摘要（label/reason/unavailable/active；cards.ts:39-70；map.ts:1555-1580）。 */
export function summarizeShortcuts(state) {
  const list = (state?.shortcuts ?? []).map((s) => ({
    label: s.label, reason: s.reason, reasonVisible: s.reasonVisible,
    unavailable: s.unavailable, active: s.active, disabled: s.disabled, titleAttr: s.titleAttr, topmost: s.topmost,
  }));
  return {
    count: list.length,
    labels: list.map((s) => s.label).filter(Boolean),
    list,
  };
}

/** 真实点击指定 label 的快捷卡（不可用项仅 toast，不写档）；返回点击前后状态。 */
export async function clickRealmShortcutByLabel(page, label) {
  const before = await readRealmMapState(page);
  const sc = (before?.shortcuts ?? []).find((s) => !s.hidden && s.label === label);
  if (!sc?.rect) return { ok: false, reason: "shortcut-not-found", before };
  if (!sc.topmost) return { ok: false, reason: "shortcut-covered", shortcut: sc, before };
  await clickRealmPoint(page, sc.rect.cx, sc.rect.cy);
  await page.waitForTimeout(180);
  const after = await readRealmMapState(page);
  return { ok: true, shortcut: sc, before, after };
}

/** 点击一个可见设施按钮（topmost 用真实鼠标；否则记录 via=dispatch 兜底），等设施卡可见。 */
export async function clickCleanFacility(page) {
  const before = await readRealmMapState(page);
  let fac = pickCleanMarker(before, "facilities", { requireTopmost: true });
  let via = "mouse";
  if (!fac) {
    const any = (before?.facilities ?? []).find((f) => !f.hidden && f.rect && f.id);
    if (!any) return { ok: false, reason: "no-visible-facility", before };
    fac = any;
    via = "dispatch";
    await page.evaluate((fid) => {
      const el = [...document.querySelectorAll(".rn-pc-rm-facility")].find((b) => b.dataset.facility === fid);
      if (el) el.click();
    }, fac.id);
  } else {
    await clickRealmPoint(page, fac.rect.cx, fac.rect.cy);
  }
  const hit = await pollUntil(() => readRealmMapState(page), (s) => Boolean(s?.siteCard?.visible && s?.siteCard?.title), {
    timeoutMs: 5_000, pollMs: 180, label: "realm-facility-card", log: false,
  });
  const state = hit.value ?? (await readRealmMapState(page));
  return { ok: Boolean(hit.ok), via, facility: fac, state, reason: hit.ok ? null : "facility-card-not-visible" };
}
