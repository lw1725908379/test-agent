import { humanStepName, humanStepMessage } from "./step-text.mjs";
/**
 * g1-dev-g1-01：DEV-G1-01 / ROW-236（RN-1127-0220、0221、0222）专属 flow。
 *
 * 产品事实（`D:\codes\redname` @ 47d35716ec，源码实读）：
 *   - 武器字典 `shared/dictionaries/items-weapons.json`：
 *     dp9_mk1 = "USP Mk1" / pistol / mag 14；mc10_mk1 = "MAC-10 Mk1" / smg / mag 24；
 *     kl545_mk1 = "AK-74 Mk1" / rifle / mag 30；harris500_mk1 = "莫斯伯格 500 Mk1" / shotgun / mag 5。
 *     rules.ammoByClass：pistol→pistol_ammo_1、smg→mp_ammo_1、rifle→rifle_ammo_1、shotgun→shotgun_ammo_1。
 *   - 只有两个武器槽：`Character.weapons=[WeaponRt|null, WeaponRt|null]`（core/world/entities.ts:253），
 *     `active=-1` 为收枪；`refreshLoadout()` 把 `p.equip.primary/secondary` 映射到 weapons[0]/[1]
 *     （core/world/location.ts:3802-3834）。因此 0221「四把枪依次切换」必须走产品命令
 *     `player.moveEquipment` 依次换装备（primary/secondary），不能四把同时常驻。
 *   - `gmEquipWeapon`（core/systems/tools.ts:439-467）写 `p.equip.primary`，产品顺手 `putOnMask` 建红名，
 *     并补一组对应弹药；`player.moveEquipment`（core/systems/player.ts:415-461、959-991）是产品命令，
 *     换装时把旧武器放回背包并 `refreshLoadout`。
 *   - HUD quickbar（game/src/ui/hudEquipment.ts:164-173、ui-components/web/hud/quickbar/index.ts:88-104）：
 *     `.rn-pc-quick-wpn-name`=item.name、`.rn-pc-quick-wpn-mag`=String(ammo)、`.rn-pc-quick-wpn-res`=reserveText；
 *     备弹权威源 `reserveShown`→`bagReserve`（core/world/ammo.ts:11-79）=背包对应弹药件数。
 *   - 联机 `g.act` 返回 null 不代表结算成功；本 flow 的换装备动作后一律轮询 weapons[]/active 回读收敛。
 *
 * 约束：只封装「状态读取 / 输入 / GM setup / 恢复 / 证据」；所有键盘输入经 guard.act（非移动键 aliveProbe:false）；
 *       等待走 waitForCombatState/pollUntil；GM 仅建立 CSV 前提（已取得四把枪、红名持枪），不制造被测断言值；
 *       HUD 文案只作可见性证据与 info 记录；不改产品、不改验收口径。
 */
import fs from "node:fs";
import { initTestEnv } from "./env-init.mjs";
import { ensureScene } from "./stand.mjs";
import { act } from "./guard.mjs";
import { findOpenSpot } from "./open-spot.mjs";
import { tpToPoint } from "./start.mjs";
import { ensureOnFoot } from "./on-foot.mjs";
import {
  gmEquipWeapon, gmRemoveItem, gmIdentity,
} from "./gm.mjs";
import { readMaskState, restoreIdentity } from "./mask.mjs";
import { beginGodGuard, restoreGodGuard } from "./god-guard.mjs";
import { registryKey, isConsumed } from "./resource-budget.mjs";
import { closeLootIfOpen } from "./multi-option.mjs";
import { dismissHintCards } from "./security-case.mjs";
import {
  readCombatState, waitForCombatState, resolveWeaponDef, ammoIdOf,
  pressActionKey, describeCombatState, restoreBagItems,
} from "./combat.mjs";

/** ROW-236 四把重点枪（0221 的切换顺序）。 */
export const G1_01_WEAPONS = Object.freeze(["dp9_mk1", "mc10_mk1", "kl545_mk1", "harris500_mk1"]);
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

