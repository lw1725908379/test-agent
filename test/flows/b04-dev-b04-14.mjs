/**
 * b04-dev-b04-14（ROW-229）专属 flow：执勤 Tab 受限+配发装备核对、巡警电脑/门（破门+悄悄开锁）被限、合法证物没收。
 * 复用 b04-dev-b04-10（readPermState/pressEAndObserve/commandInteract/switchPermIdentity）、
 * b04-dev-b04-11（observeBlockedAttempt）、b04-dev-b04-13（probeBlockedLootTarget/runPoliceRefillFull）、
 * b04-dev-b04-01（readPoliceState/expectedLoadout/equipMatchesGear/kitDiff）、b04-dev-b04-04（tabRestrictedOnDuty）、
 * b04-dev-b04-06（readCustodyState/spawnTrackedBots）、g1-dev-g1-02/03（真实开火）与 door/b00-09（门读取）。
 *
 * 产品依据（D:/codes/redname @ e33eb722bb，只读）：
 * - 执勤 Tab：core/systems/playerBagAccess.ts:33-56 bagOpenBlock(police)=NOTICE.bagRestricted「个人物品取用受限」；
 *   ui/panels/inventory.ts:688-693 registerPanel("inventory").render：locked→toast(locked)+close()（背包界面不驻留）；
 *   render/input.ts:984-988 Tab toggle inventory。配发装备由 police/index.ts startDuty 整发（PATROL_STAGES）。
 * - 电脑：city/index.ts:1342-1400 computerRoleBlock→securityFactionBlockNotice("sec_usb_terminal",police)=notForPolice
 *   （security-blueprints sec_usb_terminal allowedFactions=["criminal"]）。
 * - 门：drops.ts:637-810：ordinary 门 options force/silent + lockpick；roleBlock=securityFactionBlockNotice(
 *   sec_door_ordinary_alarmed, police)=NOTICE.notForPolice（breakable_door defaults allowedFactions=["criminal"]）；
 *   begin 在 roleBlock 处直接返回原因，不 startAction、不扣 lockpick、不 noise/openDoor。
 * - 证物没收：drops.ts:390-505 registerInteraction("drop")：police + data.criminalLoot===true + 执勤（hasActivePoliceShift）
 *   → menu option id=seize 文本「没收」；duration=POLICE_SEIZE_SEC（police-identity-rules.json seizeSec=6）；
 *   begin{label:"没收中...",kind:"collect"}；done→settleHeistLoot + removeInter + bus.emit("policeSeized") →
 *   police/index.ts:3038 pay(g,"loot",amount) 入 shift.earnings。源码无客户端可见「警用容器」：custodySettlement.ts:20-31
 *   evidenceOf/logEvidence 仅用于上铐逮捕/送监内存审计列表；地面证物没收=读条 6s+掉落包移除+赏金入账（记 legacyCsvDiff/limitation）。
 * - 击倒→死亡：core/systems/downed.ts:193-213,322-394 致命伤先倒地（DOWN_HP=1 / downPool=150 / bleedoutSec=60）
 *   并挂 downed_<id> 交互点（世界菜单会遮挡后续开火）；到点按流血结算 kill → rules.ts:99-106 dropBotLoot；
 *   police-identity-rules.json:163-174 copVsDownedMult=0.2，继续打血池不经济 → 等产品流血结算死亡再收掉落。
 * - 配装/输入：ai/index.ts:230-242 botSpawnLoadout 按城市档位发护甲，真实开火预算需覆盖 100 HP + 护甲；
 *   render/input.ts:350-387 世界菜单不拦截锁鼠后的鼠标开火，倒地交互点弹出时开火门禁允许 prompt menu。
 * - 联机掉落内容：core/systems/boxes.ts:141-145 世界容器内容按打开者单独下发，客户端 drop.data.inv/cash 不保证同步；
 *   drops.ts:460-480 没收金额=5000+floor(otherValue*0.2) 经 police/index.ts:3038 入 shift.earnings →
 *   以没收动作前后 earnings 差值 > POLICE_REWARD.loot(5000) 作为掉落包非空权威证据。
 */
