/**
 * combat：G1（枪械 / 伤害 / 倒地 / 死亡重生）的状态读取、输入与 GM setup 封装。
 *
 * 产品事实（源码实读，`D:\codes\redname` @ 47d35716ec，2026-12-16）：
 *   - Character 权威字段：`hp/maxHp/armor/alive/deadT/downPool/respawnImmuneUntil/weapons[2]/active/action`
 *     （`core/world/entities.ts:195-330`）；`activeWeapon(ch)` = `active===-1 ? null : weapons[active]`（同文件 685）。
 *   - 开火：`fireBlock`（civilian/surrendered/cuffed/vehicle/hidden/busy/safe）→ activeWeapon → broken/cd/reload/ammo
 *     → `w.ammo--`（`infiniteAmmoFor==="mag"` 时不扣）→ `lastShotT` → shotObserver
 *     （`core/world/combat.ts:1240-1335`）；`no_ammo` 会 `loc.startReload`。
 *   - 换弹：弹匣式在 `commitU` 落弹并从背包扣备弹，霰弹/左轮逐发（`combat.ts:909-983`）；`canReloadWeapon` 排除倒地/游泳/载具/上铐等。
 *   - 伤害：`canDamage`（含 `respawnImmuneUntil` 重生保护）→ `throughArmor` → `hp/armor` → `damage` 事件 → 非 remote 才 `kill`
 *     （`combat.ts:355-561`）；受击打断走 `interruptOnHit`。
 *   - 倒地：致命伤先倒地（60s 流血 / 150 补刀血池 / 显示 1 HP / 1s 后可爬 0.65m/s / 7s 救起 50 HP），
 *     `eligible` 排除 god / cuffed / swimming / 固定 NPC（`core/systems/downed.ts:23-46,163-169`）；
 *     倒地瞬间 `disarmDowned` 清开火/瞄准/换弹/近战（同文件 86-102）。
 *   - 放弃倒地：键盘长按 `GIVE_UP_HOLD_SEC=1.5s`（`core/data/controls.ts:16`；`render/input.ts:1151-1155,1539-1540`）
 *     → `ctl.vehicle` → `giveUpDowned` → `kill(source:"give_up")`（`core/systems/controls.ts:209-218`、`downed.ts:185-191`）。
 *   - 溺水：`swimming` 且 `stamina===0` 时真人每秒 -10 HP（`STAMINA.hpPerSec`），不享受重生保护 → `kill(cause:"drowned")`
 *     （`core/world/movement.ts:66,497-519`）。
 *   - 药品：`applyMed` 按 `med.kind` 冷却、`useTime` 读条、`heal` 直接回血或 `hot` 持续回血（`combat.ts:1800-1833`）。
 *   - 警察重生保护：`respawnImmuneUntil = loc.time + POLICE_RESPAWN.immuneSec`，主动攻击立即解除
 *     （`core/systems/police/index.ts:2265,2882`、`combat.ts:440-455`）。
 *   - 默认键位（`core/data/controls.ts:57-79`）：reload=KeyR、weapon1=Digit1、weapon2=Digit2、quick1..4=Digit3..6、
 *     shoulder=**KeyX**、crouch=KeyC、melee=KeyV、heal=KeyF、vehicle(倒地放弃)=KeyF；改键存 `localStorage["robrun.keymap.v1"]`
 *     （`ui-shared/keymap.ts:8`）。**用例表写「N / 中键切越肩」与源码默认 KeyX 不一致，实施时以运行时 keymap 为准并记录差异。**
 *   - GM：`selfDamage / heal / toggleGod / spawnBots / clearBots / setInfiniteAmmo / equipWeapon` 已有封装（`flows/gm.mjs`）；
 *     **没有** `GmBackend.playerState` 方法，但服务端支持 `scene.sim.apply` + `SIM_COMMAND_KIND_PLAYER_STATE`
 *     （`game/server/gamesvr/room.ts:5605-5613`、`core/systems/tools.ts:1013-1053`），实现收敛在 `flows/gm-extra.mjs#gmPlayerState`。
 *
 * 约束：
 *   - 本文件只读产品状态 + 发真实输入 + GM setup；**不改产品、不改断言口径**。
 *   - 输入 helper 假定调用方已通过 `flows/guard.mjs` 的 `act()` / `guardPrecheck()` 门禁；开火类动作必须先 `ensurePointerLock`。
 *   - 联机下 `g.loc.player` 是服务端同步副本：结果判据以服务端回执/权威状态为准，HUD 只作可见性证据。
 */
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { acquirePointerLock } from "./input.mjs";
import {
  gmSelfDamage,
  gmHeal,
  gmToggleGod,
  gmSetInfiniteAmmo,
  gmSpawnBots,
  gmClearBots,
  gmEquipWeapon,
  gmEnsureWeapon,
  gmRemoveWeapon,
  gmWeaponState,
  gmGiveItemWithClaim,
  gmRemoveItem,
} from "./gm.mjs";

