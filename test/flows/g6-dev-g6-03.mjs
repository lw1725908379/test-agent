/**
 * g6-dev-g6-03（ROW-343）专属 flow：城市撤离资产逐项对账与现金/存款不自动转换能力；
 * 同时作为 G6 城市撤离/资产链共享底层（G6-04 复用）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 玩家资产字段：PlayerState.cash / deposit / inv.slots（core/state.ts）、PlayerState.vehicles / vehicleUid（core/systems/garage.ts:1444-1520）、
 *   Character.cargo / cargoTrace（core/world/entities.ts）；离开城市 `city/index.ts:4369-4385 partLocation/leaveLocation` 只清 wanted/cityRun/USB/存 fixtures，
 *   不转换 cash/deposit；`garage.ts partLocation` 处理随行/收回车辆与后备箱/货物，不扣玩家现金/存款/背包。
 * - 0171 旧固定 800/500 无法在当前 GM 精确设值（`backend/remote/gm.ts:22-25` 只有增量 cash/deposit），按源码口径读取运行时实际基线并断言往返不变。
 * - 现金区投影：`core/systems/city/cashSettlement.ts:174-180 projectCashZoneData`（data.cash 为 active lots remaining 合计）。
 */
import { pollUntil } from "./poll.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import { closePanelSafe } from "./b01-dev-b01-12.mjs";
import {
  lootOneSellableContainer, pickFenceTargets, openFencePanel, stageFenceGoods,
  clickFencePrimary, waitFenceSettlement, prepareCashMenuStand, holdCashClaim,
  readEconomySnapshot, readCashZoneState,
} from "./b02-dev-b02-10.mjs";

export { readEconomySnapshot } from "./b02-dev-b02-10.mjs";
export {
  pickCityExit, readCityExitState, analyzeCityExitMenu, waitCityExitMenu, selectCityExitUse,
  prepareWalkToCityExit, prepareDriveToCityExit, readCityNearbyCars,
  holdCityExitAndObserve, waitArriveMotel, probeFreeMove, readMotelLanding, exitVehicleAndClose,
} from "./g6-dev-g6-02.mjs";

/** 读玩家资产快照（只读权威字段，按 id 件数汇总背包）。 */
export async function readAssetSnapshot(page) {
  const raw = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const p = g?.p ?? null;
    const pl = l?.player ?? null;
    if (!g || !l || !p || !pl) return null;
    const bagCounts = {};
    let bagTotal = 0;
    let filled = 0;
    for (const s of (p.inv?.slots ?? [])) {
      if (!s || !s.id) continue;
      filled += 1;
      const n = Number(s.n) || 0;
      bagTotal += n;
      bagCounts[s.id] = (bagCounts[s.id] ?? 0) + n;
    }
    const vehicles = (p.vehicles ?? []).map((v) => ({
      uid: v.uid ?? null, def: v.def ?? null, rental: v.rental === true,
    }));
    const cargoTrace = pl.cargoTrace ? JSON.parse(JSON.stringify(pl.cargoTrace)) : null;
    return {
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      identity: p.identity ?? null,
      cash: Number.isFinite(Number(p.cash)) ? Number(p.cash) : null,
      deposit: Number.isFinite(Number(p.deposit)) ? Number(p.deposit) : null,
      bankOpen: p.bankOpen === true,
      bagCounts, bagTotal, bagSlotsFilled: filled,
      vehiclesCount: vehicles.length,
      vehicleUids: vehicles.map((v) => v.uid).filter((u) => u !== null && u !== undefined).sort(),
      vehicles, vehicleUid: p.vehicleUid ?? null,
      cargo: pl.cargo ?? null, cargoTrace,
      stats: JSON.parse(JSON.stringify(p.stats ?? {})),
      guideDone: Array.isArray(g.profile?.sys?.guide?.done) ? g.profile.sys.guide.done.slice(-12) : [],
      player: { x: Number(pl.x), y: Number(pl.y), z: Number(pl.z), inCar: Boolean(pl.vehicle) },
    };
  }).catch(() => null);
  return raw ? { ok: true, ...raw } : { ok: false, reason: "asset-snapshot-unavailable" };
}

