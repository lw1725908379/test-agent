/**
 * b00-dev-b00-07：ROW-477 maskUp 时序 / 中途输入探测 / 警局内戴面具能力 flow（DEV-B00-07 独占）。
 *
 * 复用现有链：mask（readMaskState/waitMaskUp/waitActionGone/ensureCivilian/ensureCriminal）、combat（readCombatState/ensurePointerLock/ammoIdOf）、
 * gm（gmEquipWeapon/gmIdentity/gmWeaponState/gmRemoveWeapon/gmCleanupItemToBaseline）、action-prep（prepareOpenSpot）、
 * stand（readInteractable/resolveStand）、start（precheckStandPoint/tpToPoint）、poll（pollUntil）。
 *
 * 产品契约（D:\codes\redname，只读）：
 * - maskUp：player.ts:880-905（dur=MASK_UP_SEC=3，entities.ts:574；t 从 0 推进；done 才 putOnMask→criminal）；
 *   期间 identity 仍 civilian；fireBlock 对 civilian 直接拒绝（combat.ts:1243-1258）。
 * - 连按 T：player.ts:872-878 maskActionBlock 遇 busyAction → 现在无法操作；X = shoulder（controls.ts:70 / input.ts:1204-1206）。
 * - 警局：police/index.ts:169-170 注释「戴面具只看换身份冷却与拘留；身处警局不再拦」，registerMaskBlock(cooldownBlock)；
 *   Miami zone `police`（kind=building,type=police,name=大都会海湾警署）内含 policedesk 交互点。
 * - gmEquipWeapon 对 civilian 会自动 putOnMask（tools.ts:441-462）；setup 后必须 GM switchIdentity 回 civilian 再测 maskUp。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { readMaskState, waitMaskUp } from "./mask.mjs";
import { readCombatState, ammoIdOf } from "./combat.mjs";
import {
  gmEquipWeapon, gmIdentity, gmWeaponState, gmRemoveWeapon, gmCleanupItemToBaseline,
} from "./gm.mjs";
import { readInteractable, resolveStand } from "./stand.mjs";
import { readZoneAt } from "./door.mjs";
import { precheckStandPoint, tpToPoint } from "./start.mjs";
import { readActionState } from "./input.mjs";

/** 轮询身份到目标值（状态驱动，不把未知当成功）。 */
export async function waitIdentity(page, want, { timeoutMs = 10_000, pollMs = 150 } = {}) {
  const res = await pollUntil(
    () => readMaskState(page),
    (s) => Boolean(s && s.identity === want),
    { timeoutMs, pollMs, label: `identity-${want}` },
  );
  return { ok: res.ok, state: res.last ?? (await readMaskState(page)), ms: res.ms };
}

/**
 * 为「装备中尝试开火」准备平民持枪基线：
 * - 记录装备/背包基线；无武器槽时 `gmEquipWeapon`（产品会顺手 putOnMask → 红名）；
 * - 无论是否新发，随后 GM `switchIdentity("civilian")` 切回平民并轮询；
 * - 返回武器槽 ammo / lastShotT / bagBefore 与 cleanup 所需 granted/weaponId。
 */
