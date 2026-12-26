/**
 * g5-dev-g5-12：ROW-322/323/324（联机小队面板 / 邀请 ID 校验 / 邀请自己 / 双号能力探测）共享能力 flow。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 *   - 打开小队：`core/data/controls.ts:107` menuAction("party")=KeyP（仅 realm online）；`ui/panels/party.ts:345-380 registerPanel("party")`
 *     视图 `ui-components/web/social/party-modal-view`（root `.rn-pc-party-modal-view[data-rn-component="party-modal-view"]`）。
 *   - 面板 DOM：`.rn-pc-pm-title-text`、`.rn-pc-pm-ready/.rn-pc-pm-offline/.rn-pc-pm-notice`、`.rn-pc-pm-tabs button.rn-pc-pm-tab[data-tab-id][data-active]`、
 *     `.rn-pc-pm-slots > .rn-pc-pm-slot[data-kind=member|invite|empty]`、`.rn-pc-pm-slot-name`、`.rn-pc-pm-tag`、`.rn-pc-pm-id-copy`（本人，含 `.rn-pc-pm-id-code`）、
 *     `.rn-pc-pm-slot-id`（他人，title=完整 id）、`.rn-pc-pm-slot-icon`（队长用 icons:Leader，仅 m.leader && partyId）、`.rn-pc-pm-invite-cta/.rn-pc-pm-empty-hint`、
 *     `.rn-pc-pm-banner`（incoming invite 邀请人/拒绝/接受）、`.rn-pc-pm-invite-box input.rn-pc-pm-input`、`.rn-pc-pm-reason`（错误/占位原因）、`.rn-pc-pm-btn`、
 *     `.rn-pc-pm-footer`（离开/准备按钮，未组队时不渲染）。
 *   - ID 校验：`core/openid.ts:1-15`（32 位小写十六进制 UUIDv7；normalizeOpenId 去空白/连字符/下划线转小写）；
 *     `ui/panels/party.ts:288-295`（remote idMaxLength=40、placeholder「粘贴好友完整 ID」、idDraft 保留原始输入）；
 *     `backend/partyHud.ts:257-289 validatePartyInviteInput`（空→请输入玩家 ID；含 …/...→玩家 ID 不完整；!isValidOpenId→玩家 ID 格式不正确；
 *     等于自己→不能邀请自己；已在队→对方已在你的小队中；memberCount>=3→小队人数已满（上限 3 人）；memberCount+outgoing>=3→待回应的邀请已满）。
 *     `backend/remote/social.ts:191-213 inviteToParty` 本地同口径校验后 `realmCommand("party.invite",{target_openid})`；
 *     服务端 `services/lobby/internal/service/social.go:135-230 PartyInvite`（ErrLobbySquadSelfInvite「不能邀请自己加入小队」/ErrLobbySocialTarget「找不到该玩家」/
 *     ErrLobbySquadAlreadyMember/ErrLobbySquadFull「小队最多三人」/仅队长/route 锁等）。
 *   - 容量：`PARTY_SLOTS` 长度 3（`core/config.ts`；`party.ts:1-5` 最大 3 人）；面板 tab label `小队 (n/3)` 仅在 partyId 存在时带人数。
 *   - 未组队单人：`backend/partyHud.ts:329-338 partyPanelStateOf → buildRealmPartyView(g,snap,true)`（ids=[openid] 仅本人；leader: !partyId→true，
 *     但 `partyData.ts buildPartySlots` isLeader=Boolean(m.leader && st.partyId)→无队长图标；状态「未组队」；2 个 empty 槽；footer=null）。
 *   - UI 方案：`ui-shared/pcUiScheme.ts:6,68-93` 桌面空存储默认 mobile，`main.ts:219-246` 据此选 mobilePresentation（小队面板为
 *     `ui-mobile/panels/party.ts` 的 mobile party-view）；只有 `?pcUi=pc` / `robrun.pc-ui-scheme=pc` 才注册 `ui/panels/party.ts:345-380`
 *     的 PC `party-modal-view`（本文件 readPartyPanel 的 `[data-rn-component="party-modal-view"]` 锚点）。隔离第二账号 context 无该偏好，
 *     且 `session.mjs#gotoRealmResume`/`scene.mjs#bootSceneUrl` 导航会丢掉 URL query，故需 initScript 持久化偏好。
 *   - 邀请原因格：`ui-components/web/social/party-modal-view/index.ts:219-232,310-329` 的 `.rn-pc-pm-reason` 在输入为空时展示
 *     `idPlaceholder`（成功发邀后 `idDraft=""`），仅有 `inviteError` 时才是校验错误且 input `aria-invalid=true`。
 *   - 成员图标：`ui/panels/partyData.ts:34-43,89-122` 用 `spriteUrl("icons:Leader"/"icons:PartyMember")`，
 *     `ui-assets/hud/catalog.ts:29-30,140-154` + `hudArt/itemArt.ts:97-99` 把 `leader.svg`/`person.svg` 解析为
 *     `new URL("./<name>.svg", import.meta.url)`；Vite 对小于内联阈值的 SVG 输出 `data:image/svg+xml,...`（实测 v10053），
 *     故读图标不能只按文件名，需解码 data URI 后按 `leader.svg`/`person.svg` 的 path `d` 前缀归一 iconKind。
 *
 * 约束：真实键盘 KeyP/真实输入点击；只读 DOM 与 product backend.social.party()/realm 快照；ROW-322 双号行使用本文件
 *       `provisionSecondPartyAccount` 在隔离 context 内真实拉起第二账号（同 realm/epoch、同在 motel），不使用 readSecondAccountCapability 的不可用结论跳过；
 *       ROW-323/324 仍复用既有只读 helper（readSecondAccountCapability 语义保持不变）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pollUntil } from "./poll.mjs";
import { openIsolatedGame, closeIsolated, gameEntryUrl } from "./b02-dev-b02-01.mjs";
import { closeIntro } from "./prologue.mjs";
import { seedGameSession, realmApiCall, profileViewViaApi, readGameSession, gotoRealmResume } from "./session.mjs";
import { enterScene } from "./scene.mjs";
import { ensureInput } from "../../tools/recorder/lumine2/unblock.mjs";

const PC_UI_PREFERENCE_KEY = "robrun.pc-ui-scheme";

/** 第二账号能力探测（双号行 skip 依据；不同 slot ≠ 服务端角色隔离）。 */
export function readSecondAccountCapability() {
  const tokenKeys = ["RN_ACCOUNT2_TOKEN", "RN_SECOND_TOKEN", "RN_ACCOUNT2_OPENID", "RN_SECOND_OPENID", "RN_ACCOUNT2_SESSION"];
  const present = tokenKeys.filter((k) => Boolean(process.env[k] && String(process.env[k]).trim()));
  return {
    available: false,
    configuredKeys: present,
    reason: present.length
      ? `已配置第二账号环境变量（${present.join("/")}），但本 WI 未实现第二真人端编排（需回归 agent 以第二账号+独立浏览器上下文同联机火烈鸟礁拉起/邀请/接受/双端对比）`
      : "需要第二真人账号 + 独立浏览器上下文（同一 realm/epoch，两号同在联机火烈鸟礁安全区）完成邀请/接受/组队/双端成员对比；单账号环境不可覆盖（不同 slot ≠ 服务端角色隔离）",
  };
}

