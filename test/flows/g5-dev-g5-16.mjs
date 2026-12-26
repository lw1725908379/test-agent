/**
 * g5-dev-g5-16：ROW-326（协同行动超时 / 独自前往不拉队友 / 城市中调整编成提示锁定）专属 flow。
 *
 * 复用：g5-dev-g5-12（readPartyPanel/readPartyState/openPartyPanel/closePartyPanel）、g5-dev-g5-15
 * （readPartyLockView/readOnlineProbeContext/partyCityLockSourceFacts/partyCoopSourceFacts）、
 * g6-dev-g6-16（readPartyCapability/partyTravelSourceFacts）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 * - 城市内编成锁定：`backend/partyHud.ts:227 locked = isCityMap(curRoom) || curRoom==="prison" || curRoom==="battle"`
 *   （isCityMap: `core/data/cityMaps.ts:7` city/roam；currentRoomOf: partyHud.ts:48-59）；
 *   `ui/panels/party.ts:302,315-318,326,329`（canInvite=!locked&&!full&&(!partyId||leader)；lockPillLabel「行动中已锁定」/
 *   lockDescText「返回火烈鸟礁或大地图后可邀请或离队」/lockTip「主城行动或红名号羁留期间锁定小队编成；返回火烈鸟礁后可邀请或
 *   调整成员。」；idInputDisabled=!canInvite||busy；inviteDisabled=locked||busy）；
 *   `ui-components/web/social/party-modal-view/index.ts:197-200,284-286`（.rn-pc-pm-lock-bar/.rn-pc-pm-lock-pill(title=lockTip)/
 *   .rn-pc-pm-lock-desc）；`ui/panels/partyData.ts:164-205 buildPartyFooter`（locked hint + leaveDisabled）。
 * - 协同行动超时：`net/party.ts:30 PARTY_READY_MS=15000`；`proposeEnterCity :749-790`；tick `:1088-1090` 超时静默清 readyCheck，
 *   不 dispatchEnterCity/不转房、无额外 toast。
 * - 独自前往：`core/systems/drops.ts:867-886` 火烈鸟礁出口仅「打开全局地图」「前往迈阿密海滨特区」（无独自前往）；
 *   `net/host.ts:1441-1445` solo=true 且 party.size>=2 → toast PARTY_SOLO_CITY_BLOCKED「单独进城前请先退出小队」并拦截；
 *   `core/systems/party.ts:48-77 partyCityEntryPlan` 标签仅 进入/全队进入/准备并提醒队长/提醒队长出发。
 *
 * 约束：0534 单账号真实 UI 探测（P 开面板读锁定条/邀请禁用）；0532/0533 双号行按 state skip 并记录源码事实（不伪造）。
 */
import { readPartyPanel, readPartyState, openPartyPanel, closePartyPanel } from "./g5-dev-g5-12.mjs";
import { readPartyLockView, readOnlineProbeContext, partyCityLockSourceFacts, partyCoopSourceFacts } from "./g5-dev-g5-15.mjs";
import { readPartyCapability, partyTravelSourceFacts } from "./g6-dev-g6-16.mjs";

/** 在联机 roam（城市）内真实打开小队面板并读取锁定条/邀请禁用态，随后关闭。hooks.onOpen 在面板仍打开时回调（截图用）。 */
export async function probeCityPartyLock(page, { reason = "g5-16-city-lock", hooks = {} } = {}) {
  const ctxBefore = await readOnlineProbeContext(page);
  const open = await openPartyPanel(page, { reason }).catch((e) => ({ ok: false, via: null, reason: String(e?.message ?? e), panel: null, state: null }));
  const panel = await readPartyPanel(page);
  const lock = await readPartyLockView(page);
  const state = await readPartyState(page);
  const ctx = await readOnlineProbeContext(page);
  if (typeof hooks.onOpen === "function") await hooks.onOpen({ panel, lock, state, ctx }).catch(() => undefined);
  const close = await closePartyPanel(page).catch(() => ({ ok: false, via: "error" }));
  return {
    ctxBefore,
    open: { ok: open?.ok === true, via: open?.via ?? null, reason: open?.reason ?? null },
    panel, lock, state, ctx,
    close: { ok: close?.ok === true, via: close?.via ?? null },
  };
}

