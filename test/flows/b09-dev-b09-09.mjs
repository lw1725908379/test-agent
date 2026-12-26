/**
 * b09-dev-b09-09：ROW-434~437 联机聊天核心能力（在线聊天面板读取 / 打开关闭 / 切频道 / 输入发送 / 记录等待 / 世界输入守卫快照 / 临时小队产品接口 setup-cleanup）。
 *
 * 产品源码（D:\codes\redname @ 47d35716ec，只读）：
 *   - 聊天面板：`ui/panels/social.ts:125-190 registerPanel("chat")`；online 走 `ui/panels/socialChatData.ts:184-191 buildOnlineChatData`
 *     （tabs：global 公共 / location 当前地点 / party 小队 / police 警用 / clan 帮派 / private 私信；managedSocial=true）；
 *     `:58-67 onlineChatBlock`（police 且 identity!=="police" →「只有执勤海湾巡警可使用警用频道」；clan 无帮派 →「加入帮派后可在帮派频道发言」）；
 *     `:152-176 channelView`（block 时 inputDisabled=true、permissionNote=block）。
 *   - 聊天视图 DOM：`ui-components/web/social/social-chat-view/chatSection.ts:40-190`（卡片 `.rn-pc-sc-card` 内含 tab-bar、`.rn-pc-sc-log-list`、
 *     `.rn-pc-sc-disabled-hint`、`.rn-pc-sc-send-btn`；`.rn-pc-sc-permission` 是 card 的兄弟节点、位于 `.rn-pc-sc-chat-wrap` 内，见 :144-149、:287-288）；
 *     `chatInput.ts:120-185`（`input.rn-pc-sc-input[aria-label="聊天输入"]`，
 *     Enter keydown 提交、码点上限由 `data.maxLength=CHAT_TEXT_LIMIT` 控制）；`chatRows.ts:51-95`（行 `.rn-pc-sc-line[data-self][data-system]`、
 *     `.rn-pc-sc-sender/.rn-pc-sc-txt/.rn-pc-sc-time`）；`navigation/tab-bar/index.ts:60-95`（`button.rn-pc-tab[data-tab-id][role="tab"][aria-selected]`）。
 *   - 发送/接收：`ui/panels/social.ts:55-84 sendChatDraft` → `g.act("party.chat",{channel,text})` → `net/realmClient.ts:1348-1355,1447-1453`
 *     （非 police → HTTP submit；`net/realmSocial.ts:121-150` 映射 global→public/location→nearby/party 同 → `chat.send` → `refreshRealmSocial`）；
 *     `core/social.ts:153-190 applySocial` 把 social.view 新消息写入 onlineChat mirror；`core/systems/party.ts:377-383 pushOnlineChatMirror`。
 *     记录行 `isMe = m.fromId === (g.openid ?? st?.myId)`（`socialChatData.ts:97-115`）。
 *   - 输入屏蔽：`render/input.ts:839-841 typing()`（activeElement 为文本输入时 onKeyDown 直接 return）、`:978-979`（已有面板时 chat 热键不重复开）。
 *   - 临时小队：客户端无建队 UI（`backend/remote/social.ts` 无 createParty；`net/gen/contract.gen.ts:574-584 party.create` 契约存在）；
 *     `net/realmClient.ts:1165-1335 run()` 对 `realm.command` 执行 `call(action)` 且 action 以 `party.` 开头时 `refreshDomains(["party"])`；
 *     服务端 `services/lobby/internal/service/party_route.go:15-49 validatePartyRoutes`（小队只在 map/tavern/settlement 调整 → motel 可建队）。
 *     仅作为「联机档已组队 / 处于小队内」前置 setup，收尾用产品 `g.backend.social.leaveParty()` 退出并回读。
 *
 * 约束：所有读取只读产品状态/DOM；等待全部 pollUntil；不写死坐标；不直接改产品内部 mirror；不伪造双端证据。
 */
import { pollUntil } from "./poll.mjs";
import { closeAllVisiblePanels, readToasts } from "./b09-dev-b09-06.mjs";