/** required:false 用于 skip/失败现场：过小不抛，仍写入 result.json 供平台展示。 */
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

/**
 * 单一前置：initTestEnv(roam) → ensureScene → **开阔点 + 下车归一** → 身份/战斗状态快照。
 * 失败原因可归因，不在这里 skip（由 spec 的 skipNow 先截「跳过前现场」再 skip）。
 *
 * 顺序很关键（2026-12-16 实测事故）：`initTestEnv` 里的 `ensureOnFoot` 会被随后的 `ensureScene`
 * 覆盖——服务端按 `player.vehicleUid` 把角色**直接生成在驾驶位**（`server/gamesvr/room.ts:2212`，
 * `on-foot.mjs` 注明「每次进场景后都要跑」）。角色留在车里时：
 *   - GM 经济操作被拒（「当前不能执行这项经济操作」），发物品/回收武器都失败；
 *   - 按键校验（收枪/切枪/开火）全部失效。
 * 因此必须在**场景就绪之后**再实时查开阔点并 TP（`tpToPoint` 走 GM teleport，会先 `leaveSeat`，
 * 等价下车），再确认步行态。
 */
export async function initG1WeaponCase(page, { test, testInfo }) {
  const init = await initTestEnv(page, "roam", {
    resetStory: false, force: true, testInfo, why: "ROW-236",
  });
  if (!init.ok) return { ok: false, reason: `env-init:${init.reason ?? "unknown"}`, init };
  const scene = await ensureScene(page, { test, testInfo, locId: "roam", reason: "ROW-236" });

  // ① 开阔点：实时查（不写死坐标）→ TP 过去；净空不足 6m 的点不能做开火/命中校验。
  const spot = await findOpenSpot(page, { minClearance: 6, floorClearance: 5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!spot?.ok) return { ok: false, reason: `open-spot:${spot?.reason ?? "unknown"}`, init, scene, spot };
  const tp = await tpToPoint(page, spot.point, { tolX: 2, tolZ: 2.5, tolY: 1.2 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!tp?.ok) return { ok: false, reason: `open-spot-tp:${tp?.reason ?? "no-tp"}`, init, scene, spot, tp };

  // ② 步行态确认：TP 理论上已 leaveSeat，这里再核一次，避免仍被生成在驾驶位。
  const onFoot = await ensureOnFoot(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!onFoot?.ok) return { ok: false, reason: `on-foot:${onFoot?.reason ?? "still-in-vehicle"}`, init, scene, spot, tp, onFoot };

  await dismissHintCards(page, { timeoutMs: 1_500 }).catch(() => 0);
  const mask = await readMaskState(page).catch(() => null);
  const state = await readCombatState(page);
  if (!state.ok) return { ok: false, reason: `combat-state:${state.reason ?? "unknown"}`, init, scene, spot, tp, onFoot };
  ammoBaseline = { ...(state.bag ?? {}) };
  const key = await registryKey(page, "g1-weapon-setup", "ROW-236").catch(() => null);
  return {
    ok: true, init: { ok: init.ok }, scene,
    spot: { point: spot.point, clearance: spot.clearance, source: spot.source },
    tp, onFoot,
    identityBefore: mask?.identity ?? state.player.identity ?? "civilian",
    maskedBefore: mask?.masked ?? null,
    state, budget: { key, consumedBefore: isConsumed(key) },
  };
}

/** 只读：当前主手 id / 弹匣 / 产品字典显示名 / HUD 快捷栏文本与备弹（HUD 只作可见性证据）。 */
export async function readG1WeaponView(page) {
  const state = await readCombatState(page);
  if (!state.ok) return { ok: false, reason: state.reason ?? "unknown", state };
  const id = state.activeWeapon;
  const def = resolveWeaponDef(id);
  const weapon = state.active >= 0 ? state.weapons[state.active] : null;
  const ammoId = ammoIdOf(id);
  const bagReserve = ammoId ? Number(state.bag?.[ammoId] ?? 0) : null;
  const hud = state.hud?.quickbar ?? { present: false };
  return {
    ok: true, state, id, def, weapon,
    ammoId, bagReserve,
    hud: {
      present: hud.present === true,
      selectedName: String(hud.selectedName ?? "").replace(/\s+/g, " ").trim(),
      selectedMag: String(hud.selectedMag ?? "").replace(/\s+/g, " ").trim(),
      selectedReserve: String(hud.selectedReserve ?? "").replace(/\s+/g, " ").trim(),
      selectedPressed: hud.selectedPressed ?? null,
    },
    summary: describeCombatState(state),
  };
}

/** 产品命令：把背包里 `weaponId` 装备到指定武器槽（primary|secondary），旧武器按产品逻辑放回背包；轮询收敛。 */
export async function equipWeaponToSlot(page, weaponId, slot, { testInfo, reason = "ROW-236-equip" } = {}) {
  const before = await readCombatState(page);
  const moved = await page.evaluate(({ weaponId, slot }) => {
    const g = window.__game;
    const slots = g?.p?.inv?.slots ?? [];
    let index = -1;
    for (let i = 0; i < slots.length; i += 1) if (slots[i]?.id === weaponId) { index = i; break; }
    if (index < 0) return { ok: false, reason: "no-bag-stack", index };
    const stack = slots[index];
    const expected = { ...stack, n: Number(stack.n ?? 1) };
    let ret = null;
    try { ret = g.act("player.moveEquipment", { slot, index, equip: true, expected }); } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 160), index, expected };
    }
    return { ok: true, index, expected, ret: ret ?? null, equip: g.p?.equip?.[slot]?.id ?? null };
  }, { weaponId, slot }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 160) }));
  if (!moved?.ok) return { ok: false, reason: moved?.reason ?? "move-failed", weaponId, slot, moved, before };
  const slotIndex = slot === "primary" ? 0 : 1;
  const waited = await waitForCombatState(page, (s) => s.ok && s.weapons[slotIndex]?.id === weaponId, {
    timeoutMs: 12_000, pollMs: 200, label: `equip-${slot}-${weaponId}`,
  });
  return {
    ok: waited.ok, weaponId, slot, slotIndex, moved,
    before, after: waited.value ?? waited.last, reason: waited.reason ?? null,
    summary: describeCombatState(waited.value ?? waited.last ?? before),
  };
}

