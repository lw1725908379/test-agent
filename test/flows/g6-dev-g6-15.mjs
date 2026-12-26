/**
 * g6-dev-g6-15（ROW-355）专属 flow：地盘战（war:*）在线可构造性只读探测与源码事实记录。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 单机/离线地盘战：`core/systems/gangs/wars.ts:37-59 warEntryStatus` 需 g.hasServer / visibleWar / 玩家帮派在 war.bids /
 *   allowed(member,"fight") / 平民身份 / party≤1 / 再入冷却；`joinWar(:61-119)` → `startWar` 进入 war:<businessId>；
 *   仅非 remote/hosted 可 `g.advance` 跳过准备时间（WAR_PREP_SEC=420 / WAR_FIGHT_SEC=900 / WAR_END_SEC=480 / WAR_REENTRY_MS=15000）。
 * - 在线托管地盘战：`net/cluster.ts:270-298` gangs.joinWar → GangRealm.admit(owner,target) 返回 GangWarTicket →
 *   创建 war:<businessId> Host → `prepareGangWar`（net/host.ts:2647-2676）→ `travelToGangWar`；`core/locations/war.ts:126
 *   prepareHostedWar` 对 `g.externalCycle || g.realm` 直接返回 false；在线 remote capabilities 含 externalCycle/multiplayer/
 *   worldContests（backend/remote/index.ts:20-38）。
 * - 结算/离场源码（供 observed）：war.ts:202-213 finish（phase=end/winnerName/onEnd）；wars.ts:121-180 resolveWar
 *   （商户胜者 pending+=WAR_PRIZE[tier]（[0,250000,500000,900000]）/business.owner=winnerId/gangWarResolved；地区原控制者得
 *   taxPool、district.gangId=winnerId/districtChanged）；gangRealm.ts:606-632 finish（played/bothPresent/winner.pending/owner/
 *   conflictNews）；ui/panels/war.ts:146-206 warCall 胜/负/平大字；ui-shared/warResult.ts:14-72 结算条；war.ts:26-34
 *   ctl.leaveWar 仅 prep 可离场；war.ts:444-450 end 到点 eachHuman g.leave("exit") 自动送回 warOrigins（host.ts:1527-1530）。
 * - GM 命令目录（test/flows/gm.mjs GM_RUN_COMMANDS，对应产品 core/systems/tools.ts）无帮派/地盘战动作。
 */
import { readOnlineEnvMode } from "./g6-dev-g6-13.mjs";

export { readOnlineEnvMode };

/** 只读地盘战/在线模式能力（不改变任何状态；remote 客户端 g.s.sys 可能不可读，全部兜底记录）。 */
export async function readWarCapability(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const loc = g.loc ?? null;
    const cap = g.backend?.capabilities ?? null;
    let wars = null;
    let gangs = null;
    let gangsErr = null;
    try {
      const st = g.s?.sys?.gangs ?? null;
      if (st) {
        wars = (Array.isArray(st.wars) ? st.wars : []).map((w) => ({
          businessId: w?.businessId ?? null, resolved: w?.resolved === true, prepareH: w?.prepareH ?? null,
          winner: w?.winner ?? null, bids: (Array.isArray(w?.bids) ? w.bids : []).map((b) => b?.gangId ?? null),
        }));
        gangs = (Array.isArray(st.gangs) ? st.gangs : []).map((x) => ({ id: x?.id ?? null, name: x?.name ?? null, members: (Array.isArray(x?.members) ? x.members : []).length }));
      }
    } catch (e) {
      gangsErr = String(e?.message ?? e).slice(0, 120);
    }
    let partySize = 1;
    try {
      const n = Number(g.seat?.sys?.party?.size ?? 0);
      if (Number.isFinite(n) && n >= 1) partySize = n;
    } catch { partySize = 1; }
    const locId = loc?.def?.id ?? null;
    return {
      ok: true,
      locId, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
      locIsWarRoom: typeof locId === "string" && locId.startsWith("war:"),
      hasWarLayout: Boolean(loc?.def?.warLayout),
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), hasServer: Boolean(g.hasServer), externalCycle: Boolean(g.externalCycle),
      backendMode: g.backend?.mode ?? null,
      capabilities: cap ? {
        mode: cap.mode ?? null, multiplayer: Boolean(cap.multiplayer), externalCycle: Boolean(cap.externalCycle),
        worldContests: Boolean(cap.worldContests), clanEnabled: Boolean(cap.clanEnabled),
      } : null,
      realm: typeof g.realm === "string" ? g.realm : (g.realm?.realm ?? null),
      identity: g.p?.identity ?? null,
      partySize,
      stats: g.p?.stats ? { war_reentry_h: g.p.stats.war_reentry_h ?? null } : null,
      gangsSysReadable: Boolean(g.s?.sys?.gangs),
      gangs, wars, gangsErr,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), locIsWarRoom: false, gangsSysReadable: false, wars: null }));
}

