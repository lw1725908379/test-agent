/**
 * b00-dev-b00-11：ROW-481（RN-1127-0111 住宅门 / RN-1127-0112 仓库门）门锁进入业务助手（DEV-B00-11 独占）。
 *
 * 复用 door/multi-option/loot-interact/gm 等公共 flow，只做本 WI 组合：
 *   - 按 zoneType/zoneName 运行时候选门 + 资源预算 registryKey（只选未消费门）；
 *   - 选门时要求门所在 zone 内有未搜刮/未隐藏的室内可交互目标（住宅 city_container / 仓库类 city_safe+cargo 等）；
 *   - 找可用开启选项（force/silent/key/lockpick，blocked 为空）：RoomKey/VipKey 门按 resolveKeyIdForLock GM 补齐 1 把钥匙；
 *   - 真实组选世界菜单 + 按交互键执行（失败才 actMenu 交互桥兜底并记录 via）；等门 unlocked/open；
 *   - enterThroughDoor + zoneAt 核对进入室内；prepareCityLootStand 探测室内目标菜单可打开。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import { pressActionKey } from "./combat.mjs";
import {
  pickDoor, readDoor, standAtDoor, enterThroughDoor, readZoneAt, resolveKeyIdForLock, readDoorEvents,
} from "./door.mjs";
import { readMenuModel, selectWorldActionByState } from "./multi-option.mjs";
import { actMenu } from "./ui-bridge.mjs";
import { readInvCount } from "./loot-state.mjs";
import { gmEnsureItemCount } from "./gm.mjs";
import { ensureCriminal } from "./mask.mjs";
import { listCityLootTargets, prepareCityLootStand } from "./loot-interact.mjs";
import { registryKey, isConsumed, markConsumed } from "./resource-budget.mjs";

/** 读 zone 内可用（enabled、非 hidden、未 looted）的交互目标列表（城市战利品统一枚举）。 */
export async function readZoneTargets(page, zoneId, kinds = null) {
  const all = await listCityLootTargets(page, kinds);
  return (all ?? []).filter((t) => t.zone === zoneId && t.enabled !== false && t.hidden !== true && t.looted !== true);
}

/** 按运行时过滤选未消费门（registryKey 预算），返回 fresh 候选。 */
export async function pickFreshDoors(page, doorFilter, doorOpts = {}) {
  const picked = await pickDoor(page, { mustLocked: true, limit: 240, ...doorOpts });
  if (!picked.ok) return { ok: false, reason: picked.reason ?? "no-matching-door", fresh: [], tried: [], sample: [] };
  const matched = picked.doors.filter(doorFilter);
  const fresh = [];
  const tried = [];
  for (const d of matched) {
    const key = await registryKey(page, "door", d.doorId);
    if (isConsumed(key)) {
      tried.push({ id: d.doorId, zone: d.zone, name: d.zoneName, reason: "consumed-before" });
      continue;
    }
    fresh.push({ ...d, regKey: key });
  }
  const sample = picked.doors.slice(0, 10).map((d) => ({
    id: d.doorId, zoneType: d.zoneType, zoneName: d.zoneName, lock: d.lock, breakable: d.breakable,
  }));
  return {
    ok: fresh.length > 0,
    reason: fresh.length ? null : (matched.length ? "all-consumed" : "no-matching-door"),
    fresh, tried, sample,
    matchedCount: matched.length,
    totalDoors: picked.doors.length,
  };
}

/**
 * 选未消费且门所在 zone 内有足够可用室内目标的门（住宅门/仓库类门）。
 * 返回 { ok, door, targets, tried }。
 */
