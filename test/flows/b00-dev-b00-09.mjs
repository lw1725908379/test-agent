/**
 * b00-dev-b00-09：ROW-479 商店门三路径（钥匙/开锁器/破门）flow（DEV-B00-09 独占）。
 *
 * 复用现有链：door（readDoor/readMenuModel/standAtDoor/enterThroughDoor/readZoneAt/resolveKeyIdForLock）、
 * multi-option（readMenuModel/readMenuPrompt/selectWorldActionByState）、guard.act、resource-budget（registryKey/isConsumed）、
 * gm（gmGiveItemWithClaim/gmRemoveItem/gmReadInvCount/gmCleanupItemToBaseline）、poll。
 *
 * 产品契约（D:\codes\redname，只读）：
 * - 门菜单 drops.ts:627-712：hasKey → {id:"key",text:"开锁"}；ordinary → {id:"force",text:"破门（触发警报/无警报）"} + {id:"lockpick",text:"悄悄开锁 (n)"}；
 *   按 E 执行当前选中项，ordinary 门默认首项通常是 force，锁匠路径必须先用滚轮/方向选中 lockpick。
 * - done（drops.ts:713-803）：key 扣 key 物品 + openDoor("key",false)；lockpick 只扣 1 个开锁器（location.ts:5558-5562）无 noise，openDoor("lockpick",false)；
 *   force 调 loc.noise(..., "crash") + openDoor("force", true) → stuckOpen=true。
 * - 门状态：location.ts:1917-1932 openDoor：unlocked=true、open=true、city manual/hold → 常开；进入室内用 zoneAt(x,z,"building")。
 * - 联机下客户端 bus doorOpened / loc.noise 观察不可靠（ROW-114 经验）→ 仅作 summary/info。
 */
import { pollUntil } from "./poll.mjs";
import { act } from "./guard.mjs";
import {
  readDoor, readZoneAt, resolveKeyIdForLock, enterThroughDoor, standAtDoor, readDoorEvents,
} from "./door.mjs";
import { readMenuModel, readMenuPrompt, readWorldMenuState, selectWorldActionByState } from "./multi-option.mjs";
import { readMaskState } from "./mask.mjs";
import {
  gmGiveItemWithClaim, gmRemoveItem, gmReadInvCount, gmCleanupItemToBaseline,
} from "./gm.mjs";
import { isConsumed, registryKey } from "./resource-budget.mjs";

export const SHOP_ZONE_TYPES = Object.freeze([
  "jewelry", "electronics", "convenience", "pharmacy", "gearshop",
  "cafe", "coffee", "burger", "bar", "club", "gas",
]);

/**
 * 运行时枚举「商店建筑（zone.kind=building, parent=null, type∈shop）的锁定门」候选（不写死门 id/坐标）。
 * mode:
 *   - "key"：lock 前缀 RoomKey/VipKey（需对应钥匙/门禁卡，3s 开锁）；
 *   - "ordinary"：lock=ordinary、breakable=true（门 alarmId 由 doorAlarmId 解析；有/无警报均可走 force/lockpick，lockpick 无 noise 不拉警，force 可能拉警仅记录）。
 * 排序：外部门（门中心在 zone 矩形外或贴近边界）优先，其次 edgeDist。
 */
