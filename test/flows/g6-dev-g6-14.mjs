/**
 * g6-dev-g6-14（ROW-354）专属 flow：卢蒂湾/迈阿密海滨特区两城分账记录与棕榈湾演示事实（只读）。
 * 复用 g6-dev-g6-13（readOnlineEnvMode/probeFiveHeistSites/summarizeFiveSiteSampling/readVaultState/heistSiteKey）
 * 与 g6-dev-g6-12（readTwoPlayerCapability）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 卢蒂湾（Looty Bay，locId="city"）在线不可达：`core/data/scenePools.ts:5` 主城统一路由 miami（历史 lootybay/palm-bay 下线/更名）；
 *   `net/realmClient.ts:326-333 sceneDestination` 把 city/roam 均映射 location:"roam"；`core/locations/lootybay.ts:992` 仅离线注册 city；
 *   `core/systems/travel.ts:178-182 travel.go` 将 city 归一 MIAMI_ID。早期 ROW-177/178/191 已记录 2026-12-18 总控裁决：
 *   在线不可达，不伪称覆盖、不用 GM 强切离线。
 * - 棕榈湾=冻结银行演示（`core/data/robberyDemoRules.ts`：bank item drill castSec5 attemptSec120 door bank_vault_door；
 *   gold idcard_bank castSec30 attemptSec0 needs bank_vault_door；ROBBERY_DEMO_REARM_H=10；ROBBERY_DEMO_RESET bankSec240/normal180/prolong120/maxProlongs2）；
 *   入口为 ?robberyDemo=1（`main.ts:299-305` mode=demo；`net/host.ts:1399,1424,2283-2284 home="robbery"` 专用 bank-demo 托管房），
 *   非在线真实玩家入口（scenePools.ts:5 历史 palm-bay 下线/更名）。
 * - 同点竞争规则（`core/systems/city/heists.ts`）：criminalOptions(:242-262) A 开始后 phase=attempt → B 菜单仅 wait blocked
 *   「进行中，剩余 N 秒」；place(:268-315) 需 phase=idle/无冷却/道具/needs 才消耗 1 件工具进入阶段；complete(:320-360) 对
 *   reward 案点（egg/buletti）置 phase=ready；claim(:362-390) 仅 phase=ready 可领并置 phase=done + 冷却，之后同点仅 blocked
 *   「已被攻破」（NOTICE.alreadyBreached）→ 只结算 1 份。
 */
import {
  readOnlineEnvMode, probeFiveHeistSites, summarizeFiveSiteSampling, readVaultState, heistSiteKey,
  FIVE_HEIST_SITE_KEYS, FIVE_HEIST_SITE_ORDER,
} from "./g6-dev-g6-13.mjs";
import { readTwoPlayerCapability } from "./g6-dev-g6-12.mjs";

export {
  readOnlineEnvMode, probeFiveHeistSites, summarizeFiveSiteSampling, readVaultState, heistSiteKey,
  FIVE_HEIST_SITE_KEYS, FIVE_HEIST_SITE_ORDER, readTwoPlayerCapability,
};

export const LOOTY_BAY_ONLINE_FACTS = Object.freeze({
  city: "卢蒂湾",
  locId: "city",
  availableOnline: false,
  samplingRecords: [],
  reason: "卢蒂湾（locId=city）仅离线注册（lootybay.ts:992）；在线主城统一路由 miami / location=roam（scenePools.ts:5；realmClient.ts:326-333；travel.ts:178-182）→ 在线真实入口不可达，无法完成两城相同抽样",
  sourceRefs: [
    "game/src/core/data/scenePools.ts:5 主城统一路由 miami（历史 lootybay / palm-bay 与无入口 encounter 已下线/更名）",
    "game/src/core/locations/lootybay.ts:992 registerLocation(\"city\", g => buildLootyBay(g.externalCycle)) 仅离线注册",
    "game/src/net/realmClient.ts:326-333 sceneDestination: city/roam → { scene:\"city\", location:\"roam\" }",
    "game/src/core/systems/travel.ts:178-182 travel.go: a.id===\"city\" 归一 MIAMI_ID",
    "2026-12-18 总控裁决（ROW-177/178/191）：Looty Bay 在线不可达，不伪称覆盖、不用 GM 强切离线",
  ],
});

