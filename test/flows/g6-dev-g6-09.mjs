/**
 * g6-dev-g6-09（ROW-349）专属 flow：银行外库已开缺 idcard_bank 的黄金库阻挡探测；军械库 idcard_armory 开启、军械库搜刮与可搬大货箱搬运守恒。
 * 再导出 g6-dev-g6-07 劫案通用能力（readVaultState/readVaultMenu/prepareBankSite/attemptHeistPlace/waitBankOuterOpen/ensureItemCountExact 等）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 银行黄金库 `heist_gold`：`heists.ts:242-262 criminalOptions` 缺 idcard_bank → option id=place blocked=itemRequired(name)+missingTool=true；
 *   外库已开（bank_vault_door unlocked）时黄金库终端可到达；按 E 不会进入读条/阶段不推进（blocked option 仅提示）。
 * - 军械库 `heist_armory`（x=547.6,z=848.14,zone police,label 大都会海湾警署军械库,shape terminal yaw -1.5708）；规则字典 police_armory：
 *   requiredTool=idcard_armory、castSec=3、attemptSec=0；`HEISTS.armory` door=armory_door；`heists.ts:268-315 place` 消耗 1 张 idcard_armory →
 *   complete() openDoor("armory_door",hold=true) + phase=open + 写 heists.armory 冷却；门 `armory_door` lock=vault_armory 在 drops.ts:618,656-657 无普通菜单；
 *   security-blueprints `sec_vault_armory_card` allowedFactions=[criminal,police]（红名可刷）。
 * - 军械库内（zone police_armory x549.2-555.84 z844.04-852.24）战利品：
 *   · city_pile 警用军械箱 b77_armcrate_arm1/2（data.pile=pile_armory_crate, blueprintId=bp_armory_crate, left=3，每步 0.75s 经 deliverNonStudioPile/
 *     miamiV07PoolForPoint 给 1 件物品进背包，heists.ts:940-1045）；另有弹药架/手雷箱/违禁包裹等 city_pile；
 *   · city_cargo 整搬战术装备大货箱 b77_cargo_rare1/wbox1/wbox2（data.cargo=cargo_equip_case, blueprintId=bp_miami_cargo_equip_case）：
 *     city/index.ts:1455-1535 菜单「拿走货物」cast 0.5s → grabCityCargo 置 ch.cargo=cargoId、data.looted=true；b00-dev-b00-13 pickupCargoForCarry 复用；
 *     反引号 putDownCargo 落地 kind=cargo 一件（数量守恒）。
 * - `readArmoryState` 复用 readVaultState（sites.armory/doors.armory/cooldown.armoryActive）。
 *
 * 只读状态 + 真实按 E（guard.act / pressInteractE）；站位 prepareCityLootStand 动态计算，不写死坐标。
 */
import { pollUntil } from "./poll.mjs";
import {
  prepareCityLootStand, pressInteractE, readLootMenu, inventorySnapshot, inventoryDelta,
} from "./loot-interact.mjs";
import { readMaskState } from "./mask.mjs";
import { act } from "./guard.mjs";
import { countGroundCargo } from "./t1-safe-cargo.mjs";
import { pickupCargoForCarry, dropHeldCargoByBackquote } from "./b00-dev-b00-13.mjs";
import {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, waitBankOuterOpen, useGoldCard, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, ARMORY_DOOR,
} from "./g6-dev-g6-07.mjs";

export {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, waitBankOuterOpen, useGoldCard, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, ARMORY_DOOR,
};