export async function pickDoorWithInterior(page, { doorFilter, doorOpts = {}, kinds, minCount = 1 }) {
  const res = await pickFreshDoors(page, doorFilter, doorOpts);
  if (!res.ok) return { ok: false, reason: res.reason, tried: res.tried ?? [], sample: res.sample ?? [] };
  const tried = [...(res.tried ?? [])];
  for (const d of res.fresh) {
    const targets = await readZoneTargets(page, d.zone, kinds);
    if (targets.length < minCount) {
      tried.push({ id: d.doorId, zone: d.zone, name: d.zoneName, reason: `no-fresh-interior(${targets.length})` });
      continue;
    }
    return { ok: true, door: d, targets, tried };
  }
  return { ok: false, reason: "no-door-with-interior", tried, sample: res.sample };
}

/**
 * 逐门站位并等待可用开启选项（optionIds 中 blocked==null；room key 门需先 GM 补钥匙）。
 * 返回 { ok, door, model, option, stand, tried }。
 */
export async function findDoorOption(page, candidates, optionIds, { waitMs = 4_500 } = {}) {
  const tried = [];
  for (const d of candidates) {
    const stand = await standAtDoor(page, d.interId).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!stand.ok) { tried.push({ id: d.doorId, reason: `stand:${stand.reason ?? "failed"}` }); continue; }
    const deadline = Date.now() + waitMs;
    let model = null;
    let opt = null;
    while (Date.now() < deadline) {
      model = await readMenuModel(page, d.interId);
      opt = (model?.options ?? []).find((o) => optionIds.includes(o.id) && o.blocked == null) ?? null;
      if (opt) break;
      await page.waitForTimeout(250);
    }
    if (opt) return { ok: true, door: d, model, option: opt, stand, tried };
    tried.push({
      id: d.doorId,
      reason: `no-option:${(model?.options ?? []).map((o) => `${o.id}:${o.blocked ?? "ok"}${o.missingTool ? "/missingTool" : ""}`).join(",") || "empty"}`,
    });
  }
  return { ok: false, tried };
}

/**
 * 按产品菜单选项开门：优先真实滚轮选中 + 真实交互键（guard.act aliveProbe:false）；
 * 选中失败才 actMenu("inter:<doorInterId>", option) 兜底并记录 via。轮询门 unlocked&&open。
 */
export async function activateDoorOption(page, door, optionId, { testInfo = null, timeoutMs = 20_000 } = {}) {
  let via = "key";
  const selected = await selectWorldActionByState(page, optionId).catch(() => false);
  if (selected) {
    try {
      await act(page, async () => { await pressActionKey(page, "interact", { settleMs: 0 }); }, {
        allowPromptMenu: true, aliveProbe: false, testInfo, reason: `b00-11-door-${optionId}`,
      });
    } catch (error) {
      via = `key-failed:${String(error?.message ?? error).slice(0, 80)}`;
    }
  } else {
    via = "select-failed";
  }
  if (via !== "key") {
    const bridge = await actMenu(page, `inter:${door.interId}`, optionId).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    via = `${via}->actMenu:${bridge?.ok ? "ok" : `fail(${bridge?.reason ?? "unknown"})`}`;
  }
  const hit = await pollUntil(() => readDoor(page, door.doorId), (d) => Boolean(d?.unlocked && d?.open), {
    timeoutMs, pollMs: 200, label: `b00-11-door-open:${door.doorId}`, log: false,
  });
  const doorAfter = hit.value ?? (await readDoor(page, door.doorId).catch(() => null));
  const events = await readDoorEvents(page).catch(() => null);
  return { ok: Boolean(hit.ok && doorAfter?.unlocked && doorAfter?.open), via, doorAfter, events, reason: hit.ok ? null : "door-not-opened" };
}

/** 穿过门进入室内并用产品 zoneAt 校验（kind 按门所在 zone 的 kind 自动取）。 */
export async function enterDoorZone(page, door, { testInfo = null } = {}) {
  const enter = await enterThroughDoor(page, door).catch((e) => ({ ok: false, reason: String(e?.message ?? e), tried: [] }));
  if (!enter.ok) return { ok: false, reason: enter.reason ?? "enter-failed", enter };
  const zone = await readZoneAt(page, enter.zoneKind ?? "building");
  const matched = zone?.zoneId === door.zone;
  return { ok: matched, zone, zoneKind: enter.zoneKind ?? null, zoneMatched: matched, enter, reason: matched ? null : `zone-mismatch(${zone?.zoneId ?? "null"}!==${door.zone})` };
}