/** 读联机小队权威快照（realm + backend.social.party() 镜像）。 */
export async function readPartyState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g) return { ok: false, reason: "no-game" };
    const realm = g.realm ?? null;
    let snap = null;
    try { snap = g.backend?.social?.party?.() ?? null; } catch { snap = null; }
    const openid = realm?.openid ?? g.openid ?? snap?.openid ?? null;
    const memberIds = Object.keys(snap?.members ?? {});
    const vis = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; };
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    return {
      ok: true,
      remote: Boolean(g.remote),
      locId: g.loc?.def?.id ?? null,
      locKind: g.loc?.def?.kind ?? null,
      locName: g.loc?.def?.name ?? null,
      openid: openid ? String(openid) : null,
      partyId: snap?.partyId ?? null,
      leaderOpenId: snap?.leaderOpenId ?? null,
      memberIds,
      memberNames: snap?.memberNames ?? {},
      memberCount: memberIds.length,
      outgoingInvites: (snap?.outgoingInvites ?? []).map((i) => ({ openid: i.openid ?? null, name: i.name ?? null, leftSec: Number(i.leftSec ?? 0) })),
      invite: snap?.invite ? { partyId: snap.invite.partyId ?? null, fromOpenId: snap.invite.fromOpenId ?? null, leftSec: Number(snap.invite.leftSec ?? 0), dismissed: snap.invite.dismissed === true } : null,
      identity: g.p?.identity ?? null,
      panels,
      backendPartyMode: g.backend?.capabilities?.remoteParty === true ? "remoteParty" : "none",
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
}

