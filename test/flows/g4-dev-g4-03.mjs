/**
 * g4-dev-g4-03：ROW-293（RN-1127-0494~0496）帮派面板 / 帮库 / 竞标原子能力。
 * 复用：ROW-294（DEV-G4-04）、ROW-295（DEV-G4-05）读取帮派状态、打开帮派面板与冲突页。
 *
 * 产品锚点（只读产品源码 D:/codes/redname @ e33eb722bb）：
 *   - 帮派面板：ui/panels/gang.ts（registerPanel("gang")，ESC 菜单 [data-esc="clan"]；gate/main 模式，
 *     tab home/conflicts/businesses/members）；DOM：ui-components/web/gang-land/gang-view/index.ts（根 `.rn-pc-gang-view`，
 *     tab `button.rn-pc-tab[data-tab]`，pane `.rn-pc-gv-tab-pane`）；gate.ts（建帮按钮 `[data-gang-gate-create]`、
 *     建帮费用/银行行）；homeTab.ts（`button[data-gang-action="deposit"]`、"转入账户"、帮派金库/冻结/待领）；
 *     businessTab.ts（`article.rn-pc-gv-biz-row[data-target-id]`、`details.rn-pc-gv-biz-catalog`、查看按钮）；
 *     conflictTab.ts（`article.rn-pc-gv-war[data-war-id]`、进入按钮与条件）。
 *   - 建帮：ui/panels/clanBoard.ts:152-260（clanForm 面板；clanFormBlock 校验：未开户/存款<5500/名称 4–16/标签 4 位）；
 *     backend remote：net/realmClient.ts:1395-1409（gangs.foundGang→clan.create）；数据规则 core/data/gang.ts:9-68。
 *   - 帮库：ui/panels/gang.ts:70-108（registerPanel("clanDeposit")，`gangs.depositGang`；金额默认=银行存款，
 *     转入资金不可退回）；DOM：clan-deposit-dialog（`.rn-pc-amount-input`、`.rn-pc-notice-actions [data-rn-component="action-button"]`）。
 *   - 竞标面板：ui/panels/districtLord.ts + realm-bid-card（`.rn-pc-rbc-kv`/`.rn-pc-rbc-note`/`.rn-pc-rbc-controls`/
 *     `.rn-pc-rbc-submit-row`/`.rn-pc-rbc-withdraw`）；ui/panels/realmContest.ts（desktopDistrictBid / 商户控制牌；
 *     `backend.clan.placeBid/withdrawBid`→realmCommand market.bid/market.withdraw 或 scene.merchantBid）。
 *   - 竞标规则：core/systems/gangs/territory.ts（DISTRICT_MIN={1:200000,2:300000,3:500000}、inBidWindow hour%4<2.5、
 *     无地只能一级/相邻限制/同时一份区域申请）；bidding.ts:11-68（WAR_MIN=[0,50000,100000,200000]、至少 3 成员、
 *     权限、冻结）；shared/dictionaries/realm-economy-rules.json（gang.foundCost=5500、minMembersToBid=3）。
 *   - 联机竞标窗口：core/realm.ts:255-275（商户 4h 周期/150min 截止，区域 24h 周期/540min=09:00 截止；round.status 限制）。
 *   - GM/Admin：flows/gm.mjs（gmRunCommand("deposit") 开户+存款 500k、reenterSceneForClaim 签收）；
 *     Admin clan 端点（D:/codes/redname-server services/admin/internal/service/gm/clan.go:186-245）：
 *     clan.org.list / clan.battle.list（只读）用于核对是否存在可用帮战预约；未授权不使用他人 openid。
 */
import { gmRunCommand, reenterSceneForClaim } from "./gm.mjs";
import { pollUntil } from "./poll.mjs";
import { adminCall } from "./admin-api.mjs";

/** 读帮派/钱包/世界/竞标态（只读，兼容 remote 投影与本地态）。 */
export async function readGangState(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const b = g?.backend;
    const p = g?.p;
    if (!g || !b) return null;
    const v = g.realm ?? null;
    const state = g.s?.sys?.gangs ?? { gangs: [], bids: {}, wars: [], businesses: [] };
    let wallet = null;
    try { wallet = b.economy?.wallet?.() ?? null; } catch { wallet = null; }
    let clanId = "";
    try { clanId = String(b.clan?.myClanId?.() ?? ""); } catch { clanId = ""; }
    if (!clanId) clanId = String(v?.clan ?? p?.onlineGang?.id ?? "");
    const mine = state.gangs.find((c) => c.id === clanId)
      ?? state.gangs.find((c) => (c.members ?? []).some((m) => m.id === "player"))
      ?? null;
    const me = (mine?.members ?? []).find((m) => m.id === "player") ?? null;
    const allowed = (key) => {
      if (!me) return false;
      if (me.rank === "leader") return true;
      if (key === "fight") return me.rank !== "rookie";
      if (key === "bid") return me.rank === "officer" && (me.permissions?.bid ?? true);
      return me.permissions?.[key] ?? (me.rank === "officer" || key === "fight");
    };
    const territories = {};
    try {
      const t = b.clan?.territory;
      if (typeof t === "function" && v?.targets) {
        for (const id of Object.keys(v.targets)) {
          const row = t.call(b.clan, id);
          if (row) territories[id] = { kind: row.kind, tier: Number(row.tier ?? 1), minimum: Number(row.minimum ?? 0), award: Number(row.award ?? 0), team_size: Number(row.team_size ?? 0) };
        }
      }
    } catch { /* ignore */ }
    let contests = [];
    try { contests = [...(b.clan?.contests?.() ?? [])]; } catch { contests = []; }
    let offers = [];
    try { offers = [...(b.clan?.battleOffers?.() ?? [])]; } catch { offers = []; }
    const districts = (g.s?.sys?.world?.districts ?? []).map((d) => ({
      id: d.id, name: d.name ?? d.id, level: Number(d.level ?? 1), gangId: d.gangId ?? null,
      highlands: Boolean(d.highlands), taxPool: Number(d.taxPool ?? 0),
    }));
    const settlements = (g.s?.sys?.world?.settlements ?? []).map((s) => ({
      id: s.id, name: s.name ?? s.id, districtId: s.districtId, owner: s.owner ?? null,
    }));
    const numberOrNull = (n) => (Number.isFinite(Number(n)) ? Number(n) : null);
    return {
      ok: true,
      hasRealm: Boolean(g.remote || v),
      remote: Boolean(g.remote),
      openid: v?.openid ?? g.openid ?? null,
      realm: v?.realm ?? null,
      epoch: v?.epoch ?? null,
      scene: v?.scene ?? null,
      locId: g.loc?.def?.id ?? null,
      locKind: g.loc?.def?.kind ?? null,
      hour: Number(g.hourOfDay ?? 0),
      clockH: Number(g.clockH ?? 0),
      clanId: clanId || null,
      clan: mine ? {
        id: mine.id, name: mine.name ?? "", tag: mine.tag ?? "",
        bank: Number(mine.bank ?? 0), frozen: Number(mine.frozen ?? 0), pending: Number(mine.pending ?? 0),
        payoutSettlement: mine.payoutSettlement ?? null,
        deskId: mine.deskId ?? null,
        payoutRevision: Number(mine.payoutRevision ?? 0),
        memberCount: (mine.members ?? []).length,
        members: (mine.members ?? []).map((m) => ({ id: m.id, rank: m.rank, name: m.name ?? null })),
      } : null,
      me: me ? { id: me.id, rank: me.rank, perms: { bid: allowed("bid"), account: allowed("account"), fight: allowed("fight") } } : null,
      wallet: wallet ? {
        cash: Number(wallet.cash ?? 0), bank: Number(wallet.bank ?? 0), bankOpen: Boolean(wallet.bankOpen),
        frozenClanFunds: Number(wallet.frozenClanFunds ?? 0),
      } : null,
      pCash: Number(p?.cash ?? 0), pDeposit: Number(p?.deposit ?? 0), pBankOpen: Boolean(p?.bankOpen),
      districts,
      settlements,
      targets: v?.targets ?? {},
      territories,
      contests: contests.map((r) => ({
        id: r.id, target: r.target, status: r.status, close: Number(r.close ?? 0), prepare: Number(r.prepare ?? 0),
        sides: r.sides ?? null, roster: r.roster ?? null, present: r.present ?? null,
        practice: Boolean(r.practice), bids: r.bids ?? null, result: r.result ?? "",
      })),
      offers: offers.map((r) => ({ id: r.id, target: r.target, prepare: Number(r.prepare ?? 0), close: Number(r.close ?? 0), sides: r.sides ?? null, practice: Boolean(r.practice) })),
      stateBids: state.bids ?? {},
      realmFrozen: Number(v?.frozen ?? 0),
      serverNow: numberOrNull((() => { try { return b.session?.snapshot?.().nowMs ?? null; } catch { return null; } })()),
      realmStart: numberOrNull((() => { try { return b.session?.realmStartMs?.() ?? null; } catch { return null; } })()),
    };
  }).catch(() => null);
}

