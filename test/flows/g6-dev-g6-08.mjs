/**
 * g6-dev-g6-08（ROW-348）专属 flow：黄金库金条托盘搜刮（揭示/入包守恒）、未开外库时黄金库只读尝试；
 * 再导出 g6-dev-g6-07 银行/黄金库能力（readVaultState/readVaultMenu/prepareBankSite/attemptBankDrill/waitBankOuterOpen/useGoldCard/analyzeVaultMenu）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 黄金内库 `bank_gold_room`（z 699.92–708.92）经 `gold_vault_door`（lock vault_gold）与 `bank_vault_room` 相连，后者经 `bank_vault_door`
 *   （lock vault_bank）与银行大厅相连；外库未开时 `heist_gold`(x=314.13,z=709.77,zone bank_vault_room) 在锁闭房间内步行不可达。
 * - 黄金库奖励为 `city_pile` 金条托盘：`miami-gameplay.gen.json` `b83_bankgold_g1..g7`（zone bank_gold_room，data.pile=bank_gold_4，
 *   blueprintId=bp_pile_bank_gold，data.left=3）；`core/data/heists.ts:283-305,351` PILES.bank_gold_4 固定 3 步×1 `gold_bar`、PILE_STEP_SEC=0.75；
 *   `shared/dictionaries/loot-blueprints.json` bp_pile_bank_gold yield pileId=bank_gold_4/demoGiveItem=gold_bar。
 * - 交互：`core/systems/city/heists.ts:940-1045 registerInteraction("city_pile")`：menu title=label、option 默认 id text「拿取」，
 *   blocked=pileBlocked（非 criminal→becomeCriminal；empty/冷却→empty；红名可用为 undefined）；duration=PILE_STEP_SEC；
 *   done→deliverNonStudioPile→BANK_FIXED_PILES(bank_gold_4)→givePileItem(gold_bar)→giveCityLootNoDrop 直接入包（容量不足不扣 left/不发奖）→
 *   state.piles[id]/data.left 递减；left=0 置 empty 并写 10h 冷却（trackPile）。
 * - 菜单只读 oracle：`test/flows/multi-option.mjs:58-87 readMenuModel(page,id,{atTarget:true})` 调 `loc.menuOf(at,it)`；
 *   未开外库/缺卡时 `heists.ts:242-262` 返回 blocked（缺 idcard_bank→itemRequired+missingTool；needs 门未开→「需要先攻破外层金库」）。
 *
 * 只读状态 + 真实输入（guard.act / pressInteractE）；站位走 prepareCityLootStand 动态计算，不写死坐标；不 TP 穿锁门。
 */
import { pollUntil } from "./poll.mjs";
import { prepareCityLootStand, pressInteractE, readLootMenu } from "./loot-interact.mjs";
import { readMaskState } from "./mask.mjs";
import { readInvCount } from "./loot-state.mjs";
import {
  readVaultState, isVaultFreshIdle, readVaultMenu, prepareBankSite,
  attemptBankDrill, observeLeaveAndReturn, waitBankOuterOpen, useGoldCard,
  analyzeVaultMenu, BANK_SITE, GOLD_SITE, BANK_DOOR, GOLD_DOOR,
} from "./g6-dev-g6-07.mjs";
import { faceTarget } from "./stand.mjs";
import { act } from "./guard.mjs";

export {
  readVaultState, isVaultFreshIdle, readVaultMenu, prepareBankSite,
  attemptBankDrill, observeLeaveAndReturn, waitBankOuterOpen, useGoldCard,
  analyzeVaultMenu, BANK_SITE, GOLD_SITE, BANK_DOOR, GOLD_DOOR,
};

