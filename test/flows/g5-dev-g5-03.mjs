/**
 * g5-dev-g5-03：ROW-313（倒地时刷新后的状态 / 队友E救援后起身且HP恢复 / 重复救援第二次无效）专属能力 flow（DEV-G5-03 独占）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 倒地/救援：`core/systems/downed.ts:163-213`（eligible=城市场景/演练场且 player 或带 botId；goDown 写 hp=DOWN_HP、downPool=DOWN_POOL，
 *     `bleed()` 启动 action kind="downed" label「倒地流血中」dur=DOWN_SEC；`:264-309 startRevive`（canHelp=同阵营 by.faction===target.faction 且
 *     by 存活/非倒地/非被铐/非车辆 + inRescueReach；7 秒读条 action kind="heal" label「正在救人」；done → standUp(REVIVE_HP=50) 且 toast「你被救起来了」）；
 *     `:295-309 registerInteraction("downed")` prompt：目标存活 && canHelp && 距内 → text「救起」；`:311-315 police.revive`。
 *   - 刷新/重连恢复：`src/net/downed.ts` saveDowned/restoreSavedDowned（bleedUntilMs/crawlAtMs/pool/坐标）；
 *     `game/server/gamesvr/restore.ts:16-78 restoreCharacter`（同场景重连恢复 account.managedDowned；死亡/阵亡按身份调度重生）。
 *   - GM 倒地设置：`core/systems/tools.ts:1103-1118`（tools.playerState→forceDowned）、`core/systems/downed.ts:231-250`
 *     （强制倒地并挂载 `downed_<id>` 交互）、`game/server/gamesvr/room.ts:6262-6270`；测试封装 `flows/gm-extra.mjs:110-113`。
 *   - 救援可达性：`core/systems/downed.ts:252-262,295-309,397-401` + `shared/dictionaries/police-identity-rules.json:162-175`
 *     （同阵营、3m/2.6m、clear line、7s kind=heal、standUp 50HP）；双号前置 `flows/g5-dev-g5-12.mjs:339-452`。
 *   - 等待/续档：`flows/start.mjs:122+ waitSceneReady`（含 main-menu-recover/map-retravel）；`flows/pending.mjs#waitPendingClear`；
 *     `flows/combat.mjs#readCombatState/waitForCombatState`；`flows/g1-dev-g1-10.mjs#forceDowned/waitRespawnImmuneExpired`；
 *     `flows/g1-dev-g1-09.mjs#cleanupG1DownCase`（gmPlayerState normal+gmHeal+restoreIdentity）。
 *
 * 约束（2026-12-19 全 skip 零容忍）：0246/0249 用 provisionSecondPartyAccount 构造第二真人同阵营账号+独立浏览器上下文，
 *       运行时站位查询+precheckStandPoint/tpToPoint/faceTarget 对齐，gmPlayerState("downed") 构造倒地，真实按 E 执行救援与重复救援；
 *       GM 仅 setup（状态/身份/TP/收尾 normal+heal），不伪造救援进度、不以单账号能力探测结论跳过。
 *       0245 优先非 kill 致命伤；当前 GM 自伤被无敌/权限拦截时用产品 player_state(downed) 构造倒地前置（opt-in）。
 */
import { pollUntil } from "./poll.mjs";
import { precheckStandPoint, tpToPoint, waitSceneReady } from "./start.mjs";
import { waitPendingClear } from "./pending.mjs";
import { forceDowned, waitRespawnImmuneExpired } from "./g1-dev-g1-10.mjs";
import { gmPlayerState } from "./gm-extra.mjs";
import { gmHeal, gmIdentity } from "./gm.mjs";
import { faceTarget } from "./stand.mjs";
import { pressInteractE } from "./loot-interact.mjs";
import { provisionSecondPartyAccount } from "./g5-dev-g5-12.mjs";
import { readGameSession } from "./session.mjs";
import { initTestEnv } from "./env-init.mjs";