/** 读小队管理面板 DOM（槽位/页签/banner/invite box/错误文案/按钮/底栏）。 */
export async function readPartyPanel(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const panel = [...document.querySelectorAll('#ui .panel[data-panel="party"]')].filter(vis).at(-1) ?? null;
    const rootAll = [...document.querySelectorAll('[data-rn-component="party-modal-view"]')].filter(vis);
    const root = panel ? (rootAll.find((r) => panel.contains(r)) ?? null) : (rootAll[0] ?? null);
    const empty = { open: false, panelVisible: Boolean(panel), viewVisible: false, mode: "none", title: "", tabs: [], slots: [], memberSlots: [], inviteSlots: [], emptySlots: [], banner: null, inviteBox: null, footer: null, candidates: [], lockVisible: false, bodyText: "" };
    if (!panel && !root) return empty;
    const scope = root ?? panel;
    const q = (sel) => scope.querySelector(sel);
    const readyBox = panel?.querySelector(".rn-pc-pm-ready") ?? null;
    const offlineBox = panel?.querySelector(".rn-pc-pm-offline") ?? null;
    const noticeBox = panel?.querySelector(".rn-pc-pm-notice") ?? null;
    const mode = readyBox && vis(readyBox) ? "ready" : (offlineBox && vis(offlineBox) ? "offline" : (noticeBox && vis(noticeBox) ? "notice" : "none"));
    const title = tx(q(".rn-pc-pm-title-text"));
    const tabs = [...scope.querySelectorAll("button.rn-pc-pm-tab")].map((b) => ({
      id: b.dataset.tabId || b.dataset.tab || "", label: tx(b),
      active: b.dataset.active === "true" || b.getAttribute("aria-selected") === "true", disabled: b.disabled === true,
    }));
    const slots = [...scope.querySelectorAll(".rn-pc-pm-slots > .rn-pc-pm-slot")].map((el) => {
      const kind = el.dataset.kind || "";
      const name = tx(el.querySelector(".rn-pc-pm-slot-name"));
      const tagEls = [...el.querySelectorAll(".rn-pc-pm-tag")].filter((t) => !t.hidden);
      const tags = tagEls.map((t) => ({ text: tx(t), tone: t.dataset.tone || "" }));
      const selfTag = tags.find((t) => t.text === "本人") ?? null;
      const statusTag = tags.find((t) => t.text !== "本人") ?? null;
      const copyEl = el.querySelector(".rn-pc-pm-id-copy");
      const codeEl = el.querySelector(".rn-pc-pm-id-code");
      const otherIdEl = el.querySelector(".rn-pc-pm-slot-id");
      const iconEl = el.querySelector(".rn-pc-pm-slot-icon");
      const ctaEl = el.querySelector(".rn-pc-pm-invite-cta");
      const hintEl = el.querySelector(".rn-pc-pm-empty-hint");
      const mutedEl = el.querySelector(".rn-pc-pm-empty-muted");
      const iconSrc = iconEl?.getAttribute("src") ?? null;
      const raw = String(iconSrc ?? "");
      const decoded = /^data:image\/svg\+xml/i.test(raw) ? decodeURIComponent(raw.slice(raw.indexOf(",") + 1)) : raw;
      const iconKind = /(?:^|\/|\\)leader[.-]/i.test(decoded) || /M3 18\.5/.test(decoded) ? "leader"
        : (/(?:^|\/|\\)person[.-]/i.test(decoded) || /M9\.4 3h5\.2/.test(decoded) ? "person" : "other");
      return {
        kind, name, tags, selfTag: selfTag ? selfTag.text : "", status: statusTag ? statusTag.text : "", statusTone: statusTag?.tone ?? "",
        isMe: Boolean(copyEl && !copyEl.hidden && vis(copyEl)),
        copyIdShort: codeEl ? tx(codeEl) : "",
        otherIdShort: otherIdEl && !otherIdEl.hidden ? tx(otherIdEl) : "",
        otherIdFull: otherIdEl?.getAttribute("title") ?? null,
        iconSrc, iconKind,
        isLeader: iconKind === "leader",
        cta: ctaEl && !ctaEl.hidden ? tx(ctaEl) : "",
        hint: hintEl && !hintEl.hidden ? tx(hintEl) : "",
        muted: mutedEl && !mutedEl.hidden ? tx(mutedEl) : "",
        interactive: el.dataset.interactive === "true", disabled: el.disabled === true,
      };
    });
    const memberSlots = slots.filter((s) => s.kind === "member");
    const inviteSlots = slots.filter((s) => s.kind === "invite");
    const emptySlots = slots.filter((s) => s.kind === "empty");
    const bannerEl = panel?.querySelector(".rn-pc-pm-banner") ?? null;
    const banner = bannerEl && vis(bannerEl) ? {
      inviter: tx(bannerEl.querySelector(".rn-pc-pm-banner-inviter")),
      text: tx(bannerEl.querySelector(".rn-pc-pm-banner-copy")),
      buttons: [...bannerEl.querySelectorAll("button")].map((b) => ({ text: tx(b), disabled: b.disabled === true })),
    } : null;
    const boxEl = panel?.querySelector(".rn-pc-pm-invite-box") ?? null;
    let inviteBox = null;
    if (boxEl && vis(boxEl)) {
      const input = boxEl.querySelector("input.rn-pc-pm-input");
      const reasonEl = [...boxEl.querySelectorAll(".rn-pc-pm-reason")].filter(vis)[0] ?? null;
      const btn = boxEl.querySelector(".rn-pc-pm-reason-field > button.rn-pc-pm-btn") ?? boxEl.querySelector("button.rn-pc-pm-btn");
      inviteBox = {
        visible: true,
        input: input ? {
          value: String(input.value ?? ""), placeholder: input.placeholder ?? "", ariaLabel: input.getAttribute("aria-label") ?? "",
          maxLength: Number(input.maxLength ?? 0), disabled: input.disabled === true, invalid: input.getAttribute("aria-invalid") === "true",
        } : null,
        reason: reasonEl ? tx(reasonEl) : "", reasonVisible: Boolean(reasonEl),
        button: btn ? { text: tx(btn), disabled: btn.disabled === true, busy: btn.getAttribute("aria-busy") === "true" || btn.classList.contains("is-busy") } : null,
      };
    }
    const footerEl = panel?.querySelector(".rn-pc-pm-footer") ?? null;
    const footer = footerEl && vis(footerEl) ? {
      hint: tx(footerEl.querySelector(".rn-pc-pm-footer-hint")),
      buttons: [...footerEl.querySelectorAll("button")].map((b) => ({ text: tx(b), visible: vis(b), disabled: b.disabled === true })),
    } : null;
    const candidates = [...scope.querySelectorAll(".rn-pc-pm-cand-row")].map((el) => ({
      name: tx(el.querySelector(".rn-pc-pm-cand-name")), id: tx(el.querySelector(".rn-pc-pm-slot-id")), room: tx(el.querySelector(".rn-pc-pm-tag")),
    }));
    return {
      open: Boolean(panel && root && vis(root)),
      panelVisible: Boolean(panel), viewVisible: Boolean(root), mode, title, tabs,
      slots, memberSlots, inviteSlots, emptySlots, banner, inviteBox, footer, candidates,
      lockVisible: Boolean(panel?.querySelector(".rn-pc-pm-lock-bar") && vis(panel.querySelector(".rn-pc-pm-lock-bar"))),
      bodyText: tx(scope).slice(0, 700),
    };
  }).catch(() => ({ open: false, panelVisible: false, viewVisible: false, mode: "none", title: "", tabs: [], slots: [], memberSlots: [], inviteSlots: [], emptySlots: [], banner: null, inviteBox: null, footer: null, candidates: [], lockVisible: false, bodyText: "" }));
}