/** 对比撤离前后资产快照（按 id 件数/金额差/车辆 uid 集合；不用槽位索引）。 */
export function diffAssetSnapshots(before, after) {
  if (!before || !after) return { ok: false, reason: "missing-snapshot" };
  const keys = new Set([...Object.keys(before.bagCounts ?? {}), ...Object.keys(after.bagCounts ?? {})]);
  const bagDiff = [];
  for (const id of keys) {
    const b = Number(before.bagCounts?.[id] ?? 0);
    const a = Number(after.bagCounts?.[id] ?? 0);
    if (b !== a) bagDiff.push({ id, before: b, after: a, delta: a - b });
  }
  const cashDelta = Number(after.cash) - Number(before.cash);
  const depositDelta = Number(after.deposit) - Number(before.deposit);
  const vehiclesCountDelta = Number(after.vehiclesCount) - Number(before.vehiclesCount);
  const uidsBefore = JSON.stringify(before.vehicleUids ?? []);
  const uidsAfter = JSON.stringify(after.vehicleUids ?? []);
  const cargoBefore = JSON.stringify(before.cargo ?? null);
  const cargoAfter = JSON.stringify(after.cargo ?? null);
  return {
    ok: true,
    cashBefore: before.cash, cashAfter: after.cash, cashDelta,
    depositBefore: before.deposit, depositAfter: after.deposit, depositDelta,
    bagDiff, bagEqual: bagDiff.length === 0,
    vehiclesCountBefore: before.vehiclesCount, vehiclesCountAfter: after.vehiclesCount, vehiclesCountDelta,
    vehicleUidsBefore: before.vehicleUids ?? [], vehicleUidsAfter: after.vehicleUids ?? [], vehicleUidsEqual: uidsBefore === uidsAfter,
    cargoBefore: before.cargo ?? null, cargoAfter: after.cargo ?? null, cargoChanged: cargoBefore !== cargoAfter,
    cargoTraceChanged: JSON.stringify(before.cargoTrace ?? null) !== JSON.stringify(after.cargoTrace ?? null),
    cashConverted: cashDelta !== 0 || depositDelta !== 0,
    walletUnchanged: cashDelta === 0 && depositDelta === 0,
    vehiclesUnchanged: vehiclesCountDelta === 0 && uidsBefore === uidsAfter,
  };
}

/** 读全部城市现金区（city_cash）投影明细与合计。 */
export async function readAllCashZones(page) {
  const raw = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    if (!l) return { ok: false, reason: "no-scene", zones: [], totalCash: 0, totalLots: 0, totalOwners: 0 };
    const seen = new Set();
    const list = [];
    const push = (it) => {
      if (!it || !it.id || seen.has(it.id)) return;
      seen.add(it.id);
      if (it.kind !== "city_cash") return;
      const d = it.data ?? {};
      const byOwner = Array.isArray(d.byOwner) ? d.byOwner.map((o) => ({ amount: Number(o.amount) || 0, owner: o.owner ?? null })) : [];
      list.push({
        id: String(it.id), label: it.label ?? null,
        x: Number(it.x), z: Number(it.z),
        y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : null),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.8,
        cash: Number(d.cash ?? 0),
        owners: Array.isArray(d.owners) ? d.owners.slice(0, 8) : [],
        byOwner,
        protectedCount: Array.isArray(d.protected) ? d.protected.length : 0,
        enabled: it.enabled !== false, hidden: it.hidden === true,
      });
    };
    if (l.interById && typeof l.interById.values === "function") for (const it of l.interById.values()) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    for (const it of (Array.isArray(l.def?.inter) ? l.def.inter : [])) push(it);
    const totalCash = list.reduce((n, z) => n + Number(z.cash || 0), 0);
    const totalOwners = list.reduce((n, z) => n + (z.owners?.length ?? 0), 0);
    const totalLots = list.reduce((n, z) => n + (z.byOwner?.length ?? 0), 0);
    return {
      ok: true, locId: l.def?.id ?? null,
      zones: list, totalCash, totalOwners, totalLots,
      playerCash: Number.isFinite(Number(g.p?.cash)) ? Number(g.p.cash) : null,
    };
  }).catch((err) => ({ ok: false, reason: `eval-error:${String(err?.message ?? err).slice(0, 100)}`, zones: [], totalCash: 0, totalOwners: 0, totalLots: 0 }));
  return raw;
}