/** 旧只读能力探测（仅兼容历史调用方；ROW-313 双号行不再据此跳过）。 */
export function readSecondAccountCapability() {
  const tokenKeys = ["RN_ACCOUNT2_TOKEN", "RN_SECOND_TOKEN", "RN_ACCOUNT2_OPENID", "RN_SECOND_OPENID", "RN_ACCOUNT2_SESSION"];
  const present = tokenKeys.filter((k) => Boolean(process.env[k] && String(process.env[k]).trim()));
  return {
    available: false,
    configuredKeys: present,
    reason: present.length
      ? `已配置第二账号环境变量（${present.join("/")}），但本 WI 未实现双端同场景/组队/E 救援编排（需回归 agent 以第二账号+独立浏览器上下文串联）`
      : "需要第二真人同阵营队友账号与独立浏览器上下文同场景（队友靠近倒地角色按 E 救援 / 救援后再按 E）；单账号环境不可覆盖（不同 slot ≠ 服务端角色隔离）",
  };
}

/** 读倒地/刷新状态快照（产品权威 + downed-screen DOM；不预设恢复方式）。 */
export function readDownedSnapshot(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const p = g?.p ?? null;
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const fatalEl = [...document.querySelectorAll(".fatal, .rn-pc-fatal, .rn-pc-loading-status[role=alert]")].find(vis) ?? null;
    const action = pl?.action ? {
      kind: pl.action.kind ?? null, label: pl.action.label ?? null,
      dur: Number.isFinite(Number(pl.action.dur)) ? Number(pl.action.dur) : null,
      t: Number.isFinite(Number(pl.action.t)) ? Number(pl.action.t) : null,
      canMove: pl.action.canMove === true,
    } : null;
    const downed = Boolean(
      (pl && pl.alive === true && !pl.cuffed && (action?.kind === "downed" || action?.kind === "bleed"))
      || Number(pl?.downPool ?? 0) > 0,
    );
    const downLeftSec = downed && action && Number.isFinite(action.dur) && Number.isFinite(action.t)
      ? Math.max(0, Math.round((action.dur - action.t) * 100) / 100) : null;
    const ds = document.querySelector('[data-rn-component="downed-screen"]');
    const dsVisible = vis(ds);
    const dsActions = ds ? [...ds.querySelectorAll("[data-action-id]")].map((b) => ({
      id: b.dataset.actionId || "", text: tx(b).slice(0, 40), disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true", visible: vis(b),
    })) : [];
    const time = loc && Number.isFinite(Number(loc.time)) ? Number(loc.time) : null;
    const immuneUntil = pl && Number.isFinite(Number(pl.respawnImmuneUntil)) ? Number(pl.respawnImmuneUntil) : null;
    const stateKind = !loc || !pl ? "no-scene" : (downed ? "downed" : (pl.alive === false ? "dead" : "alive"));
    return {
      ok: Boolean(g),
      hasGame: Boolean(g),
      remote: Boolean(g?.remote),
      locId: loc?.def?.id ?? null,
      locName: loc?.def?.name ?? null,
      locKind: loc?.def?.kind ?? null,
      href: String(location.href || ""),
      loadingVisible,
      panels,
      fatalText: fatalEl ? tx(fatalEl).slice(0, 140) : "",
      identity: p?.identity ?? null,
      player: pl ? {
        x: Number.isFinite(Number(pl.x)) ? Math.round(Number(pl.x) * 10) / 10 : null,
        y: Number.isFinite(Number(pl.y)) ? Math.round(Number(pl.y) * 10) / 10 : null,
        z: Number.isFinite(Number(pl.z)) ? Math.round(Number(pl.z) * 10) / 10 : null,
        alive: pl.alive === true,
        hp: Number.isFinite(Number(pl.hp)) ? Number(pl.hp) : null,
        maxHp: Number.isFinite(Number(pl.maxHp)) ? Number(pl.maxHp) : null,
        cuffed: pl.cuffed === true,
        surrendered: pl.surrendered === true,
        deadT: Number.isFinite(Number(pl.deadT)) ? Number(pl.deadT) : null,
        downPool: pl.downPool === undefined ? null : (Number.isFinite(Number(pl.downPool)) ? Number(pl.downPool) : null),
        inVehicle: Boolean(pl.vehicle),
      } : null,
      action,
      downed,
      downLeftSec,
      stateKind,
      playerReady: Boolean(pl && Number.isFinite(Number(pl.x)) && Number.isFinite(Number(pl.z))),
      respawnImmune: { time, until: immuneUntil, left: time !== null && immuneUntil !== null ? Math.max(0, immuneUntil - time) : null },
      downedScreen: {
        present: Boolean(ds), visible: dsVisible,
        title: tx(ds?.querySelector(".rn-pc-downed-title, .rn-pc-downed-screen-title, h1, h2")).slice(0, 60),
        desc: tx(ds?.querySelector(".rn-pc-downed-desc, .rn-pc-downed-screen-desc, p")).slice(0, 120),
        actions: dsActions,
      },
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), stateKind: "error", locId: null, panels: [], player: null, downed: false }));
}