async function closeOtherPanels(page) {
  for (let i = 0; i < 4; i += 1) {
    const ids = await page.evaluate(() => [...document.querySelectorAll("#ui .panel[data-panel]")]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; })
      .map((e) => e.dataset.panel)).catch(() => []);
    if (!ids.some((id) => id !== "party")) return;
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.waitForTimeout(180).catch(() => undefined);
  }
}

/** 真实按 P（KeyP = menu.party）打开小队面板；失败面板 API 兜底并记录 via。 */
export async function openPartyPanel(page, { reason = "g5-party", timeoutMs = 6_000 } = {}) {
  await page.bringToFront().catch(() => undefined);
  const already = await readPartyPanel(page);
  if (already.open) return { ok: true, via: "already", panel: already, state: await readPartyState(page) };
  await closeOtherPanels(page);
  let keyError = null;
  try { await page.keyboard.press("KeyP"); } catch (e) { keyError = String(e?.message ?? e).slice(0, 120); }
  if (keyError) await page.keyboard.press("p").catch(() => undefined);
  let wait = await pollUntil(() => readPartyPanel(page), (p) => Boolean(p?.open), { timeoutMs, pollMs: 150, label: `${reason}:open`, log: false });
  let via = "KeyP";
  if (!wait.ok) {
    await page.evaluate(() => { try { window.__panels?.open?.("party"); } catch { /* ignore */ } }).catch(() => undefined);
    wait = await pollUntil(() => readPartyPanel(page), (p) => Boolean(p?.open), { timeoutMs: 4_000, pollMs: 150, label: `${reason}:open-api`, log: false });
    via = "panels-api";
  }
  return { ok: wait.ok === true, via, panel: wait.value ?? (await readPartyPanel(page)), state: await readPartyState(page), reason: wait.ok ? null : "party-panel-not-open" };
}

