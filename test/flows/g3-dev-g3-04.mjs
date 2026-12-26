/**
 * g3-dev-g3-04：ROW-274（RN-1127-0440/0441/0442）地块建造、预览中断与模块安装辅助（独占实现）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb + D:/codes/redname-server @ ad3966a）：
 * - 物品：`shared/dictionaries/items-weapons.json` bld_chemlab 当前名「芯片车间」（旧 CSV 化学实验室）；
 *   bench_reactor_1 光刻机（旧反应器）、bench_freezer_1 刻蚀机（旧冷冻柜）、bench_labtable 薄膜沉积机（旧实验台）、
 *   lab_scale 激光划片模组（旧实验室天平，薄膜沉积机升级件）。
 * - 槽位：`core/data/basePlan.ts:4-18` main/wall/left/right；bld_chemlab 可装 left/right 附属槽。
 * - 按 B 打开土地规划：`ui/panels/base.ts:38`（`registerKey build` 仅 when `withinPlotControls(g)`）；
 *   面板 `plot-scheme-view`（plotScheme.ts:287-450）；主按钮 `安装 <item.name>` → `g.act("base.construct",{id,slot})`
 *   （base/index.ts:712-743）→ shared `g.realmLedger(estate.build)`（room.ts:601-617；server estate.go:205-238 applyBuildEstate
 *   扣背包建筑件、scene_estate.go:289-300 落库）。
 * - 预览中断：inspector action `preview`（plotScheme.ts:166-175）→ 关面板 `placement.begin` 显示 `loc.ghost`
 *   （placement.ts:277-298）；Escape 由 `placement.key` 取消不扣件（render/input.ts:949-952）。
 * - 模块页（sharedEstates）：baseBuilding.ts:436-479,846-866（`buildModulesTabModel` projected=true + `installFromBag`，
 *   双击背包格 `bagUse` → `g.act("base.install")`）；server estate/workshop.go:115-166 estateInstall 校验
 *   （chem 设备仅 bld_chemlab、同类唯一、升级件需父台已装）；estateCommands.ts:51-65。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import {
  readOwnBaseState, readBaseRuntime, readPropertyView, refreshPropertyView, readInvCounts,
  readPlotSchemePanel, readBuildingPanel, openOwnBuildingPanel, closeBuildingPanel, closeBuildPanel,
  tpInsidePlot, standAtOwnBuilding, pressWorldKey, readUiSnapshot, storageOf,
} from "./g3-dev-g3-01.mjs";

export const CHEMLAB_ID = "bld_chemlab";
export const CHEMLAB_NAME = "芯片车间";
export const CHEMLAB_NAME_LEGACY = "化学实验室";
export const MODULE_ORDER = Object.freeze([
  { id: "bench_reactor_1", name: "光刻机", legacy: "反应器", kind: "chemstation" },
  { id: "bench_freezer_1", name: "刻蚀机", legacy: "冷冻柜", kind: "freezer" },
  { id: "bench_labtable", name: "薄膜沉积机", legacy: "实验台", kind: "labtable" },
  { id: "lab_scale", name: "激光划片模组", legacy: "实验室天平", kind: "upgrade:labtable" },
]);
export const ANNEX_SLOTS = Object.freeze(["left", "right"]);

/** 读 estate 建筑/父级账本（可选刷新）。 */
export async function readBuildLedger(page, plot, { refresh = false, predicate = null, timeoutMs = 8_000 } = {}) {
  if (refresh || typeof predicate === "function") {
    const r = await refreshPropertyView(page, plot, { predicate, timeoutMs });
    return { ok: Boolean(r.view?.estate), estate: r.view?.estate ?? null, version: r.version, view: r.view, ms: r.ms };
  }
  const v = await readPropertyView(page, plot);
  return { ok: Boolean(v?.estate), estate: v?.estate ?? null, version: Number(v?.estate?.version ?? NaN), view: v };
}

/** 从 estate.buildings/parents 查找某建筑模块条目：返回 [{slot,item,parent}]。 */
export function estateModulesOf(estate, ledgerSlot) {
  const out = [];
  for (const [slot, item] of Object.entries(estate?.buildings ?? {})) {
    const parent = estate?.parents?.[slot] ?? null;
    if (parent === ledgerSlot) out.push({ slot, item, parent });
  }
  return out;
}

