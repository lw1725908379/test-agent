/**
 * loot-interact：城市搜刮/破解/展柜/散件用例共享 helper（ROW-160..166）。
 * 只读产品状态 + 真实输入；GM 仅做 identity/scene、USB 前置（用例结束 remove 归一）与 tpToPoint 站位 setup。
 *
 * 产品事实（源码实读，2026-12-16）：
 *   - city_computer：E 破解 3s（action.kind="hack", label="充能中..."），完成写个人×单台 600s 冷却并 fillAccumulator("usb", n)；
 *     只增加 USB 槽 fill，不减少 USB 数量；冷却菜单返回「冷却中（剩余 ...）」blocked 选项。
 *   - city_display（Studio）：菜单唯一「砸开」option id="break"；bp.actionSec=0 时无读条，直接 broken=true/displayLeft=3；
 *     之后菜单 id="take"、多步直取 3 次（每次 1.5s，action.kind="collect"），不生成 _item_N 散件。
 *   - city_scatter（Studio）：预览标题取 data.reward 对应物品名；直取可能 dur=0；拾取后 hidden=true / looted=true。
 */
import fs from "node:fs";
import path from "node:path";
import { computeStand } from "../../packages/precise-interact/index.mjs";
import { tpToPoint } from "./start.mjs";
import { faceWithPrompt, readInReach } from "./stand.mjs";
import { readMenuModel, readMenuPrompt, readWorldMenuState, closeLootIfOpen } from "./multi-option.mjs";
import { readMaskState, waitActionGone, ensureCriminal } from "./mask.mjs";
import { pressE, waitLiveInter, findFarSpawnPoint, findFarStandPoint } from "./container.mjs";
import { act } from "./guard.mjs";
import { readAlarmSnapshot } from "./security-observe.mjs";
import { gmGiveItemWithClaim, gmRemoveItem } from "./gm.mjs";

export { readAlarmSnapshot };

const ROOT = path.resolve(import.meta.dirname, "../..");
const PRODUCT = path.resolve(ROOT, "..", "redname");

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; }
}

const ITEMS_RAW = readJson(path.join(PRODUCT, "shared", "dictionaries", "items-weapons.json"), { items: [] });
const ITEM_LIST = Array.isArray(ITEMS_RAW?.items) ? ITEMS_RAW.items : Object.values(ITEMS_RAW?.items ?? {});
const ITEM_BY_ID = new Map(ITEM_LIST.filter((entry) => entry?.id).map((entry) => [entry.id, entry]));

const BLUEPRINTS_RAW = readJson(path.join(PRODUCT, "shared", "dictionaries", "loot-blueprints.json"), { items: [] });
const BLUEPRINT_LIST = Array.isArray(BLUEPRINTS_RAW?.items) ? BLUEPRINTS_RAW.items : Object.values(BLUEPRINTS_RAW?.items ?? {});
const BLUEPRINT_BY_ID = new Map(BLUEPRINT_LIST.filter((entry) => entry?.id).map((entry) => [entry.id, entry]));
const BLUEPRINT_CATEGORIES = BLUEPRINTS_RAW?.categories ?? {};

const HEIST_RAW = readJson(path.join(PRODUCT, "shared", "dictionaries", "heist-event-rules.json"), { chains: [] });
const USB_CHAIN = (HEIST_RAW?.chains ?? []).find((chain) => chain?.id === "chain_computer_usb") ?? null;

export const LOOSE_CASH = Object.freeze({ id: "cash_1", label: "现金", amount: 200 });
export const USB_NAME = ITEM_BY_ID.get("usb")?.name ?? "USB 破解器";
export const USB_MAX_POINTS = Number(USB_CHAIN?.params?.usbMaxPoints ?? 5);
export const USB_HACK_SEC = Number(USB_CHAIN?.params?.hackSec ?? 3);
export const USB_COOLDOWN_REAL_SEC = Number(USB_CHAIN?.params?.cooldownRealSec ?? 600);
export const USB_NORMAL_POINTS = Number(USB_CHAIN?.params?.normalPoints ?? 1);
export const USB_HIGH_RISK_POINTS = Number(USB_CHAIN?.params?.highRiskPoints ?? 2);
export const USB_NEED = USB_MAX_POINTS;
export const GLASS_CASE_WHOLE = "#all";

export const DISPLAY_BLUEPRINTS = Object.freeze({
  electronics: { id: "bp_display_electronics", name: BLUEPRINT_BY_ID.get("bp_display_electronics")?.name ?? "数码展柜" },
  jewelry: { id: "bp_display_jewelry", name: BLUEPRINT_BY_ID.get("bp_display_jewelry")?.name ?? "珠宝展柜" },
});

