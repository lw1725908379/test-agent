/**
 * g3-dev-g3-01：G3 基地/建造/生产基础连接能力（ROW-271 独占实现，ROW-272~274 复用通用部分）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb + D:/codes/redname-server @ ad3966a，只读）：
 * - 联机 remote 后端能力 `sharedEstates:true`（backend/remote/index.ts:24）；自有地块由 `profile.sys.homes.plotId`
 *   （world.ts:109-131 homesView）与 `g.s.sys.base.plots[plot]`（state.ts:65-80 externalCycle）描述；
 *   场景 locId 为 `settlement:<st>`（server/gamesvr/room.ts:6981-6992 roomFor）；
 * - GM rent1 → `economy.gm.estate RENT_PLOT tier=1`（backend/remote/gm.ts:256；gm/estate_actions.go:296-388 rentPlotTx
 *   写 home=bld_trailer、一级区 wall=bld_fence_farm）；GM 物品/现金走 pending 快递柜，进入场景签收
 *   （gm/grant.go:31-170；gm.mjs 注释）；
 * - 建筑交互：settlement.ts:61-90 挂 plotsign / basepanel（`panel_<uid>`）/ structurepart / basefixture；
 *   basepanel menu = buildingPages（base/index.ts:409-421）；plotsign prompt = 土地规划/租用或搬迁地块（:397-405）；
 * - 建筑面板数据权威在 `propertyView`（core/realm.ts:345-365；realmScene.ts:1203-1208 receivePropertyView）：
 *   estate.buildings（ledgerSlot→item）、estate.parents、estate.storage[slot].items/cash、estate.mine；
 * - travel.mjs 的 destOf("stN") 用 loc="stN" 与产品 locId "settlement:stN" 不一致（经验与迭代 2026-12-16 记录），
 *   本 flow 自研 enterOwnSettlement 用产品 travel.go + 真实 locId 轮询，不改共享 travel/scene flow。
 *
 * 约束：本 flow 只读产品状态 + 真实键鼠/产品交互 + GM 仅 setup/清理；不写死坐标；不伪造结算。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readSceneLoadState, precheckStandPoint, tpToPoint } from "./start.mjs";
import { ensureMap } from "./scene.mjs";
import { leaveScene, mapUrlOf, waitLobbyReady, readRealmInfo } from "./travel.mjs";
import { ensureOnFoot } from "./on-foot.mjs";
import { waitPendingClear } from "./pending.mjs";
import { prepareCityLootStand, pressInteractE } from "./loot-interact.mjs";
import { faceTarget } from "./stand.mjs";
import { readInteraction, actInteraction } from "./ui-bridge.mjs";
import { readWorldMenuState, readMenuPrompt } from "./multi-option.mjs";
import { gmGiveItem, gmGiveItemWithClaim, gmRunCommand, reenterSceneForClaim, gmRemoveItem } from "./gm.mjs";
import { readLoadingScreen } from "./b01-dev-b01-01.mjs";

/** 读当前游戏对象（remote 下 window.__game 为 Game；兼容 link.g 承载）。 */
const GAME_REF = "const g = window.__game?.link?.g ?? window.__game;";
const PRODUCT_ROOT = path.resolve(import.meta.dirname, "../../../redname");
let itemStackCache = null;

/** 产品物品字典堆叠上限（items-weapons.json items/retiredArchiveItems[].stack）。 */
function itemStackLimitOf(id) {
  if (!itemStackCache) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(PRODUCT_ROOT, "shared", "dictionaries", "items-weapons.json"), "utf8"));
      const rows = [
        ...(Array.isArray(doc?.items) ? doc.items : Object.values(doc?.items ?? {})),
        ...(Array.isArray(doc?.retiredArchiveItems) ? doc.retiredArchiveItems : Object.values(doc?.retiredArchiveItems ?? {})),
      ];
      itemStackCache = new Map(rows.filter((r) => r?.id).map((r) => [String(r.id), Number(r.stack ?? 0) || 0]));
    } catch { itemStackCache = new Map(); }
  }
  return itemStackCache.get(String(id)) ?? 0;
}

/** 按堆叠上限拆分 GM 发放批次（watch=1 → [1,1]；weedbag_common=10、count=3 → [3]；无 stack 不拆）。 */
export function gmGiveChunks(itemId, count) {
  const total = Math.max(0, Math.floor(Number(count) || 0));
  if (total <= 0) return [];
  const stack = itemStackLimitOf(itemId);
  if (!(stack > 0) || total <= stack) return [total];
  const chunks = [];
  for (let left = total; left > 0; left -= stack) chunks.push(Math.min(left, stack));
  return chunks;
}

export const SETTLE_UI_SEL = Object.freeze({
  buildPanel: '#ui .panel[data-panel="build"]',
  plotScheme: '[data-rn-component="plot-scheme-view"], .rn-pc-plot-scheme-view',
  buildingPanel: '#ui .panel[data-panel="building"]',
  buildingBoard: '[data-rn-component="building-board-view"]',
  stationShellPrimary: ".rn-pc-station-panel-primary",
  stationTile: "button.rn-pc-station-tile",
  stationBtn: "button.rn-pc-station-btn",
});

/** 读自有地块/建筑/背包摘要（只读，兼容 remote sharedEstates 与本地投影）。 */
export async function readOwnBaseState(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      if (!g) return null;
      const p = g.p ?? null;
      const profile = g.profile ?? null;
      const world = (g.s && g.s.sys && g.s.sys.world) ?? g.world ?? null;
      const base = (g.s && g.s.sys && g.s.sys.base) ?? null;
      const home = p?.onlineHomestead ?? null;
      const session = g.backend?.session ?? null;
      const snap = session && typeof session.snapshot === "function" ? session.snapshot() : null;
      const selfOpenid = g.realm?.openid ?? g.openid ?? snap?.openid ?? null;
      const plots = base?.plots ?? null;
      let plotId = profile?.sys?.homes?.plotId ?? home?.plotId ?? world?.playerPlotId ?? null;
      if (!plotId && plots && selfOpenid) {
        for (const key of Object.keys(plots)) {
          if (plots[key] && plots[key].tenant === selfOpenid) { plotId = key; break; }
        }
      }
      let buildings = [];
      if (plots && plotId && plots[plotId] && Array.isArray(plots[plotId].buildings)) buildings = plots[plotId].buildings;
      else if (home && home.base && Array.isArray(home.base.buildings)) buildings = home.base.buildings;
      else if (Array.isArray(base?.buildings)) buildings = base.buildings;
      const bOut = buildings.map((b) => ({
        uid: b.uid ?? null,
        item: b.item ?? null,
        slot: b.slot ?? null,
        ledgerSlot: b.ledgerSlot ?? null,
        x: Number(b.x),
        z: Number(b.z),
        benches: Array.isArray(b.benches)
          ? b.benches.map((bn) => ({ uid: bn.uid ?? null, item: bn.item ?? null, ledgerSlot: bn.ledgerSlot ?? null }))
          : [],
      }));
      const match = typeof plotId === "string" ? plotId.match(/^(st\d+)/) : null;
      const tenant = plots && plotId && plots[plotId] ? (plots[plotId].tenant ?? null) : null;
      const invCounts = {};
      for (const slot of p?.inv?.slots ?? []) {
        if (slot && slot.id) invCounts[slot.id] = (invCounts[slot.id] ?? 0) + (Number(slot.n) || 0);
      }
      return {
        hasGame: true,
        remote: Boolean(g.remote || g.backend?.capabilities?.mode === "remote"),
        externalCycle: Boolean(g.externalCycle),
        locId: g.loc?.def?.id ?? null,
        locKind: g.loc?.def?.kind ?? null,
        locName: g.loc?.def?.name ?? null,
        plotId,
        profilePlotId: profile?.sys?.homes?.plotId ?? null,
        onlineHomesteadPlotId: home?.plotId ?? null,
        settlementId: match ? match[1] : null,
        tenant,
        selfOpenid,
        hasPlots: Boolean(plots && plotId && plots[plotId]),
        buildings: bOut,
        cash: Number(p?.cash ?? 0),
        deposit: Number(p?.deposit ?? 0),
        invCounts,
      };
    });
  } catch {
    return null;
  }
}