/** 归一城市锁定探测为可断言结构（problems 空即通过）。 */
export function analyzeCityPartyLock(probe) {
  const lock = probe?.lock ?? {};
  const panel = probe?.panel ?? {};
  const state = probe?.state ?? {};
  const ctx = probe?.ctx ?? {};
  const problems = [];
  if (probe?.open?.ok !== true) problems.push(`party 面板未打开（${probe?.open?.reason ?? "unknown"}）`);
  if (panel.open !== true) problems.push("panel.open≠true");
  if (state.remote !== true) problems.push(`非联机 remote（remote=${state.remote}）`);
  if (state.locId !== "roam" && ctx.locId !== "roam") problems.push(`非城内 roam（state.locId=${state.locId ?? "无"} ctx.locId=${ctx.locId ?? "无"}）`);
  if (lock.lockVisible !== true) problems.push("锁定条 .rn-pc-pm-lock-bar 不可见");
  if (!/锁定/.test(String(lock.pillText ?? ""))) problems.push(`lockPill 文案未含「锁定」（实际=${lock.pillText || "空"}）`);
  if (!(/主城行动/.test(String(lock.pillTitle ?? "")) && /锁定/.test(String(lock.pillTitle ?? "")) && /编成/.test(String(lock.pillTitle ?? "")))) {
    problems.push(`lockPill title(lockTip) 未含「主城行动/锁定/编成」（实际=${lock.pillTitle || "空"}）`);
  }
  if (!/返回火烈鸟礁/.test(String(lock.descText ?? ""))) problems.push(`lockDesc 未含「返回火烈鸟礁」（实际=${lock.descText || "空"}）`);
  const inviteDisabled = Boolean(lock.input?.disabled === true || lock.button?.disabled === true);
  if (!inviteDisabled) problems.push(`邀请输入框/按钮未被禁用（input.disabled=${lock.input?.disabled} button.disabled=${lock.button?.disabled}）`);
  return {
    problems,
    inviteDisabled,
    lockOk: problems.length === 0,
    lock: {
      visible: lock.lockVisible === true, pillText: lock.pillText ?? "", pillTitle: lock.pillTitle ?? "", descText: lock.descText ?? "",
      inviteBoxVisible: lock.inviteBoxVisible === true,
      input: lock.input ?? null, button: lock.button ?? null, reasonTexts: lock.reasonTexts ?? [],
      emptySlots: lock.emptySlots ?? [], footerVisible: lock.footerVisible === true,
    },
    panel: {
      open: panel.open === true, title: panel.title ?? "", mode: panel.mode ?? "", tabs: panel.tabs ?? [],
      memberSlots: (panel.memberSlots ?? []).length, emptySlots: (panel.emptySlots ?? []).length,
      footer: panel.footer ?? null,
    },
    state: { partyId: state.partyId ?? null, memberCount: state.memberCount ?? 0, remote: state.remote === true, locId: state.locId ?? null },
    ctx: {
      remote: ctx.remote === true, locId: ctx.locId ?? null, partySize: ctx.partySize ?? null,
      otherPlayers: ctx.otherPlayers ?? null, identity: ctx.identity ?? null, partyId: state.partyId ?? null,
    },
  };
}

export {
  readPartyCapability, partyTravelSourceFacts, partyCityLockSourceFacts, partyCoopSourceFacts,
  readOnlineProbeContext, readPartyLockView, readPartyPanel, readPartyState, openPartyPanel, closePartyPanel,
};
export default {
  probeCityPartyLock, analyzeCityPartyLock, readPartyCapability, partyTravelSourceFacts,
  partyCityLockSourceFacts, partyCoopSourceFacts, readOnlineProbeContext, readPartyLockView,
};