import { pollUntil } from "./poll.mjs";
import {
  readPermState, pressEAndObserve, commandInteract, switchPermIdentity, waitPermMenu, NOTICE,
} from "./b04-dev-b04-10.mjs";
import { probeBlockedLootTarget, runPoliceRefillFull } from "./b04-dev-b04-13.mjs";
import { readPoliceState, expectedLoadout, equipMatchesGear, kitDiff } from "./b04-dev-b04-01.mjs";
import { tabRestrictedOnDuty } from "./b04-dev-b04-04.mjs";
import { readCustodyState, spawnTrackedBots } from "./b04-dev-b04-06.mjs";
import { alignShotLane } from "./g1-dev-g1-03.mjs";
import { switchToWeaponSlot, fireG1StandingOnce } from "./g1-dev-g1-02.mjs";
import { pickDoor, readDoor, standAtDoor } from "./door.mjs";
import { listShopDoorCandidates, readDoorMenuState } from "./b00-dev-b00-09.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { gmEnsureItemCount } from "./gm.mjs";

const clip = (v, n = 360) => String(v ?? "").slice(0, n);
const LOOT_BASE_REWARD = 5000;
const callHook = async (hooks, name, payload) => {
  if (!hooks || typeof hooks[name] !== "function") return;
  await hooks[name](payload).catch(() => undefined);
};

/** RN-0297：执勤巡警真实按 Tab（受限 toast+面板不驻留）并核对配发装备/补给=当前套装配发。 */
export async function runPoliceTabRestricted(page, { testInfo = null, hooks = null, reason = "b04-14-tab" } = {}) {
  const before = await readPoliceState(page);
  if (!before.ok) return { ok: false, stage: "state", reason: before.reason ?? "police-state-unavailable", before };
  if (before.identity !== "police" || !before.police?.shift) {
    return { ok: false, stage: "identity", reason: `not-on-duty:${before.identity ?? "无"}`, before };
  }
  const shift = before.police.shift;
  const expected = expectedLoadout(shift.preset ?? "patrol", shift.stage ?? 0);
  await callHook(hooks, "onBefore", { state: before, expected });
  const tab = await tabRestrictedOnDuty(page, { testInfo }).catch((e) => ({ ok: false, restrictedToast: null, freshToasts: [], bagAfter: { panelVisible: null }, error: clip(e?.message ?? e, 140) }));
  const after = await readPoliceState(page);
  const equipped = equipMatchesGear(after?.equip ?? null, expected?.gear ?? {});
  const kit = kitDiff(after?.invCounts ?? {}, expected?.kit ?? {});
  const stillOnDuty = Boolean(after?.ok && after.identity === "police" && after.police?.shift);
  const ok = Boolean(
    tab.ok && tab.restrictedToast && after?.ok && stillOnDuty
    && equipped.ok && kit.ok
  );
  const out = {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`tab=${tab.ok}|toast=${tab.restrictedToast ?? "无"}|onDuty=${stillOnDuty}|equipDiffs=${JSON.stringify(equipped.diffs)}|kitDiffs=${JSON.stringify(kit.diffs)}`, 420),
    tab: {
      ok: tab.ok === true, restrictedToast: tab.restrictedToast ?? null,
      freshToasts: tab.freshToasts ?? [], inventorySeenTransient: tab.inventorySeenTransient === true,
      bagAfter: tab.bagAfter ?? null, error: tab.error ?? null,
    },
    expected,
    equipped, kit,
    before: {
      identity: before.identity, preset: shift.preset ?? null, stage: shift.stage ?? null,
      equip: before.equip, invCounts: before.invCounts,
    },
    after: {
      identity: after?.identity ?? null, shift: after?.police?.shift ? { preset: after.police.shift.preset ?? null, stage: after.police.shift.stage ?? null, earnings: after.police.shift.earnings ?? null } : null,
      equip: after?.equip ?? null, invCounts: after?.invCounts ?? null,
    },
  };
  await callHook(hooks, "onAfter", out);
  return out;
}

