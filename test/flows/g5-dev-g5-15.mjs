/**
 * g5-dev-g5-15：ROW-325（联机小队无效/重复邀请、协同行动确认与拒绝）及 G5-15~18 共享能力 flow。
 *
 * 复用：g5-dev-g5-12（readSecondAccountCapability/readPartyState/readPartyPanel/openPartyPanel/closePartyPanel/
 * setPartyInput/submitPartyInvite/ensureSoloPartyState）、g6-dev-g6-16（readPartyCapability/partyTravelSourceFacts）、
 * b09-dev-b09-06（closeAllVisiblePanels/readToasts/readSoloState）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读；redname-server @ ad3966a，只读）：
 * - 邀请校验：`core/openid.ts:1-15`（32 位小写 hex openid，非全零）；`backend/partyHud.ts:257-289 validatePartyInviteInput`
 *   （空→请输入玩家 ID；含 …/...→玩家 ID 不完整；!isValidOpenId→玩家 ID 格式不正确；==自己→不能邀请自己；
 *   memberIds 含目标→对方已在你的小队中；count>=3→小队人数已满（上限 3 人）；count+outgoing>=3→待回应的邀请已满）；
 *   `ui/panels/party.ts:247-256 onSubmitInviteId`（校验失败 idError→sync 展示 `.rn-pc-pm-reason`+aria-invalid，不发请求）；
 *   `:91-112 sendPartyInvite`（remote → backend.social.inviteToParty → realm-ui/realmParty.ts:78-91 runRealmPartyAction，
 *   失败 g.toast(res.error,"warn")）。
 * - 服务端：`services/lobby/internal/service/social.go:135-230 PartyInvite`（自邀 ErrLobbySquadSelfInvite；profile 不存在/异
 *   realm/epoch → ErrLobbySocialTarget；离线 ErrLobbySquadTargetOffline；已在队 ErrLobbySquadAlreadyMember.Explain("对方已在你的
 *   小队中")；隐私屏蔽 ErrLobbySocialBlocked）；`api/pb/errorspb/failures_gen.go:93-103`（40102 小队最多三人 / 40105 玩家已在
 *   其他小队 / 40107 不能邀请自己加入小队 / 40108 目标玩家当前不在线 / 40201 无法向这名玩家发送私信 / 40204 找不到该玩家）。
 * - 协同行动（全队进城）：`net/party.ts:30 PARTY_READY_MS=15000`、`:749-790 proposeEnterCity`（party<2→"solo"；readyCheck
 *   已存在→小队当前已有正在确认的行动；`core/systems/party.ts:35-38 partyCityEntryBlocked` 全员同 room(map/motel)；建
 *   readyCheck{kind:"enterCity",totalSec:15,expiresAtMs:now+15s} + 发起 toast「已发起全队进入迈阿密海滨特区，等待队友确认」；
 *   全员 ready→dispatchEnterCity）；`:648-666 respondPrompt`（同意→ready→executeReadyCheck；拒绝→p.readyCheck=null +
 *   toastParty(`${me.name} 拒绝了小队行动提议`,"warn")，不 dispatch/不转房）；`:1088-1090` tick 超时 `readyCheck=null`。
 * - 城市锁编成：`backend/partyHud.ts:227 locked = isCityMap(curRoom) || curRoom==="prison" || curRoom==="battle"`；
 *   `ui/panels/party.ts:302 canInvite = !st.locked && !full && (!st.partyId || st.leader)`、`:315-318 lockPillLabel「行动中已锁定」/
 *   lockDescText「返回火烈鸟礁或大地图后可邀请或离队」/lockTip「主城行动或红名号羁留期间锁定小队编成；返回火烈鸟礁后可邀请或
 *   调整成员。」、`:326 idInputDisabled: !canInvite || busy`、`:329 inviteDisabled: st.locked || busy`；
 *   `ui-components/web/social/party-modal-view/index.ts:197-200,284-286`（`.rn-pc-pm-lock-bar`/`.rn-pc-pm-lock-pill`(title=lockTip)/
 *   `.rn-pc-pm-lock-desc`）。
 * - 离队：`ui/panels/partyData.ts:164-205 buildPartyFooter`（!partyId→null 无底栏；leaveLabel=partyLeaveCopy(st).buttonLabel；
 *   leaveDisabled: st.locked||busy）；`ui/panels/party.ts:136-150,232-279 runLeaveParty/onStartLeave/onConfirmLeave`；
 *   `realm-ui/realmParty.ts:19-41 partyLeaveCopy`（单人「解散小队」/「已解散小队」；2 人队队长离队通用「离开后你将退出当前小队，
 *   转为单人模式。」；3 人队队长「离开后队长将自动移交给 {0}，确认离开小队？」；成功 toast「你已离开小队」）；
 *   `services/lobby/internal/service/social.go:336-375 PartyLeave`（validatePartyRoutes 非安全地点拒绝 + notifyPartyChanged）；
 *   `services/lobby/internal/repo/party/memory.go:256-330 leaveLocked`（离队后剩 ≤1 人→自动解散；剩 2 人且队长离队→
 *   sort.Strings 最小 openid 继任）。
 * - 容器占用：`core/systems/city/lootSession.ts:113-170 lootBusy/claimLoot/releaseLoot/current`（busyBy 快照兜底；占用文案
 *   「容器正被其他人搜索」）；`studioLootRules.ts:1739,1819`（grid_search option blocked=role??busy）；`city/index.ts:722,1408,
 *   1454,1603,1189`；`net/host.ts:886-912` 权威端写 data.busyBy=ownerId 同步。
 *
 * 约束：双号行按 readSecondAccountCapability 行级 state skip（不伪造 B 端）；单账号真实 UI 探测只读/校验不伪造。
 */