export {
  gmSelfDamage,
  gmHeal,
  gmToggleGod,
  gmSetInfiniteAmmo,
  gmSpawnBots,
  gmClearBots,
  gmEquipWeapon,
  gmEnsureWeapon,
  gmRemoveWeapon,
  gmWeaponState,
};

/** G1 四把重点枪（用例表 RN-1127-0220~0224）。 */
export const G1_WEAPONS = Object.freeze(["dp9_mk1", "mc10_mk1", "kl545_mk1", "harris500_mk1"]);

/** 默认键位（`core/data/controls.ts:57-79`）；运行时以 `readKeymap` 为准。 */
export const KEY_DEFAULTS = Object.freeze({
  reload: "KeyR",
  weapon1: "Digit1",
  weapon2: "Digit2",
  toggleWeapon: "KeyZ",
  quick1: "Digit3",
  quick2: "Digit4",
  quick3: "Digit5",
  quick4: "Digit6",
  heal: "KeyF",
  shoulder: "KeyX",
  crouch: "KeyC",
  crouchHold: "ControlLeft",
  melee: "KeyV",
  interact: "KeyE",
  vehicle: "KeyF",
  maskUp: "KeyT",
});

/** 倒地放弃需长按的秒数：从产品 `core/data/controls.ts` 查询 GIVE_UP_HOLD_SEC，源码缺失时才回落 1.5。 */
const CONTROLS_TS = path.resolve(import.meta.dirname, "../../../redname/game/src/core/data/controls.ts");
function readGiveUpHoldSec() {
  try {
    const src = fs.readFileSync(CONTROLS_TS, "utf8");
    const m = /export\s+const\s+GIVE_UP_HOLD_SEC\s*=\s*([0-9.]+)/.exec(src);
    const n = Number(m?.[1]);
    if (Number.isFinite(n) && n > 0) return n;
  } catch { /* fallback below */ }
  return 1.5;
}
export const GIVE_UP_HOLD_SEC = readGiveUpHoldSec();

const ITEMS_JSON = path.resolve(import.meta.dirname, "../../../redname/shared/dictionaries/items-weapons.json");
let catalogCache = null;

function catalog() {
  if (catalogCache) return catalogCache;
  try {
    const doc = JSON.parse(fs.readFileSync(ITEMS_JSON, "utf8"));
    const table = doc.items ?? doc;
    const items = Array.isArray(table) ? table : Object.entries(table).map(([id, v]) => ({ id, ...(v ?? {}) }));
    catalogCache = { items, ammoByClass: doc?.rules?.ammoByClass ?? {} };
  } catch {
    catalogCache = { items: [], ammoByClass: {} };
  }
  return catalogCache;
}

/** 武器数值（mag/rpm/reload/reloadShell/cls/family）；读不到返回 null，由调用方按 data-precondition 处理。 */
export function resolveWeaponDef(weaponId) {
  if (!weaponId) return null;
  const hit = catalog().items.find((x) => x?.id === weaponId);
  const w = hit?.weapon;
  if (!w) return null;
  return {
    id: weaponId,
    name: hit.name ?? null,
    mag: Number(w.mag ?? 0) || null,
    rpm: Number(w.rpm ?? 0) || null,
    reload: Number(w.reload ?? 0) || null,
    reloadShell: w.reloadShell === undefined ? null : Number(w.reloadShell),
    cls: w.cls ?? null,
    family: w.family ?? null,
  };
}