export const CHAT_PANEL = '[data-panel="chat"]';
export const CHAT_TAB_SEL = '[data-rn-component="tab-bar"] button.rn-pc-tab[data-tab-id]';
export const CHAT_INPUT_SEL = 'input.rn-pc-sc-input, input[aria-label="聊天输入"], textarea';
export const EXPECTED_ONLINE_TABS = Object.freeze(["global", "location", "party", "police", "clan", "private"]);

/** 读在线聊天面板完整状态（只读）。未打开时 open=false。 */
export function readOnlineChat(page) {
  return page.evaluate((cfg) => {
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      if (el.hidden === true) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const panel = document.querySelector(cfg.panelSel);
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const base = {
      open: Boolean(panel),
      card: false,
      panelIds: panels,
      locId: g?.loc?.def?.id ?? null,
      identity: g?.p?.identity ?? null,
      tabs: [],
      activeTab: null,
      input: null,
      messages: [],
      permissionNote: "",
      permissionVisible: false,
      disabledHint: "",
      disabledHintVisible: false,
      sendBtn: { present: false, hidden: true, disabled: null },
    };
    if (!panel) return base;
    const card = panel.querySelector(".rn-pc-sc-card");
    const cardVisible = Boolean(card && vis(card));
    const tabEls = card ? [...card.querySelectorAll(cfg.tabSel)] : [];
    const tabs = tabEls.map((b) => ({
      id: b.dataset.tabId || b.dataset.tab || "",
      label: tx(b.querySelector(".rn-pc-titem-label")),
      selected: b.getAttribute("aria-selected") === "true",
      disabled: Boolean(b.disabled),
    }));
    const activeTab = tabs.find((t) => t.selected)?.id ?? null;
    const inputEls = card ? [...card.querySelectorAll(cfg.inputSel)] : [];
    const inputEl = inputEls.find(vis) || inputEls[0] || null;
    const active = document.activeElement;
    const input = inputEl ? {
      present: true,
      tag: inputEl.tagName,
      cls: String(inputEl.className || "").slice(0, 60),
      aria: inputEl.getAttribute("aria-label"),
      placeholder: inputEl.getAttribute("placeholder"),
      value: String(inputEl.value ?? ""),
      disabled: Boolean(inputEl.disabled),
      focused: active === inputEl,
      maxLengthAttr: Number.isFinite(Number(inputEl.maxLength)) ? Number(inputEl.maxLength) : -1,
    } : { present: false, tag: null, cls: "", aria: null, placeholder: null, value: null, disabled: null, focused: false, maxLengthAttr: -1 };
    const logList = card?.querySelector(".rn-pc-sc-log-list") ?? null;
    const messages = logList ? [...logList.querySelectorAll(".rn-pc-sc-line")].map((el) => ({
      sender: tx(el.querySelector(".rn-pc-sc-sender")),
      text: tx(el.querySelector(".rn-pc-sc-txt")),
      self: el.dataset.self === "true",
      system: el.dataset.system === "true",
      time: tx(el.querySelector(".rn-pc-sc-time")),
    })) : [];
    const perm = panel.querySelector(".rn-pc-sc-permission") ?? null;
    const hint = card?.querySelector(".rn-pc-sc-disabled-hint") ?? null;
    const send = card?.querySelector(".rn-pc-sc-send-btn") ?? null;
    return {
      ...base,
      card: cardVisible,
      tabs,
      activeTab,
      input,
      messages,
      permissionNote: tx(perm),
      permissionVisible: Boolean(perm && vis(perm)),
      disabledHint: tx(hint),
      disabledHintVisible: Boolean(hint && vis(hint)),
      sendBtn: send ? { present: true, hidden: send.hidden === true || !vis(send), disabled: Boolean(send.disabled) } : { present: false, hidden: true, disabled: null },
    };
  }, { panelSel: CHAT_PANEL, tabSel: CHAT_TAB_SEL, inputSel: CHAT_INPUT_SEL }).catch((e) => ({
    open: false, card: false, panelIds: [], locId: null, identity: null, tabs: [], activeTab: null, input: null, messages: [],
    permissionNote: "", permissionVisible: false, disabledHint: "", disabledHintVisible: false,
    sendBtn: { present: false, hidden: true, disabled: null }, error: String(e?.message ?? e).slice(0, 160),
  }));
}

