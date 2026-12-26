import { humanStepName, humanStepMessage } from "./step-text.mjs";
/**
 * g1-dev-g1-02：DEV-G1-02 / ROW-237（RN-1127-0223、0224、0225）专属 flow。
 *
 * 产品事实（`D:\codes\redname` @ 47d35716ec，源码实读）：
 *   - 武器字典 `shared/dictionaries/items-weapons.json`：kl545_mk1 = "AK-74 Mk1" / mag 30 / rifle；
 *     harris500_mk1 = "莫斯伯格 500 Mk1" / mag 5 / shotgun；rules.ammoByClass.rifle = rifle_ammo_1。
 *   - 装备与切枪：`core/systems/tools.ts:439-467` gmEquipWeapon 写 `p.equip.primary` → `loc.refreshLoadout()`
 *     （`core/world/location.ts:3802-3834`，slots=[equip.primary, equip.secondary]）→ `setActive(0)`；
 *     `core/systems/controls.ts:280-325` weapon1/weapon2 走 `ctl.draw {slot:0|1}`，toggleWeapon 收枪到 -1；
 *     `game/src/render/input.ts:1163-1174` 按键分发。副手装备产品命令 `player.moveEquipment`
 *     （`core/systems/player.ts:959,988-991` + `470-521` equipFromInv/moveEquipment）。
 *   - HUD：`game/src/ui-components/web/hud/quickbar/index.ts:202-236,269-270,88-95`；
 *     `[data-rn-component="quickbar"]` + `.rn-pc-quick-item.is-selected`，
 *     `.rn-pc-quick-wpn-name` = item.name，`.rn-pc-quick-wpn-mag` = `hudEquipment.ts:55` 的 `String(ammo)`。
 *   - 开火：`core/world/combat.ts:1240-1335` fireBlock → `w.ammo--` → `lastShotT`；
 *     命中反馈 `core/world/combat.ts:504,526` 写 victim.lastHitT / victim.hitFx（`core/world/entities.ts:299-323`）。
 *   - 刷敌：`core/systems/tools.ts:193-195,986-990` hostile bot 刷在角色面前约 18 米（setup 用，收尾 gmClearBots）。
 *
 * 约束：只封装「状态读取 / 输入 / GM setup / 恢复 / 证据」；所有输入经 guard.act；等待经 pollUntil；
 *       GM 仅用于建立 CSV 前提条件（已取得两把枪、红名持枪、可交战目标），不制造被测断言值；
 *       文案/命中反馈只作可见性证据与 info 记录；不改产品、不改验收口径。
 */
import fs from "node:fs";
import { initTestEnv } from "./env-init.mjs";
import { ensureScene, faceTarget } from "./stand.mjs";
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";
import { prepareOpenSpot } from "./action-prep.mjs";
import { gmEquipWeapon, gmGiveItemWithClaim, gmRemoveItem, gmSpawnBots, gmClearBots, gmIdentity } from "./gm.mjs";
import { readMaskState, restoreIdentity } from "./mask.mjs";
import { beginGodGuard, restoreGodGuard } from "./god-guard.mjs";
import { alignShotLane, aimG1AtTarget } from "./g1-dev-g1-03.mjs";
import { registryKey, isConsumed } from "./resource-budget.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import { dismissHintCards } from "./security-case.mjs";
import {
  readCombatState, waitForCombatState, resolveWeaponDef,
  ensurePointerLock, pressActionKey, fireOnce, describeCombatState, restoreBagItems,
} from "./combat.mjs";

export const G1_02_WEAPONS = Object.freeze({ primary: "kl545_mk1", secondary: "harris500_mk1" });
let ammoBaseline = null;
let godGuard = null;

export function saveG1Result(testInfo, result) {
  try { fs.writeFileSync(testInfo.outputPath("result.json"), JSON.stringify(result, null, 2)); } catch { /* reporter keeps attachment */ }
}

