/**
 * g5-dev-g5-11：ROW-321（成交未取刷新后待领货款保留，单机存档刷新）专属能力 flow（DEV-G5-11 独占）。
 *
 * 产品源码（D:/codes/redname @ e33eb722bb，只读）：
 *   - 成交待领货款：`core/systems/city/index.ts:1641-1748 completeFenceDeal` → `cashSettlement.ts:206-227 putCash`
 *     （CashLot{owner,team,source,sourceKind,protectLeftSec:60,total,remaining,paid,stolen,seized} 写入 `g.s.sys.cashSettlement.lots[loc/inter]`
 *     并 syncZone 投影到 `city_cash` 交互点 data.cash/owners/byOwner/protected）；`:239-338` 需长按 E（0.75s/步≤15000）才 addCash；
 *     未领取前 g.p.cash 不变（toast「成交 $X，货款已放至买家旁待领」）。
 *   - 销赃角色门槛：service-blueprints `svc_fence_buyer.interact.allowedFactions=["criminal"]`（`levelBlueprints.ts:865-881`）；
 *     单机内真实 T 戴面具（`mask.mjs#ensureCriminal` 优先真实 T，失败 GM switchIdentity 兜底并记录）。
 *   - 单机存档/刷新：`core/soloSave.ts:5-13,51-88`（键 `robrun.slot.<slot>.robrun.save` = {profile,server}）；
 *     `core/game.ts:500-524,562-606`（load 恢复 server + advance 离线补算；save 写盘）；`main.ts:1054-1058 pagehide→g.save`；
 *     本地启动主菜单「出发」→ `ui/boot.ts:18-28 showHome` → `travel.go`（`miami.ts:24-28` pick=enterCity civilian→g.go("roam",spawn)）
 *     → `enterLocation` 调 `restoreCashZones` 投影账本余额到 `city_cash` data.cash。
 *   - 现金区菜单：`cashSettlement.ts:393-418 registerInteraction("city_cash")`（title=现金区；Miami「领取现金」/其它「拿走现金」；note「长按交互领取货款。」或「销赃货款现区（3 米内长按取现）」）。
 *
 * 约束：仅在隔离 incognito 单机 slot 内操作（openSoloGame，调用方结束关闭 context）；GM 仅隔离 slot setup（giveItem/身份兜底）与收尾恢复；
 *       不写死坐标（fence/cashZone 运行时 pickFenceTargets + prepareCityLootStand 站位）；等待全部 pollUntil 产品状态；
 *       CSV 明确「记录实际表现及提示原文，不预设恢复规则，也不判通过或失败」→ preserved 仅记录布尔，不硬判。
 */
import { pollUntil } from "./poll.mjs";
import { readSoloState, soloTravelTo, soloBackendGm, closeAllVisiblePanels } from "./b09-dev-b09-06.mjs";
import {
  pickFenceTargets, openFencePanel, stageFenceGoods, clickFencePrimary, readCashZoneState,
} from "./b02-dev-b02-10.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { ensureCriminal, readMaskState } from "./mask.mjs";

const SOLO_SLOT_KEY = (slot) => `robrun.slot.${slot}.robrun.save`;