export async function prepareCivilianWeaponBaseline(page, { weaponId = "dp9_mk1", timeoutMs = 12_000 } = {}) {
  const weaponBefore = await gmWeaponState(page);
  const combatBefore = await readCombatState(page);
  const bagBefore = combatBefore.ok ? { ...(combatBefore.bag ?? {}) } : {};
  const existing = (weaponBefore?.weapons ?? []).find((w) => w && w.id && Number(w.ammo) > 0) ?? null;
  if (weaponBefore.armed && !existing) {
    // 账号原有武器槽但弹药为 0：不覆盖账号武器，交给调用方按 inventory 前置 skip。
    return {
      ok: false, reason: "armed-weapon-no-ammo", granted: false, weaponId, ammoId: ammoIdOf(weaponId),
      ammo: 0, lastShotT: combatBefore.ok ? combatBefore.player.lastShotT : null,
      active: combatBefore.ok ? combatBefore.active : null, bagBefore,
      weaponBefore: weaponBefore?.weapons ?? null, weapon: null, state: combatBefore,
    };
  }
  const targetId = existing?.id ?? weaponId;
  let granted = false;
  let equip = null;
  if (!existing) {
    equip = await gmEquipWeapon(page, targetId).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
    granted = true;
    // 等装备结果落回客户端（gmEquipWeapon 对 civilian 会先 putOnMask 再 refreshLoadout/setActive），避免紧接着切 civilian 的竞争
    await pollUntil(
      () => gmWeaponState(page),
      (s) => Boolean(s?.ok && s.armed && (s.weapons ?? []).some((w) => w && w.id === targetId)),
      { timeoutMs, pollMs: 150, label: "gm-weapon-landed" },
    ).catch(() => null);
  }
  const civ = await gmIdentity(page, "civilian").catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
  const civWait = await waitIdentity(page, "civilian", { timeoutMs, pollMs: 150 });
  const arsenalWait = await pollUntil(
    () => readCombatState(page),
    (s) => Boolean(s?.ok && s.player?.identity === "civilian" && (s.weapons ?? []).some((w) => w && w.id === targetId && Number(w.ammo) > 0)),
    { timeoutMs, pollMs: 150, label: "civilian-weapon-baseline" },
  );
  const state = arsenalWait.last ?? (await readCombatState(page));
  const slotIndex = state?.ok ? (state.weapons ?? []).findIndex((w) => w && w.id === targetId && Number(w.ammo) > 0) : -1;
  const weapon = slotIndex >= 0 ? state.weapons[slotIndex] : null;
  const ammoId = ammoIdOf(targetId);
  return {
    ok: Boolean(civWait.ok && arsenalWait.ok && weapon),
    reason: !civWait.ok ? "identity-civilian-not-confirmed"
      : !arsenalWait.ok ? "weapon-or-ammo-missing-after-civilian-switch"
        : null,
    granted, weaponId: targetId, ammoId, slotIndex, weapon,
    ammo: weapon ? Number(weapon.ammo) : null,
    lastShotT: state?.ok ? state.player.lastShotT : null,
    active: state?.ok ? state.active : null,
    bagBefore, weaponBefore: weaponBefore?.weapons ?? null,
    equip, civ, state,
  };
}