/** 关闭小队面板（真实点击关闭按钮，失败 ESC/面板 API 兜底）。 */
export async function closePartyPanel(page, { timeoutMs = 2_500 } = {}) {
  if (!(await readPartyPanel(page)).open) return { ok: true, via: "already" };
  try { await page.locator('#ui .panel[data-panel="party"] .rn-pc-pm-close').first().click({ timeout: 2_000 }); } catch { /* ignore */ }
  let closed = await pollUntil(() => readPartyPanel(page), (p) => Boolean(p && p.open === false), { timeoutMs, pollMs: 130, label: "g5-party-close", log: false });
  if (closed.ok) return { ok: true, via: "close-btn" };
  await page.keyboard.press("Escape").catch(() => undefined);
  closed = await pollUntil(() => readPartyPanel(page), (p) => Boolean(p && p.open === false), { timeoutMs: 2_000, pollMs: 130, label: "g5-party-close-esc", log: false });
  if (closed.ok) return { ok: true, via: "escape" };
  await page.evaluate(() => { try { window.__panels?.close?.("party"); } catch { /* ignore */ } }).catch(() => undefined);
  closed = await pollUntil(() => readPartyPanel(page), (p) => Boolean(p && p.open === false), { timeoutMs: 2_000, pollMs: 130, label: "g5-party-close-api", log: false });
  return { ok: closed.ok, via: closed.ok ? "panels-api" : "failed" };
}

/** 仅填充小队邀请输入框（真实 fill，触发 input 更新 idDraft/idError）并回读值。 */
export async function setPartyInput(page, raw) {
  const panel = await readPartyPanel(page);
  if (!panel.open || !panel.inviteBox?.input) return { ok: false, reason: "party-panel-or-input-missing", panel };
  const inputLoc = page.locator('#ui .panel[data-panel="party"] .rn-pc-pm-invite-box input.rn-pc-pm-input').first();
  let error = null;
  try {
    await inputLoc.click({ timeout: 2_000 });
    await inputLoc.fill(String(raw ?? ""));
  } catch (e) { error = String(e?.message ?? e).slice(0, 140); }
  await page.waitForTimeout(140).catch(() => undefined);
  const after = await readPartyPanel(page);
  return { ok: !error && after.inviteBox?.input?.value === String(raw ?? ""), reason: error, inputValue: after.inviteBox?.input?.value ?? null, panel: after };
}

/** 输入待邀请 ID 并点击「邀请组队」（真实输入/点击；记录输入值、错误文案、aria-invalid 与邀请/队伍变化）。 */
export async function submitPartyInvite(page, raw, { pressEnter = false } = {}) {
  const fill = await setPartyInput(page, raw);
  if (!fill.ok && fill.reason) return { ok: false, stage: "input", reason: fill.reason, inputValue: fill.inputValue ?? null, panelBefore: fill.panel ?? null };
  const p1 = await readPartyPanel(page);
  const stateBefore = await readPartyState(page);
  const btnLoc = page.locator('#ui .panel[data-panel="party"] .rn-pc-pm-invite-box .rn-pc-pm-reason-field > button.rn-pc-pm-btn, #ui .panel[data-panel="party"] .rn-pc-pm-invite-box button.rn-pc-pm-btn').first();
  const inputLoc = page.locator('#ui .panel[data-panel="party"] .rn-pc-pm-invite-box input.rn-pc-pm-input').first();
  const btnDisabled = await btnLoc.isDisabled().catch(() => true);
  let clicked = false;
  let clickError = null;
  if (btnDisabled) clickError = "button-disabled";
  else {
    try {
      if (pressEnter) await inputLoc.press("Enter", { timeout: 2_500 });
      else await btnLoc.click({ timeout: 3_000 });
      clicked = true;
    } catch (e) { clickError = String(e?.message ?? e).slice(0, 160); }
  }
  await page.waitForTimeout(550).catch(() => undefined);
  const p2 = await readPartyPanel(page);
  const stateAfter = await readPartyState(page);
  const reasonText = String(p2.inviteBox?.reason ?? "").trim();
  const hintText = String(p2.inviteBox?.input?.placeholder ?? "").trim();
  const errorText = reasonText && reasonText !== hintText ? reasonText : "";
  const result = {
    ok: clicked, stage: clicked ? "submitted" : "not-submitted", reason: clickError,
    inputValueBefore: p1.inviteBox?.input?.value ?? null,
    inputValue: p2.inviteBox?.input?.value ?? null,
    errorText, errorVisible: Boolean(p2.inviteBox?.reasonVisible) && errorText.length > 0,
    invalid: p2.inviteBox?.input?.invalid === true,
    button: p2.inviteBox?.button ?? null,
    panelBefore: { input: p1.inviteBox?.input ?? null, button: p1.inviteBox?.button ?? null },
    panelAfter: { input: p2.inviteBox?.input ?? null, reason: p2.inviteBox?.reason ?? "", button: p2.inviteBox?.button ?? null },
    partyBefore: stateBefore, partyAfter: stateAfter,
    outgoingDelta: (stateAfter.outgoingInvites?.length ?? 0) - (stateBefore.outgoingInvites?.length ?? 0),
    memberDelta: (stateAfter.memberCount ?? 0) - (stateBefore.memberCount ?? 0),
    partyIdChanged: (stateBefore.partyId ?? null) !== (stateAfter.partyId ?? null),
  };
  return result;
}