/** 该武器对应的弹药道具 id（产品 `ammoOf` = `AMMO_BY_CLASS[def.cls]`，`core/data/items.ts:127-130`）。 */
export function ammoIdOf(weaponId) {
  const def = resolveWeaponDef(weaponId);
  if (!def?.cls) return null;
  return catalog().ammoByClass?.[def.cls] ?? null;
}

/** 读本机改键（`robrun.keymap.v1`）；未改键时返回空对象，由调用方回退 `KEY_DEFAULTS`。 */
export async function readKeymap(page) {
  return page.evaluate(() => {
    try { return JSON.parse(window.localStorage?.getItem("robrun.keymap.v1") || "{}") ?? {}; } catch { return {}; }
  }).catch(() => ({}));
}

/** 解析动作键：改键优先，其次默认键；返回 Playwright 可用的 key（Mouse* 返回 null，由调用方用鼠标）。 */
export async function resolveActionKey(page, action) {
  const km = await readKeymap(page);
  const code = String(km?.[action] ?? KEY_DEFAULTS[action] ?? "");
  if (!code) return null;
  if (code.startsWith("Mouse")) return null;
  const m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1].toLowerCase();
  const d = /^Digit(\d)$/.exec(code);
  if (d) return d[1];
  if (code === "Space") return " ";
  if (code === "ShiftLeft" || code === "ShiftRight") return "Shift";
  if (code === "ControlLeft" || code === "ControlRight") return "Control";
  if (code === "AltLeft" || code === "AltRight") return "Alt";
  return code;
}

/**
 * 读 G1 权威状态快照（客户端副本）+ HUD/输入证据。
 * 返回 `{ ok, reason?, source, remote, player, weapons, activeWeapon, downed, input, hud, bag }`。
 */