/** 清理平民持枪基线：仅回收本次 GM 新发的武器 + 弹药差（gmCleanupItemToBaseline），不删除账号原有物品。 */
export async function cleanupCivilianWeaponBaseline(page, setup) {
  const out = { ok: true, actions: [] };
  if (!setup) return out;
  if (setup.granted) {
    const rm = await gmRemoveWeapon(page, setup.weaponId).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
    out.actions.push({ action: `gmRemoveWeapon(${setup.weaponId})`, ok: rm?.ok === true, error: rm?.error ?? null });
    if (rm?.ok === false) out.ok = false;
  }
  if (setup.ammoId) {
    const baseline = Number(setup.bagBefore?.[setup.ammoId] ?? 0) || 0;
    const restored = await gmCleanupItemToBaseline(page, setup.ammoId, baseline, { timeoutMs: 15_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    out.actions.push({ action: `gmCleanupItemToBaseline(${setup.ammoId},${baseline})`, ok: restored?.ok === true, after: restored?.after ?? null, reason: restored?.reason ?? null });
    if (restored?.ok === false) out.ok = false;
  }
  out.state = await readCombatState(page);
  return out;
}

/**
 * 轮询到 maskUp 进入「剩余时间」窗口：返回 { ok, state, remaining, ms }。
 * 用于 RN-1127-0097 在装备中即将结束时尝试开火（默认窗口 0.05..0.35s，动作总长 3s）。
 * 身份/面具字段的时点由用例断言核对，不在等待谓词里预置口径，避免产品行为差异被误判成输入前置不足。
 */
export async function waitMaskUpNearEnd(page, {
  minRemaining = 0.05, maxRemaining = 0.35, timeoutMs = 4_500, pollMs = 25,
} = {}) {
  const res = await pollUntil(
    () => readMaskState(page),
    (s) => {
      if (!s || s.action?.kind !== "maskUp") return false;
      const dur = Number(s.action.dur);
      const t = Number(s.action.t);
      if (!Number.isFinite(dur) || !Number.isFinite(t)) return false;
      const left = dur - t;
      return left >= minRemaining && left <= maxRemaining;
    },
    { timeoutMs, pollMs, log: true, label: "maskup-near-end" },
  );
  const state = res.last ?? (await readMaskState(page));
  const remaining = state?.action?.kind === "maskUp"
    ? Number(state.action.dur) - Number(state.action.t) : null;
  return { ok: res.ok, state, remaining, ms: res.ms, samples: res.samples };
}

/** 在 maskUp 期间尝试按鼠标左键开火一次（短按 40ms，不移动鼠标）；返回按键前后状态。 */
export async function attemptFireDuringMask(page, { holdMs = 40, settleMs = 80 } = {}) {
  const beforeClick = await readMaskState(page);
  let lockOk = false;
  try {
    lockOk = Boolean(await page.evaluate(() => { return Boolean(document.pointerLockElement); }));
  } catch { lockOk = false; }
  await page.mouse.down().catch(() => undefined);
  try { await page.waitForTimeout(holdMs); } finally { await page.mouse.up().catch(() => undefined); }
  if (settleMs > 0) await page.waitForTimeout(settleMs);
  const afterClick = await readMaskState(page);
  return { beforeClick, afterClick, pointerLock: lockOk };
}

/**
 * RN-1127-0099 探测：maskUp 期间依次尝试移动（W 300ms）、连按 T、按 X，并在每步采样 identity/masked/action/toast。
 * 不预设中断规则，只采集产品真实状态。
 */
export async function probeMaskUpInputs(page, { test, testInfo, reason = "ROW-477-maskup-probe" } = {}) {
  const samples = [];
  const snap = async (tag) => {
    const [mask, actState, view] = await Promise.all([
      readMaskState(page),
      readActionState(page),
      page.evaluate(() => {
        return {
          shoulder: window.__view?.shoulder ?? null,
          hudText: [...document.querySelectorAll(".hud-toasts *")].map((e) => (e.innerText || e.textContent || "").trim()).filter(Boolean).slice(-3),
        };
      }).catch(() => ({ shoulder: null, hudText: [] })),
    ]);
    const row = {
      tag,
      identity: mask?.identity ?? null,
      masked: mask?.masked ?? null,
      actionKind: mask?.action?.kind ?? null,
      actionT: mask?.action?.t ?? null,
      actionDur: mask?.action?.dur ?? null,
      x: actState?.x ?? null,
      z: actState?.z ?? null,
      hudActionOn: mask?.hudAction?.on === true,
      shoulder: view?.shoulder ?? null,
      toasts: [...new Set([...(mask?.toasts ?? []), ...(view?.hudText ?? [])])].slice(-4),
    };
    samples.push(row);
    return row;
  };

  const start = await snap("start");
  const pos0 = { x: start.x, z: start.z };
  await page.keyboard.down("w").catch(() => undefined);
  await page.waitForTimeout(300);
  await page.keyboard.up("w").catch(() => undefined);
  const afterMove = await snap("after-move");
  const moved = (Number.isFinite(pos0.x) && Number.isFinite(afterMove.x))
    ? +Math.hypot(afterMove.x - pos0.x, afterMove.z - pos0.z).toFixed(3) : null;

  // 连按 T：玩家键走 guard.act（非移动键 aliveProbe:false）
  await act(page, () => page.keyboard.press("t"), { test, testInfo, reason: `${reason}-press-t`, aliveProbe: false, allowPromptMenu: true })
    .catch(() => undefined);
  const afterT = await snap("after-repeat-t");

  const shoulderBefore = await page.evaluate(() => { return window.__view?.shoulder ?? null; }).catch(() => null);
  await act(page, () => page.keyboard.press("x"), { test, testInfo, reason: `${reason}-press-x`, aliveProbe: false, allowPromptMenu: true })
    .catch(() => undefined);
  await page.waitForTimeout(150);
  const afterX = await snap("after-press-x");
  const shoulderAfter = await page.evaluate(() => { return window.__view?.shoulder ?? null; }).catch(() => null);

  return {
    start, afterMove, afterT, afterX, moved,
    shoulderBefore, shoulderAfter,
    shoulderFlipped: shoulderBefore !== null && shoulderAfter !== null && shoulderBefore !== shoulderAfter,
    samples,
  };
}

/** 运行时定位 Miami 警局 zone（kind=building，type=police 或 name 含警署/警局）。 */
export async function readPoliceZone(page) {
  return page.evaluate(() => {
    const l = window.__game?.loc;
    const zones = Array.isArray(l?.def?.zones) ? l.def.zones : [];
    const z = zones.find((q) => q?.kind === "building" && (q.type === "police" || /警署|警局/.test(String(q.name ?? ""))));
    if (!z) return null;
    return {
      id: z.id, name: z.name ?? null, type: z.type ?? null, kind: z.kind ?? null,
      parent: z.parent ?? null, x0: Number(z.x0), x1: Number(z.x1), z0: Number(z.z0), z1: Number(z.z1),
    };
  }).catch(() => null);
}

async function zoneIsPolice(zone, policeZone) {
  if (!zone) return false;
  if (policeZone?.id && zone.zoneId === policeZone.id) return true;
  if (zone.zoneType === "police") return true;
  return /警署|警局/.test(String(zone.zoneName ?? ""));
}

/** 在警局 zone 内找一个可站落点（zone 内网格采样 + precheckStandPoint + tpToPoint + zoneAt 回读）。 */
export async function standInPoliceZone(page, policeZone) {
  if (!policeZone?.id) return { ok: false, reason: "no-police-zone" };
  const pts = await page.evaluate((cfg) => {
    const l = window.__game?.loc;
    if (!l) return [];
    const out = [];
    const step = 1.5;
    for (let x = cfg.x0 + 1; x <= cfg.x1 - 1; x += step) {
      for (let z = cfg.z0 + 1; z <= cfg.z1 - 1; z += step) {
        if (l.zoneAt?.(x, z, "building")?.id !== cfg.id) continue;
        let gy = null;
        try { gy = l.grid?.groundAt?.(x, z); } catch { gy = null; }
        if (!Number.isFinite(Number(gy))) continue;
        try {
          if (l.grid?.circleBlocked?.(x, z, 0.35, Number(gy) + 0.05)) continue;
          if (l.grid?.resolveCircle?.({ x, z }, 0.35, Number(gy) + 0.05, Number(gy) + 1.6)) continue;
        } catch { continue; }
        out.push({ x: +Number(x).toFixed(2), z: +Number(z).toFixed(2), y: +Number(gy).toFixed(2) });
        if (out.length >= 90) return out;
      }
    }
    return out;
  }, policeZone).catch(() => []);
  const tried = [];
  for (const p of pts.slice(0, 24)) {
    const check = await precheckStandPoint(page, p).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 80) }));
    if (!check.ok) { tried.push({ ...p, reason: `precheck:${check.reason ?? "fail"}` }); continue; }
    const tp = await tpToPoint(page, check.point ?? p, { tolX: 2, tolZ: 2.5, tolY: 1.2 });
    if (!tp.ok) { tried.push({ ...p, reason: `tp:${tp.reason ?? "fail"}` }); continue; }
    const zone = await readZoneAt(page, "building");
    if (await zoneIsPolice(zone, policeZone)) {
      return { ok: true, point: check.point ?? p, tp, zone, tried, via: "zone-grid-tp" };
    }
    tried.push({ ...p, reason: `zone:${zone?.zoneId ?? "null"}/${zone?.zoneName ?? "?"}` });
  }
  return { ok: false, reason: "no-stand-in-police-zone", tried };
}