export function resolveItemName(id) {
  if (!id) return null;
  if (id === LOOSE_CASH.id) return LOOSE_CASH.label;
  return ITEM_BY_ID.get(id)?.name ?? null;
}

export function resolveRewardName(id) {
  return resolveItemName(id);
}

export function blueprintName(id) {
  return BLUEPRINT_BY_ID.get(id)?.name ?? null;
}

export function blueprintCategoryDefaults(category) {
  return BLUEPRINT_CATEGORIES?.[category]?.defaults ?? null;
}

export function displayStepsOf(blueprintId) {
  const bp = BLUEPRINT_BY_ID.get(blueprintId);
  const defs = BLUEPRINT_CATEGORIES?.break_glass?.defaults;
  const steps = Number(bp?.overrides?.yield?.steps ?? defs?.yield?.steps ?? 3);
  const stepSec = Number(bp?.overrides?.yield?.stepSec ?? defs?.yield?.stepSec ?? 1.5);
  const actionSec = Number(bp?.overrides?.interact?.durationSec ?? defs?.interact?.durationSec ?? 0);
  const distanceM = Number(bp?.overrides?.interact?.distanceM ?? defs?.interact?.distanceM ?? 1.6);
  const keepDistanceM = Number(bp?.overrides?.interact?.keepDistanceM ?? defs?.interact?.keepDistanceM ?? 3.2);
  return { steps, stepSec, actionSec, distanceM, keepDistanceM };
}

/** 读 city run（兼容单机 g.s.sys.city.run 与联机座位 g.seat.sys.cityRun）。 */
export async function readRunState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const run = g?.s?.sys?.city?.run ?? g?.seat?.sys?.cityRun ?? null;
    if (!run) return null;
    const player = g?.p ?? g?.seat?.player ?? null;
    const cooldowns = {
      ...(run.usbCooldowns ?? {}),
      ...(player?.usbCooldowns ?? {}),
    };
    return {
      points: Number(run.points ?? 0),
      wanted: Number(run.wanted ?? 0),
      level: Number(run.level ?? 0),
      alarmPending: Number(run.alarmPending ?? 0),
      usbCooldowns: cooldowns,
      cooldownSources: {
        run: Object.keys(run.usbCooldowns ?? {}),
        player: Object.keys(player?.usbCooldowns ?? {}),
      },
    };
  }).catch(() => null);
}

/** 读玩家 USB 槽与个人冷却（只读，兼容 g.p / g.seat.player）。 */
export async function readUsbState(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const player = g?.p ?? g?.seat?.player ?? null;
    const slots = (player?.inv?.slots ?? []).map((slot, index) => {
      if (!slot || slot.id !== "usb") return null;
      const fill = Number(slot.fill ?? 0);
      const need = Number(slot.need ?? 5);
      return { slot: index, id: slot.id, n: Number(slot.n) || 0, fill, need };
    }).filter(Boolean);
    const cooldowns = {
      ...(g?.s?.sys?.city?.run?.usbCooldowns ?? {}),
      ...(g?.seat?.sys?.cityRun?.usbCooldowns ?? {}),
      ...(player?.usbCooldowns ?? {}),
    };
    return {
      slots,
      count: slots.reduce((sum, slot) => sum + slot.n, 0),
      slotCount: slots.length,
      fillTotal: slots.reduce((sum, slot) => sum + slot.fill, 0),
      fillable: slots.filter((slot) => slot.fill < (slot.need || 5)),
      cooldowns,
    };
  }).catch(() => null);
}

/**
 * 确保背包有可用 USB 破解器（fill < need）。
 * - 已有可充能 USB：直接复用，不 GM；
 * - 背包没有任何 USB：按用户授权 GM 发放 1 个，用例 finally 必须 remove 归一到基线；
 * - 既有 USB 全满或背包无空位：不做破坏性 GM 覆盖，返回不可用由用例 data-precondition skip。
 */