/** 枚举黄金内库的金条托盘（kind=city_pile zone=bank_gold_room / pile=bank_gold_4 / blueprintId=bp_pile_bank_gold）。 */
export async function readGoldRoomPiles(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene", piles: [], usable: [], totalLeft: 0 };
    const seen = new Set();
    const list = [];
    const push = (base) => {
      if (!base || !base.id || seen.has(base.id)) return;
      seen.add(base.id);
      if (base.kind !== "city_pile") return;
      const live = typeof l.getInter === "function" ? l.getInter(base.id) : null;
      const it = live ?? base;
      const d = it.data ?? base.data ?? {};
      const isGoldPile = it.zone === "bank_gold_room" || d.pile === "bank_gold_4" || d.blueprintId === "bp_pile_bank_gold";
      if (!isGoldPile) return;
      const gy = l.grid?.groundAt ? l.grid.groundAt(it.x, it.z) : null;
      const y = Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(gy)) ? Number(gy) : Number(it.yOffset ?? 0.2));
      list.push({
        id: String(it.id), label: it.label ?? null, zone: it.zone ?? null,
        x: Number(it.x), z: Number(it.z), y,
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 1.6,
        blueprintId: d.blueprintId ?? null, pile: d.pile ?? null,
        left: Number.isFinite(Number(d.left)) ? Number(d.left) : null,
        empty: d.empty === true, looted: d.looted === true,
        enabled: it.enabled !== false, hidden: it.hidden === true,
        live: Boolean(live),
        dist: +Math.hypot(Number(pl.x) - Number(it.x), Number(pl.z) - Number(it.z)).toFixed(2),
      });
    };
    for (const it of (Array.isArray(l.def?.inter) ? l.def.inter : [])) push(it);
    for (const it of (Array.isArray(l.inter) ? l.inter : [])) push(it);
    if (l.interById && typeof l.interById.values === "function") for (const it of l.interById.values()) push(it);
    const usable = list.filter((p) => p.enabled !== false && p.hidden !== true && p.empty !== true && p.looted !== true && (p.left === null || p.left > 0))
      .sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999));
    const totalLeft = list.reduce((n, p) => n + (p.empty ? 0 : Number(p.left ?? 0)), 0);
    const zonesHere = (Array.isArray(l.def?.zones) ? l.def.zones : [])
      .filter((z) => z && Number.isFinite(Number(z.x0)) && pl.x >= Number(z.x0) && pl.x <= Number(z.x1) && pl.z >= Number(z.z0) && pl.z <= Number(z.z1))
      .map((z) => ({ id: z.id ?? null, kind: z.kind ?? null, parent: z.parent ?? null }));
    return {
      ok: true, locId: l.def?.id ?? null,
      playerZone: zonesHere.some((z) => z.id === "bank_gold_room") ? "bank_gold_room" : (zonesHere[0]?.id ?? null),
      playerZones: zonesHere,
      piles: list.sort((a, b) => (a.dist ?? 999) - (b.dist ?? 999)), usable, totalLeft,
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, piles: [], usable: [], totalLeft: 0 }));
}

