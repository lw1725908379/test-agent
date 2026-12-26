/**
 * b08-dev-b08-02：ROW-412（RN-1127-0407/0471/0472）货源入口、重复解锁与五源脏钱能力。
 *
 * 产品锚点（只读产品源码 D:/codes/redname）：
 *   - 入口：H 键 menu.tree=KeyH（core/data/controls.ts:106；ui-shared/pcMenu.ts:20）；
 *     ESC 菜单 row `[data-esc="shipments"]`（ui/panels/escMenu.ts:50；esc-menu-view/index.ts:116-135）；
 *     莱尼交互菜单 `ctl.interact` 选项 market/tree/stash/launder/speak（core/systems/economy/bank.ts:246-281）；
 *     黑市底部货源入口 `[data-foot-btn="tree"]`（market-trade-view/index.ts:298；ui/panels/market.ts:716）。
 *   - 五源脏钱（core/systems/economy/research.ts:54-115）：cash / lenny.cash / 建筑 b.cash /
 *     bench_launder.dirty / lenny.launder.remaining；deposit 不参与；扣款顺序 cash→stash→baseCash→deskDirty→portable。
 *   - 脏钱来源构造（产品命令/真实交互，不直接改内存）：
 *     economy.stashCash（bank.ts:181-188，需近莱尼柜台）；
 *     base.deposit / base.launder（base/index.ts:330-340,876-880,1036-1039；需自有建筑 ≤6m 且已开户）；
 *     economy.loadLaunderer（portableLaundering.ts:117-158，需开户+近莱尼柜台，batch.remaining 为待洗脏钱）。
 *   - 自家建筑：rent1 → gmClaimPlot 建 starter bld_trailer（base/index.ts:249-279；builtin 含 bench_launder，
 *     items-weapons.json 核对）；settlement 场景 id=st\d+（net/realmClient.ts:317）。
 *   - 重复解锁：core/systems/economy/research.ts:135-153 已研究返回「已研究」且不扣款、不重复写 tree。
 */
import { act } from "./guard.mjs";
import { pollUntil } from "./poll.mjs";
import { gmRunCommand, reenterSceneForClaim } from "./gm.mjs";
import { enterScene } from "./scene.mjs";
import { prepareCityLootStand } from "./loot-interact.mjs";
import { actInteraction, readInteraction } from "./ui-bridge.mjs";
import { ensureNearLenny, installToastLog, readToastsSince } from "./g2-dev-g2-15.mjs";
import {
  readTreeState, openTreeByKey, closeTreePanel, readGameEconomy, readShopState, closeShopPanel,
  ensureLennyStart, ensureDirtyCashAtLeast, SUPPLY_CANDIDATES,
} from "./b08-dev-b08-01.mjs";

export async function actGame(page, cmd, args = {}) {
  return page.evaluate(({ c, a }) => {
    try {
      const g = window.__game?.link?.g ?? window.__game;
      const ret = g?.act(c, a);
      return { ok: ret === null || ret === undefined, ret: ret ?? null };
    } catch (e) {
      return { ok: false, ret: null, error: String(e?.message ?? e) };
    }
  }, { c: cmd, a: args }).catch((e) => ({ ok: false, ret: null, error: String(e?.message ?? e) }));
}

/** 站在莱尼柜台旁并执行指定交互菜单项（tree/market/stash/launder/speak）。 */
export async function lennyMenuAction(page, option) {
  const near = await ensureNearLenny(page);
  if (!near.ok) return { ok: false, stage: "stand", near };
  const menu = await readInteraction(page, "lenny");
  const item = (menu?.options ?? []).find((o) => o.id === option);
  if (!item) return { ok: false, stage: "menu", menu, reason: `option-missing:${option}` };
  if (item.blocked) return { ok: false, stage: "menu", menu, reason: `option-blocked:${item.blocked}` };
  const res = await actInteraction(page, "lenny", option);
  return { ok: Boolean(res?.ok), stage: "action", near, menu, res };
}