function g1StepMessage(detail) {
  if (detail == null) return "";
  if (typeof detail === "string") return detail;
  return Object.entries(detail).map(([k, v]) => `${k}：${v == null ? "无" : typeof v === "object" ? JSON.stringify(v) : v}`).join("；");
}

export function addG1Step(testInfo, result, name, status, detail = null) {
  name = humanStepName(name);
  const message = humanStepMessage(g1StepMessage(detail));
  result.steps.push({
    index: result.steps.length + 1,
    name,
    status,
    message,
    durationMs: null,
    at: new Date().toISOString(),
    detail,
  });
  console.log(new Date().toISOString(), "[chain]", result.caseId, status, name, message);
  saveG1Result(testInfo, result);
}

export async function shotG1Evidence(page, testInfo, result, name, opts = {}) {
  const label = opts.label || name;
  const required = opts.required !== false;
  const file = testInfo.outputPath(name);
  let error = null;
  try { await page.screenshot({ path: file, timeout: 5_000 }); } catch (e) { error = String(e?.message ?? e).slice(0, 180); }
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { /* recorded below */ }
  const rec = { name, label, path: file, size: bytes, bytes, error };
  const i = (result.shots || []).findIndex((s) => s.name === name);
  if (i >= 0) result.shots[i] = rec;
  else result.shots.push(rec);
  if (bytes > 1_000) await testInfo.attach(label, { path: file, contentType: "image/png" }).catch(() => undefined);
  saveG1Result(testInfo, result);
  if (required && bytes <= 1_000) throw new Error(`[evidence] ${name} 截图不可读（${bytes} 字节，error=${error ?? "无"}）`);
  return rec;
}

