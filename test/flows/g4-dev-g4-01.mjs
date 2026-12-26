/**
 * g4-dev-g4-01：ROW-291（RN-1127-0435~0437）据点认领 / 地块租用原子能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 据点办公室：core/locations/settlement.ts:61 `inter("settlementoffice",555,575,...,{settlement:id})`；
 *     interactions 注册 ui/panels/pyramid.ts / core/systems/pyramid.ts:159 prompt「据点办公室」→ openPanel("settlement",{settlement})。
 *   - 据点购买：ui/panels/pyramidSettlement.ts:233-300 buildSettlementBuyOptions（无主据点且非讨债车旁 → mode=buy，
 *     primary「签契购入」打开 settlementName 面板；确定调用 purchaseNamedSettlement（ui-shared/settlementPurchase.ts:20-26
 *     → online sharedEstates 走 backend.economy.buySettlement / 旧路 g.act("pyramid.buySettlement")）；扣所属等级据点契
 *     （sharedSettlement.ts:67-94 claimSharedSettlement；pyramid.ts:58-77 buySettlement）。
 *   - 地块告示牌：settlement.ts:79 `inter("plotsign",...)`；core/systems/base/index.ts:363 prompt「土地规划」/「租用或搬迁地块」→
 *     openPanel("rent",{plot})；ui/panels/rentDossier.ts（`rent-dossier-view`：`.rn-pc-rent-cta` 主按钮、`.rn-pc-rent-title`、
 *     `.rn-pc-rent-verify-*`、`.rn-pc-rent-list-item[data-benefit-id]`、`.rn-pc-rent-badge`）；租地规则 core/systems/deeds.ts。
 *   - 共享据点：core/systems/base/sharedSettlement.ts:36-112（sharedRentOffer 错误「据点尚无主人」「地块已有租户」
 *     「州服地块已满」；rentSharedPlot 校验 plotsign 6m 内、支付方式 owner/cash/deed，扣契后写 claims.plots/plotId）。
 *   - 发契前置：gamesvr/room.ts:6136-6143 要求 2 张 2x2 契据能放进背包；现金堆每 25,000 占 1 格
 *     （core/inventory.ts:574,577-599），莱尼寄存上限 150,000（core/systems/economy/bank.ts:50-52,163-170）。
 *   - DOM：settlement dossier `data-rn-component="settlement-dossier-view"`（`data-mode=buy|name|tax`），主 CTA `.rn-pc-sdv-cta`，
 *     名称输入 `[data-panel="settlementName"] input`；rent `data-rn-component="rent-dossier-view"`。
 */
import { pollUntil } from "./poll.mjs";
import { gmRunCommand, reenterSceneForClaim } from "./gm.mjs";
import { enterScene } from "./scene.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { actInteraction, readInteraction } from "./ui-bridge.mjs";
import { ensureNearLenny } from "./g2-dev-g2-15.mjs";

/** 读世界据点/地块/契据与玩家拥有的据点（只读，兼容本地与联机投影）。 */
export async function readEstates(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const p = g?.p;
    if (!g || !p) return null;
    const w = g.s?.sys?.world ?? null;
    const districts = (w?.districts ?? []).map((d) => ({ id: d.id, name: d.name ?? d.id, level: Number(d.level ?? 1), gangId: d.gangId ?? null }));
    const levelOf = (districtId) => districts.find((d) => d.id === districtId)?.level ?? 1;
    const claims = g.s?.sys?.base?.claims ?? null;
    const settlements = (w?.settlements ?? []).map((s) => ({
      id: s.id, name: s.name ?? s.id, owner: s.owner ?? null, districtId: s.districtId,
      level: levelOf(s.districtId),
      plots: (s.plots ?? []).map((pl) => ({
        id: pl.id, tenant: pl.tenant ?? null,
        claimName: claims?.plots?.[pl.id]?.name ?? null,
      })),
    }));
    const home = p.onlineHomestead ?? {};
    const ownedFromHome = Array.isArray(home.ownedSettlements) ? [...home.ownedSettlements] : (home.owns ? ["st0"] : []);
    const owned = [...new Set([...ownedFromHome, ...settlements.filter((s) => s.owner === "player").map((s) => s.id)])];
    const slots = p.inv?.slots ?? [];
    const invCounts = {};
    for (const st of slots) if (st && st.id) invCounts[st.id] = (invCounts[st.id] ?? 0) + (Number(st.n) || 0);
    const plotId = home.plotId ?? w?.playerPlotId ?? null;
    return {
      locId: g.loc?.def?.id ?? null,
      locKind: g.loc?.def?.kind ?? null,
      playerPlotId: plotId,
      cash: Number(p.cash ?? 0),
      deposit: Number(p.deposit ?? 0),
      bankOpen: Boolean(p.bankOpen),
      invCounts,
      deedPlots: { 1: invCounts.deed_plot_1 ?? 0, 2: invCounts.deed_plot_2 ?? 0, 3: invCounts.deed_plot_3 ?? 0 },
      deedSettlements: { 1: invCounts.deed_settlement_1 ?? 0, 2: invCounts.deed_settlement_2 ?? 0, 3: invCounts.deed_settlement_3 ?? 0 },
      owned,
      settlements,
      districts,
      occupiedPlots: settlements.reduce((n, s) => n + s.plots.filter((pl) => pl.tenant || pl.claimName).length, 0),
      totalPlots: settlements.reduce((n, s) => n + s.plots.length, 0),
    };
  }).catch(() => null);
}

