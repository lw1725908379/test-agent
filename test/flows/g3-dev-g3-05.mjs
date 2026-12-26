/**
 * g3-dev-g3-05：ROW-275~278 芯片车间生产链（反应器/冷冻柜/实验台→新制芯片）、自有车辆货物栏投料、
 * 服务器时钟推进（admin world.clock）、工坊面板（workbench-view）与确认框基础能力（共享 flow）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb + redname-server @ ad3966a，只读）：
 * - 物品现名：bench_reactor_1 光刻机（旧反应器/chemstation，batch.sec=750）投入 reagents_1/2 硅片盒 → soft_crystal_1..3 显影片；
 *   bench_freezer_1 刻蚀机（旧冷冻柜）soft_crystal_g → hard_crystal_g（labFreezeSec=300s）；bench_labtable 薄膜沉积机（旧实验台）
 *   hard_crystal_g → drugs_bag_g 新制芯片（客户端 openH=0.05h=180s，产品测试直接封装；旧「粉末袋/分装」名称差异记 info）；
 *   lab_scale 激光划片模组为 labtable 升级件（+1 槽）。
 * - 工坊面板：ui/panels/baseBench.ts:288-460 mountSharedWorkbench；workbench-view tile 键 input:<cargoId> / job:<lane>，
 *   主按钮 生产 / 领取（未完成「尚未完成」禁用）；领取调用 base.collect；生产调用 base.produce（estateCommands.ts:78-115）。
 * - 投料来源：economy workshop.go:402 依次扣建筑 Freight/Items、背包、p.Cargo、p.Freight；parseSceneAccount（scene.go:205-233）
 *   把当前 vehicleUid 车辆的 Cargo 映射为 p.Freight。故测试 setup 通过 GM 营地物资（camp1:only:<cargoId>，gmSupplies.ts:95-179）
 *   发到本据点走私船坞寄存架 → 销售面板 stock:<id> inspector「搬出」（base.exchangeTake sell:false → liftBaseCargo 手持）
 *   → 车尾菜单 load 装载入车（trunk.ts:207-247，需红名 faction；本 flow 提供 ensureCriminalForCargo 供 spec 配合 god-guard 使用）。
 * - 服务器时间：admin `world.clock.advance`（test/flows/admin-api.mjs:268-272，需 world.clock.write + Development/gm_enabled）
 *   推进 realm 时钟偏移 → economy realmNow（clock/store.go:31-44）→ 房间每 ~5s refreshEstates 重算 job.remaining（estates.ts:157-240）。
 *   仅作时间 setup；推进量与结果记 summary.clock；不可用由 spec 按 state skip。
 * - 自有车辆：停车终端（garage.ts:1168-1260）无地车时「租车」/有车时「召唤车辆」→ grantVehicle/spawnOwnedVehicle 生成 uid 车辆。
 *
 * 约束：只读产品状态 + 真实 UI/世界菜单交互 + 产品命令（base.install setup / 过期 collect 负向探针）；不写死坐标；
 * GM 仅 setup/清理（物品/营地货物/时钟/身份/传送站位）。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { adminClockAdvance, adminClockGet } from "./admin-api.mjs";
import { readRealmInfo } from "./travel.mjs";
import { gmCall, gmIdentity } from "./gm.mjs";
import { readMaskState, restoreIdentity } from "./mask.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { readInteraction, actInteraction } from "./ui-bridge.mjs";
import { loadHeldCargoIntoVehicle } from "./b00-dev-b00-14.mjs";
import { readVehicleCargoState } from "./t1-safe-cargo.mjs";
import {
  readBaseRuntime, readInvCounts, standAtOwnBuilding, openOwnBuildingPanel, readBuildingPanel,
  readPropertyView, refreshPropertyView, storageOf, tpInsidePlot, cleanupItemBaseline,
  closeBuildingPanel, closeVisiblePanels,
} from "./g3-dev-g3-01.mjs";
import {
  readBuildLedger, freeAnnexSlots, openBuildPanelByB, installBuildingViaBuildPanel,
} from "./g3-dev-g3-04.mjs";

const PRODUCT_ROOT = path.resolve(import.meta.dirname, "../../../redname");

/** 工作台/升级件常量（当前产品名 + 旧 CSV 名）。 */
export const BENCH = Object.freeze({
  reactor: { item: "bench_reactor_1", name: "光刻机", legacy: "反应器", kind: "chemstation" },
  freezer: { item: "bench_freezer_1", name: "刻蚀机", legacy: "冷冻柜", kind: "freezer" },
  labtable: { item: "bench_labtable", name: "薄膜沉积机", legacy: "实验台", kind: "labtable" },
  scale: { item: "lab_scale", name: "激光划片模组", legacy: "实验室天平", kind: "upgrade:labtable" },
});
export const SETUP_ITEM_IDS = Object.freeze(["bld_chemlab", "bench_reactor_1", "bench_freezer_1", "bench_labtable", "lab_scale"]);
export const PRODUCE_CARGO = Object.freeze({
  reagents_1: "硅片盒", reagents_2: "高纯硅片盒",
  soft_crystal_1: "成熟显影片", soft_crystal_2: "进阶显影片", soft_crystal_3: "顶级显影片",
  hard_crystal_1: "成熟刻蚀片", hard_crystal_2: "进阶刻蚀片", hard_crystal_3: "顶级刻蚀片",
  drugs_bag_1: "成熟新制芯片", drugs_bag_2: "进阶新制芯片", drugs_bag_3: "顶级新制芯片",
});
export const CHEMLAB_NAME = "芯片车间";

let cargoPriceCache = null;
/** 产品货物字典单价（items-weapons.json cargo[].price）。 */
export function cargoPriceOf(id) {
  if (!cargoPriceCache) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT_ROOT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
      const rows = Array.isArray(doc.cargo) ? doc.cargo : Object.values(doc.cargo ?? {});
      cargoPriceCache = new Map(rows.filter((r) => r?.id).map((r) => [String(r.id), Number(r.price ?? 0) || 0]));
    } catch { cargoPriceCache = new Map(); }
  }
  return cargoPriceCache.get(String(id)) ?? 0;
}
/** 聚落居民售价：round(price*1.1)（settlementMarket.ts:20-22）。 */
export function salePriceOf(id) { return Math.round(cargoPriceOf(id) * 1.1); }

/** 读玩家账号/场景载具/现金/手持货物/身份（只读）。 */
export async function readAccountAssets(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc; const p = g?.p ?? null; const ch = l?.player ?? null;
    if (!g || !l || !p) return { ok: false, reason: "no-scene" };
    const ov = Array.isArray(p.vehicles) ? p.vehicles : [];
    const list = Array.isArray(l.vehicles) ? l.vehicles : [];
    return {
      ok: true,
      locId: l.def?.id ?? null,
      cash: Number(p.cash ?? 0),
      identity: p.identity ?? null,
      vehicleUid: p.vehicleUid ?? null,
      ownedVehicles: ov.map((v) => ({ uid: v.uid ?? null, def: v.def ?? null, rental: v.rental === true, cargo: [...(v.cargo ?? [])].map(String), trunkCount: (v.trunk?.slots ?? []).filter(Boolean).length })),
      sceneVehicles: list.filter((v) => v && (v.owner === "player" || v.uid)).map((v) => ({
        id: v.id ?? null, uid: v.uid ?? null, owner: v.owner ?? null, destroyed: v.destroyed === true,
        defId: v.def?.id ?? null, model: v.def?.model ?? null,
        physBody: Array.isArray(v.def?.phys?.body) ? v.def.phys.body.map(Number) : null,
        x: Number(v.x), z: Number(v.z),
        y: Number.isFinite(Number(v.roadY)) ? Number(v.roadY) + (Number(v.alt) || 0) : Number(v.y ?? 0),
        yaw: Number(v.yaw ?? 0), cargoCap: Number(v.cargoCap ?? 0), cargo: [...(v.cargo ?? [])].map(String),
      })),
      handCargo: ch?.cargo ? String(ch.cargo) : null,
      clockH: Number(g.clockH ?? 0),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
}

/** 解析当前州服 realmId（admin world.clock.* 参数）。 */
export async function resolveRealmId(page) {
  const info = await readRealmInfo(page).catch(() => ({ realm: null, epoch: null }));
  if (info?.realm) return { realmId: String(info.realm), epoch: info.epoch ?? null, source: "readRealmInfo" };
  const ev = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const u = new URL(location.href);
    return {
      realm: g?.realm?.realm ?? g?.link?.view?.realm ?? u.searchParams.get("realm") ?? null,
      epoch: g?.realm?.epoch ?? g?.link?.view?.epoch ?? u.searchParams.get("epoch") ?? null,
    };
  }).catch(() => ({ realm: null, epoch: null }));
  return { realmId: ev.realm ? String(ev.realm) : null, epoch: ev.epoch ?? null, source: "page-eval" };
}