import { randomUUID } from "node:crypto";
import { pollUntil } from "./poll.mjs";
import {
  readSecondAccountCapability, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel,
  setPartyInput, submitPartyInvite, ensureSoloPartyState,
} from "./g5-dev-g5-12.mjs";
import { readToasts } from "./b09-dev-b09-06.mjs";

export { readSecondAccountCapability, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel, setPartyInput, submitPartyInvite, ensureSoloPartyState };

/** 生成一个格式合法（32 位小写 hex、非全零）但几乎不可能存在的 openid，用于「不存在但格式合法」邀请探测。 */
export function newRandomOpenId() {
  const raw = randomUUID().replace(/-/g, "").toLowerCase();
  return raw === "0".repeat(32) ? `${raw.slice(0, 31)}1` : raw;
}

/** 联机探测上下文（remote/hosted/场景/小队人数/同场其他真人数/身份/能力）。 */
export async function readOnlineProbeContext(page) {
  return page.evaluate(() => {
    const root = window.__game ?? null;
    const g = root?.link?.g ?? root;
    if (!g) return { ok: false, reason: "no-game" };
    const loc = g.loc ?? null;
    const ch = loc?.player ?? null;
    const players = (Array.isArray(loc?.chars) ? loc.chars : []).filter((c) => c && c.kind === "player");
    const realmParty = g.realm?.party?.party ?? null;
    const realmMembers = realmParty?.members && typeof realmParty.members === "object" ? Object.keys(realmParty.members).length : 0;
    let seatPartySize = 0;
    try { seatPartySize = Number(g.seat?.sys?.party?.size ?? 0) || 0; } catch { seatPartySize = 0; }
    const partySize = Math.max(1, seatPartySize, realmMembers);
    const cap = g.backend?.capabilities ?? null;
    const openid = g.realm?.openid ?? g.openid ?? null;
    return {
      ok: true,
      remote: Boolean(g.remote), hosted: Boolean(g.hosted), hasServer: Boolean(g.hasServer), externalCycle: Boolean(g.externalCycle),
      backendMode: g.backend?.mode ?? null,
      locId: loc?.def?.id ?? null, locKind: loc?.def?.kind ?? null, locName: loc?.def?.name ?? null,
      identity: g.p?.identity ?? null, openid: openid ? String(openid) : null,
      playerCount: players.length,
      otherPlayers: ch ? players.filter((p) => p !== ch).length : players.length,
      partySize, seatPartySize, realmMemberCount: realmMembers,
      realmPartyId: realmParty?.id ?? null,
      realmLeader: realmParty?.leader_openid ?? realmParty?.leaderOpenId ?? null,
      capabilities: cap ? { mode: cap.mode ?? null, remoteParty: Boolean(cap.remoteParty), multiplayer: Boolean(cap.multiplayer) } : null,
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/**
 * 读小队面板锁定条/邀请输入/底栏 DOM（复用 party-modal-view 类名）：
 * lockVisible（.rn-pc-pm-lock-bar 可见）、pillText/pillTitle(lockTip)/descText、inviteBox input/button/reason、emptySlots muted、
 * footerVisible。
 */
export async function readPartyLockView(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="party"]')].filter(vis).at(-1) ?? null;
    if (!panel) {
      return { open: false, lockVisible: false, pillText: "", pillTitle: "", descText: "", inviteBoxVisible: false, input: null, button: null, reasonTexts: [], emptySlots: [], footerVisible: false };
    }
    const lockBar = panel.querySelector(".rn-pc-pm-lock-bar");
    const pill = panel.querySelector(".rn-pc-pm-lock-pill");
    const desc = panel.querySelector(".rn-pc-pm-lock-desc");
    const box = panel.querySelector(".rn-pc-pm-invite-box");
    const input = box?.querySelector("input.rn-pc-pm-input") ?? null;
    const btn = box?.querySelector("button.rn-pc-pm-btn") ?? null;
    const reasonEls = box ? [...box.querySelectorAll(".rn-pc-pm-reason")].filter(vis).map(tx).filter(Boolean) : [];
    const emptySlots = [...panel.querySelectorAll('.rn-pc-pm-slots > .rn-pc-pm-slot[data-kind="empty"]')].map((el) => ({
      muted: tx(el.querySelector(".rn-pc-pm-empty-muted")),
      hint: tx(el.querySelector(".rn-pc-pm-empty-hint")),
      cta: tx(el.querySelector(".rn-pc-pm-invite-cta")),
      interactive: el.dataset.interactive === "true",
      disabled: el.disabled === true,
    }));
    const footer = panel.querySelector(".rn-pc-pm-footer");
    return {
      open: true,
      lockVisible: Boolean(lockBar && vis(lockBar)),
      pillText: pill ? tx(pill) : "",
      pillTitle: pill?.getAttribute("title") ?? "",
      descText: desc ? tx(desc) : "",
      inviteBoxVisible: Boolean(box && vis(box)),
      input: input
        ? { present: true, disabled: input.disabled === true, value: String(input.value ?? ""), placeholder: input.placeholder ?? "", invalid: input.getAttribute("aria-invalid") === "true" }
        : null,
      button: btn
        ? { present: true, text: tx(btn), disabled: btn.disabled === true, busy: btn.getAttribute("aria-busy") === "true" || btn.classList.contains("is-busy") }
        : null,
      reasonTexts: reasonEls,
      emptySlots,
      footerVisible: Boolean(footer && vis(footer)),
    };
  }).catch(() => ({ open: false, lockVisible: false, pillText: "", pillTitle: "", descText: "", inviteBoxVisible: false, input: null, button: null, reasonTexts: [], emptySlots: [], footerVisible: false }));
}

/**
 * 提交邀请并收集反馈：toastsBefore → submitPartyInvite（真实输入+点击）→ 客户端即时拒绝（errorVisible/invalid）不等待，
 * 否则轮询 fresh toast 直到出现（服务端拒绝走 runRealmPartyAction → g.toast(error,"warn")）或超时。
 */
export async function submitPartyInviteWithFeedback(page, raw, { pressEnter = false, waitToastMs = 4_500, settleMs = 180 } = {}) {
  const toastsBefore = await readToasts(page);
  const res = await submitPartyInvite(page, raw, { pressEnter });
  const clientRejected = res.errorVisible === true || res.invalid === true;
  let fresh = [];
  if (res.ok && !clientRejected) {
    const started = Date.now();
    while (Date.now() - started < waitToastMs) {
      await page.waitForTimeout(settleMs);
      const now = await readToasts(page);
      fresh = now.filter((t) => !toastsBefore.includes(t));
      if (fresh.length > 0) break;
    }
  }
  const panelFinal = await readPartyPanel(page).catch(() => null);
  const stateFinal = await readPartyState(page).catch(() => null);
  return {
    raw,
    ok: res.ok === true,
    stage: res.stage ?? null,
    reason: res.reason ?? null,
    clicked: res.ok === true,
    clientRejected,
    inputValue: res.inputValue ?? panelFinal?.inviteBox?.input?.value ?? null,
    errorText: res.errorText ?? panelFinal?.inviteBox?.reason ?? "",
    errorVisible: res.errorVisible === true || Boolean(String(panelFinal?.inviteBox?.reason ?? "").trim()),
    invalid: res.invalid === true || panelFinal?.inviteBox?.input?.invalid === true,
    button: res.button ?? panelFinal?.inviteBox?.button ?? null,
    partyBefore: {
      partyId: res.partyBefore?.partyId ?? null,
      outgoingCount: (res.partyBefore?.outgoingInvites ?? []).length,
      memberCount: res.partyBefore?.memberCount ?? 0,
    },
    partyAfter: {
      partyId: stateFinal?.partyId ?? null,
      outgoingCount: (stateFinal?.outgoingInvites ?? []).length,
      memberCount: stateFinal?.memberCount ?? 0,
      outgoingInvites: (stateFinal?.outgoingInvites ?? []).map((i) => ({ openid: i.openid ?? null, name: i.name ?? null, leftSec: i.leftSec ?? null })),
    },
    outgoingDelta: (stateFinal?.outgoingInvites?.length ?? 0) - (res.partyBefore?.outgoingInvites?.length ?? 0),
    memberDelta: (stateFinal?.memberCount ?? 0) - (res.partyBefore?.memberCount ?? 0),
    partyIdChanged: (res.partyBefore?.partyId ?? null) !== (stateFinal?.partyId ?? null),
    freshToasts: fresh,
    toastsBefore,
  };
}

/**
 * ROW-325 单账号邀请探测：
 * ① 6 位数字（旧口径格式）→ 当前产品客户端格式校验「玩家 ID 格式不正确」，输入保留、不发请求；
 * ② 随机合法 32 位 hex 不存在 openid → 客户端通过后发 party.invite，服务端返回「找不到该玩家」/离线等 toast（记录原文），
 *    状态不变（partyId 不变、outgoingInvites 不增）。
 */
export async function probePartyInviteInvalid(page, { digits6 = "123456", nonexistent = newRandomOpenId() } = {}) {
  const sixDigit = await submitPartyInviteWithFeedback(page, digits6);
  const nonexistentId = await submitPartyInviteWithFeedback(page, nonexistent);
  return {
    digits6: {
      input: digits6,
      ok: sixDigit.ok, clientRejected: sixDigit.clientRejected,
      inputValue: sixDigit.inputValue, errorText: sixDigit.errorText, errorVisible: sixDigit.errorVisible,
      invalid: sixDigit.invalid, outgoingDelta: sixDigit.outgoingDelta, memberDelta: sixDigit.memberDelta,
      partyIdChanged: sixDigit.partyIdChanged, partyAfter: sixDigit.partyAfter, freshToasts: sixDigit.freshToasts,
      rejectedByFormat: /格式不正确/.test(String(sixDigit.errorText ?? "")),
    },
    nonexistent: {
      openid: nonexistent,
      ok: nonexistentId.ok, clientRejected: nonexistentId.clientRejected,
      inputValue: nonexistentId.inputValue, errorText: nonexistentId.errorText, errorVisible: nonexistentId.errorVisible,
      invalid: nonexistentId.invalid, outgoingDelta: nonexistentId.outgoingDelta, memberDelta: nonexistentId.memberDelta,
      partyIdChanged: nonexistentId.partyIdChanged, partyAfter: nonexistentId.partyAfter, freshToasts: nonexistentId.freshToasts,
      serverErrorRecorded: (nonexistentId.freshToasts ?? []).some((t) => /找不到该玩家|不在线|无法|失败|错误|隐私/.test(t)),
    },
  };
}

/** 等待小队面板出现（openPartyPanel 已被 g5-12 轮询；本函数只做额外稳定抖动等待，防止 live 刷新吞输入）。 */
export async function waitPartyPanelStable(page, { timeoutMs = 3_000, pollMs = 150 } = {}) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    last = await readPartyPanel(page);
    if (last?.open && last?.inviteBox?.input && last?.inviteBox?.button) return { ok: true, panel: last, ms: Date.now() - started };
    await page.waitForTimeout(pollMs);
  }
  return { ok: false, panel: last, ms: Date.now() - started };
}