/** 读单机档出售/现金区/钱包/背包快照（window.__game 为 Game）。 */
export function readSoloSaleState(page) {
  return page.evaluate(() => {
    const vis = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const tx = (el) => String(el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
    const g = window.__game?.link?.g ?? window.__game ?? null;
    const l = g?.loc ?? null;
    const p = g?.p ?? null;
    const ch = l?.player ?? null;
    if (!g || !p) return { ok: false, reason: "game-not-ready" };
    const counts = {};
    const slots = [];
    (p.inv?.slots ?? []).forEach((s, i) => {
      if (!s || !s.id) return;
      const n = Number(s.n ?? 1) || 1;
      slots.push({ slot: i, id: String(s.id), n });
      counts[String(s.id)] = (counts[String(s.id)] ?? 0) + n;
    });
    const loadEl = document.querySelector('[data-rn-component="loading-screen"]');
    const loadingVisible = Boolean(loadEl && loadEl.hidden !== true && vis(loadEl));
    const panels = [...document.querySelectorAll("#ui .panel[data-panel]")].filter(vis).map((e) => e.dataset.panel);
    const seen = new Set();
    const all = [];
    const push = (it) => {
      if (!it || !it.id || seen.has(it.id)) return;
      seen.add(it.id);
      if (it.kind !== "city_cash") return;
      const d = it.data ?? {};
      all.push({
        id: String(it.id), label: it.label ?? null, x: Number(it.x), z: Number(it.z),
        enabled: it.enabled !== false, hidden: it.hidden === true,
        data: {
          cash: Number(d.cash ?? 0),
          owners: Array.isArray(d.owners) ? d.owners.slice(0, 8) : [],
          byOwner: Array.isArray(d.byOwner) ? d.byOwner.map((o) => ({ owner: o.owner ?? null, amount: Number(o.amount) || 0, team: o.team ?? null })) : [],
          protected: Array.isArray(d.protected) ? d.protected.map((o) => ({ owner: o.owner ?? null, team: o.team ?? null, until: Number(o.until ?? 0) })) : [],
        },
      });
    };
    if (l?.interById && typeof l.interById.values === "function") for (const it of l.interById.values()) push(it);
    for (const it of (Array.isArray(l?.inter) ? l.inter : [])) push(it);
    for (const it of (Array.isArray(l?.def?.inter) ? l.def.inter : [])) push(it);
    const slotKeys = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith("robrun.slot.")) slotKeys.push(k);
      }
    } catch { /* ignore */ }
    const toastRoot = document.querySelector('[data-rn-component="toast-stack"]') ?? document.querySelector(".hud-toasts");
    const toasts = [...(toastRoot?.children ?? [])].map(tx).filter(Boolean).slice(-6);
    return {
      ok: true,
      remote: Boolean(g.remote),
      hasServer: Boolean(g.hasServer),
      locId: l?.def?.id ?? null,
      locKind: l?.def?.kind ?? null,
      locName: l?.def?.name ?? null,
      identity: p.identity ?? null,
      masked: Boolean(ch?.masked),
      faction: ch?.faction ?? null,
      cash: Number.isFinite(Number(p.cash)) ? Number(p.cash) : null,
      deposit: Number.isFinite(Number(p.deposit)) ? Number(p.deposit) : null,
      bankOpen: p.bankOpen === true,
      counts, slots,
      player: ch ? { x: Number(ch.x), y: Number(ch.y), z: Number(ch.z), alive: ch.alive === true, action: ch.action ? { kind: ch.action.kind ?? null, label: ch.action.label ?? null, t: Number(ch.action.t ?? 0), dur: Number(ch.action.dur ?? 0) } : null } : null,
      loadingVisible, panels,
      playerReady: Boolean(ch && Number.isFinite(Number(ch.x)) && Number.isFinite(Number(ch.z))),
      serverId: g.s?.id ?? null,
      serverName: g.s?.name ?? null,
      slotKeys,
      hasSlotSave: slotKeys.some((k) => k.endsWith(".robrun.save")),
      cashZones: all,
      cashZonesTotal: all.reduce((n, z) => n + Number(z.data?.cash ?? 0), 0),
      toasts,
      href: String(location.href || ""),
    };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), counts: {}, cashZones: [], toasts: [] }));
}

