/**
 * g6-dev-g6-13（ROW-353）专属 flow：
 *  - 在线环境模式只读读取（remote/hosted/hasServer/externalCycle/locId/locKind/backend capabilities）；
 *  - 已领奖后重返案点检查：离开交互距离（tpAwayFromTarget minDist6.5，1.2s < leaveGraceSec5s）→返回案点读菜单
 *    （phase=done / wait blocked「已被攻破」/ 无可用 take）→真实再按 E 观察 phase/奖励数量/动作是否重复结算；
 *  - 迈阿密海滨特区五个劫案交互点抽测（heist_bank/heist_gold/heist_armory/heist_egg/heist_buletti）：
 *    权威只读菜单（atTarget）+ 站定真实菜单（prepareBankSite；gold 在外库门未开时不 TP 穿锁门）；
 *    汇总每点 phase/门/冷却/选项 blocked/missingTool，并挑选 armory/gold/egg/buletti 中可达阶段点。
 * 再导出 g6-dev-g6-07 通用劫案能力（readVaultState/readVaultMenu/prepareBankSite/analyzeVaultMenu/
 * attemptHeistPlace/waitHeistPhase/claimHeistReward/ensureItemCountExact/五站点常量等）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 领奖完成：`core/systems/city/heists.ts:363-395 claim` 仅 phase==="ready" 可领（读条 takeSec=2 → giveCityLootNoDrop 入包 +
 *   claimHeistLoot 签收 → d.phase="done" + 写 g.s.sys.city.heists[heist] 冷却 10h）；`criminalOptions`（:242-262）对
 *   phase!=="idle" 只返回 [{id:"wait", text:PLACE_TEXT[heist], blocked:NOTICE.alreadyBreached}]（notices.ts:70 alreadyBreached=「已被攻破」），
 *   不再有可用 take；再次按 E 不会再次 claim（claim 入口 phase!=="ready" 直接 return）→ 奖励数量不增加。
 * - 离开返回：`grandHeist/lifecycle.ts:310-348` 离开整栋大劫案区域 ≥leaveGraceSec(5s) 且未领取核心物才 endWithoutClear 清缴；
 *   已领取核心物不清缴；本 flow 仅离开交互距离 1.2s 内返回（不预设跨场景保留规则）。
 * - 五交互点：`core/locations/miami-gameplay.gen.json` heist_bank(zone bank)/heist_gold(zone bank_vault_room，外库门 bank_vault_door 锁闭时房内)/
 *   heist_armory(zone police)/heist_egg(zone gallery)/heist_buletti(zone grandhotel)；规则见 `shared/dictionaries/heist-event-rules.json`
 *   与 `shared/dictionaries/loot-blueprints.json`（bank outer drill cast5 attempt120；gold idcard_bank cast3 attempt0 requiresOuterOpen；
 *   armory idcard_armory cast3 attempt0；egg glasscutter action3 duration25；buletti jammer action3 duration45）。
 * - 菜单模型：`core/world/location.ts:3380-3390 menuOf` 返回 interactionMenu（blocked 仍返回，showWhenBlocked 只影响 UI 显示），
 *   `test/flows/multi-option.mjs:58-87 readMenuModel(page,id,{atTarget:true})` 用于未开外库时只读黄金库 blocked，不 TP 穿锁门。
 * - 棕榈湾演示不是在线主城：`core/data/scenePools.ts:5` 主城统一路由 miami（历史 lootybay/palm-bay 下线/更名）；演示仅 ?robberyDemo=1
 *   （main.ts:299-305；net/host.ts home==="robbery"）；本 flow 不构造演示入口。
 */
import {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE,
  BANK_DOOR, GOLD_DOOR, ARMORY_DOOR, HEIST_SITE_KEYS, HEIST_TOOLS, heistSiteKey, heistSiteIdOf,
} from "./g6-dev-g6-07.mjs";
import { tpAwayFromTarget, pressInteractE } from "./loot-interact.mjs";

export {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE,
  BANK_DOOR, GOLD_DOOR, ARMORY_DOOR, HEIST_SITE_KEYS, HEIST_TOOLS, heistSiteKey, heistSiteIdOf,
};