/** 读自有据点场景运行态：地块 zone、建筑几何/交互点/规划件/门、plotsign 列表、玩家所在 plot。 */
export async function readBaseRuntime(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      const l = g?.loc;
      if (!g || !l) return { ok: false, reason: "no-scene" };
      const p = g.p ?? null;
      const profile = g.profile ?? null;
      const base = (g.s && g.s.sys && g.s.sys.base) ?? null;
      const world = (g.s && g.s.sys && g.s.sys.world) ?? g.world ?? null;
      const home = p?.onlineHomestead ?? null;
      const session = g.backend?.session ?? null;
      const snap = session && typeof session.snapshot === "function" ? session.snapshot() : null;
      const selfOpenid = g.realm?.openid ?? g.openid ?? snap?.openid ?? null;
      const plots = base?.plots ?? null;
      let plotId = profile?.sys?.homes?.plotId ?? home?.plotId ?? world?.playerPlotId ?? null;
      if (!plotId && plots && selfOpenid) {
        for (const key of Object.keys(plots)) {
          if (plots[key] && plots[key].tenant === selfOpenid) { plotId = key; break; }
        }
      }
      const zones = Array.isArray(l.def?.zones) ? l.def.zones : [];
      const zoneOf = (id) => zones.find((z) => z.id === id) ?? null;
      const interList = Array.isArray(l.inter) ? l.inter : [];
      const buildingsSrc = plots && plotId && plots[plotId] ? (plots[plotId].buildings ?? []) : [];
      const buildings = buildingsSrc.map((b) => {
        const zone = zoneOf(b.uid);
        const panel = interList.find((it) => it?.kind === "basepanel" && it?.data?.uid === b.uid) ?? null;
        const planning = interList.find((it) => it?.kind === "structurepart" && it?.data?.uid === b.uid && it?.data?.key === "planning") ?? null;
        const doors = interList
          .filter((it) => it?.kind === "structurepart" && it?.data?.uid === b.uid && /^d\d+$/.test(String(it?.data?.key || "")))
          .map((it) => ({ id: it.id, key: it.data.key, label: it.label ?? "" }));
        const fixtures = interList
          .filter((it) => it?.kind === "basefixture" && it?.data?.uid === b.uid)
          .map((it) => ({ id: it.id, label: it.label ?? "" }));
        const solids = (l.grid?.solids ?? []).filter((s) => String(s?.tag || "") === "base:" + b.uid).length;
        return {
          uid: b.uid ?? null,
          item: b.item ?? null,
          slot: b.slot ?? null,
          ledgerSlot: b.ledgerSlot ?? null,
          zone: zone ? { id: zone.id, name: zone.name ?? null } : null,
          panel: panel ? { id: panel.id, label: panel.label ?? "", x: Number(panel.x), z: Number(panel.z), y: Number(panel.yOffset ?? panel.y ?? 0) } : null,
          planning: planning ? { id: planning.id, label: planning.label ?? "", x: Number(planning.x), z: Number(planning.z), y: Number(planning.yOffset ?? planning.y ?? 0) } : null,
          doors,
          fixtures,
          solids,
          benches: Array.isArray(b.benches) ? b.benches.map((bn) => ({ uid: bn.uid ?? null, item: bn.item ?? null, ledgerSlot: bn.ledgerSlot ?? null })) : [],
        };
      });
      const pl = l.player ?? null;
      const player = pl ? { x: Number(pl.x), z: Number(pl.z), y: Number(pl.y) } : null;
      const playerPlotZone = pl && typeof l.zoneAt === "function" ? l.zoneAt(pl.x, pl.z, "plot") : null;
      const plotsigns = interList.filter((it) => it?.kind === "plotsign").map((it) => ({
        id: it.id,
        label: it.label ?? "地块告示牌",
        x: Number(it.x),
        z: Number(it.z),
        y: Number(it.yOffset ?? it.y ?? 0),
        plot: it.data?.plot ?? null,
      }));
      const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; })
        .map((e) => e.dataset.panel);
      const plotZone = plotId ? zoneOf(plotId) : null;
      const allPlotZones = zones.filter((z) => z.kind === "plot").map((z) => ({
        id: z.id,
        x0: Number(z.x0), x1: Number(z.x1), z0: Number(z.z0), z1: Number(z.z1),
        name: z.name ?? null,
      }));
      return {
        ok: true,
        locId: l.def?.id ?? null,
        locKind: l.def?.kind ?? null,
        locName: l.def?.name ?? null,
        plotId,
        selfOpenid,
        player,
        playerPlotId: playerPlotZone?.id ?? null,
        inOwnPlot: Boolean(playerPlotZone && playerPlotZone.id === plotId),
        plotZone: plotZone ? { id: plotZone.id, x0: Number(plotZone.x0), x1: Number(plotZone.x1), z0: Number(plotZone.z0), z1: Number(plotZone.z1), name: plotZone.name ?? null } : null,
        buildings,
        plotsigns,
        allPlotZones,
        panels: panelIds,
      };
    });
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 160) };
  }
}

/** 在自有据点内挑一个建筑（可指定 uid/item/ledgerSlot/slot）。 */
export function pickOwnBuilding(runtime, { uid = null, item = null, slot = null, ledgerSlot = null } = {}) {
  const list = Array.isArray(runtime?.buildings) ? runtime.buildings : [];
  if (uid) return list.find((b) => b.uid === uid) ?? null;
  let hit = list;
  if (item) hit = hit.filter((b) => b.item === item);
  if (slot) hit = hit.filter((b) => b.slot === slot);
  if (ledgerSlot) hit = hit.filter((b) => b.ledgerSlot === ledgerSlot);
  return hit[0] ?? null;
}

/** 确保自有地块与住宅存在：无则 GM rent1（失败 fallback base_prepare_rentals）+ reenter motel 同步。 */
export async function ensureOwnPlotAndHome(page, { summary = null, testInfo = null, why = "G3" } = {}) {
  let st = await readOwnBaseState(page);
  if (!st) return { ok: false, reason: "state-unreadable", state: null, gm: [] };
  if (!st.plotId || !st.profilePlotId) {
    if (!st.plotId) {
      const rent = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      summary?.gm?.push({ action: "GM rent1（免地契租一级地块，setup）", ok: rent?.ok === true, data: rent?.data ?? null, error: rent?.error ?? null });
      if (!rent?.ok) {
        const prep = await gmRunCommand(page, "base_prepare_rentals").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary?.gm?.push({ action: "GM base_prepare_rentals（准备可租据点，setup）", ok: prep?.ok === true, error: prep?.error ?? null });
        const rent2 = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        summary?.gm?.push({ action: "GM rent1 重试", ok: rent2?.ok === true, data: rent2?.data ?? null, error: rent2?.error ?? null });
      }
    }
    const re = await reenterSceneForClaim(page, { locId: "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    summary?.gm?.push({ action: "reenterSceneForClaim(motel) 同步租赁/住宅摘要（profile.sys.homes）", ok: re?.ok === true, reason: re?.reason ?? null, locId: re?.locId ?? null });
    st = await readOwnBaseState(page);
  }
  if (!st?.plotId) return { ok: false, reason: `rent-not-synced(plotId=${st?.plotId ?? "null"})`, state: st };
  if (!st?.profilePlotId) return { ok: false, reason: `home-summary-not-synced(profilePlotId=null,plotId=${st.plotId})`, state: st };
  if (!st.settlementId) return { ok: false, reason: `no-settlement-id(plotId=${st.plotId})`, state: st };
  // 产品源码 world.ts:84-88：联机里基地本体只活在自有聚落房间（settlement），motel 等其他房间只有
  // profile.sys.homes 摘要，不要求建筑列表已投影；建筑由 enterOwnSettlement 进入聚落后再读。
  return {
    ok: Boolean(st?.plotId && st?.profilePlotId && st?.settlementId),
    reason: st?.plotId ? (st?.settlementId ? null : "no-settlement-id") : "no-plot",
    state: st,
  };
}

/** 读背包物品计数（仅 g.p.inv.slots）。 */
export async function readInvCounts(page) {
  try {
    return await page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      const out = {};
      for (const slot of g?.p?.inv?.slots ?? []) {
        if (slot && slot.id) out[slot.id] = (out[slot.id] ?? 0) + (Number(slot.n) || 0);
      }
      return out;
    });
  } catch {
    return {};
  }
}