/** 解析单机 slot 存档（localStorage robrun.slot.<slot>.robrun.save = {profile,server}）：summary 含 cashSettlement lots 与待领合计。 */
export async function readSoloSaveSummary(page, slot) {
  const key = SOLO_SLOT_KEY(slot);
  return page.evaluate((k) => {
    let raw = null;
    try { raw = localStorage.getItem(k); } catch { raw = null; }
    if (!raw) return { ok: false, reason: "no-slot-save", key: k, bytes: 0 };
    let doc = null;
    try { doc = JSON.parse(raw); } catch (e) { return { ok: false, reason: `parse-failed:${String(e?.message ?? e).slice(0, 80)}`, key: k, bytes: raw.length }; }
    const srv = doc?.server ?? null;
    const cs = srv?.sys?.cashSettlement ?? srv?.cashSettlement ?? null;
    const lotsByKey = cs?.lots && typeof cs.lots === "object" ? cs.lots : null;
    const lots = [];
    if (lotsByKey) {
      for (const [zoneKey, arr] of Object.entries(lotsByKey)) {
        const list = Array.isArray(arr) ? arr : [];
        const active = list.filter((x) => Number(x?.remaining ?? 0) > 0);
        lots.push({
          zoneKey,
          count: list.length,
          activeCount: active.length,
          remainingSum: active.reduce((n, x) => n + (Number(x.remaining) || 0), 0),
          totalSum: active.reduce((n, x) => n + (Number(x.total) || 0), 0),
          owners: [...new Set(active.map((x) => x?.owner).filter(Boolean))],
          protectLeft: active.map((x) => Number(x?.protectLeftSec ?? 0)),
        });
      }
    }
    return {
      ok: true, key: k, bytes: raw.length,
      hasServer: Boolean(srv), serverId: srv?.id ?? null,
      profileId: doc?.profile?.id ?? doc?.profile?.name ?? null,
      hasCashSettlement: Boolean(cs), hasLots: Boolean(lotsByKey),
      lots, lotsRemainingSum: lots.reduce((n, x) => n + x.remainingSum, 0),
    };
  }, key).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140), key }));
}

/** 落盘单机存档并回读（g.save 产品方法；随后读取 slot save 摘要）。 */
export async function flushSoloSave(page, slot) {
  const r = await page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game ?? null;
    if (!g || typeof g.save !== "function") return { ok: false, reason: "no-save-fn" };
    let ok = false; let err = null;
    try { ok = g.save() === true; } catch (e) { err = String(e?.message ?? e).slice(0, 140); }
    return { ok: Boolean(ok), reason: err };
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  await page.waitForTimeout(250).catch(() => undefined);
  const summary = slot ? await readSoloSaveSummary(page, slot) : null;
  return { ...r, summary };
}

/** 隔离单机 GM giveItem（local backend gm.giveItem → tools.give，setup），轮询背包 +count。 */
export async function soloGmGiveItem(page, itemId, count = 1) {
  const before = await readSoloSaleState(page);
  const beforeN = Number(before.counts?.[itemId] ?? 0);
  const res = await soloBackendGm(page, "giveItem", [itemId, count]).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
  const waited = await pollUntil(() => readSoloSaleState(page), (s) => s.ok === true && Number(s.counts?.[itemId] ?? 0) >= beforeN + count, { timeoutMs: 4_000, pollMs: 150, label: "g5-11-give-item", log: false });
  const after = waited.value ?? (await readSoloSaleState(page));
  return { ok: res?.ok === true && waited.ok === true, itemId, count, before: beforeN, after: Number(after.counts?.[itemId] ?? 0), res, reason: waited.ok ? null : `bag-not-increased(${beforeN}->${after.counts?.[itemId] ?? "无"})` };
}

/** 单机内通过产品命令 travel.go 进入迈阿密海滨特区（roam；enterCity civilian→g.go）。 */
export async function enterSoloRoam(page, { timeoutMs = 45_000, reason = "g5-11:roam" } = {}) {
  return soloTravelTo(page, "roam", { timeoutMs, reason });
}

