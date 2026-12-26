/**
 * g6-dev-g6-07（ROW-347）专属 flow：银行外库/黄金库阶段读取、菜单 oracle、架设钻机、离开返回观察、等待外库完成、黄金库身份卡开启。
 * 同时作为 G6-08 的银行/黄金库共享底层。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 交互点：`miami-gameplay.gen.json` `heist_bank`(x=312.38,z=720.11,zone bank,label 银行金库,kind city_heist,data.heist=bank)；
 *   `heist_gold`(x=314.13,z=709.77,zone bank_vault_room,label 黄金金库,data.heist=gold)；门 `bank_vault_door`(lock vault_bank,zone bank_vault_room)
 *   与 `gold_vault_door`(lock vault_gold,zone bank_gold_room)；外库门未开时黄金库终端在锁闭房间内步行不可达。
 * - 规则：`shared/dictionaries/heist-event-rules.json` bank_vault：outer requiredTool=drill castSec=5 attemptSec=120；inner requiredTool=idcard_bank
 *   castSec=3 attemptSec=0 requiresOuterOpen=true lockWithOuter=true；`core/data/heists.ts:114-170 HEISTS` bank.door=bank_vault_door、
 *   gold.door=gold_vault_door、gold.needs=bank_vault_door；globals heistCooldownH=10（小时）、buildingReset.bankSec=240。
 * - 菜单/阻挡：`core/systems/city/heists.ts:242-262 criminalOptions`：非红名→blocked；phase=attempt→wait/blocked「进行中，剩余 N 秒」；
 *   phase=open→wait/blocked alreadyBreached；cooldown→place/blocked HEIST_COOLDOWN_TEXT；缺道具→place/blocked=itemRequired(name)+missingTool=true；
 *   `def.needs && !door.unlocked`→place/blocked「需要先攻破外层金库」；phase=idle 且可放置→place 无 blocked。
 * - 放置/计时/完成：`heists.ts:268-315 place`（校验 phase/冷却/needs/道具，takeItem 消耗 1，phase=attempt left=attemptSec）；
 *   `:740-770 tickHeists`（无人值守按 dt 递减 data.left）；`:320-360 complete`（openDoor(door,hold=true,stuckOpen)、phase=open、写 10h 冷却、markBuildingAlarm）；
 *   `:431-453` vaultGeometry/门区；`core/systems/city/buildingReset.ts:617-665 restore` 对大劫案楼（含 bank）普通楼栋重置跳过 city_heist 机关，
 *   因此 bank/gold 的 open/冷却只能靠离城清缴（`grandHeist/lifecycle.ts:298 abortUnclaimedHeistsOnLeave` → `heists.ts:789-830 abortRegionHeists`
 *   在房间关闭/单机离城时清缴）或周期重置，不可 GM 复位、也不能靠 240s 楼栋重置恢复 → 本 flow 只读判定 fresh，不盲目等待。
 * - 门本体：`core/systems/drops.ts:618,656-657` vault_bank/vault_gold 在 HEIST_LOCK_TOOLS 中，door 交互直接返回 null（无普通开锁菜单）。
 * - 菜单只读 oracle：`test/flows/multi-option.mjs:58-87 readMenuModel(page,id,{atTarget:true})` 调 `loc.menuOf(at,it)`，用于未开外库时读
 *   heist_gold 的权威 blocked，不 TP 穿锁门。
 *
 * 输入：真实按 E 走 guard.act（pressInteractE）；站位走 prepareCityLootStand（动态 computeStand+tpToPoint+朝向），不写死坐标。
 */
import { pollUntil } from "./poll.mjs";
import {
  listCityLootTargets, readCityLootTarget, prepareCityLootStand, pressInteractE, tpAwayFromTarget,
} from "./loot-interact.mjs";
import { readMenuModel } from "./multi-option.mjs";
import { readMaskState } from "./mask.mjs";
import { readInvCount } from "./loot-state.mjs";
import { gmEnsureItemCount, gmRemoveItem } from "./gm.mjs";

