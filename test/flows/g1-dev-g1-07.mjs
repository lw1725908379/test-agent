/**
 * DEV-G1-07 / ROW-242 专属：非致命自伤 HP、受击 vignette、药品回血。
 *
 * 产品事实（`redname@47d35716ec`）：
 *   - GM `selfDamage({amount})` 联机走 scene.sim.apply（`gm.mjs`）。
 *   - 受击 HUD：`[data-rn-component="hurt-vignette"]`（`combat.mjs` hud.hurtVignette）。
 *   - 药品 `applyMed`（`combat.ts:1800`）；口袋快捷键 quick1..4 = Digit3–6。
 *   - 用药期间 `action.kind=heal`，收枪且 fireBlock=busy。
 */
import { pollUntil } from "./poll.mjs";
import { readCombatState } from "./combat.mjs";
import { gmGiveItemsWithClaim, gmRemoveItem } from "./gm.mjs";

export const MED_ID = "painkiller";
/** 基础一格腰包：产品 `pocketIn`/`ctl.quick` 要求已装备腰带且药品在口袋内（背包主格里的药按 3–6/F 不会触发）。 */
export const MED_BELT_ID = "belt_1";

export function countItem(state, id) {
  return Number(state?.bag?.[id] ?? 0);
}

export async function waitHpChanged(page, prevHp, { dir = "down", timeoutMs = 5_000 } = {}) {
  return pollUntil(
    () => readCombatState(page),
    (s) => {
      if (!s?.ok || s.player?.hp == null || prevHp == null) return false;
      return dir === "down" ? s.player.hp < prevHp : s.player.hp > prevHp;
    },
    { label: `hp-${dir}`, timeoutMs, pollMs: 80 },
  );
}

export function hurtVisible(state) {
  const h = state?.hud?.hurtVignette;
  return Boolean(h?.present) && h.hidden !== true;
}

const readMedSnap = (page) => page.evaluate(() => {
  const g = window.__game;
  const p = g?.p;
  const inv = p?.inv;
  const slots = (inv?.slots ?? []).map((s, i) => (s ? { i, id: s.id, n: Number(s.n) || 0 } : null)).filter(Boolean);
  return {
    locId: g?.loc?.def?.id ?? null,
    identity: p?.identity ?? null,
    belt: p?.equip?.belt?.id ?? null,
    slots,
    total: inv?.slots?.length ?? 0,
  };
}).catch(() => null);

/**
 * setup：让药品真正能通过产品口袋快捷使用（3–6 / F）。
 * 产品事实（`core/systems/quickbar.ts:36-58`、`controls.ts:347-365`、`render/input.ts:1207-1219`）：
 *   - `ctl.quick` / `heal` 只吃已装备腰带的口袋槽；未装备腰带时 quick1..4 全部是“快捷栏为空”，
 *     背包主格里的止痛片不会触发 `heal` 动作。
 *   - `player.moveEquipment`/`player.pocketIn` 是产品背包命令（等同界面拖拽），不是 GM 物品制造；
 *     GM 只负责在账号无腰包/无药时补齐前置，用后由 `cleanupMedProvision` + `restoreBagItems` 回收。
 * 返回 { ok, medId, beltId, pocketIndex, reentered, give }；若 give 走了 pending 签收（reentered=true），
 * 调用方需重新 ensureCriminal / 发枪 / 取指针锁（离场重进会丢 GM 发放的装备与焦点）。
 */
