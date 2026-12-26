/**
 * g6-dev-g6-04（ROW-344）专属 flow：领取完所有货款后撤离 → 再出发进城 → 核对待领货款为 0 且未重复增加现金。
 * 复用：
 *   - g6-dev-g6-02.mjs 城市撤离节点（pickCityExit/prepareWalkToCityExit/waitCityExitMenu/selectCityExitUse/
 *     holdCityExitAndObserve/waitArriveMotel/exitVehicleAndClose）；
 *   - g6-dev-g6-03.mjs 资产与现金区投影读取（readAllCashZones/ensureAllPendingClaimed/stageClaimedGoodsSetup/
 *     readAssetSnapshot/diffAssetSnapshots）；
 *   - b02-dev-b02-10.mjs 产品链（容器搜刮→销赃→现金区长按领取）。
 *
 * 产品事实（D:/codes/redname @ e33eb722bb，只读）：
 * - 销赃成交 `cash/cashSettlement.ts:206-227 putCash` 把货款写入 ledger（CashLot.remaining）；`projectCashZoneData`（`:174-180`）
 *   按 active lots remaining 投影到 `city_cash` inter.data.cash；`settle`（`:300-345`）领取后 remaining 减少、addCash 只发一次；
 *   全部领完 active 为空 → data.cash=0、owners=[]。
 * - 客户端同步世界时剥离 `cashSettlement`（net/host.ts:4522），待领货款只能读 `loc.getInter(cashZone).data.cash` 投影；
 *   离开城市/再进城不改变已结算 ledger（`city/index.ts:4369-4385` 只清 cityRun/wanted/存 fixtures）；再进城 `travel.go`
 *   → `enterCity(g,"civilian",MIAMI_ID)`（miami.ts:24-35）。
 */
import { readAllCashZones, ensureAllPendingClaimed, stageClaimedGoodsSetup, readAssetSnapshot, diffAssetSnapshots } from "./g6-dev-g6-03.mjs";
import { readEconomySnapshot } from "./b02-dev-b02-10.mjs";

export {
  pickCityExit, readCityExitState, waitCityExitMenu, selectCityExitUse,
  prepareWalkToCityExit, holdCityExitAndObserve, waitArriveMotel, exitVehicleAndClose,
  readAllCashZones, ensureAllPendingClaimed, readAssetSnapshot, diffAssetSnapshots, readEconomySnapshot,
} from "./g6-dev-g6-03.mjs";

/** 构造一笔待领货款并在现金区全部领取（B02-10 产品链），返回各阶段明细。 */
export async function stageAndClaimOneLot(page, { testInfo = null, why = "ROW-344", hooks = null } = {}) {
  const staged = await stageClaimedGoodsSetup(page, { testInfo, why, hooks });
  return { ...staged, ok: Boolean(staged.ok), stages: { container: staged.loot ?? null, fence: staged.fence ?? null, deal: staged.deal ?? null, claim: staged.claim ?? null, claimAll: staged.claimAll ?? null } };
}

/** 再次进城后核对：全部现金区投影合计、玩家现金、身份与场景。 */
export async function readCashTotalsAfterReenter(page) {
  const [zones, eco] = await Promise.all([
    readAllCashZones(page),
    readEconomySnapshot(page),
  ]);
  return {
    ok: Boolean(zones?.ok && eco),
    zones,
    totalPendingCash: zones?.ok ? Number(zones.totalCash ?? 0) : null,
    totalOwners: zones?.ok ? Number(zones.totalOwners ?? 0) : null,
    zonesWithCash: (zones?.zones ?? []).filter((z) => Number(z.cash) > 0).map((z) => ({ id: z.id, label: z.label, cash: z.cash, owners: z.owners, byOwner: z.byOwner })),
    cash: Number.isFinite(Number(eco?.cash)) ? Number(eco.cash) : null,
    locId: eco?.locId ?? null,
    identity: eco?.identity ?? null,
    toasts: eco?.toasts ?? [],
  };
}