/** 真实 Enter 打开聊天面板并等 `.rn-pc-sc-card` 可见。 */
export async function openChatPanel(page, { timeoutMs = 6_000 } = {}) {
  const before = await readOnlineChat(page);
  if (before.open) {
    if (before.card) return { ok: true, method: "already", state: before, reason: null };
    await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
    await page.waitForTimeout(200);
  }
  await page.keyboard.press("Enter");
  const hit = await pollUntil(() => readOnlineChat(page), (s) => s?.open === true && s?.card === true, {
    timeoutMs, pollMs: 140, label: "chat-open", log: false,
  });
  const st = hit.value ?? hit.last ?? await readOnlineChat(page);
  return { ok: Boolean(hit.ok), method: "enter-key", state: st, reason: hit.ok ? null : `chat-not-open(open=${st?.open} card=${st?.card} panels=${(st?.panelIds ?? []).join("/") || "无"})` };
}

/** 关闭聊天面板（真实 Escape；输入聚焦时首次 Escape 只 blur，循环覆盖；最后 closeAllVisiblePanels 兜底）。 */
export async function closeChatPanel(page, { timeoutMs = 4_500 } = {}) {
  let tries = 0;
  for (let i = 0; i < 3; i += 1) {
    const st = await readOnlineChat(page);
    if (!st.open) return { ok: true, tries, state: st };
    await page.keyboard.press("Escape").catch(() => undefined);
    tries += 1;
    await page.waitForTimeout(240);
  }
  let cleared = { ok: false, panelIds: [] };
  const mid = await readOnlineChat(page);
  if (mid.open) cleared = await closeAllVisiblePanels(page, { maxTries: 6 }).catch(() => ({ ok: false, panelIds: [] }));
  const hit = await pollUntil(() => readOnlineChat(page), (s) => s?.open === false, { timeoutMs, pollMs: 120, label: "chat-close", log: false });
  const st = hit.value ?? hit.last ?? await readOnlineChat(page);
  return { ok: Boolean(hit.ok), tries, cleared: cleared?.ok === true, state: st };
}

/** 点击频道 tab 并等 aria-selected 切中；点击被遮挡/未生效时按产品 tab-bar onclick 同一路径重试。 */
export async function selectChatTab(page, tabId, { timeoutMs = 4_000 } = {}) {
  const sel = `${CHAT_PANEL} [data-rn-component="tab-bar"] button.rn-pc-tab[data-tab-id="${tabId}"]`;
  const btn = page.locator(sel).first();
  const count = await btn.count().catch(() => 0);
  if (!count) return { ok: false, reason: `tab-missing:${tabId}`, state: await readOnlineChat(page) };
  const readTab = () => pollUntil(() => readOnlineChat(page), (s) => s?.activeTab === tabId, {
    timeoutMs: Math.min(timeoutMs, 1_500), pollMs: 120, label: `chat-tab-${tabId}`, log: false,
  });
  let clickError = null;
  await btn.click({ timeout: 3_000 }).catch((e) => { clickError = String(e?.message ?? e).slice(0, 140); });
  let hit = clickError ? { ok: false, last: await readOnlineChat(page) } : await readTab();
  for (let attempt = 0; attempt < 2 && !hit.ok; attempt += 1) {
    clickError = await page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el || el.disabled) return "tab-not-clickable";
      el.click();
      return null;
    }, sel).catch((e) => String(e?.message ?? e).slice(0, 140));
    hit = clickError ? { ok: false, last: await readOnlineChat(page) } : await readTab();
  }
  const st = hit.value ?? hit.last ?? await readOnlineChat(page);
  return { ok: Boolean(hit.ok), state: st, reason: hit.ok ? null : `tab-not-selected:${st?.activeTab ?? "无"}${clickError ? `(${clickError})` : ""}` };
}