/** 按 ESC 打开局内菜单并点击 [data-esc="shipments"] 打开树面板。 */
export async function openTreeViaEsc(page, { testInfo, reason = "ROW-412" } = {}) {
  await page.keyboard.press("Escape").catch(() => undefined);
  const menuOpen = await pollUntil(
    () => page.evaluate(() => {
      const el = document.querySelector('#ui .panel[data-panel="escMenu"]');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    }).catch(() => false),
    (v) => v === true,
    { timeoutMs: 3_000, pollMs: 120, label: `${reason}:esc-menu` },
  );
  if (!menuOpen.ok) return { ok: false, reason: "esc-menu-not-open" };
  const row = page.locator('#ui .panel[data-panel="escMenu"] [data-esc="shipments"]').first();
  if (!(await row.count().catch(() => 0)) || !(await row.isVisible().catch(() => false))) {
    return { ok: false, reason: "esc-tree-row-missing" };
  }
  await row.click({ timeout: 3_000 }).catch(() => undefined);
  const opened = await pollUntil(
    () => readTreeState(page),
    (s) => Boolean(s && s.open && s.viewVisible && s.branches.length >= 8),
    { timeoutMs: 5_000, pollMs: 150, label: `${reason}:tree-via-esc` },
  );
  return { ok: opened.ok, state: opened.value ?? await readTreeState(page) };
}

/** 读自有建筑可站立交互点/区域中心（运行时查询，不写死坐标）。 */
export async function readOwnBuildingTarget(page) {
  return page.evaluate(() => {
    const g = window.__game?.link?.g ?? window.__game;
    const p = g?.p;
    const l = g?.loc;
    if (!g || !p || !l) return null;
    const bases = [];
    if (p.onlineHomestead?.base) bases.push(p.onlineHomestead.base);
    if (g.s?.sys?.base) bases.push(g.s.sys.base);
    const buildings = [];
    for (const base of bases) {
      if (Array.isArray(base?.buildings)) buildings.push(...base.buildings);
      if (base?.plots && typeof base.plots === "object") {
        for (const key of Object.keys(base.plots)) {
          const entry = base.plots[key];
          if (Array.isArray(entry?.buildings)) buildings.push(...entry.buildings);
        }
      }
    }
    const b = buildings[0] ?? null;
    if (!b) return { ok: false, reason: "no-building", buildings: 0 };
    const bench = (b.benches ?? []).find((x) => x?.item === "bench_launder" && x.uid);
    let target = null;
    const inter = [...(l.inter ?? [])];
    const fx = inter.find((it) => it?.kind === "basefixture" && it?.data?.uid === b.uid);
    if (fx) {
      target = {
        id: fx.id, kind: "basefixture", x: Number(fx.x), z: Number(fx.z),
        y: Number(fx.yOffset ?? fx.y ?? l.player?.y ?? 0), label: fx.label ?? "建筑",
        data: { uid: b.uid, plot: fx.data?.plot ?? null },
      };
    }
    if (!target) {
      const zone = (l.def?.zones ?? []).find((z) => z.id === b.uid);
      if (zone) {
        target = {
          id: `base:${b.uid}`, kind: "base-zone",
          x: (Number(zone.x0) + Number(zone.x1)) / 2,
          z: (Number(zone.z0) + Number(zone.z1)) / 2,
          y: Number(l.player?.y ?? 0), label: "自家建筑",
          data: { uid: b.uid },
        };
      }
    }
    return {
      ok: Boolean(target),
      reason: target ? null : "no-target",
      buildingUid: b.uid ?? null,
      buildingItem: b.item ?? null,
      benchUid: bench?.uid ?? null,
      buildings: buildings.length,
      locId: l.def?.id ?? null,
      locKind: l.def?.kind ?? null,
      target,
    };
  }).catch(() => null);
}