export async function ensureUsbForCase(page, { timeoutMs = 30_000 } = {}) {
  const before = await readUsbState(page);
  if (!before) return { ok: false, reason: "usb-oracle-invalid", gmGranted: false, before: null };
  if (before.fillable?.length > 0) return { ok: true, gmGranted: false, before, after: before };
  if (before.slotCount > 0) return { ok: false, reason: "usb-all-full", gmGranted: false, before };
  const inv = await inventorySnapshot(page);
  if (!inv) return { ok: false, reason: "inventory-oracle-invalid", gmGranted: false, before };
  if (inv.freeSlots < 1) return { ok: false, reason: "no-free-slot-for-usb", gmGranted: false, before, freeSlots: inv.freeSlots };
  const baselineCount = Number(before.count ?? 0);
  const give = await gmGiveItemWithClaim(page, "usb", 1, { timeoutMs });
  if (!give.ok) {
    const now = await readUsbState(page);
    if (Number(now?.count ?? 0) > baselineCount) {
      const cleanup = await removeGmUsb(page, baselineCount);
      if (!cleanup.ok) return { ok: false, reason: give.reason ?? give.give?.error ?? "gm-give-usb-failed", gmGranted: true, baselineCount, before, give, cleanup };
    }
    return { ok: false, reason: give.reason ?? give.give?.error ?? "gm-give-usb-failed", gmGranted: false, baselineCount, before, give };
  }
  let restored = null;
  if (give.phase && give.phase !== "direct") {
    // 离场重进签收后场景可能仍处于加载尾段：GM 身份恢复走管理端点（与 initSecurityCase 同口径），
    // 避免真实 T 键经 guardMapGate 在加载态长时间等待并退回地图（实测 2026-12-17 ROW-160 skip）。
    restored = await ensureCriminal(page, { preferReal: false, timeoutMs: 15_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    if (!restored?.ok) {
      const cleanup = await removeGmUsb(page, baselineCount);
      return { ok: false, reason: "identity-not-restored-after-usb-claim", gmGranted: !cleanup.ok, baselineCount, before, give, restored, cleanup };
    }
  }
  const afterWait = await waitState(
    page,
    readUsbState,
    (state) => Boolean(state && Number(state.count) >= baselineCount + 1 && state.fillable?.length > 0),
    { timeoutMs: 12_000, pollMs: 150 },
  );
  const after = afterWait.state ?? await readUsbState(page);
  if (!afterWait.ok) {
    const cleanup = await removeGmUsb(page, baselineCount);
    return { ok: false, reason: "usb-not-landed-or-full", gmGranted: !cleanup.ok, baselineCount, before, after, give, restored, cleanup };
  }
  return { ok: true, gmGranted: true, baselineCount, before, after, give, restored };
}

/** 清理本案经 GM 发放的 USB：只删本次新增 1 个，并轮询确认数量回到基线。 */
export async function removeGmUsb(page, baselineCount, { timeoutMs = 10_000, pollMs = 150 } = {}) {
  const target = Number(baselineCount ?? 0);
  const before = await readUsbState(page);
  if (!before) return { ok: false, action: "gmRemoveItem(usb,1)", target, reason: "usb-oracle-invalid" };
  if (Number(before.count ?? 0) <= target) {
    return { ok: true, action: "gmRemoveItem(usb,1)", target, skipped: "already-at-baseline", beforeCount: before.count, afterCount: before.count };
  }
  const remove = await gmRemoveItem(page, { itemId: "usb", count: 1 });
  if (!remove?.ok) return { ok: false, action: "gmRemoveItem(usb,1)", target, beforeCount: before.count, remove };
  const waited = await waitState(
    page,
    readUsbState,
    (state) => Boolean(state && Number(state.count) <= target),
    { timeoutMs, pollMs },
  );
  const after = waited.state ?? await readUsbState(page);
  return { ok: waited.ok && Number(after?.count ?? 0) <= target, action: "gmRemoveItem(usb,1)", target, beforeCount: before.count, afterCount: after?.count ?? null, remove };
}

/** 读玩家当前位置与可站立语义。 */
export async function readPlayerPosition(page) {
  return page.evaluate(() => {
    const p = window.__game?.loc?.player;
    if (!p) return null;
    return {
      x: Number(p.x),
      y: Number(p.y),
      z: Number(p.z),
      grounded: p.grounded ?? null,
      swimming: Boolean(p.swimming),
      vehicle: Boolean(p.vehicle),
    };
  }).catch(() => null);
}

/** 读玩家现金与背包物品汇总。 */
export async function inventorySnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game;
    const player = g?.p ?? g?.seat?.player ?? null;
    const inv = player?.inv ?? null;
    const rawSlots = Array.isArray(inv?.slots) ? inv.slots : [];
    const counts = {};
    for (const slot of rawSlots) {
      if (!slot?.id) continue;
      counts[slot.id] = (counts[slot.id] ?? 0) + (Number(slot.n) || 0);
    }
    const gridEnd = Number.isInteger(inv?.gridEnd) ? inv.gridEnd : rawSlots.length;
    const occupied = rawSlots.slice(0, gridEnd).filter(Boolean).length;
    return {
      cash: Number(player?.cash ?? 0),
      slots: rawSlots.map((slot, index) => (slot ? { index, id: slot.id, n: Number(slot.n) || 0, fill: slot.fill ?? null } : null)),
      counts,
      itemCount: Object.values(counts).reduce((sum, n) => sum + n, 0),
      freeSlots: Math.max(0, gridEnd - occupied),
      gridEnd,
    };
  }).catch(() => null);
}