/** 聚焦聊天输入框（已聚焦或禁用直接返回）。 */
export async function focusChatInput(page, { timeoutMs = 2_000 } = {}) {
  let st = await readOnlineChat(page);
  if (!st.open) return { ok: false, reason: "chat-not-open", state: st };
  if (st.input?.focused || st.input?.disabled) return { ok: true, state: st };
  const loc = page.locator(`${CHAT_PANEL} input.rn-pc-sc-input, ${CHAT_PANEL} input[aria-label="聊天输入"]`).first();
  const clicked = await loc.click({ timeout: 1_500 }).then(() => true).catch(() => false);
  if (!clicked) {
    await page.evaluate((cfg) => {
      const panel = document.querySelector(cfg.panelSel);
      const els = panel ? [...panel.querySelectorAll(cfg.inputSel)] : [];
      const el = els.find((n) => n.getBoundingClientRect().width > 2) || els[0] || null;
      if (el && typeof el.focus === "function") el.focus();
    }, { panelSel: CHAT_PANEL, inputSel: CHAT_INPUT_SEL }).catch(() => undefined);
  }
  const hit = await pollUntil(() => readOnlineChat(page), (s) => s?.input?.focused === true || s?.input?.disabled === true, { timeoutMs, pollMs: 80, label: "chat-focus", log: false });
  return { ok: Boolean(hit.ok), state: hit.value ?? hit.last ?? await readOnlineChat(page), reason: hit.ok ? null : "chat-focus-timeout" };
}

/** 在聊天输入框内键入文本（不按 Enter）；返回输入后的面板状态。 */
export async function typeChatDraft(page, text, { delay = 20, timeoutMs = 3_000 } = {}) {
  const f = await focusChatInput(page);
  if (!f.ok) return { ok: false, reason: f.reason, state: f.state };
  const beforeValue = f.state?.input?.value ?? "";
  await page.keyboard.type(text, { delay });
  const hit = await pollUntil(() => readOnlineChat(page), (s) => (s?.input?.value ?? "") !== beforeValue || (s?.input?.value ?? "").length > 0, {
    timeoutMs, pollMs: 100, label: "chat-typed", log: false,
  });
  const st = hit.value ?? hit.last ?? await readOnlineChat(page);
  return { ok: Boolean(hit.ok), state: st, reason: hit.ok ? null : `chat-type-timeout(value=${String(st?.input?.value ?? "").slice(0, 24)})` };
}

/** 回车发送并等待聊天记录新增匹配文本的行（或输入清空）。 */
export async function submitChatByEnter(page, { timeoutMs = 20_000, expectText = "" } = {}) {
  const before = await readOnlineChat(page);
  const beforeCount = before.messages?.length ?? 0;
  const beforeInput = before.input?.value ?? "";
  const beforeLastText = before.messages?.length ? before.messages[before.messages.length - 1].text : "";
  await page.keyboard.press("Enter");
  const hit = await pollUntil(() => readOnlineChat(page), (s) => {
    const msgs = s?.messages ?? [];
    if (!expectText) return msgs.length > beforeCount || (s?.input?.value ?? "") === "";
    if (msgs.length > beforeCount) return msgs.slice(beforeCount).some((m) => m.text === expectText);
    // 频道记录上限 50 条（buildOnlineChannelMessages slice(-50)）：满 50 后长度不再增长，用「末行从旧文本变为期望文本」判定新增
    const last = msgs[msgs.length - 1] ?? null;
    return Boolean(last && last.text === expectText && beforeLastText !== expectText);
  }, { timeoutMs, pollMs: 160, label: "chat-send", log: false });
  const st = hit.value ?? hit.last ?? await readOnlineChat(page);
  const toasts = await readToasts(page);
  const msgs = st?.messages ?? [];
  const fresh = msgs.slice(beforeCount);
  let matched = [...fresh].reverse().find((m) => m.text === expectText) ?? null;
  if (!matched && msgs.length === beforeCount && msgs.length > 0) {
    const last = msgs[msgs.length - 1];
    if (last.text === expectText && beforeLastText !== expectText) matched = last;
  }
  const cleared = (st?.input?.value ?? "") === "";
  return {
    ok: Boolean(hit.ok), beforeCount, beforeInput, state: st, toasts, freshMessages: fresh, matched, cleared,
    reason: hit.ok ? null : `send-wait-timeout(count=${msgs.length}/${beforeCount} input=${String(st?.input?.value ?? "").slice(0, 24)} cleared=${cleared} toasts=${toasts.slice(-2).join("|") || "无"})`,
  };
}

/**
 * 通用「切频道 → 校验输入可用 → 输入 → Enter 发送 → 等记录出现一致文本」。
 * 不适用于受限频道断言（受限由调用方先读 tab 状态）；若切中后输入被禁用返回 stage=input-disabled。
 */