export function ownedSettlementOf(estates, wantLevel = null) {
  if (!estates) return null;
  for (const id of estates.owned) {
    const s = estates.settlements.find((x) => x.id === id);
    if (!s) continue;
    if (wantLevel !== null && s.level !== wantLevel) continue;
    return s;
  }
  return null;
}

export function emptyPlotOf(settlement, estates) {
  if (!settlement) return null;
  for (const pl of settlement.plots) {
    if (pl.tenant || pl.claimName) continue;
    if (estates.playerPlotId === pl.id) continue;
    return pl;
  }
  return null;
}

/** 只读背包占用/现金堆/现金空间（运行时产品状态，供腾位与日志用）。 */
async function readBagSpace(page) {
  return page.evaluate(() => {
    const p = window.__game?.link?.g?.p ?? window.__game?.p;
    if (!p) return null;
    const slots = p.inv?.slots ?? [];
    const items = [];
    let main = slots.length;
    for (let i = 0; i < slots.length; i += 1) {
      const st = slots[i];
      if (st && st.id) items.push({ id: st.id, n: st.n ?? 1, slot: i });
    }
    const cashLayout = Array.isArray(p.cashLayout) ? p.cashLayout : null;
    const cashStacks = cashLayout ? cashLayout.length : Math.ceil(Math.max(0, Number(p.cash) || 0) / 25_000);
    return { cash: Number(p.cash) || 0, cashStacks, cashLayout, slots: slots.length, main, items };
  }).catch(() => null);
}

/** 收钱时先保证背包能装回原额现金；返回还原结果与补记（不伪造成功）。 */
async function withdrawStashBestEffort(page, amount) {
  if (!(amount > 0)) return { ok: true, amount: 0, via: "none" };
  let last = null;
  for (let i = 0; i < 25; i += 1) {
    last = await page.evaluate((amt) => {
      const g = window.__game?.link?.g ?? window.__game;
      try {
        const ret = g?.act("economy.withdrawCash", { amount: amt });
        return { sent: true, ret: ret ?? null, error: null };
      } catch (e) {
        return { sent: false, ret: null, error: String(e?.message ?? e) };
      }
    }, amount).catch((e) => ({ sent: false, ret: null, error: String(e?.message ?? e) }));
    if (last?.sent && last.ret == null) break;
    await page.waitForTimeout(400);
  }
  const got = await pollUntil(
    () => readBagSpace(page),
    (s) => Boolean(s && s.cash >= amount - 1),
    { timeoutMs: 12_000, pollMs: 250, label: "deed:withdraw-stash", log: false },
  );
  return { ok: got.ok, via: last?.ret == null ? "command" : "retry-aware", amount, resp: last, space: got.value ?? await readBagSpace(page) };
}