/** 单机城内成为罪犯/戴面具：真实 T 优先（mask.ensureCriminal），失败 local GM switchIdentity 兜底；轮询 identity=criminal + faction。 */
export async function ensureSoloCriminal(page, { timeoutMs = 12_000 } = {}) {
  const before = await readSoloSaleState(page);
  if (before.identity === "criminal" && (before.masked || before.faction === "criminal")) {
    return { ok: true, method: "already", before: { identity: before.identity, masked: before.masked, faction: before.faction }, state: before };
  }
  const attempts = [];
  let real = null;
  try { real = await ensureCriminal(page, { preferReal: true, timeoutMs }); } catch (e) { real = { ok: false, method: "error", reason: String(e?.message ?? e).slice(0, 140) }; }
  attempts.push({ via: "mask.ensureCriminal", ok: real?.ok === true, method: real?.method ?? null, reason: real?.reason ?? null });
  let cur = await readSoloSaleState(page);
  if (!(cur.identity === "criminal" && (cur.masked || cur.faction === "criminal"))) {
    const gm = await soloBackendGm(page, "switchIdentity", ["criminal"]).catch((e) => ({ ok: false, error: String(e?.message ?? e).slice(0, 140) }));
    attempts.push({ via: "soloBackendGm.switchIdentity", ok: gm?.ok === true, error: gm?.error ?? null });
    const waited = await pollUntil(() => readSoloSaleState(page), (s) => s.ok === true && s.identity === "criminal", { timeoutMs: 5_000, pollMs: 150, label: "g5-11-criminal", log: false });
    cur = waited.value ?? (await readSoloSaleState(page));
  }
  const ok = cur.identity === "criminal" && Boolean(cur.masked || cur.faction === "criminal");
  return { ok, method: attempts.map((a) => `${a.via}:${a.ok ? "ok" : a.method ?? a.reason ?? a.error ?? "no"}`).join(" → "), attempts, before: { identity: before.identity, masked: before.masked, faction: before.faction }, state: cur, reason: ok ? null : `not-criminal(identity=${cur.identity ?? "无"} masked=${cur.masked} faction=${cur.faction ?? "无"})` };
}

/** 读全部 city_cash 交互点投影（含总额/明细）。 */
export async function readAllCashZones(page) {
  const st = await readSoloSaleState(page);
  return { ok: st.ok === true, zones: st.cashZones ?? [], total: Number(st.cashZonesTotal ?? 0), count: (st.cashZones ?? []).length };
}