export async function sendChatInTab(page, { tabId, text, delay = 20, sendTimeoutMs = 20_000 } = {}) {
  const sel = await selectChatTab(page, tabId);
  if (!sel.ok) return { ok: false, stage: "select-tab", reason: sel.reason, tab: sel.state, typed: null, inputValue: "", expectText: "", send: null, message: null, toasts: [] };
  const tabState = sel.state;
  if (tabState?.input?.disabled) {
    return { ok: false, stage: "input-disabled", reason: `input-disabled(${tabState?.permissionNote || tabState?.disabledHint || "无提示"})`, tab: tabState, typed: null, inputValue: "", expectText: "", send: null, message: null, toasts: [] };
  }
  const typed = await typeChatDraft(page, text, { delay });
  if (!typed.ok) return { ok: false, stage: "type", reason: typed.reason, tab: tabState, typed: typed.state, inputValue: "", expectText: "", send: null, message: null, toasts: [] };
  const typedState = typed.state;
  const inputValue = typedState?.input?.value ?? "";
  const expectText = String(inputValue).trim();
  if (!expectText) return { ok: false, stage: "empty-input", reason: "input-value-empty-after-type", tab: tabState, typed: typedState, inputValue, expectText, send: null, message: null, toasts: [] };
  const sent = await submitChatByEnter(page, { timeoutMs: sendTimeoutMs, expectText });
  const line = sent.matched;
  const ok = Boolean(sent.ok && line && line.text === expectText);
  return {
    ok, stage: ok ? "done" : "send",
    reason: ok ? null : (sent.ok && !line ? `line-mismatch(expect=${expectText.slice(0, 24)})` : (sent.reason ?? "unknown")),
    tab: tabState, typed: typedState, inputValue, expectText, send: sent, message: line, toasts: sent.toasts,
  };
}

/** 读世界输入守卫快照（位置/武器射击/现金背包/面板/世界菜单/聊天开合）。 */
export function readWorldInputSnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const loc = g?.loc ?? null;
    const pl = loc?.player ?? null;
    const tx = (n) => String(n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const input = window.__loop?.input ?? null;
    const menu = input?.interaction ?? null;
    const slots = g?.p?.inv?.slots ?? [];
    let bagCount = 0;
    const bagKinds = [];
    for (const s of slots) {
      if (s && s.id) {
        bagCount += Number(s.n) || 0;
        bagKinds.push(`${s.id}x${Number(s.n) || 1}`);
      }
    }
    bagKinds.sort();
    return {
      ok: Boolean(g && loc && pl),
      locId: loc?.def?.id ?? null,
      remote: Boolean(g?.remote),
      identity: g?.p?.identity ?? null,
      pos: pl ? { x: Number(pl.x), z: Number(pl.z), y: Number(pl.y) } : null,
      hp: Number.isFinite(Number(pl?.hp)) ? Number(pl.hp) : null,
      maxHp: Number.isFinite(Number(pl?.maxHp)) ? Number(pl.maxHp) : null,
      armor: Number.isFinite(Number(pl?.armor)) ? Number(pl.armor) : null,
      stamina: Number.isFinite(Number(pl?.stamina)) ? Number(pl.stamina) : null,
      alive: pl?.alive === true,
      active: Number.isInteger(pl?.active) ? pl.active : -1,
      weaponIds: (pl?.weapons ?? []).map((w) => (w ? String(w.id ?? "") : null)),
      weaponAmmo: (pl?.weapons ?? []).map((w) => (w && Number.isFinite(Number(w.ammo)) ? Number(w.ammo) : null)),
      lastShotT: Number.isFinite(Number(pl?.lastShotT)) ? Number(pl.lastShotT) : null,
      cash: Number.isFinite(Number(g?.p?.cash)) ? Number(g.p.cash) : null,
      bagCount,
      bagKinds,
      panels: [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel),
      menu: {
        open: Boolean(menu && Array.isArray(menu.options) && menu.options.length > 0),
        id: menu?.id ?? null,
        title: String(menu?.title ?? ""),
        optionIndex: Number.isInteger(input?.option) ? input.option : -1,
        optionTexts: Array.isArray(menu?.options) ? menu.options.map((o) => String(o?.text ?? "")) : [],
      },
      chatOpen: Boolean(document.querySelector('[data-panel="chat"]')),
      toasts: [...document.querySelectorAll(".hud-toasts *")].map(tx).filter(Boolean).slice(-6),
    };
  }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160), pos: null, panels: [] }));
}