/** 计算两次 inventorySnapshot 之间的物品/现金差量。 */
export function inventoryDelta(before, after) {
  if (!before || !after) return null;
  const ids = new Set([...Object.keys(before.counts ?? {}), ...Object.keys(after.counts ?? {})]);
  const countDeltas = {};
  for (const id of ids) {
    const delta = Number(after.counts?.[id] ?? 0) - Number(before.counts?.[id] ?? 0);
    if (delta !== 0) countDeltas[id] = delta;
  }
  const addedIds = Object.entries(countDeltas).filter(([, n]) => n > 0).map(([id]) => id);
  const removedIds = Object.entries(countDeltas).filter(([, n]) => n < 0).map(([id]) => id);
  const itemDelta = Number(after.itemCount ?? 0) - Number(before.itemCount ?? 0);
  const cashDelta = Number(after.cash ?? 0) - Number(before.cash ?? 0);
  const addedUnits = Object.values(countDeltas).filter((n) => n > 0).reduce((sum, n) => sum + n, 0);
  return {
    countDeltas,
    addedIds,
    removedIds,
    itemDelta,
    cashDelta,
    addedUnits,
    rewardUnits: addedUnits + (cashDelta === LOOSE_CASH.amount ? 1 : 0),
  };
}

/** 读单个城市战利品交互物（实时优先，回退静态 def.inter）。 */
export async function readCityLootTarget(page, id) {
  return page.evaluate((targetId) => {
    const l = window.__game?.loc;
    const live = l?.getInter?.(targetId) ?? null;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    const base = live ?? defs.find((entry) => entry?.id === targetId) ?? null;
    if (!base) return null;
    const data = base.data ?? {};
    const gy = l?.grid?.groundAt ? l.grid.groundAt(base.x, base.z) : null;
    const floorY = Number.isFinite(Number(data.floorY)) ? Number(data.floorY) : null;
    return {
      id: base.id ?? targetId,
      kind: base.kind ?? null,
      label: base.label ?? null,
      zone: base.zone ?? null,
      x: Number(base.x),
      z: Number(base.z),
      y: Number.isFinite(Number(base.y)) ? Number(base.y) : (floorY !== null ? floorY : (Number.isFinite(Number(gy)) ? Number(gy) : Number(base.yOffset ?? 0.2))),
      yaw: Number.isFinite(Number(base.yaw)) ? Number(base.yaw) : null,
      radius: Number.isFinite(Number(base.radius)) ? Number(base.radius) : 1.6,
      enabled: base.enabled !== false,
      hidden: base.hidden === true,
      blueprintId: data.blueprintId ?? base.blueprintId ?? null,
      broken: data.broken === true,
      unlocked: data.unlocked === true,
      looted: data.looted === true,
      opened: data.opened === true,
      displayLeft: Number.isFinite(Number(data.displayLeft)) ? Number(data.displayLeft) : null,
      stepLeft: Number.isFinite(Number(data.stepLeft)) ? Number(data.stepLeft) : null,
      stepMax: Number.isFinite(Number(data.stepMax)) ? Number(data.stepMax) : null,
      reward: data.reward ?? null,
      table: data.table ?? null,
      once: data.once === true,
      displayGroup: data.displayGroup ?? null,
      glass: data.glass ?? null,
      points: Number.isFinite(Number(data.points)) ? Number(data.points) : null,
      live: Boolean(live),
    };
  }, id).catch(() => null);
}