/** 在 motel 莱尼旁把一部分随身现金存入莱尼寄存（economy.stashCash）。 */
export async function stashCashNearLenny(page, amount) {
  const near = await ensureNearLenny(page);
  if (!near.ok) return { ok: false, reason: "lenny-stand", near };
  const before = await readGameEconomy(page);
  if (!before || before.sources.cash < amount) return { ok: false, reason: "cash-not-enough", before };
  const res = await actGame(page, "economy.stashCash", { amount });
  const waited = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && e.sources.stash >= before.sources.stash + amount && e.sources.cash <= before.sources.cash - amount),
    { timeoutMs: 4_000, pollMs: 150, label: "dirty:stashCash" },
  );
  return { ok: res.ok && waited.ok, res, before, after: waited.value ?? await readGameEconomy(page) };
}

/** 在 motel 莱尼旁装入随身洗钱机待洗脏钱（economy.loadLaunderer）。 */
export async function loadPortableLaunderNearLenny(page, amount) {
  const near = await ensureNearLenny(page);
  if (!near.ok) return { ok: false, reason: "lenny-stand", near };
  const before = await readGameEconomy(page);
  if (!before || !before.bankOpen) return { ok: false, reason: "bank-not-open", before };
  if (before.sources.cash < amount) return { ok: false, reason: "cash-not-enough", before };
  const res = await actGame(page, "economy.loadLaunderer", { amount });
  const waited = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && e.sources.portable >= amount && e.sources.cash <= before.sources.cash - amount),
    { timeoutMs: 4_000, pollMs: 150, label: "dirty:loadLaunderer" },
  );
  return { ok: res.ok && waited.ok, res, before, after: waited.value ?? await readGameEconomy(page) };
}

/** 在自有据点建筑旁把随身现金存入建筑（base.deposit）并转入洗钱台待洗（base.launder）。 */
export async function setupBaseCashAndDesk(page, { depositAmount = 1100, launderAmount = 500, testInfo = null, reason = "ROW-412" } = {}) {
  const econ = await readGameEconomy(page);
  if (!econ?.settlementId) return { ok: false, reason: "no-settlement-id", econ };
  const enter = await enterScene(page, econ.settlementId, { force: true, why: `${reason}:settlement`, testInfo, travelTimeoutMs: 120_000 });
  if (!enter.ok) return { ok: false, reason: `enter-settlement:${enter.reason ?? "failed"}`, enter };
  const target = await readOwnBuildingTarget(page);
  if (!target?.ok || !target.target) return { ok: false, reason: `no-own-building:${target?.reason ?? "unknown"}`, target };
  let stand = await prepareCityLootStand(page, target.target, { distance: 1.3, timeoutMs: 8_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
  if (!stand.ok && target.target.kind === "base-zone") {
    return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target, stand, enter };
  }
  if (!stand.ok) return { ok: false, reason: `stand:${stand.reason ?? "failed"}`, target, stand, enter };
  const uid = target.buildingUid;
  const benchUid = target.benchUid;
  if (!uid || !benchUid) return { ok: false, reason: "building-or-bench-missing", target, stand, enter };
  const beforeDeposit = await readGameEconomy(page);
  const dep = await actGame(page, "base.deposit", { uid, amount: depositAmount });
  const depWaited = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && e.sources.baseCash >= beforeDeposit.sources.baseCash + depositAmount && e.sources.cash <= beforeDeposit.sources.cash - depositAmount),
    { timeoutMs: 4_000, pollMs: 150, label: "dirty:base.deposit" },
  );
  if (!dep.ok || !depWaited.ok) {
    return { ok: false, reason: `base-deposit-failed:${dep.ret ?? dep.error ?? "not-applied"}`, dep, target, stand, enter, before: beforeDeposit, after: depWaited.value };
  }
  const beforeLaunder = depWaited.value ?? await readGameEconomy(page);
  const lau = await actGame(page, "base.launder", { uid, bench: benchUid, amount: launderAmount });
  const lauWaited = await pollUntil(
    () => readGameEconomy(page),
    (e) => Boolean(e && e.sources.deskDirty >= beforeLaunder.sources.deskDirty + launderAmount && e.sources.baseCash <= beforeLaunder.sources.baseCash - launderAmount),
    { timeoutMs: 4_000, pollMs: 150, label: "dirty:base.launder" },
  );
  return {
    ok: lau.ok && lauWaited.ok,
    reason: lau.ok && lauWaited.ok ? null : `base-launder-failed:${lau.ret ?? lau.error ?? "not-applied"}`,
    dep, lau, target, stand, enter,
    before: beforeDeposit, after: lauWaited.value ?? await readGameEconomy(page),
  };
}