/** 单一前置：initTestEnv(roam) → ensureScene → 身份/战斗状态快照；失败原因可归因，不在这里 skip。 */
export async function initG1WeaponCase(page, { test, testInfo }) {
  const init = await initTestEnv(page, "roam", {
    resetStory: false, force: true, ensureOnFoot: true, testInfo, why: "ROW-237",
  });
  if (!init.ok) return { ok: false, reason: `env-init:${init.reason ?? "unknown"}`, init };
  const scene = await ensureScene(page, { test, testInfo, locId: "roam", reason: "ROW-237" });
  // 先选开阔点再装备/刷敌：避免目标刷在狭窄/阻塞区域导致 alignShotLane 失败、目标远距走位脱靶。
  const openSpot = await prepareOpenSpot(page, { test, testInfo, reason: "ROW-237", runwayMeters: 3 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  await dismissHintCards(page, { timeoutMs: 1_500 }).catch(() => 0);
  const mask = await readMaskState(page).catch(() => null);
  const state = await readCombatState(page);
  if (!state.ok) return { ok: false, reason: `combat-state:${state.reason ?? "unknown"}`, init, scene };
  ammoBaseline = { ...(state.bag ?? {}) };
  const key = await registryKey(page, "g1-weapon-setup", "ROW-237").catch(() => null);
  return {
    ok: true, init: { ok: init.ok }, scene, openSpot,
    identityBefore: mask?.identity ?? state.player.identity ?? "civilian",
    maskedBefore: mask?.masked ?? null,
    state, budget: { key, consumedBefore: isConsumed(key) },
  };
}

/** GM setup：主手 kl545_mk1、副手 harris500_mk1、红名身份；武器/身份由 cleanup 归一。 */
export async function setupG1WeaponPrecondition(page, { identityBefore = null } = {}) {
  const gmSetup = [];
  // 特区清场事件会在红名期间把角色打倒（2026-12-17 实测切枪前被 downed）。统一锁血守卫在建立红名前开启、
  // 记录基线并由 cleanup 在 finally 按基线恢复；只保护流程不被环境打断，不参与开火/命中判据。
  if (!godGuard) {
    godGuard = await beginGodGuard(page, { why: "ROW-237/g1-dev-g1-02" });
    gmSetup.push({ action: "god-guard(begin)（红名前置防清场/刷敌干扰）", ok: godGuard.ok === true, before: godGuard.before, after: godGuard.after, method: godGuard.action, reason: godGuard.reason });
  }
  // 顺序关键（2026-12-16 实测）：gmGiveItemWithClaim 走 pending_inbox 会离开场景再 re-enter 签收，
  // 先 equip 的主手会在重进场景后丢失。因此先补副手并完成签收，再 gmEquipWeapon 主手，最后换装副手。
  const mask = await readMaskState(page).catch(() => null);
  if (mask?.identity !== "criminal" || mask?.masked !== true) {
    const switched = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    gmSetup.push({ action: "gm.identity(criminal)（GM 显式切红名前置）", ok: switched?.ok === true, error: switched?.error ?? null });
    const after = await waitForCombatState(page, (s) => s.ok && s.player.identity === "criminal", {
      timeoutMs: 8_000, pollMs: 200, label: "identity-criminal",
    });
    if (!after.ok) return { ok: false, reason: "criminal-identity-unavailable", gmSetup };
  }

  const give = await gmGiveItemWithClaim(page, G1_02_WEAPONS.secondary, 1, { timeoutMs: 100_000 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  gmSetup.push({ action: "gm.giveItem(harris500_mk1,1)（建立 CSV 已取得武器的前置）", ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
  if (!give.ok) return { ok: false, reason: `secondary-give:${give.reason ?? give.phase ?? "unknown"}`, give, gmSetup };

  // 签收后复核红名前置仍在，避免后续装备/断言/清理在游客态执行。
  const maskAfter = await readMaskState(page).catch(() => null);
  if (maskAfter?.identity !== "criminal" || maskAfter?.masked !== true) {
    const switchedAgain = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    gmSetup.push({ action: "gm.identity(criminal)（签收后复核并恢复红名）", ok: switchedAgain?.ok === true, error: switchedAgain?.error ?? null });
    const afterAgain = await waitForCombatState(page, (s) => s.ok && s.player.identity === "criminal", {
      timeoutMs: 8_000, pollMs: 200, label: "identity-criminal-after-claim",
    });
    if (!afterAgain.ok) return { ok: false, reason: "criminal-identity-lost-after-claim", give, gmSetup };
  }

  const equip = await gmEquipWeapon(page, G1_02_WEAPONS.primary).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  // equip.data 是产品返回的消息文本（如「已装备…，但戴不上面具：现在无法操作」）——必须记下来。
  gmSetup.push({ action: "gm.equipWeapon(kl545_mk1)（签收后 GM 发主手）", ok: equip?.ok === true, error: equip?.error ?? null, data: equip?.data ?? null });
  const primary = await waitForCombatState(page, (s) => s.ok && s.weapons[0]?.id === G1_02_WEAPONS.primary, {
    timeoutMs: 12_000, pollMs: 200, label: "primary-kl545_mk1",
  });
  if (!primary.ok) return { ok: false, reason: "primary-not-equipped", equip, give, gmSetup, primary };

  const moved = await page.evaluate((weaponId) => {
    const g = window.__game;
    const slots = g?.p?.inv?.slots ?? [];
    let index = -1;
    for (let i = 0; i < slots.length; i += 1) if (slots[i]?.id === weaponId) { index = i; break; }
    if (index < 0) return { ok: false, reason: "no-bag-stack", index };
    const stack = slots[index];
    // expected 必须能过产品 sameStack（id/n/fill/armor/ammo/durability/heist 全等），整栈浅拷贝而非只传 id+n。
    const expected = { ...stack, n: Number(stack.n ?? 1) };
    let ret = null;
    try { ret = g.act("player.moveEquipment", { slot: "secondary", index, equip: true, expected }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 160), index, expected }; }
    return { ok: true, index, expected, ret: ret ?? null, equipSecondary: g.p?.equip?.secondary?.id ?? null };
  }, G1_02_WEAPONS.secondary).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  gmSetup.push({ action: "player.moveEquipment(secondary)（产品命令，非 GM）", ok: moved?.ok === true, reason: moved?.reason ?? null, index: moved?.index ?? null });
  const secondary = await waitForCombatState(page, (s) => s.ok && s.weapons[1]?.id === G1_02_WEAPONS.secondary, {
    timeoutMs: 12_000, pollMs: 200, label: "secondary-harris500_mk1",
  });
  if (!secondary.ok) return { ok: false, reason: "secondary-not-equipped", equip, give, moved, gmSetup, primary, secondary };

  const final = await readCombatState(page);
  return {
    ok: final.ok, reason: final.ok ? null : `final-state:${final.reason}`,
    equip, give, moved, gmSetup, identityBefore, godGuard,
    state: final, defs: {
      primary: resolveWeaponDef(G1_02_WEAPONS.primary),
      secondary: resolveWeaponDef(G1_02_WEAPONS.secondary),
    },
  };
}

/** 收枪（toggleWeapon=KeyZ）：让接下来的「按 1 / 按 2」真的是掏枪而不是再次收枪（controls.ts:301-325）。 */
export async function holsterG1Weapon(page, { testInfo, reason = "ROW-237-holster" } = {}) {
  const before = await readCombatState(page);
  if (before.ok && before.active === -1) {
    return { ok: true, how: "already-holstered", guardOk: true, key: null, state: before, reason: null };
  }
  const pressed = await act(page, () => pressActionKey(page, "toggleWeapon"), {
    aliveProbe: false, testInfo, reason,
  });
  const waited = await waitForCombatState(page, (s) => s.ok && s.active === -1, {
    timeoutMs: 6_000, pollMs: 150, label: "holstered",
  });
  return { ok: waited.ok, how: "pressed", guardOk: pressed.guard?.ok !== false, key: pressed.out, state: waited.value ?? waited.last, reason: waited.reason ?? null, before };
}

/** 真实按键 weapon1/weapon2 → 轮询产品 active 落槽；返回前后状态与 via/key。 */
export async function switchToWeaponSlot(page, slot, { testInfo, reason = `ROW-237-weapon${slot + 1}` } = {}) {
  const action = slot === 0 ? "weapon1" : "weapon2";
  const before = await readCombatState(page);
  // 产品 ctl.draw（controls.ts:301-324）：已持同槽时再按 1/2 会把 active 置 -1（收枪）。
  // 仅未持有目标槽才真实按键；已持有则直接确认状态，保证流程幂等。
  if (before.ok && before.active === slot) {
    return {
      ok: true, already: true, action, key: null, guardOk: true,
      before, after: before, reason: null,
      summary: describeCombatState(before),
    };
  }
  const pressed = await act(page, () => pressActionKey(page, action), { aliveProbe: false, testInfo, reason });
  const waited = await waitForCombatState(page, (s) => s.ok && s.active === slot, {
    timeoutMs: 8_000, pollMs: 150, label: `active-${slot}`,
  });
  return {
    ok: waited.ok && pressed.guard?.ok !== false, already: false,
    action, key: pressed.out, guardOk: pressed.guard?.ok !== false,
    before, after: waited.value ?? waited.last, reason: waited.reason ?? null,
    summary: describeCombatState(waited.value ?? waited.last ?? before),
  };
}

/** 只读：当前主手 id / 弹匣 / 产品字典显示名 / HUD 快捷栏选中项文本（HUD 只作可见性证据）。 */
export async function readG1WeaponView(page) {
  const state = await readCombatState(page);
  if (!state.ok) return { ok: false, reason: state.reason ?? "unknown", state };
  const id = state.activeWeapon;
  const def = resolveWeaponDef(id);
  const weapon = state.active >= 0 ? state.weapons[state.active] : null;
  const hud = state.hud?.quickbar ?? { present: false };
  return {
    ok: true, state, id, def, weapon,
    hud: {
      present: hud.present === true,
      selectedName: String(hud.selectedName ?? "").replace(/\s+/g, " ").trim(),
      selectedMag: String(hud.selectedMag ?? "").replace(/\s+/g, " ").trim(),
      selectedPressed: hud.selectedPressed ?? null,
    },
    summary: describeCombatState(state),
  };
}

/** 只读：面前可交战目标（`faction === "hostile"` 的非玩家角色）与命中反馈权威字段。 */
export async function readG1Targets(page) {
  return page.evaluate(() => {
    const loc = window.__game?.loc ?? null;
    const pl = loc?.player ?? null;
    if (!loc || !pl) return { ok: false, reason: "no-player" };
    const chars = Array.isArray(loc.chars) ? loc.chars : [];
    // 产品 tools.botSpawn(hostile) 经 spawnBotChar 在非 desert 场景把 faction 设为 criminal（ai/index.ts:258），不是 hostile。
    const COMBAT_FACTIONS = new Set(["criminal", "hostile", "free"]);
    const targets = chars.filter((c) => c && c.id !== pl.id && COMBAT_FACTIONS.has(c.faction) && c.alive !== false).map((c) => ({
      id: c.id ?? null,
      faction: c.faction ?? null,
      x: Number.isFinite(Number(c.x)) ? Number(c.x) : null,
      z: Number.isFinite(Number(c.z)) ? Number(c.z) : null,
      y: Number.isFinite(Number(c.y)) ? Number(c.y) : null,
      hp: Number.isFinite(Number(c.hp)) ? Number(c.hp) : null,
      armor: Number.isFinite(Number(c.armor)) ? Number(c.armor) : 0,
      lastHitT: Number.isFinite(Number(c.lastHitT)) ? Number(c.lastHitT) : null,
      hitFxAt: Number.isFinite(Number(c.hitFx?.at)) ? Number(c.hitFx.at) : null,
      hitAmount: Number.isFinite(Number(c.hitFx?.amount)) ? Number(c.hitFx.amount) : null,
    }));
    for (const t of targets) {
      t.dist = t.x === null || t.z === null ? null : +Math.hypot(t.x - pl.x, t.z - pl.z).toFixed(2);
    }
    targets.sort((a, b) => (a.dist ?? 1e9) - (b.dist ?? 1e9));
    return { ok: true, player: { x: pl.x, z: pl.z, yaw: pl.yaw ?? null }, targets };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
}

/** setup：刷 1 个 hostile bot（core/systems/tools.ts:986-990，面前约 18 米），并回读候选。 */
export async function spawnG1Target(page) {
  const pre = await readG1Targets(page).catch(() => null);
  const preIds = new Set((pre?.targets ?? []).map((t) => t.id));
  // 锁血由 setupG1WeaponPrecondition 的统一守卫覆盖到 cleanup，这里不再重复翻转。
  // hostile 为 GM 敌对战斗靶（faction=criminal/有护甲/带 AI 会走位）：不能依赖预瞄，开火前由 aimG1AtTarget 实时对准。
  const spawn = await gmSpawnBots(page, "hostile", 1).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const waited = await pollUntil(() => readG1Targets(page), (s) => s.ok && s.targets.some((t) => !preIds.has(t.id)), {
    timeoutMs: 10_000, pollMs: 250, label: "hostile-target",
  });
  const all = waited.value ?? waited.last ?? null;
  const fresh = all?.targets?.find((t) => !preIds.has(t.id)) ?? all?.targets?.[0] ?? null;
  const ordered = all && fresh ? { ...all, targets: [fresh, ...all.targets.filter((t) => t.id !== fresh.id)] } : all;
  // 刷敌点可能在墙后/安全区；开火前单次 TP 到目标旁有清晰枪线的可站立点（GM 站位 setup）。
  let lane = fresh ? await alignShotLane(page, fresh.id, { distance: 3.4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) })) : { ok: false, reason: "no-fresh-target" };
  // 站位 TP 偶发碰撞/瞬态失败时换更近距离重试一次；仍失败则记录原因，避免无枪线远距盲目开火。
  if (fresh && !lane?.ok) {
    await page.waitForTimeout(250);
    const lane2 = await alignShotLane(page, fresh.id, { distance: 2.6 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    lane = { ...lane2, first: lane };
  }
  return { ok: waited.ok && lane?.ok === true, spawn, targets: ordered, target: fresh, lane, preIds: [...preIds], reason: waited.reason ?? lane?.reason ?? null };
}

/** 开火期间逐帧跟踪活靶：相机 yaw/pitch 每帧对准目标胸口，抵消瞄准成功到扣扳机之间的走位。 */
async function startG1AimTracking(page, targetId, { yOffset = 0.95 } = {}) {
  return page.evaluate(({ id, oy }) => new Promise((resolve) => {
    const l = window.__game?.loc ?? null;
    const v = window.__view ?? null;
    if (!l || !v?.camera || id == null) { resolve({ ok: false, reason: "no-player-or-view" }); return; }
    const prev = window.__rnG1AimTrack;
    if (prev && typeof prev.stop === "function") prev.stop();
    const state = { stopped: false, frames: 0, lastError: null };
    const tick = () => {
      if (state.stopped) return;
      try {
        const c = (l.chars ?? []).find((x) => x && x.id === id && x.alive !== false);
        if (!c) { state.lastError = "target-gone"; state.stopped = true; return; }
        const cam = v.camera.position;
        const cy = Number.isFinite(Number(c.y)) ? Number(c.y) : Number(l.player?.y || 0);
        const dx = Number(c.x) - cam.x;
        const dy = cy + oy - cam.y;
        const dz = Number(c.z) - cam.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        v.yaw = Math.atan2(dx, dz);
        v.pitch = -Math.asin(Math.max(-1, Math.min(1, dy / len)));
        state.frames += 1;
      } catch (e) {
        state.lastError = String(e?.message ?? e).slice(0, 140);
      }
      if (!state.stopped) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__rnG1AimTrack = {
      stop() { state.stopped = true; },
      read() { return { ...state, aimTargetId: v?.aimTarget?.id ?? null }; },
    };
    let left = 2;
    const settle = () => { left -= 1; if (left <= 0) resolve({ ok: true }); else requestAnimationFrame(settle); };
    requestAnimationFrame(settle);
  }), { id: targetId, oy: yOffset }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

async function stopG1AimTracking(page) {
  return page.evaluate(() => {
    const t = window.__rnG1AimTrack;
    if (!t) return { ok: true, stopped: false };
    const info = typeof t.read === "function" ? t.read() : null;
    try { t.stop(); } catch { /* ignore */ }
    delete window.__rnG1AimTrack;
    return { ok: true, stopped: true, info };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 真实一次站定开火：指针锁 → 按相机射线实时对准目标直到 __view.aimTarget===targetId → mouse.down/up 一次 → 轮询弹匣/开火时刻/命中反馈。 */
export async function fireG1StandingOnce(page, { testInfo, target = null, reason = "ROW-237-standing-fire", allowPromptMenu = false } = {}) {
  const before = await readCombatState(page);
  const targetsBefore = await readG1Targets(page);
  const targetId = target?.id ?? targetsBefore?.targets?.[0]?.id ?? null;
  const facing = null;
  // 只读诊断：命中失败时区分「安全区/队伍/复活免疫不让打」与「准星在扣扳机前脱靶」。
  const diagnosis = await page.evaluate((id) => {
    const l = window.__game?.loc ?? null;
    const c = id != null ? (l?.chars ?? []).find((x) => x && x.id === id) : null;
    const p = l?.player ?? null;
    const safe = (x, z) => (typeof l?.zoneAt === "function" ? Boolean(l.zoneAt(x, z, "safe")) : null);
    return {
      locTime: Number.isFinite(Number(l?.time)) ? Number(l.time) : null,
      player: p ? { x: p.x, z: p.z, y: p.y, team: p.team ?? null, faction: p.faction ?? null, safeZone: safe(p.x, p.z) } : null,
      target: c ? {
        x: c.x, z: c.z, y: c.y, team: c.team ?? null, faction: c.faction ?? null, alive: c.alive ?? null,
        respawnImmuneUntil: Number.isFinite(Number(c.respawnImmuneUntil)) ? Number(c.respawnImmuneUntil) : null,
        safeZone: safe(c.x, c.z),
      } : null,
    };
  }, targetId).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }));
  const input = await act(page, async () => {
    const lock = await ensurePointerLock(page);
    if (!lock.ok) return { ok: false, reason: `pointer-lock:${lock.reason ?? "unknown"}`, lock };
    if (targetId === null) return { ok: false, reason: "no-target-id", lock };
    const aim = await aimG1AtTarget(page, targetId, { maxIter: 16, framesPerIter: 1 });
    if (!aim.ok) return { ok: false, reason: `aim:${aim.reason ?? "not-on-target"}`, lock, aim };
    const tracking = await startG1AimTracking(page, targetId);
    const aimAtFire = await page.evaluate((id) => {
      const v = window.__view ?? null;
      const c = (window.__game?.loc?.chars ?? []).find((x) => x && x.id === id) ?? null;
      return {
        aimTargetId: v?.aimTarget?.id ?? null,
        target: c ? { x: c.x, z: c.z, y: c.y } : null,
        aimPoint: v?.aimPoint ? { x: v.aimPoint.x, y: v.aimPoint.y, z: v.aimPoint.z } : null,
      };
    }, targetId).catch((e) => ({ error: String(e?.message ?? e).slice(0, 160) }));
    let shot = null;
    let trackStop = null;
    try {
      // AK-74 Mk1 为全自动（rpm 600 → 100ms/发）：按住 65ms+CDP 往返偶发跨过 100ms 打出 2 发，
      // 收紧为 30ms 单击，覆盖至少 1 个渲染帧/服务端输入 tick，同时远小于第二发冷却间隔。
      shot = await fireOnce(page, { holdMs: 30, settleMs: 120 });
    } finally {
      trackStop = await stopG1AimTracking(page);
    }
    return { ok: true, lock, aim, tracking, aimAtFire, shot, trackStop };
  }, { aliveProbe: false, allowPromptMenu, testInfo, reason });
  const waited = await waitForCombatState(page, (s) => s.ok && Number(s.player.lastShotT) > Number(before.player.lastShotT ?? 0), {
    timeoutMs: 8_000, pollMs: 120, label: "lastShotT-advanced",
  });
  await page.waitForTimeout(150);
  const after = waited.value ?? await readCombatState(page);
  // 命中反馈（hp/护甲/命中时间/hitFx）可能晚于 lastShotT 快照到达，短轮询等目标状态落盘。
  const targetIdForHit = targetId ?? (targetsBefore?.targets?.[0]?.id ?? null);
  const t0 = targetIdForHit != null ? (targetsBefore?.targets?.find((t) => t.id === targetIdForHit) ?? null) : null;
  let t1 = null;
  if (targetIdForHit != null) {
    const hitWait = await pollUntil(() => readG1Targets(page), (s) => {
      if (!s?.ok) return false;
      const cur = s.targets.find((t) => t.id === targetIdForHit);
      if (!cur || !t0) return false;
      const eff0 = Number(t0.hp ?? 0) + Number(t0.armor ?? 0);
      const eff1 = Number(cur.hp ?? 0) + Number(cur.armor ?? 0);
      return eff1 < eff0 - 0.01
        || Number(cur.lastHitT ?? 0) > Number(t0.lastHitT ?? 0)
        || Number(cur.hitFxAt ?? 0) > Number(t0.hitFxAt ?? 0);
    }, { label: `standing-hit-${targetIdForHit}`, timeoutMs: 1_500, pollMs: 120 });
    const lastTargets = hitWait.value ?? hitWait.last ?? await readG1Targets(page);
    t1 = lastTargets?.targets?.find((t) => t.id === targetIdForHit) ?? null;
  }
  const eff0 = Number(t0?.hp ?? 0) + Number(t0?.armor ?? 0);
  const eff1 = Number(t1?.hp ?? 0) + Number(t1?.armor ?? 0);
  return {
    ok: Boolean(input.out?.ok && after.ok),
    input, facing, before, after, targetId,
    ammoBefore: before.active >= 0 ? before.weapons[before.active]?.ammo ?? null : null,
    ammoAfter: after.active >= 0 ? after.weapons[after.active]?.ammo ?? null : null,
    shotTBefore: before.player.lastShotT, shotTAfter: after.player.lastShotT,
    poll: { ok: waited.ok, reason: waited.reason ?? null, ms: waited.ms, samples: waited.samples },
    hit: {
      targetBefore: t0, targetAfter: t1,
      diagnosis, effectiveBefore: eff0, effectiveAfter: eff1,
      damage: Math.max(0, eff0 - eff1),
      damaged: Boolean(t0 && t1 && (
        eff1 < eff0 - 0.01
        || Number(t1.lastHitT ?? 0) > Number(t0.lastHitT ?? 0)
        || Number(t1.hitFxAt ?? 0) > Number(t0.hitFxAt ?? 0)
        || Number(t1.hp ?? 0) < Number(t0.hp ?? 0)
      )),
    },
    summary: describeCombatState(after),
  };
}

/** finally 归一：清刷敌 → 回收本次 GM 武器（含装备栏）→ 恢复身份 → 关面板 → 回读。 */
export async function cleanupG1WeaponCase(page, { identityBefore = null, spawned = false } = {}) {
  const cleanup = { gm: [], identity: null, state: null };
  if (spawned) {
    const cleared = await gmClearBots(page).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    cleanup.gm.push({ action: "gm.clearBots", ok: cleared?.ok === true });
  }
  for (const id of [G1_02_WEAPONS.secondary, G1_02_WEAPONS.primary]) {
    const removed = await gmRemoveItem(page, { itemId: id, count: 1, includeEquip: true }, { retries: 2, retryMs: 700 })
      .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    cleanup.gm.push({ action: `gm.removeItem(${id},1,includeEquip)`, ok: removed?.ok === true, error: removed?.error ?? null });
  }
  cleanup.ammo = await restoreBagItems(page, ammoBaseline ?? {}).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  ammoBaseline = null;
  await closeLootIfOpen(page).catch(() => false);
  if (identityBefore) {
    cleanup.identity = await restoreIdentity(page, identityBefore).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  }
  if (godGuard) {
    cleanup.godGuard = await restoreGodGuard(page, godGuard);
    godGuard = null;
  }
  cleanup.state = await readCombatState(page).catch(() => null);
  // 产品 gmEquipWeapon 会补一组 rifle_ammo_1（tools.ts:446-449）；不回收备弹以免误删账号原有弹药，限制如实留痕。
  cleanup.limitations = "GM 发主手时产品会补 1 组 rifle_ammo_1；cleanup 已按测试前基线回收弹药差额、回收两把武器、清刷敌、恢复无敌/身份。";
  return cleanup;
}

export default { G1_02_WEAPONS, initG1WeaponCase, setupG1WeaponPrecondition, switchToWeaponSlot, fireG1StandingOnce, cleanupG1WeaponCase };