/** 站到指定（或最近可用）金条托盘前并等「拿取」菜单可用。 */
export async function prepareGoldPileStand(page, { pileId = null, distance = 1.2, timeoutMs = 8_000 } = {}) {
  const snap = await readGoldRoomPiles(page);
  if (!snap.ok) return { ok: false, stage: "state", reason: snap.reason ?? "piles-unavailable", snap };
  const pile = pileId ? (snap.piles ?? []).find((p) => p.id === pileId) : (snap.usable ?? [])[0];
  if (!pile) return { ok: false, stage: "inventory", reason: `no-usable-gold-pile(total=${snap.usable?.length ?? 0})`, snap };
  if (pile.empty === true || (pile.left !== null && pile.left <= 0)) return { ok: false, stage: "inventory", reason: `pile-empty:${pile.id}(left=${pile.left})`, pile, snap };
  const target = { id: pile.id, x: pile.x, z: pile.z, y: pile.y, radius: pile.radius, kind: "city_pile", label: pile.label };
  const prep = await prepareCityLootStand(page, target, {
    distance, requireMenu: true, timeoutMs,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.blocked == null),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  return {
    ok: Boolean(prep.ok),
    stage: prep.ok ? "ready" : (/no-stand|not-in-reach|tp:|face:/.test(String(prep.reason ?? "")) ? "input" : "state"),
    reason: prep.ok ? null : (prep.reason ?? "pile-stand-failed"),
    pile, target, prep, stand: prep.stand ?? null, menu: prep.menu ?? null, snap,
  };
}

/** 读当前背包 gold_bar 与黄金托盘总剩余（一屏快照）。 */
export async function readGoldLootSnapshot(page) {
  const [inv, piles] = await Promise.all([
    readInvCount(page, "gold_bar"),
    readGoldRoomPiles(page),
  ]);
  return {
    ok: Boolean(piles?.ok && inv !== null),
    goldBar: inv === null ? null : Number(inv),
    totalLeft: piles?.ok ? Number(piles.totalLeft ?? 0) : null,
    piles: piles?.piles ?? [], usable: piles?.usable ?? [],
    playerZone: piles?.playerZone ?? null,
    locId: piles?.locId ?? null,
  };
}

/**
 * 在黄金库金条托盘前按 E 搜刮一步：
 * 记录背包 gold_bar 与托盘 data.left/empty 前后，轮询真实动作结束与入包/递减，返回揭示数（left diff）与入包数（gold_bar diff）。
 */
export async function lootGoldPileOnce(page, { testInfo = null, pileId = null, reason = "ROW-348-gold-loot", timeoutMs = 7_000 } = {}) {
  const prep = await prepareGoldPileStand(page, { pileId });
  if (!prep.ok) return { ok: false, stage: prep.stage, reason: prep.reason, prep };
  const targetPile = prep.pile;
  const beforeSnap = await readGoldLootSnapshot(page);
  const pileBefore = (beforeSnap.piles ?? []).find((p) => p.id === targetPile.id) ?? targetPile;
  const goldBefore = Number(beforeSnap.goldBar ?? 0);
  const leftBefore = Number(pileBefore.left ?? 0);
  const menuInfo = await readLootMenu(page, targetPile.id).catch(() => null);
  let pressError = null;
  try {
    await pressInteractE(page, { reason, testInfo });
  } catch (e) {
    pressError = String(e?.message ?? e).slice(0, 160);
  }
  const t0 = Date.now();
  let actionSeen = null;
  let afterSnap = beforeSnap;
  let hit = false;
  while (Date.now() - t0 < timeoutMs) {
    const mask = await readMaskState(page).catch(() => null);
    if (mask?.action && !actionSeen) actionSeen = { kind: mask.action.kind ?? null, label: mask.action.label ?? null, dur: mask.action.dur ?? null, t: mask.action.t ?? null };
    afterSnap = await readGoldLootSnapshot(page);
    const curPile = (afterSnap.piles ?? []).find((p) => p.id === targetPile.id) ?? null;
    const curLeft = curPile ? Number(curPile.left ?? 0) : null;
    const curGold = Number(afterSnap.goldBar ?? 0);
    if (curGold >= goldBefore + 1 || (curLeft !== null && curLeft <= leftBefore - 1)) { hit = true; break; }
    await page.waitForTimeout(100).catch(() => undefined);
  }
  // 等动作结束（若有 collect 动作）
  if (hit) await pollUntil(() => readMaskState(page), (s) => Boolean(s && s.action === null), { timeoutMs: 2_500, pollMs: 100, label: "g6-048-loot-action-end", log: false }).catch(() => undefined);
  const finalSnap = afterSnap ?? (await readGoldLootSnapshot(page));
  const afterPile = (finalSnap.piles ?? []).find((p) => p.id === targetPile.id) ?? null;
  const leftAfter = afterPile && afterPile.left !== null ? Number(afterPile.left) : (afterPile?.empty ? 0 : null);
  const goldAfter = Number(finalSnap.goldBar ?? 0);
  const bagDelta = goldAfter - goldBefore;
  const revealed = leftAfter === null ? null : leftBefore - leftAfter;
  const ok = Boolean(hit && bagDelta > 0 && revealed !== null && revealed > 0 && bagDelta === revealed);
  return {
    ok,
    stage: ok ? "looted" : (pressError ? "input" : "result"),
    reason: ok ? null : (pressError ?? `mismatch(bagDelta=${bagDelta},revealed=${revealed},hit=${hit},pile=${afterPile?.id ?? targetPile.id})`),
    pileId: targetPile.id,
    before: { goldBar: goldBefore, left: leftBefore, empty: pileBefore.empty === true, zone: beforeSnap.playerZone, totalLeft: beforeSnap.totalLeft },
    after: { goldBar: goldAfter, left: leftAfter, empty: afterPile?.empty === true, zone: finalSnap.playerZone, totalLeft: finalSnap.totalLeft },
    bagDelta, revealed, actionSeen,
    menu: menuInfo ? { title: menuInfo.title ?? "", options: (menuInfo.options ?? []).map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null })) } : null,
    prep: { stand: prep.stand, target: prep.target },
    item: "gold_bar",
  };
}