export const BANK_SITE = "heist_bank";
export const GOLD_SITE = "heist_gold";
export const ARMORY_SITE = "heist_armory";
export const EGG_SITE = "heist_egg";
export const BULETTI_SITE = "heist_buletti";
export const BANK_DOOR = "bank_vault_door";
export const GOLD_DOOR = "gold_vault_door";
export const ARMORY_DOOR = "armory_door";
export const HEIST_SITE_KEYS = Object.freeze({
  heist_bank: "bank", heist_gold: "gold", heist_armory: "armory", heist_egg: "egg", heist_buletti: "buletti",
});
export const HEIST_TOOLS = Object.freeze({
  heist_bank: "drill", heist_gold: "idcard_bank", heist_armory: "idcard_armory", heist_egg: "glasscutter", heist_buletti: "jammer",
});
export function heistSiteKey(siteId) {
  return HEIST_SITE_KEYS[siteId] ?? (siteId === "bank" || siteId === "gold" || siteId === "armory" || siteId === "egg" || siteId === "buletti" ? siteId : null);
}
export function heistSiteIdOf(key) {
  if (key === "bank") return BANK_SITE;
  if (key === "gold") return GOLD_SITE;
  if (key === "armory") return ARMORY_SITE;
  if (key === "egg") return EGG_SITE;
  if (key === "buletti") return BULETTI_SITE;
  return null;
}

/** 只读银行/黄金库综合状态（交互点阶段/门/玩家/库存/冷却/动作/提示）。 */
export async function readVaultState(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const pl = l?.player ?? null;
    if (!l || !pl) return { ok: false, reason: "no-scene", locId: null, sites: {}, doors: {}, inv: {} };
    const def = l.def ?? {};
    const liveOf = (id) => { try { return l.getInter?.(id) ?? null; } catch { return null; } };
    const defOf = (id) => (Array.isArray(def.inter) ? def.inter : []).find((x) => x && x.id === id) ?? null;
    const siteOf = (id) => {
      const live = liveOf(id);
      const base = live ?? defOf(id);
      if (!base) return { ok: false, id };
      const d = base.data ?? {};
      let radius = null;
      try { const r = l.defaultInteractRadius ? l.defaultInteractRadius(base) : null; if (Number.isFinite(r) && r > 0) radius = r; } catch { radius = null; }
      if (radius === null && Number.isFinite(Number(base.radius))) radius = Number(base.radius);
      if (radius === null) radius = 1.6;
      const gy = l.grid?.groundAt ? l.grid.groundAt(base.x, base.z) : null;
      return {
        ok: true, id, kind: base.kind ?? null, label: base.label ?? null, zone: base.zone ?? null,
        x: Number(base.x), z: Number(base.z),
        y: Number.isFinite(Number(base.y)) ? Number(base.y) : (Number.isFinite(Number(gy)) ? Number(gy) : Number(base.yOffset ?? 0.2)),
        yOffset: Number.isFinite(Number(base.yOffset)) ? Number(base.yOffset) : null,
        radius,
        phase: d.phase ?? null, left: Number.isFinite(Number(d.left)) ? Number(d.left) : null,
        heist: d.heist ?? null, live: Boolean(live), enabled: base.enabled !== false, hidden: base.hidden === true,
        dist: +Math.hypot(Number(pl.x) - Number(base.x), Number(pl.z) - Number(base.z)).toFixed(2),
      };
    };
    const doorOf = (id) => {
      let dr = null;
      try { dr = typeof l.door === "function" ? l.door(id) : (l.doors?.get?.(id) ?? null); } catch { dr = null; }
      if (!dr) return { exists: false, id, unlocked: false, open: false, stuckOpen: false, lock: null, zone: null };
      const s = dr.solid ?? dr;
      const x = Number.isFinite(Number(s?.x0)) ? +((Number(s.x0) + Number(s.x1)) / 2).toFixed(2) : null;
      const z = Number.isFinite(Number(s?.z0)) ? +((Number(s.z0) + Number(s.z1)) / 2).toFixed(2) : null;
      return {
        exists: true, id, lock: dr.lock ?? null, unlocked: dr.unlocked === true, open: dr.open === true,
        stuckOpen: dr.stuckOpen === true, zone: dr.zone ?? null, x, z,
      };
    };
    const invCount = (id) => {
      const slots = g?.p?.inv?.slots;
      if (!Array.isArray(slots)) return null;
      return slots.filter((s) => s && s.id === id).reduce((n, s) => n + (Number(s.n) || 0), 0);
    };
    let zone = null;
    try {
      const zz = typeof l.zoneAt === "function" ? l.zoneAt(pl.x, pl.z, "safe") : null;
      if (zz) zone = { id: zz.id ?? null, name: zz.name ?? null, kind: zz.kind ?? null };
    } catch { zone = null; }
    const zonesHere = (Array.isArray(def.zones) ? def.zones : [])
      .filter((z) => z && Number.isFinite(Number(z.x0)) && pl.x >= Number(z.x0) && pl.x <= Number(z.x1) && pl.z >= Number(z.z0) && pl.z <= Number(z.z1))
      .map((z) => ({ id: z.id ?? null, kind: z.kind ?? null, parent: z.parent ?? null, name: z.name ?? null }));
    const a = pl.action ?? null;
    const v = pl.vehicle ?? null;
    const city = g?.s?.sys?.city ?? null;
    const heists = city?.heists ?? null;
    const clockH = Number.isFinite(Number(g?.clockH)) ? Number(g.clockH) : null;
    const building = city?.buildings?.bank ?? null;
    const toastRoot = document.querySelector('[data-rn-component="toast-stack"]') ?? document.querySelector(".hud-toasts");
    const toasts = [...(toastRoot?.children ?? [])].map(tx).filter(Boolean).slice(-6);
    const loadEl = document.querySelector('[data-rn-component="loading-screen"], .loading-screen');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && getComputedStyle(loadEl).display !== "none" && getComputedStyle(loadEl).visibility !== "hidden");
    return {
      ok: true,
      locId: def.id ?? null, locKind: def.kind ?? null, locName: def.name ?? null,
      identity: g?.p?.identity ?? null,
      masked: pl.masked === true, faction: pl.faction ?? null,
      clockH,
      player: {
        x: +Number(pl.x).toFixed(2), y: +Number(pl.y).toFixed(2), z: +Number(pl.z).toFixed(2),
        inCar: Boolean(v), zone, zones: zonesHere, hidden: pl.hidden === true,
        vehicle: v ? { id: v.id ?? null, defId: v.def?.id ?? null, owner: v.owner ?? null, uid: v.uid ?? null } : null,
      },
      action: a ? {
        kind: a.kind ?? null, label: a.label ?? "", t: Number(a.t ?? 0), dur: Number(a.dur ?? 0),
        itId: a.it?.id ?? a.itId ?? a.it ?? null, hold: Boolean(a.hold),
      } : null,
      sites: {
        bank: siteOf("heist_bank"), gold: siteOf("heist_gold"), armory: siteOf("heist_armory"),
        egg: siteOf("heist_egg"), buletti: siteOf("heist_buletti"),
      },
      doors: { bank: doorOf("bank_vault_door"), gold: doorOf("gold_vault_door"), armory: doorOf("armory_door") },
      inv: {
        drill: invCount("drill"), idcard_bank: invCount("idcard_bank"), idcard_armory: invCount("idcard_armory"),
        glasscutter: invCount("glasscutter"), jammer: invCount("jammer"), minidrill: invCount("minidrill"),
        imperial_gold_crown: invCount("imperial_gold_crown"), buletti_soltempra: invCount("buletti_soltempra"),
      },
      cooldown: {
        hasCitySys: Boolean(city),
        heists: heists ? {
          bank: heists.bank ?? null, gold: heists.gold ?? null, armory: heists.armory ?? null,
          egg: heists.egg ?? null, buletti: heists.buletti ?? null,
        } : null,
        bankActive: Boolean(heists && heists.bank != null && (clockH === null || Number(heists.bank) > clockH)),
        goldActive: Boolean(heists && heists.gold != null && (clockH === null || Number(heists.gold) > clockH)),
        armoryActive: Boolean(heists && heists.armory != null && (clockH === null || Number(heists.armory) > clockH)),
        eggActive: Boolean(heists && heists.egg != null && (clockH === null || Number(heists.egg) > clockH)),
        bulettiActive: Boolean(heists && heists.buletti != null && (clockH === null || Number(heists.buletti) > clockH)),
        building: building ? { leftSec: Number.isFinite(Number(building.leftSec)) ? Number(building.leftSec) : null, prolongs: building.prolongs ?? null } : null,
      },
      toasts, loadingVisible,
    };
  }).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, locId: null, sites: {}, doors: {}, inv: {} }));
}