export async function listShopDoorCandidates(page, { mode = "ordinary", excludeIds = [] } = {}) {
  return page.evaluate((cfg) => {
    const l = window.__game?.loc;
    if (!l) return { ok: false, reason: "no-scene", doors: [] };
    const zones = new Map((l.def?.zones ?? []).map((z) => [z.id, z]));
    const shop = new Set(cfg.shopTypes);
    const excluded = new Set(cfg.excludeIds ?? []);
    const out = [];
    for (const d of l.doors?.values?.() ?? []) {
      if (!d || d.unlocked) continue;
      if (excluded.has(d.id)) continue;
      const lock = String(d.lock ?? "");
      if (cfg.mode === "key") {
        if (!/^(?:RoomKey|VipKey)/.test(lock)) continue;
      } else {
        if (lock !== "ordinary" || !d.breakable) continue;
      }
      const zone = d.zone ? zones.get(d.zone) ?? null : null;
      if (!zone || zone.kind !== "building" || zone.parent != null || !shop.has(zone.type)) continue;
      const interId = "door:" + d.id;
      const it = l.getInter?.(interId) ?? (Array.isArray(l.inter) ? l.inter.find((o) => o.id === interId) : null) ?? null;
      if (!it || it.enabled === false || it.hidden === true) continue;
      const s = d.solid ?? null;
      const cx = Number.isFinite(Number(it.x)) ? Number(it.x) : (s ? (s.x0 + s.x1) / 2 : NaN);
      const cz = Number.isFinite(Number(it.z)) ? Number(it.z) : (s ? (s.z0 + s.z1) / 2 : NaN);
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
      const inside = cx >= zone.x0 && cx <= zone.x1 && cz >= zone.z0 && cz <= zone.z1;
      const dx = Math.max(zone.x0 - cx, cx - zone.x1, 0);
      const dz = Math.max(zone.z0 - cz, cz - zone.z1, 0);
      const edgeDist = +Math.hypot(dx, dz).toFixed(2);
      out.push({
        doorId: d.id, interId, lock, breakable: Boolean(d.breakable), alarmId: d.alarmId ?? null,
        zone: d.zone ?? null, zoneType: zone.type ?? null, zoneName: zone.name ?? null,
        x: +cx.toFixed(2), z: +cz.toFixed(2),
        radius: Number.isFinite(Number(it.radius)) ? Number(it.radius) : 2.3,
        label: it.label ?? "门",
        exterior: !inside, edgeDist, unlocked: Boolean(d.unlocked), open: Boolean(d.open), stuckOpen: Boolean(d.stuckOpen),
      });
    }
    out.sort((a, b) => (Number(b.exterior) - Number(a.exterior)) || (b.edgeDist - a.edgeDist) || String(a.doorId).localeCompare(String(b.doorId)));
    return { ok: out.length > 0, reason: out.length ? null : "no-matching-shop-door", doors: out };
  }, { mode, shopTypes: SHOP_ZONE_TYPES, excludeIds }).catch((e) => ({ ok: false, reason: `eval-err:${String(e?.message ?? e).slice(0, 80)}`, doors: [] }));
}

/**
 * 选一扇未被 registry 消费且未被本 test 用过的商店门。
 * 返回 { ok, door, tried, candidates }；key 模式下额外校验 resolveKeyIdForLock 能解析到 keyId。
 */
export async function pickFreshShopDoor(page, { mode = "ordinary", excludeIds = [] } = {}) {
  const list = await listShopDoorCandidates(page, { mode, excludeIds });
  if (!list.ok) return { ok: false, reason: list.reason ?? "no-shop-door", door: null, tried: [], candidates: 0 };
  const tried = [];
  for (const d of list.doors) {
    const regKey = await registryKey(page, "door", d.doorId).catch(() => null);
    if (regKey && isConsumed(regKey)) { tried.push({ id: d.doorId, reason: "consumed-before" }); continue; }
    if (mode === "key") {
      const keyId = resolveKeyIdForLock(d.lock);
      if (!keyId) { tried.push({ id: d.doorId, lock: d.lock, reason: "no-key-id" }); continue; }
      return { ok: true, door: { ...d, regKey, keyId }, tried, candidates: list.doors.length };
    }
    return { ok: true, door: { ...d, regKey, keyId: null }, tried, candidates: list.doors.length };
  }
  return { ok: false, reason: "no-fresh-shop-door", door: null, tried, candidates: list.doors.length };
}