/** 确保当前为未组队无待回应邀请状态（残留队伍时用产品 backend.social.leaveParty 离队并轮询；残留邀请等待 30s TTL）。 */
export async function ensureSoloPartyState(page, { summary = null, why = "G5" } = {}) {
  let st = await readPartyState(page);
  if (!st.ok) return { ok: false, reason: st.reason ?? "party-state-unreadable", state: st };
  if (!st.partyId && (st.outgoingInvites?.length ?? 0) === 0) {
    return { ok: true, via: "already-solo", state: st };
  }
  if (st.partyId) {
    const res = await page.evaluate(async () => {
      const g = window.__game?.link?.g ?? window.__game;
      try {
        if (typeof g?.backend?.social?.leaveParty !== "function") return { ok: false, error: "no-leaveParty" };
        const r = await g.backend.social.leaveParty();
        return { ok: r?.ok !== false, error: r?.error ?? null };
      } catch (e) { return { ok: false, error: String(e?.message ?? e).slice(0, 140) }; }
    }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
    const waited = await pollUntil(() => readPartyState(page), (s) => s.ok === true && !s.partyId, { timeoutMs: 6_000, pollMs: 200, label: `${why}:leave-party`, log: false });
    summary?.gm?.push({ action: "产品 backend.social.leaveParty 离开残留小队（setup）", ok: waited.ok === true && res.ok !== false, error: res.error ?? null });
    st = waited.value ?? (await readPartyState(page));
    if (!st.partyId) {
      if ((st.outgoingInvites?.length ?? 0) === 0) return { ok: true, via: "leaveParty", state: st };
    } else {
      return { ok: false, reason: "leave-party-failed", res, state: st };
    }
  }
  const waited = await pollUntil(() => readPartyState(page), (s) => s.ok === true && (s.outgoingInvites?.length ?? 0) === 0, { timeoutMs: 32_000, pollMs: 500, label: `${why}:invites-expire`, log: false });
  st = waited.value ?? (await readPartyState(page));
  return { ok: (st.outgoingInvites?.length ?? 0) === 0, via: waited.ok ? "invites-expired" : "invites-pending", state: st, reason: waited.ok ? null : `outgoing-invites-pending(${st.outgoingInvites?.length ?? 0})` };
}

function repoRoot() {
  return path.resolve(import.meta.dirname, "../..");
}

function readPoolAccounts() {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(repoRoot(), ".secrets", "account-pool.json"), "utf8"));
    return Array.isArray(doc?.accounts) ? doc.accounts : [];
  } catch {
    return [];
  }
}

function readLeasedAccounts() {
  const out = new Set();
  try {
    const dir = path.join(repoRoot(), "docs", "tmp", "queue", "account-leases");
    if (!fs.existsSync(dir)) return out;
    for (const f of fs.readdirSync(dir)) {
      if (/\.lease\.json$/i.test(f)) out.add(f.replace(/\.lease\.json$/i, ""));
    }
  } catch { /* ignore */ }
  return out;
}

/**
 * 在隔离 incognito context 内拉起第二真人账号 B（同 realm/epoch、同 motel），供双号用例真实邀请/接受/两端对比。
 * 凭据只从账号池读入内存，token 只注入隔离页 sessionStorage + 同源 cookie，不写 bundle、不打印、不落盘。
 * 候选资格以 `profile.view` 的 realm/epoch/prison_cleared 与主账号对齐（`realmClient.ts:120-127`）；账号池前几项常是旧州服/序章号，
 * 故探活覆盖非租约候选前 24 个，避免把「前 8 个不匹配」误判成 no-eligible-second-account。
 * 返回 { ok, context, page, openid, realm, epoch, accountId, name, token, reason? }。
 */
