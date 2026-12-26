/**
 * b01-dev-b01-10：ROW-176（RN-1127-0369~0371）中型商户 / 大型商户 / 建筑物信息卡内容核对。
 *
 * 复用 b01-dev-b01-09.mjs 的地图打开、布局归一、标记可点击性、点击读卡与恢复能力；
 * 本模块只补充本 WI 的分桶目标（中等/大型/建筑物）与「信息卡 vs 建筑资料 Oracle」逐项比对。
 *
 * 目标与 Oracle 来源（只读产品源码 D:/codes/redname，静态推导 2026-12-18）：
 *   - 中型商户：zone:miami_3 声浪海滩影音 infoRoot ElectronicsStore → city_electronics_store_west（medium）
 *   - 大型商户：zone:miami_19 九号霓虹夜总会 infoRoot StripClub_01 → city_strip_club（large）
 *   - 建筑物：  zone:miami_27 老椰林海螺木屋 infoRoot Cottage_05 → city_house_6（building）
 *   （MAP_BUILDINGS：core/data/mapBuildings.ts:42-330；MAP_SIZE_TEXT：:26；mapRewardItems：:367-378；
 *     zone 名称/infoRoot：core/locations/miami-gameplay.gen.json）
 */
import {
  MAP_BUILDING_ORACLE, REWARD_HEADER_RE, ensureMarkerClickable, clickBuildingMarker,
} from "./b01-dev-b01-09.mjs";

export const SIZE_CARD_CASES = Object.freeze([
  Object.freeze({ rowId: "RN-1127-0369", bucket: "medium", zoneId: "miami_3", markerId: "zone:miami_3", shotName: "02-0369-medium.png", shotLabel: "0369 中型商户 声浪海滩影音信息卡" }),
  Object.freeze({ rowId: "RN-1127-0370", bucket: "large", zoneId: "miami_19", markerId: "zone:miami_19", shotName: "03-0370-large.png", shotLabel: "0370 大型商户 九号霓虹夜总会信息卡" }),
  Object.freeze({ rowId: "RN-1127-0371", bucket: "building", zoneId: "miami_27", markerId: "zone:miami_27", shotName: "04-0371-building.png", shotLabel: "0371 建筑物 老椰林海螺木屋信息卡" }),
]);

export function oracleOfZone(zoneId) {
  return MAP_BUILDING_ORACLE[zoneId] ?? null;
}

/** 信息卡与建筑资料 Oracle 的逐项差异（空数组=完全一致；用于硬断言）。 */
export function cardOracleMismatches(card, oracle) {
  const out = [];
  if (!card || !oracle) return ["card-or-oracle-missing"];
  if (card.visible !== true) out.push("card-not-visible");
  if (card.title !== oracle.title) out.push(`title:${card.title ?? "无"}!==${oracle.title}`);
  if (card.size !== oracle.sizeText) out.push(`size:${card.size ?? "无"}!==${oracle.sizeText}`);
  // mapInfoData.ts:188-195：zoneSummary.totalLoot=0 时产品清空 rewards 并提示「无室内可搜刮物资」。
  // 静态 mapRewardItems 仅作有物资时的 Oracle；口径同 b01-dev-b01-12#diffCardAgainstExpected。
  const zeroLootCleared = /无室内可搜刮物资/.test(String(card.notice ?? ""));
  const expectedCount = zeroLootCleared ? 0 : oracle.rewardCount;
  if (expectedCount > 0) {
    if (card.rewardsVisible !== true) out.push("rewards-section-hidden");
    if (!REWARD_HEADER_RE.test(String(card.rewardsHeader ?? ""))) out.push(`rewardsHeader:${card.rewardsHeader ?? "无"}`);
    const altMissing = (card.rewardAlts ?? []).filter((a) => !String(a || "").trim()).length;
    if (altMissing > 0) out.push(`reward-alt-empty:${altMissing}`);
  }
  if (Number(card.rewardCount) !== expectedCount) out.push(`rewardCount:${card.rewardCount}!=${expectedCount}`);
  return out;
}

/**
 * 确保标记可点击并点击打开信息卡：返回 { ok, kind, reason, via, card, marker, state }。
 * kind=missing-oracle|marker-not-clickable|card-not-open 用于行级 data-precondition skip。
 */
export async function openSizeBuildingCard(page, zoneId) {
  const oracle = oracleOfZone(zoneId);
  if (!oracle) return { ok: false, kind: "state", reason: `缺少建筑资料 Oracle（${zoneId}）`, oracle: null };
  const markerId = `zone:${zoneId}`;
  const clickable = await ensureMarkerClickable(page, markerId);
  if (!clickable.ok) {
    return {
      ok: false, kind: "input", oracle,
      reason: `建筑标记不可点击（${markerId}：${clickable.reason ?? "unknown"}；拖拽 ${clickable.pans?.length ?? 0} 次）`,
      marker: clickable.state ?? null,
    };
  }
  const clicked = await clickBuildingMarker(page, markerId);
  if (!clicked.ok) {
    return {
      ok: false, kind: "input", oracle, via: clicked.via,
      reason: `点击建筑后信息卡未弹出（${markerId}；via=${clicked.via}；selected=${clicked.state?.selectedMarkerId ?? "无"}）`,
      marker: clicked.markerAfter ?? clickable.state ?? null,
    };
  }
  return {
    ok: true, kind: null, oracle, via: clicked.via,
    card: clicked.card, marker: clicked.markerAfter ?? clickable.state ?? null,
    state: clicked.state ?? null,
  };
}