/** 读服务器业务时钟（admin world.clock.get）。 */
export async function readRealmClock(realmId) {
  if (!realmId) return { ok: false, reason: "realm-missing" };
  const r = await adminClockGet(realmId).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const d = r?.data ?? null;
  return {
    ok: r?.ok === true && Boolean(d),
    effectiveNowMs: Number(d?.effective_now_ms) || null,
    wallMs: Number(d?.wall_ms) || null,
    offsetMs: Number(d?.clock_offset_ms) || null,
    adjustable: d?.adjustable === true,
    error: r?.error ?? null,
    reason: r?.ok === true ? null : (r?.error ?? "clock-get-failed"),
    raw: d,
  };
}

/**
 * 推进州业务时钟（admin world.clock.advance，幂等偏移累加；不 reset 避免倒拨已入账 job 时间）。
 * 仅作生产时间 setup；记录 summary.clock。返回 { ok, beforeMs, afterMs, deltaMs, reason }。
 */
export async function advanceRealmClock(page, advanceMs, { summary = null, why = "g3", realmId = null } = {}) {
  const ms = Math.round(Number(advanceMs));
  if (!Number.isFinite(ms) || ms <= 0) return { ok: false, reason: `bad-advance-ms:${advanceMs}` };
  const rid = realmId ?? (await resolveRealmId(page)).realmId;
  if (!rid) return { ok: false, reason: "no-realm-id" };
  const before = await readRealmClock(rid);
  if (!before.ok) {
    summary?.clock?.push({ action: `realm clock get`, realmId: rid, ok: false, error: before.error ?? before.reason });
    return { ok: false, reason: `clock-get:${before.error ?? before.reason}`, before };
  }
  const adv = await adminClockAdvance(rid, ms).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const after = await readRealmClock(rid);
  const entry = {
    action: `realm clock +${ms}ms（生产批次时间 setup）`, realmId: rid, ok: adv?.ok === true && after.ok === true,
    beforeOffsetMs: before.offsetMs, afterOffsetMs: after.offsetMs,
    beforeEffectiveMs: before.effectiveNowMs, afterEffectiveMs: after.effectiveNowMs,
    deltaMs: Number.isFinite(before.effectiveNowMs) && Number.isFinite(after.effectiveNowMs) ? after.effectiveNowMs - before.effectiveNowMs : null,
    error: adv?.error ?? after.error ?? null,
  };
  summary?.clock?.push(entry);
  if (!adv?.ok || !after.ok) return { ok: false, reason: `advance:${adv?.error ?? after.error ?? "failed"}`, before, after, adv };
  if (!(after.effectiveNowMs > before.effectiveNowMs)) return { ok: false, reason: "advance-not-reflected", before, after, adv };
  return { ok: true, realmId: rid, beforeMs: before.effectiveNowMs, afterMs: after.effectiveNowMs, deltaMs: after.effectiveNowMs - before.effectiveNowMs, before, after };
}

/** 读 propertyView 建筑储物/货仓（estate.storage[ledgerSlot]）。 */
export async function readEstateStorage(page, plot, ledgerSlot) {
  const view = await readPropertyView(page, plot);
  const st = storageOf(view, ledgerSlot);
  return { ok: Boolean(view?.estate), freight: st.freight, items: st.items, safe: st.safe, cash: st.cash, version: Number(view?.estate?.version ?? NaN), view };
}

/** 轮询 propertyView 货仓/储物直到 predicate(freight, items) 为真（缓存不更新时 openPropertyView 兜底一次）。 */
export async function waitEstateStorage(page, plot, ledgerSlot, predicate, { timeoutMs = 9_000, pollMs = 200, label = "g3-estate-storage" } = {}) {
  const read = async () => readEstateStorage(page, plot, ledgerSlot);
  let res = await pollUntil(read, (s) => Boolean(s?.ok && predicate(s.freight, s.items, s)), { timeoutMs: Math.min(timeoutMs, 5_000), pollMs, label, log: false });
  if (!res.ok) {
    await refreshPropertyView(page, plot, { timeoutMs: 3_500 }).catch(() => null);
    res = await pollUntil(read, (s) => Boolean(s?.ok && predicate(s.freight, s.items, s)), { timeoutMs: 3_500, pollMs, label: `${label}:refresh`, log: false });
  }
  const state = res.value ?? res.last ?? (await read());
  return { ok: res.ok, state, freight: state.freight ?? {}, items: state.items ?? {}, reason: res.ok ? null : "storage-wait-timeout" };
}

