/**
 * g5-dev-g5-25：ROW-335（场景内 M 拒绝直达/全局地图可进入、认领据点最多 5 个、租地后建造装模块生产）专属能力 flow（DEV-G5-25 独占）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb；D:/codes/redname-server @ ad3966a，只读）：
 *   - 共享据点房间与路由：`core/systems/world.ts:145-161`（ONLINE_SETTLEMENT_ID=首座一级据点 st11）；`net/realmClient.ts:326-333`
 *     sceneDestination：`/^st\d+$/ → {scene:"settlement", location:id}` → 整页 `?realm-scene=settlement&location=stN` → 运行 locId `settlement:stN`。
 *   - 场景内直达拒绝：`core/systems/travel.ts:180-189` travel.go 命令：`g.hosted && g.seat?.ch` 且 `dest.kind==="settlement"` →
 *     返回「请从全局地图前往据点」；host 房间 `room.ts` executeSyncGameplayCmd 将命令错误 `host.toast(id,error)` 提示到客户端。
 *     场景内 M 实际打开本地 3D 地图（`ui/panels/map.ts:1950-1969`：`g.loc` 存在 → localMap / `.rn-pc-city-map-view[data-rn-component="city-map-view"]`；
 *     全局目的地 `realmScreen` / `.rn-pc-realm-map-view` 仅在 `!g.loc` 州地图页），场景内无据点目的地卡片（legacyCsvDiff）。
 *   - 全局地图进入：离开场景（`backend.session.leaveToMainMenu()` scene.quit 释放 seat）→ 州地图 lobby 就绪（`route.view.status==="map"`）→
 *     地图据点卡片 onEnterDestination 调同一 `g.act("travel.go",{id:stN})`（`ui/panels/map.ts:1876-1888`）→ `RealmLink.submit`
 *     `enter("settlement",{location:stN})`（realmClient.ts:1484-1494）；本 flow 复用 `g3-dev-g3-01#enterOwnSettlement` 的同源 travel.go+locId 轮询链路。
 *   - 认领上限：`core/systems/base/sharedSettlement.ts:68-101`（claimBlock：据点不存在/据点已有主人/owned.length>=5→「最多拥有五个据点」/缺据点契
 *     「需要不低于湾区等级的据点契」；claimSharedSettlement 消耗契并登记 owner）；UI `ui/panels/pyramidSettlement.ts:288-330,451-454`
 *     buildSettlementBuyOptions：underLimit=owned<5，超限 disabledReason「已达据点上限（${owned}/5）」；`ui-shared/settlementPurchase.ts:9-16 ownedCount`；
 *     `game/server/gamesvr/desk.ts:98-103 buySettlement` → economy `estate.buy`；redname-server `estate/estate.go:171-200 applyBuySettlement`
 *     校验 settlement.Owner!="" 与据点契，但未显式 5 上限（5 上限主要在客户端/hosted 契约）→ 记源码备注。
 *   - 租地/建造/生产：`sharedSettlement.ts:92-131 rentSharedPlot`（距 plotsign ≤6m「请靠近地块告示牌」；sharedRentOffer error：地块不存在/「地块已有租户」/
 *     「据点尚无主人」/「州服地块已满」；payPlotRent；toast「已租用地块」/「基地搬迁完成」）；`base.construct`→estate.build、`base.install`→estate.install、
 *     `base.produce/base.collect`→work.start/collect（`game/server/gamesvr/estateCommands.ts`）；两端实际表现需第二真人账号同据点（不以单机结果代替联机结论）。
 *
 * 约束：只读/产品命令；不写死坐标；不持久认领/租地/建造（行级 state skip 由调用方处理）；仅 0595 进入共享据点房间并恢复 motel。
 */
import { pollUntil } from "./poll.mjs";
import { ensureMap } from "./scene.mjs";
import { leaveScene, readRoute, travelGo } from "./travel.mjs";
import { enterOwnSettlement } from "./g3-dev-g3-01.mjs";
import { readOnlineProbeContext, readSecondAccountCapability } from "./g5-dev-g5-15.mjs";