/** 计算当前空附属槽位（server ledgerSlot 键 left/right，同时考虑运行时 building.slot/ledgerSlot）。 */
export function freeAnnexSlots(runtime, estate) {
  const used = new Set();
  for (const b of runtime?.buildings ?? []) {
    if (b.ledgerSlot) used.add(b.ledgerSlot);
    if (b.slot) used.add(b.slot);
  }
  for (const key of Object.keys(estate?.buildings ?? {})) used.add(key === "home" ? "main" : key);
  return ANNEX_SLOTS.filter((s) => !used.has(s));
}

/** 找自有地块上已安装的 bld_chemlab（优先 ledgerSlot left/right）。 */
export function findOwnChemlab(runtime, estate) {
  const built = [];
  for (const [slot, item] of Object.entries(estate?.buildings ?? {})) {
    if (item === CHEMLAB_ID) built.push({ ledgerSlot: slot, item, uid: `estate_${runtime?.plotId ?? ""}_${slot}` });
  }
  const rtMatch = (runtime?.buildings ?? []).find((b) => b.item === CHEMLAB_ID) ?? null;
  const ledger = built[0] ?? null;
  if (!ledger && !rtMatch) return null;
  const slot = ledger?.ledgerSlot ?? rtMatch?.ledgerSlot ?? rtMatch?.slot ?? null;
  return {
    ledgerSlot: slot,
    item: CHEMLAB_ID,
    uid: rtMatch?.uid ?? ledger?.uid ?? `estate_${runtime?.plotId ?? ""}_${slot}`,
    runtime: rtMatch,
  };
}