export async function readCombatState(page) {
  return page.evaluate(() => {
    const g = window.__game ?? null;
    const pl = g?.loc?.player ?? null;
    if (!pl) return { ok: false, reason: "no-player", source: "client-replica", remote: Boolean(g?.remote) };
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
    const weapons = (pl.weapons ?? []).map((w) => (w ? {
      id: w.id ?? null,
      ammo: num(w.ammo),
      reload: num(w.reload),
      reloadLoaded: w.reloadLoaded === true,
      cd: num(w.cd),
      broken: w.broken === true,
    } : null));
    const active = Number.isInteger(pl.active) ? pl.active : -1;
    const action = pl.action ? {
      kind: pl.action.kind ?? null,
      label: pl.action.label ?? null,
      dur: num(pl.action.dur),
      t: num(pl.action.t),
      canMove: pl.action.canMove === true,
      item: pl.action.item ?? null,
    } : null;
    // 产品 isDowned（downed.ts:82）：alive && !cuffed && action.kind∈{downed,bleed}。
    // 不能用 downPool !== undefined：联机 host 对未倒地角色也下发 downPool=0（net/host.ts:461-462），
    // 客户端反序列化后 downPool 恒为数字（0），会把所有人误判成倒地。
    const downed = Boolean(
      (pl.alive === true && !pl.cuffed && (action?.kind === "downed" || action?.kind === "bleed"))
      || Number(pl.downPool ?? 0) > 0,
    );
    const downLeftSec = downed && action && Number.isFinite(action.dur) && Number.isFinite(action.t)
      ? Math.max(0, Number(action.dur) - Number(action.t)) : null;
    const bag = {};
    for (const s of g?.p?.inv?.slots ?? []) {
      if (s && s.id) bag[s.id] = (bag[s.id] ?? 0) + (Number(s.n) || 0);
    }
    const vitals = document.querySelector('[data-rn-component="vitals"]');
    const armorEl = vitals?.querySelector(".rn-pc-vitals-armor") ?? null;
    const quickbar = document.querySelector('[data-rn-component="quickbar"]');
    const sel = quickbar?.querySelector(".rn-pc-quick-item.is-selected") ?? null;
    const downedEl = document.querySelector('[data-rn-component="downed-screen"]');
    const hurtEl = document.querySelector('[data-rn-component="hurt-vignette"]');
    const input = globalThis.__loop?.input ?? null;
    return {
      ok: true,
      source: "client-replica",
      remote: Boolean(g?.remote),
      player: {
        id: pl.id ?? null,
        faction: pl.faction ?? null,
        identity: g?.p?.identity ?? null,
        hp: num(pl.hp),
        maxHp: num(pl.maxHp),
        armor: num(pl.armor),
        alive: pl.alive === true,
        deadT: num(pl.deadT),
        downPool: pl.downPool === undefined ? null : num(pl.downPool),
        respawnImmuneUntil: pl.respawnImmuneUntil === undefined ? null : num(pl.respawnImmuneUntil),
        stamina: num(pl.stamina),
        swimming: pl.swimming === true,
        cuffed: pl.cuffed === true,
        surrendered: pl.surrendered === true,
        hidden: pl.hidden === true,
        inVehicle: Boolean(pl.vehicle),
        grounded: pl.grounded ?? null,
        lastShotT: num(pl.lastShotT),
        lastHitT: num(pl.lastHitT),
      },
      weapons,
      active,
      activeWeapon: active >= 0 ? weapons[active]?.id ?? null : null,
      action,
      downed,
      downLeftSec,
      crawlEnabled: downed ? action?.canMove === true : null,
      bag,
      input: input ? {
        fireHeld: Boolean(input.fireHeld),
        firePressed: Boolean(input.firePressed),
        keys: input.keys instanceof Set ? [...input.keys].map(String).sort() : [],
      } : null,
      hud: {
        vitals: vitals ? {
          present: true,
          hpCur: tx(vitals.querySelector(".rn-pc-vitals-hp-cur")),
          hpMax: tx(vitals.querySelector(".rn-pc-vitals-hp-max")),
          armorNow: armorEl ? armorEl.getAttribute("aria-valuenow") : null,
          armorMax: armorEl ? armorEl.getAttribute("aria-valuemax") : null,
          armorHidden: armorEl ? armorEl.hasAttribute("hidden") : null,
        } : { present: false },
        quickbar: quickbar ? {
          present: true,
          selectedName: tx(sel?.querySelector(".rn-pc-quick-wpn-name")),
          selectedMag: tx(sel?.querySelector(".rn-pc-quick-wpn-mag")),
          selectedReserve: tx(sel?.querySelector(".rn-pc-quick-wpn-res")),
          selectedPressed: sel ? sel.getAttribute("aria-pressed") : null,
        } : { present: false },
        downedScreen: downedEl ? {
          present: true,
          hidden: downedEl.hasAttribute("hidden"),
          title: tx(downedEl.querySelector(".rn-pc-downed-title")),
          desc: tx(downedEl.querySelector(".rn-pc-downed-desc")),
          clock: tx(downedEl.querySelector(".rn-pc-downed-clock")),
          actions: [...downedEl.querySelectorAll(".rn-pc-downed-action")].map((b) => ({
            actionId: b.dataset?.actionId ?? null,
            label: tx(b.querySelector(".rn-pc-downed-action-label")),
            disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
          })),
        } : { present: false },
        hurtVignette: hurtEl ? { present: true, hidden: hurtEl.hasAttribute("hidden") } : { present: false },
      },
    };
  }).catch((err) => ({ ok: false, reason: `eval-error: ${String(err?.message ?? err).slice(0, 160)}`, source: "client-replica" }));
}

/** 倒地下钻：是否倒地、剩余秒数、补刀血池、是否可爬、倒地界面动作。 */
export async function readDownedState(page) {
  const s = await readCombatState(page);
  if (!s.ok) return s;
  return {
    ok: true,
    downed: s.downed,
    downLeftSec: s.downLeftSec,
    downPool: s.player.downPool,
    crawlEnabled: s.crawlEnabled,
    alive: s.player.alive,
    cuffed: s.player.cuffed,
    action: s.action,
    hud: s.hud.downedScreen,
  };
}

/**
 * 轮询战斗状态直到谓词命中（统一走 flows/poll.mjs，不写固定 sleep）。
 * 谓词必须先判 `s.ok`，例如：`(s) => s.ok && s.downed === true`。
 */
export async function waitForCombatState(page, predicate, opts = {}) {
  return pollUntil(() => readCombatState(page), predicate, { label: "combat-state", timeoutMs: 8_000, pollMs: 150, ...opts });
}