export { pollUntil };

/** 邀请/校验/服务端口径源码事实（供 limitations/legacyCsvDiff/assert oracleSources）。 */
export function partyInviteSourceFacts() {
  return {
    openid: "core/openid.ts:1-15（OPENID_LENGTH=32、/^[0-9a-f]{32}$/、非全零；normalizeOpenId 去空白/连字符/下划线转小写）",
    validate: "backend/partyHud.ts:257-289 validatePartyInviteInput：空→请输入玩家 ID；含 …/...→玩家 ID 不完整；!isValidOpenId→玩家 ID 格式不正确（6 位数字在此被拒）；==自己→不能邀请自己；memberIds 含目标→对方已在你的小队中；count>=3→小队人数已满（上限 3 人）；count+outgoing>=3→待回应的邀请已满",
    clientReject: "ui/panels/party.ts:247-256 onSubmitInviteId：check.ok=false → idError=tr(check.error); sync()（输入保留、aria-invalid=true、.rn-pc-pm-reason 文案），不发 party.invite；:91-112 sendPartyInvite remote → backend.social.inviteToParty → realm-ui/realmParty.ts:78-91 runRealmPartyAction 失败 g.toast(res.error,'warn')（toast 展示非 inviteBox）",
    serverErrors: "redname-server services/lobby/internal/service/social.go:135-230 PartyInvite；api/pb/errorspb/failures_gen.go:93-103（40102 小队最多三人 / 40105 玩家已在其他小队（.Explain 对方已在你的小队中）/ 40107 不能邀请自己加入小队 / 40108 目标玩家当前不在线 / 40201 无法向这名玩家发送私信 / 40204 找不到该玩家）",
    legacy6Digit: "旧 CSV「6 位 ID / 提示玩家不存在或离线」：当前产品 openid 为 32 位 hex，6 位数字被客户端直接判「玩家 ID 格式不正确」（不发请求）；「格式合法但不存在」以 32 位 hex 由服务端返回「找不到该玩家」/「目标玩家当前不在线」（legacyCsvDiff）",
    selfInvite: "不能邀请自己（validate 先于 已在队 判定；单账号 partyId=null 时 memberIds 为空，无法触发「对方已在你的小队中」——需第二成员入队）",
  };
}