export const FIVE_HEIST_SITE_ORDER = Object.freeze([BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE]);
export const FIVE_HEIST_SITE_KEYS = Object.freeze(["bank", "gold", "armory", "egg", "buletti"]);
export const FIVE_HEIST_TOOLS = Object.freeze(["drill", "idcard_bank", "idcard_armory", "glasscutter", "jammer"]);
export const STAGE_CANDIDATE_KEYS = Object.freeze(["armory", "gold", "egg", "buletti"]);
export const REWARD_SITE_INFO = Object.freeze({
  egg: Object.freeze({ key: "egg", siteId: EGG_SITE, tool: "glasscutter", rewardItem: "imperial_gold_crown", attemptTimeoutMs: 60_000 }),
  buletti: Object.freeze({ key: "buletti", siteId: BULETTI_SITE, tool: "jammer", rewardItem: "buletti_soltempra", attemptTimeoutMs: 85_000 }),
});

/** 只读在线环境模式（避免写入任何凭据/查询串）。 */
export async function readOnlineEnvMode(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const loc = g.loc ?? null;
    const cap = g.backend?.capabilities ?? null;
    return {
      ok: true,
      path: typeof location !== "undefined" ? location.pathname : null,
      locId: loc?.def?.id ?? null,
      locKind: loc?.def?.kind ?? null,
      locName: loc?.def?.name ?? null,
      miami: loc?.def?.miami === true,
      looty: loc?.def?.looty === true,
      remote: Boolean(g.remote),
      hosted: Boolean(g.hosted),
      hasServer: Boolean(g.hasServer),
      externalCycle: Boolean(g.externalCycle),
      backendMode: g.backend?.mode ?? null,
      realm: typeof g.realm === "string" ? g.realm : (g.realm?.realm ?? null),
      mode: g.remote ? (g.hosted ? "hosted" : "remote") : "local",
      capabilities: cap ? {
        mode: cap.mode ?? null,
        multiplayer: Boolean(cap.multiplayer),
        externalCycle: Boolean(cap.externalCycle),
        remoteParty: Boolean(cap.remoteParty),
        authoritativeEconomy: Boolean(cap.authoritativeEconomy),
      } : null,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
}

/** 选择「任一劫案奖励已领取」执行点：优先 egg（25s/glasscutter/皇冠），备选 buletti（45s/jammer/超跑凭证）；要求 fresh idle。 */
export function chooseRewardHeistSite(state, { prefer = ["egg", "buletti"] } = {}) {
  const reasons = [];
  if (!state?.ok) return { ok: false, key: null, reasons: [state?.reason ?? "state-unavailable"] };
  for (const key of prefer) {
    const info = REWARD_SITE_INFO[key];
    if (!info) continue;
    const fresh = isHeistFreshIdle(state, key);
    if (fresh.ok) return { ok: true, key, ...info, reasons };
    reasons.push(`${key}:${(fresh.reasons ?? []).join(",")}`);
  }
  return { ok: false, key: null, reasons: reasons.length ? reasons : ["no-reward-site"] };
}

/**
 * 0430：已领奖后离开案点→返回→读已领取状态与菜单→真实再按 E 尝试再次交互/领取→核对奖励数量与阶段不重复变化。
 * 返回 { ok(returned), stage, reason, before/mid/after, menu, takeOption, waitOption, reinteract }。
 */
export async function recheckClaimedHeistSite(page, {
  siteId, rewardItem, minDist = 6.5, afterPressWaitMs = 1_300, testInfo = null, reason = "g6-recheck-claimed", hooks = null,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, stage: "state", reason: `unknown-site:${siteId}` };
  const before = await readVaultState(page);
  const site0 = before?.sites?.[key] ?? null;
  if (!before?.ok || !site0?.ok) return { ok: false, stage: "state", reason: "site-missing", before };
  const siteTarget = { id: site0.id, x: site0.x, z: site0.z, y: site0.y, radius: site0.radius };
  const far = await tpAwayFromTarget(page, siteTarget, { minDist }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!far.ok) return { ok: false, stage: "input", reason: `leave-failed:${far.reason ?? "tp-rejected"}`, before, far };
  await page.waitForTimeout(1_200).catch(() => undefined);
  const mid = await readVaultState(page);
  const midSite = mid?.sites?.[key] ?? null;
  await callHook("onLeft", { far, mid, before, siteId, siteKey: key });
  const ret = await prepareBankSite(page, siteId, {
    menuPredicate: (m) => (m?.options ?? []).length > 0, distance: 1.2, timeoutMs: 8_000,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!ret.ok) {
    return { ok: false, stage: ret.stage === "target" ? "state" : "input", reason: ret.reason ?? "return-stand-failed", before, far, mid, ret };
  }
  const after = await readVaultState(page);
  const afterSite = after?.sites?.[key] ?? null;
  const menuModel = { ok: true, title: ret.menu?.title ?? "", options: ret.menu?.options ?? [] };
  const analysis = analyzeVaultMenu(menuModel);
  const takeOpt = (analysis.options ?? []).find((o) => o.id === "take") ?? null;
  const waitOpt = (analysis.options ?? []).find((o) => o.id === "wait") ?? null;
  const returned = Boolean(afterSite && Number.isFinite(Number(afterSite.dist)) && Number(afterSite.dist) <= Number(afterSite.radius ?? 2) + 0.8);
  if (!returned) {
    return { ok: false, stage: "input", reason: `not-near-site(dist=${afterSite?.dist ?? "?"})`, before, far, mid, ret, after, menu: analysis, takeOption: takeOpt, waitOption: waitOpt };
  }
  await callHook("onReturned", { siteId, siteKey: key, ret, after, analysis, takeOption: takeOpt, waitOption: waitOpt });
  const invBeforePress = after?.inv ?? null;
  const rewardBeforePress = rewardItem ? Number(invBeforePress?.[rewardItem] ?? 0) : null;
  const phaseBeforePress = afterSite?.phase ?? null;
  let pressError = null;
  try {
    await pressInteractE(page, { reason: `${reason}-reinteract`, testInfo });
  } catch (e) {
    pressError = String(e?.message ?? e).slice(0, 160);
  }
  const t0 = Date.now();
  let actionSeen = null;
  let last = after;
  while (Date.now() - t0 < afterPressWaitMs) {
    last = await readVaultState(page);
    if (last?.action && !actionSeen) actionSeen = last.action;
    await page.waitForTimeout(180).catch(() => undefined);
  }
  const final = await readVaultState(page);
  const finalSite = final?.sites?.[key] ?? null;
  const menuAfterRaw = await readVaultMenu(page, siteId, { atTarget: true }).catch(() => null);
  const analysisAfter = menuAfterRaw?.ok
    ? analyzeVaultMenu({ ok: true, title: menuAfterRaw.title ?? "", options: menuAfterRaw.options ?? [] })
    : null;
  const rewardAfterPress = rewardItem ? Number(final?.inv?.[rewardItem] ?? 0) : null;
  const reinteract = {
    pressError, actionSeen,
    phaseBeforePress, phaseAfterPress: finalSite?.phase ?? null, leftAfterPress: finalSite?.left ?? null,
    invBefore: invBeforePress, invAfter: final?.inv ?? null,
    rewardItem: rewardItem ?? null, rewardBefore: rewardBeforePress, rewardAfter: rewardAfterPress,
    rewardDelta: rewardBeforePress === null || rewardAfterPress === null ? null : rewardAfterPress - rewardBeforePress,
    menuAfter: analysisAfter, toasts: final?.toasts ?? [],
  };
  const result = {
    ok: true,
    stage: "returned",
    reason: null,
    siteId, siteKey: key, rewardItem: rewardItem ?? null,
    far,
    before: { phase: site0.phase ?? null, left: site0.left ?? null, inv: before?.inv ?? null, zones: (before?.player?.zones ?? []).map((z) => z.id) },
    mid: { phase: midSite?.phase ?? null, left: midSite?.left ?? null, dist: midSite?.dist ?? null, zones: (mid?.player?.zones ?? []).map((z) => z.id), inv: mid?.inv ?? null },
    after: { phase: afterSite?.phase ?? null, left: afterSite?.left ?? null, dist: afterSite?.dist ?? null, radius: afterSite?.radius ?? null, inv: after?.inv ?? null, zones: (after?.player?.zones ?? []).map((z) => z.id) },
    returned,
    menu: analysis,
    takeOption: takeOpt,
    waitOption: waitOpt,
    reinteract,
  };
  await callHook("onAfterPress", result);
  return result;
}

/**
 * 0431：抽测迈阿密海滨特区五个劫案交互点（只读 state + 权威菜单 atTarget + 站定真实菜单）。
 * gold 在外库门未开时位于锁闭房间内：不 TP 穿锁门，仅记录 atTarget 菜单模型（standSkipped="bank_vault_door_locked"）。
 */
export async function probeFiveHeistSites(page, {
  hooks = null, standTimeoutMs = 8_000,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const st0 = await readVaultState(page);
  const out = {
    ok: Boolean(st0?.ok), locId: st0?.locId ?? null, identity: st0?.identity ?? null, masked: st0?.masked === true,
    inv: st0?.inv ?? null,
    toolsReady: FIVE_HEIST_TOOLS.every((t) => Number(st0?.inv?.[t] ?? 0) >= 1),
    order: [...FIVE_HEIST_SITE_ORDER],
    sites: {}, foundCount: 0, menuOkCount: 0, standOkCount: 0, placeReadyCount: 0,
  };
  if (!out.ok) return out;
  const cdActive = (st, k) => Boolean(
    k === "bank" ? st?.cooldown?.bankActive : k === "gold" ? st?.cooldown?.goldActive
      : k === "armory" ? st?.cooldown?.armoryActive : k === "egg" ? st?.cooldown?.eggActive : k === "buletti" ? st?.cooldown?.bulettiActive : false,
  );
  for (let idx = 0; idx < FIVE_HEIST_SITE_ORDER.length; idx += 1) {
    const siteId = FIVE_HEIST_SITE_ORDER[idx];
    const key = heistSiteKey(siteId);
    await callHook("onSiteStart", { siteId, key, index: idx });
    const st = await readVaultState(page);
    const site = st?.sites?.[key] ?? null;
    const door = key === "bank" ? st?.doors?.bank : key === "gold" ? st?.doors?.gold : key === "armory" ? st?.doors?.armory : null;
    const rec = {
      found: Boolean(st?.ok && site?.ok), siteId, key,
      label: site?.label ?? null, zone: site?.zone ?? null,
      x: site?.x ?? null, z: site?.z ?? null, y: site?.y ?? null, radius: site?.radius ?? null,
      phase: site?.phase ?? null, left: site?.left ?? null,
      door: door ? { exists: door.exists === true, unlocked: door.unlocked === true, open: door.open === true, lock: door.lock ?? null } : null,
      cooldownActive: cdActive(st, key),
      dist: site?.dist ?? null,
      standOk: false, standSkipped: null, standReason: null, readSource: null, stand: null,
      menuOk: false, menuTitle: "", options: [], place: null, wait: null,
      placeReady: false, placeBlocked: false, missingTool: false, blocked: null,
    };
    const atTarget = await readVaultMenu(page, siteId, { atTarget: true }).catch(() => null);
    rec.menuAtTarget = { ok: Boolean(atTarget?.ok), title: String(atTarget?.title ?? ""), options: atTarget?.options ?? [] };
    await callHook("onMenuModel", { siteId, key, state: st, rec });
    const bankOpen = Boolean(st?.doors?.bank?.unlocked === true || st?.doors?.bank?.open === true);
    const skipStand = key === "gold" && !bankOpen;
    let analysis = null;
    if (skipStand) {
      rec.standSkipped = "bank_vault_door_locked";
      rec.readSource = "at-target";
      if (atTarget?.ok) analysis = analyzeVaultMenu({ ok: true, title: atTarget.title ?? "", options: atTarget.options ?? [] });
    } else {
      const stand = await prepareBankSite(page, siteId, {
        menuPredicate: (m) => (m?.options ?? []).length > 0, distance: 1.2, timeoutMs: standTimeoutMs,
      }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
      rec.standOk = stand?.ok === true;
      rec.standReason = stand?.ok ? null : (stand?.reason ?? "stand-failed");
      rec.stand = stand?.ok ? { target: stand.target ?? null, stand: stand.stand ?? null, menuTitle: stand.menu?.title ?? "" } : null;
      if (stand?.ok) {
        rec.readSource = "stand";
        analysis = analyzeVaultMenu({ ok: true, title: stand.menu?.title ?? "", options: stand.menu?.options ?? [] });
      } else if (atTarget?.ok) {
        rec.readSource = "at-target-fallback";
        analysis = analyzeVaultMenu({ ok: true, title: atTarget.title ?? "", options: atTarget.options ?? [] });
      }
    }
    if (analysis) {
      rec.menuOk = Boolean(analysis.ok && (analysis.options ?? []).length > 0);
      rec.menuTitle = analysis.title;
      rec.options = analysis.options;
      rec.place = analysis.place;
      rec.wait = analysis.wait;
      rec.placeReady = Boolean(analysis.place && !analysis.place.blocked);
      rec.placeBlocked = Boolean(analysis.placeBlocked);
      rec.missingTool = Boolean(analysis.place?.missingTool);
      rec.blocked = analysis.place?.blocked ?? null;
    }
    out.sites[key] = rec;
    if (rec.found) out.foundCount += 1;
    if (rec.menuOk) out.menuOkCount += 1;
    if (rec.standOk) out.standOkCount += 1;
    if (rec.placeReady) out.placeReadyCount += 1;
    await callHook("onSiteDone", { siteId, key, rec, state: st });
  }
  return out;
}

/** 五站点抽测结果压缩为可落盘/断言的纯对象。 */
export function summarizeFiveSiteSampling(probe) {
  const keys = FIVE_HEIST_SITE_KEYS;
  const sites = {};
  for (const k of keys) {
    const s = probe?.sites?.[k] ?? null;
    if (!s) { sites[k] = { found: false }; continue; }
    sites[k] = {
      found: s.found === true, label: s.label ?? null, zone: s.zone ?? null,
      phase: s.phase ?? null, left: s.left ?? null, door: s.door ?? null, cooldownActive: s.cooldownActive === true,
      standOk: s.standOk === true, standSkipped: s.standSkipped ?? null, standReason: s.standReason ?? null, readSource: s.readSource ?? null,
      menuOk: s.menuOk === true, menuTitle: s.menuTitle ?? "", options: s.options ?? [],
      placeReady: s.placeReady === true, placeBlocked: s.placeBlocked === true, blocked: s.blocked ?? null, missingTool: s.missingTool === true,
      menuAtTargetOk: s.menuAtTarget?.ok === true,
    };
  }
  return {
    ok: probe?.ok === true, locId: probe?.locId ?? null, identity: probe?.identity ?? null, masked: probe?.masked === true,
    toolsReady: probe?.toolsReady === true, inv: probe?.inv ?? null,
    order: [...keys],
    sites,
    foundCount: Number(probe?.foundCount ?? 0),
    menuOkCount: Number(probe?.menuOkCount ?? 0),
    standOkCount: Number(probe?.standOkCount ?? 0),
    placeReadyCount: Number(probe?.placeReadyCount ?? 0),
  };
}

/** 从五站点抽测结果挑选一个「可达阶段」执行点（armory/gold/egg/buletti；bank 120s 警报作业只记录不启动）。 */
export function pickStageCandidate(sampling, { keys = STAGE_CANDIDATE_KEYS } = {}) {
  for (const k of keys) {
    const s = sampling?.sites?.[k];
    if (s?.found && s?.placeReady && s?.phase === "idle") {
      return {
        ok: true, key: k, siteId: heistSiteIdOf(k),
        targetPhase: k === "armory" || k === "gold" ? "open" : "attempt",
        checked: [...keys],
      };
    }
  }
  return { ok: false, reason: "no-place-ready-site", checked: [...keys] };
}

export default {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, waitHeistPhase, claimHeistReward, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE,
  BANK_DOOR, GOLD_DOOR, ARMORY_DOOR, HEIST_SITE_KEYS, HEIST_TOOLS, heistSiteKey, heistSiteIdOf,
  FIVE_HEIST_SITE_ORDER, FIVE_HEIST_SITE_KEYS, FIVE_HEIST_TOOLS, STAGE_CANDIDATE_KEYS, REWARD_SITE_INFO,
  readOnlineEnvMode, chooseRewardHeistSite, recheckClaimedHeistSite, probeFiveHeistSites,
  summarizeFiveSiteSampling, pickStageCandidate,
};