/**
 * RN-0298 门段：执勤巡警站到 ordinary 上锁门（可破门）前 → 菜单 force/lockpick 均 blocked=海湾巡警无法使用 →
 * 真实按 E/ctl.interact(force/lockpick) 被拒 → 门 unlocked/open/stuckOpen 不变、开锁器计数不变。
 */
export async function runPoliceDoorDenied(page, {
  testInfo = null, test = null, hooks = null, reason = "b04-14-door", maxTry = 8, ensureLockpick = true,
} = {}) {
  const beforeState = await readPoliceState(page);
  if (!beforeState.ok) return { ok: false, stage: "state", reason: beforeState.reason ?? "police-state-unavailable", before: beforeState };
  if (beforeState.identity !== "police" || !beforeState.police?.shift) {
    return { ok: false, stage: "identity", reason: `not-on-duty:${beforeState.identity ?? "无"}`, before: beforeState };
  }
  let lockpickBefore = Number(beforeState.invCounts?.lockpick ?? 0) || 0;
  let lockpickSetup = { attempted: false, ok: true, before: lockpickBefore, after: lockpickBefore, phase: "already" };
  if (ensureLockpick && lockpickBefore < 1) {
    const g = await gmEnsureItemCount(page, "lockpick", 1, { timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
    lockpickSetup = { attempted: true, ok: g.ok === true, before: g.before ?? lockpickBefore, after: g.after ?? null, phase: g.phase ?? null, reason: g.reason ?? null };
    let st = await readPoliceState(page);
    if (!(st.ok && st.identity === "police" && st.police?.shift)) {
      const sw = await switchPermIdentity(page, "police", { timeoutMs: 12_000 });
      lockpickSetup.restorePolice = { ok: sw.ok, reason: sw.reason ?? null };
      st = await readPoliceState(page);
    }
    lockpickBefore = Number(st?.invCounts?.lockpick ?? 0) || 0;
  }
  // 运行时选 ordinary 上锁可破门：优先商店门外部门，失败回退 door.pickDoor
  const shop = await listShopDoorCandidates(page, { mode: "ordinary" }).catch(() => ({ ok: false, doors: [] }));
  let candidates = Array.isArray(shop?.doors) ? shop.doors : [];
  if (!candidates.length) {
    const picked = await pickDoor(page, { lock: "ordinary", breakable: true, mustLocked: true, limit: 120 }).catch(() => ({ ok: false, doors: [] }));
    candidates = (picked?.doors ?? []).map((d) => ({ ...d }));
  }
  const tried = [];
  let chosen = null;
  for (const d of candidates.slice(0, Math.max(maxTry * 3, 12))) {
    if (tried.filter((x) => !x.standOk).length >= 2 && tried.filter((x) => x.standOk).length >= maxTry) break;
    const stand = await standAtDoor(page, d.interId).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 120) }));
    if (!stand.ok) { tried.push({ id: d.doorId, standOk: false, reason: stand.reason ?? "stand-failed" }); continue; }
    const menu = await readDoorMenuState(page, d.interId).catch(() => null);
    const opts = menu?.options ?? [];
    const force = opts.find((o) => o.id === "force" || o.id === "silent") ?? null;
    const lockpick = opts.find((o) => o.id === "lockpick") ?? null;
    const allBlockedPolice = Boolean(force && lockpick && /海湾巡警无法使用/.test(String(force.blocked ?? "")) && /海湾巡警无法使用/.test(String(lockpick.blocked ?? "")));
    tried.push({ id: d.doorId, standOk: true, options: opts.map((o) => `${o.id}:${o.text}:${o.blocked ?? "ok"}`), allBlockedPolice });
    if (!allBlockedPolice) continue;
    chosen = { door: d, stand, menu };
    break;
  }
  if (!chosen) {
    return {
      ok: false, stage: tried.some((t) => t.standOk) ? "state" : "input",
      reason: clip(`no-prepared-ordinary-door(tried=${JSON.stringify(tried).slice(0, 420)})`, 440),
      tried, lockpickBefore, lockpickSetup,
    };
  }
  const { door, stand, menu } = chosen;
  const interId = door.interId;
  const beforeDoor = await readDoor(page, door.doorId);
  const beforeView = await readPermState(page, interId);
  const menuBefore = { title: menu.title, options: menu.options, selectedId: menu.selectedId ?? null };
  await callHook(hooks, "onMenu", { door, stand, menu: menuBefore, doorState: beforeDoor, view: beforeView, lockpickBefore, lockpickSetup });
  let pressError = null;
  const press = await pressEAndObserve(page, interId, {
    test, testInfo, reason: `${reason}-e`, before: beforeView, waitAction: false, settleMs: 760,
  }).catch((e) => ({ ok: false, pressOk: false, actionSeen: false, action: null, toastsAdded: [], state: null, error: clip(e?.message ?? e, 140) }));
  if (press?.error) pressError = press.error;
  const cmdForce = await commandInteract(page, interId, { option: "force" }).catch((e) => ({ ack: null, ret: null, reason: clip(e?.message ?? e, 120) }));
  const cmdLockpick = await commandInteract(page, interId, { option: "lockpick" }).catch((e) => ({ ack: null, ret: null, reason: clip(e?.message ?? e, 120) }));
  await page.waitForTimeout(260).catch(() => undefined);
  const afterDoor = await readDoor(page, door.doorId);
  const afterMenu = await readDoorMenuState(page, interId).catch(() => null);
  const afterView = await readPermState(page, interId);
  const afterPolice = await readPoliceState(page);
  const lockpickAfter = Number(afterPolice?.invCounts?.lockpick ?? NaN);
  const doorIntact = Boolean(
    beforeDoor && afterDoor
    && afterDoor.unlocked === false && afterDoor.open === false && afterDoor.stuckOpen !== true
  );
  const lockpickUnchanged = Number.isFinite(lockpickBefore) && Number.isFinite(lockpickAfter) && lockpickAfter === lockpickBefore;
  const noAction = press?.actionSeen !== true && !afterView?.action && !press?.state?.action;
  const ackForceText = `${cmdForce.ack ?? ""} ${cmdForce.ret ?? ""}`.trim();
  const ackLockText = `${cmdLockpick.ack ?? ""} ${cmdLockpick.ret ?? ""}`.trim();
  const ok = Boolean(doorIntact && lockpickUnchanged && noAction);
  const out = {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`doorIntact=${doorIntact}|lockpick=${lockpickBefore}->${lockpickAfter}|noAction=${noAction}|pressErr=${pressError ?? press?.error ?? "无"}`, 420),
    door: { id: door.doorId, interId, lock: door.lock, breakable: door.breakable, zone: door.zone, zoneName: door.zoneName ?? null, exterior: door.exterior ?? null },
    stand: { ok: stand.ok, mode: stand.mode ?? null },
    menu: menuBefore,
    afterMenu: { title: afterMenu?.title ?? "", options: afterMenu?.options ?? [] },
    press: {
      ok: press?.ok === true, pressOk: press?.pressOk === true, guardReason: press?.guardReason ?? null,
      actionSeen: press?.actionSeen === true, action: press?.action ?? null, toastsAdded: press?.toastsAdded ?? [],
      error: pressError ?? press?.error ?? null,
    },
    cmd: {
      force: { ack: cmdForce.ack ?? null, ret: cmdForce.ret ?? null, ackText: ackForceText },
      lockpick: { ack: cmdLockpick.ack ?? null, ret: cmdLockpick.ret ?? null, ackText: ackLockText },
    },
    before: { doorState: beforeDoor, lockpickCount: lockpickBefore, action: beforeView?.action ?? null, toasts: beforeView?.toasts ?? [] },
    after: {
      doorState: afterDoor, lockpickCount: Number.isFinite(lockpickAfter) ? lockpickAfter : null,
      action: afterView?.action ?? press?.state?.action ?? null, identity: afterPolice?.identity ?? null,
      toasts: press?.state?.toasts ?? afterView?.toasts ?? [],
    },
    doorIntact, lockpickUnchanged, noAction,
    lockpickSetup, tried,
  };
  await callHook(hooks, "onAfter", { door, out });
  return out;
}