export async function provisionSecondPartyAccount(browser, {
  excludeOpenids = [],
  excludeIds = [],
  realm = "3",
  epoch = 4,
  locId = "motel",
  why = "g5-second",
} = {}) {
  const excluded = new Set([...excludeOpenids.map((x) => String(x).toLowerCase()), ...excludeIds.map((x) => String(x).toLowerCase())]);
  const leased = readLeasedAccounts();
  const pool = readPoolAccounts();
  const preferred = ["rn_qa_218", "rn_qa_220", "rn_qa_212", "rn_qa_213", "rn_qa_214", "rn_qa_215", "rn_qa_216", "rn_qa_217", "rn_qa_219", "rn_qa_221", "rn_qa_222", "rn_qa_225", "rn_qa_226"];
  const ordered = [
    ...preferred.map((id) => pool.find((a) => a.id === id)).filter(Boolean),
    ...pool.filter((a) => !preferred.includes(a.id)),
  ];
  const candidates = ordered.filter((a) => a?.id && a?.password && !excluded.has(String(a.id).toLowerCase()) && !leased.has(a.id));
  const base = (() => {
    const raw = candidates.find((a) => a.baseUrl)?.baseUrl || "https://rn-test.zaohua.top";
    return raw.replace(/\/game\/?$/, "").replace(/\/+$/, "");
  })();
  const headers = (deviceId) => ({
    "Content-Type": "application/json",
    "X-Redname-Client-Version": "0.1.0",
    "X-Redname-Client-Proto": "83",
    "X-Redname-Client-Platform": "web",
    "X-Redname-Client-Channel": "web",
    "X-Redname-Ace-Platform": "2",
    "X-Redname-Device-Id": deviceId,
  });
  const probe = async (acc) => {
    const deviceId = crypto.randomUUID();
    try {
      const lr = await fetch(`${base}/api/realm/login`, {
        method: "POST",
        headers: headers(deviceId),
        body: JSON.stringify({ name: acc.id, password: acc.password, op_id: crypto.randomUUID() }),
      });
      const lj = await lr.json().catch(() => null);
      const d = lj?.data ?? lj;
      if (!d?.token || !d?.openid) return { ok: false, reason: `login-${lj?.code ?? lr.status}` };
      const pr = await fetch(`${base}/api/realm/profile.view`, {
        method: "POST",
        headers: { ...headers(deviceId), Authorization: `Bearer ${d.token}` },
        body: JSON.stringify({ realm_id: "permanent", cycle_epoch: 1, op_id: crypto.randomUUID() }),
      });
      const pj = await pr.json().catch(() => null);
      const p = pj?.data ?? pj;
      if (pj?.code !== undefined && pj.code !== 0) return { ok: false, reason: `profile-${pj.code}` };
      const realmNow = String(p?.realm ?? "");
      const epochNow = Number(p?.epoch) || 0;
      const cleared = p?.prison_cleared === true;
      if (realmNow !== String(realm) || epochNow !== Number(epoch) || !cleared) {
        return { ok: false, reason: `state(realm=${realmNow || "-"},epoch=${epochNow},cleared=${cleared})` };
      }
      if (excluded.has(String(d.openid).toLowerCase())) return { ok: false, reason: "same-as-primary" };
      return { ok: true, accountId: acc.id, openid: String(d.openid), name: String(p?.name ?? acc.id), token: d.token, realm: realmNow, epoch: epochNow };
    } catch (e) {
      return { ok: false, reason: String(e?.message ?? e).slice(0, 90) };
    }
  };
  const attempts = [];
  let chosen = null;
  for (const acc of candidates.slice(0, 24)) {
    const r = await probe(acc);
    attempts.push({ id: acc.id, ok: r.ok, reason: r.ok ? null : r.reason });
    if (r.ok) { chosen = r; break; }
  }
  if (!chosen) return { ok: false, reason: "no-eligible-second-account", attempts };
  const entry = new URL(gameEntryUrl());
  entry.searchParams.set("pcUi", "pc");
  const iso = await openIsolatedGame(browser, { url: entry.href, timeoutMs: 45_000 });
  if (!iso.ok || !iso.page) return { ok: false, reason: `isolated-open:${iso.reason ?? "unknown"}`, attempts };
  await iso.context.addInitScript((key) => {
    try { localStorage.setItem(key, "pc"); } catch { /* ignore */ }
  }, PC_UI_PREFERENCE_KEY).catch(() => undefined);
  const pageB = iso.page;
  const cleanup = async () => { await closeIsolated(iso.context); };
  const seeded = await seedGameSession(pageB, { token: chosen.token });
  if (!seeded.ok) {
    await cleanup();
    return { ok: false, reason: `seed:${seeded.reason ?? "failed"}`, attempts };
  }
  await closeIntro(pageB).catch(() => undefined);
  const entered = await enterScene(pageB, locId, {
    expectOpenid: chosen.openid, realm: String(chosen.realm), epoch: Number(chosen.epoch), force: true, why: `${why}:B`, testInfo: null,
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  if (!entered.ok) {
    // realm 已就绪但客户端停在 onlineOnboard（contests 壳）时，按产品 resume URL 直达州地图后再走 travel.go。
    await gotoRealmResume(pageB, { realm: chosen.realm, epoch: chosen.epoch }).catch(() => undefined);
    await pageB.waitForTimeout(2_500).catch(() => undefined);
    await closeIntro(pageB).catch(() => undefined);
    const retry = await enterScene(pageB, locId, {
      expectOpenid: chosen.openid, realm: String(chosen.realm), epoch: Number(chosen.epoch), force: true, why: `${why}:B-retry`, testInfo: null,
    }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    if (!retry.ok) {
      await cleanup();
      return { ok: false, reason: `enterScene:${entered.reason ?? "unknown"} -> retry:${retry.reason ?? "unknown"}`, attempts };
    }
  }
  await closeIntro(pageB).catch(() => undefined);
  const inputB = await ensureInput(pageB, { timeoutMs: 5_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 120) }));
  if (!inputB.ok) {
    await cleanup();
    return { ok: false, reason: `input:${inputB.reason ?? "unknown"}`, attempts };
  }
  const solo = await ensureSoloPartyState(pageB, { why: `${why}:B` });
  const stB = await readPartyState(pageB);
  const sessB = await readGameSession(pageB).catch(() => null);
  if (!solo.ok || stB.openid !== chosen.openid || stB.locId !== locId || stB.remote !== true) {
    await cleanup();
    return { ok: false, reason: `B-not-ready(solo=${solo.ok},openid=${stB.openid ?? "-"},loc=${stB.locId ?? "-"},remote=${stB.remote})`, attempts };
  }
  return {
    ok: true, context: iso.context, page: pageB, openid: chosen.openid, name: chosen.name,
    accountId: chosen.accountId, token: chosen.token, realm: chosen.realm, epoch: chosen.epoch,
    session: sessB, attempts, close: cleanup,
  };
}

/** 让账号通过产品 realm API 离开当前小队（best-effort；用于双号用例收尾恢复）。 */
export async function leavePartyViaApi(page, { token = null, realm = "3", epoch = 4 } = {}) {
  if (!token) return { ok: false, reason: "no-token" };
  const r = await realmApiCall(page, { token, action: "party.leave", realm: String(realm), epoch: Number(epoch), payload: {} }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const code = r?.code ?? r?.data?.code ?? null;
  const ok = r?.ok === true && (code === null || code === 0);
  return { ok, code, status: r?.status ?? null, message: r?.message ?? null };
}

/** 仅用于只读校验的账号档案探查（不打印凭据）。 */
export async function probePoolAccountProfile(acc) {
  const base = String(acc?.baseUrl || "https://rn-test.zaohua.top").replace(/\/game\/?$/, "").replace(/\/+$/, "");
  const deviceId = crypto.randomUUID();
  const lr = await fetch(`${base}/api/realm/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "X-Redname-Client-Version": "0.1.0", "X-Redname-Client-Proto": "83",
      "X-Redname-Client-Platform": "web", "X-Redname-Client-Channel": "web", "X-Redname-Ace-Platform": "2", "X-Redname-Device-Id": deviceId,
    },
    body: JSON.stringify({ name: acc.id, password: acc.password, op_id: crypto.randomUUID() }),
  });
  const lj = await lr.json().catch(() => null);
  return { ok: Boolean(lj?.data?.token ?? lj?.token), code: lj?.code ?? lr.status };
}

export { gameEntryUrl, profileViewViaApi };

export default {
  readSecondAccountCapability, readPartyState, readPartyPanel, openPartyPanel, closePartyPanel,
  setPartyInput, submitPartyInvite, ensureSoloPartyState, provisionSecondPartyAccount, leavePartyViaApi,
};