/** 汇总当前出价（state.bids + contests.bids 中本帮金额）。 */
export function myBidsOf(state) {
  if (!state || !state.clanId) return [];
  const out = [];
  for (const [target, list] of Object.entries(state.stateBids ?? {})) {
    for (const b of list ?? []) if (b.gangId === state.clanId && Number(b.amount) > 0) out.push({ target, amount: Number(b.amount), source: "state.bids" });
  }
  for (const r of state.contests ?? []) {
    const mine = r.bids?.[state.clanId]?.amount ?? r.bids?.[state.clanId] ?? 0;
    const amt = Number(mine);
    if (amt > 0 && !out.some((o) => o.target === r.target)) out.push({ target: r.target, amount: amt, source: "contests", roundId: r.id, status: r.status });
  }
  return out;
}

/** 按产品源码 core/realm.ts:255-275 计算每个目标的竞标窗口（remote 按州服时钟，本地按 hour）。 */
export function computeBidWindows(state) {
  const out = {};
  if (!state?.ok) return out;
  const now = state.serverNow;
  const start = state.realmStart;
  const hasRealmClock = state.hasRealm && Number.isFinite(start) && start > 0 && Number.isFinite(now);
  const targetIds = new Set([...Object.keys(state.targets ?? {}), ...(state.districts ?? []).map((d) => d.id)]);
  for (const id of targetIds) {
    const t = state.targets?.[id] ?? null;
    const kind = t?.kind ?? (state.districts ?? []).some((d) => d.id === id) ? "sector" : "merchant";
    if (hasRealmClock) {
      const merchant = kind === "merchant";
      const span = (merchant ? 4 : 24) * 3_600_000;
      const closeMin = merchant ? 150 : 540;
      if (now < start) {
        out[id] = { kind, open: false, blocked: "当前不在竞标时段", roundId: "", close: 0 };
        continue;
      }
      const cycle = Math.floor((now - start) / span);
      const roundId = `${id}-${cycle}`;
      const round = (state.contests ?? []).find((r) => r.id === roundId) ?? null;
      const calendarClose = start + cycle * span + closeMin * 60_000;
      const close = round ? Math.min(calendarClose, round.close) : calendarClose;
      let blocked = null;
      if (round?.status === "resolved") blocked = "本轮已结束";
      else if (round?.status === "cancelled") blocked = "本轮已取消";
      else if (now >= close || (round && round.status !== "bidding")) blocked = "本轮竞标已关闭";
      out[id] = { kind, open: !blocked, blocked, roundId, close, roundStatus: round?.status ?? null };
    } else {
      const open = kind === "merchant"
        ? (((state.hour % 4) + 4) % 4) < 2.5
        : state.hour < 9;
      out[id] = { kind, open, blocked: open ? null : "当前不在竞标时段", roundId: "", close: 0, roundStatus: null };
    }
  }
  return out;
}