/** 读土地规划面板候选/主按钮信息（focus on slot）。 */
export async function selectPlotSlot(page, slot, { timeoutMs = 4_000 } = {}) {
  const loc = page.locator(`#ui .panel[data-panel="build"] button.rn-pc-station-tile[data-tile="plot:${slot}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: 2_000 });
  } catch (err) {
    return { ok: false, reason: `tile-click:${String(err?.message ?? err).slice(0, 120)}`, panel: await readPlotSchemePanel(page) };
  }
  const res = await pollUntil(() => readPlotSchemePanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === `plot:${slot}` && t.picked)), {
    timeoutMs, pollMs: 130, label: `g3-plot-slot:${slot}`, log: false,
  });
  const panel = res.last ?? (await readPlotSchemePanel(page));
  return { ok: res.ok, panel, reason: res.ok ? null : "slot-not-picked" };
}

/** 若候选建筑件有多项，按 inspector segmented 选中目标 id；返回选择结果。 */
export async function choosePlotCandidate(page, buildingId, { timeoutMs = 4_000 } = {}) {
  const panel = await readPlotSchemePanel(page);
  const seg = (panel.segments ?? []).find((s) => s.id === buildingId) ?? null;
  if (!seg) {
    const primaryText = panel.primary?.text ?? "";
    const hasOne = !(panel.segments ?? []).length;
    return { ok: hasOne, via: "single-or-default", panel, reason: hasOne ? null : "candidate-not-found" };
  }
  if (seg.selected) return { ok: true, via: "already", panel };
  const loc = page.locator(`#ui .panel[data-panel="build"] .rn-pc-segmented button[data-option-id="${buildingId}"]`).first();
  try {
    await loc.click({ timeout: 2_000 });
  } catch (err) {
    return { ok: false, via: "ui:seg-click", reason: String(err?.message ?? err).slice(0, 120), panel };
  }
  const res = await pollUntil(() => readPlotSchemePanel(page), (p) => Boolean((p?.segments ?? []).some((s) => s.id === buildingId && s.selected)), {
    timeoutMs, pollMs: 130, label: `g3-plot-candidate:${buildingId}`, log: false,
  });
  return { ok: res.ok, via: "ui:seg-click", panel: res.last ?? (await readPlotSchemePanel(page)), reason: res.ok ? null : "candidate-not-selected" };
}

/** 站在自有地块内（远离面板菜单）并真实按 B 打开 build 土地规划面板。 */
export async function openBuildPanelByB(page, { testInfo = null, reason = "G3-build", timeoutMs = 8_000, prefer = null } = {}) {
  await closeBuildPanel(page, { timeoutMs: 1_500 }).catch(() => undefined);
  await closeBuildingPanel(page, { timeoutMs: 1_500 }).catch(() => undefined);
  const rt = await readBaseRuntime(page);
  if (!rt?.ok || !rt.plotId) return { ok: false, stage: "runtime", reason: rt?.reason ?? "no-plot", rt };
  if (!rt.inOwnPlot) {
    const tp = await tpInsidePlot(page, rt.plotId, { testInfo, reason: `${reason}:tp`, prefer: prefer ?? [[5, 0], [-5, 0], [4, 4], [-4, 4], [6, 5], [-6, 5]] });
    if (!tp.ok) return { ok: false, stage: "stand", reason: tp.reason, tp };
  }
  const key = await pressWorldKey(page, "KeyB", { testInfo, reason: `${reason}:key-b` });
  if (!key?.ok) return { ok: false, stage: "key", reason: key?.reason ?? "press-failed", key };
  const opened = await pollUntil(() => readPlotSchemePanel(page), (p) => Boolean(p && p.open && p.viewVisible), {
    timeoutMs, pollMs: 150, label: `${reason}:build-panel`, log: false,
  });
  const panel = opened.last ?? (await readPlotSchemePanel(page));
  const ui = await readUiSnapshot(page);
  return { ok: opened.ok, stage: opened.ok ? "open" : "panel", reason: opened.ok ? null : `build-panel-not-open(panels=${(ui.panels ?? []).join(",")})`, panel, ui, key };
}

/** 等 propertyView 出现某建筑槽位为指定 item。 */
export async function waitEstateBuilding(page, plot, slot, item, { timeoutMs = 15_000, minVersion = null } = {}) {
  const predicate = (v) => {
    const e = v?.estate;
    if (!e) return false;
    if (e.buildings?.[slot] !== item) return false;
    if (minVersion !== null && Number(e.version ?? NaN) <= minVersion) return false;
    return true;
  };
  const r = await refreshPropertyView(page, plot, { predicate, timeoutMs });
  return { ok: r.ok, estate: r.view?.estate ?? null, version: r.version, view: r.view, reason: r.ok ? null : `slot-${slot}-not-${item}` };
}

/** 在 build 面板点击主按钮安装指定槽位建筑，并等账本/背包/场景生效。 */
export async function installBuildingViaBuildPanel(page, { plot, slot, id = CHEMLAB_ID, name = CHEMLAB_NAME, testInfo = null, timeoutMs = 20_000 } = {}) {
  const beforeLedger = await readPropertyView(page, plot);
  const beforeInv = await readInvCounts(page);
  const beforeCount = beforeInv[id] ?? 0;
  const beforeVer = Number(beforeLedger?.estate?.version ?? NaN);
  const selected = await selectPlotSlot(page, slot);
  if (!selected.ok) return { ok: false, stage: "select-slot", reason: selected.reason, panel: selected.panel };
  const chosen = await choosePlotCandidate(page, id, { timeoutMs: 4_000 });
  if (!chosen.ok) return { ok: false, stage: "candidate", reason: chosen.reason, panel: chosen.panel };
  const panelNow = chosen.panel ?? (await readPlotSchemePanel(page));
  const primaryText = panelNow?.primary?.text ?? "";
  if (!panelNow?.primary?.visible) return { ok: false, stage: "primary", reason: "primary-missing", panel: panelNow };
  if (panelNow.primary.disabled) return { ok: false, stage: "primary", reason: `primary-disabled(${primaryText})`, panel: panelNow };
  if (!/安装|替换/.test(primaryText)) return { ok: false, stage: "primary", reason: `primary-text-unexpected(${primaryText})`, panel: panelNow };
  if (!primaryText.includes(name) && !primaryText.includes(CHEMLAB_NAME_LEGACY)) {
    return { ok: false, stage: "primary", reason: `primary-candidate-mismatch(${primaryText})`, panel: panelNow };
  }
  const clickStart = Date.now();
  const loc = page.locator("#ui .panel[data-panel=\"build\"] .rn-pc-station-panel-primary").first();
  try {
    await loc.click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, stage: "click", reason: String(err?.message ?? err).slice(0, 140), panel: panelNow };
  }
  const installed = await waitEstateBuilding(page, plot, slot, id, { timeoutMs, minVersion: Number.isFinite(beforeVer) ? beforeVer : null });
  const elapsedMs = Date.now() - clickStart;
  const invAfter = await readInvCounts(page);
  const panelAfter = await readPlotSchemePanel(page);
  const ui = await readUiSnapshot(page);
  const afterCount = invAfter[id] ?? 0;
  return {
    ok: installed.ok && afterCount <= beforeCount - 1,
    stage: installed.ok ? "done" : "ledger",
    reason: installed.ok ? (afterCount <= beforeCount - 1 ? null : `bag-not-consumed(${beforeCount}->${afterCount})`) : installed.reason,
    primaryText, clickMs: elapsedMs, elapsedMs,
    before: { version: beforeVer, count: beforeCount },
    after: { version: installed.version, count: afterCount, buildings: installed.estate?.buildings ?? {}, parents: installed.estate?.parents ?? {} },
    panelAfter, panelClosed: !panelAfter.open, ui,
  };
}