/** 协同行动确认/拒绝/超时源码事实（ROW-325 0530/0531、ROW-326 0532）。 */
export function partyCoopSourceFacts() {
  return {
    readyMs: 15000,
    propose: "net/party.ts:30 PARTY_READY_MS=15000；:749-790 proposeEnterCity：party<2→\"solo\"；readyCheck 已存在→小队当前已有正在确认的行动；partyCityEntryBlocked（core/systems/party.ts:35-38 全员同 room 且为 map/motel）→PARTY_CITY_WAIT；建 readyCheck{id,kind:\"enterCity\",city,byToken,byName,states,totalSec:15,expiresAtMs:now+15000}；发起 toast「已发起全队进入迈阿密海滨特区，等待队友确认」(:784)；全员 ready→dispatchEnterCity（两端一同进入）",
    mirror: "net/party.ts:1129-1155 快照含 prompt/leftSec（队友端由 applyPartyMirror 镜像收到确认框，需第二真人端）",
    accept: "net/party.ts:648-663 respondPrompt(accept)：states.set(me.token,'ready')；全员 ready→p.readyCheck=null→executeReadyCheck→dispatchEnterCity",
    decline: "net/party.ts:653-656 respondPrompt(!accept)：p.readyCheck=null；toastParty(p, `${me.name} 拒绝了小队行动提议`, 'warn')；不 executeReadyCheck/dispatchEnterCity（不强制转房；队长仍在原房间）",
    timeout: "net/party.ts:1088-1090 tick：if (p.readyCheck && nowMs >= p.readyCheck.expiresAtMs) p.readyCheck = null（静默清理，不 dispatch、不转房；无额外 toast）",
    dualPrecondition: "需第二真人账号与独立浏览器上下文同联机火烈鸟礁（同 realm/epoch）；单账号 party<2 时 proposeEnterCity 返回 solo 不产生 readyCheck",
  };
}