/** 若仍有可领现金区货款，尝试逐区领取（最多 maxRounds 轮）；返回最终合计与尝试明细。 */
export async function ensureAllPendingClaimed(page, { testInfo = null, maxRounds = 3, reason = "G6-claim-all" } = {}) {
  const before = await readAllCashZones(page);
  const tried = [];
  let last = before;
  for (let round = 0; round < maxRounds; round += 1) {
    if (!last?.ok || Number(last.totalCash) <= 0) break;
    const pendingZones = (last.zones ?? []).filter((z) => Number(z.cash) > 0 && z.enabled !== false && z.hidden !== true);
    if (!pendingZones.length) break;
    for (const z of pendingZones) {
      const prep = await prepareCashMenuStand(page, z, { testInfo, reason: `${reason}-stand-${z.id}` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
      if (!prep.ok) { tried.push({ round, zone: z.id, stage: "stand", ok: false, reason: prep.reason ?? "stand-failed" }); continue; }
      const eco0 = await readEconomySnapshot(page);
      const cash0 = Number(eco0?.cash ?? 0);
      const zone0 = await readCashZoneState(page, z.id);
      const claim = await holdCashClaim(page, { testInfo, cashZoneId: z.id, cashBefore: cash0, timeoutMs: 8_000, reason: `${reason}-${round}-${z.id}` });
      tried.push({
        round, zone: z.id, ok: claim.ok === true, reason: claim.reason ?? null,
        cashBefore: cash0, cashAfter: claim.cashAfter ?? null,
        zoneBefore: zone0?.data?.cash ?? null, zoneAfter: claim.zoneAfter?.data?.cash ?? null,
        action: claim.actionSeen?.kind ?? null,
      });
    }
    last = await readAllCashZones(page);
  }
  const after = last?.ok ? last : await readAllCashZones(page);
  const ok = Boolean(after?.ok && Number(after.totalCash) === 0);
  return { ok, reason: ok ? null : `pending-cash-remaining:${after?.totalCash ?? "?"}`, before: { totalCash: before?.totalCash ?? null, zones: (before?.zones ?? []).filter((z) => z.cash > 0).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners })) }, after: { totalCash: after?.totalCash ?? null, zones: (after?.zones ?? []).filter((z) => z.cash > 0).map((z) => ({ id: z.id, cash: z.cash, owners: z.owners, byOwner: z.byOwner })) }, tried };
}

/**
 * 构造「已领取货款且手中有物品」前置（产品路径）：
 *   搜刮一个新鲜普通容器拿可售物品 → 销赃人成交产生待领货款 → 现金区长按 E 领取（并尝试确保全部现金区归零）；
 *   keepItem=true 时在领款后再从另一新鲜容器取一件可售物品，保证 0170 的「手中有物品」基线成立。
 * 纯产品路径 + 已授权 GM 锁血/身份由调用 spec 负责；本函数只调用 B02-10 产品链 helper。
 */