/** 读预览 ghost 状态（loc.ghost）。 */
export async function readGhostState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const gh = g?.loc?.ghost ?? null;
    if (!gh) return { present: false, ok: null, box: null };
    return {
      present: true,
      ok: gh.ok === true,
      box: { x0: Number(gh.x0), x1: Number(gh.x1), z0: Number(gh.z0), z1: Number(gh.z1), h: Number(gh.h) },
    };
  }).catch(() => ({ present: false, ok: null, box: null }));
}

/**
 * 预览摆放→取消的“安装中断”路径：
 * 打开 build 面板 → 选槽位/候选 → 点击 inspector [data-action-id="preview"] → 等面板关闭且 ghost 出现 → Escape 取消
 * → 等 ghost 消失且背包建筑件数量不变。返回中断前后状态。
 */
export async function previewAndCancelPlacement(page, { plot, slot, id = CHEMLAB_ID, name = CHEMLAB_NAME, testInfo = null, reason = "ROW-274-interrupt", timeoutMs = 8_000, onGhost = null } = {}) {
  const invBefore = await readInvCounts(page);
  const opened = await openBuildPanelByB(page, { testInfo, reason: `${reason}:open` });
  if (!opened.ok) return { ok: false, stage: "open", reason: opened.reason, opened };
  const selected = await selectPlotSlot(page, slot);
  if (!selected.ok) return { ok: false, stage: "slot", reason: selected.reason, panel: selected.panel };
  const chosen = await choosePlotCandidate(page, id);
  if (!chosen.ok) return { ok: false, stage: "candidate", reason: chosen.reason, panel: chosen.panel };
  const panel = chosen.panel ?? (await readPlotSchemePanel(page));
  const previewAction = (panel.inspectorActions ?? []).find((a) => a.actionId === "preview" && !a.disabled) ?? null;
  if (!previewAction) return { ok: false, stage: "preview-action", reason: `preview-missing(${(panel.inspectorActions ?? []).map((a) => a.actionId).join(",") || "无"})`, panel };
  const loc = page.locator("#ui .panel[data-panel=\"build\"] button[data-action-id=\"preview\"]").first();
  try {
    await loc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, stage: "preview-click", reason: String(err?.message ?? err).slice(0, 140) };
  }
  const ghostOn = await pollUntil(async () => ({ panel: await readPlotSchemePanel(page), ghost: await readGhostState(page) }), (s) => Boolean(s && s.panel && !s.panel.open && s.ghost && s.ghost.present), {
    timeoutMs, pollMs: 150, label: `${reason}:ghost-on`, log: false,
  });
  const ghostBefore = ghostOn.value?.ghost ?? (await readGhostState(page));
  const invDuring = await readInvCounts(page);
  if (!ghostOn.ok) {
    return { ok: false, stage: "ghost-on", reason: "preview-ghost-not-observed", ghost: ghostBefore, invBefore, invDuring, panel: ghostOn.value?.panel ?? (await readPlotSchemePanel(page)) };
  }
  if (typeof onGhost === "function") {
    await Promise.resolve(onGhost({ ghost: ghostBefore, invDuring, panel: ghostOn.value?.panel ?? null })).catch(() => undefined);
  }
  // 真实 Escape 取消预览（input.ts placement.key Escape）
  await page.bringToFront().catch(() => undefined);
  await act(page, async () => { await page.keyboard.press("Escape"); return { key: "Escape" }; }, { testInfo, reason: `${reason}:esc`, aliveProbe: false, allowPromptMenu: true });
  const ghostOff = await pollUntil(() => readGhostState(page), (s) => Boolean(s && s.present === false), { timeoutMs: 5_000, pollMs: 150, label: `${reason}:ghost-off`, log: false });
  const ghostAfter = ghostOff.last ?? (await readGhostState(page));
  const invAfter = await readInvCounts(page);
  const ui = await readUiSnapshot(page);
  const unchanged = (invAfter[id] ?? 0) === (invBefore[id] ?? 0) && (invDuring[id] ?? 0) === (invBefore[id] ?? 0);
  return {
    ok: ghostOff.ok && unchanged && !ghostAfter.present,
    stage: ghostOff.ok ? "cancelled" : "ghost-still-present",
    reason: ghostOff.ok ? (unchanged ? null : `inv-changed(${invBefore[id] ?? 0}->${invAfter[id] ?? 0})`) : "ghost-cancel-timeout",
    ghostBefore, ghostAfter, invBefore, invDuring, invAfter, ui,
  };
}