/** 城市内编成锁定源码事实（ROW-326 0534）。 */
export function partyCityLockSourceFacts() {
  return {
    lockedRule: "backend/partyHud.ts:227 const locked = isCityMap(curRoom) || curRoom === \"prison\" || curRoom === \"battle\"（isCityMap: core/data/cityMaps.ts:7 id===\"city\"||\"roam\"；currentRoomOf: partyHud.ts:48-59 motel→motel/roam→roam）——锁定仅由房间决定，与小队人数无关",
    panel: "ui/panels/party.ts:302 canInvite = !st.locked && !full && (!st.partyId || st.leader)；:315-318 lockPillLabel「行动中已锁定」/lockDescText「返回火烈鸟礁或大地图后可邀请或离队」/lockTip「主城行动或红名号羁留期间锁定小队编成；返回火烈鸟礁后可邀请或调整成员。」；:326 idInputDisabled: !canInvite || partyBusy；:329 inviteDisabled: st.locked || partyBusy；:330 inviteDisabledReason 仅在 !locked && full 时给出",
    dom: "ui-components/web/social/party-modal-view/index.ts:197-200,284-286：.rn-pc-pm-lock-bar（hidden=!locked）、.rn-pc-pm-lock-pill（text=行动中已锁定，title=lockTip）、.rn-pc-pm-lock-desc（lockDescText）",
    footer: "ui/panels/partyData.ts:164-205 buildPartyFooter：!partyId→null；有队伍时 leaveDisabled: st.locked||busy、locked hint「主城或战场行动期间锁定编成，返回火烈鸟礁后可离队」",
    limitation: "单账号城内仅本人（无第二队员），踢人/转让队长等多人调整不可覆盖；锁定与邀请禁用由房间决定，对单人/多人一致",
  };
}