/** 读帮派面板 DOM 状态（只读）。 */
export async function readGangPanel(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const panel = document.querySelector('#ui .panel[data-panel="gang"]');
    const root = panel?.querySelector(".rn-pc-gang-view") ?? null;
    if (!panel || !root) return { open: false };
    const gateWrap = root.querySelector(".rn-pc-gv-gate-wrap");
    const mainWrap = root.querySelector(".rn-pc-gv-main");
    const createWrap = root.querySelector("[data-gang-gate-create]");
    const createBtn = createWrap?.querySelector('[data-rn-component="action-button"]') ?? createWrap?.querySelector("button") ?? null;
    const createReasonEl = createWrap?.querySelector(".rn-pc-disabled-action-reason") ?? null;
    const gateRows = [...root.querySelectorAll(".rn-pc-gv-choice.is-create .rn-pc-gv-kv")].map((el) => ({
      k: tx(el.querySelector(".rn-pc-gv-kv-k")), v: tx(el.querySelector(".rn-pc-gv-kv-v")),
    }));
    const tabs = [...root.querySelectorAll(".rn-pc-gv-tabs-wrap button.rn-pc-tab")].map((b) => ({
      id: b.dataset.tab || b.dataset.tabId || "", label: tx(b), active: b.classList.contains("is-active"), disabled: Boolean(b.disabled),
    }));
    const paneByIndex = [...root.querySelectorAll(".rn-pc-gv-main > .rn-pc-gv-tab-pane")];
    const paneVisible = paneByIndex.map((el) => visible(el));
    const activeTab = tabs.find((t) => t.active)?.id ?? null;
    const homePane = paneByIndex[0] ?? null;
    const home = homePane ? {
      heading: tx(root.querySelector(".rn-pc-gv-title")),
      stats: [...homePane.querySelectorAll(".rn-pc-gv-stats .rn-pc-gv-kv, .rn-pc-gv-bonuses-grid .rn-pc-gv-kv")].map((el) => ({
        k: tx(el.querySelector(".rn-pc-gv-kv-k, .rn-pc-gv-big-k")), v: tx(el.querySelector(".rn-pc-gv-kv-v, .rn-pc-gv-big-v")),
      })),
      balances: [...homePane.querySelectorAll(".rn-pc-gv-balances .rn-pc-gv-kv, .rn-pc-gv-balance")].map((el) => ({
        k: tx(el.querySelector(".rn-pc-gv-kv-k, .rn-pc-gv-balance-k")), v: tx(el.querySelector(".rn-pc-gv-kv-v, .rn-pc-gv-balance-v")) || tx(el),
      })),
      depositText: tx(homePane.querySelector('button[data-gang-action="deposit"]')),
      depositDisabled: Boolean(homePane.querySelector('button[data-gang-action="deposit"]')?.disabled),
      depositReason: tx(homePane.querySelector(".rn-pc-gv-deposit-wrap .rn-pc-disabled-action-reason")),
      leaveText: tx(homePane.querySelector('button[data-gang-action="leave"]')),
      leaveDisabled: Boolean(homePane.querySelector('button[data-gang-action="leave"]')?.disabled),
      dueNote: tx(homePane.querySelector(".rn-pc-gv-note")),
      text: tx(homePane).slice(0, 500),
    } : null;
    const conflictPane = paneByIndex[1] ?? null;
    const conflicts = conflictPane ? {
      visible: visible(conflictPane),
      emptyText: [...conflictPane.querySelectorAll(".rn-pc-gv-note")].map(tx).find((s) => /没有|暂无/.test(s)) ?? "",
      wars: [...conflictPane.querySelectorAll("article.rn-pc-gv-war")].map((card) => {
        const btns = [...card.querySelectorAll('[data-rn-component="action-button"], button')];
        const joinBtn = btns[btns.length - 1] ?? null;
        return {
          id: card.dataset.warId ?? "", title: tx(card.querySelector(".rn-pc-gv-war-title")),
          kind: tx(card.querySelector(".rn-pc-gv-war-kind")), size: tx(card.querySelector(".rn-pc-gv-war-size")),
          kvs: [...card.querySelectorAll(".rn-pc-gv-kv")].map((el) => ({ k: tx(el.querySelector(".rn-pc-gv-kv-k")), v: tx(el.querySelector(".rn-pc-gv-kv-v")) })),
          joinText: tx(joinBtn), joinDisabled: Boolean(joinBtn?.disabled),
          joinReason: tx(card.querySelector(".rn-pc-disabled-action-reason")),
          note: tx(card.querySelector(".rn-pc-gv-note")),
          slots: [...card.querySelectorAll(".rn-pc-gv-row")].flatMap((row) => [...row.querySelectorAll('[data-rn-component="action-button"], button')]).map((b) => ({ text: tx(b), disabled: Boolean(b.disabled) })),
        };
      }),
      text: tx(conflictPane).slice(0, 500),
    } : null;
    const bizPane = paneByIndex[2] ?? null;
    const catalog = bizPane?.querySelector("details.rn-pc-gv-biz-catalog") ?? null;
    const businesses = bizPane ? {
      visible: visible(bizPane),
      catalogOpen: Boolean(catalog?.open),
      summaryText: tx(catalog?.querySelector("summary")),
      blockReason: tx(catalog?.querySelector(".rn-pc-disabled-action-reason")),
      emptyText: tx(catalog?.querySelector(".rn-pc-gv-note")),
      rows: [...(catalog?.querySelectorAll("article.rn-pc-gv-biz-row") ?? [])].map((row) => {
        const btn = row.querySelector('[data-rn-component="action-button"], button');
        return {
          id: row.dataset.targetId ?? "", name: tx(row.querySelector(".rn-pc-gv-biz-name")),
          sub: tx(row.querySelector(".rn-pc-gv-biz-sub")),
          cells: [...row.querySelectorAll(".rn-pc-gv-biz-cell")].map(tx),
          viewText: tx(btn), viewDisabled: Boolean(btn?.disabled),
        };
      }),
      holdings: [...(bizPane.querySelectorAll(".rn-pc-gv-hold-item") ?? [])].map(tx),
      text: tx(bizPane).slice(0, 500),
    } : null;
    const title = tx(root.querySelector(".rn-pc-gv-title")) || tx(panel.querySelector(".rn-pc-panel-title, h2"));
    const gate = visible(gateWrap) ? {
      rows: gateRows,
      createText: tx(createBtn), createDisabled: Boolean(createBtn?.disabled), createReason: tx(createReasonEl),
      searchText: tx(root.querySelector(".rn-pc-gv-choice:not(.is-create)")),
      text: tx(gateWrap).slice(0, 400),
    } : null;
    return {
      open: visible(panel),
      title,
      mode: visible(gateWrap) ? "gate" : visible(mainWrap) ? "main" : (tx(root.querySelector(".rn-pc-gv-note")).includes("同步") ? "syncing" : "unknown"),
      tabs, activeTab, paneVisible,
      gate,
      home: activeTab === "home" || paneVisible[0] ? home : null,
      conflicts: activeTab === "conflicts" || paneVisible[1] ? conflicts : null,
      businesses: activeTab === "businesses" || paneVisible[2] ? businesses : null,
      text: tx(panel).slice(0, 600),
    };
  }).catch(() => null);
}