/** 枚举城市战利品目标（静态 def.inter + live inter），去重。 */
export async function listCityLootTargets(page, kinds = null) {
  const wanted = Array.isArray(kinds) ? kinds : (kinds ? [kinds] : null);
  return page.evaluate((kindsList) => {
    const l = window.__game?.loc;
    const defs = Array.isArray(l?.def?.inter) ? l.def.inter : [];
    const liveMap = l?.interById;
    const liveList = !liveMap ? [] : (typeof liveMap.values === "function" ? [...liveMap.values()] : Object.values(liveMap));
    const all = [...defs, ...liveList];
    const byId = new Map();
    for (const base of all) {
      if (!base || !base.id) continue;
      if (kindsList && !kindsList.includes(base.kind)) continue;
      const existing = byId.get(base.id);
      const preferLive = base.data !== undefined || base.enabled !== undefined || base.hidden !== undefined;
      if (existing && !preferLive) continue;
      const data = base.data ?? existing?.data ?? {};
      const gy = l?.grid?.groundAt ? l.grid.groundAt(base.x, base.z) : null;
      const floorY = Number.isFinite(Number(data.floorY)) ? Number(data.floorY) : null;
      byId.set(base.id, {
        id: base.id,
        kind: base.kind ?? existing?.kind ?? null,
        label: base.label ?? existing?.label ?? null,
        zone: base.zone ?? existing?.zone ?? null,
        x: Number(base.x ?? existing?.x),
        z: Number(base.z ?? existing?.z),
        y: Number.isFinite(Number(base.y)) ? Number(base.y) : (floorY !== null ? floorY : (Number.isFinite(Number(gy)) ? Number(gy) : Number(base.yOffset ?? existing?.y ?? 0.2))),
        yOffset: Number.isFinite(Number(base.yOffset)) ? Number(base.yOffset) : (existing?.yOffset ?? null),
        yaw: Number.isFinite(Number(base.yaw)) ? Number(base.yaw) : (Number.isFinite(Number(existing?.yaw)) ? Number(existing.yaw) : null),
        radius: Number.isFinite(Number(base.radius)) ? Number(base.radius) : (Number(existing?.radius) || 1.6),
        enabled: base.enabled !== false && existing?.enabled !== false,
        hidden: base.hidden === true || existing?.hidden === true,
        blueprintId: data.blueprintId ?? existing?.blueprintId ?? null,
        broken: data.broken === true,
        unlocked: data.unlocked === true,
        looted: data.looted === true,
        opened: data.opened === true,
        displayLeft: Number.isFinite(Number(data.displayLeft)) ? Number(data.displayLeft) : (existing?.displayLeft ?? null),
        stepLeft: Number.isFinite(Number(data.stepLeft)) ? Number(data.stepLeft) : (existing?.stepLeft ?? null),
        stepMax: Number.isFinite(Number(data.stepMax)) ? Number(data.stepMax) : (existing?.stepMax ?? null),
        reward: data.reward ?? existing?.reward ?? null,
        table: data.table ?? existing?.table ?? null,
        once: data.once === true,
        displayGroup: data.displayGroup ?? existing?.displayGroup ?? null,
        glass: data.glass ?? existing?.glass ?? null,
        points: Number.isFinite(Number(data.points)) ? Number(data.points) : (existing?.points ?? null),
        data: data && typeof data === "object" ? data : null,
      });
    }
    const out = [...byId.values()].map((v) => {
      const live = typeof l.getInter === "function" ? l.getInter(v.id) : null;
      if (!live) return { ...v, live: false };
      // 流式实例存在时以 live.data 为运行时权威（静态 def.data 的 reward/broken/looted 可能只是布局占位）。
      const d = live.data && typeof live.data === "object" ? live.data : (v.data ?? {});
      return {
        ...v,
        enabled: live.enabled !== false,
        hidden: live.hidden === true,
        blueprintId: d.blueprintId ?? v.blueprintId,
        broken: d.broken === true,
        unlocked: d.unlocked === true,
        looted: d.looted === true,
        opened: d.opened === true,
        displayLeft: Number.isFinite(Number(d.displayLeft)) ? Number(d.displayLeft) : v.displayLeft,
        stepLeft: Number.isFinite(Number(d.stepLeft)) ? Number(d.stepLeft) : v.stepLeft,
        stepMax: Number.isFinite(Number(d.stepMax)) ? Number(d.stepMax) : v.stepMax,
        reward: d.reward ?? v.reward,
        table: d.table ?? v.table,
        once: d.once === true,
        displayGroup: d.displayGroup ?? v.displayGroup,
        glass: d.glass ?? v.glass,
        points: Number.isFinite(Number(d.points)) ? Number(d.points) : v.points,
        data: d && typeof d === "object" ? d : (v.data ?? null),
        live: true,
      };
    });
    out.sort((a, b) => Number(Boolean(b.live)) - Number(Boolean(a.live))
      || (Math.hypot((a.x ?? 0) - (l.player?.x ?? 0), (a.z ?? 0) - (l.player?.z ?? 0))
        - Math.hypot((b.x ?? 0) - (l.player?.x ?? 0), (b.z ?? 0) - (l.player?.z ?? 0))));
    return out;
  }, wanted).catch(() => []);
}