/**
 * 0417：外库尚未开启时尝试黄金库（不 TP 穿锁门）：
 *   1) 读黄金库交互点权威菜单 oracle（atTarget:true）——持 idcard_bank 时 blocked=需要先攻破外层金库，缺卡时 blocked=缺少道具；
 *   2) 站到银行外库门/案点合法近位（银行大厅），朝黄金库方向真实按 W 靠近锁库门，记录是否被挡（zone 仍为 bank、未进 bank_vault_room）；
 *   3) 读外库/黄金库阶段与门锁，确认 bank/gold 仍 idle、bank_vault_door 仍 locked。
 * 返回结构化观察；不消耗道具、不发 E（避免误触银行终端开始钻机）。
 */
export async function probeGoldBeforeOuter(page, { testInfo = null, reason = "ROW-348-gold-before-outer", hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const stateBefore = await readVaultState(page);
  const menu = await readVaultMenu(page, GOLD_SITE, { atTarget: true });
  const analysis = analyzeVaultMenu(menu);
  const stand = await prepareBankSite(page, BANK_SITE, {
    menuPredicate: (m) => (m?.options ?? []).length > 0, distance: 1.2, timeoutMs: 8_000,
  });
  if (stand.ok) await callHook("onReady", { stand, stateBefore, menu, analysis });
  let approach = { ok: false, skipped: true };
  if (stand.ok) {
    const gold = stateBefore?.sites?.gold ?? stand.target;
    try {
      await faceTarget(page, { x: Number(gold.x), z: Number(gold.z) }, { tolerance: 0.2, maxRounds: 2 }).catch(() => null);
      const before = await readVaultState(page);
      await act(page, async () => {
        await page.keyboard.down("w").catch(() => undefined);
        try { await page.waitForTimeout(700); } finally { await page.keyboard.up("w").catch(() => undefined); }
      }, { allowPromptMenu: true, aliveProbe: false, testInfo, reason: `${reason}-walk-forward` }).catch(() => null);
      const after = await readVaultState(page);
      const pos0 = before?.player ?? null;
      const pos1 = after?.player ?? null;
      approach = {
        ok: Boolean(before?.ok && after?.ok),
        moved: pos0 && pos1 ? +Math.hypot(Number(pos1.x) - Number(pos0.x), Number(pos1.z) - Number(pos0.z)).toFixed(2) : null,
        beforeZone: (pos0?.zones ?? []).map((z) => z.id).join("/") || pos0?.zone?.id || null,
        afterZone: (pos1?.zones ?? []).map((z) => z.id).join("/") || pos1?.zone?.id || null,
        beforeDistGold: before?.sites?.gold?.dist ?? null, afterDistGold: after?.sites?.gold?.dist ?? null,
        enteredVaultRoom: (pos1?.zones ?? []).some((z) => z.id === "bank_vault_room"),
        action: after?.action ?? null,
        toasts: after?.toasts ?? [],
      };
    } catch (e) {
      approach = { ok: false, reason: String(e?.message ?? e).slice(0, 140) };
    }
  }
  const stateAfter = await readVaultState(page);
  return {
    ok: Boolean(menu.ok && stand.ok && stateBefore?.ok && stateAfter?.ok),
    stage: !menu.ok ? "oracle-invalid" : (!stand.ok ? "stand" : "observed"),
    reason: !menu.ok ? (menu.reason ?? "menu-null") : (!stand.ok ? (stand.reason ?? "stand-failed") : null),
    menu, analysis, stand, approach, stateBefore, stateAfter,
  };
}

export default {
  readGoldRoomPiles, prepareGoldPileStand, readGoldLootSnapshot, lootGoldPileOnce, probeGoldBeforeOuter,
  readVaultState, isVaultFreshIdle, readVaultMenu, prepareBankSite,
  attemptBankDrill, observeLeaveAndReturn, waitBankOuterOpen, useGoldCard,
  analyzeVaultMenu, BANK_SITE, GOLD_SITE, BANK_DOOR, GOLD_DOOR,
};