/** 读门菜单（模型+DOM+产品世界菜单选中态）。 */
export async function readDoorMenuState(page, interId) {
  const [model, dom, menu] = await Promise.all([
    readMenuModel(page, interId),
    readMenuPrompt(page),
    readWorldMenuState(page),
  ]);
  return {
    ok: Boolean(model && (model.options?.length ?? 0) > 0),
    title: model?.title ?? "",
    options: (model?.options ?? []).map((o) => ({
      id: o.id ?? null, text: String(o.text ?? ""), blocked: o.blocked == null ? null : String(o.blocked),
      missingTool: o.missingTool === true,
    })),
    dom,
    selectedId: menu?.selectedId ?? null,
    menuOptions: menu?.options ?? [],
    menuOpen: menu?.open === true,
  };
}

/**
 * 在世界菜单里显式选中目标 option（真实滚轮，产品 __loop.input.option 为准），然后按 E 执行。
 * 返回 { ok, selected, before, after, press }；
 */
export async function selectDoorOptionAndPressE(page, interId, optionId, {
  test, testInfo, reason = "ROW-479-door-action",
} = {}) {
  const before = await readDoorMenuState(page, interId);
  if (!before.ok || !before.options.some((o) => o.id === optionId)) {
    return { ok: false, stage: "menu", reason: `option-missing:${optionId}`, before };
  }
  let selected = before.selectedId === optionId;
  if (!selected) {
    selected = await selectWorldActionByState(page, optionId, 8).catch(() => false);
  }
  const after = await readDoorMenuState(page, interId);
  const picked = after.selectedId === optionId || selected;
  if (!picked) return { ok: false, stage: "select", reason: `select-failed:${optionId}`, before, after };
  await act(page, () => page.keyboard.press("e"), {
    test, testInfo, reason, allowPromptMenu: true, aliveProbe: false,
  });
  return { ok: true, selected: after.selectedId ?? optionId, before, after, press: "e" };
}

/**
 * 轮询门动作 + 门状态：记录是否观察到 action（unlock/breach）以及门最终 unlocked&&open（force 还需 stuckOpen）。
 * 返回 { ok, door, actionSeen, actionKinds, ms, samples }。
 */
export async function observeDoorOutcome(page, doorId, { timeoutMs = 12_000, pollMs = 120 } = {}) {
  const actionKinds = [];
  let actionSeen = false;
  let lastDoor = null;
  const res = await pollUntil(
    async () => {
      const [door, mask] = await Promise.all([readDoor(page, doorId), readMaskState(page)]);
      lastDoor = door;
      const kind = mask?.action?.kind ?? null;
      if (kind) {
        actionSeen = true;
        if (!actionKinds.includes(kind)) actionKinds.push(kind);
      }
      return { door, actionKind: kind, hudActionOn: mask?.hudAction?.on === true };
    },
    (x) => Boolean(x?.door && x.door.unlocked && x.door.open),
    { timeoutMs, pollMs, label: `door-outcome-${doorId}` },
  );
  const finalDoor = res.last?.door ?? lastDoor ?? (await readDoor(page, doorId));
  return {
    ok: Boolean(res.ok && finalDoor?.unlocked && finalDoor?.open),
    door: finalDoor, actionSeen, actionKinds, ms: res.ms, samples: res.samples,
  };
}