/** 一行中文摘要，供 steps / run.log 记录（不参与判定）。 */
export function describeCombatState(state) {
  if (!state?.ok) return `combat-state 不可用（${state?.reason ?? "unknown"}）`;
  const p = state.player;
  const w = state.active >= 0 ? state.weapons[state.active] : null;
  return [
    `hp=${p.hp}/${p.maxHp}`,
    `armor=${p.armor}`,
    `alive=${p.alive}`,
    `downed=${state.downed}`,
    state.downed ? `downLeft=${state.downLeftSec ?? "-"}s pool=${p.downPool ?? "-"}` : null,
    `weapon=${state.activeWeapon ?? "空手"}`,
    w ? `ammo=${w.ammo} reload=${w.reload}` : null,
    `lastShotT=${p.lastShotT}`,
    `immuneUntil=${p.respawnImmuneUntil}`,
    `swimming=${p.swimming}`,
    `action=${state.action?.kind ?? "-"}`,
  ].filter(Boolean).join(" ");
}

/** 取指针锁（复用 input.mjs）；开火/瞄准前必须成功。 */
export async function ensurePointerLock(page, opts = {}) {
  return acquirePointerLock(page, opts);
}

/** 单发开火：mouse.down → holdMs → mouse.up；调用方必须已取指针锁并通过输入门禁。 */
export async function fireOnce(page, { holdMs = 60, settleMs = 120 } = {}) {
  const locked = await page.evaluate(() => { return Boolean(document.pointerLockElement); }).catch(() => false);
  await page.mouse.down();
  try {
    await page.waitForTimeout(holdMs);
  } finally {
    await page.mouse.up();
  }
  await page.waitForTimeout(settleMs);
  return { ok: locked, pointerLock: locked };
}

/** 持续开火（连射/压制）；finally 保证不卡键。 */
export async function holdFire(page, ms) {
  const locked = await page.evaluate(() => { return Boolean(document.pointerLockElement); }).catch(() => false);
  await page.mouse.down();
  try {
    await page.waitForTimeout(ms);
  } finally {
    await page.mouse.up();
  }
  return { ok: locked, pointerLock: locked, ms };
}

/** 右键瞄准：down=true 按住、down=false 松开（产品 RMB 长按肩射/点按开镜）。 */
export async function aim(page, down) {
  if (down) await page.mouse.down({ button: "right" });
  else await page.mouse.up({ button: "right" });
  return { ok: true, down: Boolean(down) };
}

/** 按动作键（reload/weapon1/weapon2/quick1..4/shoulder/crouch/melee/toggleWeapon）；按键取运行时 keymap。 */
export async function pressActionKey(page, action, { holdMs = 0, settleMs = 150 } = {}) {
  const key = await resolveActionKey(page, action);
  if (!key) return { ok: false, reason: `no-key:${action}` };
  if (holdMs > 0) {
    await page.keyboard.down(key);
    try { await page.waitForTimeout(holdMs); } finally { await page.keyboard.up(key); }
  } else {
    await page.keyboard.press(key);
  }
  await page.waitForTimeout(settleMs);
  return { ok: true, action, key };
}

/**
 * 把背包备弹数量查询并归一化（setup）：不足用 `gmGiveItemWithClaim` 补差，过多用 `gmRemoveItem` 减差，
 * 再轮询 `g.p.inv` 数量收敛到目标值，避免用例依赖账号历史残留/写死初始弹数。
 * 返回 `{ ok, before, after, give, removed, phase }`；补发走 pending 签收时 phase!=="direct"，由调用方复核身份。
 */