/**
 * 准备「警局范围内」站位：优先 policedesk 交互点 resolveStand（真实站位/朝向/prompt），回读 zone 校验为警局；
 * 若落点不在警局 zone 内，则在 police zone 内网格采样 TP（不写死坐标）。
 */
export async function preparePoliceStationSpot(page, { policeZone = null } = {}) {
  const pz = policeZone ?? (await readPoliceZone(page));
  if (!pz) return { ok: false, reason: "no-police-zone", zone: null, tried: [] };
  const desk = await page.evaluate(() => {
    const l = window.__game?.loc;
    const list = Array.isArray(l?.inter) ? l.inter : [];
    const live = list.find((it) => it && it.kind === "policedesk" && it.enabled !== false && it.hidden !== true);
    if (!live) return null;
    return { id: live.id, kind: live.kind, label: live.label ?? null, zone: live.zone ?? null, x: Number(live.x), z: Number(live.z) };
  }).catch(() => null);
  const tried = [];
  if (desk?.id) {
    const target = (await readInteractable(page, desk.id)) ?? desk;
    const stand = await resolveStand(page, target, { dists: [1.2, 1.6, 2.2], strict: false });
    if (stand.ok) {
      const zone = await readZoneAt(page, "building");
      tried.push({ via: "policedesk-resolveStand", ok: true, zoneId: zone?.zoneId ?? null });
      if (await zoneIsPolice(zone, pz)) {
        return { ok: true, via: "policedesk-resolveStand", policeZone: pz, target, stand, zone, tried };
      }
      tried.push({ via: "policedesk-outside-zone", zoneId: zone?.zoneId ?? null, zoneName: zone?.zoneName ?? null });
    } else {
      tried.push({ via: "policedesk-stand-fail", reason: stand.reason ?? "unknown" });
    }
  } else {
    tried.push({ via: "no-policedesk" });
  }
  const grid = await standInPoliceZone(page, pz);
  tried.push(...(grid.tried ?? []).slice(0, 6));
  if (grid.ok) return { ok: true, via: grid.via, policeZone: pz, target: desk, stand: null, zone: grid.zone, point: grid.point, tried };
  return { ok: false, reason: grid.reason ?? "no-stand-in-police-zone", policeZone: pz, zone: null, tried };
}
