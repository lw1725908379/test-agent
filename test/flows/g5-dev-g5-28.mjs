/**
 * g5-dev-g5-28：ROW-338（通行期结束后修复住宅 / 核对攻守回执与重复取款 / 目标房主不满足在线同据点条件）专属 flow。
 *
 * 复用 g5-dev-g5-27.mjs 全部只读能力（readHomeRaidState/prepareOwnHomeProbeEnv/probeOwnerSecurityPanel/probeBaseDecoderRejected/
 * homeRaidSourceFacts/closeOwnerPanel）并补充 owner 修复上下文与回执上下文归一。
 *
 * 产品源码（只读 D:/codes/redname 当前工作树；D:/codes/redname-server @ ad3966a）：
 * - 通行期/修复：services/economy/internal/service/estate/security.go:336-379（breach defense==0→Until=now+480000；repair 仅 tenant
 *   且 Damage!=0&&now>=Until→Damage=0/Until=0/SafeUntil=nil）；server/gamesvr/estates.ts:116-146（breachDoorsOpen/accessUntilH/accessUntilMs/
 *   repairUntilMs 投影）；render/homeFuseInteraction.ts:104-210 + home-fuse-interact-ui.json（owner breached_open/damaged_cooldown 修理置灰
 *   🔒 倒计时/fallback 破门通行期间无法修复；owner_damaged_repairable 可修 hold 3s HOME_REPAIR_MS=3000）；core/systems/base/defense.ts:31-42
 *   repairBlock（建筑防御完好/破门通行期间无法修复）/repairBuilding（清 breach/accessUntilH/raidParticipants/raidTaken）。
 * - 生产/洗钱：security.go:373 breach 置 RaidUntil=now+1h（repair 不清）；wash.go:118-119,259 RaidUntil>now 阻断洗钱；workshop.go:405-439
 *   工坊任务 DoneAt 推进，不读 RaidUntil/Until。
 * - 回执：raidReceipts.ts:30-43 saveRaid 双端写入（攻方 g.p + 房主 target.owner.player）；raid.ts:286-300 recordOnlineRaidReceipt 单方；
 *   ui/panels/baseBuilding.ts:433,607-611 / ui-mobile/panels/baseBuilding.ts:254-267 / realm-ui/realmInteraction.ts:193-201 展示；
 *   原生 economy ApplySceneSecurity 未见回执写入/投影（双号回归实测确认）。
 * - 在线同据点条件（0608）：旧共享主机 sharedRaid.ts:11-50 decodeSharedHome + access.ts:9-25 raidTarget 要求同据点在线房主 seat，
 *   否则「需房主在本据点在线时才能攻击其建筑」；原生 externalCycle settlement room.ts:4390-4392 对 base.* 非 NATIVE_BASE_COMMANDS
 *   toast「请使用地块安保或工作台操作」；原生 homeAction/security.go 无 owner 在线提示文案（仅非 owner/距离/通行期/客态校验）。
 *
 * 约束：三条均双号硬前置 → 单号 state skip（含「第二」）；单号仅做自有据点/自宅 owner 安保页（修复就绪/回执空态）+ 自宅 base.decoder
 * 只读拒绝探针，不伪造修复/回执/重复取款结果。
 */
import {
  readHomeRaidState, prepareOwnHomeProbeEnv, probeOwnerSecurityPanel, probeBaseDecoderRejected,
  homeRaidSourceFacts, readToastTexts, closeOwnerPanel, closeVisiblePanels, closeAllVisiblePanels,
  readOnlineProbeContext, readSecondAccountCapability,
} from "./g5-dev-g5-27.mjs";

export {
  readHomeRaidState, prepareOwnHomeProbeEnv, probeOwnerSecurityPanel, probeBaseDecoderRejected,
  homeRaidSourceFacts, readToastTexts, closeOwnerPanel, closeVisiblePanels, closeAllVisiblePanels,
  readOnlineProbeContext, readSecondAccountCapability,
};