/** 用产品命令 base.install（与 UI 双击/拖入同一命令）安装模块；等待 ack。 */
export async function installModuleViaCommand(page, { uid, id, timeoutMs = 15_000 } = {}) {
  const payload = { uid, id, timeoutMs };
  return page.evaluate(async (cfg) => {
    const g = window.__game?.link?.g ?? window.__game;
    if (!g || typeof g.act !== "function") return { ok: false, error: "no-game" };
    const install = await new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (err) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve({ ok: !err, error: err ? String(err) : null });
      };
      timer = setTimeout(() => finish("command-timeout"), cfg.timeoutMs);
      try {
        g.act("base.install", { uid: cfg.uid, id: cfg.id }, finish);
      } catch (e) {
        finish(String(e?.message ?? e));
      }
    });
    return install;
  }, payload).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
}

/** 读某建筑已安装模块状态（账本 parents + 投影 benches + 面板摘要）。 */
export async function readModuleInstallState(page, plot, ledgerSlot) {
  const [view, inv, panel, rt] = await Promise.all([
    readPropertyView(page, plot),
    readInvCounts(page),
    readBuildingPanel(page),
    readBaseRuntime(page),
  ]);
  const estate = view?.estate ?? null;
  const modules = estateModulesOf(estate, ledgerSlot);
  const b = (rt?.buildings ?? []).find((x) => x.ledgerSlot === ledgerSlot) ?? null;
  const installed = {};
  for (const m of MODULE_ORDER) {
    const entry = modules.find((x) => x.item === m.id) ?? null;
    installed[m.id] = {
      installed: Boolean(entry),
      slot: entry?.slot ?? null,
      parent: entry?.parent ?? null,
      parentSlot: entry?.slot ?? null,
      inProjection: Boolean(b && (b.benches ?? []).some((bn) => bn.item === m.id)),
      bagCount: inv[m.id] ?? 0,
    };
  }
  return {
    ok: Boolean(estate), version: Number(estate?.version ?? NaN),
    ledgerSlot, modules, installed,
    runtimeBuilding: b,
    panel: { open: panel.open, pageAttr: panel.pageAttr, stageTitles: panel.stageTitles, sections: panel.sections.length, alerts: panel.alerts, emptyText: panel.emptyText },
    invCounts: inv,
  };
}

/** 等待某模块在账本落库（parents[slot]===ledgerSlot 且 item===moduleId）并背包减少。 */
export async function waitModuleInstalled(page, plot, ledgerSlot, moduleId, { timeoutMs = 10_000, minVersion = null } = {}) {
  const pred = (v) => {
    const e = v?.estate;
    if (!e) return false;
    if (minVersion !== null && Number(e.version ?? NaN) <= minVersion) return false;
    return Object.entries(e.buildings ?? {}).some(([slot, item]) => item === moduleId && e.parents?.[slot] === ledgerSlot);
  };
  const r = await refreshPropertyView(page, plot, { predicate: pred, timeoutMs });
  const estate = r.view?.estate ?? null;
  const entry = Object.entries(estate?.buildings ?? {})
    .filter(([slot, item]) => item === moduleId && estate?.parents?.[slot] === ledgerSlot)
    .map(([slot]) => ({ slot, item: moduleId, parent: ledgerSlot }))[0] ?? null;
  return { ok: r.ok && Boolean(entry), entry, estate, version: r.version, reason: r.ok ? null : `module-${moduleId}-not-installed` };
}