/** 将某物品数量精确归一为 target（GM setup）：不足补发（带 pending 签收）、超出删除；返回基线/phase 供恢复。 */
export async function normalizeInvExact(page, itemId, target, { timeoutMs = 100_000 } = {}) {
  const baseline = await gmReadInvCount(page, itemId);
  if (baseline < 0) return { ok: false, reason: "state-unavailable", itemId, baseline, phase: null };
  const want = Math.max(0, Number(target) || 0);
  if (baseline === want) return { ok: true, itemId, baseline, current: baseline, phase: "already" };
  if (baseline < want) {
    const diff = want - baseline;
    const give = await gmGiveItemWithClaim(page, itemId, diff, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), phase: "throw" }));
    if (!give.ok) return { ok: false, reason: `give:${give.reason ?? give.phase ?? "failed"}`, itemId, baseline, phase: give.phase ?? null, give };
    const waited = await pollUntil(() => gmReadInvCount(page, itemId), (n) => n >= want, { timeoutMs: 15_000, pollMs: 200, label: `inv-${itemId}>=${want}` });
    return { ok: waited.ok, reason: waited.ok ? null : `count-not-met(${waited.last}<${want})`, itemId, baseline, current: waited.last, phase: give.phase ?? null, give };
  }
  const excess = baseline - want;
  const rm = await gmRemoveItem(page, { itemId, count: excess }, { retries: 2, retryMs: 700 }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 120) }));
  if (!rm?.ok) return { ok: false, reason: `remove:${rm?.error ?? "failed"}`, itemId, baseline, phase: "remove", remove: rm };
  const waited = await pollUntil(() => gmReadInvCount(page, itemId), (n) => n <= want, { timeoutMs: 12_000, pollMs: 200, label: `inv-${itemId}<=${want}` });
  return { ok: waited.ok, reason: waited.ok ? null : `count-not-met(${waited.last}>${want})`, itemId, baseline, current: waited.last, phase: "remove", remove: rm };
}

/** 确保某物品数量 >= minCount（GM setup，缺多少补多少）；返回基线/phase。 */
export async function ensureInvAtLeast(page, itemId, minCount = 1, { timeoutMs = 100_000 } = {}) {
  const baseline = await gmReadInvCount(page, itemId);
  if (baseline < 0) return { ok: false, reason: "state-unavailable", itemId, baseline, phase: null };
  if (baseline >= minCount) return { ok: true, itemId, baseline, current: baseline, phase: "already" };
  const diff = minCount - baseline;
  const give = await gmGiveItemWithClaim(page, itemId, diff, { timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120), phase: "throw" }));
  if (!give.ok) return { ok: false, reason: `give:${give.reason ?? give.phase ?? "failed"}`, itemId, baseline, phase: give.phase ?? null, give };
  const waited = await pollUntil(() => gmReadInvCount(page, itemId), (n) => n >= minCount, { timeoutMs: 15_000, pollMs: 200, label: `inv-${itemId}>=${minCount}` });
  return { ok: waited.ok, reason: waited.ok ? null : `count-not-met(${waited.last}<${minCount})`, itemId, baseline, current: waited.last, phase: give.phase ?? null, give };
}

/** 回收/补齐 GM 物品到测试前基线（gmCleanupItemToBaseline 包装，统一记录）。 */
export async function cleanupInvToBaseline(page, itemId, baseline) {
  if (!itemId) return { ok: true, skipped: "no-item" };
  return gmCleanupItemToBaseline(page, itemId, Number(baseline ?? 0), { timeoutMs: 20_000 })
    .catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
}

/** 读城门 run 的警报/通缉摘要（只读，用于静音路径前后对比；无 run 返回 null）。 */
export async function readAlarmBudget(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
    if (!run) return null;
    return {
      alarmPending: Number(run.alarmPending ?? 0),
      wanted: Number(run.wanted ?? 0),
      points: Number(run.points ?? 0),
    };
  }).catch(() => null);
}

/** 穿过门进入建筑内部并回读 zone（readZoneAt building）。 */
export async function enterAndReadZone(page, door) {
  const enter = await enterThroughDoor(page, door);
  if (!enter.ok) return { ok: false, reason: enter.reason ?? "enter-failed", enter, zone: null };
  let zone = null;
  const waited = await pollUntil(
    () => readZoneAt(page, enter.zoneKind ?? "building"),
    (z) => Boolean(z && z.zoneId === door.zone),
    { timeoutMs: 3_000, pollMs: 150, label: `enter-zone-${door.zone}` },
  );
  zone = waited.last ?? (await readZoneAt(page, enter.zoneKind ?? "building"));
  return { ok: Boolean(zone && zone.zoneId === door.zone), enter, zone, zoneKind: enter.zoneKind };
}