/** 通过 ESC 菜单「帮派」打开帮派面板。 */
export async function openGangPanel(page, { timeoutMs = 6_000 } = {}) {
  const already = await readGangPanel(page);
  if (already?.open) return { ok: true, reused: true, panel: already };
  let escOk = false;
  for (let i = 0; i < 2 && !escOk; i += 1) {
    await page.keyboard.press("Escape").catch(() => undefined);
    escOk = await pollUntil(
      () => page.evaluate(() => {
        const el = document.querySelector('#ui .panel[data-panel="escMenu"]');
        if (!el) return false;
        const r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
      }).catch(() => false),
      (v) => v === true,
      { timeoutMs: 2_500, pollMs: 120, label: "gang:esc-menu", log: false },
    ).then((r) => r.ok);
  }
  if (!escOk) return { ok: false, reason: "esc-menu-not-open" };
  const row = page.locator('#ui .panel[data-panel="escMenu"] [data-esc="clan"]').first();
  if (!(await row.count().catch(() => 0)) || !(await row.isVisible().catch(() => false))) {
    return { ok: false, reason: "esc-clan-row-missing" };
  }
  await row.click({ timeout: 3_000 }).catch(() => undefined);
  const opened = await pollUntil(
    () => readGangPanel(page),
    (s) => Boolean(s && s.open && (s.mode === "gate" || s.mode === "main" || s.mode === "syncing")),
    { timeoutMs, pollMs: 150, label: "gang:open" },
  );
  return { ok: opened.ok, reason: opened.ok ? null : "gang-panel-not-open", panel: opened.value ?? await readGangPanel(page) };
}

const PANEL_NAMES = ["gang", "clanDeposit", "clanForm", "clanSearch", "districtLord", "merchantBid", "realmSummon", "clanWarEntry", "confirmDialog", "escMenu"];

/** 关闭帮派/竞标/确认弹窗（ESC 优先，API 兜底）。 */
export async function closeGangPanels(page) {
  for (let i = 0; i < 6; i += 1) {
    const anyOpen = await page.evaluate((names) => {
      return names.some((n) => document.querySelector(`#ui .panel[data-panel="${n}"]`));
    }, PANEL_NAMES).catch(() => false);
    if (!anyOpen) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await pollUntil(
      () => page.evaluate((names) => {
        return names.some((n) => document.querySelector(`#ui .panel[data-panel="${n}"]`));
      }, PANEL_NAMES).catch(() => false),
      (v) => v === false,
      { timeoutMs: 450, pollMs: 100, log: false },
    );
  }
  await page.evaluate((names) => {
    try { for (const n of names) window.__panels?.close?.(n); } catch { /* ignore */ }
  }, PANEL_NAMES).catch(() => undefined);
}

/** 读玩家/帮派/钱包简要文本（日志与断言消息用）。 */
export function briefGang(state) {
  if (!state) return "state=null";
  const c = state.clan;
  return `clan=${c ? `${c.id}/${c.tag}` : "none"} rank=${state.me?.rank ?? "-"} bank=${state.wallet?.bank ?? "?"} bankOpen=${state.wallet?.bankOpen ?? "?"} gangBank=${c?.bank ?? "-"} frozen=${c?.frozen ?? "-"} members=${c?.memberCount ?? 0} hour=${state.hour}`;
}

/** 确保开户且银行存款充足（GM deposit 仅 setup；不足时 GM 开户+存款 500k 并重进签收，记录 summary.gm）。 */
export async function ensureBankDeposit(page, { minBank = 6_000, summary = null, why = "ROW-293" } = {}) {
  let state = await readGangState(page);
  if (!state) return { ok: false, reason: "gang-state-unreadable", state: null };
  if (state.wallet?.bankOpen && (state.wallet?.bank ?? 0) >= minBank) return { ok: true, skipped: true, state };
  const res = await gmRunCommand(page, "deposit").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  const re = await reenterSceneForClaim(page, { locId: "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const waited = await pollUntil(
    () => readGangState(page),
    (s) => Boolean(s?.wallet?.bankOpen && (s.wallet.bank ?? 0) >= minBank),
    { timeoutMs: 8_000, pollMs: 250, label: `${why}:gm-deposit` },
  );
  state = waited.value ?? await readGangState(page);
  const ok = Boolean(state?.wallet?.bankOpen && (state.wallet.bank ?? 0) >= minBank);
  if (summary?.gm) summary.gm.push({ action: "GM deposit（开户并存款 +$500,000，仅 setup）", ok, reenter: re?.ok === true, error: res?.error ?? re?.reason ?? null });
  return { ok, skipped: false, res, re, state, reason: ok ? null : "bank-deposit-not-applied" };
}

function randomGangIdentity() {
  const stamp = Date.now().toString(36).replace(/[^a-z0-9]/gi, "").slice(-5).toUpperCase();
  const rnd = Math.random().toString(36).replace(/[^a-z0-9]/gi, "").slice(2, 4).toUpperCase();
  const tag = `G4${rnd}`.slice(0, 4).padEnd(4, "X");
  const name = `QA小队${stamp}`.slice(0, 16);
  return { name, tag };
}

/** 在已打开的帮派 gate 面板点「创建帮派」→ clanForm 填名称/标签并提交（真实 UI 产品路径）。 */
export async function createGangViaUi(page, { summary = null, why = "ROW-293", identity = null } = {}) {
  const panel = await readGangPanel(page);
  if (!panel?.open) return { ok: false, reason: "gang-panel-not-open" };
  if (panel.mode !== "gate") return { ok: false, reason: `panel-mode:${panel.mode}` };
  if (panel.gate?.createDisabled) return { ok: false, reason: `create-disabled:${panel.gate?.createReason || "unknown"}`, panel };
  const who = identity ?? randomGangIdentity();
  const createBtn = page.locator('#ui .panel[data-panel="gang"] [data-gang-gate-create] [data-rn-component="action-button"], #ui .panel[data-panel="gang"] [data-gang-gate-create] button').first();
  if (!(await createBtn.count().catch(() => 0))) return { ok: false, reason: "create-button-missing" };
  await createBtn.click({ timeout: 3_000 }).catch(() => undefined);
  const formOpen = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="clanForm"]');
      if (!p) return null;
      const r = p.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return null;
      const dialog = p.querySelector('[data-rn-component="clan-form-dialog"]');
      const inputs = [...p.querySelectorAll("input.rn-pc-text-input")];
      const btn = p.querySelector('.rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-notice-actions button');
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      return {
        open: Boolean(dialog),
        inputCount: inputs.length,
        nameValue: inputs[0]?.value ?? "",
        tagValue: inputs[1]?.value ?? "",
        primaryText: tx(btn), primaryDisabled: Boolean(btn?.disabled),
        reasonText: tx(p.querySelector(".rn-pc-disabled-action-reason")),
        text: tx(p).slice(0, 200),
      };
    }).catch(() => null),
    (f) => Boolean(f && f.open && f.inputCount >= 2),
    { timeoutMs: 4_000, pollMs: 120, label: `${why}:clan-form` },
  );
  if (!formOpen.ok) return { ok: false, reason: "clan-form-not-open" };
  const nameInput = page.locator('#ui .panel[data-panel="clanForm"] input.rn-pc-text-input').nth(0);
  const tagInput = page.locator('#ui .panel[data-panel="clanForm"] input.rn-pc-text-input').nth(1);
  await nameInput.fill(who.name).catch(() => undefined);
  await tagInput.fill(who.tag).catch(() => undefined);
  const ready = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="clanForm"]');
      const btn = p?.querySelector('.rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-notice-actions button');
      return btn ? { disabled: Boolean(btn.disabled), text: (btn.innerText || "").trim(), reason: (p.querySelector(".rn-pc-disabled-action-reason")?.innerText || "").trim() } : null;
    }).catch(() => null),
    (v) => Boolean(v && !v.disabled),
    { timeoutMs: 4_000, pollMs: 120, label: `${why}:clan-form-ready`, log: false },
  );
  if (!ready.ok) {
    const snap = await pollUntil(() => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="clanForm"]');
      const btn = p?.querySelector('.rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-notice-actions button');
      return { disabled: Boolean(btn?.disabled), reason: (p?.querySelector(".rn-pc-disabled-action-reason")?.innerText || "").trim(), name: p?.querySelector("input.rn-pc-text-input")?.value ?? "", tag: p?.querySelectorAll("input.rn-pc-text-input")?.[1]?.value ?? "" };
    }).catch(() => null), () => true, { timeoutMs: 200, pollMs: 50, log: false });
    return { ok: false, reason: `clan-form-primary-disabled:${snap.value?.reason || "unknown"}`, identity: who, form: snap.value, ready: ready.value };
  }
  const before = await readGangState(page);
  await page.locator('#ui .panel[data-panel="clanForm"] .rn-pc-notice-actions [data-rn-component="action-button"], #ui .panel[data-panel="clanForm"] .rn-pc-notice-actions button').first().click({ timeout: 3_000 }).catch(() => undefined);
  const created = await pollUntil(
    () => readGangState(page),
    (s) => Boolean(s?.clan && s.clan.id),
    { timeoutMs: 15_000, pollMs: 250, label: `${why}:gang-created` },
  );
  const after = created.value ?? await readGangState(page);
  const ok = Boolean(created.ok && after?.clan?.id);
  if (summary?.observed) summary.observed.createdGang = { ok, identity: who, clanId: after?.clan?.id ?? null, name: after?.clan?.name ?? null, tag: after?.clan?.tag ?? null, memberCount: after?.clan?.memberCount ?? null };
  if (summary?.cleanup && ok) summary.cleanup.createdGang = { id: after.clan.id, name: after.clan.name, tag: after.clan.tag, note: "产品路径新建帮派，不可 GM 删除（shared realm 残留，收尾记录）" };
  return { ok, created: ok, identity: who, before, after, reason: ok ? null : "clan-not-created-after-submit" };
}