/** 腾出背包格位（先就近莱尼把随身现金暂存到热钱寄存；产品命令，操作前后记录，发契签收后按原额取回）。 */
async function freeBagSpaceForDeed(page, needCells, { summary = null, why = "ROW-291" } = {}) {
  const before = await readBagSpace(page);
  if (!before) return { ok: false, reason: "bag-space-unreadable", before: null, freed: 0 };
  const near = await ensureNearLenny(page).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!near.ok) return { ok: false, reason: `near-lenny:${near.reason ?? "failed"}`, before, near, freed: 0 };
  const keepCash = 25_000;
  const reserveForCashBack = 4 * 25_000;
  const beforeStash = await page.evaluate(() => {
    const p = window.__game?.link?.g?.p ?? window.__game?.p;
    return p ? { stash: Number(p.lenny?.cash ?? 0), lennyDebt: Number(p.lennyDebt ?? 0), cash: Number(p.cash ?? 0) } : null;
  }).catch(() => null);
  const stashRoom = Math.max(0, 150_000 - Number(beforeStash?.stash ?? 0));
  const roomToFree = Math.min(stashRoom, Math.max(0, (Number(before.cash) || 0) - keepCash - reserveForCashBack));
  if (!(roomToFree > 0)) return { ok: false, reason: `cash-too-low:${before.cash}`, before, near, freed: 0 };
  const res = await page.evaluate((amt) => {
    const g = window.__game?.link?.g ?? window.__game;
    try { return { ok: true, ret: g?.act("economy.stashCash", { amount: amt }) ?? null }; }
    catch (e) { return { ok: false, ret: null, error: String(e?.message ?? e) }; }
  }, roomToFree).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e) }));
  const moved = await pollUntil(
    () => readBagSpace(page),
    (s) => Boolean(s && s.cash <= before.cash - roomToFree + 1_000),
    { timeoutMs: 14_000, pollMs: 250, label: "deed:stash-cash", log: false },
  );
  const after = moved.value ?? await readBagSpace(page);
  const freed = Math.max(0, (Number(after?.cashStacks ?? 0) < Number(before.cashStacks ?? 0)) ? (Number(before.cashStacks) - Number(after.cashStacks)) : 0);
  const beforeItems = before.items?.length ?? 0;
  const afterItems = after?.items?.length ?? beforeItems;
  if (summary?.gm) {
    summary.gm.push({
      action: `产品命令 economy.stashCash（就近莱尼暂存现金腾位，设 ${why}）`,
      ok: res?.ok === true && moved.ok,
      requested: roomToFree,
      beforeCash: before.cash,
      afterCash: after?.cash ?? null,
      cashStacksBefore: before.cashStacks,
      cashStacksAfter: after?.cashStacks ?? null,
      itemsBefore: beforeItems,
      itemsAfter: afterItems,
      freedCellsEstimate: freed,
      ret: res?.ret ?? null,
      error: res?.ok === false ? (res.error ?? res.ret) : (moved.ok ? null : "stash-not-applied"),
    });
  }
  return { ok: Boolean(after && (after.cash <= before.cash - roomToFree + 1_000)), reason: after ? null : "stash-not-applied", before, after, near, beforeStash, requested: roomToFree, freed, res, moved };
}