/** 判断任意劫案点是否 fresh idle（phase=idle、对应门未解锁/未开、无该 heist 冷却）。 */
export function isHeistFreshIdle(state, siteKey) {
  if (!state?.ok) return { ok: false, reasons: [state?.reason ?? "state-unavailable"] };
  const key = heistSiteKey(siteKey) ?? siteKey;
  const site = state.sites?.[key] ?? {};
  const door = key === "bank" ? state.doors?.bank : key === "gold" ? state.doors?.gold : key === "armory" ? state.doors?.armory : null;
  const cdActive = key === "bank" ? state.cooldown?.bankActive : key === "gold" ? state.cooldown?.goldActive
    : key === "armory" ? state.cooldown?.armoryActive : key === "egg" ? state.cooldown?.eggActive : key === "buletti" ? state.cooldown?.bulettiActive : false;
  const reasons = [];
  if (!site.ok || site.phase !== "idle") reasons.push(`${key}.phase=${site.phase ?? "missing"}`);
  if (door && (door.unlocked === true || door.open === true)) reasons.push(`${key}_door(unlocked=${door.unlocked},open=${door.open})`);
  if (cdActive) reasons.push(`${key}_cooldown_active`);
  return { ok: reasons.length === 0, reasons };
}

/** 判断银行/黄金库是否处于可重新开始的 fresh idle（phase idle、双门未解锁/未开、无 bank/gold 冷却）。 */
export function isVaultFreshIdle(state) {
  if (!state?.ok) return { ok: false, reason: state?.reason ?? "state-unavailable" };
  const bank = isHeistFreshIdle(state, "bank");
  const gold = isHeistFreshIdle(state, "gold");
  const reasons = [...(bank.ok ? [] : bank.reasons), ...(gold.ok ? [] : gold.reasons)];
  return { ok: reasons.length === 0, reasons };
}