/** 双号救援角色权威字段（客户端同步副本；不预设站位/身份）。 */
export function readRescueActor(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const p = g?.p ?? null;
    const action = pl?.action ? {
      kind: pl.action.kind ?? null, label: pl.action.label ?? null,
      dur: Number.isFinite(Number(pl.action.dur)) ? Number(pl.action.dur) : null,
      t: Number.isFinite(Number(pl.action.t)) ? Number(pl.action.t) : null,
    } : null;
    const downed = Boolean((pl && pl.alive === true && !pl.cuffed && (action?.kind === "downed" || action?.kind === "bleed"))
      || Number(pl?.downPool ?? 0) > 0);
    const downedInters = (loc?.inter ?? []).filter((it) => it?.kind === "downed").map((it) => ({
      id: it.id ?? null, targetId: it?.data?.id ?? null,
      x: Number.isFinite(Number(it.x)) ? Number(it.x) : null,
      z: Number.isFinite(Number(it.z)) ? Number(it.z) : null,
    }));
    return {
      ok: Boolean(g && loc && pl),
      locId: loc?.def?.id ?? null, remote: Boolean(g?.remote), hasServer: Boolean(g?.hasServer),
      id: pl?.id ?? null, name: pl?.name ?? null, faction: pl?.faction ?? null,
      identity: p?.identity ?? null, openid: g?.realm?.openid ?? g?.openid ?? null,
      x: Number.isFinite(Number(pl?.x)) ? Number(pl.x) : null,
      y: Number.isFinite(Number(pl?.y)) ? Number(pl.y) : null,
      z: Number.isFinite(Number(pl?.z)) ? Number(pl.z) : null,
      hp: Number.isFinite(Number(pl?.hp)) ? Number(pl.hp) : null,
      maxHp: Number.isFinite(Number(pl?.maxHp)) ? Number(pl.maxHp) : null,
      alive: pl?.alive === true, cuffed: pl?.cuffed === true, surrendered: pl?.surrendered === true,
      vehicle: Boolean(pl?.vehicle), downPool: Number.isFinite(Number(pl?.downPool)) ? Number(pl.downPool) : null,
      action, downed, downedInters, chars: (loc?.chars ?? []).length,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), locId: null, id: null, faction: null, identity: null, downed: false, downedInters: [], action: null }));
}

/** 读 B 端 `downed_<目标 id>` 交互点与产品 menuOf 提示（不伪造提示）。 */
export function readRescueMenu(page, targetId) {
  return page.evaluate((id) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const interId = `downed_${id}`;
    const it = typeof loc?.getInter === "function" ? loc.getInter(interId) : (loc?.inter ?? []).find((x) => x?.id === interId);
    let menu = null;
    if (loc && pl && it && typeof loc.menuOf === "function") {
      try { menu = loc.menuOf(pl, it); } catch { menu = null; }
    }
    const options = (menu?.options ?? []).map((o) => ({
      id: o?.id ?? null, text: o?.text ?? null, blocked: o?.blocked ?? null, seconds: o?.seconds ?? null,
    }));
    const prompt = options.find((o) => !o.blocked) ?? options[0] ?? null;
    const action = pl?.action ? { kind: pl.action.kind ?? null, label: pl.action.label ?? null } : null;
    return {
      ok: Boolean(g && loc && pl), interId, interPresent: Boolean(it),
      menu: menu ? { title: menu.title ?? null, options } : null,
      promptText: prompt?.text ?? null, action,
    };
  }, targetId).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), interPresent: false, menu: null, promptText: null, action: null }));
}