/** 确保背包有指定等级的据点契/地块契（GM base_deeds_N 仅 setup；记录 summary.gm）。 */
export async function ensureDeed(page, kind, level, { summary = null } = {}) {
  const key = kind === "settlement" ? "deedSettlements" : "deedPlots";
  let before = await readEstates(page);
  if (!before) return { ok: false, reason: "estates-unreadable" };
  if ((before[key]?.[level] ?? 0) > 0) return { ok: true, granted: false, before, after: before };
  const cmd = `base_deeds_${level}`;
  let space = null;
  let stashAmount = 0;
  let res = await gmRunCommand(page, cmd).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
  if (res?.ok !== true) {
    // 背包满/现金堆占格时先做可逆腾位再发契（GM base_deeds_N 一次要 2 张 2x2 契 = 8 格）。
    space = await freeBagSpaceForDeed(page, 8, { summary, why: `deed:${kind}:${level}` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    stashAmount = space?.ok ? Number(space.before?.cash ?? 0) - Number(space.after?.cash ?? 0) : 0;
    if (space?.ok && stashAmount > 0) {
      res = await gmRunCommand(page, cmd).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    }
  }
  const re = await reenterSceneForClaim(page, { locId: before.locId ?? "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  let after = await readEstates(page);
  let restore = { ok: true, amount: 0, via: "none" };
  if (stashAmount > 0) {
    restore = await withdrawStashBestEffort(page, stashAmount).catch((e) => ({ ok: false, reason: String(e?.message ?? e), amount: stashAmount }));
    // 取回后重新进入一次场景，确保服务端钱包落盘/回读同步。
    const re2 = await reenterSceneForClaim(page, { locId: after?.locId ?? before.locId ?? "motel", timeoutMs: 60_000 }).catch(() => ({ ok: false }));
    after = await readEstates(page);
    if (summary?.gm) summary.gm.push({
      action: "产品命令 economy.withdrawCash（发契后取回暂存现金）",
      ok: restore?.ok === true && re2?.ok === true,
      amount: stashAmount,
      cashBefore: restore?.space?.cash ?? null,
      afterCash: after?.cash ?? null,
      error: restore?.ok === true ? (re2?.ok ? null : "reenter-after-withdraw") : (restore?.reason ?? "withdraw-not-applied"),
    });
  }
  if (summary?.gm) summary.gm.push({
    action: `GM ${cmd}（发放${level}级地块契/据点契）`,
    ok: res?.ok === true && re?.ok === true,
    reenter: re?.ok ?? false,
    granted: Boolean(after && (after[key]?.[level] ?? 0) > 0),
    error: res?.error ?? re?.reason ?? null,
    spaceBefore: space?.before ? { cash: space.before.cash, cashStacks: space.before.cashStacks, slots: space.before.slots, items: space.before.items } : null,
    spaceAfter: space?.after ? { cash: space.after.cash, cashStacks: space.after.cashStacks, slots: space.after.slots, items: space.after.items } : null,
  });
  return { ok: Boolean(after && (after[key]?.[level] ?? 0) > 0), granted: true, res, re, before, after, space, restore, stashAmount };
}

export async function readSettlementPanel(page) {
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
    const namePanel = document.querySelector('#ui .panel[data-panel="settlementName"]');
    const dossier = panel?.querySelector('[data-rn-component="settlement-dossier-view"]') ?? null;
    const nameDossier = namePanel?.querySelector('[data-rn-component="settlement-dossier-view"]') ?? null;
    const cta = dossier?.querySelector(".rn-pc-sdv-cta") ?? null;
    const nameCta = nameDossier?.querySelector(".rn-pc-sdv-cta") ?? null;
    const input = namePanel?.querySelector("input") ?? null;
    const reason = dossier?.querySelector(".rn-pc-sdv-cta-reason") ?? null;
    return {
      open: visible(panel),
      mode: dossier?.dataset?.mode ?? null,
      title: tx(dossier?.querySelector(".rn-pc-sdv-title")),
      badge: tx(dossier?.querySelector(".rn-pc-sdv-badge")),
      primaryText: tx(cta),
      primaryVisible: visible(cta),
      primaryDisabled: Boolean(cta?.disabled),
      primaryFrameDisabled: dossier?.querySelector(".rn-pc-sdv-frame")?.dataset?.disabled ?? null,
      reasonText: visible(reason) ? tx(reason) : "",
      verifyState: (dossier?.querySelector(".rn-pc-sdv-verify") ?? dossier?.querySelector(".rn-pc-rent-verify"))?.dataset?.state ?? null,
      text: tx(panel).slice(0, 500),
      nameOpen: visible(namePanel),
      nameTitle: tx(nameDossier?.querySelector(".rn-pc-sdv-title")),
      namePrimaryText: tx(nameCta),
      namePrimaryDisabled: Boolean(nameCta?.disabled),
      nameValue: input ? String(input.value ?? "") : null,
    };
  }).catch(() => null);
}

/** 站在据点办公室旁并打开据点办公室面板（优先真实交互 ctl.interact option=use）。 */
export async function openSettlementOffice(page, { settlementId = null, timeoutMs = 8_000 } = {}) {
  const target = await page.evaluate((sid) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const list = [...(l?.inter ?? [])];
    const it = list.find((x) => x?.kind === "settlementoffice" && (!sid || x?.data?.settlement === sid))
      ?? list.find((x) => x?.kind === "settlementoffice");
    return it ? { id: it.id, x: Number(it.x), z: Number(it.z), y: Number(it.y ?? 0), data: it.data ?? {}, label: it.label ?? "据点办公室" } : null;
  }, settlementId).catch(() => null);
  if (!target) return { ok: false, reason: "settlementoffice-not-found" };
  const stand = await prepareCityLootStand(page, target, { distance: 1.3, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target, stand };
  const menu = await readInteraction(page, target.id);
  const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? null;
  const act = await actInteraction(page, target.id, opt?.id ?? "use");
  const opened = await pollUntil(
    () => readSettlementPanel(page),
    (s) => Boolean(s && (s.open || s.nameOpen)),
    { timeoutMs: 5_000, pollMs: 150, label: "settlement:office" },
  );
  return { ok: opened.ok && act.ok !== false, target, stand, menu, act, panel: opened.value ?? await readSettlementPanel(page), reason: act.reason ?? null };
}

/** 读地块租用面板状态（只读）。 */
export async function readRentPanel(page) {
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
    const panel = document.querySelector('#ui .panel[data-panel="rent"]');
    const view = panel?.querySelector('[data-rn-component="rent-dossier-view"]') ?? null;
    const cta = view?.querySelector(".rn-pc-rent-cta") ?? null;
    const benefits = view ? [...view.querySelectorAll(".rn-pc-rent-list-item")].map((el) => ({
      id: el.dataset.benefitId || "",
      text: tx(el),
    })) : [];
    const cashPill = view?.querySelector('.rn-pc-rent-pill[data-kind="cash"]') ?? null;
    const bankPill = view?.querySelector('.rn-pc-rent-pill[data-kind="bank"]') ?? null;
    const text = tx(panel);
    return {
      open: visible(panel),
      viewVisible: visible(view),
      title: tx(view?.querySelector(".rn-pc-rent-title")),
      badge: tx(view?.querySelector(".rn-pc-rent-badge")),
      stamp: tx(view?.querySelector(".rn-pc-rent-stamp")),
      verifyTitle: tx(view?.querySelector(".rn-pc-rent-verify-title")),
      verifyStatus: tx(view?.querySelector(".rn-pc-rent-verify-status")),
      verifyState: view?.querySelector(".rn-pc-rent-verify")?.dataset?.state ?? null,
      ctaText: tx(cta),
      ctaVisible: visible(cta),
      ctaDisabled: Boolean(cta?.disabled),
      ctaFrameDisabled: view?.querySelector(".rn-pc-rent-cta-frame")?.dataset?.disabled ?? null,
      benefits,
      cashText: tx(cashPill),
      bankText: tx(bankPill),
      hasCashFirstRentOption: /现金首租|现金租用|使用现金/.test(text),
      text: text.slice(0, 600),
      confirmOpen: visible(document.querySelector('#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]')),
    };
  }).catch(() => null);
}