/** 两城分账记录：迈阿密独立记录并标待验收；卢蒂湾独立记录为在线不可达；两城分离、不互相替代。 */
export function buildCitySplitRecord({ probe, envMode, lootyBay = LOOTY_BAY_ONLINE_FACTS } = {}) {
  const miamiSampling = summarizeFiveSiteSampling(probe);
  return {
    miami: {
      city: "迈阿密海滨特区",
      locId: envMode?.locId ?? null,
      entry: envMode?.ok === true ? "online-real-entry" : "unavailable",
      envMode: envMode ?? null,
      sampling: miamiSampling,
      pendingAcceptance: true,
      acceptanceLabel: "待验收",
    },
    lootyBay: { ...lootyBay, samplingRecords: [], available: false },
    separate: true,
    notSubstituted: true,
    note: "两城结果分账独立记录：迈阿密海滨特区结果独立落盘并标注待验收；卢蒂湾（locId=city）在线不可达不伪造；不以一城结果替代另一城通过",
  };
}

/** 棕榈湾银行演示与同点多人竞争的源码事实（只读，不进入演示）。 */
export function readPalmBayDemoFacts() {
  return {
    product: "棕榈湾银行演示（冻结演示房间）",
    entryQuery: "?robberyDemo=1",
    entryMode: "demo",
    hostHome: "robbery",
    roomId: "bank-demo",
    reachableFromOnlineRealEntry: false,
    sourceRefs: [
      "game/src/core/data/scenePools.ts:5 主城统一路由 miami（历史 lootybay / palm-bay 已下线/更名）",
      "game/src/main.ts:299-305 isDemo=query.get(\"robberyDemo\")===\"1\" → mode=demo",
      "game/src/net/host.ts:1399,1424,2283-2284 home===\"robbery\" → wireHostedRobbery/enterHostedRobbery",
      "game/src/platform/robberyDemoNavigation.ts:1-5 仅维护 ?robberyDemo=1 查询参数",
      "game/src/core/data/robberyDemoRules.ts:1-33 markRobberyDemoRules / ROBBERY_DEMO_VAULTS / ROBBERY_DEMO_RESET / ROBBERY_DEMO_REARM_H",
    ],
    demoRules: {
      bank: { item: "drill", castSec: 5, attemptSec: 120, door: "bank_vault_door" },
      gold: { item: "idcard_bank", castSec: 30, attemptSec: 0, door: "gold_vault_door", needs: "bank_vault_door" },
      rearmH: 10,
      reset: { bankSec: 240, normalSec: 180, prolongSec: 120, maxProlongs: 2 },
    },
    multiPlayerCompetitionSource: [
      "core/systems/city/heists.ts:244-262 criminalOptions：phase=attempt → option id=wait blocked=「进行中，剩余 N 秒」；phase!=idle → wait blocked=「已被攻破」(NOTICE.alreadyBreached, core/data/notices.ts:70)",
      "core/systems/city/heists.ts:273-315 place：需 phase=idle/无冷却/needs 满足/持有 requiredTool，消耗 1 件工具后才进入 attempt/open",
      "core/systems/city/heists.ts:321-395 complete/claim：reward 案点完成→ready；claim 仅 phase=ready 可领（takeSec=2）→入包+claimHeistLoot 签收→phase=done+冷却（单份结算，后续同点无可用 take）",
      "net/host.ts:1399,2057,2139 home===\"robbery\" 托管演示房支持多席位绑定；单账号测试池无第二真人玩家（otherPlayers=0）",
    ],
  };
}

export default {
  readOnlineEnvMode, probeFiveHeistSites, summarizeFiveSiteSampling, readVaultState, heistSiteKey,
  FIVE_HEIST_SITE_KEYS, FIVE_HEIST_SITE_ORDER, readTwoPlayerCapability,
  LOOTY_BAY_ONLINE_FACTS, buildCitySplitRecord, readPalmBayDemoFacts,
};
