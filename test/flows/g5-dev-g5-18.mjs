/**
 * g5-dev-g5-18：ROW-328（A搜索时B搜同柜出现占用提示 / 容器占用提示文案可见 / A取消后B可搜）专属 flow。
 *
 * 复用：g5-dev-g5-15（readOnlineProbeContext/containerBusySourceFacts/readSecondAccountCapability/readPartyState）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 容器占用：`core/systems/city/lootSession.ts:135-143 lootBusy/claimLoot`（owner=current()?.owner；owner!==ch 或快照
 *   data.busyBy!==ch.id → busy；claimLoot 返回「容器正被其他人搜索」）；`:113-127 current()`（opened 时 held=owner.box===sessionKey，
 *   否则 held=owner.action?.it===point；非持有清 owner）；`:163-170 releaseLoot`；`:202 revealLoot 置 opened=true；
 *   `studioLootRules.ts:1739,1819`（grid_search menu option blocked=role??busy）；`city/index.ts:722,1408,1454,1603` 同文案；
 *   `net/host.ts:886-912` 权威端写公共 inter 快照 data.busyBy=ownerId（副本 B 端按 busyBy 判 busy）。
 * - 取消：搜索读条中 Esc/移动打断 → 动作 cancel（`city/index.ts:1189` releaseLoot）或 current() 清 owner → 立即释放。
 * - 完成释放：A 读完条 → openBox(`boxes.ts:192` 关面板清 ch.box) + opened=true；A 关面板或离开交互距离才释放。
 *
 * 约束：需两名真人 criminal 玩家同城同柜（A/B 双端）→ 三行 state skip（不伪造 B 端）；单账号仅做联机环境能力只读探测
 * （不站到容器前、不按 E、不消耗容器资源）。
 */
import { readOnlineProbeContext, containerBusySourceFacts, readSecondAccountCapability } from "./g5-dev-g5-15.mjs";

export { readOnlineProbeContext, containerBusySourceFacts, readSecondAccountCapability };

/** 只读联机容器占用能力：remote/场景/同场真人数/其他玩家、city_container 总数/fresh 数/当前 busyBy 容器数。 */
export async function readContainerBusyCapability(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const l = g.loc ?? null;
    if (!l) return { ok: false, reason: "no-loc" };
    const defs = Array.isArray(l.def?.inter) ? l.def.inter : [];
    const liveMap = l.interById;
    const liveList = !liveMap ? [] : (typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap));
    const all = [...defs, ...liveList];
    const seen = new Set();
    const containers = [];
    for (const it of all) {
      if (!it || it.kind !== "city_container" || !it.id || seen.has(it.id)) continue;
      seen.add(it.id);
      const live = typeof l.getInter === "function" ? l.getInter(it.id) : null;
      const src = live ?? it;
      const d = src.data ?? it.data ?? {};
      containers.push({
        id: String(it.id),
        blueprintId: d.blueprintId ?? it.blueprintId ?? null,
        enabled: src.enabled !== false,
        hidden: src.hidden === true,
        looted: d.looted === true,
        opened: d.opened === true,
        busyBy: Number.isFinite(Number(d.busyBy)) ? Number(d.busyBy) : null,
      });
    }
    const fresh = containers.filter((c) => c.enabled && !c.hidden && !c.looted && !c.opened);
    const players = (Array.isArray(l.chars) ? l.chars : []).filter((c) => c && c.kind === "player");
    const ch = l.player ?? null;
    let cityRun = null;
    try {
      const run = g.s?.sys?.city?.run ?? g.seat?.sys?.cityRun ?? null;
      cityRun = run ? { points: Number(run.points ?? 0) || 0, wanted: Number(run.wanted ?? 0) || 0 } : null;
    } catch { cityRun = null; }
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), locId: l.def?.id ?? null, locKind: l.def?.kind ?? null,
      identity: g.p?.identity ?? null,
      playerCount: players.length,
      otherPlayers: ch ? players.filter((p) => p !== ch).length : players.length,
      containerTotal: containers.length,
      freshContainers: fresh.length,
      busyContainers: containers.filter((c) => c.busyBy !== null).length,
      sample: fresh.slice(0, 6).map((c) => ({ id: c.id, blueprintId: c.blueprintId })),
      cityRun,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 归一单账号联机环境探测（problems 空即通过）：联机 remote、roam、otherPlayers 数值、第二账号能力不可用。 */
export function analyzeContainerBusyEnv(ctx, cap, second) {
  const problems = [];
  if (!ctx?.ok) problems.push(`联机上下文不可读（${ctx?.reason ?? "unknown"}）`);
  if (ctx?.ok && ctx.remote !== true) problems.push(`非联机 remote（remote=${ctx.remote}）`);
  if (ctx?.ok && ctx.locId !== "roam") problems.push(`非城市场景（locId=${ctx.locId ?? "无"}）`);
  if (ctx?.ok && typeof ctx.otherPlayers !== "number") problems.push("otherPlayers 非数值");
  if (!cap?.ok) problems.push(`容器能力读取失败（${cap?.reason ?? "unknown"}）`);
  if (second?.available === true) problems.push("readSecondAccountCapability.available 应为 false（当前无第二账号编排）");
  if (second && !String(second.reason ?? "").includes("第二")) problems.push("第二账号能力 reason 未写明需要第二账号");
  const other = ctx?.otherPlayers ?? null;
  return {
    problems,
    ok: problems.length === 0,
    singleAccount: other === 0 && (ctx?.partySize ?? 1) < 2,
    remote: ctx?.remote === true, locId: ctx?.locId ?? null, locKind: ctx?.locKind ?? null,
    partySize: ctx?.partySize ?? null, otherPlayers: other, playerCount: ctx?.playerCount ?? null,
    containerTotal: cap?.containerTotal ?? null, freshContainers: cap?.freshContainers ?? null,
    busyContainers: cap?.busyContainers ?? null, sample: cap?.sample ?? [],
    second: { available: second?.available === true, configuredKeys: second?.configuredKeys ?? [], reason: second?.reason ?? "" },
  };
}

export default { readContainerBusyCapability, analyzeContainerBusyEnv, readOnlineProbeContext, containerBusySourceFacts, readSecondAccountCapability };