/** 站到现金区旁读菜单/提示原文与现金区投影（不点击、不领取）。 */
export async function readCashPrompt(page, cashZoneId, { testInfo = null, reason = "g5-11-cash" } = {}) {
  const zone = await readCashZoneState(page, cashZoneId);
  if (!zone) return { ok: false, reason: "cash-zone-missing", zone: null, prompt: null, promptText: "" };
  const target = { id: zone.id, kind: "city_cash", label: zone.label ?? "现金区", x: Number(zone.x), z: Number(zone.z), y: 0.2 };
  const prepared = await prepareCityLootStand(page, target, {
    distance: 1.5, requireMenu: true, timeoutMs: 7_000,
    menuPredicate: (m) => Boolean(m.options?.some((o) => /拿走现金|领取现金|没收现金|现金/.test(`${o.id} ${o.text ?? ""}`))),
  }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
  const menu = prepared.menu ?? null;
  const menuModel = await page.evaluate(({ id }) => {
    const l = window.__game?.loc;
    const p = l?.player;
    const it = l?.getInter?.(id);
    if (!l || !p || !it || typeof l.menuOf !== "function") return null;
    try {
      const m = l.menuOf(p, it);
      return m ? { id: m.id ?? null, title: m.title ?? "", note: m.note ?? "" } : null;
    } catch { return null; }
  }, { id: cashZoneId }).catch(() => null);
  const prompt = menu ? {
    title: menu.title ?? menu.modelTitle ?? "", domTitle: menu.domTitle ?? "", visible: menu.visible === true,
    note: menuModel?.note ?? "", modelTitle: menuModel?.title ?? "",
    options: (menu.options ?? []).map((o) => ({ id: o.id, text: o.text, blocked: o.blocked ?? null })),
    domOptions: (menu.domOptions ?? []).map((o) => ({ id: o.id, text: o.text ?? o.label ?? "", blocked: o.blocked ?? null })),
    lastToast: menu.lastToast ?? "",
  } : null;
  const optionTexts = prompt
    ? (prompt.options?.length ? prompt.options.map((o) => `${o.text}${o.blocked ? `(阻断:${o.blocked})` : ""}`) : (prompt.domOptions ?? []).map((o) => o.text))
    : [];
  const promptText = prompt
    ? [prompt.title || prompt.domTitle, prompt.note, ...optionTexts].filter(Boolean).join(" | ")
    : "";
  return {
    ok: Boolean(prepared.ok), reason: prepared.ok ? null : (prepared.reason ?? "cash-menu-not-ready"),
    zone, zoneAfterStand: await readCashZoneState(page, cashZoneId), prompt, promptText, menuModel,
    stand: { ok: prepared.stand?.ok ?? null, reach: prepared.reach ?? null, menuReady: Boolean(menu?.modelReady) },
  };
}

/**
 * 单机销赃成交（不领取）：pickFenceTargets → openFencePanel 真实 E/面板 → stageFenceGoods → clickFencePrimary
 * → 轮询关联 cashZone.data.cash 增加且背包 item 减少；UI 未命中时以同源产品命令 city.fence{slots,expected} 兜底并记 via。
 */
export async function doSoloFenceDeal(page, { itemId = "watch", testInfo = null, reason = "g5-11-fence", onStaged = null, onAfter = null } = {}) {
  const targets = await pickFenceTargets(page).catch(() => ({ fences: [], cash: [] }));
  const fences = (targets.fences ?? []).filter((f) => f.cashZoneId);
  if (!fences.length) return { ok: false, stage: "targets", reason: "no-fence-with-cashzone", targets };
  let last = null;
  for (const fence of fences.slice(0, 3)) {
    const cashZoneId = fence.cashZoneId;
    const stateBefore = await readSoloSaleState(page);
    const itemBefore = Number(stateBefore.counts?.[itemId] ?? 0);
    if (itemBefore < 1) return { ok: false, stage: "precondition", reason: `no-item(${itemId})`, stateBefore, targets };
    const zoneBefore = await readCashZoneState(page, cashZoneId);
    const baseCash = Number(zoneBefore?.data?.cash ?? 0);
    const ui = { panel: null, staged: null, click: null, fallbackStand: null, command: null };
    let via = "fence-panel";
    const panel = await openFencePanel(page, fence, { testInfo, reason: `${reason}:open` }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
    ui.panel = { ok: panel.ok === true, reason: panel.reason ?? null, menu: panel.menu ?? null };
    let uiOk = false;
    if (panel.ok) {
      const staged = await stageFenceGoods(page, { testInfo, itemId }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
      ui.staged = { ok: staged.ok === true, reason: staged.reason ?? null, actions: staged.actions ?? null, primary: staged.state?.primary ?? null };
      if (typeof onStaged === "function") await Promise.resolve(onStaged({ fence, panel, staged })).catch(() => undefined);
      if (staged.ok) {
        const click = await clickFencePrimary(page, { testInfo }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
        ui.click = { ok: click.ok === true, reason: click.reason ?? null };
        uiOk = click.ok === true;
      }
    }
    if (!uiOk) {
      via = "product-command-fallback";
      const prep = await prepareCityLootStand(page, { ...fence, kind: "city_fence" }, {
        distance: 1.3, requireMenu: false, timeoutMs: 6_000,
      }).catch((e) => ({ ok: false, reason: String(e?.message ?? e).slice(0, 140) }));
      ui.fallbackStand = { ok: prep.ok === true, reason: prep.reason ?? null };
      const cmd = await page.evaluate(({ cid }) => {
        const g = window.__game?.link?.g ?? window.__game;
        if (!g || typeof g.act !== "function") return { ok: false, ret: null, error: "no-game" };
        const slots = [];
        (g.p?.inv?.slots ?? []).forEach((s, i) => { if (s && s.id === cid && s.n >= 1) slots.push(i); });
        if (!slots.length) return { ok: false, ret: null, error: "item-not-in-bag" };
        const idx = slots[0];
        const st = g.p.inv.slots[idx];
        const expected = [{ id: st.id, n: st.n, ...(st.ammo !== undefined ? { ammo: st.ammo } : {}) }];
        let ret = null; let thrown = null;
        try { ret = g.act("city.fence", { slots: [idx], expected }); } catch (e) { thrown = String(e?.message ?? e); }
        const ok = ret === null || ret === undefined;
        return { ok, ret: ok ? null : String(ret), error: thrown, slots: [idx] };
      }, { cid: itemId }).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e).slice(0, 140) }));
      ui.command = cmd;
      if (!cmd.ok) { last = { stage: "command", reason: cmd.ret ?? cmd.error ?? "command-failed", ui }; continue; }
    }
    const settled = await pollUntil(async () => {
      const [st, z] = await Promise.all([readSoloSaleState(page), readCashZoneState(page, cashZoneId)]);
      return { st, z };
    }, (s) => {
      const zc = Number(s?.z?.data?.cash ?? 0);
      const inv = Number(s?.st?.counts?.[itemId] ?? 0);
      return s?.st?.ok === true && zc > baseCash && inv < itemBefore;
    }, { timeoutMs: 8_000, pollMs: 200, label: "g5-11-fence-settle", log: false });
    const stAfter = settled.value?.st ?? (await readSoloSaleState(page));
    const zoneAfter = settled.value?.z ?? (await readCashZoneState(page, cashZoneId));
    if (typeof onAfter === "function") await Promise.resolve(onAfter({ fence, ui, settled })).catch(() => undefined);
    const pendingDelta = Number(zoneAfter?.data?.cash ?? 0) - baseCash;
    const result = {
      ok: settled.ok === true && pendingDelta > 0 && Number(stAfter.counts?.[itemId] ?? 0) < itemBefore,
      stage: settled.ok ? "deal" : "settle-timeout", via, fence, cashZoneId, itemId,
      before: { cash: stateBefore.cash, invItem: itemBefore, zoneCash: baseCash, zoneData: zoneBefore?.data ?? null },
      after: { cash: stAfter.cash, invItem: Number(stAfter.counts?.[itemId] ?? 0), zoneCash: Number(zoneAfter?.data?.cash ?? 0), zoneData: zoneAfter?.data ?? null },
      pendingDelta, invDelta: Number(stAfter.counts?.[itemId] ?? 0) - itemBefore, pendingBefore: Number(zoneAfter?.data?.cash ?? 0),
      ui, toasts: stAfter.toasts ?? [], allZonesBefore: stateBefore.cashZones ?? [], allZonesAfter: stAfter.cashZones ?? [],
      reason: settled.ok ? null : `settle-timeout(zoneCash=${zoneAfter?.data?.cash ?? "无"},item=${stAfter.counts?.[itemId] ?? "无"})`,
    };
    if (result.ok) return result;
    last = result;
  }
  return { ok: false, stage: "all-fences-failed", reason: "no-fence-deal-observed", last, targets };
}