/** 队长离队/离队入口源码事实（ROW-327 0536）。 */
export function partyLeaveSourceFacts() {
  return {
    footer: "ui/panels/partyData.ts:164-205 buildPartyFooter：!st.partyId → null（未组队不渲染底栏，无离开小队/解散小队按钮）；有队伍时 leaveLabel=partyLeaveCopy(st).buttonLabel、leaveDisabled=st.locked||partyBusy",
    copy: "realm-ui/realmParty.ts:19-41 partyLeaveCopy：others.length===0→solo=true（buttonLabel 解散小队/确认 确认解散当前小队？/successToast 已解散小队）；st.leader && others.length>=2→「离开后队长将自动移交给 {0}，确认离开小队？」；否则「离开后你将退出当前小队，转为单人模式。」；有队友 successToast「你已离开小队」",
    clientFlow: "ui/panels/party.ts:136-150 runLeaveParty → backend.social.leaveParty()（backend/remote/social.ts realmCommand('party.leave') + outgoingInvites.clear()）→ runRealmPartyAction(successToast)；:232-279 onStartLeave/onCancelLeave/onConfirmLeave（locked 或无 party 或 busy 直接 return；solo 直接离队；否则进入确认态 取消/确认离开）",
    server: "redname-server services/lobby/internal/service/social.go:336-375 PartyLeave（validatePartyRoutes 非安全地点拒绝；notifyPartyChanged 通知队友；返回离队者 party 状态）；services/lobby/internal/repo/party/memory.go:256-330 leaveLocked：离队后剩余 ≤1 人→整队解散（剩余成员也脱离恢复单人）；剩 2 人且队长离队→sort.Strings(ids) 最小 openid 继任队长",
    dualPrecondition: "需小队有 2 名成员且队长在线（第二真人账号入队 + 独立浏览器上下文观察队友端提示与队伍变化）；单账号 partyId=null 无法构造 2 人队",
  };
}

/** 容器占用/取消/完成释放源码事实（ROW-328 0537~0539）。 */
export function containerBusySourceFacts() {
  return {
    busy: "core/systems/city/lootSession.ts:135-143 lootBusy（owner=current()?.owner，owner!==ch 或快照 data.busyBy!==ch.id 即 busy；owner!==ch 时渲染菜单 blocked「容器正被其他人搜索」）；studioLootRules.ts:1739 busy + :1819 grid_search option blocked=role??busy；city/index.ts:722,1408,1454,1603 同文案",
    claim: "lootSession.ts:141-162 claimLoot（usable 检查 → lootBusy→返回「容器正被其他人搜索」→ s.owner=ch）",
    hold: "lootSession.ts:113-127 current()：held = s.opened ? s.owner.box === sessionKey(s) : s.owner.action?.it === s.point；非持有清 owner（取消 owner 动作/关 loot 面板）；:202 revealLoot 置 s.opened=true；boxes.ts:192 关面板/走远清 ch.box → 释放",
    cancel: "搜索读条中 Esc/移动打断 → 动作 cancel（city/index.ts:1189 releaseLoot）或 current() 发现 owner.action?.it !== point 清 owner → B 可立即 claimLoot",
    sync: "net/host.ts:886-912 权威端将 lootOwnerId 写入公共 inter 快照 data.busyBy=ownerId（副本 B 端按 busyBy 判 busy）；owner 清空时移除 busyBy 并同步",
    releaseTiming: "旧 CSV「A 完成后 B 再试」：源码 A 读完条→openBox+opened=true 仍持有（owner.box===sessionKey），需 A 关闭搜刮面板或离开交互距离后才释放（boxes.ts:192 / lootSession:115-127）——以源码为准记口径说明",
    dualPrecondition: "需两名真人玩家（均需 criminal 身份可搜容器）同联机城市场景站在同一容器前（A 搜索/B 立即试/观察 B 端 blocked 文案/等待 A 完成或取消再试）；单账号 otherPlayers=0 无法构造",
  };
}
