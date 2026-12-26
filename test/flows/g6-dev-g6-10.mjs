/**
 * g6-dev-g6-10（ROW-350）专属 flow：美术馆彩蛋（glasscutter）与酒店展车控制台（jammer）作业/领取、破解中断离开区域观察。
 * 再导出 g6-dev-g6-07 劫案通用能力。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 彩蛋 `heist_egg`（x=521.01,z=720.21,zone gallery,label BIG EGG #53）：`bp_heist_egg` interact.requiredItem=glasscutter、durationSec=25、
 *   takeSec=2；`HEISTS.egg` item=glasscutter、castSec=bp.actionSec??3、attemptSec=bp.durationSec??25、reward="egg"；
 *   放置消耗 1 把 glasscutter → phase=attempt/left=25（`heists.ts:268-315`+`tickHeists:740-770` 无人值守递减）→ 完成 `complete:320-360`
 *   phase=ready（无门）；phase=ready 菜单 option id=take「拿取」(duration=takeSec=2) → `claim()`（:362-390）`giveCityLootNoDrop(imperial_gold_crown)`
 *   + `claimHeistLoot` 计入核心签收 → phase=done + 写 10h 冷却；奖励仅在 take 时入包。
 * - 展车 `heist_buletti`（x=817.79,z=668.6,zone grandhotel,label BULETTI）：`bp_heist_buletti` interact.requiredItem=jammer（显示名信号干扰器）、
 *   durationSec=45、takeSec=2；`HEISTS.buletti` item=jammer、attemptSec=45、reward="car"→奖励物品 `buletti_soltempra`；流程同上（attempt 45s→ready→take 2s→done）。
 * - 中断：`heists.ts:268-315 place` 后 attempt 为无人值守计时，仅离开交互距离不会取消；但 gallery/grandhotel/bank 属 `grandHeist/regions.ts` 大劫案区域，
 *   `grandHeist/lifecycle.ts:310-365 tickHeistCases` 在室内无有效红名持续 `leaveGraceSec=5s` 且 `!hasCoreLootClaimed` 时 `endWithoutClear` →
 *   `clearRegionDevicesAndSecurity` → `heists.ts:789-830 abortRegionHeists`：关闭在途工具、phase 复位 idle、left=0、清未结算冷却（已消耗工具不返还），
 *   并清除该区域未领奖励核心进度。0423 以“离开酒店大劫案区域（>交互距离）≥5s 触发区域清场清缴”验证实际中断/重置；不预设旧文案。
 * - 菜单只读 oracle 同 G6-07（atTarget 可按需）；站位/按 E 走 prepareCityLootStand + pressInteractE。
 */
import { pollUntil } from "./poll.mjs";
import { tpToPoint } from "./start.mjs";
import {
  readVaultState, isHeistFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  EGG_SITE, BULETTI_SITE, BANK_SITE, GOLD_SITE, ARMORY_SITE,
} from "./g6-dev-g6-07.mjs";

export {
  readVaultState, isHeistFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  EGG_SITE, BULETTI_SITE, BANK_SITE, GOLD_SITE, ARMORY_SITE,
};

/**
 * 离开指定大劫案区域（如 grandhotel/gallery/bank）回到区域外合法落脚点（GM TP setup）：
 * 从 loc.def.spawns 选一个不在 rootZone 矩形内的合法点 → tpToPoint → 回读玩家 zones 不含 rootZoneId。
 */