/** 单机刷新（page.reload 等价 F5）→ 等本地启动主菜单 → 真实点击「出发」→ home → soloTravelTo("roam") → 等 locId=roam。 */
export async function reloadSoloResumeRoam(page, { locId = "roam", testInfo = null, timeoutMs = 60_000, onBoot = null } = {}) {
  const out = { ok: false, stage: "reload", reason: null, reloadError: null, boot: null, runClick: null, home: null, travel: null, state: null };
  try { await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }); } catch (e) { out.reloadError = String(e?.message ?? e).slice(0, 160); out.reason = `reload-failed:${out.reloadError}`; return out; }
  const boot = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && (s?.panels ?? []).includes("mainMenu")), { timeoutMs, pollMs: 300, label: "g5-11-solo-boot", log: false });
  const bootState = boot.value ?? await readSoloState(page);
  out.boot = { ok: boot.ok === true, hasGame: bootState?.hasGame === true, panels: bootState?.panels ?? [], locId: bootState?.locId ?? null, ms: boot.ms ?? null };
  if (typeof onBoot === "function") await Promise.resolve(onBoot({ boot: out.boot, state: bootState })).catch(() => undefined);
  if (!boot.ok) { out.stage = "boot"; out.reason = `solo-boot-menu-not-ready(panels=${(bootState?.panels ?? []).join("/") || "无"} hasGame=${bootState?.hasGame ?? false})`; return out; }
  let runError = null;
  try {
    const btn = page.locator('#ui .panel[data-panel="mainMenu"] .rn-pc-main-menu-run-btn, #ui .panel[data-panel="mainMenu"] [data-role="run"]').first();
    await btn.waitFor({ state: "visible", timeout: 6_000 });
    await btn.click({ timeout: 5_000 });
  } catch (e) { runError = String(e?.message ?? e).slice(0, 160); }
  out.runClick = { ok: !runError, reason: runError };
  if (runError) { out.stage = "click"; out.reason = `main-menu-run-click-failed:${runError}`; return out; }
  const home = await pollUntil(() => readSoloState(page), (s) => Boolean(s?.hasGame && ((s?.panels ?? []).length > 0 || s?.locId)), { timeoutMs: 25_000, pollMs: 300, label: "g5-11-solo-home", log: false });
  const homeState = home.value ?? await readSoloState(page);
  out.home = { ok: home.ok === true, panels: homeState?.panels ?? [], locId: homeState?.locId ?? null };
  if (!home.ok) { out.stage = "home"; out.reason = `after-run-no-screen(panels=${(homeState?.panels ?? []).join("/") || "无"} loc=${homeState?.locId ?? "无"})`; return out; }
  await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  let cur = await readSoloState(page);
  if (cur?.locId !== locId) {
    const tr = await soloTravelTo(page, locId, { reason: "g5-11:after-reload", timeoutMs: 45_000 });
    out.travel = { ok: tr.ok === true, reason: tr.reason ?? null };
    if (!tr.ok) { out.stage = "travel"; out.reason = `travel-${locId}-failed:${tr.reason ?? "unknown"}`; out.state = await readSoloSaleState(page); return out; }
    cur = await readSoloState(page);
  } else {
    out.travel = { ok: true, already: true, reason: null };
  }
  await closeAllVisiblePanels(page).catch(() => ({ ok: false }));
  const st = await readSoloSaleState(page);
  out.state = st;
  const inScene = st.ok === true && st.locId === locId && st.loadingVisible !== true;
  out.ok = inScene;
  out.stage = inScene ? "done" : "scene";
  out.reason = inScene ? null : `after-reload-not-in-city(loc=${st.locId ?? "无"} loading=${st.loadingVisible ?? "无"})`;
  return out;
}