export async function stageClaimedGoodsSetup(page, { testInfo = null, why = "G6-assets", hooks = null, keepItem = false } = {}) {
  const out = { ok: false, stage: null, reason: null, loot: null, fence: null, deal: null, claim: null, claimAll: null, keptItem: null };
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const loot = await lootOneSellableContainer(page, { testInfo, maxProbes: 5 });
  out.loot = loot.ok ? { ok: true, container: loot.container, boxKey: loot.boxKey, pick: loot.pick, before: loot.before, after: loot.after, conserved: loot.conserved, tried: loot.tried } : { ok: false, reason: loot.reason, tried: loot.tried, candidates: loot.candidates };
  await closeLootIfOpen(page).catch(() => false);
  await callHook("onLooted", { loot: out.loot });
  if (!loot.ok) { out.stage = "container"; out.reason = loot.reason ?? "no-sellable-container"; return out; }
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const fence = (targets.fences ?? []).find((f) => f.cashZoneId && (targets.cash ?? []).some((c) => c.id === f.cashZoneId)) ?? null;
  if (!fence) { out.stage = "fence-target"; out.reason = `no-fence-with-cash(fences=${targets.fences?.length ?? 0},cash=${targets.cash?.length ?? 0})`; return out; }
  const cashId = fence.cashZoneId;
  const cashTarget = (targets.cash ?? []).find((c) => c.id === cashId) ?? null;
  const opened = await openFencePanel(page, fence, { testInfo, reason: `${why}-fence` });
  out.fence = { ok: opened.ok, fence, cashId, menu: opened.menu ?? null, reason: opened.reason ?? null };
  if (!opened.ok) { out.stage = "fence-panel"; out.reason = opened.reason ?? "fence-panel-not-open"; await closePanelSafe(page, "fence").catch(() => ({ ok: false })); return out; }
  await callHook("onFenceBefore", { fence, opened });
  const staged = await stageFenceGoods(page, { testInfo, itemId: loot.pick.id });
  if (!staged.ok) { out.stage = "fence-stage"; out.reason = staged.reason ?? "fence-stage-failed"; await closePanelSafe(page, "fence").catch(() => ({ ok: false })); out.stageState = staged.state ?? null; return out; }
  const zoneBefore = await readCashZoneState(page, cashId);
  const ecoBeforeDeal = await readEconomySnapshot(page);
  const itemBefore = Number(ecoBeforeDeal?.counts?.[loot.pick.id] ?? 0);
  const clicked = await clickFencePrimary(page, { testInfo });
  if (!clicked.ok) { out.stage = "fence-click"; out.reason = clicked.reason ?? "fence-click-failed"; out.deal = { clicked: false, reason: clicked.reason ?? null, before: clicked.before ?? null }; return out; }
  const settled = await waitFenceSettlement(page, { cashZoneId: cashId, itemId: loot.pick.id, itemBefore, cashBefore: Number(zoneBefore?.data?.cash ?? 0) });
  const zoneAfterDeal = settled.zone ?? (await readCashZoneState(page, cashId));
  out.deal = {
    ok: Boolean(settled.ok && Number(zoneAfterDeal?.data?.cash ?? 0) > Number(zoneBefore?.data?.cash ?? 0)),
    settled: settled.ok === true, reason: settled.reason ?? null,
    itemId: loot.pick.id, itemBefore, itemAfter: Number(settled.eco?.counts?.[loot.pick.id] ?? 0),
    zoneBefore: zoneBefore ? { id: cashId, cash: zoneBefore.data.cash, owners: zoneBefore.data.owners, byOwner: zoneBefore.data.byOwner } : null,
    zoneAfter: zoneAfterDeal ? { id: cashId, cash: zoneAfterDeal.data.cash, owners: zoneAfterDeal.data.owners, byOwner: zoneAfterDeal.data.byOwner } : null,
  };
  await callHook("onFenceAfter", { deal: out.deal });
  if (!out.deal.ok) { out.stage = "fence-settlement"; out.reason = settled.reason ?? "settlement-failed"; return out; }
  // 领取（先领取本区一笔，再 ensureAllPendingClaimed 清零全部）
  const prep = await prepareCashMenuStand(page, cashTarget ?? { id: cashId }, { testInfo, reason: `${why}-cash-stand` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!prep.ok) { out.stage = "cash-menu-stand"; out.reason = prep.reason ?? "cash-stand-failed"; return out; }
  const eco0 = await readEconomySnapshot(page);
  const cashBefore = Number(eco0?.cash ?? 0);
  const zoneBeforeClaim = await readCashZoneState(page, cashId);
  await callHook("onCashBefore", { cashBefore, zone: zoneBeforeClaim });
  const claim = await holdCashClaim(page, { testInfo, cashZoneId: cashId, cashBefore, timeoutMs: 8_000, reason: `${why}-claim` });
  out.claim = {
    ok: claim.ok === true, reason: claim.reason ?? null,
    cashBefore, cashAfter: claim.cashAfter ?? null,
    zoneBefore: zoneBeforeClaim ? { cash: zoneBeforeClaim.data.cash, owners: zoneBeforeClaim.data.owners } : null,
    zoneAfter: claim.zoneAfter ? { cash: claim.zoneAfter.data.cash, owners: claim.zoneAfter.data.owners } : null,
    actionSeen: claim.actionSeen ?? null,
  };
  if (!claim.ok) { out.stage = "cash-claim"; out.reason = claim.reason ?? "claim-failed"; return out; }
  const claimAll = await ensureAllPendingClaimed(page, { testInfo, maxRounds: 3, reason: `${why}-claim-all` });
  out.claimAll = claimAll;
  await callHook("onCashAfter", { claim: out.claim, claimAll });
  if (!claimAll.ok) { out.stage = "cash-claim-all"; out.reason = claimAll.reason ?? "pending-remaining"; return out; }
  if (keepItem) {
    const kept = await lootOneSellableContainer(page, { testInfo, maxProbes: 5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    out.keptItem = kept.ok ? { ok: true, pick: kept.pick, container: kept.container } : { ok: false, reason: kept.reason ?? "no-sellable-container" };
    await closeLootIfOpen(page).catch(() => false);
    if (!kept.ok) { out.stage = "keep-item"; out.reason = `keep-item-failed:${out.keptItem.reason}`; return out; }
  }
  out.ok = true;
  out.stage = "ready";
  return out;
}