/** 构造第二真人账号（独立 incognito context、同 realm/epoch/roam；不落盘 token）。 */
export async function provisionRescueAccount(browser, page, { why = "ROW-313", locId = "roam" } = {}) {
  const sess = await readGameSession(page).catch(() => null);
  const actor = await readRescueActor(page);
  const res = await provisionSecondPartyAccount(browser, {
    excludeOpenids: [sess?.openid, actor.openid].filter(Boolean),
    excludeIds: ["rn_qa_223", "rn_qa_224", "rn_qa_010"],
    realm: sess?.realm ?? "3", epoch: Number(sess?.epoch) || 4,
    locId, why,
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160), attempts: [] }));
  const out = { ...res };
  delete out.token;
  out.primary = {
    openid: sess?.openid ?? actor.openid ?? null, realm: sess?.realm ?? null, epoch: sess?.epoch ?? null,
    locId: actor.locId ?? null, faction: actor.faction ?? null, identity: actor.identity ?? null,
  };
  return out;
}

/** 按产品 canAllyAssist 口径对齐阵营（优先 B 端切到 A 身份，失败再 A 端切到 B 身份；返回恢复基线）。 */
export async function alignRescueFactions(pageA, pageB) {
  const a = await readRescueActor(pageA);
  const b = await readRescueActor(pageB);
  const out = {
    ok: Boolean(a.ok && b.ok && a.faction && b.faction), via: "same-faction", a, b,
    aIdentityBefore: a.identity ?? null, bIdentityBefore: b.identity ?? null,
    identityChangedA: false, identityChangedB: false, reason: null,
  };
  if (!out.ok) { out.reason = "actor-unreadable"; return out; }
  if (a.faction === b.faction) return out;
  const identityFor = (v) => (["civilian", "criminal", "police"].includes(v) ? v : "civilian");
  const gmB = await gmIdentity(pageB, identityFor(a.identity)).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const hitB = await pollUntil(() => readRescueActor(pageB), (s) => s.ok && s.faction === a.faction,
    { timeoutMs: 8_000, pollMs: 250, label: "rescue-faction-B", log: false });
  if (hitB.ok) {
    Object.assign(out, { via: "identity-B", b: hitB.value, identityChangedB: true });
    return out;
  }
  const gmA = await gmIdentity(pageA, identityFor(b.identity)).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const hitA = await pollUntil(() => readRescueActor(pageA), (s) => s.ok && s.faction === b.faction,
    { timeoutMs: 8_000, pollMs: 250, label: "rescue-faction-A", log: false });
  if (hitA.ok) {
    Object.assign(out, { via: "identity-A", a: hitA.value, identityChangedA: true });
    return out;
  }
  return { ...out, ok: false, reason: `faction-align-failed(a=${a.faction},b=${b.faction},B=${gmB?.error ?? hitB.reason ?? "no"},A=${gmA?.error ?? hitA.reason ?? "no"})` };
}