/** 对比输入前/后世界快照，输出 noMove/noFire/noTrade 与明细。 */
export function diffWorldSnapshots(before, after) {
  if (!before?.ok || !after?.ok) {
    return {
      ok: false, reason: "snapshot-missing", distanceMoved: null, moved: null, fireChanged: null, ammoChanged: null,
      cashChanged: null, bagChanged: null, tradeChanged: null, panelsAdded: [], menuChanged: null, noMove: false, noFire: false, noTrade: false,
    };
  }
  const dx = (after.pos?.x ?? 0) - (before.pos?.x ?? 0);
  const dz = (after.pos?.z ?? 0) - (before.pos?.z ?? 0);
  const distanceMoved = Math.round(Math.hypot(dx, dz) * 100) / 100;
  const weaponShapeChanged = JSON.stringify(before.weaponIds) !== JSON.stringify(after.weaponIds) || JSON.stringify(before.weaponAmmo) !== JSON.stringify(after.weaponAmmo) || before.active !== after.active;
  const fireChanged = before.lastShotT !== after.lastShotT || weaponShapeChanged;
  const cashChanged = before.cash !== after.cash;
  const bagChanged = before.bagCount !== after.bagCount || JSON.stringify(before.bagKinds) !== JSON.stringify(after.bagKinds);
  const panelsAdded = (after.panels ?? []).filter((p) => !(before.panels ?? []).includes(p));
  const unknownPanel = panelsAdded.some((p) => p !== "chat" && p !== "escMenu");
  const tradeChanged = cashChanged || bagChanged || unknownPanel;
  const menuChanged = JSON.stringify(before.menu ?? null) !== JSON.stringify(after.menu ?? null);
  const moved = distanceMoved > 0.3;
  return {
    ok: true, reason: null, distanceMoved, moved, fireChanged, ammoChanged: weaponShapeChanged, weaponShapeChanged,
    cashChanged, bagChanged, tradeChanged, panelsAdded, menuChanged, noMove: !moved, noFire: !fireChanged, noTrade: !tradeChanged,
  };
}

/** 读联机小队快照（g.realm.party.party + backend.social.partyMemberCount）。 */
export function readPartySnapshot(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const p = g?.realm?.party?.party ?? null;
    const members = p?.members && typeof p.members === "object" ? Object.keys(p.members) : [];
    let count = null;
    try { count = g?.backend?.social?.partyMemberCount?.() ?? null; } catch { count = null; }
    return {
      ok: Boolean(g),
      openid: g?.realm?.openid ?? g?.openid ?? null,
      partyId: p?.id ?? "",
      leaderOpenId: p?.leaderOpenId ?? "",
      members,
      memberCount: members.length,
      socialCount: Number.isFinite(Number(count)) ? Number(count) : null,
    };
  }).catch(() => ({ ok: false, openid: null, partyId: "", leaderOpenId: "", members: [], memberCount: 0, socialCount: null }));
}

/**
 * 产品大厅接口建立 1 人小队（联机档已组队前置 setup；非 GM）：`g.act("realm.command",{action:"party.create",data:{}})`。
 * 失败回退 `g.backend.transport.rpc("party.create", {})` + `g.link.refreshDomains(["party"])`；随后轮询 party 快照。
 */