export async function ensureAmmoReserve(page, ammoId, target, { timeoutMs = 100_000 } = {}) {
  if (!ammoId) return { ok: false, reason: "no-ammo-id", before: null, after: null };
  const targetCount = Number(target);
  if (!Number.isFinite(targetCount) || targetCount < 0) return { ok: false, reason: "bad-reserve-target", before: null, after: null };
  const readCount = async () => {
    const st = await readCombatState(page);
    if (!st.ok) return null;
    return Number(st.bag?.[ammoId] ?? 0);
  };
  const before = await readCount();
  if (before == null) return { ok: false, reason: "state-unavailable", before: null, after: null };
  let give = null;
  let removed = null;
  let phase = null;
  if (before < targetCount) {
    let giveCount = targetCount - before;
    // 联机待领签收按“新增堆叠格子”判断落袋：目标与背包已有同类堆叠合并时会一直判未落袋。
    // 先清空已有堆叠，再把目标数量作为独立新堆叠补发（用后由 cleanup 恢复基线）。
    if (before > 0) {
      const rmBefore = await gmRemoveItem(page, { itemId: ammoId, count: before }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      if (rmBefore?.ok) { giveCount = targetCount; removed = rmBefore; }
    }
    give = await gmGiveItemWithClaim(page, ammoId, giveCount, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    phase = give?.phase ?? null;
    if (!give?.ok) return { ok: false, reason: `give:${give?.reason ?? give?.phase ?? "failed"}`, before, after: await readCount(), give, removed, phase };
  } else if (before > targetCount) {
    removed = await gmRemoveItem(page, { itemId: ammoId, count: before - targetCount }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    if (!removed?.ok) return { ok: false, reason: `remove:${removed?.error ?? "failed"}`, before, after: await readCount(), give, removed, phase };
  }
  const waited = await pollUntil(readCount, (n) => n === targetCount, {
    label: `ammo-reserve-${ammoId}=${targetCount}`, timeoutMs: 12_000, pollMs: 150,
  });
  return {
    ok: waited.ok && waited.value === targetCount,
    before, after: waited.value ?? waited.last ?? await readCount(),
    give, removed, phase,
    reason: waited.ok ? null : `reserve-not-${targetCount}`,
  };
}

/**
 * 把背包内弹药类物品恢复到测试前基线（GM 前置用后归一）：
 * 多余用 gmRemoveItem 直接销毁；不足用 gmGiveItemWithClaim 补回（rare，await 完整上限）。
 */
export async function restoreBagItems(page, baseline = {}, { ids = null, timeoutMs = 30_000 } = {}) {
  const st = await readCombatState(page);
  if (!st.ok) return { ok: false, reason: "state-unavailable", actions: [] };
  const wantIds = ids ?? ["pistol_ammo_1", "mp_ammo_1", "rifle_ammo_1", "shotgun_ammo_1"];
  const actions = [];
  for (const id of wantIds) {
    const want = Number(baseline?.[id] ?? 0) || 0;
    const have = Number(st.bag?.[id] ?? 0) || 0;
    if (have === want) continue;
    if (have > want) {
      const rm = await gmRemoveItem(page, { itemId: id, count: have - want }, { retries: 2, retryMs: 700 })
        .catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      actions.push({ action: `gm.removeItem(${id},${have - want})`, ok: rm?.ok === true, error: rm?.error ?? null });
    } else {
      const diff = want - have;
      const give = await gmGiveItemWithClaim(page, id, diff, { timeoutMs })
        .catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
      actions.push({ action: `gm.giveItemWithClaim(${id},${diff})`, ok: give?.ok === true, phase: give?.phase ?? null, reason: give?.reason ?? null });
    }
  }
  const after = await readCombatState(page);
  return { ok: actions.every((a) => a.ok), actions, before: st.bag ?? {}, after: after?.bag ?? null };
}

/** 倒地放弃：长按 vehicle 键 ≥ GIVE_UP_HOLD_SEC（键盘路径）；返回按键与实际按住时长。 */
export async function giveUpDowned(page, { holdMs = Math.ceil(GIVE_UP_HOLD_SEC * 1000) + 300 } = {}) {
  const key = await resolveActionKey(page, "vehicle");
  if (!key) return { ok: false, reason: "no-key:vehicle" };
  await page.keyboard.down(key);
  try { await page.waitForTimeout(holdMs); } finally { await page.keyboard.up(key); }
  return { ok: true, key, holdMs, requiredMs: GIVE_UP_HOLD_SEC * 1000 };
}

/**
 * GM 强制角色状态（normal | downed | dead）。
 * 实现已收敛到 `flows/gm-extra.mjs#gmPlayerState`（`scene.sim.apply` + `SIM_COMMAND_KIND_PLAYER_STATE`），
 * 此处仅再导出，避免两处实现漂移。仅 setup/恢复用；不得用于制造被测断言值。
 */
export { gmPlayerState } from "./gm-extra.mjs";
