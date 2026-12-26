/**
 * g4-dev-g4-04：ROW-294（RN-1127-0497/0498）竞标权限/时段边界 + 登记聚落讨债车领取湾区控制税原子能力。
 * 复用 g4-dev-g4-03 的帮派状态/竞标窗口/命令尝试；复用 g4-dev-g4-01 的据点面板交互基建。
 *
 * 产品锚点（只读产品源码 D:/codes/redname @ e33eb722bb）：
 *   - 竞标权限/时段：ui-shared/districtBid.ts（districtBidEligibility：权限/成员/扩张/资金/时段 checks；
 *     `allowed(meInGang,"bid")` 仅 leader/officer）；core/systems/gangs/bidding.ts:17-55（placeBid/placeDistrictBid：
 *     「当前不在竞标时段」「只有首领和干部可以竞标」「至少需要三名成员」「低于最低竞标金额」）；
 *     core/systems/gangs/territory.ts:24-28（inBidWindow hour%4<2.5；区域 hour<9）；core/realm.ts:255-275（联机窗口）。
 *   - 控制税/讨债车：core/systems/gangs/treasury.ts:16-70（depositGang / gangCashDue / claimGangCash：
 *     需 `allowed(meInGang,"account")`、在 `settlement:<登记聚落>`、近 taxvan、payoutSettlement===当前聚落，
 *     领取后 spawnCashPiles 在税桌生成现金堆，附近任何人可拾取）；ui/panels/pyramidSettlement.ts:97-170
 *     （buildProtectorTabSpec：「控制税」页签、组织登记地点/待领行、「桌前领取 $X」CTA、disabledReason
 *     「须在帮派登记的聚落领取」「需站在讨债车旁领取」；sharedEstates 走 backend.economy.claimClanDesk→scene.desk kind=clan）；
 *     core/locations/settlement.ts:61-65（taxvan 544.4/575）、settlementDesk.ts（taxVan 3.2m、taxTable 车东侧 +1.2/+1.6）；
 *     ui-components/web/settlement/settlement-dossier-view/taxSection.ts（tabs `button.rn-pc-sdv-tab[data-tab-id]`、
 *     `.rn-pc-sdv-kv[data-row]`、`.rn-pc-sdv-pool`、`.rn-pc-sdv-cta`、`.rn-pc-sdv-cta-reason`、`.rn-pc-sdv-warn/.rn-pc-sdv-note`）。
 *   - 现金堆：core/systems/drops.ts:88-117（spawnCashPiles→loc.addInter kind=drop data.cash.n/data.pile，receipt=id）。
 */
import { pollUntil } from "./poll.mjs";
import { enterScene } from "./scene.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { actInteraction, readInteraction } from "./ui-bridge.mjs";
import {
  readGangState, computeBidWindows, attemptBidCommand, myBidsOf, closeGangPanels,
} from "./g4-dev-g4-03.mjs";

export { readGangState, computeBidWindows, attemptBidCommand, myBidsOf, closeGangPanels };

/** 从窗口表里挑选一个当前关闭的目标（优先区域，便于验证「当前不在竞标时段/本轮已关闭」）。 */
export function pickClosedTarget(state, windows) {
  if (!state || !windows) return null;
  const entries = Object.entries(windows).filter(([, w]) => w && w.open === false);
  if (!entries.length) return null;
  entries.sort((a, b) => (a[1].kind === b[1].kind ? 0 : a[1].kind === "sector" ? -1 : 1));
  const [id, w] = entries[0];
  const t = state.targets?.[id] ?? null;
  const district = state.districts?.find((d) => d.id === id) ?? null;
  const tier = Number(t?.tier ?? 1);
  const districtMin = { 1: 200000, 2: 300000, 3: 500000 }[Number(district?.level ?? tier)] ?? 0;
  const merchantMin = [0, 50000, 100000, 200000][Math.min(3, Math.max(1, tier))] ?? 0;
  const minimum = Number(t?.minimum ?? (w.kind === "merchant" ? merchantMin : districtMin)) || districtMin || merchantMin || 200000;
  return { id, kind: w.kind, blocked: w.blocked, minimum, roundId: w.roundId, tier, level: district?.level ?? null };
}