/** 确保玩家在帮派内（已有帮派直接使用；否则产品 UI 建帮：确保开户+存款≥5500 → gate → 创建）。 */
export async function ensureGang(page, { summary = null, why = "ROW-293", identity = null } = {}) {
  let state = await readGangState(page);
  if (!state) return { ok: false, reason: "gang-state-unreadable", state: null };
  if (state.clan?.id) return { ok: true, created: false, state, clan: state.clan };
  const bank = await ensureBankDeposit(page, { minBank: 6_000, summary, why });
  if (!bank.ok) return { ok: false, reason: `bank:${bank.reason ?? "unknown"}`, state: bank.state ?? await readGangState(page) };
  let opened = await openGangPanel(page);
  if (!opened.ok) return { ok: false, reason: `panel:${opened.reason ?? "unknown"}`, state };
  let panel = opened.panel ?? await readGangPanel(page);
  if (panel.mode === "syncing") {
    const synced = await pollUntil(() => readGangPanel(page), (s) => Boolean(s && (s.mode === "gate" || s.mode === "main")), { timeoutMs: 8_000, pollMs: 200, label: `${why}:gang-sync` });
    panel = synced.value ?? await readGangPanel(page);
  }
  if (panel.mode === "main") {
    const st2 = await readGangState(page);
    return { ok: Boolean(st2?.clan?.id), created: false, state: st2, clan: st2?.clan ?? null, reason: st2?.clan?.id ? null : "main-without-clan-state" };
  }
  if (panel.mode !== "gate") return { ok: false, reason: `panel-mode:${panel.mode}`, state };
  let created = await createGangViaUi(page, { summary, why, identity });
  if (!created.ok && /disabled/.test(String(created.reason)) && /存款|开户|银行|操作完成/.test(String(created.reason))) {
    // 面板文案可能滞后：再确保一次银行存款后重试
    const again = await ensureBankDeposit(page, { minBank: 6_000, summary, why });
    if (again.ok) {
      const reOpened = await openGangPanel(page);
      if (reOpened.ok && reOpened.panel?.mode === "gate") created = await createGangViaUi(page, { summary, why, identity });
    }
  }
  if (!created.ok) {
    const gateReason = panel.gate?.createReason || panel.gate?.createDisabled ? panel.gate?.createReason : "";
    return { ok: false, reason: `${created.reason ?? "create-failed"}${gateReason ? `（${gateReason}）` : ""}`, state: await readGangState(page), panel: await readGangPanel(page) };
  }
  const after = await pollUntil(() => readGangPanel(page), (s) => Boolean(s && s.open && s.mode === "main"), { timeoutMs: 6_000, pollMs: 200, label: `${why}:gang-main` });
  return { ok: true, created: true, state: created.after, clan: created.after?.clan ?? null, panel: after.value ?? await readGangPanel(page), identity: created.identity };
}