/** 读共享据点总览（world.settlements/occupancy/自身 home；只读）。 */
export function readSharedSettlementOverview(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const world = g.s?.sys?.world ?? g.world ?? null;
    const settlements = Array.isArray(world?.settlements) ? world.settlements : [];
    const occupancy = g.realm?.settlementOccupancy && typeof g.realm.settlementOccupancy === "object" ? g.realm.settlementOccupancy : {};
    const home = g.p?.onlineHomestead ?? null;
    const ownPlotId = home?.plotId ?? g.profile?.sys?.homes?.plotId ?? null;
    const ownedRaw = home?.ownedSettlements ?? (home?.owns ? ["owns"] : []);
    const locId = g.loc?.def?.id ?? null;
    const currentSettlementId = typeof locId === "string" && locId.startsWith("settlement:") ? locId.slice("settlement:".length) : null;
    const list = settlements.map((s) => {
      const plots = Array.isArray(s?.plots) ? s.plots : [];
      return {
        id: s?.id ?? null, name: s?.name ?? null, districtId: s?.districtId ?? null,
        owner: s?.owner ?? null,
        plotsTotal: plots.length,
        plotsTenantCount: plots.filter((p) => p && p.tenant).length,
        occupancy: Number.isFinite(Number(occupancy[s?.id])) ? Number(occupancy[s?.id]) : null,
      };
    }).filter((s) => s.id);
    const ownSettlementFromPlot = typeof ownPlotId === "string" && /^st\d+/.test(ownPlotId) ? ownPlotId.match(/^(st\d+)/)[1] : null;
    const firstSt = list.find((s) => /^st\d+$/.test(String(s.id)))?.id ?? null;
    const targetId = ownSettlementFromPlot ?? firstSt;
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), locId,
      currentSettlementId,
      settlementsCount: list.length,
      settlements: list.slice(0, 40),
      occupancy,
      ownPlotId, ownSettlementFromPlot,
      ownedSettlements: Array.isArray(ownedRaw) ? ownedRaw.slice(0, 12) : [],
      targetId,
      openidPrefix: g.realm?.openid ? String(g.realm.openid).slice(0, 8) : null,
      realm: g.realm?.realm ?? null,
      epoch: g.realm?.epoch ?? null,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读场景内 M 本地地图面板状态（local-map / city-map-view vs realm-map-view）。 */
export function readSceneMapState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="map"]')].find(vis) ?? null;
    const cityMap = [...document.querySelectorAll('[data-rn-component="city-map-view"]')].find(vis) ?? null;
    const realmMap = [...document.querySelectorAll('[data-rn-component="realm-map-view"]')].find(vis) ?? null;
    const cls = panel ? String(panel.className || "") : "";
    return {
      open: Boolean(panel),
      panelClass: cls,
      isLocalMap: Boolean(panel && panel.classList.contains("local-map")),
      isRealmMap: Boolean(panel && panel.classList.contains("realm")),
      cityMapPresent: Boolean(cityMap),
      realmMapPresent: Boolean(realmMap),
      destinationCardCount: realmMap ? realmMap.querySelectorAll("button, [role='button']").length : 0,
      title: panel ? (panel.querySelector(".rn-pc-panel-title, h2, .rn-pc-sdv-title") ? tx(panel.querySelector(".rn-pc-panel-title, h2, .rn-pc-sdv-title")) : "") : "",
      bodyText: panel ? tx(panel).slice(0, 400) : "",
      gLoc: window.__game?.link?.g?.loc?.def?.id ?? window.__game?.loc?.def?.id ?? null,
    };
  }).catch(() => ({ open: false, panelClass: "", isLocalMap: false, isRealmMap: false, cityMapPresent: false, realmMapPresent: false, destinationCardCount: 0, title: "", bodyText: "", gLoc: null }));
}

/** 真实按 M（menu.map）打开地图面板并读状态；失败面板 API 兜底记 via。ESC 关闭失败用面板 API。 */
export async function openLocalMapAndRead(page, { timeoutMs = 5_000 } = {}) {
  let keyError = null;
  try { await page.keyboard.press("KeyM"); } catch (e) { keyError = String(e?.message ?? e).slice(0, 120); }
  let wait = await pollUntil(() => readSceneMapState(page), (s) => s.open === true, { timeoutMs, pollMs: 150, label: "g5-25-local-map", log: false });
  let via = "KeyM";
  if (!wait.ok) {
    await page.evaluate(() => { try { window.__panels?.open?.("map"); } catch { /* ignore */ } }).catch(() => undefined);
    wait = await pollUntil(() => readSceneMapState(page), (s) => s.open === true, { timeoutMs: 4_000, pollMs: 150, label: "g5-25-local-map-api", log: false });
    via = "panels-api";
  }
  const state = wait.value ?? (await readSceneMapState(page));
  return { ok: wait.ok === true, via, keyError, state, reason: wait.ok ? null : "map-panel-not-open" };
}