/**
 * 构造 ROW-412 0472 所需「五源均有脏钱」独立环境：
 *   - 确保 bankOpen（未开户 GM deposit 开户并 +$500000 clean deposit，记录 summary.gm）；
 *   - 无自有地块时 GM rent1 + reenter 同步，得到 bld_trailer（内置 bench_launder）；
 *   - GM 现金签收保证随身现金足够分配（记录 summary.gm；不开启 free_research）；
 *   - 产品命令/交互构造：stashCash 700 → 据点 base.deposit 1100 + base.launder 500 → 回 motel loadLaunderer 留现金 800；
 *   - 按 spendDirtyCash 顺序动态挑选 cost > (现金+寄存+建筑现金+洗钱台待洗) 且 cost <= 总脏钱的未解锁候选节点。
 */
export async function prepareFiveDirtySources(page, { summary, testInfo = null, reason = "ROW-412" } = {}) {
  const steps = [];
  const probeSteps = steps;
  const rec = (name, ok, detail) => {
    probeSteps.push({ name, ok: Boolean(ok), detail });
    if (summary?.gm) summary.gm.push({ action: name, ok: Boolean(ok), detail });
  };
  const lenny = await ensureLennyStart(page);
  if (!lenny.ok) return { ok: false, reason: "lennyStart-failed", steps, lenny };
  let econ = await readGameEconomy(page);
  if (!econ) return { ok: false, reason: "economy-unreadable", steps };

  // 1) 银行开户（GM deposit 仅开户+加 clean deposit；已有开户则不动）
  if (!econ.bankOpen) {
    const dep = await gmRunCommand(page, "deposit").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    rec("GM deposit 开户+clean deposit", dep?.ok === true, { error: dep?.error ?? null });
    const re = await reenterSceneForClaim(page, { locId: "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    rec("reenter 同步开户", re?.ok === true, { reason: re?.reason ?? null });
    econ = await readGameEconomy(page);
  }
  if (!econ?.bankOpen) return { ok: false, reason: "bank-not-open", steps, econ };

  // 2) 自有地块 + 房屋（bld_trailer 内置 bench_launder）
  if (!econ.settlementId || !(econ.buildings?.length > 0)) {
    const rent = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
    rec("GM rent1 自有地块（含 bld_trailer + bench_launder）", rent?.ok === true, { data: rent?.data ?? null, error: rent?.error ?? null });
    if (!rent?.ok) {
      // 线上 GM 可能要求先准备租赁地块
      const prep = await gmRunCommand(page, "base_prepare_rentals").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      rec("GM base_prepare_rentals", prep?.ok === true, { data: prep?.data ?? null, error: prep?.error ?? null });
      const rent2 = await gmRunCommand(page, "rent1").catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
      rec("GM rent1 重试", rent2?.ok === true, { data: rent2?.data ?? null, error: rent2?.error ?? null });
    }
    const re = await reenterSceneForClaim(page, { locId: "motel", timeoutMs: 60_000 }).catch((e) => ({ ok: false, reason: String(e?.message ?? e) }));
    rec("reenter 同步房产", re?.ok === true, { reason: re?.reason ?? null });
    econ = await readGameEconomy(page);
  }
  if (!econ?.settlementId || !(econ.buildings?.length > 0)) {
    return { ok: false, reason: "plot-or-building-missing", steps, econ };
  }

  // 3) 随身现金至少覆盖 stash 700 + base deposit 1100 + portable 2000 + 保留 800 = 4600
  const cashNeed = 8000;
  const cash = await ensureDirtyCashAtLeast(page, cashNeed, { summary, locId: "motel", reason: "五源脏钱构造" });
  rec(`GM cash 签收（目标现金>=${cashNeed}）`, cash.ok === true, { granted: cash.granted ?? 0, cashBefore: cash.before?.sources?.cash ?? null, cashAfter: cash.after?.sources?.cash ?? null, error: cash.grant?.error ?? null });
  if (!cash.ok) return { ok: false, reason: "cash-topup-failed", steps, cash };
  econ = cash.after ?? await readGameEconomy(page);

  // 4) 现金寄存（莱尼旁 economy.stashCash）
  const stashAmt = 700;
  const stash = await stashCashNearLenny(page, stashAmt);
  rec(`economy.stashCash ${stashAmt}`, stash.ok, { ret: stash.res?.ret ?? null, stash: stash.after?.sources?.stash ?? null, cash: stash.after?.sources?.cash ?? null });
  if (!stash.ok) return { ok: false, reason: "stash-failed", steps, stash };

  // 5) 建筑现金 600 + 洗钱台待洗 500（进入自有据点，deposit 1100 后 launder 500）
  const base = await setupBaseCashAndDesk(page, { depositAmount: 1100, launderAmount: 500, testInfo, reason });
  rec("base.deposit 1100 + base.launder 500", base.ok, {
    reason: base.reason ?? null, baseCash: base.after?.sources?.baseCash ?? null, deskDirty: base.after?.sources?.deskDirty ?? null,
    enter: base.enter?.how ?? null, stand: base.stand?.ok === true,
  });
  if (!base.ok) return { ok: false, reason: `base-setup-failed:${base.reason ?? "unknown"}`, steps, base };

  // 5b) 回火烈鸟礁（莱尼旁）
  const back = await enterScene(page, "motel", { force: true, why: `${reason}:back-motel`, testInfo, travelTimeoutMs: 120_000 });
  rec("enterScene 回 motel", back.ok === true, { how: back.how ?? null, reason: back.reason ?? null });
  if (!back.ok) return { ok: false, reason: `back-motel-failed:${back.reason ?? "unknown"}`, steps, back };

  // 6) 随身洗钱机待洗：保留现金 800，其余装入 loadLaunderer（上限 100000）
  econ = await readGameEconomy(page);
  const cashKeep = 800;
  const cashNow = econ?.sources?.cash ?? 0;
  if (cashNow <= cashKeep + 1) return { ok: false, reason: `cash-too-low-for-portable:${cashNow}`, steps, econ };
  const portableAmt = Math.min(100000, Math.floor(cashNow - cashKeep));
  const portable = await loadPortableLaunderNearLenny(page, portableAmt);
  rec(`economy.loadLaunderer ${portableAmt}`, portable.ok, {
    ret: portable.res?.ret ?? null, portable: portable.after?.sources?.portable ?? null, cash: portable.after?.sources?.cash ?? null,
  });
  if (!portable.ok) return { ok: false, reason: `portable-setup-failed:${portable.res?.ret ?? portable.reason ?? "unknown"}`, steps, portable };

  // 7) 选节点：cost > (cash+stash+baseCash+deskDirty) 且 cost <= total，确保能验证最后一源 portable 被扣
  econ = await readGameEconomy(page);
  const s = econ.sources;
  const sum4 = s.cash + s.stash + s.baseCash + s.deskDirty;
  if (!(s.cash > 0 && s.stash > 0 && s.baseCash > 0 && s.deskDirty > 0 && s.portable > 0)) {
    return { ok: false, reason: `sources-not-all-positive:${JSON.stringify(s)}`, steps, econ };
  }
  const tree = econ.tree ?? [];
  const ordered = [...SUPPLY_CANDIDATES].sort((a, b) => a.cost - b.cost);
  const candidate = ordered.find((c) => !tree.includes(c.id) && c.cost > sum4 && c.cost <= s.total) ?? null;
  if (!candidate) {
    return { ok: false, reason: `no-eligible-node(sum4=${sum4},total=${s.total})`, steps, econ };
  }
  return {
    ok: true, steps, candidate, economy: econ, sum4,
    expectedPortableSpend: candidate.cost - sum4,
    portableAmt,
  };
}