/** 切到指定页签（home/conflicts/businesses/members），等 activeTab 与 pane 可见。 */
export async function openGangTab(page, tab, { timeoutMs = 5_000 } = {}) {
  const panel = await readGangPanel(page);
  if (!panel?.open) return { ok: false, reason: "gang-panel-not-open", panel };
  if (panel.mode !== "main") return { ok: false, reason: `panel-mode:${panel.mode}`, panel };
  if (panel.activeTab === tab) return { ok: true, panel };
  const tabBtn = page.locator(`#ui .panel[data-panel="gang"] .rn-pc-gv-tabs-wrap button.rn-pc-tab[data-tab="${tab}"]`).first();
  if (!(await tabBtn.count().catch(() => 0))) return { ok: false, reason: `tab-missing:${tab}`, panel };
  await tabBtn.click({ timeout: 3_000 }).catch(() => undefined);
  const switched = await pollUntil(() => readGangPanel(page), (s) => Boolean(s?.open && s.activeTab === tab), { timeoutMs, pollMs: 150, label: `gang:tab:${tab}` });
  return { ok: switched.ok, panel: switched.value ?? await readGangPanel(page), reason: switched.ok ? null : "tab-not-switched" };
}

/** 在帮派首页点「转入账户」并完成一次帮库存款（金额=当前银行存款，真实 UI；返回前后状态与差值）。 */
export async function depositToGangViaUi(page, { summary = null, why = "ROW-293" } = {}) {
  let openTab = await openGangTab(page, "home");
  if (!openTab.ok) {
    const panel = await openGangPanel(page);
    if (panel.ok) openTab = await openGangTab(page, "home");
    if (!openTab.ok) return { ok: false, reason: `home-tab:${openTab.reason ?? "unknown"}` };
  }
  const beforePanel = await readGangPanel(page);
  if (beforePanel?.home?.depositDisabled) return { ok: false, reason: `deposit-disabled:${beforePanel.home.depositReason || "unknown"}`, beforePanel, before: await readGangState(page) };
  const before = await readGangState(page);
  const depositBtn = page.locator('#ui .panel[data-panel="gang"] button[data-gang-action="deposit"]').first();
  if (!(await depositBtn.count().catch(() => 0)) || await depositBtn.isDisabled().catch(() => true)) {
    return { ok: false, reason: "deposit-button-disabled", beforePanel, before };
  }
  await depositBtn.click({ timeout: 3_000 }).catch(() => undefined);
  const dialogOpen = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="clanDeposit"]');
      if (!p) return null;
      const r = p.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return null;
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const input = p.querySelector("input[data-amount-input]");
      const out = p.querySelector(".rn-pc-amount-readout, output");
      const btn = p.querySelector('.rn-pc-notice-actions [data-rn-component="action-button"], .rn-pc-notice-actions button');
      const nums = (s) => { const m = String(s || "").replace(/[,$\s，]/g, "").match(/\d+/g); return m ? Number(m.join("")) : NaN; };
      const inputVisible = Boolean(input && !input.hidden && input.getBoundingClientRect().width > 1);
      const amount = inputVisible ? nums(input.value) : (Number.isFinite(nums(out?.textContent)) ? nums(out?.textContent) : NaN);
      return { open: true, amount, amountRaw: inputVisible ? input.value : tx(out), primaryText: tx(btn), primaryDisabled: Boolean(btn?.disabled), text: tx(p).slice(0, 260) };
    }).catch(() => null),
    (d) => Boolean(d && d.open),
    { timeoutMs: 4_000, pollMs: 120, label: `${why}:clan-deposit-dialog` },
  );
  if (!dialogOpen.ok) return { ok: false, reason: "clan-deposit-dialog-not-open", before, beforePanel };
  const dialog = dialogOpen.value;
  if (dialog.primaryDisabled) return { ok: false, reason: "deposit-primary-disabled", dialog, before, beforePanel };
  const expectedAmount = Number.isFinite(dialog.amount) && dialog.amount > 0 ? dialog.amount : Number(dialog.primaryText.replace(/[^\d]/g, "")) || (before?.wallet?.bank ?? 0);
  await page.locator('#ui .panel[data-panel="clanDeposit"] .rn-pc-notice-actions [data-rn-component="action-button"], #ui .panel[data-panel="clanDeposit"] .rn-pc-notice-actions button').first().click({ timeout: 3_000 }).catch(() => undefined);
  // 轮询产品状态：帮派金库增加 amount 且银行减少 amount（联机投影刷新）
  const waited = await pollUntil(
    () => readGangState(page),
    (s) => Boolean(s && (s.clan?.bank ?? 0) >= (before.clan?.bank ?? 0) + expectedAmount && (s.wallet?.bank ?? 0) <= (before.wallet?.bank ?? 0) - expectedAmount),
    { timeoutMs: 12_000, pollMs: 250, label: `${why}:gang-deposit-settle` },
  );
  const after = waited.value ?? await readGangState(page);
  const dialogClosed = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="clanDeposit"]');
      if (!p) return false;
      const r = p.getBoundingClientRect();
      return r.width <= 2 || r.height <= 2;
    }).catch(() => false),
    (v) => v === true,
    { timeoutMs: 4_000, pollMs: 150, label: `${why}:gang-deposit-close`, log: false },
  );
  const deltaGang = (after?.clan?.bank ?? 0) - (before?.clan?.bank ?? 0);
  const deltaBank = (after?.wallet?.bank ?? 0) - (before?.wallet?.bank ?? 0);
  const ok = waited.ok && deltaGang === expectedAmount && deltaBank === -expectedAmount;
  if (summary?.observed) summary.observed.deposit = { dialog, expectedAmount, deltaGang, deltaBank, dialogClosed: dialogClosed.ok, ok };
  return { ok, before, after, dialog, expectedAmount, deltaGang, deltaBank, dialogClosed: dialogClosed.ok, reason: ok ? null : "deposit-delta-mismatch" };
}

/** 在帮派「生意控制」页展开竞标申请并读取全部目标行。 */
export async function readGangBusinessRows(page) {
  let tab = await openGangTab(page, "businesses");
  if (!tab.ok) return { ok: false, reason: `biz-tab:${tab.reason ?? "unknown"}`, panel: tab.panel ?? null };
  let panel = tab.panel ?? await readGangPanel(page);
  if (!panel?.businesses?.catalogOpen) {
    const summary = page.locator('#ui .panel[data-panel="gang"] details.rn-pc-gv-biz-catalog summary').first();
    if (await summary.count().catch(() => 0)) {
      await summary.click({ timeout: 3_000 }).catch(() => undefined);
      const opened = await pollUntil(() => readGangPanel(page), (s) => Boolean(s?.businesses?.catalogOpen), { timeoutMs: 3_000, pollMs: 120, label: "gang:biz-catalog-open", log: false });
      panel = opened.value ?? await readGangPanel(page);
    }
  }
  return { ok: Boolean(panel?.businesses), panel, rows: panel?.businesses?.rows ?? [] };
}