/** 尝试对指定目标发起一次最低价竞标并核对未误扣（用于 0497 权限/时段边界）。 */
export async function probeBidBoundary(page, target, amount) {
  const res = await attemptBidCommand(page, target.kind === "merchant" ? "merchant" : "district", target.id, amount);
  const before = res.before;
  const after = res.after;
  const unchanged = [];
  if (!before || !after) unchanged.push("state-unreadable");
  else {
    if ((before.clan?.bank ?? 0) !== (after.clan?.bank ?? 0)) unchanged.push(`bank:${before.clan?.bank}->${after.clan?.bank}`);
    if ((before.clan?.frozen ?? 0) !== (after.clan?.frozen ?? 0)) unchanged.push(`frozen:${before.clan?.frozen}->${after.clan?.frozen}`);
    if ((before.realmFrozen ?? 0) !== (after.realmFrozen ?? 0)) unchanged.push(`realmFrozen:${before.realmFrozen}->${after.realmFrozen}`);
    if (myBidsOf(after).length !== myBidsOf(before).length) unchanged.push(`bids:${myBidsOf(before).length}->${myBidsOf(after).length}`);
  }
  return { ...res, unchanged };
}

/** 读当前场景中的讨债车/现金堆/帮派控制税相关状态（只读）。 */
export async function readTaxScene(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const v = g?.realm ?? null;
    if (!g || !l) return null;
    const inter = [...(l.inter ?? [])];
    const taxvan = inter.find((it) => it?.kind === "taxvan")
      ?? inter.find((it) => it?.kind === "settlementoffice") ?? null;
    const drops = inter.filter((it) => it?.kind === "drop" && it?.data?.pile).map((it) => ({
      id: it.id, x: Number(it.x), z: Number(it.z), cash: Number(it.data?.cash?.n ?? 0),
      label: it.label ?? it.data?.from ?? "", receipt: it.data?.payoutReceipt ?? null,
    }));
    const state = g.s?.sys?.gangs ?? { gangs: [], bids: {} };
    let clanId = "";
    try { clanId = String(g.backend?.clan?.myClanId?.() ?? ""); } catch { clanId = ""; }
    if (!clanId) clanId = String(v?.clan ?? "");
    const mine = state.gangs.find((c) => c.id === clanId) ?? state.gangs.find((c) => (c.members ?? []).some((m) => m.id === "player")) ?? null;
    const me = (mine?.members ?? []).find((m) => m.id === "player") ?? null;
    const allowedAccount = Boolean(me && (me.rank === "leader" || me.rank === "officer" || me.permissions?.account));
    const player = l.player ? { x: Number(l.player.x), y: Number(l.player.y), z: Number(l.player.z) } : null;
    const nearVan = Boolean(taxvan && player && Math.hypot(player.x - taxvan.x, player.z - taxvan.z) <= Number(taxvan.radius ?? 3.2));
    return {
      locId: l.def?.id ?? null, locKind: l.def?.kind ?? null, locName: l.def?.name ?? null,
      player,
      taxvan: taxvan ? { id: taxvan.id, kind: taxvan.kind, x: Number(taxvan.x), z: Number(taxvan.z), radius: Number(taxvan.radius ?? 3.2) } : null,
      nearVan,
      drops,
      pileSum: drops.reduce((n, d) => n + d.cash, 0),
      clan: mine ? {
        id: mine.id, name: mine.name ?? "", bank: Number(mine.bank ?? 0), frozen: Number(mine.frozen ?? 0),
        pending: Number(mine.pending ?? 0), payoutSettlement: mine.payoutSettlement ?? null,
        deskId: mine.deskId ?? null, payoutRevision: Number(mine.payoutRevision ?? 0),
        memberCount: (mine.members ?? []).length,
      } : null,
      me: me ? { rank: me.rank, allowedAccount } : null,
      districts: (g.s?.sys?.world?.districts ?? []).map((d) => ({ id: d.id, taxPool: Number(d.taxPool ?? 0), gangId: d.gangId ?? null })),
      settlements: g.s?.sys?.world?.settlements?.map?.((s) => ({ id: s.id, name: s.name ?? s.id })) ?? [],
    };
  }).catch(() => null);
}