/** 读自有地块运行态某工作台 job 列表（client 镜像的 server 投影；estates.ts:38-69）。 */
export async function readBenchRuntime(page, { buildingUid = null, benchItem = null, plot = null } = {}) {
  return page.evaluate((cfg) => {
    const g = window.__game?.link?.g ?? window.__game;
    if (!g) return { ok: false, reason: "no-game" };
    const p = g.p ?? null; const base = g.s?.sys?.base ?? null;
    let plotId = cfg.plot || g.profile?.sys?.homes?.plotId || p?.onlineHomestead?.plotId || null;
    if (!plotId && base?.plots) {
      const self = g.realm?.openid ?? g.openid ?? null;
      for (const k of Object.keys(base.plots)) if (base.plots[k]?.tenant === self) { plotId = k; break; }
    }
    const buildings = (base?.plots && plotId && base.plots[plotId]?.buildings) || [];
    const b = (cfg.buildingUid && buildings.find((x) => x.uid === cfg.buildingUid))
      || (cfg.benchItem && buildings.find((x) => (x.benches ?? []).some((bn) => bn.item === cfg.benchItem)))
      || null;
    const bench = b && cfg.benchItem ? ((b.benches ?? []).find((bn) => bn.item === cfg.benchItem) ?? null) : null;
    return {
      ok: Boolean(b), plotId, version: Number(base?.plots?.[plotId]?.version ?? NaN),
      building: b ? { uid: b.uid ?? null, item: b.item ?? null, slot: b.slot ?? null, ledgerSlot: b.ledgerSlot ?? null } : null,
      bench: bench ? {
        uid: bench.uid ?? null, item: bench.item ?? null, ledgerSlot: bench.ledgerSlot ?? null,
        jobs: (bench.jobs ?? []).map((j, i) => ({
          index: i, seq: j.seq ?? null, kind: j.kind ?? null, input: j.input ?? null, output: j.output ?? null,
          remainingH: Number(j.remaining ?? 0), totalH: Number(j.total ?? 0),
          ledgerLane: Number.isInteger(j.ledgerLane) ? j.ledgerLane : null, jobId: j.jobId ?? null,
        })),
      } : null,
      benches: (b?.benches ?? []).map((x) => ({ uid: x.uid ?? null, item: x.item ?? null, ledgerSlot: x.ledgerSlot ?? null })),
    };
  }, { buildingUid, benchItem, plot }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
}

/** 读 workbench 面板 DOM（#ui .panel[data-panel="bench"] [data-rn-component="workbench-view"]）。 */
export async function readWorkbenchPanel(page) {
  return page.evaluate(() => {
    const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panels = [...document.querySelectorAll('#ui .panel[data-panel="bench"]')].filter(vis);
    const panel = panels.at(-1) ?? null;
    if (!panel) return { open: false, viewVisible: false, title: "", tiles: [], sections: [], primary: { visible: false, text: "", disabled: true }, inspector: null, bodyText: "", alerts: [] };
    const views = [...panel.querySelectorAll('[data-rn-component="workbench-view"]')].filter(vis);
    const view = views[0] ?? null;
    const scope = view ?? panel;
    const tiles = [...scope.querySelectorAll('button.rn-pc-station-tile[data-tile]')].map((el) => {
      const tile = el.dataset.tile || "";
      const name = tx(el.querySelector(".rn-pc-station-tile-name"));
      const state = tx(el.querySelector(".rn-pc-station-tile-meta"));
      return { tile, name, state, tone: el.dataset.tone || "", picked: el.dataset.picked === "true" || el.getAttribute("aria-pressed") === "true", disabled: el.disabled === true };
    });
    const sections = [...scope.querySelectorAll(".rn-pc-station-stage[data-section-id]")].map((sec) => ({
      id: sec.dataset.sectionId || "",
      title: tx(sec.querySelector(".rn-pc-station-stage-title")),
      tiles: [...sec.querySelectorAll('button.rn-pc-station-tile[data-tile]')].map((el) => el.dataset.tile || ""),
    }));
    const primaryEl = [...panel.querySelectorAll(".rn-pc-station-panel-primary")].filter(vis).at(-1) ?? null;
    const inspEl = [...scope.querySelectorAll(".rn-pc-station-insp")].filter(vis)[0] ?? null;
    return {
      open: true, viewVisible: Boolean(view),
      title: tx(panel.querySelector(".rn-pc-station-panel-title")),
      tiles, sections,
      primary: { visible: Boolean(primaryEl), text: tx(primaryEl), disabled: primaryEl ? primaryEl.disabled === true : true },
      inspector: inspEl ? {
        title: tx(inspEl.querySelector(".rn-pc-station-insp-title")),
        state: tx(inspEl.querySelector(".rn-pc-station-insp-state")),
        actions: [...inspEl.querySelectorAll(".rn-pc-station-insp-actions button")].map((b) => ({ actionId: b.dataset.actionId || "", label: tx(b), disabled: b.disabled === true })),
      } : null,
      bodyText: tx(scope).slice(0, 500),
      alerts: [...panel.querySelectorAll('[role="alert"]')].map(tx).filter(Boolean),
    };
  }).catch(() => ({ open: false, viewVisible: false, title: "", tiles: [], sections: [], primary: { visible: false, text: "", disabled: true }, inspector: null, bodyText: "", alerts: [] }));
}

/** 关闭 bench 面板（Escape，兜底产品面板 API）。 */
export async function closeBenchPanel(page, { timeoutMs = 2_500 } = {}) {
  const isOpen = () => readWorkbenchPanel(page).then((s) => Boolean(s?.open));
  if (!(await isOpen())) return { ok: true, via: "already" };
  await page.bringToFront().catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs, pollMs: 120, label: "g3-close-bench", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("bench"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "g3-close-bench-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 打开某工作台 bench 面板：站建筑 → building 面板 modules 页 → 点中工作台 tile → 主按钮「打开 <name>」→ bench 面板。 */
export async function openBenchPanel(page, { buildingUid, benchItem, testInfo = null, reason = "g3-bench", timeoutMs = 8_000 } = {}) {
  const meta = Object.values(BENCH).find((b) => b.item === benchItem) ?? null;
  if (!meta) return { ok: false, stage: "meta", reason: `unknown-bench:${benchItem}` };
  const stood = await standAtOwnBuilding(page, { uid: buildingUid, testInfo, reason: `${reason}:stand` });
  if (!stood?.ok) return { ok: false, stage: "stand", reason: stood?.reason ?? "stand-failed", stood };
  await closeBenchPanel(page, { timeoutMs: 1_500 }).catch(() => undefined);
  const opened = await openOwnBuildingPanel(page, { option: "modules", uid: buildingUid, testInfo, reason: `${reason}:building-modules` });
  if (!opened?.ok) return { ok: false, stage: "building-panel", reason: opened?.reason ?? "building-modules-not-open", opened };
  const rt = await readBenchRuntime(page, { buildingUid, benchItem });
  const benchUid = rt?.bench?.uid ?? null;
  const tileKey = benchUid ? `bench:${benchUid}` : null;
  let panel = await readBuildingPanel(page);
  const allTiles = (panel.sections ?? []).flatMap((s) => s.tiles ?? []);
  const matchTile = tileKey && allTiles.some((t) => t.tile === tileKey)
    ? tileKey
    : (allTiles.find((t) => t.tile.startsWith("bench:") && (t.name === meta.name || t.state === "工作台"))?.tile ?? null);
  if (!matchTile) return { ok: false, stage: "tile", reason: `bench-tile-not-found(item=${benchItem},benchUid=${benchUid ?? "无"})`, panel, rt };
  const tileLoc = page.locator(`#ui .panel[data-panel="building"] button.rn-pc-station-tile[data-tile="${matchTile}"]`).first();
  try {
    await tileLoc.waitFor({ state: "visible", timeout: 2_500 });
    await tileLoc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, stage: "tile-click", reason: `tile-click:${String(err?.message ?? err).slice(0, 120)}`, tileKey: matchTile, panel };
  }
  const picked = await pollUntil(() => readBuildingPanel(page), (p) => Boolean((p?.sections ?? []).flatMap((s) => s.tiles ?? []).some((t) => t.tile === matchTile && t.picked)), {
    timeoutMs: 4_000, pollMs: 130, label: `${reason}:bench-tile-picked`, log: false,
  });
  if (!picked.ok) return { ok: false, stage: "tile-not-picked", reason: "bench-tile-not-picked", tileKey: matchTile, panel: picked.last ?? panel };
  const prim = await pollUntil(() => readBuildingPanel(page), (p) => Boolean(p?.primary?.visible && !p.primary.disabled && /打开/.test(String(p.primary.text || ""))), {
    timeoutMs: 4_000, pollMs: 150, label: `${reason}:bench-open-primary`, log: false,
  });
  if (!prim.ok) return { ok: false, stage: "building-primary", reason: `building-primary-not-open(primary=${prim.last?.primary?.text ?? "无"})`, tileKey: matchTile, panel: prim.last ?? panel };
  const pbtn = page.locator('#ui .panel[data-panel="building"] .rn-pc-station-panel-primary').first();
  try {
    await pbtn.click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, stage: "building-primary-click", reason: String(err?.message ?? err).slice(0, 140), tileKey: matchTile };
  }
  const wb = await pollUntil(() => readWorkbenchPanel(page), (s) => Boolean(s && s.open && s.viewVisible), { timeoutMs, pollMs: 150, label: `${reason}:bench-open`, log: false });
  const wpanel = wb.value ?? (await readWorkbenchPanel(page));
  if (!wb.ok) return { ok: false, stage: "bench-panel", reason: `bench-panel-not-open(tiles=${(wpanel.tiles ?? []).length})`, tileKey: matchTile, panel: wpanel };
  return { ok: true, stage: "open", tileKey: matchTile, benchUid, panel: wpanel };
}

/** 在 bench 面板点选 tile（input:<id> 或 job:<lane>）并等 picked。 */
export async function selectWorkbenchTile(page, tileKey, { timeoutMs = 4_000 } = {}) {
  const loc = page.locator(`#ui .panel[data-panel="bench"] button.rn-pc-station-tile[data-tile="${tileKey}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, reason: `tile-click:${String(err?.message ?? err).slice(0, 120)}`, panel: await readWorkbenchPanel(page) };
  }
  const res = await pollUntil(() => readWorkbenchPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey && t.picked)), {
    timeoutMs, pollMs: 130, label: `g3-wb-tile:${tileKey}`, log: false,
  });
  const panel = res.last ?? (await readWorkbenchPanel(page));
  return { ok: res.ok, panel, reason: res.ok ? null : "tile-not-picked" };
}

/** 读 bench 面板主按钮（可见且未禁用才点击）；返回点击结果与文本。 */
export async function clickWorkbenchPrimary(page, { timeoutMs = 3_000 } = {}) {
  const panel = await readWorkbenchPanel(page);
  if (!panel?.open) return { ok: false, reason: "bench-panel-not-open", panel };
  if (!panel.primary?.visible) return { ok: false, reason: "primary-missing", panel };
  if (panel.primary.disabled) return { ok: false, reason: `primary-disabled(${panel.primary.text || "无"})`, panel };
  const loc = page.locator("#ui .panel[data-panel=\"bench\"] .rn-pc-station-panel-primary").first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: timeoutMs });
  } catch (err) {
    return { ok: false, reason: `primary-click:${String(err?.message ?? err).slice(0, 140)}`, panel };
  }
  return { ok: true, text: panel.primary.text || "", panel };
}

/**
 * 在 bench 面板投料生产：点选 input:<inputId> → 主按钮「生产」→ 等 runtime job 出现且车辆货物栏对应输入 -1。
 * 返回 { ok, stage, reason, before, after, panel, primaryText }。
 */
export async function produceOnBench(page, { vehicleId = null, vehicleUid = null, buildingUid = null, benchItem, inputId, testInfo = null, reason = "g3-produce", timeoutMs = 12_000 } = {}) {
  if (!benchItem || !inputId) return { ok: false, stage: "args", reason: "missing-bench-or-input" };
  const panel0 = await readWorkbenchPanel(page);
  if (!panel0?.open) return { ok: false, stage: "panel", reason: "bench-panel-not-open", panel: panel0 };
  const rt0 = await readBenchRuntime(page, { buildingUid, benchItem });
  if (!rt0?.bench) return { ok: false, stage: "runtime", reason: `bench-runtime-missing(${benchItem})`, rt0 };
  const jobsBefore = rt0.bench.jobs ?? [];
  const asset0 = await readAccountAssets(page);
  const veh0 = (asset0.sceneVehicles ?? []).find((v) => (vehicleId && v.id === vehicleId) || (vehicleUid && v.uid === vehicleUid)) ?? null;
  const vehCargoBefore = veh0 ? (veh0.cargo ?? []).filter((id) => id === inputId).length : null;
  const sel = await selectWorkbenchTile(page, `input:${inputId}`, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select-input", reason: sel.reason, panel: sel.panel, before: { jobsBefore, vehCargoBefore } };
  const panelSel = await pollUntil(() => readWorkbenchPanel(page), (p) => Boolean(p?.primary?.visible && !p.primary.disabled && /生产/.test(String(p.primary.text || ""))), {
    timeoutMs: 3_500, pollMs: 150, label: `${reason}:produce-primary`, log: false,
  });
  const panelReady = panelSel.value ?? (await readWorkbenchPanel(page));
  if (!panelSel.ok) return { ok: false, stage: "primary", reason: `produce-primary-not-ready(primary=${panelReady?.primary?.text ?? "无"},disabled=${panelReady?.primary?.disabled ?? "?"})`, panel: panelReady, before: { jobsBefore, vehCargoBefore } };
  const click = await clickWorkbenchPrimary(page, { timeoutMs: 3_000 });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason, panel: click.panel, before: { jobsBefore, vehCargoBefore } };
  const produced = await pollUntil(async () => {
    const [rt, assets] = await Promise.all([
      readBenchRuntime(page, { buildingUid, benchItem }),
      readAccountAssets(page),
    ]);
    return { rt, assets };
  }, (s) => {
    const jobs = s?.rt?.bench?.jobs ?? [];
    if (jobs.length <= jobsBefore.length) return false;
    if (!jobs.some((j) => j.input === inputId)) return false;
    if (vehCargoBefore !== null) {
      const v = (s.assets.sceneVehicles ?? []).find((x) => (vehicleId && x.id === vehicleId) || (vehicleUid && x.uid === vehicleUid)) ?? null;
      const now = v ? (v.cargo ?? []).filter((id) => id === inputId).length : -1;
      if (now !== vehCargoBefore - 1) return false;
    }
    return true;
  }, { timeoutMs, pollMs: 220, label: `${reason}:job-start`, log: false });
  const rtAfter = produced.value?.rt ?? (await readBenchRuntime(page, { buildingUid, benchItem }));
  const assetsAfter = produced.value?.assets ?? (await readAccountAssets(page));
  const vAfter = (assetsAfter.sceneVehicles ?? []).find((v) => (vehicleId && v.id === vehicleId) || (vehicleUid && v.uid === vehicleUid)) ?? null;
  const vehCargoAfter = vAfter ? (vAfter.cargo ?? []).filter((id) => id === inputId).length : null;
  const jobsAfter = rtAfter?.bench?.jobs ?? [];
  const newJobs = jobsAfter.filter((j) => !jobsBefore.some((b) => b.seq === j.seq && b.ledgerLane === j.ledgerLane));
  const panelAfter = await readWorkbenchPanel(page);
  return {
    ok: produced.ok, stage: produced.ok ? "started" : "wait-job",
    reason: produced.ok ? null : `job-not-started(jobs=${jobsBefore.length}->${jobsAfter.length},veh=${vehCargoBefore ?? "?"}->${vehCargoAfter ?? "?"})`,
    primaryText: click.text ?? panelReady.primary?.text ?? "",
    before: { jobs: jobsBefore, vehCargo: vehCargoBefore, cash: asset0.cash },
    after: { jobs: jobsAfter, newJobs, vehCargo: vehCargoAfter },
    panel: panelAfter, rt: rtAfter,
  };
}

/** 等某工作台 job 满足 predicate(jobs, rt)（默认：指定 lane 或任一 job remaining≤0）。 */
export async function waitBenchJobs(page, { buildingUid = null, benchItem, predicate, timeoutMs = 15_000, pollMs = 250, label = "g3-bench-wait" } = {}) {
  const res = await pollUntil(() => readBenchRuntime(page, { buildingUid, benchItem }), (s) => Boolean(s?.bench && predicate(s.bench.jobs ?? [], s)), {
    timeoutMs, pollMs, label, log: false,
  });
  const state = res.value ?? res.last ?? (await readBenchRuntime(page, { buildingUid, benchItem }));
  return { ok: res.ok, state, jobs: state?.bench?.jobs ?? [], reason: res.ok ? null : "bench-wait-timeout" };
}

/**
 * 在已打开的 bench 面板领取指定 job：点选 job:<lane> → 主按钮「领取」→ 等 runtime job 消失 + propertyView 货仓增量满足 predicate。
 * 返回 { ok, stage, reason, jobsBefore, jobsAfter, freightBefore, freightAfter, panel }。
 */
export async function collectBenchJob(page, { plot, ledgerSlot, buildingUid = null, benchItem, lane, prevJobs = null, freightPredicate = null, testInfo = null, reason = "g3-collect", timeoutMs = 14_000 } = {}) {
  const panel0 = await readWorkbenchPanel(page);
  if (!panel0?.open) return { ok: false, stage: "panel", reason: "bench-panel-not-open", panel: panel0 };
  const rt0 = await readBenchRuntime(page, { buildingUid, benchItem });
  const jobsBefore = prevJobs ?? (rt0?.bench?.jobs ?? []);
  const jobKey = `job:${lane}`;
  const sel = await selectWorkbenchTile(page, jobKey, { timeoutMs: 4_000 });
  if (!sel.ok) return { ok: false, stage: "select-job", reason: sel.reason, panel: sel.panel, jobsBefore };
  const prim = await pollUntil(() => readWorkbenchPanel(page), (p) => Boolean(p?.primary?.visible && !p.primary.disabled && /领取/.test(String(p.primary.text || ""))), {
    timeoutMs: 3_500, pollMs: 150, label: `${reason}:collect-primary`, log: false,
  });
  const pReady = prim.value ?? (await readWorkbenchPanel(page));
  if (!prim.ok) return { ok: false, stage: "primary", reason: `collect-primary-not-ready(primary=${pReady?.primary?.text ?? "无"},tiles=${JSON.stringify((pReady?.tiles ?? []).map((t) => ({ k: t.tile, s: t.state })))})`, panel: pReady, jobsBefore };
  const before = await readEstateStorage(page, plot, ledgerSlot);
  const click = await clickWorkbenchPrimary(page, { timeoutMs: 3_000 });
  if (!click.ok) return { ok: false, stage: "click", reason: click.reason, panel: click.panel, jobsBefore };
  const removed = await pollUntil(() => readBenchRuntime(page, { buildingUid, benchItem }), (s) => Boolean(s?.bench && !(s.bench.jobs ?? []).some((j) => j.ledgerLane === lane)), {
    timeoutMs, pollMs: 220, label: `${reason}:job-removed`, log: false,
  });
  const rtAfter = removed.value ?? (await readBenchRuntime(page, { buildingUid, benchItem }));
  const jobsAfter = rtAfter?.bench?.jobs ?? [];
  let waitRes = { ok: true, freight: before.freight, items: before.items };
  if (typeof freightPredicate === "function") {
    waitRes = await waitEstateStorage(page, plot, ledgerSlot, freightPredicate, { timeoutMs: 8_000, label: `${reason}:freight-after` });
  }
  const panelAfter = await readWorkbenchPanel(page);
  const ok = removed.ok && waitRes.ok;
  return {
    ok, stage: ok ? "collected" : (!removed.ok ? "job-removed-wait" : "freight-wait"),
    reason: ok ? null : (!removed.ok ? "job-not-removed" : "freight-not-increased"),
    jobsBefore, jobsAfter, freightBefore: before.freight, itemsBefore: before.items, freightAfter: waitRes.freight, itemsAfter: waitRes.items,
    panel: panelAfter, primaryText: click.text ?? pReady.primary?.text ?? "",
  };
}

/** 清理/自愈工作台残留 job：未完成则推进服务器时钟，逐個领取清空（避免残留阻塞后续运行）。 */
export async function clearBenchJobs(page, { plot, ledgerSlot, buildingUid, benchItem, summary = null, testInfo = null, why = "G3", maxJobs = 4 } = {}) {
  const cleared = [];
  for (let i = 0; i < maxJobs; i += 1) {
    let rt = await readBenchRuntime(page, { buildingUid, benchItem });
    if (!rt?.bench) return { ok: false, reason: `bench-runtime-missing(${benchItem})`, cleared };
    let jobs = rt.bench.jobs ?? [];
    if (!jobs.length) return { ok: true, cleared };
    const job = jobs[0];
    if (job.remainingH > 0) {
      const ms = Math.ceil(job.remainingH * 3600 * 1000) + 15_000;
      const adv = await advanceRealmClock(page, ms, { summary, why: `${why}:cleanup-job` });
      if (!adv.ok) return { ok: false, reason: `cleanup-clock:${adv.reason}`, cleared };
      const done = await waitBenchJobs(page, { buildingUid, benchItem, predicate: (js) => js.every((j) => j.remainingH <= 0), timeoutMs: 16_000, label: `${why}:cleanup-done` });
      if (!done.ok) return { ok: false, reason: "cleanup-job-not-done", cleared, jobs: done.jobs };
      jobs = done.jobs;
    }
    if (!(await readWorkbenchPanel(page)).open) {
      const op = await openBenchPanel(page, { buildingUid, benchItem, testInfo, reason: `${why}:cleanup-open` });
      if (!op.ok) return { ok: false, reason: `cleanup-open:${op.reason}`, cleared };
    }
    const lane = jobs[0].ledgerLane ?? 0;
    const col = await collectBenchJob(page, {
      plot, ledgerSlot, buildingUid, benchItem, lane,
      reason: `${why}:cleanup-collect`,
      freightPredicate: (fr, it) => Boolean(fr && it),
    });
    cleared.push({ lane, ok: col.ok, reason: col.reason ?? null });
    if (!col.ok) return { ok: false, reason: `cleanup-collect:${col.reason}`, cleared };
  }
  return { ok: false, reason: "cleanup-max-jobs", cleared };
}

/**
 * 确保自有芯片车间 + 指定工作台/升级件已安装（setup：无车间用 B 土地规划安装；缺模块用产品命令 base.install）。
 * 前置：已在自有据点、包中可能有 GM 补齐的 bld_chemlab/bench 物品。
 * 返回 { ok, plot, chemlabUid, chemlabSlot, installed, setupActions, reason }。
 */
export async function ensureProductionSetup(page, { benches = [], summary = null, testInfo = null, why = "G3" } = {}) {
  const setupActions = [];
  const rt0 = await readBaseRuntime(page);
  if (!rt0?.ok) return { ok: false, reason: rt0?.reason ?? "runtime-unreadable", setupActions };
  const plot = rt0.plotId;
  let positioned = false;
  const homeB = (rt0.buildings ?? []).find((b) => ["bld_trailer", "bld_cabin", "bld_mansion"].includes(b.item) && b.panel)
    ?? (rt0.buildings ?? []).find((b) => b.panel) ?? null;
  if (homeB) {
    const st = await standAtOwnBuilding(page, { uid: homeB.uid, testInfo, reason: `${why}:setup-stand` });
    positioned = Boolean(st?.ok);
  }
  if (!positioned) {
    const tp = await tpInsidePlot(page, plot, { testInfo, reason: `${why}:setup-tp` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    positioned = Boolean(tp?.ok);
  }
  if (!positioned) return { ok: false, reason: "cannot-stand-own-plot", setupActions };
  let ledger = await readBuildLedger(page, plot, { refresh: true });
  if (!ledger?.ok) return { ok: false, reason: "ledger-unreadable", setupActions };
  const estate = ledger.estate;
  const findChemSlot = (es) => Object.entries(es?.buildings ?? {}).find(([, item]) => item === "bld_chemlab")?.[0] ?? null;
  let chemlabSlot = findChemSlot(estate);
  if (!chemlabSlot) {
    const inv = await readInvCounts(page);
    if ((inv.bld_chemlab ?? 0) < 1) return { ok: false, reason: "no-chemlab-item-in-bag", setupActions };
    const free = freeAnnexSlots(rt0, estate);
    const slot = free[0] ?? null;
    if (!slot) return { ok: false, reason: "no-free-annex-slot-for-chemlab", setupActions };
    const opened = await openBuildPanelByB(page, { testInfo, reason: `${why}:setup-b-chemlab` });
    if (!opened.ok) return { ok: false, reason: `b-panel:${opened.reason}`, setupActions };
    const install = await installBuildingViaBuildPanel(page, { plot, slot, id: "bld_chemlab", name: CHEMLAB_NAME, testInfo, timeoutMs: 25_000 });
    setupActions.push({ action: `building.bld_chemlab(slot=${slot})`, ok: install.ok === true, reason: install.reason ?? null, elapsedMs: install.elapsedMs ?? null });
    if (!install.ok) return { ok: false, reason: `chemlab-install:${install.reason ?? "failed"}`, setupActions, install };
    await pollUntil(() => readBaseRuntime(page), (r) => Boolean((r?.buildings ?? []).some((b) => b.item === "bld_chemlab" && b.panel)), {
      timeoutMs: 12_000, pollMs: 250, label: `${why}:setup-chemlab-runtime`, log: false,
    }).catch(() => undefined);
    ledger = await readBuildLedger(page, plot, { refresh: true });
    if (!ledger?.ok) return { ok: false, reason: "ledger-unreadable-after-chemlab", setupActions };
    chemlabSlot = findChemSlot(ledger.estate);
    if (!chemlabSlot) return { ok: false, reason: "chemlab-not-in-ledger", setupActions };
  }
  const rtChem = await readBaseRuntime(page);
  let chemlab = (rtChem?.buildings ?? []).find((b) => b.item === "bld_chemlab" && b.panel) ?? null;
  if (!chemlab) {
    await pollUntil(() => readBaseRuntime(page), (r) => Boolean((r?.buildings ?? []).some((b) => b.item === "bld_chemlab" && b.panel)), {
      timeoutMs: 8_000, pollMs: 250, label: `${why}:setup-chemlab-runtime2`, log: false,
    }).catch(() => undefined);
    chemlab = (await readBaseRuntime(page))?.buildings?.find((b) => b.item === "bld_chemlab" && b.panel) ?? null;
  }
  if (!chemlab?.uid) return { ok: false, reason: "chemlab-runtime-not-mounted", setupActions };
  const stood = await standAtOwnBuilding(page, { uid: chemlab.uid, testInfo, reason: `${why}:setup-chemlab-stand` });
  if (!stood?.ok) return { ok: false, reason: `chemlab-stand:${stood?.reason ?? "failed"}`, setupActions };
  // 安装顺序：普通工作台先于升级件（lab_scale 依赖 labtable 父台）
  const order = { bench_reactor_1: 0, bench_freezer_1: 1, bench_labtable: 2, lab_scale: 3 };
  const wanted = [...new Set(benches)].sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9));
  const installed = [];
  for (const benchItem of wanted) {
    let l = await readBuildLedger(page, plot, { refresh: true });
    if (!l?.ok) return { ok: false, reason: "ledger-unreadable-bench", setupActions, installed };
    const hasInLedger = Object.entries(l.estate?.buildings ?? {}).some(([slot, item]) => item === benchItem && l.estate?.parents?.[slot] === chemlabSlot);
    if (hasInLedger) {
      await pollUntil(() => readBenchRuntime(page, { buildingUid: chemlab.uid, benchItem }), (s) => Boolean(s?.bench), {
        timeoutMs: 8_000, pollMs: 250, label: `${why}:setup-bench-runtime:${benchItem}`, log: false,
      }).catch(() => undefined);
      installed.push({ item: benchItem, via: "reused" });
      continue;
    }
    const inv = await readInvCounts(page);
    if ((inv[benchItem] ?? 0) < 1) return { ok: false, reason: `bench-item-missing(${benchItem})`, setupActions, installed };
    const ack = await page.evaluate((cfg) => {
      return new Promise((resolve) => {
        const g = window.__game?.link?.g ?? window.__game;
        if (!g || typeof g.act !== "function") { resolve({ ok: false, error: "no-game" }); return; }
        let done = false;
        const finish = (err) => { if (done) return; done = true; resolve({ ok: !err, error: err ? String(err) : null }); };
        const timer = setTimeout(() => finish("command-timeout"), cfg.timeoutMs);
        try {
          g.act("base.install", { uid: cfg.uid, id: cfg.id }, (err) => { clearTimeout(timer); finish(err); });
        } catch (e) { clearTimeout(timer); finish(String(e?.message ?? e)); }
      });
    }, { uid: chemlab.uid, id: benchItem, timeoutMs: 12_000 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    if (!ack?.ok) {
      setupActions.push({ action: `module.${benchItem}`, ok: false, error: ack?.error ?? "ack-failed", via: "product-command:base.install" });
      return { ok: false, reason: `install-${benchItem}:${ack?.error ?? "failed"}`, setupActions, installed };
    }
    const predOk = await refreshPropertyView(page, plot, {
      predicate: (v) => Object.entries(v?.estate?.buildings ?? {}).some(([slot, item]) => item === benchItem && v.estate?.parents?.[slot] === chemlabSlot),
      timeoutMs: 12_000,
    });
    if (!predOk?.ok) {
      setupActions.push({ action: `module.${benchItem}`, ok: false, error: "ledger-parent-not-observed", via: "product-command:base.install" });
      return { ok: false, reason: `install-ledger-wait:${benchItem}`, setupActions, installed };
    }
    const rtWait = await pollUntil(() => readBenchRuntime(page, { buildingUid: chemlab.uid, benchItem }), (s) => Boolean(s?.bench), {
      timeoutMs: 10_000, pollMs: 250, label: `${why}:setup-bench-runtime-after:${benchItem}`, log: false,
    });
    setupActions.push({ action: `module.${benchItem}`, ok: rtWait.ok, via: "product-command:base.install", reason: rtWait.ok ? null : "runtime-bench-not-projected" });
    if (!rtWait.ok) return { ok: false, reason: `install-runtime-wait:${benchItem}`, setupActions, installed };
    installed.push({ item: benchItem, via: "product-command:base.install" });
  }
  if (summary) (summary.setup ??= []).push(...setupActions);
  return { ok: true, plot, chemlabUid: chemlab.uid, chemlabSlot, installed, setupActions };
}

/** 确保场景内有自有（uid 在 g.p.vehicles）且有货位的车辆：停车终端「租车/召唤车辆」产品路径。 */
export async function ensureOwnedVehicle(page, { summary = null, testInfo = null, why = "G3", minCargoCap = 1 } = {}) {
  const pickOwnedInScene = (assets) => (assets.sceneVehicles ?? []).find((v) => v.uid && !v.destroyed && v.cargoCap >= minCargoCap
    && (assets.ownedVehicles ?? []).some((ov) => ov.uid === v.uid)) ?? null;
  let assets = await readAccountAssets(page);
  if (!assets?.ok) return { ok: false, reason: assets?.reason ?? "assets-unreadable" };
  let inScene = pickOwnedInScene(assets);
  if (inScene && assets.vehicleUid === inScene.uid) return { ok: true, source: "existing", vehicle: inScene, assets };
  if (inScene && assets.vehicleUid !== inScene.uid) {
    const sel = await page.evaluate((uid) => {
      const g = window.__game?.link?.g ?? window.__game;
      const err = g?.act?.("economy.selectVehicle", { uid });
      return { ok: !err, error: err ? String(err) : null };
    }, inScene.uid).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    await page.waitForTimeout(400).catch(() => undefined);
    assets = await readAccountAssets(page);
    inScene = pickOwnedInScene(assets);
    if (inScene && assets.vehicleUid === inScene.uid) return { ok: true, source: "select-existing", vehicle: inScene, assets, sel };
  }
  const target = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const it = (l?.inter ?? []).find((x) => x?.kind === "parking");
    return it ? { id: it.id, kind: "parking", x: Number(it.x), z: Number(it.z), y: Number(it.yOffset ?? it.y ?? 0), label: it.label ?? "停车终端" } : null;
  }).catch(() => null);
  if (!target) return { ok: false, reason: "parking-terminal-not-found" };
  const stand = await prepareCityLootStand(page, target, { distance: 1.4, timeoutMs: 8_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target };
  const menu = await readInteraction(page, target.id);
  const options = menu?.options ?? [];
  const opt = options.find((o) => o.id === "rent" && !o.blocked)
    ?? options.find((o) => o.id === "summon" && !o.blocked) ?? null;
  if (!opt) return { ok: false, reason: `no-rent-or-summon-option(options=${options.map((o) => `${o.id}${o.blocked ? ":blocked" : ""}`).join(",") || "无"})`, menu, target };
  const actRes = await actInteraction(page, target.id, opt.id);
  const waited = await pollUntil(async () => {
    const a = await readAccountAssets(page);
    const v = pickOwnedInScene(a);
    return { a, v };
  }, (s) => Boolean(s?.v && s.a.vehicleUid === s.v.uid && s.v.cargoCap >= minCargoCap), { timeoutMs: 10_000, pollMs: 250, label: `${why}:vehicle-ready`, log: false });
  const finalAssets = waited.value?.a ?? (await readAccountAssets(page));
  const vehicle = waited.value?.v ?? pickOwnedInScene(finalAssets);
  summary?.gm?.push({ action: `停车终端${opt.id === "rent" ? "免费租车" : "召唤车辆"}（setup 载具投料载体）`, ok: Boolean(waited.ok), option: opt.id, vehicle: vehicle?.id ?? null, uid: vehicle?.uid ?? null, error: actRes?.ok === false ? actRes.reason ?? "act-failed" : null });
  if (!waited.ok || !vehicle) return { ok: false, reason: `vehicle-not-ready(option=${opt.id},menu=${options.map((o) => o.id).join("/")})`, target, menu, act: actRes, assets: finalAssets };
  return { ok: true, source: opt.id === "rent" ? "rent" : "summon", vehicle, assets: finalAssets, menu, act: actRes, target };
}

/** 切换红名为 criminal（供 cargo 装车）；spec 需先 beginGodGuard，并在 finally restoreIdentity + restoreGodGuard。 */
export async function ensureCriminalForCargo(page, { summary = null, testInfo = null, why = "G3" } = {}) {
  const st = await readMaskState(page);
  if (!st) return { ok: false, reason: "mask-state-unreadable", baselineIdentity: null };
  const baselineIdentity = st.identity ?? null;
  if (st.identity === "criminal") return { ok: true, baselineIdentity, already: true };
  const gm = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const waited = await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.identity === "criminal"), { timeoutMs: 8_000, pollMs: 200, label: `${why}:identity-criminal`, log: false });
  summary?.gm?.push({ action: "GM switchIdentity(criminal)（setup：搬运货物需红名，配合 god-guard）", ok: waited.ok && gm?.ok !== false, error: gm?.error ?? null });
  return { ok: waited.ok, baselineIdentity, already: false, gm, state: waited.last ?? null, reason: waited.ok ? null : "identity-not-criminal" };
}

/** 恢复身份到基线（civilian/criminal/police 由 mask.restoreIdentity 处理），供 spec finally 在 restoreGodGuard 之前调用。 */
export async function restoreIdentityBaseline(page, baselineIdentity, { summary = null, why = "G3" } = {}) {
  const target = baselineIdentity || "civilian";
  const res = await restoreIdentity(page, target).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  summary?.gm?.push({ action: `恢复身份到基线(${target})`, ok: res?.ok === true, method: res?.method ?? null, identity: res?.identity ?? null });
  return res;
}

/** 读本据点走私船坞寄存架库存（settlementExchangeState.exchangeCargo[settlementId]）。 */
export async function readExchangeStock(page, settlementId, cargoId = null) {
  return page.evaluate(({ sid, cid }) => {
    const g = window.__game?.link?.g ?? window.__game;
    const home = g?.p?.onlineHomestead ?? null;
    const st = home?.base ?? home?.exchange ?? null;
    const arr = (st?.exchangeCargo?.[sid]) ?? (g?.s?.sys?.base?.exchangeCargo?.[sid]) ?? [];
    const counts = {};
    for (const id of arr) counts[id] = (counts[id] ?? 0) + 1;
    return { ok: true, list: [...arr], counts, target: cid ? (counts[cid] ?? 0) : null, revision: Number(st?.exchangeRevision?.[sid] ?? g?.s?.sys?.base?.exchangeRevision?.[sid] ?? 0) };
  }, { sid: settlementId, cid: cargoId }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), list: [], counts: {}, target: null }));
}

/** GM 营地物资（camp1:only:<cargoId>）发放到本据点走私船坞寄存架并等客户端库存可见。 */
export async function supplyCargoToExchange(page, settlementId, cargoId, count, { summary = null, testInfo = null, why = "G3" } = {}) {
  if (!cargoId || !(count >= 1)) return { ok: false, reason: "bad-cargo-args" };
  const before = await readExchangeStock(page, settlementId, cargoId);
  const res = await gmCall(page, "grantSupply", ["camp1", { only: cargoId, count }]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const receipt = res?.data?.supply_receipt ?? res?.data ?? null;
  const line = Array.isArray(receipt?.lines) ? receipt.lines.find((l) => l.id === cargoId) : null;
  const given = Number(line?.given ?? receipt?.cargo_granted ?? 0) || 0;
  const depot = receipt?.depot ?? null; const depotId = receipt?.depotId ?? null;
  summary?.gm?.push({ action: `GM camp1:only:${cargoId} ×${count}（setup 货物到走私船坞）`, ok: res?.ok === true && given > 0, given, depot, depotId, error: res?.error ?? line?.message ?? null });
  if (res?.ok !== true || given <= 0) return { ok: false, reason: `gm-supply-failed(${res?.error ?? line?.message ?? "given-0"})`, res, receipt };
  const waited = await pollUntil(() => readExchangeStock(page, settlementId, cargoId), (s) => Boolean(s?.ok && Number(s.target ?? 0) >= Number(before?.target ?? 0) + given), {
    timeoutMs: 10_000, pollMs: 250, label: `${why}:exchange-stock:${cargoId}`, log: false,
  });
  const after = waited.value ?? (await readExchangeStock(page, settlementId, cargoId));
  return { ok: waited.ok, given, depot, depotId, before, after, reason: waited.ok ? null : "exchange-stock-not-synced" };
}

/** 读销售面板 DOM（#ui .panel[data-panel="salescenter"] [data-rn-component="base-sales-view"]）。 */
export async function readSalesPanel(page) {
  return page.evaluate(() => {
    const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="salescenter"]')].filter(vis).at(-1) ?? null;
    if (!panel) return { open: false, viewVisible: false, title: "", tiles: [], sections: [], inspector: null, primary: { visible: false, text: "", disabled: true }, bodyText: "" };
    const view = [...panel.querySelectorAll('[data-rn-component="base-sales-view"]')].filter(vis)[0] ?? null;
    const scope = view ?? panel;
    const tiles = [...scope.querySelectorAll("button.rn-pc-station-tile[data-tile]")].map((el) => ({
      tile: el.dataset.tile || "", name: tx(el.querySelector(".rn-pc-station-tile-name")),
      state: tx(el.querySelector(".rn-pc-station-tile-meta")), badge: tx(el.querySelector(".rn-pc-station-tile-badge")),
      picked: el.dataset.picked === "true" || el.getAttribute("aria-pressed") === "true", disabled: el.disabled === true,
    }));
    const sections = [...scope.querySelectorAll(".rn-pc-station-stage[data-section-id]")].map((sec) => {
      const emptyEl = [...sec.querySelectorAll(".rn-pc-station-empty")].filter(vis)[0] ?? null;
      return {
        id: sec.dataset.sectionId || "", title: tx(sec.querySelector(".rn-pc-station-stage-title")),
        meta: tx(sec.querySelector(".rn-pc-station-stage-meta")),
        tiles: [...sec.querySelectorAll("button.rn-pc-station-tile[data-tile]")].map((el) => el.dataset.tile || ""),
        emptyVisible: Boolean(emptyEl), emptyText: emptyEl ? tx(emptyEl) : "",
      };
    });
    const stats = [...scope.querySelectorAll(".rn-pc-station-stat")].map((el) => ({
      id: el.dataset.stat || "", label: tx(el.querySelector(".rn-pc-station-stat-k")), value: tx(el.querySelector(".rn-pc-station-stat-v")),
    }));
    const primaryEl = [...panel.querySelectorAll(".rn-pc-station-panel-primary")].filter(vis).at(-1) ?? null;
    const primaryReason = [...panel.querySelectorAll(".rn-pc-station-panel-action .rn-pc-disabled-action-reason")].filter(vis).map(tx).filter(Boolean).join(" ");
    const blockText = [...panel.querySelectorAll(".rn-pc-base-sales-block, .rn-pc-station-block")].filter(vis).map(tx).filter(Boolean).join(" ");
    const inspEl = [...scope.querySelectorAll(".rn-pc-station-insp")].filter(vis)[0] ?? null;
    return {
      open: true, viewVisible: Boolean(view), title: tx(panel.querySelector(".rn-pc-station-panel-title")),
      tiles, sections, stats, blockText,
      primary: { visible: Boolean(primaryEl), text: tx(primaryEl), disabled: primaryEl ? primaryEl.disabled === true : true, reason: primaryReason },
      inspector: inspEl ? { title: tx(inspEl.querySelector(".rn-pc-station-insp-title")), state: tx(inspEl.querySelector(".rn-pc-station-insp-state")),
        actions: [...inspEl.querySelectorAll(".rn-pc-station-insp-actions button")].map((b) => ({ actionId: b.dataset.actionId || "", label: tx(b), disabled: b.disabled === true })) } : null,
      bodyText: tx(scope).slice(0, 600),
    };
  }).catch(() => ({ open: false, viewVisible: false, title: "", tiles: [], sections: [], stats: [], blockText: "", inspector: null, primary: { visible: false, text: "", disabled: true, reason: "" }, bodyText: "" }));
}

/** 关闭 salescenter 面板。 */
export async function closeSalesPanel(page, { timeoutMs = 2_500 } = {}) {
  const isOpen = () => readSalesPanel(page).then((s) => Boolean(s?.open));
  if (!(await isOpen())) return { ok: true, via: "already" };
  await page.bringToFront().catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs, pollMs: 120, label: "g3-close-sales", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("salescenter"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "g3-close-sales-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 站走私船坞终端并打开 salescenter 面板。 */
export async function openSalescenter(page, { testInfo = null, reason = "g3-sales", timeoutMs = 8_000 } = {}) {
  const target = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const it = (l?.inter ?? []).find((x) => x?.kind === "salescenter");
    return it ? { id: it.id, kind: "salescenter", x: Number(it.x), z: Number(it.z), y: Number(it.yOffset ?? it.y ?? 0), label: it.label ?? "走私船坞" } : null;
  }).catch(() => null);
  if (!target) return { ok: false, stage: "target", reason: "salescenter-terminal-not-found" };
  const stand = await prepareCityLootStand(page, target, { distance: 1.4, timeoutMs: 8_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, stage: "stand", reason: `stand:${stand.reason ?? "failed"}`, target, stand };
  const menu = await readInteraction(page, target.id);
  const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? { id: "use" };
  const actRes = await actInteraction(page, target.id, opt.id);
  const opened = await pollUntil(() => readSalesPanel(page), (s) => Boolean(s?.open && s.viewVisible), { timeoutMs, pollMs: 150, label: `${reason}:sales-open`, log: false });
  return { ok: opened.ok, target, stand, menu, act: actRes, panel: opened.value ?? (await readSalesPanel(page)), reason: opened.ok ? null : "sales-panel-not-open" };
}

/** 在销售面板点选 tile 并等 picked。 */
export async function selectSalesTile(page, tileKey, { timeoutMs = 4_000 } = {}) {
  const loc = page.locator(`#ui .panel[data-panel="salescenter"] button.rn-pc-station-tile[data-tile="${tileKey}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, reason: `tile-click:${String(err?.message ?? err).slice(0, 120)}`, panel: await readSalesPanel(page) };
  }
  const res = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey && t.picked)), {
    timeoutMs, pollMs: 130, label: `g3-sales-tile:${tileKey}`, log: false,
  });
  return { ok: res.ok, panel: res.last ?? (await readSalesPanel(page)), reason: res.ok ? null : "tile-not-picked" };
}

