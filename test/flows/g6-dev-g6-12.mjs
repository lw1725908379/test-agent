/**
 * g6-dev-g6-12（ROW-352）专属 flow：作业完成未领取后离开再返回领取、单账号双人同点竞争能力判定、巡警介入劫案观察。
 * 再导出 g6-dev-g6-07 通用劫案能力。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - `heists.ts:320-360 complete`：egg/buletti attempt 结束 phase=ready（无人值守奖励等待领取）；`claim()`（:362-390）仅 phase=ready 时
 *   option id=take 可用，读条 takeSec=2 后 `giveCityLootNoDrop` 入包（egg=imperial_gold_crown；buletti=buletti_soltempra）+ `claimHeistLoot`
 *   写 core 签收 → phase=done + 10h 冷却；未领取前离开交互距离但仍在同一大劫案建筑区域内，`tickHeistCases` 仍计在场劫匪，工具/ready 状态保持；
 *   若离开整栋建筑区域 >leaveGraceSec(5s) 且未领取核心物 → `endWithoutClear`→`clearRegionDevicesAndSecurity`→`abortRegionHeists` 清缴重置（进度不保留）。
 * - 双人竞争：`grandHeist/lifecycle.ts:25-27` 仅 `isEffectiveCriminal(ch) && ch.kind === "player"` 可开案；GM bot 是 NPC，
 *   单账号无第二真实玩家 B → 按 data-precondition(state) 最小行级记录，不伪造 B 端。
 * - 巡警介入：`police/index.ts:1134-1157 activeHeistJob` 对 phase=attempt 的劫案返回 confiscate、对 open/ready 返回 reset；`heistStep:2064-2085`
 *   走到案点 `loc.interact(ch, it, option)`；`heists.ts:391-420 confiscate()`（4s，phase=idle/left=0/奖励给警，不返还已消耗工具、不写玩家冷却）
 *   与 `reset():557-582`（7s，closeHeist 复位 phase=idle/清门/保留冷却，bankGroup 共享赏金）；`grandHeist/dispatch.ts:94-130` 在 alarm 期派
 *   `dispatchRegularHeistPatrol` 给 quickestPatrol 巡警并 `assignCase`；`police/index.ts:1985-2019 heistResponse` 由 assigned case 驱动。
 *   本 flow 观察自然巡警介入（不 GM 刷警察，不预设所有案件都重置），记录阶段/工具/巡逻状态与 toast。
 */
import { readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, heistSiteKey, heistSiteIdOf,
} from "./g6-dev-g6-07.mjs";
import { tpAwayFromTarget } from "./loot-interact.mjs";
import { tpToPoint } from "./start.mjs";

const GALLERY_INTERIOR = { x0: 496.55, x1: 545.45, z0: 703.25, z1: 737.15 };