/** RoomKey/VipKey 类门：按产品字典解析钥匙 id 并 GM 补齐 1 把（记录基线供清理）。 */
export async function ensureDoorKey(page, door, { timeoutMs = 6_000 } = {}) {
  const keyId = resolveKeyIdForLock(door.lock);
  if (!keyId) return { ok: false, reason: `no-key-id(${door.lock ?? "null"})` };
  const before = await readInvCount(page, keyId);
  if (Number(before) > 0) return { ok: true, keyId, baseline: Number(before), granted: 0, setup: { ok: true, phase: "already" }, after: Number(before) };
  const setup = await gmEnsureItemCount(page, keyId, 1).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!setup.ok) return { ok: false, keyId, baseline: Number(before) || 0, granted: setup.granted ?? 0, setup, reason: setup.reason ?? "gm-give-key-failed" };
  const hit = await pollUntil(() => readInvCount(page, keyId), (n) => Number(n) >= 1, {
    timeoutMs, pollMs: 200, label: `b00-11-key-${keyId}`, log: false,
  });
  // pending_inbox 签收会离场重进（身份回 civilian）：拿到钥匙后复核红名，否则 key 选项会被阵营权限 blocked。
  let crim2 = null;
  if (setup.phase && setup.phase !== "already" && setup.phase !== "direct") {
    crim2 = await ensureCriminal(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  }
  const ok = Boolean(hit.ok && (!crim2 || crim2.ok === true));
  return {
    ok, keyId, baseline: setup.before ?? 0, granted: setup.granted ?? 1, setup,
    after: hit.value ?? null, crim2,
    reason: ok ? null : (!hit.ok ? "key-not-in-inventory" : `identity-restore-after-claim:${crim2?.reason ?? crim2?.method ?? "failed"}`),
  };
}

/**
 * 探测 zone 内可交互目标：从产品交互物枚举（enabled/未 hidden/未 looted）逐个 prepareCityLootStand
 * 验证站位+菜单就绪（只读菜单，不按 E、不搜刮）。
 */
export async function probeZoneInteractable(page, zoneId, kinds, { maxTries = 5 } = {}) {
  const targets = await readZoneTargets(page, zoneId, kinds);
  const ordered = [...targets].sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live)));
  const tried = [];
  for (const target of ordered.slice(0, maxTries)) {
    if (!Number.isFinite(Number(target.x)) || !Number.isFinite(Number(target.z))) {
      tried.push({ id: target.id, reason: "bad-coords" });
      continue;
    }
    const prep = await prepareCityLootStand(page, target, {
      distance: 1.2, requireMenu: true, timeoutMs: 5_000,
      menuPredicate: (m) => (m?.options ?? []).length > 0,
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
    tried.push({ id: target.id, kind: target.kind, ok: prep.ok, reason: prep.ok ? null : prep.reason ?? "not-ready" });
    if (prep.ok) {
      return {
        ok: true,
        count: targets.length,
        target: { id: target.id, kind: target.kind, label: target.label ?? null, live: Boolean(target.live) },
        menu: { title: prep.menu?.title ?? "", options: (prep.menu?.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })) },
        tried,
      };
    }
  }
  return {
    ok: false, count: targets.length, tried,
    targets: targets.slice(0, 8).map((t) => ({ id: t.id, kind: t.kind, label: t.label ?? null, live: Boolean(t.live) })),
  };
}

/** 成功后登记门已消费（同 epoch 预算）。 */
export function markDoorConsumed(door, meta = {}) {
  if (door?.regKey) markConsumed(door.regKey, { doorId: door.doorId, zone: door.zone, ...meta });
}