/** 在「生意控制」页点击指定目标行的「查看」，等 districtLord / merchantBid 面板打开（真实 UI）。 */
export async function openTargetPanelViaBusinessRow(page, targetId, { timeoutMs = 6_000 } = {}) {
  // 确保帮派面板在生意页且目标行存在
  let biz = await readGangBusinessRows(page);
  if (!biz.ok) return { ok: false, reason: biz.reason, panel: null };
  let row = biz.rows.find((r) => r.id === targetId);
  if (!row) {
    // 重新打开帮派面板再尝试一次（可能上一面板被覆盖）
    const p = await openGangPanel(page);
    if (p.ok) {
      biz = await readGangBusinessRows(page);
      row = biz.rows?.find((r) => r.id === targetId);
    }
  }
  if (!row) return { ok: false, reason: `row-missing:${targetId}`, rows: biz.rows?.map((r) => r.id) ?? [] };
  const rowLoc = page.locator(`#ui .panel[data-panel="gang"] article.rn-pc-gv-biz-row[data-target-id="${targetId}"]`).first();
  const btn = rowLoc.locator('[data-rn-component="action-button"], button').first();
  if (!(await btn.count().catch(() => 0)) || await btn.isDisabled().catch(() => true)) {
    return { ok: false, reason: "view-button-disabled", row };
  }
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const opened = await pollUntil(
    () => readBidPanel(page),
    (s) => Boolean(s && s.open),
    { timeoutMs, pollMs: 150, label: `target:open:${targetId}` },
  );
  return { ok: opened.ok, reason: opened.ok ? null : "target-panel-not-open", panel: opened.value ?? await readBidPanel(page) };
}

/** 读取 districtLord / merchantBid 竞标面板（checks/rows/blocked/CTA 与输入）状态。 */
export async function readBidPanel(page) {
  return page.evaluate(() => {
    const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) return false;
      if (el.hidden) return false;
      const cs = getComputedStyle(el);
      return cs.display !== "none" && cs.visibility !== "hidden";
    };
    const names = ["districtLord", "merchantBid"];
    const name = names.find((n) => visible(document.querySelector(`#ui .panel[data-panel="${n}"]`)) || document.querySelector(`#ui .panel[data-panel="${n}"]`));
    const panel = name ? document.querySelector('#ui .panel[data-panel="' + name + '"]') : null;
    if (!panel) return { open: false };
    const card = panel.querySelector('[data-rn-component="realm-bid-card"]');
    const lordView = panel.querySelector('[data-rn-component="district-lord-view"]');
    const rows = card ? [...card.querySelectorAll(".rn-pc-rbc-kv")].map((el) => ({
      k: tx(el.querySelector(".rn-pc-rbc-k")), v: tx(el.querySelector(".rn-pc-rbc-v")),
    })) : [];
    const checks = lordView ? [...lordView.querySelectorAll(".rn-pc-dl-cond")].map((el) => ({ ok: el.dataset.ok === "true", text: tx(el) })) : [];
    const controls = card?.querySelector(".rn-pc-rbc-controls") ?? null;
    const submitRow = card?.querySelector(".rn-pc-rbc-submit-row") ?? null;
    const submitBtn = submitRow ? [...submitRow.children].map((c) => c.matches?.('[data-rn-component="action-button"], button') ? c : c.querySelector?.('[data-rn-component="action-button"], button')).find(Boolean) : null;
    const withdrawWrap = card?.querySelector(".rn-pc-rbc-withdraw") ?? null;
    const withdrawBtn = withdrawWrap?.querySelector('[data-rn-component="action-button"], button') ?? null;
    const presets = [...(card?.querySelectorAll(".rn-pc-rbc-presets [data-rn-component='action-button'], .rn-pc-rbc-presets button") ?? [])].map((b) => ({ text: tx(b), disabled: Boolean(b.disabled) }));
    const input = card?.querySelector(".rn-pc-rbc-input input, .rn-pc-rbc-input .rn-pc-amount-input") ?? null;
    return {
      open: true,
      panelName: name,
      title: tx(card?.querySelector(".rn-pc-rbc-title")) || tx(panel.querySelector(".rn-pc-dl-name")),
      districtName: tx(panel.querySelector(".rn-pc-dl-name")),
      ownerText: tx(panel.querySelector(".rn-pc-dl-owner-v")),
      rows,
      checks,
      blockedNote: tx(card?.querySelector(".rn-pc-rbc-note")),
      controlsVisible: visible(controls),
      submitText: tx(submitBtn),
      submitVisible: visible(submitBtn),
      submitDisabled: Boolean(submitBtn?.disabled),
      withdrawText: tx(withdrawBtn),
      withdrawVisible: visible(withdrawWrap),
      withdrawDisabled: Boolean(withdrawBtn?.disabled),
      presets,
      inputValue: input ? String(input.value ?? "") : null,
      text: tx(panel).slice(0, 600),
    };
  }).catch(() => null);
}

/** 在已打开的竞标面板点击主提交按钮（竞标/追加出价）→ 确认弹窗 → 等冻结变化（真实 UI 路径）。 */
export async function clickBidSubmitAndConfirm(page, { expectAmount = null, timeoutMs = 8_000 } = {}) {
  const panel = await readBidPanel(page);
  if (!panel?.open) return { ok: false, reason: "bid-panel-not-open", panel };
  if (panel.submitDisabled || !panel.submitVisible) return { ok: false, reason: `submit-disabled:${panel.blockedNote || panel.text.slice(0, 60)}`, panel };
  const before = await readGangState(page);
  await page.locator('#ui .panel[data-panel="districtLord"] .rn-pc-rbc-submit-row [data-rn-component="action-button"], #ui .panel[data-panel="districtLord"] .rn-pc-rbc-submit-row button, #ui .panel[data-panel="merchantBid"] .rn-pc-rbc-submit-row [data-rn-component="action-button"], #ui .panel[data-panel="merchantBid"] .rn-pc-rbc-submit-row button').first().click({ timeout: 3_000 }).catch(() => undefined);
  const dialog = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="confirmDialog"]');
      if (!p) return null;
      const r = p.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return null;
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const btn = p.querySelector('[data-role="confirm"]');
      return { title: tx(p.querySelector(".rn-pc-confirm-title, h2, .rn-pc-notice-title")), body: tx(p), confirmText: tx(btn), hasConfirm: Boolean(btn) };
    }).catch(() => null),
    (d) => Boolean(d && d.hasConfirm),
    { timeoutMs: 4_000, pollMs: 120, label: "bid:confirm-dialog" },
  );
  if (!dialog.ok) return { ok: false, reason: "confirm-dialog-not-open", before, panel };
  await page.locator('#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]').first().click({ timeout: 3_000 }).catch(() => undefined);
  const amount = expectAmount ?? (Number(String(panel.inputValue ?? "").replace(/[^\d]/g, "")) || 0);
  const settled = await pollUntil(
    () => readGangState(page),
    (s) => Boolean(s && ((s.clan?.frozen ?? 0) > (before?.clan?.frozen ?? 0) || myBidsLite(s).length > myBidsLite(before).length)),
    { timeoutMs, pollMs: 250, label: "bid:settle" },
  );
  function myBidsLite(s) {
    const out = [];
    for (const [target, list] of Object.entries(s?.stateBids ?? {})) for (const b of list ?? []) if (b.gangId === s.clanId && Number(b.amount) > 0) out.push({ target, amount: Number(b.amount) });
    for (const r of s?.contests ?? []) {
      const raw = r.bids?.[s.clanId];
      const amt = Number(typeof raw === "object" && raw ? raw.amount : raw ?? 0);
      if (amt > 0 && !out.some((o) => o.target === r.target)) out.push({ target: r.target, amount: amt, roundId: r.id, status: r.status });
    }
    return out;
  }
  const after = settled.value ?? await readGangState(page);
  return { ok: settled.ok, before, after, dialog: dialog.value, amount, reason: settled.ok ? null : "frozen-not-changed-after-confirm" };
}