/** 0427：在 gallery 建筑室内选离案点 minDist 以外的合法落点（避免走出大劫案区域触发清缴）。 */
async function findInteriorFarPoint(page, target, { minDist = 6.5, bounds = GALLERY_INTERIOR } = {}) {
  return page.evaluate((cfg) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const gr = l?.grid;
    if (!l || !p) return { ok: false, reason: "no-scene" };
    const waterY = Number.isFinite(Number(l?.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const cands = [];
    for (let r = cfg.minDist + 1.2; r <= cfg.minDist + 6; r += 0.5) {
      for (let a = 0; a < 360; a += 12) {
        const rad = (a * Math.PI) / 180;
        const x = cfg.x + Math.cos(rad) * r;
        const z = cfg.z + Math.sin(rad) * r;
        if (x < cfg.bounds.x0 + 1.2 || x > cfg.bounds.x1 - 1.2 || z < cfg.bounds.z0 + 1.2 || z > cfg.bounds.z1 - 1.2) continue;
        let y = null;
        try { y = Number(gr?.groundAt?.(x, z)); } catch { y = null; }
        if (!Number.isFinite(y) || y <= waterY + 0.05) continue;
        let blocked = false;
        try {
          blocked = Boolean(gr?.circleBlocked?.(x, z, 0.35, y + 0.05))
            || Boolean(gr?.resolveCircle?.({ x, z }, 0.35, y + 0.05, y + 1.6));
        } catch { blocked = true; }
        if (blocked) continue;
        cands.push({ x: +x.toFixed(2), z: +z.toFixed(2), y: +y.toFixed(2), dist: +Math.hypot(x - cfg.x, z - cfg.z).toFixed(2) });
      }
    }
    if (!cands.length) return { ok: false, reason: "no-interior-far" };
    cands.sort((a, b) => a.dist - b.dist);
    return { ok: true, ...cands[0] };
  }, { x: target.x, z: target.z, minDist, bounds }).catch(() => ({ ok: false, reason: "eval-err" }));
}

export {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE,
};

/** 0428 前置能力：是否存在第二真人玩家（联机两名玩家）。 */
export async function readTwoPlayerCapability(page) {
  const raw = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene" };
    const players = (l.chars ?? []).filter((c) => c && c.kind === "player");
    return {
      ok: true, locId: l.def?.id ?? null, playerId: pl.id ?? null,
      players: players.map((p) => ({ id: p.id ?? null, name: p.name ?? null, self: p === pl })),
      otherPlayers: players.filter((p) => p !== pl).length,
      charsCount: (l.chars ?? []).length,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  const other = Number(raw?.otherPlayers ?? 0);
  const reasons = [];
  if (!raw?.ok) reasons.push(raw?.reason ?? "scene-unavailable");
  if (other <= 0) reasons.push(`单账号：场景内仅 ${Number(raw?.players?.length ?? 0)} 名真人玩家，无第二玩家 B 可同时尝试同一劫案（联机前置）`);
  reasons.push("GM bot 角色无真实玩家席位/门票/交互端回执，不能替代 B 玩家（不伪造）");
  return { ok: Boolean(raw?.ok), constructible: other > 0, otherPlayers: other, players: raw?.players ?? [], charsCount: raw?.charsCount ?? 0, reasons, raw };
}

/** 0427：phase=ready 未领取时离开交互距离（保持在建筑/大劫案区域内）→ 返回案点 → 读阶段与「拿取」菜单。 */
export async function observeLeaveSiteAndReturn(page, { siteId, minDist = 6.5, testInfo = null, reason = "ROW-352-0427" } = {}) {
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, stage: "state", reason: `unknown-site:${siteId}` };
  const before = await readVaultState(page);
  const site = before?.sites?.[key] ?? null;
  if (!site?.ok) return { ok: false, stage: "state", reason: "site-missing", before };
  const target = { id: site.id, x: site.x, z: site.z, y: site.y, radius: site.radius };
  const zonesBefore = (before?.player?.zones ?? []).map((z) => z.id);
  let far = await findInteriorFarPoint(page, target, { minDist });
  if (far.ok) {
    const tp = await tpToPoint(page, { x: far.x, z: far.z, y: far.y }, { tolX: 1.2, tolZ: 1.2, tolY: 0.8 })
      .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 100) }));
    const pos = tp?.after?.pos ?? null;
    const distToTarget = pos ? Math.hypot(pos.x - target.x, pos.z - target.z) : null;
    far = { ok: Boolean(tp.ok && distToTarget !== null && distToTarget > 6.2), reason: tp.ok ? null : `tp:${tp.reason ?? "failed"}`, far, tp, pos, distToTarget };
  }
  if (!far.ok) far = await tpAwayFromTarget(page, target, { minDist }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!far.ok) return { ok: false, stage: "input", reason: `leave-failed:${far.reason ?? "tp-rejected"}`, before, far };
  await page.waitForTimeout(1_200).catch(() => undefined);
  const mid = await readVaultState(page);
  const midSite = mid?.sites?.[key] ?? null;
  const ret = await prepareBankSite(page, siteId, {
    menuPredicate: (m) => (m?.options ?? []).length > 0, distance: 1.2, timeoutMs: 8_000,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  const after = await readVaultState(page);
  const afterSite = after?.sites?.[key] ?? null;
  const menuModel = ret.ok ? { ok: true, title: ret.menu?.title ?? "", options: ret.menu?.options ?? [] } : null;
  const analysis = menuModel ? analyzeVaultMenu(menuModel) : null;
  const take = (analysis?.options ?? []).find((o) => o.id === "take") ?? null;
  const returned = Boolean(ret.ok && afterSite && Number.isFinite(Number(afterSite.dist)) && afterSite.dist <= Number(afterSite.radius ?? 2) + 0.8);
  return {
    ok: returned,
    stage: ret.ok ? "returned" : (ret.stage === "target" ? "state" : "input"),
    reason: ret.ok ? (returned ? null : `not-near-site(dist=${afterSite?.dist ?? "?"})`) : (ret.reason ?? "return-stand-failed"),
    siteId, siteKey: key, far, ret,
    before: { phase: site.phase ?? null, left: site.left ?? null, zones: zonesBefore, inv: before?.inv ?? null },
    mid: { phase: midSite?.phase ?? null, left: midSite?.left ?? null, dist: midSite?.dist ?? null, zones: (mid?.player?.zones ?? []).map((z) => z.id), leftBefore: site.left ?? null },
    after: { phase: afterSite?.phase ?? null, left: afterSite?.left ?? null, dist: afterSite?.dist ?? null, radius: afterSite?.radius ?? null, inv: after?.inv ?? null, zones: (after?.player?.zones ?? []).map((z) => z.id) },
    menu: analysis, takeOption: take, state: after,
  };
}

/** 读案点附近警察分布/动作（只读，用于 0429 巡警介入观察）。 */
export async function readPoliceNearSite(page, siteId) {
  return page.evaluate((wantSite) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, policeCount: 0, nearCount: 0, nearestDist: null, actions: [] };
    const it = l.getInter?.(wantSite) ?? (l.def?.inter ?? []).find((x) => x && x.id === wantSite) ?? null;
    if (!it) return { ok: false, reason: "site-missing", policeCount: 0, nearCount: 0, nearestDist: null, actions: [] };
    const cops = (l.chars ?? []).filter((c) => c && c.alive !== false && c.faction === "police" && c.kind !== "player");
    const dists = cops.map((c) => ({ ch: c, dist: +Math.hypot(Number(c.x) - Number(it.x), Number(c.z) - Number(it.z)).toFixed(2) }))
      .sort((a, b) => a.dist - b.dist);
    const near = dists.filter((x) => x.dist <= 25);
    const actions = dists.filter((x) => x.dist <= 35 && x.ch.action).map((x) => ({
      dist: x.dist, kind: x.ch.action.kind ?? null, label: x.ch.action.label ?? null,
      method: x.ch.action.method ?? null, t: Number(x.ch.action.t ?? 0), dur: Number(x.ch.action.dur ?? 0),
      itId: x.ch.action.it?.id ?? null,
    }));
    return {
      ok: true, siteId: wantSite, site: { x: Number(it.x), z: Number(it.z) },
      policeCount: cops.length, nearCount: near.length,
      nearestDist: dists.length ? dists[0].dist : null,
      actions,
    };
  }, siteId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), policeCount: 0, nearCount: 0, nearestDist: null, actions: [] }));
}