export async function leaveHeistRegion(page, { rootZoneId = "grandhotel", reason = "G6-leave-region" } = {}) {
  const plan = await page.evaluate((rootId) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const gr = l?.grid;
    if (!l || !p) return { ok: false, reason: "no-scene" };
    const zone = (l.def?.zones ?? []).find((z) => z.id === rootId);
    if (!zone || !Number.isFinite(Number(zone.x0))) return { ok: false, reason: `no-zone:${rootId}` };
    const inside = (x, z) => x >= Number(zone.x0) && x <= Number(zone.x1) && z >= Number(zone.z0) && z <= Number(zone.z1);
    const waterY = Number.isFinite(Number(l.def?.waterY)) ? Number(l.def.waterY) : -Infinity;
    const cands = [];
    for (const arr of Object.values(l.def?.spawns ?? {})) {
      for (const s of (arr || [])) {
        if (!s || !Number.isFinite(Number(s.x)) || !Number.isFinite(Number(s.z))) continue;
        const x = Number(s.x), z = Number(s.z);
        if (inside(x, z)) continue;
        let y = Number.isFinite(Number(s.y)) ? Number(s.y) : null;
        if (y === null && typeof gr?.groundAt === "function") { try { y = Number(gr.groundAt(x, z)); } catch { y = null; } }
        if (!Number.isFinite(Number(y)) || Number(y) <= waterY + 0.05) continue;
        let blocked = false;
        try { blocked = Boolean(gr?.circleBlocked?.(x, z, 0.35, Number(y) + 0.05)); } catch { blocked = true; }
        if (blocked) continue;
        cands.push({ x: +x.toFixed(2), z: +z.toFixed(2), y: +Number(y).toFixed(2), dist: +Math.hypot(x - Number(p.x), z - Number(p.z)).toFixed(2) });
      }
    }
    const here = (Array.isArray(l.def?.zones) ? l.def.zones : [])
      .filter((z) => z && Number.isFinite(Number(z.x0)) && p.x >= Number(z.x0) && p.x <= Number(z.x1) && p.z >= Number(z.z0) && p.z <= Number(z.z1))
      .map((z) => z.id);
    return { ok: cands.length > 0, zone: { id: zone.id, x0: zone.x0, x1: zone.x1, z0: zone.z0, z1: zone.z1 }, beforeZones: here, candidates: cands.sort((a, b) => a.dist - b.dist).slice(0, 8) };
  }, rootZoneId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!plan.ok) return { ok: false, stage: "plan", reason: plan.reason ?? "no-outside-candidate", plan };
  const tried = [];
  for (const cand of (plan.candidates ?? []).slice(0, 3)) {
    const tp = await tpToPoint(page, { x: cand.x, z: cand.z, y: cand.y }, { tolX: 1.5, tolZ: 1.5, tolY: 1.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    tried.push({ cand, tp: { ok: tp.ok === true, reason: tp.reason ?? null } });
    if (!tp.ok) continue;
    const st = await readVaultState(page);
    const zones = (st?.player?.zones ?? []).map((z) => z.id);
    if (!zones.includes(rootZoneId)) {
      return { ok: true, stage: "left", cand, tp, tried, beforeZones: plan.beforeZones, afterZones: zones, state: st };
    }
  }
  return { ok: false, stage: "tp", reason: "could-not-leave-region", plan, tried };
}

/**
 * 0423：展车控制台 attempt 进行中离开大劫案区域（>交互距离且出建筑）→ 等 grandHeist 清场清缴（leaveGraceSec=5s + scan）→
 * 返回案点，记录实际阶段/剩余/菜单/奖励物品与规则（interrupted-reset / continues / other）。
 */
export async function observeConsoleInterruptAndReturn(page, {
  siteId = BULETTI_SITE, rootZoneId = "grandhotel", testInfo = null, reason = "ROW-350-0423", waitMs = 20_000, hooks = null,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const key = siteId === BULETTI_SITE ? "buletti" : siteId === EGG_SITE ? "egg" : null;
  if (!key) return { ok: false, stage: "state", reason: `unknown-site:${siteId}` };
  const before = await readVaultState(page);
  const siteBefore = before?.sites?.[key] ?? null;
  if (siteBefore?.phase !== "attempt") return { ok: false, stage: "state", reason: `not-attempt(phase=${siteBefore?.phase ?? "none"})`, before };
  const rewardItem = key === "buletti" ? "buletti_soltempra" : "imperial_gold_crown";
  const rewardBefore = Number(before?.inv?.[rewardItem] ?? 0);
  const leftBefore = siteBefore.left ?? null;
  await callHook("onBeforeLeave", { before, rewardItem, rewardBefore });
  const left = await leaveHeistRegion(page, { rootZoneId, reason: `${reason}-leave` }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!left.ok) return { ok: false, stage: left.stage === "input" ? "input" : "state", reason: left.reason ?? "leave-region-failed", before, left };
  const t0 = Date.now();
  const samples = [];
  let last = null;
  let resetObserved = false;
  let lastPush = -1_000_000;
  while (Date.now() - t0 < waitMs) {
    last = await readVaultState(page);
    const s = last?.sites?.[key] ?? null;
    const elapsed = Date.now() - t0;
    if (elapsed - lastPush >= 2_000 || samples.length === 0) {
      lastPush = elapsed;
      samples.push({ ms: elapsed, phase: s?.phase ?? null, left: s?.left ?? null, zones: (last?.player?.zones ?? []).map((z) => z.id) });
    }
    if (s && s.phase === "idle" && (s.left === null || Number(s.left) === 0)) { resetObserved = true; break; }
    await page.waitForTimeout(400).catch(() => undefined);
  }
  const stateAfterLeave = last ?? (await readVaultState(page));
  const siteMid = stateAfterLeave?.sites?.[key] ?? null;
  await callHook("onLeft", { left, stateAfterLeave, samples });
  const ret = await prepareBankSite(page, siteId, {
    menuPredicate: (m) => (m?.options ?? []).length > 0, distance: 1.2, timeoutMs: 8_000,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  const after = await readVaultState(page);
  const siteAfter = after?.sites?.[key] ?? null;
  const menuModel = ret.ok ? { ok: true, title: ret.menu?.title ?? "", options: ret.menu?.options ?? [] } : null;
  const analysis = menuModel ? analyzeVaultMenu(menuModel) : null;
  const rewardAfter = Number(after?.inv?.[rewardItem] ?? 0);
  let rule = "other";
  if (resetObserved && siteAfter?.phase === "idle") rule = "interrupted-reset";
  else if (siteAfter?.phase === "attempt") rule = "continues";
  else if (siteAfter?.phase === "ready") rule = "completed-unclaimed";
  else if (siteAfter?.phase === "idle") rule = "idle-other";
  const returned = Boolean(ret.ok && siteAfter && Number.isFinite(Number(siteAfter.dist)) && siteAfter.dist <= Number(siteAfter.radius ?? 2) + 0.8);
  return {
    ok: returned,
    stage: ret.ok ? "returned" : (ret.stage === "target" ? "state" : "input"),
    reason: ret.ok ? (returned ? null : `not-near-site(dist=${siteAfter?.dist ?? "?"})`) : (ret.reason ?? "return-stand-failed"),
    siteId, siteKey: key, rootZoneId, rewardItem,
    before: { phase: siteBefore.phase, left: leftBefore, reward: rewardBefore, inv: before?.inv ?? null },
    left: { ok: left.ok, beforeZones: left.beforeZones, afterZones: left.afterZones, cand: left.cand ?? null },
    mid: { phase: siteMid?.phase ?? null, left: siteMid?.left ?? null, resetObserved },
    samples,
    resetWaitMs: resetObserved ? Date.now() - t0 : null,
    ret, after: { phase: siteAfter?.phase ?? null, left: siteAfter?.left ?? null, dist: siteAfter?.dist ?? null, radius: siteAfter?.radius ?? null, reward: rewardAfter, inv: after?.inv ?? null },
    menu: analysis, rule, returned,
    rewardUnchanged: rewardAfter === rewardBefore,
    state: after,
  };
}

/** 返回案点后等价只读探测（无消费）：站到案点读菜单/阶段/库存。 */
export async function probeHeistSiteMenu(page, { siteId, timeoutMs = 8_000, menuPredicate = null } = {}) {
  const prep = await prepareBankSite(page, siteId, {
    menuPredicate: menuPredicate ?? ((m) => (m?.options ?? []).length > 0), distance: 1.2, timeoutMs,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  const state = await readVaultState(page);
  const model = prep.ok ? { ok: true, title: prep.menu?.title ?? "", options: prep.menu?.options ?? [] } : null;
  return { ok: prep.ok, stage: prep.stage ?? null, reason: prep.reason ?? null, prep: prep.ok ? { target: prep.target, stand: prep.stand } : prep, menu: model ? analyzeVaultMenu(model) : null, state };
}

export default {
  readVaultState, isHeistFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  EGG_SITE, BULETTI_SITE, BANK_SITE, GOLD_SITE, ARMORY_SITE,
  leaveHeistRegion, observeConsoleInterruptAndReturn, probeHeistSiteMenu,
};