/** 收枪（toggleWeapon）：让后续「按 1」是真的掏枪而不是再次收枪（controls.ts:301-325）。 */
export async function holsterG1Weapon(page, { testInfo, reason = "ROW-236-holster" } = {}) {
  // 前置目标是「active === -1（已收枪）」，不是「必须按一次 toggleWeapon」。
  // toggleWeapon 是「收起 / 取出」双向开关（core/data/controls.ts:64，默认 KeyZ）：
  // 枪本来就收着时再按 z 会变成**取出**，active 落到槽位，等 active===-1 必然超时
  // （2026-12-16 实测：按 z 后 6s 轮询 30 次全部不命中，返回键 z / timeout:holstered）。
  // 因此先读状态：已收枪直接成功返回，不再按键。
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
export async function switchToWeaponSlot(page, slot, { testInfo, reason = `ROW-236-weapon${slot + 1}` } = {}) {
  const action = slot === 0 ? "weapon1" : "weapon2";
  const before = await readCombatState(page);
  const pressed = await act(page, () => pressActionKey(page, action), { aliveProbe: false, testInfo, reason });
  const waited = await waitForCombatState(page, (s) => s.ok && s.active === slot, {
    timeoutMs: 8_000, pollMs: 150, label: `active-${slot}`,
  });
  return {
    ok: waited.ok && pressed.guard?.ok !== false,
    action, key: pressed.out, guardOk: pressed.guard?.ok !== false,
    before, after: waited.value ?? waited.last, reason: waited.reason ?? null,
    summary: describeCombatState(waited.value ?? waited.last ?? before),
  };
}

/**
 * GM setup（授权理由：0220 前提「红名劫匪已取得 USP Mk1 并备有弹药」，0221「已取得四把重点枪」，
 * 0222「已取得 MAC-10 Mk1」）：仅先建立红名 + 主手 dp9_mk1；其余三把在用例 A2/A3 中逐把
 * gmGiveItemWithClaim 提供、验证后立即 gmRemoveItem 销毁（避免默认 8×2 背包放不下 3 把大枪且用后即毁）。
 */
export async function setupG1WeaponPrecondition(page, { identityBefore = null } = {}) {
  const gmSetup = [];
  // 非 HP 校验的红名切枪长流程：统一锁血守卫先于建红名开启，cleanup 在 finally 按基线恢复。
  if (!godGuard) {
    godGuard = await beginGodGuard(page, { why: "ROW-236/g1-dev-g1-01" });
    gmSetup.push({ action: "god-guard(begin)（红名前置防清场/刷敌干扰）", ok: godGuard.ok === true, before: godGuard.before, after: godGuard.after, method: godGuard.action, reason: godGuard.reason });
  }
  const mask = await readMaskState(page).catch(() => null);
  if (mask?.identity !== "criminal" || mask?.masked !== true) {
    const switched = await gmIdentity(page, "criminal").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    gmSetup.push({ action: "gm.identity(criminal)（GM 显式切红名前置）", ok: switched?.ok === true, error: switched?.error ?? null });
    const after = await waitForCombatState(page, (s) => s.ok && s.player.identity === "criminal", {
      timeoutMs: 8_000, pollMs: 200, label: "identity-criminal",
    });
    if (!after.ok) return { ok: false, reason: "criminal-identity-unavailable", gmSetup };
  }
  const equip = await gmEquipWeapon(page, G1_01_WEAPONS[0]).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  // equip.data 是产品返回的消息文本（如「已装备…，但戴不上面具：现在无法操作」）——必须记下来，
  // 只记 ok 会把「戴面具失败」误当成功（2026-12-16 实测：ok=true 但 identity 仍是 civilian）。
  gmSetup.push({ action: "gm.equipWeapon(dp9_mk1)（GM 发主手，产品 putOnMask 顺带建红名）", ok: equip?.ok === true, error: equip?.error ?? null, data: equip?.data ?? null });
  const primary = await waitForCombatState(page, (s) => s.ok && s.weapons[0]?.id === G1_01_WEAPONS[0], {
    timeoutMs: 12_000, pollMs: 200, label: "primary-dp9_mk1",
  });
  if (!primary.ok) return { ok: false, reason: "primary-not-equipped", equip, gmSetup, primary };
  const final = await readCombatState(page);
  return {
    ok: final.ok, reason: final.ok ? null : `final-state:${final.reason}`,
    equip, give: null, gmSetup, identityBefore, godGuard,
    state: final, defs: Object.fromEntries(G1_01_WEAPONS.map((id) => [id, resolveWeaponDef(id)])),
  };
}

/** finally 归一：回收本次四把 GM 武器（含装备栏）→ 恢复身份 → 关面板 → 回读；不回收账号原有备弹。 */
export async function cleanupG1WeaponCase(page, { identityBefore = null } = {}) {
  const cleanup = { gm: [], identity: null, state: null };
  for (const id of [...G1_01_WEAPONS].reverse()) {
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
  cleanup.limitations = "gm.equipWeapon(dp9_mk1) 会补一组 pistol_ammo_1；cleanup 已按测试前基线回收弹药差额（removeItem），并回收四把武器与恢复身份。";
  return cleanup;
}

export default {
  G1_01_WEAPONS, initG1WeaponCase, readG1WeaponView, equipWeaponToSlot,
  holsterG1Weapon, switchToWeaponSlot, setupG1WeaponPrecondition, cleanupG1WeaponCase,
};