/** 站在讨债车旁并打开据点面板（taxvan prompt「收税」→ settlement 面板）。 */
export async function openTaxvanPanel(page, { timeoutMs = 8_000 } = {}) {
  const target = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const list = [...(g?.loc?.inter ?? [])];
    const it = list.find((x) => x?.kind === "taxvan") ?? list.find((x) => x?.kind === "settlementoffice");
    return it ? { id: it.id, kind: it.kind, x: Number(it.x), z: Number(it.z), y: Number(it.yOffset ?? it.y ?? 0), radius: Number(it.radius ?? 3.2), data: it.data ?? {}, label: it.label ?? "讨债车" } : null;
  }).catch(() => null);
  if (!target) return { ok: false, reason: "taxvan-not-found" };
  const stand = await prepareCityLootStand(page, { ...target, y: Number(target.y) || 0 }, { distance: Math.min(1.6, Math.max(0.9, target.radius - 1.4)), timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target, stand };
  const menu = await readInteraction(page, target.id).catch(() => null);
  const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? null;
  const act = await actInteraction(page, target.id, opt?.id ?? "use").catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  const opened = await pollUntil(
    () => readSettlementTaxPanel(page),
    (s) => Boolean(s && s.open),
    { timeoutMs: 5_000, pollMs: 150, label: "tax:settlement-panel" },
  );
  return { ok: opened.ok && act?.ok !== false, target, stand, menu, act, panel: opened.value ?? await readSettlementTaxPanel(page), reason: opened.ok ? null : "settlement-panel-not-open" };
}

/** 读 settlement 面板税务页签状态（概览行/tabs/CTA/原因/警告/备注）。 */
export async function readSettlementTaxPanel(page) {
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
    const panel = document.querySelector('#ui .panel[data-panel="settlement"]');
    if (!panel) return { open: false };
    const view = panel.querySelector('[data-rn-component="settlement-dossier-view"]') ?? panel;
    const tax = view.querySelector(".rn-pc-sdv-tax");
    const tabs = [...view.querySelectorAll("button.rn-pc-sdv-tab")].map((b) => ({
      id: b.dataset.tabId ?? "", label: tx(b), selected: b.getAttribute("aria-selected") === "true", disabled: Boolean(b.disabled),
    }));
    const rows = [...view.querySelectorAll(".rn-pc-sdv-tax .rn-pc-sdv-kv")].map((el) => ({
      id: el.dataset.row ?? "", k: tx(el.querySelector(".rn-pc-sdv-kv-k")), v: tx(el.querySelector(".rn-pc-sdv-kv-v")),
    }));
    const cta = view.querySelector(".rn-pc-sdv-cta");
    const reason = view.querySelector(".rn-pc-sdv-cta-reason");
    const secBtn = view.querySelector(".rn-pc-sdv-sec-btn");
    return {
      open: visible(panel),
      mode: view.dataset?.mode ?? null,
      title: tx(view.querySelector(".rn-pc-sdv-title")),
      tabs,
      activeTab: tabs.find((t) => t.selected)?.id ?? null,
      summaryTitle: tx(view.querySelector(".rn-pc-sdv-summary-title")),
      summaryRows: [...view.querySelectorAll(".rn-pc-sdv-summary .rn-pc-sdv-kv")].map((el) => ({ k: tx(el.querySelector(".rn-pc-sdv-kv-k")), v: tx(el.querySelector(".rn-pc-sdv-kv-v")) })),
      rows,
      poolLabel: tx(view.querySelector(".rn-pc-sdv-pool-lbl")),
      poolValue: tx(view.querySelector(".rn-pc-sdv-pool-val")),
      poolVisible: visible(view.querySelector(".rn-pc-sdv-pool")),
      ctaText: tx(cta), ctaVisible: visible(cta), ctaDisabled: Boolean(cta?.disabled),
      ctaReason: visible(reason) ? tx(reason) : "",
      secondaryText: tx(secBtn), secondaryVisible: visible(secBtn), secondaryDisabled: Boolean(secBtn?.disabled),
      warning: tx(view.querySelector(".rn-pc-sdv-warn")),
      note: tx(view.querySelector(".rn-pc-sdv-note")),
      taxVisible: visible(tax),
      text: tx(panel).slice(0, 600),
      confirmOpen: Boolean(document.querySelector('#ui .panel[data-panel="confirmDialog"]')),
    };
  }).catch(() => null);
}