/** 站在地块告示牌旁并打开租用面板（plotsign prompt→option use；真实交互）。 */
export async function openRentPanel(page, plotId, { timeoutMs = 8_000 } = {}) {
  const target = await page.evaluate((pid) => {
    const g = window.__game?.link?.g ?? window.__game;
    const l = g?.loc;
    const list = [...(l?.inter ?? [])];
    const it = list.find((x) => x?.kind === "plotsign" && x?.data?.plot === pid)
      ?? list.find((x) => x?.kind === "plotsign");
    return it ? { id: it.id, x: Number(it.x), z: Number(it.z), y: Number(it.y ?? 0), data: it.data ?? {}, label: it.label ?? "地块告示牌" } : null;
  }, plotId).catch(() => null);
  if (!target) return { ok: false, reason: "plotsign-not-found" };
  const stand = await prepareCityLootStand(page, target, { distance: 1.3, timeoutMs }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target, stand };
  const menu = await readInteraction(page, target.id);
  const opt = (menu?.options ?? []).find((o) => !o.blocked) ?? null;
  const act = await actInteraction(page, target.id, opt?.id ?? "use");
  const opened = await pollUntil(
    () => readRentPanel(page),
    (s) => Boolean(s && (s.open || s.viewVisible)),
    { timeoutMs: 5_000, pollMs: 150, label: "rent:open" },
  );
  return { ok: opened.ok && act.ok !== false, target, stand, menu, act, panel: opened.value ?? await readRentPanel(page), reason: act.reason ?? null };
}

/** 点击租用面板主 CTA；若触发搬迁确认弹窗则点击确认；返回前后状态。 */
export async function confirmRent(page, { move = false, timeoutMs = 6_000 } = {}) {
  const before = await readEstates(page);
  const cta = page.locator('#ui .panel[data-panel="rent"] .rn-pc-rent-cta').first();
  if (!(await cta.count().catch(() => 0)) || await cta.isDisabled().catch(() => true)) {
    return { ok: false, reason: "cta-disabled", before, after: before, rent: await readRentPanel(page) };
  }
  await cta.click({ timeout: 3_000 }).catch(() => undefined);
  let confirmSeen = false;
  if (move) {
    const dialog = page.locator('#ui .panel[data-panel="confirmDialog"] [data-rn-component="duty-confirm-dialog"]').first();
    const seen = await pollUntil(() => dialog.isVisible().catch(() => false), (v) => v === true, { timeoutMs: 2_500, pollMs: 100, label: "rent:move-confirm", log: false });
    if (seen.ok) {
      confirmSeen = true;
      const btn = page.locator('#ui .panel[data-panel="confirmDialog"] [data-role="confirm"]').first();
      if (await btn.count().catch(() => 0)) await btn.click({ timeout: 3_000 }).catch(() => undefined);
    }
  }
  const settled = await pollUntil(
    () => readEstates(page),
    (e) => Boolean(e && (move ? e.playerPlotId !== before?.playerPlotId : e.owned.length >= (before?.owned?.length ?? 0))),
    { timeoutMs: 5_000, pollMs: 150, label: "rent:settle", log: false },
  );
  const after = settled.value ?? await readEstates(page);
  return { ok: settled.ok, confirmSeen, before, after, rent: await readRentPanel(page), settled: settled.ok };
}