/** 读随身现金（g.p.cash）。 */
export async function readPlayerCash(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    return Number(g?.p?.cash ?? 0) || 0;
  }).catch(() => 0);
}

/**
 * GM 批量补物品并确保落袋（pending 快递柜：一次 leave/resume/travel 回当前场景签收；仅 setup）。
 * wants: [{ id, count }]；会按 before 缺口补齐；每笔 GM 发放按物品字典 stack 上限拆分
 * （如 watch stack=1，count=2 → 两次 give，避免服务端 plan.go 超堆叠 20011 拒绝）；返回 { ok, gives, before, after, missing }。
 */
export async function giveItemsAndClaim(page, wants, { locId = "motel", summary = null, timeoutMs = 60_000 } = {}) {
  const list = (wants ?? []).filter((w) => w && w.id && Number(w.count) > 0);
  const before = await readInvCounts(page);
  const target = {};
  for (const w of list) target[w.id] = (before[w.id] ?? 0) + Number(w.count);
  const need = list.filter((w) => (before[w.id] ?? 0) < target[w.id]);
  if (!need.length) return { ok: true, phase: "already", gives: [], before, after: before, missing: [] };
  const gives = [];
  const readCurrent = async () => readInvCounts(page);
  const missingOf = (cur) => Object.keys(target).filter((id) => (cur[id] ?? 0) < target[id]);
  const sendMissing = async () => {
    const cur = await readCurrent();
    const miss = missingOf(cur);
    for (const id of miss) {
      const diff = target[id] - (cur[id] ?? 0);
      for (const chunk of gmGiveChunks(id, diff)) {
        const r = await gmGiveItem(page, id, chunk).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
        gives.push({ itemId: id, count: chunk, ok: r?.ok === true, error: r?.error ?? null });
      }
    }
  };
  await sendMissing();
  for (let i = 0; i < 4; i += 1) {
    await page.waitForTimeout(500);
    const cur = await readCurrent();
    if (!missingOf(cur).length) {
      summary?.gm?.push({ action: `GM 发物品签收（${need.map((w) => `${w.id}×${w.count}`).join("、")}）`, ok: true, phase: "direct", gives });
      return { ok: true, phase: "direct", gives, before, after: cur, missing: [] };
    }
  }
  const re = await reenterSceneForClaim(page, { locId, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  summary?.gm?.push({ action: "reenterSceneForClaim 签收 GM 物品", ok: re?.ok === true, reason: re?.reason ?? null, locId: re?.locId ?? null });
  if (!re.ok) {
    summary?.gm?.push({ action: `GM 发物品（${need.map((w) => `${w.id}×${w.count}`).join("、")}）`, ok: false, phase: "reenter", reason: re?.reason ?? null, gives });
    return { ok: false, phase: "reenter", reason: re.reason ?? "reenter-failed", gives, before, missing: missingOf(await readCurrent()), re };
  }
  let cur = await readCurrent();
  for (let i = 0; i < 30 && missingOf(cur).length; i += 1) {
    await page.waitForTimeout(600);
    cur = await readCurrent();
  }
  if (missingOf(cur).length) {
    // 再补一次缺口（部分 give 可能被 20011 挡住）
    for (const id of missingOf(cur)) {
      const diff = target[id] - (cur[id] ?? 0);
      if (diff <= 0) continue;
      for (const chunk of gmGiveChunks(id, diff)) {
        const r = await gmGiveItemWithClaim(page, id, chunk, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
        gives.push({ itemId: id, count: chunk, ok: r?.ok === true, phase: r?.phase ?? null, reason: r?.reason ?? null });
      }
    }
    cur = await readCurrent();
  }
  const missing = missingOf(cur);
  const ok = missing.length === 0;
  summary?.gm?.push({ action: `GM 发物品（${need.map((w) => `${w.id}×${w.count}`).join("、")}）`, ok, phase: "reenter", gives, missing });
  return { ok, phase: "reenter", gives, before, after: cur, missing };
}

/** GM 现金签收（仅 setup）：不足 need 时调用 economy.gm.apply GM_COMMAND_KIND_CASH 并 reenter 签收。 */
export async function ensureCashAtLeast(page, need, { locId = "motel", summary = null, timeoutMs = 60_000 } = {}) {
  const before = await readPlayerCash(page);
  if (before >= need) return { ok: true, granted: 0, before, after: before };
  const amount = Math.ceil(need - before);
  const admin = await page.evaluate(async (n) => {
    const g = window.__game?.link?.g ?? window.__game;
    const gm = g?.backend?.gm;
    const t = g?.transport ?? gm?.transport;
    const realm = g?.realm ?? {};
    if (!gm || typeof gm.adminCall !== "function") return { ok: false, error: "no-gm-adminCall" };
    try {
      const res = await gm.adminCall("economy.gm.apply", { command: "GM_COMMAND_KIND_CASH", count: n }, undefined);
      return { ok: Boolean(res?.ok), data: res?.data ?? null, error: res?.error ?? null };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160), realm: Boolean(realm) && Boolean(t) };
    }
  }, amount).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  summary?.gm?.push({ action: `GM cash +$${amount}（setup 补随身现金）`, ok: admin?.ok === true, error: admin?.error ?? null, data: admin?.data ?? null });
  if (!admin?.ok) return { ok: false, reason: `gm-cash:${admin?.error ?? "failed"}`, before, after: before };
  const re = await reenterSceneForClaim(page, { locId, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  summary?.gm?.push({ action: "reenterSceneForClaim 签收 GM 现金", ok: re?.ok === true, reason: re?.reason ?? null, locId: re?.locId ?? null });
  if (!re.ok) return { ok: false, reason: `cash-claim-reenter:${re.reason ?? "failed"}`, before, after: await readPlayerCash(page) };
  const waited = await pollUntil(() => readPlayerCash(page), (n) => n >= before + amount, { timeoutMs: 30_000, pollMs: 500, label: "g3-cash-claim", log: false });
  const after = waited.value ?? (await readPlayerCash(page));
  return { ok: after >= need, granted: amount, before, after, re };
}

/** 读 propertyView 缓存（`backend.economy.propertyView(plot)`）。 */
export async function readPropertyView(page, plot) {
  return page.evaluate((p) => {
    const g = window.__game?.link?.g ?? window.__game;
    const eco = g?.backend?.economy;
    if (!eco || typeof eco.propertyView !== "function") return null;
    const v = eco.propertyView(p);
    if (!v || v.plot !== p) return null;
    return { plot: v.plot, estate: v.estate ?? null, inline: v.inline === true };
  }, plot).catch(() => null);
}

/**
 * 刷新/等待 propertyView（产品 scene.propertyView 只读）。调用前玩家需站在自有地块/告示牌 6m 内。
 * predicate(view) 可指定期望（如新版本/某字段）；返回 { ok, view, version, ms }。
 */
export async function refreshPropertyView(page, plot, { predicate = null, timeoutMs = 8_000, remind = true } = {}) {
  const before = await readPropertyView(page, plot);
  const beforeVer = Number(before?.estate?.version ?? NaN);
  const want = (v) => {
    if (!v || !v.estate) return false;
    if (typeof predicate === "function") return Boolean(predicate(v));
    const ver = Number(v.estate.version ?? NaN);
    if (Number.isFinite(beforeVer) && Number.isFinite(ver)) return ver > beforeVer;
    return true;
  };
  if (before && want(before)) return { ok: true, view: before, version: Number(before.estate.version ?? NaN), ms: 0, refreshed: false };
  const doOpen = async () => page.evaluate(async (p) => {
    const g = window.__game?.link?.g ?? window.__game;
    try { await g?.backend?.economy?.openPropertyView?.(p, true); return { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 140) }; }
  }, plot).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  await doOpen();
  const t0 = Date.now();
  let res = await pollUntil(() => readPropertyView(page, plot), want, { timeoutMs, pollMs: 150, label: `g3-property:${plot}`, log: false });
  if (!res.ok && remind) {
    await doOpen();
    res = await pollUntil(() => readPropertyView(page, plot), want, { timeoutMs: 4_000, pollMs: 150, label: `g3-property-retry:${plot}`, log: false });
  }
  const view = res.ok ? res.value : (res.last ?? (await readPropertyView(page, plot)));
  return { ok: res.ok, view, version: Number(view?.estate?.version ?? NaN), ms: Date.now() - t0, refreshed: true };
}

/** 从 estate.storage 取某建筑 ledgerSlot 的储物对象（items/safe/freight/cash）。 */
export function storageOf(view, ledgerSlot) {
  const st = view?.estate?.storage;
  if (!st || !ledgerSlot) return { items: {}, safe: {}, freight: {}, cash: 0 };
  const stock = st[ledgerSlot] ?? {};
  return {
    items: { ...(stock.items ?? {}) },
    safe: { ...(stock.safe ?? {}) },
    freight: { ...(stock.freight ?? {}) },
    cash: Number(stock.cash ?? 0) || 0,
  };
}

/** 计算某储物库存的已用格数（服务器 usedSlots：按堆叠上限折算；watch stack=1 → 1 件 1 格）。 */
export function storageUsedSlots(items, stackOf = { watch: 1 }) {
  let n = 0;
  for (const [id, qty] of Object.entries(items ?? {})) {
    const q = Number(qty) || 0;
    if (q <= 0) continue;
    const stack = Math.max(1, Number(stackOf[id] ?? 1) || 1);
    n += Math.ceil(q / stack);
  }
  return n;
}

/**
 * 进入自有聚落（产品 travel.go + 真实 locId=`settlement:<settlementId>` 校验）。
 * 不回退到 travel.mjs enterScene（其 destOf("stN") locId 与产品不一致）。
 */
export async function enterOwnSettlement(page, settlementId, { testInfo = null, why = "g3-settlement", timeoutMs = 120_000, force = true } = {}) {
  const st = String(settlementId || "").trim();
  const targetLocId = `settlement:${st}`;
  if (!/^st\d+$/.test(st)) return { ok: false, reason: `bad-settlement-id(${settlementId})` };
  const cur = await readSceneLoadState(page, { includeRoute: false }).catch(() => null);
  if (!force && cur?.locId === targetLocId && cur?.downstream) return { ok: true, how: "already", locId: targetLocId, state: cur };
  if (cur?.locId) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "failed"}`, leave: lv };
  } else if (cur?.downstream) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!lv.ok) return { ok: false, reason: `leave:${lv.reason ?? "failed"}`, leave: lv };
  }
  let mapUrl = null;
  try {
    const ready = await waitLobbyReady(page, { timeoutMs: 1_500 });
    if (!ready.ok) {
      const info = await readRealmInfo(page);
      mapUrl = mapUrlOf(page.url(), { realm: info?.realm ?? null, epoch: info?.epoch ?? null });
      await page.goto(mapUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    }
    const map = await ensureMap(page, { timeoutMs: 60_000, epoch: null }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!map?.ok) return { ok: false, reason: `map:${map?.reason ?? "not-ready"}`, map };
  } catch (err) {
    return { ok: false, reason: `map-error:${String(err?.message ?? err).slice(0, 120)}` };
  }
  const t0 = Date.now();
  const actRes = await page.evaluate((id) => {
    try {
      const g = window.__game?.link?.g ?? window.__game;
      const ret = g?.act ? g.act("travel.go", { id }) : null;
      return { ok: true, ret: ret ?? null };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
    }
  }, st).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  if (!actRes.ok) return { ok: false, reason: `travel.go:${actRes.error ?? "failed"}`, act: actRes };
  try {
    await page.waitForURL((u) => u.searchParams.get("realm-scene") === "settlement" && u.searchParams.get("location") === st, { timeoutMs: 60_000 });
  } catch { /* 轮询给出原因 */ }
  let last = null;
  while (Date.now() - t0 < timeoutMs) {
    last = await readSceneLoadState(page, { includeRoute: true }).catch(() => null);
    if (last && last.locId === targetLocId && last.downstream && last.clientLoading === false && last.playerReady && last.hasServer) {
      const road = last.route?.status ?? null;
      if (road === "active" || road === null) {
        await page.waitForTimeout(700).catch(() => undefined);
        const again = await readSceneLoadState(page, { includeRoute: true }).catch(() => null);
        if (again && again.locId === targetLocId && again.downstream && again.clientLoading === false && again.playerReady) {
          const pend = await waitPendingClear(page, { testInfo, reason: `${why}:settlement` });
          if (pend.ok) {
            const foot = await ensureOnFoot(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
            return { ok: true, how: "travel", locId: targetLocId, state: again, pending: pend, foot, ms: Date.now() - t0 };
          }
          return { ok: false, reason: `pending:${pend.reason ?? "not-clear"}`, state: again, pending: pend, ms: Date.now() - t0 };
        }
      }
    }
    if (last?.loadError) return { ok: false, reason: `load-error:${last.loadError}`, state: last, ms: Date.now() - t0 };
    await page.waitForTimeout(350).catch(() => undefined);
  }
  return {
    ok: false,
    reason: `settlement-not-ready(loc=${last?.locId ?? "null"},down=${last?.downstream ?? false},loading=${last?.clientLoading ?? "?"},player=${last?.playerReady ?? false},route=${last?.route?.status ?? "?"})`,
    state: last,
    ms: Date.now() - t0,
  };
}

/** 在自有据点内找到建筑并站到其 basepanel 前（prepareCityLootStand 1.3m，校验 inReach/朝向/菜单）。 */export async function standAtOwnBuilding(page, { uid = null, item = null, slot = null, ledgerSlot = null, testInfo = null, reason = "g3-stand", timeoutMs = 8_000 } = {}) {
  const rt = await readBaseRuntime(page);
  if (!rt?.ok) return { ok: false, reason: rt?.reason ?? "runtime-unreadable", rt };
  if (rt.locKind !== "settlement") return { ok: false, reason: `not-settlement(loc=${rt.locId ?? "null"})`, rt };
  const b = pickOwnBuilding(rt, { uid, item, slot, ledgerSlot });
  if (!b) return { ok: false, reason: `no-building(item=${item ?? "any"},slot=${slot ?? "any"})`, rt };
  let target = null;
  if (b.panel) target = { id: b.panel.id, kind: "basepanel", x: b.panel.x, z: b.panel.z, y: b.panel.y, label: b.panel.label || "建筑面板" };
  else if (b.zone) {
    const z = rt.allPlotZones.find((q) => q.id === rt.plotId) ?? null;
    if (z) target = { id: `base:${b.uid}`, kind: "base-zone", x: (z.x0 + z.x1) / 2, z: (z.z0 + z.z1) / 2, y: 0.2, label: "地块" };
  }
  if (!target) return { ok: false, reason: `no-interactable-for-${b.uid ?? "building"}`, rt, building: b };
  const stand = await prepareCityLootStand(page, target, { distance: 1.3, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const rtAfter = await readBaseRuntime(page);
  const inOwn = Boolean(rtAfter?.ok && rtAfter.plotId && rtAfter.playerPlotId === rtAfter.plotId);
  return {
    ok: Boolean(stand.ok) && inOwn,
    reason: !stand.ok ? `stand:${stand.reason ?? "failed"}` : (!inOwn ? `not-in-own-plot(playerPlot=${rtAfter?.playerPlotId ?? "null"},own=${rtAfter?.plotId ?? "null"})` : null),
    rt: rtAfter?.ok ? rtAfter : rt,
    building: b,
    target,
    stand,
  };
}

/** 把玩家安全 TP 到自有地块 zone 内（用于非 panel 场景，如按 B 土地规划/规划桌）；仅作为站位 setup。 */
export async function tpInsidePlot(page, plotId, { testInfo = null, reason = "g3-plot-stand", prefer = null } = {}) {
  const rt = await readBaseRuntime(page);
  if (!rt?.ok) return { ok: false, reason: rt?.reason ?? "runtime-unreadable" };
  const zone = (rt.allPlotZones ?? []).find((z) => z.id === plotId) ?? null;
  if (!zone) return { ok: false, reason: `no-plot-zone(${plotId})` };
  const cx = (zone.x0 + zone.x1) / 2;
  const cz = (zone.z0 + zone.z1) / 2;
  const offsets = prefer ?? [[4, 0], [-4, 0], [0, 4], [0, -4], [6, 4], [-6, 4], [6, -4], [-6, 6], [8, 0], [-8, 0]];
  const tried = [];
  for (const [dx, dz] of offsets) {
    const x = Math.max(zone.x0 + 2, Math.min(zone.x1 - 2, cx + Number(dx)));
    const z = Math.max(zone.z0 + 2, Math.min(zone.z1 - 2, cz + Number(dz)));
    const check = await precheckStandPoint(page, { x, z, y: rt.player?.y ?? 0.2 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!check.ok) { tried.push({ x, z, reason: check.reason }); continue; }
    const tp = await tpToPoint(page, check.point, { tolX: 0.6, tolZ: 0.6, tolY: 0.8 }).catch(() => ({ ok: false, reason: "throw" }));
    if (!tp.ok) { tried.push({ x, z, reason: tp.reason }); continue; }
    const after = await readBaseRuntime(page);
    if (after?.ok && after.playerPlotId === plotId) {
      return { ok: true, point: check.point, tp, runtime: after, tried };
    }
    tried.push({ x, z, reason: `playerPlot=${after?.playerPlotId ?? "null"}` });
  }
  return { ok: false, reason: `no-valid-stand-in-plot(${tried.slice(-3).map((t) => t.reason).join(",")})`, tried };
}

/** 读土地规划面板状态（build 面板 / plot-scheme-view）。 */
export async function readPlotSchemePanel(page) {
  try {
    return await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\s+/g, " ").trim();
      const panels = [...document.querySelectorAll('#ui .panel[data-panel="build"]')].filter(vis);
      const panel = panels[0] ?? null;
      const view = panel ? ([...panel.querySelectorAll('[data-rn-component="plot-scheme-view"], .rn-pc-plot-scheme-view')].find(vis) ?? null) : null;
      const scope = view ?? panel;
      const tiles = scope ? [...scope.querySelectorAll("button.rn-pc-station-tile[data-tile]")].filter(vis).map((b) => ({
        tile: b.dataset.tile || "",
        plotSlot: b.dataset.plotSlot || null,
        name: tx(b.querySelector(".rn-pc-station-tile-name")),
        state: tx(b.querySelector(".rn-pc-station-tile-meta")),
        badge: tx(b.querySelector(".rn-pc-station-tile-badge")),
        picked: b.getAttribute("aria-pressed") === "true",
        disabled: Boolean(b.disabled),
      })) : [];
      const stats = scope ? [...scope.querySelectorAll(".rn-pc-station-stat")].filter(vis).map((s) => ({
        id: s.dataset.stat || "",
        label: tx(s.querySelector(".rn-pc-station-stat-k")),
        value: tx(s.querySelector(".rn-pc-station-stat-v")),
      })) : [];
      const primaryEl = panel ? panel.querySelector(".rn-pc-station-panel-primary") : null;
      const primary = primaryEl ? {
        present: true, visible: vis(primaryEl), text: tx(primaryEl), disabled: Boolean(primaryEl.disabled),
        ariaDisabled: primaryEl.getAttribute("aria-disabled") || "", busy: primaryEl.getAttribute("aria-busy") === "true" || primaryEl.classList.contains("is-busy"),
      } : { present: false, visible: false, text: "", disabled: null, ariaDisabled: "", busy: false };
      const inspectorActions = scope ? [...scope.querySelectorAll(".rn-pc-station-insp-actions button")].filter(vis).map((b) => ({
        actionId: b.dataset.actionId || "", label: tx(b), disabled: Boolean(b.disabled),
      })) : [];
      const segments = scope ? [...scope.querySelectorAll('.rn-pc-segmented button[data-option-id]')].filter(vis).map((b) => ({
        id: b.dataset.optionId || "", label: tx(b), selected: b.getAttribute("aria-pressed") === "true", disabled: Boolean(b.disabled),
      })) : [];
      const blockEl = scope ? [...scope.querySelectorAll(".rn-pc-station-block, .rn-pc-station-status")].find(vis) ?? null : null;
      const emptyEl = scope ? [...scope.querySelectorAll(".rn-pc-plot-empty")].find(vis) ?? null : null;
      const alerts = scope ? [...scope.querySelectorAll('[role="alert"]')].filter(vis).map((e) => tx(e)).filter(Boolean) : [];
      return {
        open: Boolean(panel && vis(panel)),
        viewVisible: Boolean(view && vis(view)),
        title: tx(panel?.querySelector(".rn-pc-station-panel-title")),
        eyebrow: tx(panel?.querySelector(".rn-pc-station-panel-eyebrow")),
        hint: tx(panel?.querySelector(".rn-pc-station-panel-hint")),
        tiles,
        stats,
        primary,
        inspectorActions,
        segments,
        blockText: blockEl ? tx(blockEl) : "",
        emptyText: emptyEl ? tx(emptyEl) : "",
        alerts,
        text: tx(panel).slice(0, 600),
      };
    });
  } catch (err) {
    return { open: false, viewVisible: false, title: "", eyebrow: "", hint: "", tiles: [], stats: [], primary: { present: false, visible: false, text: "", disabled: null }, inspectorActions: [], segments: [], blockText: "", emptyText: "", alerts: [], text: String(err?.message ?? err).slice(0, 120) };
  }
}

/** 读建筑面板状态（building 面板 / building-board-view：五页签通用字段 + storage/cash/cargo 结构）。 */
export async function readBuildingPanel(page) {
  try {
    return await page.evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden";
      };
      const tx = (el) => (el && (el.innerText || el.textContent) ? String(el.innerText || el.textContent) : "").replace(/\s+/g, " ").trim();
      const panels = [...document.querySelectorAll('#ui .panel[data-panel="building"]')].filter(vis);
      const panel = panels[0] ?? null;
      const view = panel ? ([...panel.querySelectorAll('[data-rn-component="building-board-view"]')].find(vis) ?? null) : null;
      const scope = view ?? panel;
      const pageAttr = view ? (view.dataset.buildingPage || view.getAttribute("data-building-page") || "") : "";
      const sections = scope ? [...scope.querySelectorAll(".rn-pc-station-stage")].filter(vis).map((s) => ({
        id: s.dataset.sectionId || "",
        title: tx(s.querySelector(".rn-pc-station-stage-title")),
        meta: tx(s.querySelector(".rn-pc-station-stage-meta")),
        tiles: [...s.querySelectorAll("button.rn-pc-station-tile")].filter(vis).map((t) => ({
          tile: t.dataset.tile || "",
          name: tx(t.querySelector(".rn-pc-station-tile-name")),
          state: tx(t.querySelector(".rn-pc-station-tile-meta")),
          badge: tx(t.querySelector(".rn-pc-station-tile-badge")),
          accepts: t.dataset.accepts || "",
          picked: t.getAttribute("aria-pressed") === "true",
        })),
      })) : [];
      const units = scope ? [...scope.querySelectorAll(".rn-pc-bld-units button[data-unit]")].filter(vis).map((b) => ({
        unit: b.dataset.unit || "",
        label: tx(b.querySelector(".rn-pc-bld-unit-name")),
        meta: tx(b.querySelector(".rn-pc-bld-unit-meta")),
        picked: b.getAttribute("aria-pressed") === "true",
        disabled: Boolean(b.disabled),
      })) : [];
      const actionGroups = scope ? [...scope.querySelectorAll(".rn-pc-bld-pane[data-action-group]")].filter(vis).map((g) => ({
        id: g.dataset.actionGroup || "",
        title: tx(g.querySelector(".rn-pc-bld-sec-title")),
        buttons: [...g.querySelectorAll("button[data-action-id]")].filter(vis).map((b) => ({
          actionId: b.dataset.actionId || "",
          label: tx(b),
          disabled: Boolean(b.disabled),
          busy: b.getAttribute("aria-busy") === "true" || b.classList.contains("is-busy"),
        })),
      })) : [];
      const inspectorActions = scope ? [...scope.querySelectorAll(".rn-pc-station-insp-actions button")].filter(vis).map((b) => ({
        actionId: b.dataset.actionId || "", label: tx(b), disabled: Boolean(b.disabled),
      })) : [];
      const footActions = scope ? [...scope.querySelectorAll(".rn-pc-bld-side-actions button[data-action-id], .rn-pc-bld-footer button[data-action-id]")].filter(vis).map((b) => ({
        actionId: b.dataset.actionId || "", label: tx(b), disabled: Boolean(b.disabled),
      })) : [];
      const primaryEl = panel ? panel.querySelector(".rn-pc-station-panel-primary") : null;
      const primary = primaryEl ? {
        present: true, visible: vis(primaryEl), text: tx(primaryEl), disabled: Boolean(primaryEl.disabled),
        ariaDisabled: primaryEl.getAttribute("aria-disabled") || "", busy: primaryEl.getAttribute("aria-busy") === "true" || primaryEl.classList.contains("is-busy"),
      } : { present: false, visible: false, text: "", disabled: null, ariaDisabled: "", busy: false };
      const paneTexts = scope ? [...scope.querySelectorAll(".rn-pc-bld-pane")].filter(vis).map((p) => tx(p).slice(0, 240)) : [];
      const stats = scope ? [...scope.querySelectorAll(".rn-pc-bld-stats .rn-pc-bld-stat, .rn-pc-bld-stat")].filter(vis).map((s) => tx(s)).filter(Boolean).slice(0, 12) : [];
      const cashPane = scope ? [...scope.querySelectorAll(".rn-pc-bld-pane")].find((p) => vis(p) && /热钱/.test(tx(p))) ?? null : null;
      const cash = cashPane ? {
        present: true,
        text: tx(cashPane).slice(0, 300),
        directions: [...cashPane.querySelectorAll('.rn-pc-segmented button[data-option-id]')].filter(vis).map((b) => ({
          id: b.dataset.optionId || "", label: tx(b), selected: b.getAttribute("aria-pressed") === "true", disabled: Boolean(b.disabled),
        })),
        amountInput: (() => { const inp = cashPane.querySelector("input[data-amount-input]"); return inp ? String(inp.value ?? "") : null; })(),
        amountValue: (() => { const out = cashPane.querySelector("output.rn-pc-amount-readout"); return out ? tx(out) : null; })(),
      } : { present: false, text: "", directions: [], amountInput: null, amountValue: null };
      const cargoPane = scope ? [...scope.querySelectorAll(".rn-pc-bld-pane")].find((p) => vis(p) && (p.querySelector(".rn-pc-bld-cargo-grid") || /货仓|货物/.test(tx(p)))) ?? null : null;
      const cargo = cargoPane ? {
        present: true,
        text: tx(cargoPane).slice(0, 240),
        tiles: [...cargoPane.querySelectorAll("[data-cargo]")].filter(vis).map((t) => ({ cargo: t.dataset.cargo || "", bay: t.dataset.bay || "", text: tx(t) })),
      } : { present: false, text: "", tiles: [] };
      const emptyEl = scope ? [...scope.querySelectorAll(".rn-pc-bld-empty")].find(vis) ?? null : null;
      const alerts = scope ? [...scope.querySelectorAll('[role="alert"]')].filter(vis).map((e) => tx(e)).filter(Boolean) : [];
      const stageTitles = sections.map((s) => s.title).filter(Boolean);
      return {
        open: Boolean(panel && vis(panel)),
        viewVisible: Boolean(view && vis(view)),
        pageAttr,
        title: tx(panel?.querySelector(".rn-pc-station-panel-title")),
        eyebrow: tx(panel?.querySelector(".rn-pc-station-panel-eyebrow")),
        hint: tx(panel?.querySelector(".rn-pc-station-panel-hint")),
        sections,
        stageTitles,
        units,
        actionGroups,
        inspectorActions,
        footActions,
        primary,
        stats,
        cash,
        cargo,
        paneTexts,
        emptyText: emptyEl ? tx(emptyEl).slice(0, 200) : "",
        alerts,
        bodyText: tx(panel).slice(0, 700),
      };
    });
  } catch (err) {
    return { open: false, viewVisible: false, pageAttr: "", title: "", eyebrow: "", hint: "", sections: [], stageTitles: [], units: [], actionGroups: [], inspectorActions: [], footActions: [], primary: { present: false, visible: false, text: "", disabled: null }, stats: [], cash: { present: false, text: "", directions: [], amountInput: null, amountValue: null }, cargo: { present: false, text: "", tiles: [] }, paneTexts: [], emptyText: "", alerts: [], bodyText: String(err?.message ?? err).slice(0, 120) };
  }
}

const OPTION_TO_PAGE = { use: "security", security: "security", modules: "modules", storage: "storage", cash: "cash", cargo: "cargo" };

/** 通过自有建筑 basepanel 交互打开 building 面板指定页签（真实站位 + 产品 ctl.interact 菜单项）。 */
export async function openOwnBuildingPanel(page, { option = "storage", uid = null, item = null, slot = null, testInfo = null, reason = "G3-panel", timeoutMs = 10_000 } = {}) {
  const expectPage = OPTION_TO_PAGE[option] ?? option;
  await closeBuildingPanel(page, { timeoutMs: 2_000 }).catch(() => undefined);
  const stood = await standAtOwnBuilding(page, { uid, item, slot, testInfo, reason: `${reason}:stand` });
  if (!stood.ok) return { ok: false, stage: "stand", reason: stood.reason, stood };
  const menu = await readInteraction(page, stood.target.id);
  const opt = (menu?.options ?? []).find((o) => o.id === option || (option === "use" && o.id === "use"));
  if (!opt) return { ok: false, stage: "menu", reason: `option-missing:${option}`, menu, stood };
  if (opt.blocked) return { ok: false, stage: "menu", reason: `option-blocked:${opt.blocked}`, menu, stood };
  const actRes = await actInteraction(page, stood.target.id, option);
  if (actRes && actRes.ok === false) return { ok: false, stage: "interact", reason: actRes.reason ?? actRes.ack ?? "interact-failed", menu, stand: stood.stand, act: actRes };
  const opened = await pollUntil(() => readBuildingPanel(page), (s) => Boolean(s && s.open && s.viewVisible && s.pageAttr === expectPage), {
    timeoutMs, pollMs: 150, label: `${reason}:building-${expectPage}`, log: false,
  });
  if (!opened.ok) {
    const panel = opened.last ?? (await readBuildingPanel(page));
    // 面板可能已开但页签属性延后/不同：再读一次并记录原因
    return { ok: false, stage: "panel", reason: `panel-not-ready(page=${panel?.pageAttr || "无"},open=${panel?.open ?? false})`, menu, stand: stood.stand, act: actRes, panel };
  }
  // 等该页签 ledger/内容就绪（sharedEstates 模型在 propertyView/投影到达后才填充内容）
  const contentReady = (p) => {
    if (!p || !p.open || !p.viewVisible || p.pageAttr !== expectPage) return false;
    if (expectPage === "storage") return (p.units ?? []).some((u) => u.unit === "storage");
    if (expectPage === "cash") return Boolean(p.cash?.present);
    if (expectPage === "cargo") return Boolean(p.cargo?.present) || (p.paneTexts ?? []).some((t) => /货物|货仓/.test(t));
    return (p.sections?.length ?? 0) > 0 || (p.footActions?.length ?? 0) > 0 || (p.inspectorActions ?? []).length > 0 || (p.units ?? []).length > 0;
  };
  const ready = await pollUntil(() => readBuildingPanel(page), contentReady, {
    timeoutMs: Math.min(5_000, Math.max(2_000, timeoutMs)), pollMs: 180, label: `${reason}:${expectPage}-content`, log: false,
  });
  const panel = ready.value ?? opened.value ?? (await readBuildingPanel(page));
  return { ok: true, menu, stand: stood.stand, act: actRes, panel, contentReady: ready.ok, building: stood.building, target: stood.target };
}

/** 关闭 building 面板（优先真实 Escape，失败回退产品 __panels.close API 并记录 via）。 */
export async function closeBuildingPanel(page, { timeoutMs = 2_500 } = {}) {
  const isOpen = () => readBuildingPanel(page).then((s) => Boolean(s && s.open));
  if (!(await isOpen())) return { ok: true, via: "already" };
  await page.bringToFront().catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs, pollMs: 120, label: "g3-close-building", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("building"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "g3-close-building-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 关闭 build（土地规划）面板。 */
export async function closeBuildPanel(page, { timeoutMs = 2_500 } = {}) {
  const isOpen = () => readPlotSchemePanel(page).then((s) => Boolean(s && s.open));
  if (!(await isOpen())) return { ok: true, via: "already" };
  await page.bringToFront().catch(() => undefined);
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs, pollMs: 120, label: "g3-close-build", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("build"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(isOpen, (v) => v === false, { timeoutMs: 2_000, pollMs: 120, label: "g3-close-build-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 关闭任意可能遮挡的面板（escape 最多 rounds 次 + 产品 API 兜底），返回最终可见面板列表。 */
export async function closeVisiblePanels(page, { rounds = 5 } = {}) {
  for (let i = 0; i < rounds; i += 1) {
    const has = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")].some((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    })).catch(() => false);
    if (!has) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(250).catch(() => undefined);
  }
  await page.evaluate(() => {
    try {
      for (const id of ["building", "build", "confirmDialog", "escMenu", "context-menu"]) window.__panels?.close?.(id);
    } catch { /* ignore */ }
  }).catch(() => undefined);
  await page.waitForTimeout(250).catch(() => undefined);
  return page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  }).map((e) => e.dataset.panel)).catch(() => []);
}

/** guard.act 真实按键（world 输入；aliveProbe:false）。 */
export async function pressWorldKey(page, key, { testInfo = null, reason = "G3-key" } = {}) {
  await page.bringToFront().catch(() => undefined);
  const res = await act(page, async () => {
    await page.keyboard.press(key);
    return { key };
  }, { testInfo, reason, aliveProbe: false, allowPromptMenu: true });
  return { ok: true, key, guard: res?.guard ?? null };
}

/** guard.act 真实按交互键 E 并返回菜单前状态。 */
export async function pressInteractKey(page, { testInfo = null, reason = "G3-E" } = {}) {
  const res = await pressInteractE(page, { testInfo, reason });
  return res ?? { ok: true };
}

/** 读世界交互菜单（DOM + 产品模型 + __loop.input）。 */
export async function readMenuState(page, interId = null) {
  const [prod, dom, model] = await Promise.all([
    readWorldMenuState(page).catch(() => null),
    readMenuPrompt(page).catch(() => null),
    interId ? readInteraction(page, interId).catch(() => null) : Promise.resolve(null),
  ]);
  return { product: prod, dom, model };
}

/** 读场景提示（HUD prompt 文本）。 */
export async function readHudPrompt(page) {
  return page.evaluate(() => {
    const vis = (e) => Boolean(e && e.getClientRects().length > 0);
    const el = [...document.querySelectorAll(".hud-prompt.on, .rn-pc-interaction-group")].filter(vis).at(-1) ?? null;
    const tx = (e) => (e && (e.innerText || e.textContent) ? String(e.innerText || e.textContent) : "").replace(/\s+/g, " ").trim();
    return { text: el ? tx(el).slice(0, 200) : "", visible: Boolean(el) };
  }).catch(() => ({ text: "", visible: false }));
}

/** 读页面可见面板 id 列表 + 最近 toast 文本。 */
export async function readUiSnapshot(page) {
  return page.evaluate(() => {
    const vis = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 2 && r.height > 2 && e.hidden !== true;
    };
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const toastEls = [...document.querySelectorAll('[data-rn-component="toast-stack"] *, [data-testid="toast"], .hud-toasts *, .hud-toast, .toast')].filter(vis);
    const toasts = toastEls.map((e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(-6);
    const alerts = [...document.querySelectorAll('[role="alert"]')].filter(vis).map((e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim()).filter(Boolean).slice(-6);
    return { panels, toasts, alerts };
  }).catch(() => ({ panels: [], toasts: [], alerts: [] }));
}

/** 基线清理 GM 道具增量（返回目标基线；在据点内不可用则回 motel 后清理，记录 summary.cleanup）。 */
export async function cleanupItemBaseline(page, itemId, baseline, { locId = "motel", summary = null, reloadSettlementId = null } = {}) {
  const current = (await readInvCounts(page))[itemId] ?? 0;
  const want = Math.max(0, Number(baseline) || 0);
  if (current === want) return { ok: true, itemId, current, want, actions: [] };
  const actions = [];
  if (current > want) {
    const diff = current - want;
    const rm = await gmRemoveItem(page, { itemId, count: diff }, { retries: 2, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    actions.push({ action: `GM removeItem(${itemId},${diff})`, ok: rm?.ok === true, error: rm?.error ?? null });
    await page.waitForTimeout(800).catch(() => undefined);
    let after = (await readInvCounts(page))[itemId] ?? 0;
    if (after > want) {
      // 回 motel 再清理一次
      const re = reloadSettlementId ? await enterOwnSettlement(page, reloadSettlementId, { why: "g3-cleanup" }).catch(() => ({ ok: false })) : null;
      if (re && re.ok === false) actions.push({ action: "reenter-settlement", ok: false, reason: re.reason ?? "failed" });
      await page.evaluate(() => { try { window.__game?.link?.g?.backend?.session?.leaveToMainMenu?.(); } catch { /* ignore */ } }).catch(() => undefined);
      await page.waitForTimeout(500).catch(() => undefined);
      const rm2 = await gmRemoveItem(page, { itemId, count: after - want }, { retries: 1, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      actions.push({ action: `GM removeItem retry(${itemId},${after - want})`, ok: rm2?.ok === true, error: rm2?.error ?? null });
      await page.waitForTimeout(800).catch(() => undefined);
      after = (await readInvCounts(page))[itemId] ?? 0;
    }
    const ok = after <= want;
    summary?.cleanup?.push?.({ itemId, want, after, ok, actions });
    return { ok, itemId, current, after, want, actions };
  }
  summary?.cleanup?.push?.({ itemId, want, current, ok: false, reason: "below-baseline", actions });
  return { ok: false, itemId, current, want, reason: "below-baseline", actions };
}

/** 读取 loading 页（包装 b01-dev-b01-01#readLoadingScreen）。 */
export async function readLoading(page) {
  return readLoadingScreen(page).catch(() => null);
}

/**
 * 站到自有住宅规划桌结构件（`part:<uid>:planning`）前并确认交互菜单出现：
 * 拖车规划件走产品 `canSeeTrailerPlan`（trailerPreset.ts:10-25 / structureParts.ts:58-59；需北墙内侧 1.6m 内、正对、射线无遮挡），
 * 先按偏移候选 TP（precheckStandPoint 支撑/碰撞校验）→ faceTarget → 读 loc.menuOf/readInteraction 是否含 plan。
 */
export async function standAtPlanningTable(page, { uid = null, item = "bld_trailer", testInfo = null, reason = "g3-planning-table" } = {}) {
  const rt = await readBaseRuntime(page);
  if (!rt?.ok) return { ok: false, reason: rt?.reason ?? "runtime-unreadable" };
  const b = pickOwnBuilding(rt, { uid, item });
  if (!b) return { ok: false, reason: `no-home-building(item=${item})`, rt };
  if (!b.planning) return { ok: false, reason: `no-planning-part(${b.uid ?? "?"})`, rt, building: b };
  const target = { id: b.planning.id, kind: "structurepart", x: b.planning.x, z: b.planning.z, y: b.planning.y, label: b.planning.label || "房屋规划面板" };
  const isFaceOk = async () => {
    const menu = await readInteraction(page, target.id).catch(() => null);
    return Boolean(menu && (menu.options ?? []).some((o) => !o.blocked));
  };
  // 1) 先尝试产品通用站位（非拖车住宅/宽限场景）
  if (item !== "bld_trailer") {
    const prep = await prepareCityLootStand(page, target, { distance: 1.2, timeoutMs: 6_000, menuPredicate: (m) => (m?.options ?? []).some((o) => !o.blocked) }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (prep.ok) {
      const menu = await readInteraction(page, target.id);
      return { ok: true, via: prep ? "prepareCityLootStand" : "none", rt, building: b, target, menu, stand: prep };
    }
  }
  // 2) 拖车规划桌：候选点位于桌南侧（dz<0 满足 canSeeTrailerPlan 的 dz = z - ch.z < 0），面朝 -z
  const offsets = [[0, 1.0], [0, 1.15], [0.35, 1.05], [-0.35, 1.05], [0, 0.85], [0, 1.35], [0.6, 1.0], [-0.6, 1.0], [0, 1.5], [0.75, 1.2], [-0.75, 1.2]];
  const tried = [];
  for (const [dx, dz] of offsets) {
    const x = target.x + dx;
    const z = target.z + dz;
    const check = await precheckStandPoint(page, { x, z, y: target.y - 1.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!check.ok) { tried.push({ dx, dz, reason: check.reason }); continue; }
    const tp = await tpToPoint(page, check.point, { tolX: 0.5, tolZ: 0.5, tolY: 0.9 }).catch(() => ({ ok: false, reason: "tp-throw" }));
    if (!tp.ok) { tried.push({ dx, dz, reason: tp.reason }); continue; }
    const face = await faceTarget(page, { x: target.x, z: target.z }, { tolerance: 0.05, maxRounds: 3, settleMs: 200 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!face.ok) { tried.push({ dx, dz, reason: `face:${face.reason ?? "failed"}` }); continue; }
    const p = await pollUntil(isFaceOk, (v) => v === true, { timeoutMs: 2_500, pollMs: 150, label: `${reason}:menu`, log: false });
    const menu = await readInteraction(page, target.id).catch(() => null);
    if (p.ok && menu) {
      return { ok: true, via: "trailer-plan-offset", rt, building: b, target, menu, stand: { point: check.point, tp, face, tried } };
    }
    tried.push({ dx, dz, reason: `menu-missing(${menu ? (menu.options ?? []).length : "null"})` });
  }
  return { ok: false, reason: `planning-menu-not-ready(${tried.slice(-3).map((t) => t.reason).join(",")})`, rt, building: b, target, tried };
}

/**
 * 站到指定地块告示牌（plotsign）旁并读取 prompt/菜单文本（owner=「土地规划」；他人/无主=「租用或搬迁地块」）。
 * 返回 { ok, sign, menu, promptText, ... }；stand 失败区分 stand/input。
 */
export async function standAtPlotSign(page, plotId, { testInfo = null, reason = "g3-plotsign", distance = 1.35, timeoutMs = 8_000 } = {}) {
  const rt = await readBaseRuntime(page);
  if (!rt?.ok) return { ok: false, reason: rt?.reason ?? "runtime-unreadable", rt };
  const sign = (rt.plotsigns ?? []).find((s) => s.plot === plotId) ?? null;
  if (!sign) return { ok: false, reason: `plotsign-not-found(${plotId})`, rt, promptText: "" };
  const target = { id: sign.id, kind: "plotsign", x: sign.x, z: sign.z, y: sign.y, label: sign.label || "地块告示牌" };
  const stand = await prepareCityLootStand(page, target, { distance, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, rt, sign, stand, promptText: "" };
  const [menu, promptDom, hud] = await Promise.all([
    readInteraction(page, sign.id).catch(() => null),
    readMenuPrompt(page).catch(() => null),
    readHudPrompt(page).catch(() => null),
  ]);
  const texts = [
    ...((menu?.options ?? []).map((o) => String(o?.text ?? "").trim())),
    String(promptDom?.title ?? "").trim(),
    ...((promptDom?.options ?? []).map((o) => String(o?.text ?? "").trim())),
    String(hud?.text ?? "").trim(),
  ].filter(Boolean);
  const promptText = [...new Set(texts)].join(" | ");
  const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? null;
  return { ok: true, rt, sign, target, stand, menu, promptDom, hud, promptText, optionId: opt?.id ?? "use" };
}

/** 在 build 土地规划面板点选槽位 tile（plot:main/wall/left/right）并等 picked。 */
export async function selectPlotTile(page, slot, { timeoutMs = 4_000 } = {}) {
  const key = String(slot).startsWith("plot:") ? String(slot) : `plot:${slot}`;
  const loc = page.locator(`#ui .panel[data-panel="build"] button.rn-pc-station-tile[data-tile="${key}"]`).first();
  try {
    await loc.waitFor({ state: "visible", timeout: 2_500 });
    await loc.click({ timeout: 2_500 });
  } catch (err) {
    return { ok: false, reason: `tile-click:${String(err?.message ?? err).slice(0, 120)}`, panel: await readPlotSchemePanel(page) };
  }
  const res = await pollUntil(() => readPlotSchemePanel(page), (p) => Boolean(p?.open && (p.tiles ?? []).some((t) => t.tile === key && t.picked)), {
    timeoutMs, pollMs: 130, label: `g3-plot-tile:${key}`, log: false,
  });
  const panel = res.last ?? (await readPlotSchemePanel(page));
  return { ok: res.ok, panel, reason: res.ok ? null : "tile-not-picked" };
}

/** 在自有聚落内找一个非本人地块（优先无主/无租户空地，其次其他租户地块）。 */
export async function findForeignPlot(page, ownPlotId, { settlementId = null } = {}) {
  try {
    return await page.evaluate((cfg) => {
      const g = window.__game?.link?.g ?? window.__game;
      const l = g?.loc;
      if (!g || !l) return null;
      const profile = g.profile ?? null;
      const world = (g.s && g.s.sys && g.s.sys.world) ?? g.world ?? null;
      const base = (g.s && g.s.sys && g.s.sys.base) ?? null;
      const plots = base?.plots ?? null;
      const stId = cfg.settlementId || null;
      const settlement = world?.settlements?.find((s) => s.id === stId) ?? null;
      const zones = (l.def?.zones ?? []).filter((z) => z.kind === "plot" && z.id !== cfg.ownPlotId);
      const candidates = zones.map((z) => {
        const projection = plots ? plots[z.id] ?? null : null;
        const worldPlot = settlement ? (settlement.plots ?? []).find((p) => p.id === z.id) ?? null : null;
        const tenant = projection?.tenant ?? worldPlot?.tenant ?? null;
        const claim = worldPlot?.claimName ?? null;
        return {
          id: z.id,
          x0: Number(z.x0), x1: Number(z.x1), z0: Number(z.z0), z1: Number(z.z1),
          tenant, claim,
          free: !tenant && !claim,
        };
      });
      if (!candidates.length) return null;
      const free = candidates.find((c) => c.free) ?? null;
      const other = candidates.find((c) => !c.free && c.tenant !== (g.realm?.openid ?? g.openid ?? null)) ?? null;
      const pick = free ?? other ?? candidates[0];
      const sign = (l.inter ?? []).find((it) => it?.kind === "plotsign" && it?.data?.plot === pick.id) ?? null;
      return {
        ...pick,
        kind: free ? "unowned" : (other ? "other-tenant" : "unknown"),
        sign: sign ? { id: sign.id, label: sign.label ?? "地块告示牌", x: Number(sign.x), z: Number(sign.z), y: Number(sign.yOffset ?? sign.y ?? 0) } : null,
        ownPlotId: cfg.ownPlotId,
        settlementId: stId,
        locId: l.def?.id ?? null,
        playerPlotId: l.zoneAt && l.player ? (l.zoneAt(l.player.x, l.player.z, "plot")?.id ?? null) : null,
      };
    }, { ownPlotId, settlementId });
  } catch {
    return null;
  }
}
