/**
 * g5-dev-g5-26：ROW-336（并发租赁仅一端成功 / 据点主收土地税并记录表现 / 据点管理限制操作）专属能力 flow（DEV-G5-26 独占）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb；D:/codes/redname-server @ ad3966a，只读）：
 *   - 0598 并发租赁串行化：`game/server/gateway.ts:624-634`：`base.rent && partyRoom(target.room)==="settlement"` 或 `pyramid.buySettlement`
 *     当 `this.landWriter` 已占用 → 当前请求客户端 `toast「地块交易处理中，请稍后重试」` 并丢弃；否则 `landWriter=target` 下发 landCommand；
 *     地块占用失败文案 `core/systems/base/sharedSettlement.ts:49-66 sharedRentOffer`：地块不存在/「地块已有租户」/「据点尚无主人」/「州服地块已满」；
 *     `rentSharedPlot:92-131`（距 plotsign ≤6m「请靠近地块告示牌」、owner 校验、payPlotRent、editLock/editCooldown、claims.plots 写入）。
 *   - 0599 土地税：`core/systems/pyramid.ts:67-140,249-283`（settlementTaxRate：玩家租户按 launderRate×TAX.withOwnerRate、NPC 按 wealth×0.001；settlementTaxCap；
 *     addSettlementTax 按 sectorTaxRate 拆 district/governor；collectSettlementTax→collectSharedTax：settlementOwner(g,id)?.id !== g.p.payoutOwner → 0；
 *     pay 在 taxTable 生成「税款」现金堆；pyramid.collectSettlementTax 命令校验 taxVan 距离「必须在讨债车旁领取」与结果「没有可领取的土地税或领取权限」）；
 *     `base/settlementClaims.ts:321-327 sharedTaxAvailable`（taxPayments/taxBySettlement 汇总减已领）；
 *     `game/server/gamesvr/desk.ts:105-235 Desk.issue/collect`（issue 需 taxVan(loc,ch) 否则「必须在讨债车旁领取」；economy estate.desk.issue
 *     校验 e.Owner==actor 否则 permission denied、e.Tax<=0 ErrWalletInsufficientFunds、清 e.Tax 生 lot；collect 需 reachBox/cashRoom
 *     「背包现金空间不足」→ estate.desk.collect 铸现金）；UI `ui/panels/pyramidSettlement.ts:177-230,96-131`：土地税 tab「待收土地税款」/主按钮「领取税款」
 *     （disabledReason：暂无可领税款/需在本据点内领取/需站在讨债车旁领取；mine=false note「只有据点所有者可以领取。」）。
 *   - 0600 管理限制操作：`core/systems/base/security.ts:64-112 evictBot`（距 plotsign ≤6m「请靠近地块告示牌」；tenant 存在且 ≠"player" 否则「无法使用驱逐权」；
 *     建筑全部被攻破否则「需要先攻破全部建筑」；缺 eviction_right「缺少驱逐权」；动作 15s → clearEvictedPlot 清建筑/掉落）；
 *     `game/server/gamesvr/desk.ts:92-96 registerOffice`（settlementAtDesk 4m 内否则「请到聚落办公室办理」；clanAtDesk 未入帮「你还没有加入帮派」；
 *     durableCall clan.office({clan, settlement})）；room.ts:4249 登记失败回 `sceneAck error = 「登记失败，请在本人持有的聚落办公室使用帮派账户权限办理」`；
 *     UI `buildProtectorTabSpec`（`ui/panels/pyramidSettlement.ts:96-131`）：有帮派且 `allowed(meInGang,"account")` 时显示「组织登记地点」/「登记本聚落」次按钮。
 *
 * 约束：只读观测（不改据点/帮派/税务/地块状态）；三行均为双号/租户硬前置，行级 state skip 由调用方处理，不伪造并发/税款/驱逐/登记结果。
 */
import { readOnlineProbeContext, readSecondAccountCapability } from "./g5-dev-g5-15.mjs";
import { readSharedSettlementOverview, readRoute } from "./g5-dev-g5-25.mjs";

export { readOnlineProbeContext, readSecondAccountCapability };

/** 只读共享据点运营观测：联机上下文 + 共享据点 overview + 当前 loc/realm/office 摘要。 */
export async function readSharedSettlementOpsState(page) {
  const ctx = await readOnlineProbeContext(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const overview = await readSharedSettlementOverview(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const detail = await page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const office = g.realm?.office && typeof g.realm.office === "object" ? g.realm.office : null;
    const gang = g.realm?.clan && typeof g.realm.clan === "object" ? g.realm.clan : null;
    let partyId = null;
    let memberCount = 0;
    try {
      const p = g.realm?.party?.party ?? null;
      partyId = p?.id ?? null;
      memberCount = p?.members && typeof p.members === "object" ? Object.keys(p.members).length : 0;
    } catch { /* ignore */ }
    const loc = g.loc ?? null;
    const liveMap = loc?.interById;
    const kinds = {};
    if (liveMap) {
      const vals = typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap);
      for (const it of vals) { const k = String(it?.kind ?? ""); if (k) kinds[k] = (kinds[k] ?? 0) + 1; }
    }
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted),
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null,
      office: office ? { settlement: office.settlement ?? null, hasOwner: Boolean(office.ownerOpenId), ownerOpenIdPrefix: office.ownerOpenId ? String(office.ownerOpenId).slice(0, 8) : null, tax: Number(office.tax ?? 0) } : null,
      gang: gang ? { hasGang: true, id: gang.id ?? null } : null,
      realmPartyId: partyId,
      realmPartyMemberCount: memberCount,
      interKinds: kinds,
      openidPrefix: g.realm?.openid ? String(g.realm.openid).slice(0, 8) : null,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  return { ok: ctx?.ok === true && overview?.ok === true && detail?.ok === true, ctx, overview, detail };
}