/** finally 按基线恢复双号身份（无条件恢复，失败写回 out 供收尾记录）。 */
export async function restoreRescueFactions(pageA, pageB, align) {
  const out = { ok: true, gm: [], reason: null };
  if (align?.identityChangedB && align.bIdentityBefore) {
    const r = await gmIdentity(pageB, align.bIdentityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    out.gm.push({ side: "B", to: align.bIdentityBefore, ok: r?.ok !== false, error: r?.error ?? null });
  }
  if (align?.identityChangedA && align.aIdentityBefore) {
    const r = await gmIdentity(pageA, align.aIdentityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    out.gm.push({ side: "A", to: align.aIdentityBefore, ok: r?.ok !== false, error: r?.error ?? null });
  }
  out.ok = out.gm.every((x) => x.ok !== false);
  out.reason = out.ok ? null : `identity-restore-failed(${out.gm.map((x) => `${x.side}:${x.error ?? "no"}`).join(",")})`;
  return out;
}

/** A 端 TP 到 B 端运行时站位附近；预检支撑面/碰撞后强校验落点与产品 3m/2.6m 救援可达。 */
export async function alignRescuePair(pageA, pageB) {
  const a = await readRescueActor(pageA);
  const b = await readRescueActor(pageB);
  const out = { ok: false, stand: null, tp: null, face: null, a, b, distanceM: null, floorDelta: null, tried: [], reason: null };
  if (!a.ok || !b.ok || a.locId !== b.locId || !Number.isFinite(Number(b.x)) || !Number.isFinite(Number(b.z))) {
    out.reason = "pair-unreadable";
    return out;
  }
  const angles = [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4, -Math.PI / 4, 3 * Math.PI / 4, -3 * Math.PI / 4];
  for (const radius of [1.4, 1.8, 2.2]) {
    for (const angle of angles) {
      const candidate = { x: Number(b.x) + Math.cos(angle) * radius, z: Number(b.z) + Math.sin(angle) * radius, y: Number(b.y) || 0.2 };
      const stand = await precheckStandPoint(pageA, candidate);
      const tried = { radius, angle: +angle.toFixed(2), stand: stand.ok, reason: stand.ok ? null : stand.reason ?? "unknown" };
      out.tried.push(tried);
      if (!stand.ok) continue;
      const tp = await tpToPoint(pageA, stand.point, { tolX: 0.7, tolZ: 0.7, tolY: 0.9 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      tried.tp = tp.ok ? "arrived" : (tp.reason ?? "failed");
      if (!tp.ok) continue;
      const readPair = async () => {
        const aa = await readRescueActor(pageA);
        const bb = await readRescueActor(pageB);
        const distanceM = Number.isFinite(Number(aa.x)) && Number.isFinite(Number(bb.x))
          ? Math.round(Math.hypot(Number(aa.x) - Number(bb.x), Number(aa.z) - Number(bb.z)) * 100) / 100 : null;
        const floorDelta = Number.isFinite(Number(aa.y)) && Number.isFinite(Number(bb.y))
          ? Math.round(Math.abs(Number(aa.y) - Number(bb.y)) * 100) / 100 : null;
        return { a: aa, b: bb, distanceM, floorDelta };
      };
      const hit = await pollUntil(readPair,
        (s) => s.a.ok && s.b.ok && s.a.id !== s.b.id && s.distanceM !== null && s.distanceM <= 3 && s.floorDelta !== null && s.floorDelta <= 2.6,
        { timeoutMs: 5_000, pollMs: 250, label: "rescue-pair", log: false });
      tried.sync = hit.ok ? "aligned" : (hit.reason ?? "sync-failed");
      if (!hit.ok) continue;
      const face = await faceTarget(pageB, { x: hit.value.a.x, z: hit.value.a.z }, { tolerance: 0.12, maxRounds: 3, settleMs: 200 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      return {
        ...out, ok: true, stand: stand.point, tp: { ok: true, via: tp.via ?? null }, face,
        a: hit.value.a, b: hit.value.b, distanceM: hit.value.distanceM, floorDelta: hit.value.floorDelta, reason: null,
      };
    }
  }
  return { ...out, reason: `pair-not-aligned(tried=${out.tried.length},last=${JSON.stringify(out.tried.at(-1) ?? {})})` };
}

/** 产品 GM player_state(downed) 构造倒地前置，硬回读 downed/action/downed_<id> 交互点。 */
export async function forceDownedForRescue(page, { timeoutMs = 12_000 } = {}) {
  const before = await readRescueActor(page);
  const gm = await gmPlayerState(page, "downed").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const hit = await pollUntil(() => readRescueActor(page),
    (s) => s.ok && s.downed === true && s.action?.kind === "downed" && s.downedInters.some((it) => it.id === `downed_${s.id}` || it.targetId === s.id),
    { timeoutMs, pollMs: 200, label: "force-downed", log: false });
  const after = hit.value ?? await readRescueActor(page);
  return {
    ok: hit.ok, before, after, gm: { ok: gm?.ok !== false, error: gm?.error ?? null }, ms: hit.ms,
    reason: hit.ok ? null : `downed-not-entered(gm=${gm?.error ?? "ok"} hp=${after.hp ?? "无"} action=${after.action?.kind ?? "无"} inter=${after.downedInters.length})`,
  };
}

/** B 端真实按 E（统一 guard.act 输入门禁）；不直接写产品命令。 */
export async function pressRescueE(page, { testInfo = null, reason = "rescue-E" } = {}) {
  await page.bringToFront().catch(() => undefined);
  const out = await pressInteractE(page, { testInfo, reason });
  return { ok: true, guard: { map: out?.guard?.map ?? null, occlusion: out?.guard?.occlusion ?? null, alive: out?.guard?.alive ?? null } };
}

/** 等 A 端起身且 HP>0，同时采样 B 端 kind=heal「正在救人」权威动作；两者齐全才算真实救援。 */
export async function waitRescueComplete(pageA, pageB, { timeoutMs = 30_000 } = {}) {
  let healSeen = false;
  let healSamples = 0;
  const read = async () => ({ a: await readRescueActor(pageA), b: await readRescueActor(pageB) });
  const first = await read();
  if (first.b?.action?.kind === "heal") { healSeen = true; healSamples += 1; }
  const hit = await pollUntil(read,
    (s) => s.a.ok && s.a.alive === true && s.a.downed === false && Number.isFinite(Number(s.a.hp)) && Number(s.a.hp) > 0,
    {
      timeoutMs, pollMs: 200, label: "rescue-complete", log: false,
      onSample: (s) => { if (s.b?.action?.kind === "heal") { healSeen = true; healSamples += 1; } },
    });
  if (hit.value?.b?.action?.kind === "heal") { healSeen = true; healSamples += 1; }
  const after = hit.value ?? first;
  return {
    ok: Boolean(hit.ok && healSeen), rescued: hit.ok, healSeen, healSamples,
    samples: hit.samples + 1, ms: hit.ms, after, hpAfter: after.a?.hp ?? null,
    reason: hit.ok && healSeen ? null : `rescue-incomplete(rescued=${hit.ok},healSeen=${healSeen},hp=${after.a?.hp ?? "无"},action=${after.b?.action?.kind ?? "无"})`,
  };
}

/** GM setup：等重生免疫结束 → 非 kill 致命伤触发倒地 → 轮询 downed；opt-in 用 player_state 兜底构造。 */
export async function triggerDownedForRefresh(page, { timeoutMs = 8_000, allowPlayerStateSetup = false } = {}) {
  const before = await readDownedSnapshot(page);
  const immune = await waitRespawnImmuneExpired(page, { timeoutMs: 20_000, pollMs: 300 }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const down = await forceDowned(page).catch((e) => ({ ok: false, fate: "error", error: String(e?.message ?? e) }));
  let last = down.last ?? await readDownedSnapshot(page);
  let ok = down.fate === "downed" && last.downed === true && last.action?.kind === "downed";
  let forceState = null;
  if (!ok && allowPlayerStateSetup) {
    forceState = await forceDownedForRescue(page, { timeoutMs: Math.max(timeoutMs, 12_000) });
    last = await readDownedSnapshot(page);
    ok = Boolean(forceState.ok && last.downed === true && last.action?.kind === "downed");
  }
  return {
    ok, fate: forceState?.ok ? "player-state-downed" : (down.fate ?? "unknown"), before, after: last,
    immune: { ok: immune.ok === true, last: immune.last ?? null },
    dmg: down.dmg ?? null, forceState, via: forceState?.ok ? "playerState(downed)" : "selfDamage",
    reason: ok ? null : `downed-not-entered(fate=${down.fate ?? "unknown"} hp=${last.player?.hp ?? "无"} alive=${last.player?.alive ?? "无"} loc=${last.locId ?? "无"} gm=${forceState?.reason ?? "not-tried"})`,
  };
}

/** 整页刷新（等价 F5）→ waitSceneReady(locId) → waitPendingClear → 读刷新后实际状态与位置（不预设恢复方式）。 */
export async function reloadAndReadDownedState(page, { locId = "roam", testInfo = null, stableMs = 800 } = {}) {
  const before = await readDownedSnapshot(page);
  const t0 = Date.now();
  let reloadError = null;
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch (e) {
    reloadError = String(e?.message ?? e).slice(0, 160);
  }
  let ready = { ready: false, reasons: ["reload-failed"] };
  if (!reloadError) {
    try {
      ready = await waitSceneReady(page, { locId, stableMs, testInfo, pollMs: 800 });
    } catch (e) {
      ready = { ready: false, reasons: [`wait-error:${String(e?.message ?? e).slice(0, 120)}`] };
    }
  }
  let pend = { ok: false, last: { reasons: ["scene-not-ready"] } };
  if (ready?.ready === true) {
    pend = await waitPendingClear(page, { testInfo, reason: "ROW-313:after-reload" }).catch((e) => ({ ok: false, last: { reasons: [String(e?.message ?? e).slice(0, 120)] } }));
  }
  const after = await readDownedSnapshot(page);
  const ok = !reloadError && ready?.ready === true && pend?.ok !== false && after.locId === locId && after.loadingVisible !== true;
  return {
    ok,
    reloadError,
    reloadMs: Date.now() - t0,
    ready: { ready: ready?.ready === true, reasons: ready?.reasons ?? [], ms: ready?.ms ?? null },
    pending: { ok: pend?.ok !== false, reasons: pend?.last?.reasons ?? [] },
    before, after,
    reason: ok ? null : (reloadError ?? `scene-not-ready:${(ready?.reasons ?? []).join(",") || "unknown"}`),
  };
}

/** 收尾归一：GM player_state(normal) + heal；若人不在场景（map/menu/死亡屏）先 initTestEnv(motel) 兜底；回读 alive。 */
export async function recoverPlayerNormal(page, { testInfo = null, timeoutMs = 9_000 } = {}) {
  const out = { ok: false, gm: [], enter: null, state: null, reason: null };
  let st = await readDownedSnapshot(page);
  if (!st.locId) {
    const enter = await initTestEnv(page, "motel", { force: false, ensureOnFoot: false, testInfo, why: "ROW-313:cleanup" }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    out.enter = { ok: enter.ok === true, reason: enter.reason ?? null };
    st = await readDownedSnapshot(page);
  }
  if (st.locId) {
    const normal = await gmPlayerState(page, "normal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    out.gm.push({ action: "gm.playerState(normal)", ok: normal?.ok !== false, error: normal?.error ?? null });
    const heal = await gmHeal(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    out.gm.push({ action: "gm.heal", ok: heal?.ok !== false, error: heal?.error ?? null });
    const hit = await pollUntil(() => readDownedSnapshot(page), (s) => Boolean(s?.ok && s.stateKind === "alive" && s.player?.alive === true), { timeoutMs, pollMs: 220, label: "recover-normal", log: false });
    st = hit.value ?? await readDownedSnapshot(page);
  }
  out.state = st;
  out.ok = Boolean(st?.ok && st.locId && st.stateKind === "alive" && st.player?.alive === true);
  out.reason = out.ok ? null : `recover-failed(state=${st?.stateKind ?? "unknown"} loc=${st?.locId ?? "无"})`;
  return out;
}

export default {
  readSecondAccountCapability,
  readDownedSnapshot,
  readRescueActor,
  readRescueMenu,
  provisionRescueAccount,
  alignRescueFactions,
  restoreRescueFactions,
  alignRescuePair,
  forceDownedForRescue,
  pressRescueE,
  waitRescueComplete,
  triggerDownedForRefresh,
  reloadAndReadDownedState,
  recoverPlayerNormal,
};