/** 汇总在线单账号地盘战可构造性（constructible=false + reasons；静态 GM 命令目录过滤帮派/地盘战动作）。 */
export function summarizeWarConstructibility({ envMode = null, warCap = null, gmCommands = [] } = {}) {
  const gmGangWar = (Array.isArray(gmCommands) ? gmCommands : [])
    .filter((c) => /gang|war|帮派|地盘/i.test(`${c?.id ?? ""} ${c?.label ?? ""} ${c?.group ?? ""}`));
  const inactiveWars = (Array.isArray(warCap?.wars) ? warCap.wars : []).filter((w) => w && w.resolved !== true);
  const reasons = [];
  if (warCap?.ok !== true) reasons.push("地盘战能力状态不可读（warCap.ok=false）");
  if (warCap?.locIsWarRoom !== true) reasons.push(`当前不在战场房间（locId=${warCap?.locId ?? envMode?.locId ?? "未知"}；war:* 房间未进入）`);
  if (warCap?.gangsSysReadable !== true) reasons.push("remote 客户端不暴露本地 g.s.sys.gangs 状态；帮派/竞标/战局由服务端 cluster/GangRealm 权威维护");
  if (!inactiveWars.length) reasons.push("未观测到未结束地盘战战局；入场需玩家帮派在 war.bids（core/systems/gangs/wars.ts:37-59 warEntryStatus）");
  if (!gmGangWar.length) reasons.push("GM 命令目录（GM_RUN_COMMANDS）无帮派/地盘战动作，无法经授权 GM setup 构造帮派、竞标或战局");
  reasons.push("在线托管地盘战仅由服务端 cluster GangRealm.admit/prepareGangWar 下发 war:<businessId> 房（net/cluster.ts:270-298；net/host.ts:2647-2676）；prepareHostedWar 拒绝 externalCycle/realm（core/locations/war.ts:126）");
  reasons.push("旧 CSV 前置「单机地盘战已进入可完成状态」属离线单机（?solo/local）入口；按 2026-12-18 口径不切离线、不 GM 强构造、不伪称覆盖");
  const constructible = Boolean(warCap?.locIsWarRoom === true || inactiveWars.length > 0 || gmGangWar.length > 0);
  return {
    constructible,
    reasons,
    gmGangWarCommands: gmGangWar.map((c) => c?.id ?? null),
    inactiveWarCount: inactiveWars.length,
    warCapReadable: warCap?.ok === true,
    envReadable: envMode?.ok === true,
    onlineManaged: Boolean(warCap?.remote || warCap?.hosted || warCap?.externalCycle || warCap?.capabilities?.externalCycle),
    partySize: Number(warCap?.partySize ?? 1),
    identity: warCap?.identity ?? null,
  };
}

/** 地盘战结算/离场源码事实（待未来离线/服务端排期可执行时对照；原版数值待确认）。 */
export function warSourceFacts() {
  return {
    timings: { prepSec: 420, fightSec: 900, endSec: 480, reentryMs: 15000 },
    prizes: [0, 250000, 500000, 900000],
    settlement: {
      finish: "war.ts:202-213 finish：state.phase=end、progress.winnerName、endEnds=loc.time+WAR_END_SEC、spec.onEnd(winner)",
      business: "wars.ts:121-180 resolveWar / gangRealm.ts:606-632 finish：胜者 pending += WAR_PRIZE[business.tier]（0/250000/500000/900000），business.owner=winnerId，发 gangWarResolved",
      district: "wars.ts:121-180 resolveWar：原控制者 pending += district.taxPool(+governorPool)，district.gangId=winnerId，发 districtChanged",
      fees: "core/systems/gangs/auction.ts settleWarFees（charge/release/cancel）",
      verdictUI: "ui/panels/war.ts:146-206 warCall（胜利！/失败！/平局）；ui-shared/warResult.ts:14-72 结算条（己方存活/对方存活/结算倒计时）",
    },
    leave: {
      prep: "war.ts:26-34 ctl.leaveWar 仅 phase=prep 可 g.leave(\"exit\")",
      end: "war.ts:444-450 end 到点 g.eachHuman(() => g.leave(\"exit\")) 自动送回 warOrigins（host.ts:1527-1530）",
      single: "war.ts afterLeave 单机返回进场前 origin；在线 GangRealm.finish/arrive 结算与离场",
    },
    sourceRefs: [
      "core/locations/war.ts:26-34,100-121,154,176-186,212-223,366-490",
      "core/systems/gangs/wars.ts:37-59,61-119,121-180",
      "net/host.ts:1527-1530,2647-2676；net/cluster.ts:270-298；net/gangRealm.ts:536-632",
      "ui/panels/war.ts:146-206；ui-shared/warResult.ts:14-72；render/feedbackAudio.ts:175",
      "core/systems/gangs/index.ts:77,127-131；ui/panels/gang.ts:403；ui/panels/gangBusiness.ts:46；ui/panels/districtLord.ts:49-56",
    ],
  };
}

export default {
  readOnlineEnvMode, readWarCapability, summarizeWarConstructibility, warSourceFacts,
};