/** 依据只读 state + owner 安保面板 snapshot 归一「修复就绪/通行期/正常」与文案分支（不伪造损坏状态）。 */
export function readOwnerRepairContext(state, panel = null) {
  const home = state?.home ?? null;
  const clockH = Number.isFinite(Number(state?.clockH)) ? Number(state.clockH) : null;
  const breach = Number(home?.breach ?? 0) || 0;
  const accessH = Number.isFinite(Number(home?.accessUntilH)) ? Number(home.accessUntilH) : 0;
  const passageActive = breach > 0 && clockH !== null && accessH > clockH;
  const damagedRepairable = breach > 0 && !passageActive;
  const normal = breach === 0;
  const repairBlockText = normal ? "建筑防御完好" : (passageActive ? "破门通行期间无法修复" : null);
  const body = String(panel?.bodyText ?? "");
  const paneTexts = Array.isArray(panel?.paneTexts) ? panel.paneTexts.join(" ") : "";
  const textAll = `${body} ${paneTexts}`;
  const primaryText = String(panel?.primary?.text ?? "");
  const logMatch = textAll.match(/.{0, 10}(?:突袭记录|暂无突袭记录|还没有突袭记录).{0, 28}/);
  return {
    ok: Boolean(state?.ok),
    breach,
    accessUntilH: home?.accessUntilH ?? null,
    accessUntilMs: home?.accessUntilMs ?? null,
    repairUntilMs: home?.repairUntilMs ?? null,
    breachDoorsOpen: home?.breachDoorsOpen === true,
    clockH,
    passageActive, damagedRepairable, normal,
    repairBlockText,
    repairHoldSec: 3,
    repairVisibleLabelRe: /修复防御|防御|按住修理/,
    panelHasRepairLabel: /修复防御|防御完好|按住修理|修复/.test(`${primaryText} ${textAll}`),
    panelHasSecurityText: /防御|安保|保险丝|修复/.test(textAll),
    panelPrimaryText: primaryText,
    panelRaidLogText: logMatch ? logMatch[0].trim() : null,
    panelSaysNoRaidLog: /暂无突袭记录|还没有突袭记录/.test(textAll),
    panelHasRaidLogTitle: /突袭记录/.test(textAll),
    raidReceipts: state?.raidReceipts ?? null,
    raidLogCount: Number(state?.raidLogCount ?? 0) || 0,
  };
}

/** 回执/重复取款源码事实（summary/limitations 记录；双号回归核对清单）。 */
export function receiptsSourceFacts() {
  return [
    "回执模型：core/systems/base/raidReceipts.ts:30-43 saveRaid(g,b,result,losses) 写 target.base.raidLog.push + appendRaidReceipt(g.p)（攻方）+ appendRaidReceipt(target.owner.player)（房主），双端同一条 receipt{id,plot,building,owner,visitor,result,losses}；raid.ts:286-300 recordOnlineRaidReceipt 单方写入（突袭者攻破安保防线/突袭结束）。",
    "回执展示：ui/panels/baseBuilding.ts:433,607-611（owner 安保页 receipts 过滤 plot，slice(-6).reverse() → 突袭记录 entries / 暂无突袭记录）；ui-mobile/panels/baseBuilding.ts:254-267（突袭记录（最近 N 条）/还没有突袭记录。）；realm-ui/realmInteraction.ts:193-201（realmProperty 面板 receipts 段）。",
    "原生联机现状：services/economy/internal/service/estate/security.go 各 verb 未见 raidReceipts/raidLog 写入；remote 客户端也未见 raidReceipts 线协议投影（跨仓 grep 无 raid_receipts/RaidReceipts）→ 双号实测需记录两端是否出现回执；若缺失按产品缺口/needs-human 候选记录，不伪造。",
    "重复取款防护：security.go:396-400 take_cash amt=min(box.Cash,20000)、box.Cash-=amt 并签发 PendingDelivery（CashMintStep:recover）；server/gamesvr/custody.ts:416-421,449-459 OpID 幂等重放 + hasAppliedDelivery 防重复签收；box.Cash<=0 再次请求→ErrScheduleIllegalTransition；take_dirty 以 DirtyTaken 上限 20000-DirtyTaken 限制同一建筑本轮合计（security.go:420-445）。",
    "修复不清 RaidUntil：security.go:373 breach 时 land.RaidUntil=now+3600000；repair（:336-346）只清 Damage/Until/SafeUntil；wash.go:118-119,259 在 RaidUntil>now 时拒绝洗钱启停/领取；workshop.go:405-439 工坊任务按 DoneAt 推进不读 RaidUntil/Until → 「防御恢复后继续生产」按双号实测记录（洗钱可能仍被 RaidUntil 锁，工坊任务继续）。",
    "0608 文案差异：需房主在本据点在线时才能攻击其建筑 仅存在于旧共享主机 decodeSharedHome（sharedRaid.ts:11-50/access.ts:9-25）；原生 externalCycle settlement room.ts:4390-4392 对 base.*（非 NATIVE_BASE_COMMANDS）toast 请使用地块安保或工作台操作；原生 home fuse property（homeAction.ts/security.go）无 owner 在线校验文案，只有 !owner/atHomeFuse/accessUntilH<=clockH/guestGeneration 校验。",
  ];
}

export default {
  readOwnerRepairContext,
  receiptsSourceFacts,
  readHomeRaidState,
  prepareOwnHomeProbeEnv,
  probeOwnerSecurityPanel,
  probeBaseDecoderRejected,
  homeRaidSourceFacts,
  readToastTexts,
  closeOwnerPanel,
  closeVisiblePanels,
  closeAllVisiblePanels,
  readOnlineProbeContext,
  readSecondAccountCapability,
};