export async function ensureMedInPocket(page, { beltId = MED_BELT_ID, medId = MED_ID, timeoutMs = 100_000 } = {}) {
  let snap = await readMedSnap(page);
  if (!snap) return { ok: false, reason: "state-unavailable" };
  const pocketOf = (s) => (s.belt ? s.slots.find((x) => x.i === s.total - 1)?.id ?? null : null);
  if (snap.belt === beltId && pocketOf(snap) === medId) {
    return { ok: true, already: true, reentered: false, beltId, medId, pocketIndex: snap.total - 1, give: null };
  }
  const missing = [];
  if (snap.belt !== beltId && !snap.slots.some((s) => s.id === beltId)) missing.push(beltId);
  if (!snap.slots.some((s) => s.id === medId)) missing.push(medId);
  let give = null;
  let reentered = false;
  if (missing.length) {
    give = await gmGiveItemsWithClaim(page, missing, { countEach: 1, timeoutMs })
      .catch((e) => ({ ok: false, phase: "error", reason: String(e?.message ?? e) }));
    reentered = Boolean(give?.ok && give.phase && give.phase !== "direct");
    if (!give?.ok) return { ok: false, reason: `give:${give?.reason ?? give?.phase ?? "failed"}`, give, reentered };
    snap = await readMedSnap(page);
    if (!snap) return { ok: false, reason: "state-after-give", give, reentered };
  }
  if (snap.belt !== beltId) {
    const beltStack = snap.slots.find((s) => s.id === beltId);
    if (!beltStack) return { ok: false, reason: "belt-missing-after-give", give, reentered };
    const eqRes = await page.evaluate(({ index }) => {
      const g = window.__game;
      const slots = g?.p?.inv?.slots ?? [];
      const stack = slots[index];
      if (!stack) return { ok: false, reason: "no-stack-at-index" };
      const expected = { ...stack, n: Number(stack.n ?? 1) };
      let err = null;
      try { err = g.act("player.moveEquipment", { slot: "belt", index, equip: true, expected }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 120) }; }
      return { ok: err == null, error: err == null ? null : String(err), index };
    }, { index: beltStack.i }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    if (!eqRes.ok) return { ok: false, reason: `equip-belt:${eqRes.error ?? eqRes.reason}`, give, reentered, eqRes };
    const beltWait = await pollUntil(() => readMedSnap(page), (s) => s?.belt === beltId, { label: "belt-equipped", timeoutMs: 8_000, pollMs: 150 });
    if (!beltWait.ok) return { ok: false, reason: "belt-not-equipped", give, reentered };
    snap = await readMedSnap(page);
  }
  if (!snap) return { ok: false, reason: "state-after-belt", give, reentered };
  const pocketIdx = snap.total - 1;
  if (snap.slots.find((s) => s.i === pocketIdx)?.id !== medId) {
    const medStack = snap.slots.find((s) => s.id === medId && s.i !== pocketIdx);
    if (!medStack) return { ok: false, reason: "med-missing-after-belt", give, reentered, snap };
    const pin = await page.evaluate(({ index }) => {
      const g = window.__game;
      const slots = g?.p?.inv?.slots ?? [];
      const stack = slots[index];
      if (!stack) return { ok: false, reason: "no-stack-at-index" };
      const expected = { ...stack, n: Number(stack.n ?? 1) };
      let err = null;
      try { err = g.act("player.pocketIn", { slot: index, pocket: 0, expected }); } catch (e) { return { ok: false, reason: String(e?.message ?? e).slice(0, 120) }; }
      return { ok: err == null, error: err == null ? null : String(err), index };
    }, { index: medStack.i }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    if (!pin.ok) return { ok: false, reason: `pocket-in:${pin.error ?? pin.reason}`, give, reentered, pin };
    const pWait = await pollUntil(() => readMedSnap(page), (s) => {
      if (!s?.belt) return false;
      return s.slots.find((x) => x.i === s.total - 1)?.id === medId;
    }, { label: "med-in-pocket", timeoutMs: 8_000, pollMs: 150 });
    if (!pWait.ok) return { ok: false, reason: "med-not-in-pocket", give, reentered };
  }
  snap = await readMedSnap(page);
  return { ok: true, already: false, reentered, give, beltId, medId, pocketIndex: snap ? snap.total - 1 : null, snap };
}

/** 回收测试发放的腰包与药品（GM 物品归还基线；调用方随后 restoreBagItems 兜底个人原有数量）。 */
export async function cleanupMedProvision(page, { beltId = MED_BELT_ID, medId = MED_ID } = {}) {
  const actions = [];
  const snap = await readMedSnap(page);
  const state = await readCombatState(page);
  if (snap?.belt === beltId || (state?.bag?.[beltId] ?? 0) > 0) {
    const rmBelt = await gmRemoveItem(page, { itemId: beltId, all: true, includeEquip: true })
      .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    actions.push({ action: `gm.removeItem(${beltId},all,includeEquip)`, ok: rmBelt?.ok === true, error: rmBelt?.error ?? null });
  }
  if ((state?.bag?.[medId] ?? 0) > 0) {
    const rmMed = await gmRemoveItem(page, { itemId: medId, all: true })
      .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    actions.push({ action: `gm.removeItem(${medId},all)`, ok: rmMed?.ok === true, error: rmMed?.error ?? null });
  }
  return { ok: actions.every((a) => a.ok), actions };
}