/**
 * 0429：劫案 attempt 进行中观察巡警介入（自然调度 dispatchRegularHeistPatrol/activeHeistJob，不 GM 刷警察）：
 * 轮询 site phase/left + 案点附近警察数量/动作 + 玩家工具库存，直到阶段变化或超时；返回轨迹与规则分类。
 */
export async function observePoliceIntervention(page, {
  siteId = BANK_SITE, timeoutMs = 110_000, pollMs = 500, hooks = null, reason = "ROW-352-0429",
} = {}) {
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, reason: `unknown-site:${siteId}` };
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const st0 = await readVaultState(page);
  const site0 = st0?.sites?.[key] ?? null;
  const phaseBefore = site0?.phase ?? null;
  const leftBefore = site0?.left ?? null;
  const invBefore = st0?.inv ?? null;
  const t0 = Date.now();
  const trajectory = [];
  let lastPush = -1_000_000;
  let lastState = st0;
  let lastPolice = null;
  let maxNear = 0;
  let minNearest = null;
  let policeSeen = false;
  let policeSeenHookFired = false;
  let actionSeen = null;
  let sawReady = false;
  const phaseTrace = [];
  let phaseAfter = phaseBefore;
  let leftAfter = leftBefore;
  let stopReason = "timeout";
  while (Date.now() - t0 < timeoutMs) {
    lastState = await readVaultState(page);
    lastPolice = await readPoliceNearSite(page, siteId).catch(() => null);
    const s = lastState?.sites?.[key] ?? null;
    phaseAfter = s?.phase ?? null;
    leftAfter = s?.left ?? null;
    const elapsed = Date.now() - t0;
    if (lastPolice?.nearCount > 0) policeSeen = true;
    if (lastPolice?.policeCount > 0 && lastPolice?.nearestDist !== null && Number(lastPolice.nearestDist) <= 40) policeSeen = true;
    if (policeSeen && !policeSeenHookFired) {
      policeSeenHookFired = true;
      await callHook("onPoliceSeen", { state: lastState, police: lastPolice, elapsed });
    }
    maxNear = Math.max(maxNear, Number(lastPolice?.nearCount ?? 0));
    if (lastPolice?.nearestDist !== null && lastPolice?.nearestDist !== undefined) {
      minNearest = minNearest === null ? Number(lastPolice.nearestDist) : Math.min(minNearest, Number(lastPolice.nearestDist));
    }
    if (!actionSeen && (lastPolice?.actions ?? []).length) actionSeen = lastPolice.actions.slice(0, 4);
    if (elapsed - lastPush >= 5_000 || trajectory.length === 0) {
      lastPush = elapsed;
      trajectory.push({
        ms: elapsed, phase: phaseAfter, left: leftAfter,
        inv: lastState?.inv ?? null,
        policeCount: lastPolice?.policeCount ?? 0, nearCount: lastPolice?.nearCount ?? 0,
        nearestDist: lastPolice?.nearestDist ?? null,
        actions: (lastPolice?.actions ?? []).map((a) => `${a.kind ?? ""}:${a.method ?? ""}@${a.dist}`),
      });
    }
    if (phaseAfter !== phaseBefore) {
      if (phaseAfter === "idle") { stopReason = "phase-changed"; break; }
      if (phaseAfter === "ready") { sawReady = true; }
      if (!phaseTrace.length || phaseTrace[phaseTrace.length - 1].phase !== phaseAfter) {
        phaseTrace.push({ ms: elapsed, phase: phaseAfter, left: leftAfter });
      }
    }
    if (policeSeen && actionSeen && phaseAfter === "attempt") {
      // 巡警已到达并尝试介入；继续等到超时（confiscate 4s 可能完成）或阶段变化
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  await callHook("onDone", { state: lastState, police: lastPolice, trajectory });
  const finalState = lastState ?? (await readVaultState(page));
  const finalSite = finalState?.sites?.[key] ?? null;
  phaseAfter = finalSite?.phase ?? phaseAfter;
  leftAfter = finalSite?.left ?? leftAfter;
  let rule = "no-phase-change";
  if (phaseBefore === "attempt" && sawReady && phaseAfter === "idle") rule = "completed-unready-then-reset";
  else if (phaseBefore === "attempt" && phaseAfter === "idle") rule = "interrupted-confiscated";
  else if (phaseBefore === "attempt" && phaseAfter === "ready") rule = "completed-unready";
  else if (phaseBefore === "attempt" && phaseAfter === "open") rule = "completed-open";
  else if (phaseBefore === "attempt" && phaseAfter === "done") rule = "completed-done";
  else if (phaseBefore === "ready" && phaseAfter === "idle") rule = "reset-ready";
  else if (phaseBefore === "open" && phaseAfter === "idle") rule = "reset-open";
  return {
    ok: Boolean(finalState?.ok),
    siteId, siteKey: key,
    phaseBefore, leftBefore, phaseAfter, leftAfter,
    invBefore, invAfter: finalState?.inv ?? null,
    toolBefore: invBefore?.[(siteId === BANK_SITE ? "drill" : siteId === EGG_SITE ? "glasscutter" : siteId === BULETTI_SITE ? "jammer" : "")] ?? null,
    toolAfter: (finalState?.inv ?? {})[(siteId === BANK_SITE ? "drill" : siteId === EGG_SITE ? "glasscutter" : siteId === BULETTI_SITE ? "jammer" : "")] ?? null,
    policeSeen, maxNear, minNearest, actionSeen,
    lastPolice: lastPolice ? { policeCount: lastPolice.policeCount, nearCount: lastPolice.nearCount, nearestDist: lastPolice.nearestDist, actions: lastPolice.actions ?? [] } : null,
    rule, stopReason, sawReady, phaseTrace,
    ms: Date.now() - t0, trajectory,
    toasts: finalState?.toasts ?? [],
    state: finalState,
  };
}

export default {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE,
  readTwoPlayerCapability, observeLeaveSiteAndReturn, readPoliceNearSite, observePoliceIntervention,
};