/**
 * GM 仅 setup/清理：把某物品背包数量精确调整到 want（不足用 gmEnsureItemCount 补到 want；超出用 gmRemoveItem 移除多余再回读）。
 * 调用方须记录基线并在 finally 用 gmCleanupItemToBaseline 恢复基线；返回 actions 供 summary.gm。
 */
export async function ensureItemCountExact(page, itemId, want, { testInfo = null } = {}) {
  const target = Math.max(0, Number(want) || 0);
  const before = Number(await readInvCount(page, itemId));
  if (!Number.isFinite(before)) return { ok: false, reason: "inv-unavailable", itemId, before: null, after: null, actions: [] };
  const actions = [];
  if (before > target) {
    const excess = before - target;
    const rm = await gmRemoveItem(page, { itemId, count: excess }, { retries: 1, retryMs: 600 }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
    actions.push({ action: `gm.removeItem(${itemId},${excess})`, ok: rm?.ok === true, error: rm?.error ?? null });
    const waited = await pollUntil(() => readInvCount(page, itemId), (n) => Number.isFinite(Number(n)) && Number(n) <= target, {
      timeoutMs: 5_000, pollMs: 200, label: `g6-item-remove-${itemId}`, log: false,
    });
    const cur = Number(waited.value ?? waited.last ?? (await readInvCount(page, itemId)));
    if (!waited.ok || cur !== target) return { ok: false, reason: `remove-not-converged(${cur}/${target})`, itemId, before, after: cur, actions };
  } else if (before < target) {
    let cur = before;
    // 服务端 validateSceneGMItems 按 items-weapons.json stack 上限校验单次 give（jammer/glasscutter stack=1），
    // 超堆叠直接 20011 action_rejected；逐把递增补齐，避免一次 give 多件被拒。
    for (let step = 0; step < target - before; step += 1) {
      const wantNow = cur + 1;
      const g = await gmEnsureItemCount(page, itemId, wantNow, { timeoutMs: 100_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
      actions.push({ action: `gmEnsureItemCount(${itemId},${wantNow})`, ok: g.ok === true, before: g.before ?? null, after: g.after ?? null, phase: g.phase ?? null, reason: g.reason ?? null });
      if (!g.ok) return { ok: false, reason: `give:${g.reason ?? g.phase ?? "failed"}`, itemId, before, after: g.after ?? cur, actions };
      const next = Number(await readInvCount(page, itemId));
      if (!Number.isFinite(next) || next < wantNow) return { ok: false, reason: `give-not-converged(${next}/${wantNow})`, itemId, before, after: Number.isFinite(next) ? next : cur, actions };
      cur = next;
    }
  }
  const after = Number(await readInvCount(page, itemId));
  return { ok: after === target, reason: after === target ? null : `count-mismatch(${after}/${target})`, itemId, before, after, actions };
}

/** 读某个交互点的权威菜单模型；atTarget=true 用 loc.menuOf(at,it) 只读评估（不移动角色）。 */
export async function readVaultMenu(page, id, { atTarget = false } = {}) {
  const model = await readMenuModel(page, id, { atTarget }).catch(() => null);
  if (!model) return { ok: false, id, atTarget, reason: "menu-null", title: "", options: [] };
  return { ok: true, id, atTarget, title: model.title ?? "", options: model.options ?? [] };
}

/** 读取 city_heist 交互点目标并站到合法交互位（prepareCityLootStand 动态站位 + 菜单轮询）。 */
export async function prepareBankSite(page, siteId, {
  menuPredicate = null, distance = 1.2, timeoutMs = 8_000, requireMenu = true,
} = {}) {
  const list = await listCityLootTargets(page, ["city_heist"]).catch(() => []);
  let target = (list ?? []).find((t) => t && t.id === siteId) ?? null;
  if (!target) {
    const one = await readCityLootTarget(page, siteId).catch(() => null);
    if (one) target = { ...one, kind: "city_heist", y: Number(one.y ?? 0.2) };
  }
  if (!target) return { ok: false, stage: "target", reason: `site-missing:${siteId}` };
  const pred = menuPredicate ?? ((m) => (m?.options ?? []).length > 0);
  const prep = await prepareCityLootStand(page, target, {
    distance, requireMenu, menuPredicate: pred, timeoutMs,
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), target }));
  return {
    ok: Boolean(prep.ok),
    stage: prep.ok ? "ready" : "stand",
    reason: prep.ok ? null : (prep.reason ?? "stand-failed"),
    target: { id: target.id, label: target.label ?? null, x: target.x, z: target.z, y: target.y, radius: target.radius ?? null, zone: target.zone ?? null },
    stand: prep.stand ?? null, computed: prep.computed ?? null, tp: prep.tp ?? null,
    menu: prep.menu ?? prep.menuWait?.menu ?? null, reach: prep.reach ?? null, prep,
  };
}

/** 等待动作/阶段变化（真实按 E 后按劫案参数 castSec → 目标阶段：bank/egg/buletti→attempt；gold/armory→open）。 */
async function pressAndWaitHeistPhase(page, { site, wantPhase, menuReady, timeoutMs, reason, testInfo }) {
  const before = await readVaultState(page);
  const keySite = heistSiteKey(site) ?? "bank";
  const invField = HEIST_TOOLS[site] ?? "drill";
  const doorKey = keySite === "gold" ? "gold" : keySite === "armory" ? "armory" : keySite === "bank" ? "bank" : null;
  const invBefore = before?.inv?.[invField] ?? null;
  let pressError = null;
  try {
    await pressInteractE(page, { reason, testInfo });
  } catch (e) {
    pressError = String(e?.message ?? e).slice(0, 160);
  }
  const t0 = Date.now();
  let actionSeen = null;
  let last = before;
  let ok = false;
  while (Date.now() - t0 < timeoutMs) {
    last = await readVaultState(page);
    if (last?.action && !actionSeen) actionSeen = last.action;
    const s = last?.sites?.[keySite];
    if (s && s.phase === wantPhase) { ok = true; break; }
    // 失败快速退出：action 消失且阶段未变化且超过 castSec+6s
    if (!last?.action && Date.now() - t0 > 9_000 && s && s.phase === "idle") break;
    await page.waitForTimeout(150).catch(() => undefined);
  }
  const after = last ?? (await readVaultState(page));
  const invAfter = after?.inv?.[invField] ?? null;
  return {
    ok,
    site, wantPhase,
    reason: ok ? null : (pressError ?? `phase-not-${wantPhase}:${after?.sites?.[keySite]?.phase ?? "null"}`),
    pressError,
    menuReady,
    actionSeen,
    before: { site: before?.sites?.[keySite] ?? null, door: doorKey ? before?.doors?.[doorKey] ?? null : null, inv: invBefore, identity: before?.identity ?? null },
    after: { site: after?.sites?.[keySite] ?? null, door: doorKey ? after?.doors?.[doorKey] ?? null : null, inv: invAfter, identity: after?.identity ?? null, action: after?.action ?? null },
    invBefore, invAfter, ms: Date.now() - t0,
    state: after,
  };
}

/** 站到任意 city_heist 交互点（place 可用）→ 真实按 E → 轮询目标阶段（bank/egg/buletti=attempt；gold/armory=open）。 */
export async function attemptHeistPlace(page, {
  siteId, wantPhase = null, testInfo = null, reason = "g6-heist-place", timeoutMs = 16_000, hooks = null,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, stage: "state", reason: `unknown-site:${siteId}` };
  const targetPhase = wantPhase ?? (key === "bank" || key === "egg" || key === "buletti" ? "attempt" : "open");
  const prep = await prepareBankSite(page, heistSiteIdOf(key), {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place" && o.blocked == null),
    distance: 1.2, timeoutMs: 8_000,
  });
  if (!prep.ok) return { ok: false, stage: prep.stage === "target" ? "state" : "input", reason: prep.reason ?? "stand-not-ready", prep };
  await callHook("onReady", { prep, targetPhase });
  const res = await pressAndWaitHeistPhase(page, {
    site: heistSiteIdOf(key), wantPhase: targetPhase, menuReady: true, timeoutMs, reason, testInfo,
  });
  const out = {
    ok: res.ok,
    stage: res.ok ? targetPhase : (/press|guard|focus/i.test(String(res.pressError ?? "")) ? "input" : "phase"),
    reason: res.reason,
    prep, ...res,
  };
  if (out.ok) await callHook("onPlaced", { attempt: out, targetPhase });
  return out;
}

/**
 * 0412 步1：站到 heist_bank（place 可用）→ 真实按 E 架设钻机 → 轮询 bank phase=attempt。
 * 返回站位、actions、drill 消耗、阶段前后。
 */
export async function attemptBankDrill(page, { testInfo = null, reason = "ROW-347-drill", timeoutMs = 16_000, hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const wrapped = {
    onReady: async (x) => callHook("onReady", x),
    onPlaced: async (x) => { if (x?.targetPhase === "attempt") await callHook("onAttempt", x); },
  };
  const out = await attemptHeistPlace(page, { siteId: BANK_SITE, wantPhase: "attempt", testInfo, reason, timeoutMs, hooks: wrapped });
  if (out.ok) out.stage = "attempt";
  return out;
}

/**
 * 0414：attempt 进行中离开案点→等待→返回案点→记录阶段/剩余/菜单与规则分类（continues/completed/reset/other）。
 * 使用合法远点 TP（tpAwayFromTarget）与返回站位（prepareBankSite）；不修改产品状态。
 */
export async function observeLeaveAndReturn(page, { testInfo = null, reason = "ROW-347-leave-return" } = {}) {
  const before = await readVaultState(page);
  const bank = before?.sites?.bank;
  if (!bank?.ok) return { ok: false, stage: "state", reason: "no-bank-site", before };
  const siteTarget = { id: bank.id, x: bank.x, z: bank.z, y: bank.y, radius: bank.radius };
  const far = await tpAwayFromTarget(page, siteTarget, { minDist: 6.5 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!far.ok) return { ok: false, stage: "input", reason: `leave-failed:${far.reason ?? "tp-rejected"}`, before, far };
  await page.waitForTimeout(1_200).catch(() => undefined);
  const mid = await readVaultState(page);
  const ret = await prepareBankSite(page, BANK_SITE, {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "wait" || o.id === "place"),
    distance: 1.2, timeoutMs: 8_000,
  });
  const after = await readVaultState(page);
  const afterBank = after?.sites?.bank ?? null;
  const phaseBefore = bank.phase ?? null;
  const phaseMid = mid?.sites?.bank?.phase ?? null;
  const phaseAfter = afterBank?.phase ?? null;
  const leftBefore = bank.left ?? null;
  const leftMid = mid?.sites?.bank?.left ?? null;
  const leftAfter = afterBank?.left ?? null;
  let rule = "other";
  if (phaseAfter === "attempt") rule = "continues";
  else if (phaseAfter === "open") rule = "completed";
  else if (phaseAfter === "idle") rule = "reset";
  const returned = Boolean(ret.ok && afterBank && Number.isFinite(Number(afterBank.dist)) && afterBank.dist <= Number(afterBank.radius ?? 2) + 0.8);
  return {
    ok: returned,
    stage: ret.ok ? "returned" : (ret.stage === "target" ? "state" : "input"),
    reason: ret.ok ? (returned ? null : `not-near-site(dist=${afterBank?.dist ?? "?"})`) : (ret.reason ?? "return-stand-failed"),
    far, ret, before: { phase: phaseBefore, left: leftBefore, door: before?.doors?.bank ?? null, inv: before?.inv ?? null },
    mid: { phase: phaseMid, left: leftMid, action: mid?.action ?? null, dist: mid?.sites?.bank?.dist ?? null, playerZone: mid?.player?.zone ?? null },
    after: { phase: phaseAfter, left: leftAfter, door: after?.doors?.bank ?? null, inv: after?.inv ?? null, dist: afterBank?.dist ?? null, radius: afterBank?.radius ?? null, menu: ret.menu ?? null },
    rule,
    returned,
    leftMonotonic: leftAfter === null || leftBefore === null || Number(leftAfter) <= Number(leftBefore),
    state: after,
  };
}

/** 轮询银行外库完成：bank phase=open 且 bank_vault_door unlocked/open；若 attempt 被中止回 idle 提前返回 interrupted。 */
export async function waitBankOuterOpen(page, { timeoutMs = 170_000, pollMs = 500, onSample = null, rejectIdle = true } = {}) {
  const t0 = Date.now();
  const trajectory = [];
  let sawAttempt = false;
  let idleSince = null;
  let lastPush = -1_000_000;
  let last = null;
  while (true) {
    last = await readVaultState(page);
    const bank = last?.sites?.bank ?? null;
    const door = last?.doors?.bank ?? null;
    const elapsed = Date.now() - t0;
    if (bank?.phase === "attempt") sawAttempt = true;
    if (elapsed - lastPush >= 5_000 || trajectory.length === 0) {
      lastPush = elapsed;
      const sample = {
        ms: elapsed, phase: bank?.phase ?? null, left: bank?.left ?? null,
        doorUnlocked: door?.unlocked ?? null, doorOpen: door?.open ?? null,
        invDrill: last?.inv?.drill ?? null, action: last?.action ?? null,
      };
      trajectory.push(sample);
      if (typeof onSample === "function") await onSample(sample, last).catch(() => undefined);
    }
    if (bank?.phase === "open" && door?.unlocked === true && door?.open === true) {
      return { ok: true, reason: null, ms: elapsed, state: last, trajectory, sawAttempt };
    }
    if (rejectIdle && sawAttempt && bank?.phase === "idle") {
      idleSince ??= Date.now();
      if (Date.now() - idleSince > 2_000) {
        return { ok: false, reason: `interrupted-idle(ms=${elapsed})`, ms: elapsed, state: last, trajectory, sawAttempt };
      }
    } else if (bank?.phase !== "idle") {
      idleSince = null;
    }
    if (elapsed >= timeoutMs) {
      return { ok: false, reason: `timeout:phase=${bank?.phase ?? "null"} left=${bank?.left ?? "null"}`, ms: elapsed, state: last, trajectory, sawAttempt };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * 0412 步4 / 0415：站到 heist_gold（place 可用：外库已开且持有 idcard_bank）→ 真实按 E → 轮询 gold phase=open 且 gold_vault_door 开。
 */
export async function useGoldCard(page, { testInfo = null, reason = "ROW-347-gold-card", timeoutMs = 14_000, hooks = null } = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const prep = await prepareBankSite(page, GOLD_SITE, {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "place" && o.blocked == null),
    distance: 1.2, timeoutMs: 8_000,
  });
  if (!prep.ok) return { ok: false, stage: prep.stage === "target" ? "state" : "input", reason: prep.reason ?? "stand-not-ready", prep };
  await callHook("onReady", { prep });
  const res = await pressAndWaitHeistPhase(page, {
    site: GOLD_SITE, wantPhase: "open", menuReady: true, timeoutMs, reason, testInfo,
  });
  const door = res.after?.door ?? null;
  const ok = Boolean(res.ok && door?.unlocked === true && door?.open === true);
  return {
    ok,
    stage: ok ? "open" : (res.ok ? "door" : (/press|guard|focus/i.test(String(res.pressError ?? "")) ? "input" : "phase")),
    reason: ok ? null : (res.reason ?? `gold-door(unlocked=${door?.unlocked},open=${door?.open})`),
    prep, ...res,
  };
}

/**
 * 等待任意 city_heist 进入目标阶段（如 egg/buletti attempt→ready，timeoutMs 覆盖 25s/45s 作业）。
 * 返回 { ok, ms, state, trajectory, lastError }；不改产品状态。
 */
export async function waitHeistPhase(page, siteId, wantPhase, { timeoutMs = 90_000, pollMs = 250, onSample = null } = {}) {
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, reason: `unknown-site:${siteId}`, ms: 0, state: null, trajectory: [] };
  const t0 = Date.now();
  const trajectory = [];
  let lastPush = -1_000_000;
  let last = null;
  while (true) {
    last = await readVaultState(page);
    const site = last?.sites?.[key] ?? null;
    const elapsed = Date.now() - t0;
    if (elapsed - lastPush >= 5_000 || trajectory.length === 0) {
      lastPush = elapsed;
      const sample = { ms: elapsed, phase: site?.phase ?? null, left: site?.left ?? null, action: last?.action ?? null };
      trajectory.push(sample);
      if (typeof onSample === "function") await onSample(sample, last).catch(() => undefined);
    }
    if (site?.phase === wantPhase) return { ok: true, reason: null, ms: elapsed, state: last, trajectory };
    if (elapsed >= timeoutMs) return { ok: false, reason: `timeout:${key}.phase=${site?.phase ?? "null"} left=${site?.left ?? "null"}`, ms: elapsed, state: last, trajectory };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * phase=ready 时站到案点（option id=take 可用）→ 真实按 E 领取奖励 → 轮询 phase=done 与奖励物品入包。
 * 返回菜单/动作/奖励前后/阶段；episode 由调用方负责（egg/buletti 各一次）。
 */
export async function claimHeistReward(page, {
  siteId, rewardItem, testInfo = null, reason = "g6-heist-claim", timeoutMs = 14_000, hooks = null,
} = {}) {
  const callHook = async (name, payload) => {
    if (!hooks || typeof hooks[name] !== "function") return;
    await hooks[name](payload).catch(() => undefined);
  };
  const key = heistSiteKey(siteId);
  if (!key) return { ok: false, stage: "state", reason: `unknown-site:${siteId}` };
  const prep = await prepareBankSite(page, heistSiteIdOf(key), {
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "take" && o.blocked == null),
    distance: 1.2, timeoutMs: 8_000,
  });
  if (!prep.ok) return { ok: false, stage: prep.stage === "target" ? "state" : "input", reason: prep.reason ?? "take-menu-not-ready", prep };
  await callHook("onReady", { prep });
  const before = await readVaultState(page);
  const itemBefore = rewardItem ? Number(before?.inv?.[rewardItem] ?? 0) : null;
  const menuModel = { title: prep.menu?.title ?? "", options: prep.menu?.options ?? [] };
  let pressError = null;
  try {
    await pressInteractE(page, { reason, testInfo });
  } catch (e) {
    pressError = String(e?.message ?? e).slice(0, 160);
  }
  const t0 = Date.now();
  let actionSeen = null;
  let last = before;
  let ok = false;
  while (Date.now() - t0 < timeoutMs) {
    last = await readVaultState(page);
    if (last?.action && !actionSeen) actionSeen = last.action;
    const site = last?.sites?.[key];
    const itemAfterNow = rewardItem ? Number(last?.inv?.[rewardItem] ?? 0) : 0;
    if (site?.phase === "done" && (!rewardItem || itemAfterNow > Number(itemBefore ?? 0))) { ok = true; break; }
    await page.waitForTimeout(150).catch(() => undefined);
  }
  const after = last ?? (await readVaultState(page));
  const itemAfter = rewardItem ? Number(after?.inv?.[rewardItem] ?? 0) : null;
  return {
    ok,
    stage: ok ? "claimed" : (/press|guard|focus/i.test(String(pressError ?? "")) ? "input" : "phase"),
    reason: ok ? null : (pressError ?? `claim-not-done:phase=${after?.sites?.[key]?.phase ?? "null"} item=${itemBefore}->${itemAfter}`),
    prep: { target: prep.target, stand: prep.stand, menuTitle: menuModel.title, options: menuModel.options },
    actionSeen, pressError,
    before: { phase: before?.sites?.[key]?.phase ?? null, item: itemBefore, site: before?.sites?.[key] ?? null, inv: before?.inv ?? null },
    after: { phase: after?.sites?.[key]?.phase ?? null, item: itemAfter, site: after?.sites?.[key] ?? null, inv: after?.inv ?? null },
    rewardItem: rewardItem ?? null, itemBefore, itemAfter, ms: Date.now() - t0, state: after,
  };
}

/** 供调用方读取只读菜单能力的辅助（便于 spec 直接断言 panel 结构）。 */
export function analyzeVaultMenu(model, { requirePlace = true } = {}) {
  const opts = Array.isArray(model?.options) ? model.options : [];
  const place = opts.find((o) => o.id === "place") ?? null;
  const wait = opts.find((o) => o.id === "wait") ?? null;
  return {
    ok: Boolean(model?.ok),
    title: String(model?.title ?? ""),
    options: opts.map((o) => ({ id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked ?? null, missingTool: o.missingTool === true })),
    place: place ? { id: place.id, text: String(place.text ?? ""), blocked: place.blocked ?? null, missingTool: place.missingTool === true } : null,
    wait: wait ? { id: wait.id, text: String(wait.text ?? ""), blocked: wait.blocked ?? null } : null,
    placeReady: Boolean(place && !place.blocked),
    placeBlocked: Boolean(place && place.blocked),
    requirePlace,
  };
}

export async function readMaskStateSafe(page) {
  try { return await readMaskState(page); } catch { return null; }
}

export default {
  BANK_SITE, GOLD_SITE, ARMORY_SITE, EGG_SITE, BULETTI_SITE, BANK_DOOR, GOLD_DOOR, ARMORY_DOOR,
  HEIST_SITE_KEYS, HEIST_TOOLS, heistSiteKey, heistSiteIdOf,
  readVaultState, isVaultFreshIdle, isHeistFreshIdle, ensureItemCountExact, readVaultMenu, prepareBankSite,
  attemptBankDrill, attemptHeistPlace, observeLeaveAndReturn, waitBankOuterOpen, useGoldCard,
  waitHeistPhase, claimHeistReward, analyzeVaultMenu, readMaskStateSafe,
};