/** 关闭地图面板（ESC→面板 API 兜底）。 */
export async function closeMapPanel(page, { timeoutMs = 2_000 } = {}) {
  if (!(await readSceneMapState(page)).open) return { ok: true, via: "already" };
  await page.keyboard.press("Escape").catch(() => undefined);
  let closed = await pollUntil(() => readSceneMapState(page), (s) => s.open === false, { timeoutMs, pollMs: 130, label: "g5-25-map-close", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("map"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(() => readSceneMapState(page), (s) => s.open === false, { timeoutMs, pollMs: 130, label: "g5-25-map-close-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 读 DOM toast 原文列表（去重后取最近 8 条）。 */
export function readToasts(page) {
  return page.evaluate(() => {
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const roots = [...document.querySelectorAll('[data-rn-component="toast-stack"], .hud-toasts')];
    const out = [];
    const push = (t) => { const s = String(t || "").trim(); if (s && !out.includes(s)) out.push(s); };
    for (const r of roots) for (const c of [...r.children]) push(tx(c));
    for (const el of [...document.querySelectorAll(".hud-toast, .toast, .rn-pc-toast")]) push(tx(el));
    return out.slice(-8);
  }).catch(() => []);
}

/**
 * 在场景内尝试前往据点（产品命令 travel.go{id}，与全局地图卡片同源）：捕获返回值/ack 并轮询产品 toast 原文。
 * 不改变位置/状态（travel.go 在 hosted 场景内被 travel.ts:186 拒绝）。
 */
export async function attemptSceneSettlementTravel(page, settlementId, { timeoutMs = 5_000, matchRe = /请从全局地图前往据点/ } = {}) {
  const before = await readToasts(page);
  const act = await page.evaluate(({ id }) => new Promise((resolve) => {
    const g = window.__game?.link?.g ?? window.__game;
    if (!g || typeof g.act !== "function") { resolve({ ok: false, error: "no-act" }); return; }
    let done = false;
    let ret = null;
    let ack = null;
    const finish = (extra = {}) => {
      if (done) return;
      done = true;
      resolve({ ok: true, ret: ret == null ? null : String(ret), ack: ack == null ? null : String(ack), ...extra });
    };
    try {
      ret = g.act("travel.go", { id }, (r) => { ack = r ?? null; finish({ hasAck: true }); });
      if (ret !== null && ret !== undefined) finish({ hasAck: false, returned: true });
    } catch (e) { resolve({ ok: false, error: String(e?.message ?? e).slice(0, 140) }); return; }
    setTimeout(() => finish({ timeout: true, hasAck: false }), 900);
  }), { id: settlementId }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
  let lastToasts = before;
  let matchedText = "";
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    lastToasts = await readToasts(page);
    const hit = lastToasts.find((t) => matchRe.test(t));
    if (hit) { matchedText = hit; break; }
    await page.waitForTimeout(150).catch(() => undefined);
  }
  return {
    ok: act.ok === true, act, attempted: act.ok === true,
    toastsBefore: before, toastsAfter: lastToasts,
    matched: Boolean(matchedText), matchedText,
    promptText: matchedText || (act.ack || act.ret || ""),
    ms: Date.now() - t0,
  };
}

/** 离开场景→州地图（等 lobby 就绪/记录 route）→从全局地图进入共享据点房间（同源 travel.go）。 */
export async function enterSettlementViaGlobalMap(page, settlementId, { testInfo = null, why = "ROW-335", timeoutMs = 120_000 } = {}) {
  const out = { ok: false, stage: "leave", reason: null, leave: null, map: null, enter: null, via: "global-map-travel.go" };
  const st = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    return { locId: g?.loc?.def?.id ?? null };
  }).catch(() => ({ locId: null }));
  if (st.locId) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    out.leave = { ok: lv.ok === true, how: lv.how ?? null, reason: lv.reason ?? null, ms: lv.ms ?? null };
    if (!lv.ok) { out.reason = `leave-failed:${lv.reason ?? "unknown"}`; return out; }
  } else {
    out.leave = { ok: true, how: "already", reason: null };
  }
  const map = await ensureMap(page, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const route = await readRoute(page).catch(() => null);
  out.map = { ok: map?.ok === true, how: map?.how ?? null, reason: map?.reason ?? null, routeStatus: route?.status ?? null };
  if (!map?.ok) { out.stage = "map"; out.reason = `map-not-ready:${map?.reason ?? "unknown"}`; return out; }
  if (route && route.status !== "map") {
    out.stage = "map-route";
    out.reason = `route-status=${route.status ?? "null"}`;
    return out;
  }
  const enter = await enterOwnSettlement(page, settlementId, { testInfo, why, force: false, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.enter = { ok: enter?.ok === true, how: enter?.how ?? null, locId: enter?.locId ?? null, reason: enter?.reason ?? null, ms: enter?.ms ?? null };
  if (!enter?.ok) {
    out.stage = "travel";
    out.reason = `enter-settlement-failed:${enter?.reason ?? "unknown"}`;
    return out;
  }
  out.ok = true;
  out.stage = "done";
  return out;
}

/** 读共享据点房间运行态（locId/locKind/office/taxvan/plotsign/税率/办公快照/占用）。 */
export function readSettlementRoomState(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const l = g.loc ?? null;
    if (!l) return { ok: false, reason: "no-loc" };
    const locId = l.def?.id ?? null;
    const settlementId = typeof locId === "string" && locId.startsWith("settlement:") ? locId.slice("settlement:".length) : null;
    const liveMap = l.interById;
    const list = [];
    if (liveMap) {
      const vals = typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap);
      for (const it of vals) if (it && it.kind) list.push(it);
    }
    if (!list.length && Array.isArray(l.def?.inter)) list.push(...l.def.inter);
    const kinds = {};
    for (const it of list) { const k = String(it?.kind ?? ""); if (k) kinds[k] = (kinds[k] ?? 0) + 1; }
    const office = g.realm?.office && typeof g.realm.office === "object" ? g.realm.office : null;
    const occupancy = g.realm?.settlementOccupancy && typeof g.realm.settlementOccupancy === "object" ? g.realm.settlementOccupancy : {};
    const world = g.s?.sys?.world ?? g.world ?? null;
    const settle = Array.isArray(world?.settlements) ? world.settlements.find((s) => s?.id === settlementId) ?? null : null;
    const plots = Array.isArray(settle?.plots) ? settle.plots : [];
    const ch = l.player ?? null;
    const panelIds = [...document.querySelectorAll("#ui .panel[data-panel]")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; }).map((e) => e.dataset.panel);
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted),
      locId, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      settlementId,
      plotsTotal: plots.length,
      plotsTenantCount: plots.filter((p) => p && p.tenant).length,
      occupancy: settlementId && Number.isFinite(Number(occupancy[settlementId])) ? Number(occupancy[settlementId]) : null,
      officePresent: (kinds.settlementoffice ?? 0) > 0,
      taxvanPresent: (kinds.taxvan ?? 0) > 0,
      salescenterPresent: (kinds.salescenter ?? 0) > 0,
      plotsignCount: kinds.plotsign ?? 0,
      interKinds: kinds,
      office: office ? { settlement: office.settlement ?? null, ownerOpenIdPrefix: office.ownerOpenId ? String(office.ownerOpenId).slice(0, 8) : null, hasOwner: Boolean(office.ownerOpenId), tax: Number(office.tax ?? 0) } : null,
      ownerFromWorld: settle?.owner ?? null,
      player: ch ? { x: +Number(ch.x).toFixed(2), z: +Number(ch.z).toFixed(2), alive: ch.alive === true } : null,
      panels: panelIds,
      href: String(location.href || ""),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 从共享据点离开→州地图→产品 travel.go 回火烈鸟礁 motel（恢复 lane 场景，best-effort）。 */
export async function leaveSettlementToMotel(page, { timeoutMs = 90_000, testInfo = null, why = "ROW-335" } = {}) {
  const out = { ok: false, stage: "leave", reason: null, leave: null, map: null, travel: null, locId: null };
  const cur = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    return g?.loc?.def?.id ?? null;
  }).catch(() => null);
  if (cur === "motel") { out.ok = true; out.stage = "already"; out.locId = "motel"; return out; }
  if (cur) {
    const lv = await leaveScene(page, { timeoutMs: 30_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    out.leave = { ok: lv.ok === true, how: lv.how ?? null, reason: lv.reason ?? null };
    if (!lv.ok) { out.reason = `leave-failed:${lv.reason ?? "unknown"}`; return out; }
  }
  const map = await ensureMap(page, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.map = { ok: map?.ok === true, how: map?.how ?? null, reason: map?.reason ?? null };
  if (!map?.ok) { out.stage = "map"; out.reason = `map-not-ready:${map?.reason ?? "unknown"}`; return out; }
  const tr = await travelGo(page, "motel", { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  out.travel = { ok: tr?.ok === true, ms: tr?.ms ?? null, reason: tr?.reason ?? null };
  if (!tr?.ok) { out.stage = "travel"; out.reason = `travel-motel-failed:${tr?.reason ?? "unknown"}`; return out; }
  out.locId = "motel";
  out.ok = true;
  out.stage = "done";
  return out;
}

/** 源码事实（供 spec/result 记录）。 */
export function sharedSettlementSourceFacts() {
  return Object.freeze({
    targetSettlement: "core/systems/world.ts:145-161：ONLINE_SETTLEMENT_ID = st11（首座一级据点）；sceneDestination(/^st\\d+$/)→{scene:'settlement', location:id}（realmClient.ts:326-333）",
    sceneDirectReject: "core/systems/travel.ts:180-189：travel.go 在 hosted && seat.ch 时 dest.kind==='settlement' → 返回「请从全局地图前往据点」；host room.executeSyncGameplayCmd 将错误 toast 到客户端；dest.kind==='district' →「请从全局地图前往销售中心」",
    sceneMapLocal: "ui/panels/map.ts:1950-1969：g.loc 存在时 M 打开 localMap（.rn-pc-city-map-view[data-rn-component='city-map-view']，panel class local-map），仅 !g.loc 州地图页才渲染 realmScreen（.rn-pc-realm-map-view 目的地卡片）；场景内无据点目的地卡片（legacyCsvDiff）",
    globalMapEnter: "离开场景（session.leaveToMainMenu scene.quit 释放 seat）→ ensureMap lobby 就绪（route.view.status='map'）→ 地图据点卡片 onEnterDestination 调同一 g.act('travel.go',{id})（map.ts:1876-1888）→ RealmLink.submit enter('settlement',{location:stN})（realmClient.ts:1484-1494）→ ?realm-scene=settlement&location=stN → locId settlement:stN",
    claimLimit: "sharedSettlement.ts:68-101：sharedSettlementClaimBlock（据点不存在/据点已有主人/owned>=5→「最多拥有五个据点」/「需要不低于湾区等级的据点契」）；ui/panels/pyramidSettlement.ts:288-330,451-454：underLimit=owned<5，超限 disabledReason「已达据点上限（${owned}/5）」；ui-shared/settlementPurchase.ts:9-16 ownedCount；game/server/gamesvr/desk.ts:98-103 buySettlement → economy estate.buy；redname-server estate/estate.go:171-200 applyBuySettlement 校验 owner/deed 未见显式 5 上限（5 上限主要在客户端/hosted）",
    claimOffice: "ui/panels/pyramidSettlement.ts:74-170,226-270：共享据点未认领且不在讨税车旁 → buildSettlementBuyOptions（签契购入→settlementName 输入名称→purchaseNamedSettlement→backend.economy.buySettlement；realm 场景内 scene.buySettlement，地图页 estate.buy）",
    rentBuildProduce: "sharedSettlement.ts:92-131 rentSharedPlot（loc.def.id===g.home、plotsign 距离≤6m「请靠近地块告示牌」；sharedRentOffer：地块不存在/「地块已有租户」/「据点尚无主人」/「州服地块已满」；payPlotRent；editLock/editCooldown；toast「已租用地块」/「基地搬迁完成」）；base.construct→estate.build、base.install→estate.install、base.produce/base.collect→work.start/collect（estateCommands.ts）；两端实际表现需第二真人账号同据点（不以单机结果代替联机结论）",
  });
}

export { readOnlineProbeContext, readSecondAccountCapability, readRoute };

export default {
  readSharedSettlementOverview, readSceneMapState, openLocalMapAndRead, closeMapPanel, readToasts,
  attemptSceneSettlementTravel, enterSettlementViaGlobalMap, readSettlementRoomState,
  leaveSettlementToMotel, sharedSettlementSourceFacts, readOnlineProbeContext, readSecondAccountCapability,
};
