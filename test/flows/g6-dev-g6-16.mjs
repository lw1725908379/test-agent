/**
 * g6-dev-g6-16（ROW-356）专属 flow：联机小队能力只读读取、火烈鸟礁出口菜单组队/独自行选项分析、队伍出行源码事实。
 * 复用 g6-dev-g6-13（readOnlineEnvMode）与 g6-dev-g6-01（prepareWalkAtMotelExit/waitMotelExitMenu）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 火烈鸟礁出口菜单：`core/systems/drops.ts:867-886` motel 分支 options=[{id:"use", text:"打开全局地图"}, {id:"roam", text:"前往迈阿密海滨特区"}]；
 *   选择 roam → `g.act("travel.go",{id:"roam"})`（不传 solo）。无「独自前往」选项。
 * - 组队进城：`core/systems/party.ts:35-77` partyCityEntryBlocked/partyCityEntryPlan（标签「进入」/「全队进入」/「准备并提醒队长」/「提醒队长出发」）；
 *   `net/host.ts:1437-1471 interceptCityTravel`：非 solo 且 party.size>=2 → `localParty.proposeEnterCity(seat.id,destId)`
 *   （`net/party.ts:749-790`）：全员未就绪时建 readyCheck{kind:"enterCity", totalSec:PARTY_READY_MS/1000=15s}，发起 toast
 *   「已发起全队进入迈阿密海滨特区，等待队友确认」，另一端弹 enterCity 确认，全员 ready 后 dispatchEnterCity 两端进入。
 * - 独自/单独：`core/systems/travel.ts:170-189 travel.go` 命令层支持 solo?:boolean；`net/host.ts:1441-1445` 当 solo=true 且
 *   party.size>=2 → toast PARTY_SOLO_CITY_BLOCKED（core/systems/party.ts:31「单独进城前请先退出小队」）并拦截（不读条/不拉队友）；
 *   `net/realmClient.ts:1484-1490` 大厅侧同样拦截。party.size=1 时 solo 等同普通进入。游戏代码无「独自前往」按钮引用
 *   （仅 i18n 字典残留「独自前往迈阿密海滨特区」字符串）。
 */
import { readOnlineEnvMode } from "./g6-dev-g6-13.mjs";

export { readOnlineEnvMode };

/** 只读小队/在线能力（remote 客户端大厅队籍或场景队信息兜底记录）。 */
export async function readPartyCapability(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const loc = g.loc ?? null;
    const pl = loc?.player ?? null;
    const players = (Array.isArray(loc?.chars) ? loc.chars : []).filter((c) => c && c.kind === "player");
    const realmParty = g.realm?.party?.party ?? null;
    const realmMembers = realmParty?.members && typeof realmParty.members === "object" ? Object.keys(realmParty.members).length : 0;
    let seatPartySize = 0;
    try { seatPartySize = Number(g.seat?.sys?.party?.size ?? 0) || 0; } catch { seatPartySize = 0; }
    const partySize = Math.max(1, seatPartySize, realmMembers);
    const cap = g.backend?.capabilities ?? null;
    return {
      ok: true,
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), hasServer: Boolean(g.hasServer), externalCycle: Boolean(g.externalCycle),
      backendMode: g.backend?.mode ?? null,
      identity: g.p?.identity ?? null,
      playerCount: players.length,
      otherPlayers: players.filter((p) => p !== pl).length,
      partySize,
      seatPartySize,
      realmMemberCount: realmMembers,
      realmPartyId: realmParty?.id ?? null,
      realmPartyLeader: realmParty?.leader_openid ?? realmParty?.leaderOpenId ?? null,
      capabilities: cap ? { mode: cap.mode ?? null, remoteParty: Boolean(cap.remoteParty), multiplayer: Boolean(cap.multiplayer) } : null,
      partySources: {
        seatParty: seatPartySize > 0 ? "seat.sys.party.size" : null,
        realmParty: realmMembers > 0 ? "realm.party.party.members" : null,
      },
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), partySize: 1, otherPlayers: 0 }));
}

/** 分析火烈鸟礁出口世界菜单（readWorldMenuState/analyzeExitMenu 兼容输入），核对组队/独自选项与旧 CSV 标签。 */
export function analyzePartyEntryMenu(menuState, { oldLabels = ["独自前往", "汇合进入"] } = {}) {
  const opts = Array.isArray(menuState?.options) ? menuState.options : [];
  const norm = opts.map((o) => ({
    id: o?.id ?? null,
    text: String(o?.text ?? ""),
    blocked: o?.blocked ?? null,
    selected: o?.selected === true,
    disabled: o?.disabled === true || Boolean(o?.blocked),
    targetId: o?.targetId ?? null,
  }));
  const useOpt = norm.find((o) => o.id === "use" || /打开全局地图/.test(o.text)) ?? null;
  const roamOpt = norm.find((o) => o.id === "roam" || /前往迈阿密海滨特区/.test(o.text)) ?? null;
  const soloOption = norm.find((o) => /独自/.test(o.text)) ?? null;
  const oldLabelsShown = (oldLabels ?? []).filter((label) => norm.some((o) => o.text.includes(label)));
  return {
    open: Boolean(menuState?.open),
    title: String(menuState?.title ?? ""),
    options: norm,
    useOption: useOpt,
    roamOption: roamOpt,
    useReady: Boolean(useOpt && !useOpt.blocked),
    roamReady: Boolean(roamOpt && !roamOpt.blocked),
    hasSoloOption: Boolean(soloOption),
    soloOption,
    oldLabelsShown,
  };
}

/** 组队/独自前往源码事实（供 observed/legacyCsvDiff）。 */
export function partyTravelSourceFacts() {
  return {
    partyReadyMs: 15000,
    soloBlockedText: "单独进城前请先退出小队",
    dualEndRequiresParty: true,
    soloBlockedForParty: true,
    uiHasSoloOption: false,
    exitMenuSource: "core/systems/drops.ts:867-886 motel options=[{id:\"use\",text:\"打开全局地图\"},{id:\"roam\",text:\"前往迈阿密海滨特区\"}]，roam→g.act(\"travel.go\",{id:\"roam\"}) 不传 solo",
    groupEntrySource: "core/systems/party.ts:35-77 partyCityEntryPlan（进入/全队进入/准备并提醒队长/提醒队长出发）；net/host.ts:1437-1471 interceptCityTravel → net/party.ts:749-790 proposeEnterCity（readyCheck kind=enterCity/totalSec=PARTY_READY_MS/1000=15s/发起 toast 已发起全队进入迈阿密海滨特区，等待队友确认）",
    soloSource: "core/systems/travel.ts:170-189 travel.go solo?:boolean；net/host.ts:1441-1445 与 net/realmClient.ts:1484-1490 在 party.size>=2 时 toast PARTY_SOLO_CITY_BLOCKED（party.ts:31 单独进城前请先退出小队）并拦截；party.size=1 时等同普通进入；游戏代码无「独自前往」按钮（i18n 字典残留未引用）",
    sourceRefs: [
      "core/systems/drops.ts:852-889",
      "core/systems/party.ts:31-38,48-77,317-319,425-445",
      "net/host.ts:1409,1437-1471；net/party.ts:30,749-790,943；net/realmClient.ts:1484-1490",
      "core/systems/travel.ts:145-189；ui/panels/map.ts:1456-1560",
    ],
  };
}

export default {
  readOnlineEnvMode, readPartyCapability, analyzePartyEntryMenu, partyTravelSourceFacts,
};