/** 扫描场景内当前 criminalLoot===true 的掉落包（证物），可按 id 过滤。 */
export async function readDropSnapshot(page, dropId = null) {
  return page.evaluate((wantId) => {
    const root = window.__game;
    const g = root?.link?.g ?? root;
    const l = g?.loc ?? null;
    if (!l) return { ok: false, reason: "no-scene", drops: [], found: null };
    const seen = new Map();
    const add = (it) => {
      if (!it || it.id == null || seen.has(it.id)) return;
      const d = it.data ?? {};
      if (it.kind !== "drop" || d.criminalLoot !== true) return;
      if (it.enabled === false || it.hidden === true) return;
      const slots = Array.isArray(d.inv?.slots) ? d.inv.slots : [];
      const inv = {};
      let slotsFilled = 0;
      for (const s of slots) {
        if (s && s.id) { inv[s.id] = (inv[s.id] ?? 0) + (Number(s.n) || 1); slotsFilled += 1; }
      }
      const cashN = Number.isFinite(Number(d.cash?.n)) ? Number(d.cash.n) : (Number.isFinite(Number(d.cash)) ? Number(d.cash) : 0);
      const gy = (() => { try { return Number(l.grid?.groundAt?.(Number(it.x), Number(it.z))); } catch { return null; } })();
      const y = Number.isFinite(Number(it.y)) ? Number(it.y) : (Number.isFinite(Number(it.yOffset)) ? Number(it.yOffset) : (Number.isFinite(gy) ? gy : 0.2));
      seen.set(it.id, {
        id: String(it.id), kind: "drop", label: it.label ?? null, zone: it.zone ?? null,
        x: Number(it.x), y: Number(y), z: Number(it.z),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 1.6,
        live: true, inv, invCount: Object.values(inv).reduce((a, b) => a + b, 0), slotsFilled, cashN,
        from: d.from ?? null,
      });
    };
    if (Array.isArray(l.inter)) for (const it of l.inter) add(it);
    if (l.interById && typeof l.interById.values === "function") for (const it of l.interById.values()) add(it);
    if (Array.isArray(l.def?.inter)) for (const it of l.def.inter) add(it);
    const drops = [...seen.values()].map((d) => (wantId ? (d.id === wantId ? { ...d, selected: true } : { ...d, selected: false }) : d));
    const found = wantId ? (drops.find((d) => d.selected) ?? null) : (drops[0] ?? null);
    return { ok: true, drops, found, count: drops.length };
  }, dropId).catch((e) => ({ ok: false, reason: `eval-error:${String(e?.message ?? e).slice(0, 120)}`, drops: [], found: null, count: 0 }));
}