/** 源码事实（供 spec/result 记录与双号回归参考）。 */
export function sharedOpsSourceFacts() {
  return Object.freeze({
    concurrentRent: "game/server/gateway.ts:624-634：base.rent(settlement)/pyramid.buySettlement 受 this.landWriter 串行化，占用时其余请求客户端 toast「地块交易处理中，请稍后重试」并丢弃；core/systems/base/sharedSettlement.ts:49-66 sharedRentOffer：地块不存在/「地块已有租户」/「据点尚无主人」/「州服地块已满」；rentSharedPlot:92-131 距 plotsign ≤6m「请靠近地块告示牌」+ payPlotRent + 写 claims.plots/onlineHomestead.plotId",
    landTax: "core/systems/pyramid.ts:67-140,249-283：settlementTaxRate（玩家租户按 launderRatePerHour×TAX.withOwnerRate；NPC 按 wealth×0.001）、settlementTaxCap、addSettlementTax（按 sectorTaxRate 拆 district/governor）、collectSettlementTax→collectSharedTax（settlementOwner(g,id)?.id !== g.p.payoutOwner → 0；pay 在 taxTable 生成税款桌面现金堆）；base/settlementClaims.ts:321-327 sharedTaxAvailable（taxPayments/taxBySettlement 汇总减已领）",
    taxDesk: "game/server/gamesvr/desk.ts:105-235 Desk.issue/collect：issue 需 taxVan(loc,ch) 否则「必须在讨债车旁领取」；economy settlement/desk.go IssueEstateDesk 校验 e.Owner==actor 否则 permission denied、e.Tax<=0 ErrWalletInsufficientFunds；collect 需 reachBox/cashRoom「背包现金空间不足」→ estate.desk.collect；pyramid.collectSettlementTax 命令：距讨债车外「必须在讨债车旁领取」/结果 0「没有可领取的土地税或领取权限」；UI pyramidSettlement.ts:177-230：土地税「待收土地税款」/「领取税款」disabledReason 暂无可领税款/需在本据点内领取/需站在讨债车旁领取；mine=false note「只有据点所有者可以领取。」",
    evict: "core/systems/base/security.ts:64-112 evictBot：距 plotsign ≤6m「请靠近地块告示牌」；tenant 存在且 ≠'player' 否则「无法使用驱逐权」；建筑全部被攻破否则「需要先攻破全部建筑」；缺 eviction_right「缺少驱逐权」；动作 15s→clearEvictedPlot 掉落并清 tenant/建筑",
    gangOffice: "game/server/gamesvr/desk.ts:92-96 registerOffice：settlementAtDesk 需在据点办公室 4m 内否则「请到聚落办公室办理」；clanAtDesk 未入帮「你还没有加入帮派」；durableCall clan.office({clan, settlement})；room.ts:4249 失败 sceneAck error「登记失败，请在本人持有的聚落办公室使用帮派账户权限办理」；UI pyramidSettlement.ts:96-131 buildProtectorTabSpec：仅有帮派且 allowed(meInGang,'account') 显示「组织登记地点」/「登记本聚落」",
    doublePrecondition: "三行均需两名真实玩家同 realm/epoch 联机共享据点（第二账号+独立浏览器）：0598 同未租地块 6m 内同时租地；0599 据点主+租户且存在可收土地税；0600 同据点且有租户（第二账号）尝试驱逐/登记帮派办公室；不同 slot ≠ 服务端角色隔离，单账号不伪造",
  });
}

/** 归一环境分析（只读）：联机/双号能力/共享据点概况。 */
export function analyzeSharedOpsEnv(state) {
  const ctx = state?.ctx ?? {};
  const ov = state?.overview ?? {};
  const det = state?.detail ?? {};
  return {
    ok: state?.ok === true,
    remote: ctx.remote === true,
    hosted: ctx.hosted === true,
    locId: det.locId ?? ctx.locId ?? null,
    partySize: Number(ctx.partySize ?? 1) || 1,
    otherPlayers: Number(ctx.otherPlayers ?? 0) || 0,
    settlementsCount: Number(ov.settlementsCount ?? 0) || 0,
    totalOccupancy: Object.values(ov.occupancy ?? {}).reduce((n, v) => n + (Number(v) || 0), 0),
    ownPlotId: ov.ownPlotId ?? null,
    ownedSettlementCount: Array.isArray(ov.ownedSettlements) ? ov.ownedSettlements.length : 0,
    office: det.office ?? null,
    hasGang: Boolean(det.gang?.hasGang),
    realmPartyMemberCount: Number(det.realmPartyMemberCount ?? 0) || 0,
    interKinds: det.interKinds ?? {},
  };
}

export { readSharedSettlementOverview, readRoute };

export default {
  readSharedSettlementOpsState, sharedOpsSourceFacts, analyzeSharedOpsEnv,
  readOnlineProbeContext, readSecondAccountCapability, readSharedSettlementOverview, readRoute,
};