/** 0418：外库已开且未持 idcard_bank 时，站到黄金库交互点读取 blocked 菜单并真实按 E 记录实际交互/阶段/奖励。 */
export async function probeGoldMissingCard(page, { testInfo = null, reason = "ROW-349-0418", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const stateBefore = await readVaultState(page);
  const prep = await prepareBankSite(page, GOLD_SITE, {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place"),
    distance: 1.2, timeoutMs: 8_000,
  }).catch((e) => ({ ok: false, stage: "input", reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) return { ok: false, stage: prep.stage === "target" ? "state" : "input", reason: prep.reason ?? "gold-stand-failed", stateBefore, prep };
  const menuModel = { ok: true, title: prep.menu?.title ?? "", options: prep.menu?.options ?? [] };
  const analysis = analyzeVaultMenu(menuModel);
  await callHook("onReady", { prep, analysis, stateBefore });
  const before = await readVaultState(page);
  const toastsBefore = before?.toasts ?? [];
  let pressError = null;
  try { await pressInteractE(page, { reason, testInfo }); } catch (e) { pressError = String(e?.message ?? e).slice(0, 140); }
  await page.waitForTimeout(800).catch(() => undefined);
  const after = await readVaultState(page);
  const maskAfter = await readMaskState(page).catch(() => null);
  await callHook("onAfter", { after, maskAfter, pressError });
  return {
    ok: Boolean(analysis.place && analysis.place.blocked),
    stage: analysis.placeBlocked ? "blocked" : "unexpected",
    reason: pressError ?? (analysis.placeBlocked ? null : `place-not-blocked(blocked=${analysis.place?.blocked ?? "null"})`),
    prep: { target: prep.target, stand: prep.stand, menuTitle: menuModel.title },
    menu: analysis, pressError,
    phaseBefore: before?.sites?.gold?.phase ?? null, phaseAfter: after?.sites?.gold?.phase ?? null,
    leftAfter: after?.sites?.gold?.left ?? null,
    doorBefore: before?.doors?.gold ?? null, doorAfter: after?.doors?.gold ?? null,
    outerDoor: after?.doors?.bank ?? null,
    invBefore: before?.inv ?? null, invAfter: after?.inv ?? null,
    actionAfter: after?.action ?? null,
    toastsBefore, toastsAfter: after?.toasts ?? [], maskToasts: maskAfter?.toasts ?? [],
    stateBefore, stateAfter: after,
  };
}

/** 读军械库内战利品目标（zone police_armory 的 city_pile/city_cargo）与玩家区域/背包汇总。 */
export async function readArmoryLoot(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene", piles: [], cargos: [], playerZones: [], bag: {} };
    const seen = new Set();
    const piles = [];
    const cargos = [];
    const push = (base) => {
      if (!base || !base.id || seen.has(base.id)) return;
      seen.add(base.id);
      const live = typeof l.getInter === "function" ? l.getInter(base.id) : null;
      const it = live ?? base;
      if (it.kind !== "city_pile" && it.kind !== "city_cargo") return;
      if (it.zone !== "police_armory") return;
      const d = it.data ?? {};
      const gy = l.grid?.groundAt ? l.grid.groundAt(it.x, it.z) : null;
      const rec = {
        id: String(it.id), kind: it.kind, label: it.label ?? null, zone: it.zone ?? null,
        x: Number(it.x), z: Number(it.z),
        y: Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(gy)) ? Number(gy) : Number(it.yOffset ?? 0.2)),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 1.6,
        blueprintId: d.blueprintId ?? null, pile: d.pile ?? null, cargo: d.cargo ?? null,
        left: Number.isFinite(Number(d.left)) ? Number(d.left) : null,
        empty: d.empty === true, looted: d.looted === true,
        enabled: it.enabled !== false, hidden: it.hidden === true,
        live: Boolean(live),
        dist: +Math.hypot(Number(pl.x) - Number(it.x), Number(pl.z) - Number(it.z)).toFixed(2),
      };
      if (it.kind === "city_pile") piles.push(rec); else cargos.push(rec);
    };
    for (const it of (Array.isArray(l.def?.inter) ? l.def.inter : [])) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    if (l.interById && typeof l.interById.values === "function") for (const it of l.interById.values()) push(it);
    const zonesHere = (Array.isArray(l.def?.zones) ? l.def.zones : [])
      .filter((z) => z && Number.isFinite(Number(z.x0)) && pl.x >= Number(z.x0) && pl.x <= Number(z.x1) && pl.z >= Number(z.z0) && pl.z <= Number(z.z1))
      .map((z) => ({ id: z.id ?? null, kind: z.kind ?? null, parent: z.parent ?? null }));
    const counts = {};
    for (const s of (g?.p?.inv?.slots ?? [])) if (s?.id) counts[s.id] = (counts[s.id] ?? 0) + (Number(s.n) || 0);
    const usablePiles = piles.filter((p) => p.enabled && !p.hidden && !p.empty && (p.left === null || p.left > 0)).sort((a, b) => a.dist - b.dist);
    const usableCargos = cargos.filter((c) => c.enabled && !c.hidden && !c.looted && Boolean(c.cargo)).sort((a, b) => a.dist - b.dist);
    return {
      ok: true, locId: l.def?.id ?? null, playerZones: zonesHere,
      inArmoryRoom: zonesHere.some((z) => z.id === "police_armory"),
      piles: piles.sort((a, b) => a.dist - b.dist), usablePiles,
      cargos: cargos.sort((a, b) => a.dist - b.dist), usableCargos,
      bag: counts,
      bagTotal: Object.values(counts).reduce((n, v) => n + Number(v), 0),
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, piles: [], cargos: [], usablePiles: [], usableCargos: [], playerZones: [], bag: {} }));
}