/** 点击据点办公室主 CTA（签契购入）→ 等 settlementName 面板。 */
export async function clickSettlementBuyCta(page, { timeoutMs = 4_000 } = {}) {
  const cta = page.locator('#ui .panel[data-panel="settlement"] .rn-pc-sdv-cta').first();
  if (!(await cta.count().catch(() => 0)) || await cta.isDisabled().catch(() => true)) {
    return { ok: false, reason: "buy-cta-disabled", panel: await readSettlementPanel(page) };
  }
  await cta.click({ timeout: 3_000 }).catch(() => undefined);
  const nameOpen = await pollUntil(
    () => readSettlementPanel(page),
    (s) => Boolean(s && s.nameOpen),
    { timeoutMs, pollMs: 120, label: "settlement:name-panel" },
  );
  return { ok: nameOpen.ok, panel: nameOpen.value ?? await readSettlementPanel(page), reason: nameOpen.ok ? null : "name-panel-not-open" };
}

/** 在 settlementName 面板输入名称并确认购买，轮询归属与据点契扣减。 */
export async function confirmSettlementPurchase(page, name, { settlementId, timeoutMs = 8_000 } = {}) {
  const before = await readEstates(page);
  const input = page.locator('#ui .panel[data-panel="settlementName"] input').first();
  if (!(await input.count().catch(() => 0))) return { ok: false, reason: "name-input-missing", before, after: before };
  await input.fill(name);
  const cta = page.locator('#ui .panel[data-panel="settlementName"] .rn-pc-sdv-cta').first();
  if (!(await cta.count().catch(() => 0)) || await cta.isDisabled().catch(() => true)) {
    return { ok: false, reason: "name-cta-disabled", before, after: before };
  }
  await cta.click({ timeout: 3_000 }).catch(() => undefined);
  const waited = await pollUntil(
    () => readEstates(page),
    (e) => Boolean(e && e.owned.includes(settlementId)),
    { timeoutMs, pollMs: 180, label: `settlement:bought:${settlementId}` },
  );
  const after = waited.value ?? await readEstates(page);
  return { ok: waited.ok, before, after, reason: waited.ok ? null : "settlement-not-owned-after-confirm" };
}

/** 关闭当前据点/租用/确认弹窗（ESC/API 兜底）。 */
export async function closeEstatePanels(page) {
  for (let i = 0; i < 5; i += 1) {
    const has = await page.evaluate(() => Boolean(
      document.querySelector('#ui .panel[data-panel="settlement"]')
      || document.querySelector('#ui .panel[data-panel="settlementName"]')
      || document.querySelector('#ui .panel[data-panel="rent"]')
      || document.querySelector('#ui .panel[data-panel="confirmDialog"]')
      || document.querySelector('#ui .panel[data-panel="escMenu"]'),
    )).catch(() => false);
    if (!has) break;
    await page.keyboard.press("Escape").catch(() => undefined);
    await pollUntil(() => page.evaluate(() => Boolean(
      document.querySelector('#ui .panel[data-panel="settlement"]')
      || document.querySelector('#ui .panel[data-panel="settlementName"]')
      || document.querySelector('#ui .panel[data-panel="rent"]')
      || document.querySelector('#ui .panel[data-panel="confirmDialog"]')
      || document.querySelector('#ui .panel[data-panel="escMenu"]'),
    )).catch(() => false), (v) => v === false, { timeoutMs: 500, pollMs: 100, log: false });
  }
  await page.evaluate(() => {
    try {
      window.__panels?.close?.("settlementName");
      window.__panels?.close?.("settlement");
      window.__panels?.close?.("rent");
      window.__panels?.close?.("confirmDialog");
      window.__panels?.close?.("escMenu");
    } catch { /* ignore */ }
  }).catch(() => undefined);
}

export { enterScene };