/** 同时读 DOM 与 loc.menuOf 模型。 */
export async function readLootMenu(page, id) {
  const [dom, model, productMenu] = await Promise.all([
    readMenuPrompt(page),
    readMenuModel(page, id),
    readWorldMenuState(page),
  ]);
  const expectedIds = [model?.id, `inter:${id}`].filter(Boolean);
  const related = Boolean(productMenu.open && (
    expectedIds.includes(productMenu.id)
    || productMenu.options.some((o) => o.targetId === id)
  ));
  const visible = productMenu.ok ? related : dom?.open === true;
  return {
    dom,
    model,
    productMenu,
    visible,
    title: model?.title || productMenu.title || dom?.title || "",
    domTitle: dom?.title ?? "",
    modelTitle: model?.title ?? "",
    modelReady: Boolean(model),
    domOptions: dom?.options ?? [],
    options: model?.options ?? productMenu.options ?? [],
    modelOption: model?.options?.[0] ?? null,
    lastToast: dom?.lastToast ?? "",
    visibilitySource: productMenu.ok ? "product-input-state" : "dom-fallback",
  };
}

/** 等菜单模型出现（状态驱动，不固定 sleep 当判据）。 */
export async function waitLootMenu(page, id, predicate = null, { timeoutMs = 5_000, pollMs = 150 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readLootMenu(page, id);
    if (last.modelReady && (!predicate || predicate(last))) return { ok: true, ms: Date.now() - started, menu: last };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, ms: Date.now() - started, menu: last };
}

