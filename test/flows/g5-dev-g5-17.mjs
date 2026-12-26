/**
 * g5-dev-g5-17：ROW-327（RN-1127-0536 队长离开小队）专属 flow。
 *
 * 复用：g5-dev-g5-12（readPartyPanel/readPartyState/openPartyPanel/closePartyPanel/ensureSoloPartyState）、
 * g5-dev-g5-15（readPartyLockView/readOnlineProbeContext/partyLeaveSourceFacts）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a，只读）：
 * - 底栏/离开入口：`ui/panels/partyData.ts:164-205 buildPartyFooter`：`!st.partyId → return null`（未组队不渲染底栏，
 *   无「离开小队」/「解散小队」按钮）；有队伍时 `leaveLabel=partyLeaveCopy(st).buttonLabel`、`leaveDisabled=st.locked||busy`、
 *   locked hint「主城或战场行动期间锁定编成，返回火烈鸟礁后可离队」。
 * - 确认文案/成功提示：`realm-ui/realmParty.ts:19-41 partyLeaveCopy`：单人（others.length===0）solo=true→按钮「解散小队」/
 *   确认「确认解散当前小队？」/toast「已解散小队」；队长且 others.length>=2→「离开后队长将自动移交给 {0}，确认离开小队？」；
 *   否则「离开后你将退出当前小队，转为单人模式。」；有队友 toast「你已离开小队」。
 * - 客户端：`ui/panels/party.ts:136-150 runLeaveParty`（backend.social.leaveParty → runRealmPartyAction）、`:232-279`
 *   onStartLeave/onCancelLeave/onConfirmLeave（locked/无 party/busy 不处理；进入确认态「取消」/「确认离开」）。
 * - 服务端：`services/lobby/internal/service/social.go:336-375 PartyLeave`（validatePartyRoutes 非安全地点拒绝；
 *   notifyPartyChanged 通知队友）；`services/lobby/internal/repo/party/memory.go:256-330 leaveLocked`：离队后剩 ≤1 人→
 *   整队解散（剩余最后 1 人也脱离恢复单人）；剩 2 人且队长离队→`sort.Strings(ids)` 最小 openid 继任队长。
 *
 * 约束：2 人队队长离队需第二真人账号入队（双号）→ 行级 state skip；单账号仅真实探测 motel 未组队面板（无底栏/无离队按钮）。
 */
import { readPartyPanel, readPartyState, openPartyPanel, closePartyPanel, ensureSoloPartyState } from "./g5-dev-g5-12.mjs";
import { readPartyLockView, readOnlineProbeContext, partyLeaveSourceFacts } from "./g5-dev-g5-15.mjs";

/** motel 联机：确保未组队 → 真实 P 打开小队面板 → 读 footer/memberSlots/lock → 关闭，返回证据。hooks.onOpen 在面板仍打开时回调（截图用）。 */
export async function probeSoloPartyFooter(page, { why = "G5-17", summary = null, reason = "g5-17-solo-footer", hooks = {} } = {}) {
  const solo = await ensureSoloPartyState(page, { summary, why }).catch((e) => ({ ok: false, via: "error", reason: String(e?.message ?? e), state: null }));
  const before = await readPartyState(page);
  const open = await openPartyPanel(page, { reason }).catch((e) => ({ ok: false, via: null, reason: String(e?.message ?? e), panel: null, state: null }));
  const panel = await readPartyPanel(page);
  const lock = await readPartyLockView(page);
  const state = await readPartyState(page);
  const ctx = await readOnlineProbeContext(page);
  if (typeof hooks.onOpen === "function") await hooks.onOpen({ panel, lock, state, ctx }).catch(() => undefined);
  const close = await closePartyPanel(page).catch(() => ({ ok: false, via: "error" }));
  return {
    solo: { ok: solo?.ok === true, via: solo?.via ?? null, reason: solo?.reason ?? null },
    before: { partyId: before?.partyId ?? null, outgoingCount: (before?.outgoingInvites ?? []).length },
    open: { ok: open?.ok === true, via: open?.via ?? null, reason: open?.reason ?? null },
    panel, lock, state, ctx,
    close: { ok: close?.ok === true, via: close?.via ?? null },
  };
}

/** 归一未组队面板探测（problems 空即通过）：未组队 footer=null、仅本人 1 成员槽、安全区不锁、无离开按钮。 */
export function analyzeSoloFooter(probe) {
  const panel = probe?.panel ?? {};
  const state = probe?.state ?? {};
  const lock = probe?.lock ?? {};
  const ctx = probe?.ctx ?? {};
  const problems = [];
  if (probe?.open?.ok !== true) problems.push(`party 面板未打开（${probe?.open?.reason ?? "unknown"}）`);
  if (panel.open !== true) problems.push("panel.open≠true");
  if (state.remote !== true) problems.push(`非联机 remote（remote=${state.remote}）`);
  if (state.partyId != null) problems.push(`单账号应未组队 partyId=null（实际=${state.partyId}；solo.ok=${probe?.solo?.ok} solo.reason=${probe?.solo?.reason ?? "无"}）`);
  if (panel.footer !== null && panel.footer !== undefined) problems.push(`未组队不应渲染底栏（footer=${JSON.stringify(panel.footer)}）`);
  if ((panel.memberSlots ?? []).length !== 1) problems.push(`成员槽应仅本人 1 个（实际 ${(panel.memberSlots ?? []).length}）`);
  if ((panel.emptySlots ?? []).length !== 2) problems.push(`空槽应为 2 个（实际 ${(panel.emptySlots ?? []).length}）`);
  if (lock.lockVisible === true) problems.push("motel 安全区不应显示城市锁定条（lockVisible=true）");
  const leaveButtons = (panel.footer?.buttons ?? []).filter((b) => /离开小队|解散小队|确认离开/.test(String(b?.text ?? "")));
  if (leaveButtons.length > 0) problems.push(`未组队面板不应出现离队按钮（${leaveButtons.map((b) => b.text).join("/")}）`);
  const selfSlot = (panel.memberSlots ?? [])[0] ?? null;
  return {
    problems,
    ok: problems.length === 0,
    footerNull: panel.footer == null,
    hasLeaveBtn: leaveButtons.length > 0,
    memberSlots: (panel.memberSlots ?? []).length,
    emptySlots: (panel.emptySlots ?? []).length,
    selfSlot: selfSlot ? { name: selfSlot.name ?? "", isMe: selfSlot.isMe === true, status: selfSlot.status ?? "", selfTag: selfSlot.selfTag ?? "" } : null,
    lock: { lockVisible: lock.lockVisible === true, pillText: lock.pillText ?? "", descText: lock.descText ?? "" },
    panel: {
      open: panel.open === true, title: panel.title ?? "", mode: panel.mode ?? "", tabs: panel.tabs ?? [],
      footer: panel.footer ?? null, inviteBox: panel.inviteBox ? { inputDisabled: panel.inviteBox.input?.disabled === true, buttonDisabled: panel.inviteBox.button?.disabled === true } : null,
    },
    state: { partyId: state.partyId ?? null, outgoingCount: (state.outgoingInvites ?? []).length, remote: state.remote === true, locId: state.locId ?? null },
    ctx: { remote: ctx.remote === true, locId: ctx.locId ?? null, partySize: ctx.partySize ?? null, otherPlayers: ctx.otherPlayers ?? null, identity: ctx.identity ?? null },
  };
}

export {
  partyLeaveSourceFacts, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel,
  ensureSoloPartyState, readPartyLockView, readOnlineProbeContext,
};
export default { probeSoloPartyFooter, analyzeSoloFooter, partyLeaveSourceFacts };