/**
 * RN-0299 证物没收段：GM 刷 1 个 camper 并冻结（setup）→ 巡警产品武器真实开火击倒→产品流血结算死亡 → 红名死亡掉落
 * drop(criminalLoot=true) 出现 → 站到掉落包读取「没收」option → 真实按 E 进入「没收中...」(collect 6s) →
 * 轮询掉落包移除 + shift.earnings 增加 >0。
 */
export async function runPoliceEvidenceSeize(page, {
  testInfo = null, test = null, hooks = null, reason = "b04-14-seize", maxShots = 30, dropTimeoutMs = 12_000, seizeTimeoutMs = 14_000,
} = {}) {
  const beforePolice = await readPoliceState(page);
  if (!beforePolice.ok) return { ok: false, stage: "state", reason: beforePolice.reason ?? "police-state-unavailable", before: beforePolice };
  if (beforePolice.identity !== "police" || !beforePolice.police?.shift) {
    return { ok: false, stage: "identity", reason: `not-on-duty:${beforePolice.identity ?? "无"}`, before: beforePolice };
  }
  const earningsBefore = Number(beforePolice.police.shift.earnings ?? 0) || 0;
  const spawn = await spawnTrackedBots(page, "camper", 1, { freeze: true, timeoutMs: 8_000 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140), spawned: [] }));
  if (!spawn.ok || !spawn.spawned?.length) {
    return { ok: false, stage: "spawn", reason: `spawn-camper-failed:${spawn.reason ?? "unknown"}`, spawn, earningsBefore };
  }
  const bot = spawn.spawned[0];
  const botId = bot.id;
  await callHook(hooks, "onSpawned", { bot, spawn, earningsBefore });
  let lane = await alignShotLane(page, botId, { distance: 3.2 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
  if (!lane?.ok) lane = await alignShotLane(page, botId, { distance: 2.6 }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
  if (!lane?.ok) {
    return { ok: false, stage: "lane", reason: `no-shot-lane:${lane?.reason ?? "unknown"}`, spawn, botId, lane, earningsBefore };
  }
  const weapon = await switchToWeaponSlot(page, 0, { testInfo, reason: `${reason}-weapon` }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
  const shots = [];
  let dead = false;
  let lastHp = null;
  let downedState = null;
  let bleedout = null;
  for (let i = 0; i < maxShots; i += 1) {
    const cur = await readCustodyState(page);
    const t = (cur?.chars ?? []).find((c) => c.id === botId) ?? null;
    lastHp = t?.hp ?? lastHp;
    if (!t || t.alive === false || (t.hp != null && t.hp <= 0)) { dead = true; break; }
    if (t.downed === true) { downedState = t; break; }
    const shot = await fireG1StandingOnce(page, { testInfo, target: { id: botId }, reason: `${reason}-shot-${i + 1}`, allowPromptMenu: true }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140) }));
    shots.push({
      attempt: i + 1, ok: shot?.ok === true, reason: shot?.reason ?? shot?.input?.reason ?? null,
      ammoBefore: shot?.ammoBefore ?? null, ammoAfter: shot?.ammoAfter ?? null,
      damage: shot?.hit?.damage ?? null, damaged: shot?.hit?.damaged === true,
    });
    await page.waitForTimeout(180).catch(() => undefined);
    const after = await readCustodyState(page);
    const t2 = (after?.chars ?? []).find((c) => c.id === botId) ?? null;
    lastHp = t2?.hp ?? lastHp;
    if (!t2 || t2.alive === false || (t2.hp != null && t2.hp <= 0)) { dead = true; break; }
    if (t2.downed === true) { downedState = t2; break; }
  }
  await callHook(hooks, "onKilled", { botId, dead, shots, lastHp, lane, weapon });
  if (!dead && downedState) {
    const remainingSec = Math.max(0, Number(downedState.action?.dur ?? 60) - Number(downedState.action?.t ?? 0));
    const timeoutMs = Math.min(75_000, Math.max(8_000, remainingSec * 1000 + 8_000));
    const started = Date.now();
    let last = null;
    while (Date.now() - started < timeoutMs) {
      const cur = await readCustodyState(page);
      last = (cur?.chars ?? []).find((c) => c.id === botId) ?? null;
      lastHp = last?.hp ?? lastHp;
      if (!last || last.alive === false || (last.hp != null && last.hp <= 0)) { dead = true; break; }
      await page.waitForTimeout(300).catch(() => undefined);
    }
    bleedout = { ok: dead, remainingSec, timeoutMs, waitedMs: Date.now() - started, lastDowned: last?.downed === true, lastHp };
  }
  if (!dead) {
    return { ok: false, stage: "kill", reason: `camper-not-dead(shots=${shots.length},lastHp=${lastHp ?? "?"})`, spawn, botId, lane, weapon, shots, earningsBefore };
  }
  // 等红名死亡掉落 drop(criminalLoot=true) 出现在客户端
  let dropSnap = null;
  const tDrop = Date.now();
  while (Date.now() - tDrop < dropTimeoutMs) {
    const snap = await readDropSnapshot(page);
    if (snap.ok && snap.drops.length > 0) { dropSnap = snap; break; }
    await page.waitForTimeout(200).catch(() => undefined);
  }
  if (!dropSnap?.drops?.length) {
    return { ok: false, stage: "drop", reason: `no-criminalLoot-drop(shots=${shots.length})`, spawn, botId, lane, weapon, shots, earningsBefore };
  }
  const drop = dropSnap.drops[0];
  const dropId = drop.id;
  await callHook(hooks, "onDropSpawned", { drop, dropSnap, botId });
  const target = { id: dropId, kind: "drop", label: drop.label, x: drop.x, y: drop.y, z: drop.z, radius: drop.radius ?? 1.6, zone: drop.zone ?? null };
  const prep = await prepareCityLootStand(page, target, {
    distance: 1.2, requireMenu: true, timeoutMs: 6_000,
    menuPredicate: (m) => (m?.options ?? []).some((o) => o.id === "seize"),
  }).catch((e) => ({ ok: false, reason: clip(e?.message ?? e, 140), target }));
  if (!prep.ok) {
    return { ok: false, stage: prep.reason?.startsWith("no-stand") || prep.reason?.startsWith("tp:") ? "input" : "state", reason: `drop-stand-failed:${prep.reason ?? "unknown"}`, drop, dropId, spawn, botId, shots, lane, weapon, earningsBefore };
  }
  const view = await readPermState(page, dropId);
  const seizeOpt = (view?.menuModel?.options ?? []).find((o) => o.id === "seize") ?? null;
  const snapBefore = await readDropSnapshot(page, dropId);
  const beforeDrop = snapBefore.found ?? drop;
  await callHook(hooks, "onMenu", { drop: beforeDrop, view, prep, seizeOpt, dropId });
  const policeAtSeize = await readPoliceState(page).catch(() => null);
  const earningsAtSeize = Number(policeAtSeize?.police?.shift?.earnings ?? 0) || 0;
  const press = await pressEAndObserve(page, dropId, {
    test, testInfo, reason: `${reason}-e`, before: view, waitAction: true, actionTimeoutMs: 3_200,
  }).catch((e) => ({ ok: false, pressOk: false, actionSeen: false, action: null, state: null, error: clip(e?.message ?? e, 140) }));
  let via = press?.actionSeen ? "E" : null;
  let fallbackCmd = null;
  if (!press?.actionSeen) {
    fallbackCmd = await commandInteract(page, dropId, { option: "seize" }).catch((e) => ({ ack: null, ret: null, reason: clip(e?.message ?? e, 120) }));
    via = "command";
  }
  let actionSeen = press?.action ?? null;
  let dropGone = false;
  let finalPolice = null;
  let finalDropSnap = null;
  let seizingNotified = false;
  const tSeize = Date.now();
  while (Date.now() - tSeize < seizeTimeoutMs) {
    finalDropSnap = await readDropSnapshot(page, dropId);
    finalPolice = await readPoliceState(page);
    const earningsNow = Number(finalPolice?.police?.shift?.earnings ?? 0) || 0;
    const acting = Boolean(finalPolice?.char?.action);
    if (!actionSeen && finalPolice?.char?.action) {
      const a = finalPolice.char.action;
      actionSeen = { kind: a.kind ?? null, label: a.label ?? null, t: a.t ?? null, dur: a.dur ?? null, method: a.method ?? null, targetId: a.targetId ?? null };
    }
    if (!seizingNotified && actionSeen) {
      seizingNotified = true;
      await callHook(hooks, "onSeizing", { actionSeen, dropId, via, police: finalPolice });
    }
    if (!finalDropSnap?.found && !acting && earningsNow > earningsBefore) { dropGone = true; break; }
    await page.waitForTimeout(220).catch(() => undefined);
  }
  if (!finalDropSnap) finalDropSnap = await readDropSnapshot(page, dropId);
  if (!finalPolice) finalPolice = await readPoliceState(page);
  const earningsAfter = Number(finalPolice?.police?.shift?.earnings ?? 0) || 0;
  const earningsDelta = earningsAfter - earningsBefore;
  const seizureDelta = earningsAfter - earningsAtSeize;
  const hadLoot = Boolean(beforeDrop && seizureDelta > LOOT_BASE_REWARD);
  const actionOk = Boolean(actionSeen && (actionSeen.kind === "collect" || /没收/.test(String(actionSeen.label ?? ""))));
  const ok = Boolean(seizeOpt && !seizeOpt.blocked && actionOk && dropGone && earningsDelta > 0 && hadLoot);
  const out = {
    ok, stage: ok ? "done" : "result",
    reason: ok ? null : clip(`opt=${JSON.stringify(seizeOpt)}|action=${JSON.stringify(actionSeen)}|dropGone=${dropGone}|seizureDelta=${seizureDelta}|earningsDelta=${earningsDelta}|hadLoot=${hadLoot}|via=${via}`, 460),
    bot: { id: botId, name: bot.name ?? null, faction: bot.faction ?? null, frozen: bot.frozen === true },
    spawn: { ok: spawn.ok === true, freeze: spawn.freeze ?? [], reason: spawn.reason ?? null },
    lane: { ok: lane?.ok === true, reason: lane?.reason ?? null },
    weapon: { ok: weapon?.ok === true, reason: weapon?.reason ?? null },
    shots, lastHp, downedState, bleedout,
    drop: { id: dropId, label: beforeDrop?.label ?? drop.label ?? null, from: beforeDrop?.from ?? null, invCount: beforeDrop?.invCount ?? null, cashN: beforeDrop?.cashN ?? null, slotsFilled: beforeDrop?.slotsFilled ?? null, x: drop.x, z: drop.z, zone: drop.zone ?? null },
    prep: { ok: prep.ok === true, stand: prep.stand ?? null, target: prep.target ?? null },
    menu: { title: view?.menuModel?.title ?? "", options: view?.menuModel?.options ?? [], option: seizeOpt, domOpen: view?.interaction?.domOpen === true },
    press: { ok: press?.ok === true, actionSeen: press?.actionSeen === true, action: press?.action ?? null, ms: press?.ms ?? null, error: press?.error ?? null },
    fallbackCmd: fallbackCmd ? { ack: fallbackCmd.ack ?? null, ret: fallbackCmd.ret ?? null } : null,
    via,
    actionSeen,
    dropGone,
    afterDropPresent: finalDropSnap?.found ? true : false,
    earningsBefore, earningsAfter, earningsDelta, earningsAtSeize, seizureDelta,
    hadLoot,
    after: { identity: finalPolice?.identity ?? null, shift: finalPolice?.police?.shift ? { preset: finalPolice.police.shift.preset ?? null, stage: finalPolice.police.shift.stage ?? null, earnings: finalPolice.police.shift.earnings ?? null } : null },
  };
  await callHook(hooks, "onAfter", out);
  return out;
}

export default {
  NOTICE,
  runPoliceTabRestricted,
  runPoliceDoorDenied,
  readDropSnapshot,
  runPoliceEvidenceSeize,
  // 再导出本波复用点，便于 spec 直接按行引用
  probeBlockedLootTarget,
  runPoliceRefillFull,
  waitPermMenu,
};