/** 在已打开的 building 面板（修改方案页）用真实双击背包格安装模块；失败退避一次后以产品命令兜底并记录 via。 */
export async function installModuleViaPanel(page, { plot, buildingUid, ledgerSlot, moduleId, testInfo = null, reason = "ROW-274" } = {}) {
  const before = await readModuleInstallState(page, plot, ledgerSlot);
  if (before.installed?.[moduleId]?.installed) {
    return { ok: true, via: "already-installed", moduleId, before, after: before, entry: before.installed[moduleId], elapsedMs: 0 };
  }
  const invBefore = before.invCounts[moduleId] ?? 0;
  if (invBefore < 1) return { ok: false, via: "none", reason: `no-module-in-bag(${moduleId})`, before };
  const beforeVer = before.version;
  const t0 = Date.now();
  const findSlot = () => page.evaluate((want) => {
    const g = window.__game?.link?.g ?? window.__game;
    const slots = g?.p?.inv?.slots ?? [];
    for (let i = 0; i < slots.length; i += 1) if (slots[i] && slots[i].id === want) return i;
    return -1;
  }, moduleId).catch(() => -1);
  let via = "ui:dblclick";
  let attempts = 0;
  let entry = null;
  for (let tryIdx = 0; tryIdx < 2 && !entry; tryIdx += 1) {
    const idx = await findSlot();
    if (idx < 0) break;
    attempts += 1;
    const cellSel = `#ui .panel[data-panel="building"] [data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot="${idx}"], [data-rn-inv-slot="bag"] .rn-pc-bag-cell[data-slot="${idx}"], [data-rn-component="bag-window-view"] .rn-pc-bag-cell[data-slot="${idx}"]`;
    const cell = page.locator(cellSel).first();
    try {
      await cell.waitFor({ state: "visible", timeout: 2_500 });
      await cell.scrollIntoViewIfNeeded().catch(() => undefined);
      await cell.dblclick({ timeout: 3_000 });
    } catch (err) {
      via = `ui:dblclick-failed(${String(err?.message ?? err).slice(0, 80)})`;
    }
    const waited = await waitModuleInstalled(page, plot, ledgerSlot, moduleId, { timeoutMs: 3_500, minVersion: Number.isFinite(beforeVer) ? beforeVer : null });
    entry = waited.entry;
    if (entry) break;
  }
  if (!entry) {
    via = `product-command-fallback(${via})`;
    const cmd = await installModuleViaCommand(page, { uid: buildingUid, id: moduleId });
    if (cmd && cmd.ok === false && !/timeout/i.test(String(cmd.error ?? ""))) {
      // 某些错误以 toast/errorText 呈现；仍再等一次 propertyView
    }
    const waited = await waitModuleInstalled(page, plot, ledgerSlot, moduleId, { timeoutMs: 8_000, minVersion: Number.isFinite(beforeVer) ? beforeVer : null });
    entry = waited.entry;
  }
  const after = await readModuleInstallState(page, plot, ledgerSlot);
  const invAfter = after.invCounts[moduleId] ?? 0;
  const consumed = invAfter <= invBefore - 1;
  return {
    ok: Boolean(entry) && consumed,
    via: entry ? via : `${via}:failed`,
    moduleId, entry, before: { installed: before.installed?.[moduleId] ?? null, bag: invBefore, version: beforeVer },
    after: { installed: after.installed?.[moduleId] ?? null, bag: invAfter, version: after.version },
    attempts, elapsedMs: Date.now() - t0,
    reason: entry ? (consumed ? null : `bag-not-consumed(${invBefore}->${invAfter})`) : `module-not-installed:${moduleId}`,
  };
}

export {
  readOwnBaseState, readBaseRuntime, readPropertyView, refreshPropertyView, readInvCounts,
  readPlotSchemePanel, readBuildingPanel, openOwnBuildingPanel, closeBuildingPanel, closeBuildPanel,
  tpInsidePlot, standAtOwnBuilding, storageOf,
};