/** 对比刷新前后待领货款/现金/背包（记录型；preserved 仅布尔记录，不硬判）。 */
export function diffPending(before, after, { itemId = "watch", targetCashZoneId = null } = {}) {
  const zonesOf = (s) => (s?.allZones ?? s?.cashZones ?? []).map((z) => ({ id: z.id, label: z.label ?? null, cash: Number(z.data?.cash ?? 0), owners: z.data?.owners ?? [], byOwner: z.data?.byOwner ?? [], protected: z.data?.protected ?? [] }));
  const zb = zonesOf(before);
  const za = zonesOf(after);
  const findZone = (list) => (targetCashZoneId ? list.find((z) => z.id === targetCashZoneId) ?? null : null);
  const bTarget = findZone(zb) ?? zb.find((z) => z.cash > 0) ?? null;
  const aTarget = (targetCashZoneId ? za.find((z) => z.id === targetCashZoneId) ?? null : null) ?? za.find((z) => z.id === bTarget?.id) ?? za.find((z) => z.cash > 0) ?? null;
  const pendingBefore = Number(bTarget?.cash ?? 0);
  const pendingAfter = Number(aTarget?.cash ?? 0);
  const totalBefore = zb.reduce((n, z) => n + z.cash, 0);
  const totalAfter = za.reduce((n, z) => n + z.cash, 0);
  const cashBefore = Number(before?.cash ?? 0);
  const cashAfter = Number(after?.cash ?? 0);
  const invBefore = JSON.stringify(Object.entries(before?.counts ?? {}).sort());
  const invAfter = JSON.stringify(Object.entries(after?.counts ?? {}).sort());
  return {
    itemId, targetCashZoneId: targetCashZoneId ?? bTarget?.id ?? null,
    zonesBefore: zb, zonesAfter: za,
    pendingBefore, pendingAfter, totalBefore, totalAfter,
    preserved: pendingAfter > 0 && pendingAfter >= pendingBefore,
    preservedExact: pendingAfter === pendingBefore && pendingBefore > 0,
    zoneStillPresent: Boolean(aTarget),
    cashBefore, cashAfter, cashUnchanged: cashBefore === cashAfter,
    invUnchanged: invBefore === invAfter,
    invBefore: before?.counts ?? {}, invAfter: after?.counts ?? {},
  };
}

export default {
  readSoloSaleState, readSoloSaveSummary, flushSoloSave, soloGmGiveItem, enterSoloRoam, ensureSoloCriminal,
  readAllCashZones, readCashPrompt, doSoloFenceDeal, reloadSoloResumeRoam, diffPending,
};
