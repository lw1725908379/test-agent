/**
 * g5-dev-g5-19：ROW-329（同时点击同一容器 / 距离改变后占用释放 / 同一已揭示物品只有一份入库）专属 flow。
 *
 * 复用 g5-dev-g5-18（readContainerBusyCapability/analyzeContainerBusyEnv/containerBusySourceFacts/readOnlineProbeContext/
 * readSecondAccountCapability）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 0540 同时按 E 占用：`core/systems/city/lootSession.ts:135-162`（lootBusy：owner=current()?.owner；快照 data.busyBy 兜底；
 *   claimLoot：usable→lootBusy 返回「容器正被其他人搜索」→ s.owner=ch；权威端命令串行先到先得）；`studioLootRules.ts:1739,1819`
 *   grid_search option blocked=role??busy；`city/index.ts:722,1408,1454,1603` 同文案；`net/host.ts:886-912` 公共 inter 快照
 *   data.busyBy=ownerId 同步副本。
 * - 0541 受击/距离释放：`core/world/actionInterrupt.ts`（search 基础打断位 LAND_CHANNEL=LAND_STATE|INTERRUPT.Damage；
 *   breakOnInput 含 Move 等）；`world/combat.ts:596 interruptAction(loc,ch,INTERRUPT.Damage)`；
 *   `city/lootSession.ts:255-280 interruptByHit`（bus:damage → owner 正在 search 该点 → interruptAction(Damage)+elapsed 归零）；
 *   动作取消 → `city/index.ts:1189 cancel: releaseLoot` 或 `lootSession.ts:113-127 current()` 非持有清 owner；
 *   `usable()` 要求 `loc.inLootSessionReach(ch,it)` 与 keep 半径（studioLootKeepCheck）→ 受击/离开距离即释放占用。
 * - 0542 唯一入库：`city/index.ts:832-838 openLoot` 要求 ownsLoot(loc,ch,it)；`core/systems/boxCommands.ts:49-145 player.transfer`
 *   权威单命令：校验 expected/源格 stack → addToBag/placeStackAt → removeStackAmount(from.inv,a.slot,stack,moved) 原子移出；
 *   并发第二人返回「物品已变化，请重试」/「物品不存在」/「物品已被取走或移位」→ 同一件只入一个背包。
 *
 * 约束：三行均需两名真人玩家（同联机城市同容器；0541 需 B 伤害 A；0542 需同时拿同一件）→ 双号 state skip（不伪造 B 端）；
 * 单账号仅复用 g5-18 只读环境/容器能力探测（不站到容器前/不按 E/不消耗资源）。
 */
import {
  readContainerBusyCapability, analyzeContainerBusyEnv, containerBusySourceFacts,
  readOnlineProbeContext, readSecondAccountCapability,
} from "./g5-dev-g5-18.mjs";

export { readContainerBusyCapability, analyzeContainerBusyEnv, containerBusySourceFacts, readOnlineProbeContext, readSecondAccountCapability };

/** ROW-329 三行源码事实（供 limitations/legacyCsvDiff/assert oracleSources）。 */
export function containerRaceSourceFacts() {
  return {
    simultaneous: "0540 同时按 E：core/systems/city/lootSession.ts:135-162（lootBusy/claimLoot：owner=current()?.owner；owner!==ch 或 data.busyBy!==ch.id → busy；claimLoot 返回「容器正被其他人搜索」；权威端命令串行先到先得，s.owner=ch）；studioLootRules.ts:1739,1819（grid_search option blocked=role??busy）；city/index.ts:722,1408,1454,1603 同文案；net/host.ts:886-912 公共 inter 快照 data.busyBy=ownerId 同步副本",
    damageDistanceRelease: "0541 距离改变/受击释放：core/world/actionInterrupt.ts（search 基础打断位 LAND_CHANNEL=LAND_STATE|INTERRUPT.Damage；breakOnInput 含 Move）；world/combat.ts:596 interruptAction(loc,ch,INTERRUPT.Damage)；city/lootSession.ts:255-280 interruptByHit（damage 事件→owner 正在 search 该点→interruptAction(Damage)+elapsed 归零）；动作取消→city/index.ts:1189 cancel: releaseLoot 或 lootSession.ts:113-127 current() 清 owner；usable() 要求 loc.inLootSessionReach(ch,it)+keep 半径（studioLootKeepCheck）→ A 受击/移动离距即释放，B 可 claimLoot 并逐件揭示",
    uniqueItem: "0542 同一已揭示物品唯一入库：city/index.ts:832-838 openLoot 要求 ownsLoot(loc,ch,it)；core/systems/boxCommands.ts:49-145 player.transfer 权威单命令：校验 expected/源格 stack→addToBag/placeStackAt→removeStackAmount 原子移出；并发第二人返回「物品已变化，请重试」/「物品不存在」/「物品已被取走或移位」→ 同一件只入一个背包",
    dualPrecondition: "三行均需两名真人玩家（同联机城市场景同容器前，两号皆 criminal 身份可搜容器；0541 需 B 对 A 造成伤害；0542 需两人同时拿取同一件）；单账号 otherPlayers=0 不可构造",
  };
}

/** 联机环境只读探测归一（复用 g5-18 analyzeContainerBusyEnv）：problems 空即通过；返回含源码事实。 */
export function analyzeRaceProbe(ctx, cap, second) {
  const env = analyzeContainerBusyEnv(ctx, cap, second);
  return { ...env, sourceFacts: containerRaceSourceFacts() };
}

export default { containerRaceSourceFacts, analyzeRaceProbe, readContainerBusyCapability, analyzeContainerBusyEnv };