/** 切换据点面板「土地税/控制税」页签。 */
export async function selectSettlementTaxTab(page, tabId, { timeoutMs = 4_000 } = {}) {
  const before = await readSettlementTaxPanel(page);
  if (!before?.open) return { ok: false, reason: "settlement-panel-not-open" };
  if (before.activeTab === tabId) return { ok: true, panel: before };
  const btn = page.locator(`#ui .panel[data-panel="settlement"] button.rn-pc-sdv-tab[data-tab-id="${tabId}"]`).first();
  if (!(await btn.count().catch(() => 0))) return { ok: false, reason: `tab-missing:${tabId}`, panel: before };
  await btn.click({ timeout: 3_000 }).catch(() => undefined);
  const switched = await pollUntil(() => readSettlementTaxPanel(page), (s) => Boolean(s?.open && s.activeTab === tabId), { timeoutMs, pollMs: 150, label: `settlement:tab:${tabId}` });
  return { ok: switched.ok, panel: switched.value ?? await readSettlementTaxPanel(page), reason: switched.ok ? null : "tab-not-switched" };
}

/** 在控制税页签点主 CTA（桌前领取）→ 确认弹窗 → 等现金堆生成/待领下降。 */
export async function clickClaimTaxAndConfirm(page, { expectDue = null, timeoutMs = 12_000 } = {}) {
  const panelBefore = await readSettlementTaxPanel(page);
  if (!panelBefore?.open) return { ok: false, reason: "settlement-panel-not-open", panelBefore };
  if (!panelBefore.ctaVisible) return { ok: false, reason: "claim-cta-missing", panelBefore };
  if (panelBefore.ctaDisabled || panelBefore.ctaReason) return { ok: false, reason: `claim-disabled:${panelBefore.ctaReason || "unknown"}`, panelBefore };
  const before = await readTaxScene(page);
  const cta = page.locator('#ui .panel[data-panel="settlement"] .rn-pc-sdv-cta').first();
  await cta.click({ timeout: 3_000 }).catch(() => undefined);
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
    { timeoutMs: 4_000, pollMs: 120, label: "tax:claim-confirm" },
  );
  if (!dialog.ok) return { ok: false, reason: "confirm-dialog-not-open", before, panelBefore };
  await page.locator('#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]').first().click({ timeout: 3_000 }).catch(() => undefined);
  const due = Number(expectDue ?? 0) || null;
  const settled = await pollUntil(
    () => readTaxScene(page),
    (s) => Boolean(s && (s.pileSum > (before?.pileSum ?? 0) || (due !== null && (s.clan?.pending ?? 0) <= Math.max(0, due - 1)))),
    { timeoutMs, pollMs: 300, label: "tax:claim-settle" },
  );
  const after = settled.value ?? await readTaxScene(page);
  const panelAfter = await readSettlementTaxPanel(page).catch(() => null);
  return { ok: settled.ok, before, after, dialog: dialog.value, panelBefore, panelAfter, reason: settled.ok ? null : "tax-claim-not-settled" };
}

export { enterScene };