/** 点击销售面板主按钮（可选先校验文本 pattern）。 */
export async function clickSalesPrimary(page, { timeoutMs = 3_000, textPattern = null } = {}) {
  const panel = await readSalesPanel(page);
  if (!panel?.open) return { ok: false, reason: "sales-panel-not-open", panel };
  if (!panel.primary?.visible) return { ok: false, reason: "primary-missing", panel };
  if (panel.primary.disabled) return { ok: false, reason: `primary-disabled(${panel.primary.text || "无"})`, panel };
  if (textPattern && !textPattern.test(String(panel.primary.text || ""))) return { ok: false, reason: `primary-text-mismatch(${panel.primary.text || "无"})`, panel };
  const loc = page.locator("#ui .panel[data-panel=\"salescenter\"] .rn-pc-station-panel-primary").first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: timeoutMs });
  } catch (err) {
    return { ok: false, reason: `primary-click:${String(err?.message ?? err).slice(0, 140)}`, panel };
  }
  return { ok: true, text: panel.primary.text || "", panel };
}

/** 点击销售面板 inspector 动作按钮（如 stock tile 的 carry「搬出」）。 */
export async function clickSalesInspectorAction(page, actionId, { timeoutMs = 3_000 } = {}) {
  const panel = await readSalesPanel(page);
  const actBtn = (panel?.inspector?.actions ?? []).find((a) => a.actionId === actionId) ?? null;
  if (!actBtn) return { ok: false, reason: `action-missing(${actionId};actions=${(panel?.inspector?.actions ?? []).map((a) => a.actionId).join("/") || "无"})`, panel };
  if (actBtn.disabled) return { ok: false, reason: `action-disabled(${actionId})`, panel };
  const loc = page.locator(`#ui .panel[data-panel="salescenter"] .rn-pc-station-insp-actions button[data-action-id="${actionId}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: timeoutMs });
  } catch (err) {
    return { ok: false, reason: `action-click:${String(err?.message ?? err).slice(0, 140)}`, panel };
  }
  return { ok: true, actionId, label: actBtn.label, panel };
}

/** 读 confirmDialog（#ui .panel[data-panel="confirmDialog"]）。 */
export async function readConfirmDialog(page) {
  return page.evaluate(() => {
    const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="confirmDialog"]')].filter(vis).at(-1) ?? null;
    if (!panel) return { open: false, title: "", bodyText: "", buttons: [], hotkeys: "", text: "" };
    const root = panel.querySelector('[data-rn-component="duty-confirm-dialog"]') ?? panel;
    const buttons = [...root.querySelectorAll("button[data-role], button")].map((b) => ({ role: b.dataset.role || "", text: tx(b), disabled: b.disabled === true })).filter((b) => b.text);
    return {
      open: true, title: tx(root.querySelector('[class*="title"], h1, h2, h3')),
      bodyText: tx(root).slice(0, 400), buttons,
      hotkeys: [...root.querySelectorAll("[data-hotkey], [class*='hotkey'], kbd, .rn-pc-kbd")].map(tx).filter(Boolean).join(" "),
      text: tx(root).slice(0, 500),
    };
  }).catch(() => ({ open: false, title: "", bodyText: "", buttons: [], hotkeys: "", text: "" }));
}

/** 点 confirmDialog 确认按钮 [data-role="confirm"] 并等弹窗关闭。 */
export async function confirmDialogConfirm(page, { timeoutMs = 6_000, pollMs = 150 } = {}) {
  const before = await readConfirmDialog(page);
  if (!before.open) return { ok: false, reason: "dialog-not-open", dialog: before };
  const btn = page.locator('#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]').first();
  try {
    await btn.waitFor({ state: "visible", timeout: 2_500 });
    await btn.click({ timeout: 3_000 });
  } catch (err) {
    return { ok: false, reason: `confirm-click:${String(err?.message ?? err).slice(0, 140)}`, dialog: before };
  }
  const closed = await pollUntil(() => readConfirmDialog(page), (d) => Boolean(d && d.open === false), { timeoutMs, pollMs, label: "g3-confirm-close", log: false });
  return { ok: closed.ok, reason: closed.ok ? null : "dialog-still-open", dialog: before };
}

/** 用真实 ESC 取消 confirmDialog（产品 confirmDialog 取消为 ESC hotkey，无 cancel 按钮）并等弹窗关闭。 */
export async function confirmDialogCancelEsc(page, { testInfo = null, reason = "g3-confirm-cancel", timeoutMs = 4_000 } = {}) {
  const before = await readConfirmDialog(page);
  if (!before.open) return { ok: false, reason: "dialog-not-open", dialog: before };
  await act(page, async () => { await page.keyboard.press("Escape"); return { key: "Escape" }; }, {
    testInfo, reason, aliveProbe: false, allowPromptMenu: true,
  }).catch(() => undefined);
  const closed = await pollUntil(() => readConfirmDialog(page), (d) => Boolean(d && d.open === false), { timeoutMs, pollMs: 150, label: "g3-confirm-cancel-close", log: false });
  return { ok: closed.ok, via: "escape", dialog: before, reason: closed.ok ? null : "dialog-still-open" };
}

/** 搬出 1 件货物（走私船坞寄存架 → 手持 → 装车），返回各阶段结果。 */
export async function carryOneCargoToVehicle(page, { settlementId, cargoId, vehicleId, testInfo = null, summary = null, why = "G3", reason = "g3-carry", timeoutMs = 12_000 } = {}) {
  if (!cargoId || !vehicleId) return { ok: false, stage: "args", reason: "missing-cargo-or-vehicle" };
  // Capture the vehicle pose before openSalescenter TP: AOI trims distant owned vehicles (aoi.ts:487-503).
  const assetsPre = await readAccountAssets(page);
  const vehicleHint = (assetsPre?.sceneVehicles ?? []).find((v) => v.id === vehicleId || v.uid === vehicleId)
    ?? (assetsPre?.ownedVehicles ?? []).find((v) => v.uid === vehicleId) ?? null;
  const open = await openSalescenter(page, { testInfo, reason: `${reason}:sales-open` });
  if (!open.ok) return { ok: false, stage: "sales-open", reason: open.reason, open };
  const tileKey = `stock:${cargoId}`;
  const tileReady = await pollUntil(() => readSalesPanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === tileKey)), {
    timeoutMs: 5_000, pollMs: 200, label: `${reason}:stock-tile`, log: false,
  });
  if (!tileReady.ok) { await closeSalesPanel(page); return { ok: false, stage: "stock-tile", reason: `stock-tile-missing(${tileKey})`, panel: tileReady.last ?? null }; }
  const sel = await selectSalesTile(page, tileKey, { timeoutMs: 4_000 });
  if (!sel.ok) { await closeSalesPanel(page); return { ok: false, stage: "tile-select", reason: sel.reason, panel: sel.panel }; }
  const carry = await clickSalesInspectorAction(page, "carry", { timeoutMs: 3_000 });
  if (!carry.ok) { await closeSalesPanel(page); return { ok: false, stage: "carry-click", reason: carry.reason, panel: carry.panel }; }
  const hand = await pollUntil(() => readAccountAssets(page), (s) => Boolean(s?.ok && s.handCargo === cargoId), {
    timeoutMs: 8_000, pollMs: 200, label: `${reason}:hand-carry`, log: false,
  });
  if (!hand.ok) { await closeSalesPanel(page); return { ok: false, stage: "hand-carry", reason: `hand-cargo-not-${cargoId}(actual=${hand.last?.handCargo ?? "无"})`, assets: hand.last ?? null }; }
  const closed = await closeSalesPanel(page);
  if (!closed.ok) return { ok: false, stage: "sales-close", reason: "sales-panel-not-closed", closed };
  const load = await loadHeldCargoIntoVehicle(page, vehicleId, cargoId, { testInfo, timeoutMs: 10_000, vehicleHint });
  if (!load.ok) return { ok: false, stage: "trunk-load", reason: `trunk-load:${load.reason ?? "failed"}`, load, carry };
  const afterId = load.after?.vehicleId ?? load.after?.uid ?? vehicleId;
  const vstate = await readVehicleCargoState(page, afterId);
  const loaded = Boolean(vstate?.ok && (vstate.cargo ?? []).includes(cargoId) && !vstate.playerCargo);
  return { ok: loaded, stage: loaded ? "loaded" : "verify", reason: loaded ? null : "vehicle-cargo-missing", load, vstate };
}

/** 清理：关面板 + 未用 GM setup 物品按基线回收（其余持久资产记录在 summary.cleanup）。 */
export async function cleanupSetupItems(page, baselineCounts, { summary = null, testInfo = null } = {}) {
  await closeBenchPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
  await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
  const left = await closeVisiblePanels(page).catch(() => []);
  const results = [];
  for (const id of SETUP_ITEM_IDS) {
    const want = Number(baselineCounts?.[id] ?? 0);
    const inv = await readInvCounts(page);
    const cur = inv[id] ?? 0;
    if (cur <= want) { results.push({ id, want, current: cur, ok: cur === want, skipped: true }); continue; }
    const clean = await cleanupItemBaseline(page, id, want, { summary: null, reloadSettlementId: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    results.push({ id, want, current: cur, ok: clean?.ok === true, reason: clean?.reason ?? null });
  }
  return { panelsAfterClose: left, itemCleanups: results };
}

/** 关掉可能残留的 bench/sales/building/build 面板（Escape + 面板 API）。 */
export async function closeAllG3Panels(page, { testInfo = null } = {}) {
  await closeBenchPanel(page, { timeoutMs: 1_800 }).catch(() => undefined);
  await closeSalesPanel(page, { timeoutMs: 1_800 }).catch(() => undefined);
  await closeBuildingPanel(page, { timeoutMs: 1_800 }).catch(() => undefined);
  return closeVisiblePanels(page).catch(() => []);
}

export { readBaseRuntime, readPropertyView, refreshPropertyView, readInvCounts, readAccountAssets as readAssets };