/** 等待动作进入指定谓词（默认检查 action.kind）。 */
export async function waitForAction(page, predicate, { timeoutMs = 5_000, pollMs = 80 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readMaskState(page);
    if (last?.action && predicate(last.action, last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started };
}

/** 等待动作结束（action === null）。 */
export async function waitForActionEnd(page, { timeoutMs = 10_000, pollMs = 100 } = {}) {
  const result = await waitActionGone(page, { timeoutMs, intervalMs: pollMs });
  return { ok: result.ok, state: result.state, ms: result.ms };
}

/** 真实按 E（统一走 guard.act 输入门禁）。 */
export async function pressInteractE(page, { reason = "loot-interact", testInfo = null } = {}) {
  return act(page, () => pressE(page), { allowPromptMenu: true, aliveProbe: false, reason, testInfo });
}

/**
 * 计算安全站位（dist 1.0..1.6）→ tpToPoint 强校验落点 → 朝向/菜单就绪。
 * 目标 label 不一定是菜单标题（如散件显示物品名）时自动用 isFacingOk。
 */
export async function prepareCityLootStand(page, target, {
  distance = 1.2,
  standOverride = null,
  requireMenu = true,
  menuPredicate = null,
  timeoutMs = 6_000,
} = {}) {
  // 目标可能是静态 def.inter（尚未流式实例化）：先基于产品坐标/网格预计算站位并单次 TP，落点后再等 live 实例。
  const preLive = await waitLiveInter(page, target.id, { timeoutMs: 800, pollMs: 150 });
  const standOpts = {
    // 保留近距离优先；彩蛋展台等大模型目标（bp_heist_egg 2.52m 宽、真实 reach=3m）近距会被碰撞挡完，补 1.8..2.8m 候选。
    dists: [distance, 1.0, 1.1, 1.3, 1.4, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.6, 2.8],
    degOffsets: [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120, 150, -150, 180],
    bodyRadius: 0.4,
    npcBodyRadius: 0.45,
  };
  const normalizeStand = (s) => (s && Number.isFinite(Number(s.y))
    ? s
    : (s ? { ...s, y: Number.isFinite(Number(target.y)) ? Number(target.y) : 0.2 } : null));
  const pickStand = (c) => normalizeStand(
    standOverride
      ?? (c?.candidates ?? []).find((candidate) => candidate.ok && Number(candidate.d) >= 1.0 && Number(candidate.d) <= 1.6)
      ?? (c?.candidates ?? []).find((candidate) => candidate.ok)
      ?? null,
  );
  let computed = await computeStand(page, target, standOpts).catch((error) => ({ ok: false, reason: String(error?.message ?? error), candidates: [] }));
  let stand = pickStand(computed);
  if (!stand) return { ok: false, reason: `no-stand:${target.id}:${computed?.reason ?? "none"}`, computed };
  let standWithY = stand;
  let tp = await tpToPoint(page, standWithY, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
  if (!tp.ok) return { ok: false, reason: `tp:${target.id}:${tp.reason}`, computed, stand, tp };
  const live = preLive || await waitLiveInter(page, target.id, { timeoutMs: 6_000, pollMs: 150 });
  if (!live) return { ok: false, reason: `container-not-live-after-tp:${target.id}`, computed, stand, tp };
  // 流式实例化后用真实产品判据复核落点；若静态近似落点实际被挡，基于真实实例重算并做一次修正 TP。
  let reach = await readInReach(page, target.id);
  if (reach.valid && !reach.inReach) {
    const liveComputed = await computeStand(page, target, standOpts).catch((error) => ({ ok: false, reason: String(error?.message ?? error), candidates: [] }));
    const alt = pickStand(liveComputed);
    if (alt) {
      computed = liveComputed;
      stand = alt;
      standWithY = alt;
      if (Math.abs(alt.x - standWithY.x) >= 0 || true) {
        const moved = Math.abs(alt.x - stand.x) >= 0 || true;
      }
      const prev = tp?.after?.pos ?? null;
      const curX = Number.isFinite(Number(prev?.x)) ? Number(prev.x) : null;
      const curZ = Number.isFinite(Number(prev?.z)) ? Number(prev.z) : null;
      const sameSpot = curX !== null && curZ !== null && Math.abs(curX - alt.x) <= 0.35 && Math.abs(curZ - alt.z) <= 0.35;
      if (!sameSpot) {
        const tp2 = await tpToPoint(page, alt, { tolX: 0.35, tolZ: 0.35, tolY: 0.6 });
        if (tp2.ok) tp = tp2;
      }
      reach = await readInReach(page, target.id);
    }
  }
  if (reach.valid === false) return { ok: false, reason: `oracle-invalid:${target.id}:${reach.reason}`, computed, stand, tp, reach };
  if (!reach.inReach) return { ok: false, reason: `not-in-reach:${target.id}:${reach.reason ?? "outside"}`, computed, stand, tp, reach };
  const isFacingOk = async () => {
    const menu = await readLootMenu(page, target.id);
    if (!menu.modelReady) return false;
    const predicateOk = menuPredicate ? Boolean(menuPredicate(menu)) : menu.options.length > 0;
    if (!predicateOk) return false;
    const facing = await page.evaluate(({ id, x, z }) => {
      const l = window.__game?.loc;
      const p = l?.player;
      if (!p) return { ok: false, err: null };
      const it = l?.getInter?.(id) ?? null;
      const tx = Number.isFinite(Number(it?.x)) ? Number(it.x) : Number(x);
      const tz = Number.isFinite(Number(it?.z)) ? Number(it.z) : Number(z);
      const vy = window.__view?.yaw;
      const yaw = Number.isFinite(vy) ? vy : (Number.isFinite(p.yaw) ? p.yaw : 0);
      const want = Math.atan2(tx - p.x, tz - p.z);
      const err = Math.abs(Math.atan2(Math.sin(want - yaw), Math.cos(want - yaw)));
      return { ok: err <= 0.3, err: +err.toFixed(3) };
    }, { id: target.id, x: target.x, z: target.z }).catch(() => ({ ok: false, err: null }));
    // 缺工具等仅阻塞态菜单：DOM 提示可能不渲染标题，但产品菜单模型 + 已正对目标同样证明交互就绪。
    return Boolean(facing.ok && (menu.visible || menu.modelReady));
  };
  const face = await faceWithPrompt(page, target, { timeoutMs: 5_000, isFacingOk });
  if (!face.ok) return { ok: false, reason: `face:${target.id}:${face.reason ?? "no-prompt"}`, computed, stand, tp, face };
  reach = await readInReach(page, target.id);
  const menuWait = requireMenu
    ? await waitLootMenu(page, target.id, menuPredicate, { timeoutMs, pollMs: 150 })
    : { ok: false, menu: await readLootMenu(page, target.id) };
  return {
    ok: Boolean(reach?.valid && reach.inReach && (!requireMenu || menuWait.ok)),
    reason: reach?.valid === false
      ? `oracle-invalid:${reach.reason}`
      : (reach?.inReach ? (menuWait.ok || !requireMenu ? null : "menu-not-ready") : `not-in-reach:${reach?.reason ?? "outside"}`),
    computed, stand, tp, face, reach, menu: menuWait.menu, menuWait,
  };
}

/** 用产品合法落点 TP 到距目标 minDist 以外（不使用裸 gm.teleport）。 */
export async function tpAwayFromTarget(page, target, { minDist = 5.5 } = {}) {
  let far = await findFarSpawnPoint(page, target, { minDist });
  if (!far.ok) far = await findFarStandPoint(page, target, { minDist, maxDist: minDist + 10 });
  if (!far.ok) return { ok: false, reason: far.reason ?? "no-far-point", far };
  // 远点只需真正离开交互范围：允许服务端碰撞把落点推开 ≤1.2m，最终用实际落点到目标的距离判定。
  const tp = await tpToPoint(page, { x: far.x, z: far.z, y: far.y ?? target.y ?? 0.2 }, { tolX: 1.2, tolZ: 1.2, tolY: 0.8 });
  if (!tp.ok) return { ok: false, reason: `tp:${tp.reason}`, far, tp };
  const pos = await readPlayerPosition(page);
  const distToTarget = pos ? Math.hypot(pos.x - target.x, pos.z - target.z) : null;
  const ok = Boolean(distToTarget !== null && distToTarget > 3.2);
  return { ok, reason: ok ? null : `dist:${distToTarget === null ? "?" : distToTarget.toFixed(2)}`, far, tp, pos, distToTarget };
}

/** 找一台可用电脑：enabled、非 hidden、无个人 USB 冷却。 */
export async function findHackableComputer(page, { requireFillable = false } = {}) {
  const [targets, usb, run] = await Promise.all([
    listCityLootTargets(page, ["city_computer"]),
    readUsbState(page),
    readRunState(page),
  ]);
  const cooldowns = { ...(run?.usbCooldowns ?? {}), ...(usb?.cooldowns ?? {}) };
  const computers = targets.filter((target) => target.enabled && !target.hidden && !cooldowns[target.id]);
  if (requireFillable && !(usb?.fillable?.length > 0)) return { ok: false, reason: "usb-full-or-missing", usb, computers };
  if (!computers.length) return { ok: false, reason: "no-fresh-computer", usb, computers };
  const preferred = computers.find((target) => target.points !== null && target.points >= 2) ?? computers[0];
  return { ok: true, target: preferred, computers, usb, run };
}

/** 找一间新鲜 Studio break_glass 展柜（默认优先 bp_display_electronics / jewelry）。 */
export async function findStudioDisplay(page, { preferBlueprint = "bp_display_electronics" } = {}) {
  const targets = await listCityLootTargets(page, ["city_display"]);
  const fresh = targets.filter((target) => target.enabled
    && !target.hidden
    && target.blueprintId
    && (BLUEPRINT_BY_ID.get(target.blueprintId)?.category === "break_glass"
      || BLUEPRINT_BY_ID.get(target.blueprintId)?.unlockMode === "break_glass")
    && !target.broken
    && !target.looted
    && (target.displayLeft === null || target.displayLeft > 0));
  if (!fresh.length) return { ok: false, reason: "no-fresh-display" };
  const preferred = fresh.find((target) => target.blueprintId === preferBlueprint)
    ?? fresh.find((target) => target.blueprintId === "bp_display_jewelry")
    ?? fresh.find((target) => target.blueprintId?.startsWith("bp_display_"))
    ?? fresh[0];
  return { ok: true, target: preferred, displays: fresh };
}

/** 找新鲜 Studio 散件（源码允许多种 reward，含 LOOSE_CASH 现金；可按 reward 过滤）。 */
export async function findStudioScatter(page, { reward = null, excludeCash = false, limit = 1 } = {}) {
  const targets = await listCityLootTargets(page, ["city_scatter"]);
  const fresh = targets.filter((target) => target.enabled
    && !target.hidden
    && !target.looted
    && target.blueprintId
    && !target.once
    && !target.displayGroup
    && target.reward
    && resolveRewardName(target.reward) !== null
    && (!excludeCash || target.reward !== LOOSE_CASH.id)
    && (!reward || target.reward === reward));
  return { ok: fresh.length >= limit, targets: fresh.slice(0, limit), all: fresh };
}

/** 读取 Studio 展件/散件的有效预览名（现金返回「现金」，物品返回字典名）。 */
export function previewNameOf(target) {
  return resolveRewardName(target?.reward);
}

/** 菜单是否只剩不可用 option（允许模型为空或 blocked 非空）。 */
export function menuUnavailable(menu) {
  if (!menu?.modelReady) return true;
  const options = menu.options ?? [];
  if (!options.length) return true;
  return options.every((option) => Boolean(option.blocked) || option.missingTool === true);
}

/** 读取目标展柜是否已记录破损玻璃。 */
export async function readBrokenGlass(page, glassTag) {
  return page.evaluate((tag) => {
    const l = window.__game?.loc;
    if (!l) return { valid: false, has: false };
    const set = l.brokenGlass;
    if (!set || typeof set.has !== "function") return { valid: false, has: false };
    const has = Boolean(tag && set.has(tag));
    const hasWhole = Boolean(tag && set.has(tag + "#all"));
    return { valid: true, has: has || hasWhole, exact: has, hasWhole };
  }, glassTag).catch(() => ({ valid: false, has: false }));
}

/** 等待 predicate 成立（状态轮询）。 */
export async function waitState(page, reader, predicate, { timeoutMs = 10_000, pollMs = 120 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await reader(page);
    if (predicate(last)) return { ok: true, state: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, state: last, ms: Date.now() - started };
}

export { closeLootIfOpen };