/** 在已打开的竞标面板点击「撤回出价」→ 确认弹窗 → 等冻结/出价回落（真实 UI 路径）。 */
export async function clickWithdrawAndConfirm(page, { targetId = null, timeoutMs = 8_000 } = {}) {
  const panel = await readBidPanel(page);
  if (!panel?.open) return { ok: false, reason: "bid-panel-not-open", panel };
  if (!panel.withdrawVisible || panel.withdrawDisabled) return { ok: false, reason: `withdraw-disabled:${panel.blockedNote || "unknown"}`, panel };
  const before = await readGangState(page);
  const beforeBid = myBidsOf(before).find((b) => !targetId || b.target === targetId) ?? null;
  await page.locator('#ui .panel[data-panel="districtLord"] .rn-pc-rbc-withdraw [data-rn-component="action-button"], #ui .panel[data-panel="districtLord"] .rn-pc-rbc-withdraw button, #ui .panel[data-panel="merchantBid"] .rn-pc-rbc-withdraw [data-rn-component="action-button"], #ui .panel[data-panel="merchantBid"] .rn-pc-rbc-withdraw button').first().click({ timeout: 3_000 }).catch(() => undefined);
  const dialog = await pollUntil(
    () => page.evaluate(() => {
      const p = document.querySelector('#ui .panel[data-panel="confirmDialog"]');
      if (!p) return null;
      const r = p.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) return null;
      const tx = (n) => (n?.innerText || n?.textContent || "").replace(/\s+/g, " ").trim();
      const btn = p.querySelector('[data-role="confirm"]');
      return { body: tx(p), confirmText: tx(btn), hasConfirm: Boolean(btn) };
    }).catch(() => null),
    (d) => Boolean(d && d.hasConfirm),
    { timeoutMs: 4_000, pollMs: 120, label: "bid:withdraw-confirm-dialog" },
  );
  if (!dialog.ok) return { ok: false, reason: "confirm-dialog-not-open", before, beforeBid, panel };
  await page.locator('#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]').first().click({ timeout: 3_000 }).catch(() => undefined);
  const heldTarget = targetId ?? beforeBid?.target ?? null;
  const settled = await pollUntil(
    () => readGangState(page),
    (s) => {
      if (!s) return false;
      const still = myBidsOf(s).some((b) => b.target === heldTarget);
      const frozenDown = (s.clan?.frozen ?? 0) < (before?.clan?.frozen ?? 0) || (s.realmFrozen ?? 0) < (before?.realmFrozen ?? 0);
      return !still && frozenDown;
    },
    { timeoutMs, pollMs: 250, label: "bid:withdraw-settle" },
  );
  const after = settled.value ?? await readGangState(page);
  return { ok: settled.ok, before, beforeBid, after, dialog: dialog.value, targetId: heldTarget, reason: settled.ok ? null : "frozen-not-refunded-after-withdraw" };
}

/** 尝试通过产品命令发起竞标（只读回执，不修改状态除非产品接受）；记录前后状态与差异。 */
export async function attemptBidCommand(page, kind, targetId, amount) {
  const before = await readGangState(page);
  const cmd = kind === "merchant" ? "gangs.placeBid" : "gangs.placeDistrictBid";
  const args = kind === "merchant" ? { businessId: targetId, amount } : { districtId: targetId, amount };
  const res = await page.evaluate(({ c, a }) => {
    try {
      const g = window.__game?.link?.g ?? window.__game;
      const ret = g?.act(c, a);
      return { ok: ret === null || ret === undefined, ret: ret ?? null };
    } catch (e) {
      return { ok: false, ret: null, error: String(e?.message ?? e) };
    }
  }, { c: cmd, a: args }).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e) }));
  const baseBids = myBidsOf(before).length;
  const accepted = res.ok === true;
  let after = await readGangState(page);
  if (accepted) {
    const waited = await pollUntil(
      () => readGangState(page),
      (s) => Boolean(s && ((s.clan?.frozen ?? 0) > (before?.clan?.frozen ?? 0) || myBidsOf(s).length > baseBids)),
      { timeoutMs: 6_000, pollMs: 250, label: `bid:attempt:${targetId}`, log: false },
    ).catch(() => ({ ok: false, value: null }));
    after = waited.value ?? await readGangState(page);
  } else {
    await page.waitForTimeout(350);
    after = await readGangState(page);
  }
  return { cmd, args, targetId, kind, amount, ret: res.ret ?? null, error: res.error ?? null, accepted, before, after };
}

/** 只读 admin 帮战列表（用于核对是否存在包含本账号的可用预约；权限不足只记录）。 */
export async function readAdminBattleList(realmId, epoch) {
  if (!realmId) return { ok: false, error: "realm-missing" };
  const res = await adminCall("clan.battle.list", { realm_id: String(realmId), cycle_epoch: Number(epoch) || 0 }, { op: false }).catch((e) => ({ ok: false, status: 0, data: null, error: String(e?.message ?? e) }));
  return { ok: res.ok === true, status: res.status ?? 0, data: res.data ?? null, error: res.error ?? null };
}

export { readGangPanel as readGangView };
