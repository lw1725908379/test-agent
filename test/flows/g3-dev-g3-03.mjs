/**
 * g3-dev-g3-03：ROW-273（RN-1127-0403）离开据点再回来核对建筑/储物/现金辅助（独占实现）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb + D:/codes/redname-server @ ad3966a）：
 * - 建筑/储物/现金权威：`propertyView.estate`（core/realm.ts:345-365；realmScene.ts:1203-1208）：
 *   estate.buildings（ledgerSlot→item）、estate.storage[ledgerSlot].items/cash、estate.mine；
 * - 离场/进场：`travel.go`（motel 走既有 enterScene；settlement:stN 走 g3-01 enterOwnSettlement，因 travel.mjs
 *   destOf("stN") 与产品 `settlement:stN` locId 不一致）；
 * - 场景建筑挂载：`core/locations/settlement.ts:61-100` + `core/systems/base/placement.ts:157-204`。
 */
import { pollUntil } from "./poll.mjs";
import { enterScene } from "./scene.mjs";
import {
  readPropertyView, storageOf, readInvCounts, readBaseRuntime, enterOwnSettlement,
  refreshPropertyView, storageUsedSlots,
} from "./g3-dev-g3-01.mjs";
import { STORAGE_ITEM, STORAGE_STACK, TRAILER_STORAGE_CAP } from "./g3-dev-g3-02.mjs";

const sortedObj = (obj) => Object.fromEntries(Object.entries(obj ?? {}).sort(([a], [b]) => a.localeCompare(b)));

/** 读取可持续核对的权威快照：建筑列表/储物物品/建筑现金/背包 watch/场景建筑挂载。 */
export async function captureBasePersistSnapshot(page, plot, ledgerSlot) {
  const view = await refreshPropertyView(page, plot, { predicate: (v) => Boolean(v?.estate), timeoutMs: 8_000 });
  const estate = view?.view?.estate ?? null;
  const storage = storageOf(view?.view, ledgerSlot);
  const inv = await readInvCounts(page);
  const rt = await readBaseRuntime(page);
  const b = (rt?.buildings ?? []).find((x) => x.ledgerSlot === ledgerSlot) ?? null;
  return {
    ok: Boolean(estate) && Boolean(view?.ok),
    version: Number(estate?.version ?? NaN),
    locId: rt?.locId ?? null,
    plotId: rt?.plotId ?? null,
    mine: estate?.mine !== false,
    buildings: sortedObj(estate?.buildings ?? {}),
    parents: sortedObj(estate?.parents ?? {}),
    storageItems: sortedObj(storage.items),
    storageCash: Number(storage.cash ?? 0) || 0,
    storageUsedSlots: storageUsedSlots(storage.items, STORAGE_STACK),
    invWatch: inv[STORAGE_ITEM] ?? 0,
    invCounts: inv,
    runtimeBuilding: b ? { uid: b.uid, item: b.item, zone: b.zone?.id ?? null, panelId: b.panel?.id ?? null, solids: b.solids } : null,
    view,
  };
}

/** 比较离开前/返回后快照，返回差异数组（空=一致）。 */
export function compareBaseSnapshots(before, after) {
  const diffs = [];
  if (!before || !after) return ["snapshot-unreadable"];
  const eqObj = (a, b) => JSON.stringify(sortedObj(a)) === JSON.stringify(sortedObj(b));
  if (!eqObj(before.buildings, after.buildings)) diffs.push(`buildings:${JSON.stringify(before.buildings)}->${JSON.stringify(after.buildings)}`);
  if (!eqObj(before.storageItems, after.storageItems)) diffs.push(`storageItems:${JSON.stringify(before.storageItems)}->${JSON.stringify(after.storageItems)}`);
  if (before.storageCash !== after.storageCash) diffs.push(`storageCash:${before.storageCash}->${after.storageCash}`);
  if (before.storageUsedSlots !== after.storageUsedSlots) diffs.push(`storageUsedSlots:${before.storageUsedSlots}->${after.storageUsedSlots}`);
  if (before.invWatch !== after.invWatch) diffs.push(`invWatch:${before.invWatch}->${after.invWatch}`);
  if (Boolean(before.runtimeBuilding) !== Boolean(after.runtimeBuilding)) diffs.push(`runtimeBuilding:${Boolean(before.runtimeBuilding)}->${Boolean(after.runtimeBuilding)}`);
  else if (before.runtimeBuilding && after.runtimeBuilding) {
    if (before.runtimeBuilding.uid !== after.runtimeBuilding.uid) diffs.push(`runtimeBuilding.uid:${before.runtimeBuilding.uid}->${after.runtimeBuilding.uid}`);
    if (!after.runtimeBuilding.zone) diffs.push("runtimeBuilding.zone-missing");
    if (!after.runtimeBuilding.panelId) diffs.push("runtimeBuilding.panel-missing");
    if (!(after.runtimeBuilding.solids > 0)) diffs.push("runtimeBuilding.solids-missing");
  }
  return diffs;
}

/** 从自有据点离开到 motel（产品 travel.go），确认到 motel；再进入自有据点并读快照。onAtMotel 供取证截图。 */
export async function leaveToMotelAndReturn(page, settlementId, { testInfo = null, why = "ROW-273", timeoutMs = 120_000, onAtMotel = null } = {}) {
  const leave = await enterScene(page, "motel", { force: true, why: `${why}:motel`, testInfo, travelTimeoutMs: timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!leave.ok) return { ok: false, stage: "to-motel", reason: `enter-motel:${leave.reason ?? "failed"}`, leave };
  const atMotel = await pollUntil(
    () => page.evaluate(() => {
      const g = window.__game?.link?.g ?? window.__game;
      return { locId: g?.loc?.def?.id ?? null, locKind: g?.loc?.def?.kind ?? null };
    }).catch(() => null),
    (s) => Boolean(s && s.locId === "motel"),
    { timeoutMs: 15_000, pollMs: 250, label: `${why}:at-motel`, log: false },
  );
  if (!atMotel.ok) return { ok: false, stage: "motel-ready", reason: "motel-loc-not-matched", leave, atMotel: atMotel.last };
  if (typeof onAtMotel === "function") {
    await Promise.resolve(onAtMotel({ motelState: atMotel.value })).catch(() => undefined);
  }
  const back = await enterOwnSettlement(page, settlementId, { testInfo, why: `${why}:return`, timeoutMs });
  if (!back.ok) return { ok: false, stage: "return-settlement", reason: back.reason ?? "return-failed", leave, back, motelState: atMotel.value };
  return { ok: true, leave, motelState: atMotel.value, back };
}

/** 清理时按基线回取/回退留存数据（仅说明可用；实际动作由 spec 调 g3-02 UI helper）。 */
export function persistBudgetSummary(before, after) {
  return {
    capacity: TRAILER_STORAGE_CAP,
    watchBefore: before?.storageItems?.[STORAGE_ITEM] ?? 0,
    watchAfter: after?.storageItems?.[STORAGE_ITEM] ?? null,
    cashBefore: before?.storageCash ?? null,
    cashAfter: after?.storageCash ?? null,
  };
}

export { readPropertyView, storageOf, readInvCounts, refreshPropertyView };