/** 军械库内真实按 E 搜刮 1 步 city_pile（优先警用军械箱 pile_armory_crate）：核对背包物品增量与 pile left 减量一致。 */
export async function lootArmoryPileOnce(page, { testInfo = null, pileId = null, reason = "ROW-349-armory-loot", timeoutMs = 7_000 } = {}) {
  const snap = await readArmoryLoot(page);
  if (!snap.ok) return { ok: false, stage: "state", reason: snap.reason ?? "armory-loot-unavailable", snap };
  const cand = pileId
    ? (snap.piles ?? []).find((p) => p.id === pileId && !p.empty)
    : ((snap.usablePiles ?? []).find((p) => p.pile === "pile_armory_crate") ?? (snap.usablePiles ?? [])[0]);
  if (!cand) return { ok: false, stage: "inventory", reason: `no-usable-armory-pile(piles=${snap.piles?.length ?? 0})`, snap };
  const target = { id: cand.id, x: cand.x, z: cand.z, y: cand.y, radius: cand.radius, kind: "city_pile", label: cand.label };
  const prep = await prepareCityLootStand(page, target, {
    distance: 1.2, requireMenu: true, timeoutMs: 8_000,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.blocked == null),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) return { ok: false, stage: /no-stand|not-in-reach|tp:|face:/.test(String(prep.reason ?? "")) ? "input" : "state", reason: prep.reason ?? "pile-stand-failed", cand, prep };
  const beforeBag = await inventorySnapshot(page);
  const pileBefore = (snap.piles ?? []).find((p) => p.id === cand.id) ?? cand;
  const leftBefore = Number(pileBefore.left ?? 0);
  const menuInfo = await readLootMenu(page, cand.id).catch(() => null);
  let pressError = null;
  try { await pressInteractE(page, { reason, testInfo }); } catch (e) { pressError = String(e?.message ?? e).slice(0, 140); }
  const t0 = Date.now();
  let actionSeen = null;
  let afterLoot = snap;
  let hit = false;
  while (Date.now() - t0 < timeoutMs) {
    const mask = await readMaskState(page).catch(() => null);
    if (mask?.action && !actionSeen) actionSeen = { kind: mask.action.kind ?? null, label: mask.action.label ?? null, dur: mask.action.dur ?? null, t: mask.action.t ?? null };
    afterLoot = await readArmoryLoot(page);
    const curPile = (afterLoot.piles ?? []).find((p) => p.id === cand.id) ?? null;
    const curLeft = curPile && curPile.left !== null ? Number(curPile.left) : (curPile?.empty ? 0 : null);
    const curTotal = Number(afterLoot.bagTotal ?? 0);
    if (curTotal > Number(beforeBag?.itemCount ?? 0) || (curLeft !== null && curLeft < leftBefore)) { hit = true; break; }
    await page.waitForTimeout(100).catch(() => undefined);
  }
  if (hit) await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.action === null), { timeoutMs: 2_500, pollMs: 100, label: "g6-049-loot-end", log: false }).catch(() => undefined);
  const afterBag = await inventorySnapshot(page);
  const delta = inventoryDelta(beforeBag, afterBag) ?? { itemDelta: 0, addedUnits: 0, addedIds: [], countDeltas: {} };
  const pileAfter = (afterLoot.piles ?? []).find((p) => p.id === cand.id) ?? null;
  const leftAfter = pileAfter && pileAfter.left !== null ? Number(pileAfter.left) : (pileAfter?.empty ? 0 : null);
  const revealed = leftAfter === null ? null : leftBefore - leftAfter;
  const bagDelta = Number(afterBag?.itemCount ?? 0) - Number(beforeBag?.itemCount ?? 0);
  const ok = Boolean(hit && bagDelta > 0 && revealed !== null && revealed > 0 && bagDelta === revealed);
  return {
    ok, stage: ok ? "looted" : (pressError ? "input" : "result"),
    reason: ok ? null : (pressError ?? `mismatch(bagDelta=${bagDelta},revealed=${revealed},hit=${hit})`),
    pileId: cand.id, pileKind: cand.pile,
    before: { bagTotal: beforeBag?.itemCount ?? null, counts: beforeBag?.counts ?? {}, left: leftBefore, zone: snap.playerZones ?? [] },
    after: { bagTotal: afterBag?.itemCount ?? null, counts: afterBag?.counts ?? {}, left: leftAfter, zone: afterLoot.playerZones ?? [] },
    bagDelta, revealed, countDeltas: delta.countDeltas, addedIds: delta.addedIds,
    actionSeen, pressError,
    menu: menuInfo ? { title: menuInfo.title ?? "", options: (menuInfo.options ?? []).map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null })) } : null,
    prep: { stand: prep.stand, target },
  };
}