export async function createSoloParty(page, { timeoutMs = 15_000 } = {}) {
  const before = await readPartySnapshot(page);
  if (before.partyId && before.openid && before.members.includes(before.openid)) {
    return { ok: true, already: true, method: "already", error: null, before, after: before };
  }
  const ack = await page.evaluate(() => new Promise((resolve) => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.act !== "function") { resolve({ ok: false, error: "no-game-act" }); return; }
    let done = false;
    const finish = (r) => { if (done) return; done = true; resolve(r); };
    const timer = setTimeout(() => finish({ ok: false, error: "ack-timeout" }), 10_000);
    try {
      g.act("realm.command", { action: "party.create", data: {} }, (err) => {
        clearTimeout(timer);
        finish({ ok: err == null, error: err ? String(err).slice(0, 160) : null });
      });
    } catch (e) {
      clearTimeout(timer);
      finish({ ok: false, error: String(e?.message ?? e).slice(0, 160) });
    }
  })).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
  let method = "realm.command party.create";
  let error = ack.ok ? null : (ack.error ?? "unknown");
  if (!ack.ok) {
    const fb = await page.evaluate(async () => {
      const g = window.__game?.link?.g ?? window.__game ?? null;
      try {
        const t = g?.backend?.transport ?? null;
        if (!t || typeof t.rpc !== "function") return { ok: false, error: "no-transport-rpc" };
        await t.rpc("party.create", {});
        if (g?.link && typeof g.link.refreshDomains === "function") await g.link.refreshDomains(["party"]);
        return { ok: true, error: null };
      } catch (e) {
        return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
      }
    }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
    if (fb.ok) { method = "transport.rpc party.create"; error = null; } else { method = `${method}+rpc`; error = `${error} | ${fb.error ?? "unknown"}`; }
  }
  const hit = await pollUntil(() => readPartySnapshot(page), (s) => Boolean(s?.partyId && s?.openid && s.members.includes(s.openid)), {
    timeoutMs, pollMs: 220, label: "party-create", log: false,
  });
  const after = hit.value ?? hit.last ?? await readPartySnapshot(page);
  const ok = Boolean(hit.ok);
  return { ok, already: false, method, error: ok ? null : (error ?? "party-not-visible-after-create"), before, after };
}

/** 退出当前小队（产品 `g.backend.social.leaveParty()`；motel/map/定居点允许，城内会被服务端拒绝）。 */
export async function leavePartySolo(page, { timeoutMs = 12_000 } = {}) {
  const before = await readPartySnapshot(page);
  if (!before.partyId) return { ok: true, already: true, error: null, before, after: before };
  const res = await page.evaluate(async () => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    try {
      const r = await g.backend.social.leaveParty();
      return { ok: r?.ok !== false, error: r?.error ?? null };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e).slice(0, 160) };
    }
  }).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 160) }));
  const hit = await pollUntil(() => readPartySnapshot(page), (s) => !s?.partyId, { timeoutMs, pollMs: 250, label: "party-leave", log: false });
  const after = hit.value ?? hit.last ?? await readPartySnapshot(page);
  return { ok: Boolean(hit.ok) && res.ok !== false, already: false, error: res.ok === false ? (res.error ?? "leave-rejected") : (hit.ok ? null : "party-leave-timeout"), before, after };
}

/** 唯一消息文本（避免与历史记录重名；仅 ASCII 数字/小写 + 中文前缀）。 */
export function uniqueChatText(prefix, { max = 40 } = {}) {
  const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  return `${prefix}${stamp}`.slice(0, max);
}

/** 读聊天/身份/面板轻量摘要（用于步骤文案）。 */
export function summarizeChatState(st) {
  if (!st) return "聊天状态无";
  const tabs = (st.tabs ?? []).map((t) => `${t.id}${t.selected ? "*" : ""}${t.disabled ? "(禁)" : ""}`).join("/") || "无";
  const input = st.input ? `${st.input.disabled ? "禁用" : "可用"}${st.input.focused ? "/聚焦" : ""}值=${String(st.input.value ?? "").length}字` : "无输入框";
  return `面板=${st.open ? "开" : "关"} 卡片=${st.card ? "可见" : "不可见"} 频道=${tabs} 当前=${st.activeTab ?? "无"} 输入=${input} 消息=${(st.messages ?? []).length}条 提示=${st.permissionNote || "无"}`;
}

export default {
  CHAT_PANEL,
  CHAT_TAB_SEL,
  CHAT_INPUT_SEL,
  EXPECTED_ONLINE_TABS,
  readOnlineChat,
  openChatPanel,
  closeChatPanel,
  selectChatTab,
  focusChatInput,
  typeChatDraft,
  submitChatByEnter,
  sendChatInTab,
  readWorldInputSnapshot,
  diffWorldSnapshots,
  readPartySnapshot,
  createSoloParty,
  leavePartySolo,
  uniqueChatText,
  summarizeChatState,
};