/** 军械库内真实拿起可搬大货箱（city_cargo cargo_equip_case）→ 随角色真实移动 → 记录仍手持/数量守恒 → 反引号放下核对地面件数。 */
export async function carryArmoryCargo(page, { testInfo = null, reason = "ROW-349-armory-cargo", moveMs = 650, hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const snap = await readArmoryLoot(page);
  if (!snap.ok) return { ok: false, stage: "state", reason: snap.reason ?? "armory-loot-unavailable", snap };
  const target = (snap.usableCargos ?? [])[0] ?? null;
  if (!target) return { ok: false, stage: "inventory", reason: `no-usable-armory-cargo(cargos=${snap.cargos?.length ?? 0})`, snap };
  const prep = await prepareCityLootStand(page, {
    id: target.id, x: target.x, z: target.z, y: target.y, radius: target.radius, kind: "city_cargo", label: target.label,
  }, { distance: 1.3, requireMenu: true, timeoutMs: 8_000, menuPredicate: (m) => (m?.options ?? []).length > 0 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!prep.ok) return { ok: false, stage: /no-stand|not-in-reach|tp:|face:/.test(String(prep.reason ?? "")) ? "input" : "state", reason: prep.reason ?? "cargo-stand-failed", target, prep };
  const pick = await pickupCargoForCarry(page, { testInfo, waitTimeoutMs: 4_000, maxTries: 4 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!pick.ok) return { ok: false, stage: "state", reason: pick.reason ?? "cargo-pickup-failed", target, prep, pick };
  const cargoId = String(pick.cargoId ?? "");
  const afterPick = await readMaskState(page).catch(() => null);
  const posOf = () => page.evaluate(() => {
    const p = window.__game?.loc?.player;
    return p ? { x: +Number(p.x).toFixed(2), y: +Number(p.y).toFixed(2), z: +Number(p.z).toFixed(2) } : null;
  }).catch(() => null);
  const pos0 = await posOf();
  // 真实多方向按 W 移动（至少 0.2m），期间保持手持货物
  const tries = [];
  let movedOk = false;
  let pos1 = pos0;
  for (const deg of [0, 90, 180, 270, 45, -45, 135, -135]) {
    await page.evaluate((d) => {
      const pl = window.__game?.loc?.player;
      const v = window.__view;
      const yaw = Number(pl?.yaw ?? 0) + (d * Math.PI) / 180;
      if (v && "yaw" in v) v.yaw = yaw;
      if (pl) pl.yaw = yaw;
    }, deg).catch(() => undefined);
    await page.waitForTimeout(140).catch(() => undefined);
    const a = await posOf();
    try {
      await act(page, async () => {
        await page.keyboard.down("w").catch(() => undefined);
        try { await page.waitForTimeout(moveMs); } finally { await page.keyboard.up("w").catch(() => undefined); }
      }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason: `${reason}-move-${deg}` });
    } catch (err) { tries.push({ deg, ok: false, reason: String(err?.message ?? err).slice(0, 100) }); continue; }
    await page.waitForTimeout(140).catch(() => undefined);
    const b = await posOf();
    const moved = a && b ? +Math.hypot(b.x - a.x, b.z - a.z).toFixed(2) : 0;
    const maskNow = await readMaskState(page).catch(() => null);
    tries.push({ deg, moved, cargo: maskNow?.cargo ?? null });
    pos1 = b;
    if (moved > 0.2 && String(maskNow?.cargo ?? "") === cargoId) { movedOk = true; break; }
  }
  const afterMove = await readMaskState(page).catch(() => null);
  const groundBeforeDrop = await countGroundCargo(page, cargoId);
  const holdConserved = String(afterMove?.cargo ?? "") === cargoId;
  await callHook("onHeld", { cargoId, afterMove, pos0, pos1, movedOk, holdConserved });
  let drop = null;
  if (holdConserved) {
    drop = await dropHeldCargoByBackquote(page, { cargoId, expectedGround: Number(groundBeforeDrop) + 1, testInfo, reason: `${reason}-drop` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  }
  const afterDrop = await readMaskState(page).catch(() => null);
  const groundAfter = await countGroundCargo(page, cargoId);
  const armoryAfter = await readArmoryLoot(page);
  const targetAfter = (armoryAfter.cargos ?? []).find((c) => c.id === target.id) ?? null;
  const held = String(afterDrop?.cargo ?? "") === cargoId ? 1 : 0;
  await callHook("onDropped", { cargoId, drop, afterDrop, groundAfter, targetAfter, held });
  const conserved = Boolean(holdConserved && movedOk && drop?.ok && Number(groundAfter) === Number(groundBeforeDrop) + 1
    && held === 0 && (targetAfter ? targetAfter.looted === true : true));
  return {
    ok: conserved,
    stage: conserved ? "conserved" : (pick.ok ? "check" : "pickup"),
    reason: conserved ? null : (drop?.reason ?? pick.reason ?? "cargo-conservation-failed"),
    cargoId, target, prep: { stand: prep.stand, target }, pick,
    pickedState: { cargo: afterPick?.cargo ?? null },
    pos: { before: pos0, afterMove: pos1, moved: pos0 && pos1 ? +Math.hypot(pos1.x - pos0.x, pos1.z - pos0.z).toFixed(2) : null },
    tries, movedOk,
    holdCheck: { cargoAfterMove: afterMove?.cargo ?? null, stillHeld: holdConserved, groundBeforeDrop },
    drop, afterDrop: { cargo: afterDrop?.cargo ?? null, ground: groundAfter },
    targetAfter: targetAfter ? { id: targetAfter.id, looted: targetAfter.looted, cargo: targetAfter.cargo, left: targetAfter.left } : null,
    conserved,
    totalBefore: Number(holdConserved ? 1 : 0) + Number(groundBeforeDrop || 0),
    totalAfter: held + Number(groundAfter || 0),
  };
}

export default {
  readVaultState, isHeistFreshIdle, isVaultFreshIdle, readVaultMenu, prepareBankSite, analyzeVaultMenu,
  attemptHeistPlace, attemptBankDrill, waitBankOuterOpen, useGoldCard, ensureItemCountExact,
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, ARMORY_DOOR,
  probeGoldMissingCard, readArmoryLoot, lootArmoryPileOnce, carryArmoryCargo,
};
